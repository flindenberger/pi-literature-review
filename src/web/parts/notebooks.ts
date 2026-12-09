/* Coding notebooks: the subject of a notebook (paper or collection), its
   outline and chosen method sections, the model's context window. */
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { collectionNoteHome, type PaperRef, readNote, readNoteIn } from "../../notes.ts";
import { type Collection, COLLECTION_NOTEBOOK_DIR, collectionIdOfFolder, collectionKey, collectionsRoot } from "../../collections.ts";
import { listLibrary } from "../files.ts";
import type { NotebookTarget } from "../nbrelay.ts";
import { answerRoom, type ContextState, serverWindow } from "../nbcontext.ts";
import { METHODS_FILE, AGENTS_PARTS, type AgentsPart, agentsMarkdown, collectionAgentsMarkdown, collectionHeadMarkdown, collectionMethodsText, collectionStem, ensureNotebookDir, findNotebookDir, headMarkdown, type HeadSection, isNotebookName, methodsSystemText, notebookFolderBase, notebookFolderBases, notebooksIn, notebookStem, type NotebookPaper, readLlmContext, writeLlmContext } from "../../notebook.ts";
import { type PaperOutline, paperOutline } from "../../outline.ts";
import { HttpError, type ServerCore } from "./core.ts";
import type { LibraryPart } from "./library.ts";
import type { WorkFoldersPart } from "./workfolders.ts";

/** What a notebook belongs to: one library paper (key = its base) or a
 * collection (key = "@<id>") with all its papers. */
interface NotebookSubject {
	key: string;
	collection: Collection | null;
	papers: NotebookPaper[];
	/** The notebook folder when it exists. */
	folder: string | null;
	/** The notebook folder, created when missing. */
	ensure: () => string;
	stem: string;
	note: () => string | null;
	head: () => Promise<string>;
}

/** The notebook part of one server. Its state: outlines, context states and windows remembered per notebook. */
export function createNotebooks(core: ServerCore, lib: LibraryPart, work: WorkFoldersPart) {
	const { cwd, deps, options, provider, root } = core;
	const { headFacts } = lib;
	const { collectionNotebookFolder, collectionOf, paperTextIn } = work;
	/** Outline per PDF, until the file changes. */
	const outlineCache = new Map<string, { mtime: number; outline: PaperOutline }>();
	const outlineOf = async (file: string): Promise<PaperOutline> => {
		const mtime = statSync(file).mtimeMs;
		const cached = outlineCache.get(file);
		if (cached && cached.mtime === mtime) return cached.outline;
		const outline = await paperOutline(file);
		outlineCache.set(file, { mtime, outline });
		return outline;
	};
	let pythonMinor: Promise<string> | null = null;
	/** The library paper behind a notebook request, with its folder. */
	const notebookPaper = (base: string): { paper: PaperRef; live: Set<string>; nb: NotebookPaper; folder: string | null } => {
		const papers = listLibrary(root, cwd, deps.matchLibrary(root)).papers;
		const entry = papers.find((candidate) => candidate.base === base);
		if (!entry) throw new HttpError(404, "this PDF is not in the library");
		const doi = entry.doi || (entry.arxiv_id ? `10.48550/arxiv.${entry.arxiv_id}` : "");
		const paper: PaperRef = { base: entry.base, doi, title: entry.title ?? "", authors: entry.authors ?? [], year: entry.year ?? null, file: entry.file };
		const live = new Set(papers.map((candidate) => candidate.base));
		const dir = findNotebookDir(root, paper);
		const nb: NotebookPaper = { base: entry.base, title: entry.title ?? "", authors: entry.authors ?? [], year: entry.year ?? null, doi, pdf: entry.file };
		return { paper, live, nb, folder: dir ? notebooksIn(root, dir) : null };
	};
	const notebookSubject = (key: string): NotebookSubject => {
		if (key.startsWith("@")) {
			const collection = collectionOf(key);
			const library = new Map(listLibrary(root, cwd, deps.matchLibrary(root)).papers.map((paper) => [paper.base, paper]));
			const papers: NotebookPaper[] = collection.papers.map((member) => library.get(member.base)).filter((entry) => entry !== undefined).map((entry) => ({
				base: entry.base,
				title: entry.title ?? "",
				authors: entry.authors ?? [],
				year: entry.year ?? null,
				doi: entry.doi || (entry.arxiv_id ? `10.48550/arxiv.${entry.arxiv_id}` : ""),
				pdf: entry.file,
			}));
			if (!papers.length) throw new HttpError(404, "none of this collection's papers is in the library");
			const folder = collectionNotebookFolder(collection);
			return {
				key,
				collection,
				papers,
				folder: existsSync(folder) ? folder : null,
				ensure: () => { mkdirSync(folder, { recursive: true }); return folder; },
				stem: collectionStem(collection.name),
				note: () => readNoteIn(collectionNoteHome(root, collection))?.markdown ?? null,
				head: async () => collectionHeadMarkdown(collection.name, await Promise.all(papers.map(async (paper) => ({ paper, facts: await headFacts(paper.doi) })))),
			};
		}
		const { paper, nb, folder } = notebookPaper(key);
		return {
			key,
			collection: null,
			papers: [nb],
			folder,
			ensure: () => { const made = ensureNotebookDir(root, paper); paperTextIn(dirname(made), paper.base); return made; },
			stem: notebookStem(nb),
			note: () => readNote(root, paper)?.markdown ?? null,
			head: async () => headMarkdown(nb, await headFacts(nb.doi)),
		};
	};
	/** The ticked sections of a subject from a request: a list of outline
	 * ids for a paper, { base: ids } for a collection. */
	const chosenSectionsOf = async (subject: NotebookSubject, raw: unknown): Promise<Array<{ paper: NotebookPaper; sections: HeadSection[] }>> => {
		if (!subject.collection) return [{ paper: subject.papers[0], sections: await chosenSections(subject.papers[0].pdf, raw) }];
		const byBase = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
		return Promise.all(subject.papers.map(async (paper) => ({ paper, sections: await chosenSections(paper.pdf, byBase[paper.base]) })));
	};
	/** Save a subject's choice for marimo's chat (see saveLlmContext). */
	const saveSubjectContext = async (subject: NotebookSubject, folder: string, body: Record<string, unknown>): Promise<void> => {
		await saveSubjectChoice(subject, folder, body);
		await writeMethodsFile(folder);
	};
	/** methods.md beside the notebooks: the ticked sections, whether or not
	 * they go to marimo's chat; removed when none is ticked. */
	const writeMethodsFile = async (folder: string): Promise<void> => {
		const file = join(folder, METHODS_FILE);
		let text = "";
		try {
			text = await methodsFor(folder, true);
		} catch {
			// the PDF is unreadable: no file
		}
		if (text) writeFileSync(file, `${text}\n`);
		else if (existsSync(file)) rmSync(file);
	};
	const saveSubjectChoice = async (subject: NotebookSubject, folder: string, body: Record<string, unknown>): Promise<void> => {
		if (!subject.collection) return saveLlmContext(folder, subject.papers[0].pdf, body);
		const byBase = body.sections && typeof body.sections === "object" && !Array.isArray(body.sections) ? body.sections as Record<string, unknown> : {};
		const papers = await Promise.all(subject.papers.map(async (paper) => {
			const wanted = new Set(Array.isArray(byBase[paper.base]) ? (byBase[paper.base] as unknown[]).filter((id): id is string => typeof id === "string") : []);
			const sections = wanted.size ? (await outlineOf(paper.pdf)).sections.filter((section) => wanted.has(section.id)).map(({ id, title }) => ({ id, title })) : [];
			return { base: paper.base, sections };
		}));
		writeLlmContext(folder, { methods: body.methods !== false, sections: [], papers });
	};
	/** The saved sections of one paper, as the outline has them now (a
	 * changed outline drops a section instead of sending another). */
	const savedSections = async (pdf: string, saved: { id: string; title: string }[]): Promise<HeadSection[]> => {
		if (!saved.length) return [];
		const outline = await outlineOf(pdf);
		return saved
			.map((entry) => outline.sections.find((section) => section.id === entry.id && section.title === entry.title))
			.filter((section): section is NonNullable<typeof section> => Boolean(section))
			.map(({ title, page, text }) => ({ title, page, text }));
	};
	/** The ticked sections (ids of the outline) with their text. */
	const chosenSections = async (pdf: string, ids: unknown): Promise<HeadSection[]> => {
		const wanted = new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
		if (!wanted.size) return [];
		const outline = await outlineOf(pdf);
		return outline.sections.filter((section) => wanted.has(section.id)).map(({ title, page, text }) => ({ title, page, text }));
	};
	/** The folder's saved choice for marimo's chat from a request body:
	 * on/off plus the ticked outline ids with their titles. */
	const saveLlmContext = async (folder: string, pdf: string, body: Record<string, unknown>): Promise<void> => {
		const wanted = new Set(Array.isArray(body.sections) ? body.sections.filter((id): id is string => typeof id === "string") : []);
		const sections = wanted.size ? (await outlineOf(pdf)).sections.filter((section) => wanted.has(section.id)).map(({ id, title }) => ({ id, title })) : [];
		writeLlmContext(folder, { methods: body.methods !== false, sections });
	};
	/** What the relay appends to the system message of a notebook folder's
	 * chat: the ticked method sections when switched on (or `always`), else
	 * "". Read anew on every request, so a change applies to the next
	 * message. */
	const methodsFor = async (folder: string, always = false): Promise<string> => {
		const context = readLlmContext(folder);
		if (!context || (!context.methods && !always)) return "";
		// A collection's notebook folder: <store>/collections/<name>/notebooks.
		if (dirname(dirname(folder)) === collectionsRoot(root) && basename(folder) === COLLECTION_NOTEBOOK_DIR) {
			const id = collectionIdOfFolder(dirname(folder));
			if (!id || !context.papers) return "";
			const subject = notebookSubject(collectionKey(id));
			const items = await Promise.all(subject.papers.map(async (paper) => ({ paper, sections: await savedSections(paper.pdf, context.papers!.find((entry) => entry.base === paper.base)?.sections ?? []) })));
			return collectionMethodsText(subject.collection!.name, items);
		}
		if (!context.sections.length) return "";
		// The copy the folder was made for, or another copy still in the library.
		const inLibrary = new Set(listLibrary(root, cwd, deps.matchLibrary(root)).papers.map((paper) => paper.base));
		const base = notebookFolderBases(folder).find((candidate) => inLibrary.has(candidate)) ?? notebookFolderBase(folder);
		if (!base) return "";
		const { nb } = notebookPaper(base);
		return methodsSystemText(nb, await savedSections(nb.pdf, context.sections));
	};
	/** Context of the notebook chats: per relay key, one state per chat
	 * (marimo's chat and its cell generator are separate chats), the
	 * newest last. */
	const contextStates = new Map<string, Map<string, ContextState & { at: number }>>();
	const windowCache = new Map<string, { window: number | null; at: number }>();
	/** The model's context window: pi's model data, else what a local
	 * server reports (cached 5 min); null for an online API we cannot ask. */
	const windowOf = async (target: NotebookTarget): Promise<number | null> => {
		if (target.kind !== "openai") return null;
		if (target.contextWindow) return target.contextWindow;
		if (!target.local) return null;
		const id = `${target.v1}|${target.model}`;
		const cached = windowCache.get(id);
		if (cached && Date.now() - cached.at < 300_000) return cached.window;
		const window = await serverWindow(target.v1, target.model);
		windowCache.set(id, { window, at: Date.now() });
		return window;
	};
	/** The Coding Notebook LLM's context window, null when unknown. */
	const notebookWindow = async (): Promise<number | null> => {
		if (!provider.notebookTarget || options.demo) return null;
		try {
			return await windowOf(await provider.notebookTarget());
		} catch {
			return null;
		}
	};
	/** The newest chat state of a notebook, for the head of the notebook view. */
	const contextView = (key: string | null) => {
		const states = key ? contextStates.get(key) : undefined;
		if (!states?.size) return null;
		const newest = [...states.values()].sort((a, b) => b.at - a.at)[0];
		// The parts in tokens: shares of the server's count when it sent one.
		let parts: Record<string, number> | null = null;
		if (newest.parts) {
			const chars = Object.values(newest.parts).reduce((sum, value) => sum + value, 0);
			const perChar = newest.used && chars ? newest.used / chars : 1 / newest.charsPerToken;
			parts = Object.fromEntries(Object.entries(newest.parts).map(([name, value]) => [name, Math.round(value * perChar)]));
		}
		return { used: newest.used, window: newest.window, trimmed: newest.stage > 0, stage: newest.stage, cut: newest.cut, cached: newest.cached ?? null, parts, room: newest.window ? answerRoom(newest.window) : null };
	};
	const agentsParts = (value: unknown): AgentsPart[] => (Array.isArray(value) ? value.filter((part): part is AgentsPart => (AGENTS_PARTS as readonly string[]).includes(part as string)) : []);
	/** AGENTS.md of a subject (a paper's or a collection's). */
	const agentsText = async (subject: NotebookSubject, notebook: string, sections: unknown, parts: AgentsPart[]): Promise<string> => {
		const chosen = await chosenSectionsOf(subject, sections);
		if (subject.collection) return collectionAgentsMarkdown({ name: subject.collection.name, notebook, papers: chosen, note: subject.note(), parts });
		return agentsMarkdown({ paper: subject.papers[0], notebook, sections: chosen[0].sections, note: subject.note(), parts });
	};
	const notebookFileOf = (folder: string | null, name: unknown): string => {
		if (!folder || typeof name !== "string" || !isNotebookName(name) || !existsSync(join(folder, name))) throw new HttpError(404, "no such notebook");
		return name;
	};
	const notebookUnavailable = (): void => {
		if (options.demo) throw new HttpError(409, "notebooks need the installed version");
	};

	return {
		agentsParts,
		agentsText,
		contextStates,
		contextView,
		methodsFor,
		notebookFileOf,
		notebookSubject,
		notebookUnavailable,
		notebookWindow,
		outlineOf,
		get pythonMinor() { return pythonMinor; },
		set pythonMinor(value) { pythonMinor = value; },
		saveSubjectContext,
		windowOf,
		writeMethodsFile,
	};
}

export type NotebooksPart = ReturnType<typeof createNotebooks>;

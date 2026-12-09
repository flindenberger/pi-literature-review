/* Where the work on papers is kept: the folder of a paper or a collection
   for chats, reports, notes and notebooks, and the entries the History
   lists from them. */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { listConversations, loadConversationIn, saveConversationAt } from "../history.ts";
import type { DialogState } from "../dialog.ts";
import { NOTES_FILE, collectionNoteHome, deleteNoteIn, deletePaperNote, listNoteEntries, noteImageCount, type NoteHome, type PaperRef, paperNoteHome } from "../../notes.ts";
import { type Collection, cleanMembers, COLLECTION_NOTEBOOK_DIR, collectionDir, collectionKey, isCollectionKey, listCollections, readCollection } from "../../collections.ts";
import { listLibrary, readRunPayload } from "../files.ts";
import { deleteNotebookFolder, listNotebookEntries, notebookFolderByDir, listNotebooks } from "../../notebook.ts";
import { CHATS_PART, collectionFolderName, ensurePaperDir, folderCollectionName, NOTES_PART, REPORTS_PART, storePlaces, writePaperText } from "../../store.ts";
import { collectionForPapers, libraryWorkFolder } from "../../workfolder.ts";
import { HttpError, paperShortLabel, type ServerCore } from "./core.ts";
import type { LibraryPart } from "./library.ts";

/** The notes and notebooks the History lists: one entry per paper
 * folder and per collection, newest first. `key` names the entry for a
 * delete (a folder name, or "@<id>"); `open` is what the page opens
 * (a library base or "@<id>"), null when the paper left the library. */
interface WorkEntry {
	key: string;
	open: string | null;
	label: string;
	title: string;
	updated: string;
	papers: string[];
	images?: number;
	notebooks?: number;
	running?: boolean;
}

/** The work-folder part of one server. Its state: the remembered folder per chat. */
export function createWorkFolders(core: ServerCore, lib: LibraryPart) {
	const { cwd, deps, historyRoot, marimo, root } = core;
	const { libraryNow, liveBase, liveLibrary } = lib;
	const collectionForBases = (bases: string[], made = new Date()): Collection | null => {
		const papers = libraryNow();
		const byBase = new Map(papers.map((paper) => [paper.base, paper]));
		const doiOf = (paper: { doi?: string; arxiv_id?: string }) => paper.doi || (paper.arxiv_id ? `10.48550/arxiv.${paper.arxiv_id}` : "");
		const byDoi = new Map<string, string>();
		for (const paper of papers) if (doiOf(paper)) byDoi.set(doiOf(paper).toLowerCase(), paper.base);
		const members = bases.map((base) => byBase.get(base)).filter((paper) => paper !== undefined).map((paper) => ({ base: paper.base, doi: doiOf(paper), title: paper.title ?? "", authors: paper.authors ?? [], year: paper.year ?? null }));
		return collectionForPapers(root, members, made, { bases: new Set(byBase.keys()), byDoi });
	};
	/** paper.txt of a paper folder, from the index of this copy of the PDF
	 * (written when missing or older than the index). */
	const paperTextIn = (folder: string, base: string): void => {
		writePaperText(folder, join(storePlaces(root).index, `${base}.json`));
	};
	/** The page's name for ticked papers when it is no folder's name. */
	const COUNT_LABEL = /^\d+ (folder|paper)s?(, \d+ papers?)?$/;
	/** The folder the work on a scope is kept in: a paper's folder, the
	 * folder of a library folder ticked as a whole (its name is the scope
	 * label), a collection's folder, or the one folder of the whole
	 * library. Null when the papers are not in the library (any more). */
	const workFolderOf = (scope: string[] | "library" | undefined, label?: string, made?: Date): string | null => {
		const places = storePlaces(root);
		if (scope === "library" || scope === undefined) return libraryWorkFolder(root);
		if (!scope.length) return null;
		if (scope.length === 1) {
			const entry = libraryNow().find((paper) => paper.base === scope[0]);
			if (!entry) return null;
			const folder = join(places.papers, ensurePaperDir(root, { base: entry.base, doi: entry.doi || (entry.arxiv_id ? `10.48550/arxiv.${entry.arxiv_id}` : ""), title: entry.title ?? "", authors: entry.authors ?? [], year: entry.year ?? null, file: entry.file }));
			paperTextIn(folder, entry.base);
			return folder;
		}
		if (label && !COUNT_LABEL.test(label)) return join(places.collections, folderCollectionName(label));
		const collection = collectionForBases(scope, made);
		return collection ? collectionDir(root, collection.id) : null;
	};
	/** The work folder per scope, looked up once per scope (a conversation
	 * is saved after every change). */
	const workFolderCache = new Map<string, string | null>();
	const cachedWorkFolder = (scope: string[] | "library" | undefined, label?: string): string | null => {
		// A paper's or collection's folder is looked up in the library;
		// the other kinds are a name only.
		if (!Array.isArray(scope) || scope.length < 1 || (scope.length > 1 && label && !COUNT_LABEL.test(label))) return workFolderOf(scope, label);
		const key = JSON.stringify([scope, label ?? ""]);
		const cached = workFolderCache.get(key);
		if (cached && existsSync(cached)) return cached;
		const folder = workFolderOf(scope, label);
		if (folder) workFolderCache.set(key, folder);
		return folder;
	};
	/** Where a conversation is saved: searches in the history folder, a
	 * chat in the chats/ part of its papers' folder. */
	const chatDirOf = (title: string, state: DialogState, made?: Date): string => {
		if (title.startsWith("Search:")) return historyRoot;
		let folder: string | null = null;
		try {
			folder = made ? workFolderOf(state.answers?.scope, state.answers?.scopeLabel, made) : cachedWorkFolder(state.answers?.scope, state.answers?.scopeLabel);
		} catch { /* the history folder takes it */ }
		return folder ? join(folder, CHATS_PART) : historyRoot;
	};
	/** Every folder that holds conversations. */
	const chatDirs = (): string[] => {
		const places = storePlaces(root);
		const out = [historyRoot];
		for (const parent of [places.papers, places.collections]) {
			let names: string[] = [];
			try { names = readdirSync(parent); } catch { /* none yet */ }
			for (const name of names) if (existsSync(join(parent, name, CHATS_PART))) out.push(join(parent, name, CHATS_PART));
		}
		return out;
	};
	/** Chats and paper reports of the layout before papers/ go to their
	 * papers' folder (moved, not copied: a file is in one place at any
	 * time). Searches stay; so does what belongs to papers that left the
	 * library, or to another data folder. */
	const validDate = (iso: string): Date | undefined => {
		const date = new Date(iso);
		return Number.isNaN(date.getTime()) ? undefined : date;
	};
	const rehomeChatsAndReports = (): void => {
		const lines: string[] = [];
		const reportHome = new Map<string, string>();
		for (const summary of listConversations(historyRoot).conversations) {
			const entry = loadConversationIn([historyRoot], summary.id);
			if (!entry || entry.root !== root || entry.title.startsWith("Search:")) continue;
			// A collection made for an old chat carries the chat's day.
			const dir = chatDirOf(entry.title, entry.dialog, validDate(entry.started));
			if (dir === historyRoot) continue;
			saveConversationAt(dir, entry, [historyRoot]);
			lines.push(`history/${entry.id}.json -> ${dir}`);
		}
		// A report goes where the chat that wrote it lies.
		for (const dir of chatDirs()) {
			if (dir === historyRoot) continue;
			for (const summary of listConversations(dir).conversations) if (summary.report) reportHome.set(summary.report.name.replace(/\.html?$/i, ""), dirname(dir));
		}
		const old = join(root, "lit-synthesis");
		let names: string[] = [];
		try { names = readdirSync(old); } catch { /* no reports of the old layout */ }
		for (const file of names) {
			if (!file.toLowerCase().endsWith(".json")) continue;
			const name = file.slice(0, -5);
			let payload: Record<string, unknown>;
			try { payload = JSON.parse(readFileSync(join(old, file), "utf8")) as Record<string, unknown>; } catch { continue; }
			if (typeof payload.generated !== "string") continue;
			const one = typeof payload.paper === "string" ? payload.paper : payload.paper && typeof payload.paper === "object" ? String((payload.paper as { base?: unknown }).base ?? "") : "";
			const bases = Array.isArray(payload.papers)
				? payload.papers.map((paper) => (paper && typeof paper === "object" ? String((paper as { base?: unknown }).base ?? "") : "")).filter(Boolean)
				: one ? [one.replace(/\.pdf$/i, "")] : [];
			const folder = reportHome.get(name) ?? ((payload.scope as { library?: unknown } | undefined)?.library === true ? workFolderOf("library") : bases.length ? workFolderOf(bases, undefined, validDate(payload.generated)) : null);
			if (!folder) continue;
			const target = join(folder, REPORTS_PART);
			if (existsSync(join(target, file)) || existsSync(join(target, `${name}.html`))) continue;
			mkdirSync(target, { recursive: true });
			if (existsSync(join(old, `${name}.html`))) renameSync(join(old, `${name}.html`), join(target, `${name}.html`));
			renameSync(join(old, file), join(target, file));
			lines.push(`lit-synthesis/${name} -> ${target}`);
		}
		// lit-synthesis/ goes once its last report has moved.
		try {
			if (existsSync(old) && !readdirSync(old).length) rmSync(old, { recursive: true });
		} catch { /* it stays, empty */ }
		if (!lines.length) return;
		const system = storePlaces(root).system;
		mkdirSync(system, { recursive: true });
		const log = join(system, "migration.log");
		const stamp = new Date().toISOString();
		writeFileSync(log, (existsSync(log) ? readFileSync(log, "utf8") : "") + lines.map((line) => `${stamp}  ${line}\n`).join(""));
	};
	/** Where files are looked for: the store first, then the data folders
	 * of older conversations (from before the store, when everything lived
	 * in the working folder) -- so they still open with their lists and
	 * reports. Only folders that exist. */
	const dataRoots = (): string[] => {
		const roots = [root];
		for (const entry of listConversations(historyRoot).conversations) {
			if (entry.root && !roots.includes(entry.root) && (existsSync(join(entry.root, "lit-search")) || existsSync(storePlaces(entry.root).searches))) roots.push(entry.root);
		}
		return roots;
	};
	const runPayload = (name: string) => {
		for (const dir of dataRoots()) {
			const payload = readRunPayload(dir, name);
			if (payload) return payload;
		}
		return null;
	};

	/** The library paper a note belongs to (paper, DOI and title come from
	 * the library, never from the page) and every base in the library now
	 * (a renamed PDF's note may move only when its old base is gone). */
	const notePaper = (base: string): { paper: PaperRef; live: Set<string> } => {
		const papers = listLibrary(root, cwd, deps.matchLibrary(root)).papers;
		const entry = papers.find((candidate) => candidate.base === base);
		if (!entry) throw new HttpError(404, "this PDF is not in the library");
		const doi = entry.doi || (entry.arxiv_id ? `10.48550/arxiv.${entry.arxiv_id}` : "");
		return { paper: { base: entry.base, doi, title: entry.title ?? "", authors: entry.authors ?? [], year: entry.year ?? null, file: entry.file }, live: new Set(papers.map((candidate) => candidate.base)) };
	};
	/** A collection by its key "@<id>" (404 when there is none). */
	const collectionOf = (key: string): Collection => {
		const collection = isCollectionKey(key) ? readCollection(root, key.slice(1), liveLibrary()) : null;
		if (!collection) throw new HttpError(404, "no such collection");
		return collection;
	};
	/** Where the note of a paper base or a collection key "@<id>" lives. */
	const noteHome = (key: string): NoteHome => {
		if (key.startsWith("@")) return collectionNoteHome(root, collectionOf(key));
		const paper = notePaper(key).paper;
		const home = paperNoteHome(root, paper);
		return { ...home, prepare: () => { home.prepare?.(); paperTextIn(dirname(home.folder), paper.base); } };
	};
	/** A collection's notebook folder (absolute; it may not exist yet). */
	const collectionNotebookFolder = (collection: Collection): string => join(collectionDir(root, collection.id)!, COLLECTION_NOTEBOOK_DIR);
	/** A collection as the page lists it: key, name, member bases, what it holds. */
	const collectionView = (collection: Collection) => {
		const folder = collectionDir(root, collection.id)!;
		const nbFolder = collectionNotebookFolder(collection);
		return {
			key: collectionKey(collection.id),
			id: collection.id,
			name: collection.name,
			papers: collection.papers.map((paper) => paper.base),
			notes: existsSync(join(folder, NOTES_PART, NOTES_FILE)),
			notebooks: listNotebooks(nbFolder).length,
			created: collection.created,
			updated: collection.updated,
		};
	};
	const workLabels = () => {
		const papers = new Map(listLibrary(root, cwd, deps.matchLibrary(root)).papers.map((paper) => [paper.base, paper]));
		const label = (base: string, fallback: string) => {
			const paper = papers.get(base);
			return paper ? paperShortLabel({ title: paper.title ?? "", authors: paper.authors ?? [], year: paper.year ?? null }) || paper.title || base : fallback || base;
		};
		return { papers, label };
	};
	const newestFirst = (entries: WorkEntry[]) => entries.sort((a, b) => b.updated.localeCompare(a.updated));
	const noteEntries = (): WorkEntry[] => {
		const { papers, label } = workLabels();
		const out: WorkEntry[] = listNoteEntries(root).map((entry) => ({
			key: entry.dir,
			open: liveBase(papers, entry),
			label: label(liveBase(papers, entry) ?? entry.paper, entry.title),
			title: entry.title || entry.paper,
			updated: entry.updated,
			papers: entry.paper ? [entry.paper] : [],
			images: entry.images,
		}));
		for (const collection of listCollections(root, liveLibrary())) {
			const folder = join(collectionDir(root, collection.id)!, NOTES_PART);
			let time: number;
			try { time = statSync(join(folder, NOTES_FILE)).mtimeMs; } catch { continue; }
			const key = collectionKey(collection.id);
			out.push({ key, open: key, label: collection.name, title: collection.name, updated: new Date(time).toISOString(), papers: collection.papers.map((paper) => paper.base), images: noteImageCount(folder) });
		}
		return newestFirst(out);
	};
	const notebookEntries = (): WorkEntry[] => {
		const { papers, label } = workLabels();
		const out: WorkEntry[] = listNotebookEntries(root).map((entry) => ({
			key: entry.dir,
			open: liveBase(papers, entry),
			label: label(liveBase(papers, entry) ?? entry.paper, entry.title),
			title: entry.title || entry.paper,
			updated: entry.updated,
			papers: entry.paper ? [entry.paper] : [],
			notebooks: entry.files.length,
			running: marimo.running(entry.folder).length > 0,
		}));
		for (const collection of listCollections(root, liveLibrary())) {
			const folder = collectionNotebookFolder(collection);
			const files = listNotebooks(folder);
			if (!files.length) continue;
			const key = collectionKey(collection.id);
			out.push({ key, open: key, label: collection.name, title: collection.name, updated: files[0].updated, papers: collection.papers.map((paper) => paper.base), notebooks: files.length, running: marimo.running(folder).length > 0 });
		}
		return newestFirst(out);
	};
	/** Delete one note (paper folder or a collection's notes.md + images). */
	const deleteNoteEntry = (key: string): boolean => {
		if (key.startsWith("@")) {
			if (!isCollectionKey(key)) return false;
			const folder = collectionDir(root, key.slice(1));
			return folder ? deleteNoteIn(join(folder, NOTES_PART)) : false;
		}
		return deletePaperNote(root, key);
	};
	/** Delete one notebook folder (paper or collection); its marimo processes stop first. */
	const deleteNotebookEntry = (key: string): boolean => {
		let folder: string | null;
		if (key.startsWith("@")) {
			const collection = isCollectionKey(key) ? readCollection(root, key.slice(1)) : null;
			folder = collection ? collectionNotebookFolder(collection) : null;
		} else folder = notebookFolderByDir(root, key);
		if (!folder) return false;
		marimo.stopFolder(folder);
		return deleteNotebookFolder(folder);
	};
	/** The folder name of a new collection: today and the first authors of
	 * its papers, in the order chosen (store.ts collectionFolderName). */
	const collectionFolderFor = (bases: string[]): string => {
		const papers = new Map(listLibrary(root, cwd, deps.matchLibrary(root)).papers.map((paper) => [paper.base, paper]));
		return collectionFolderName(new Date(), bases.map((base) => ({ base, authors: papers.get(base)?.authors ?? [] })));
	};
	/** Members from a request: library papers only, DOI and title from the library. */
	const collectionMembers = (list: unknown): Array<{ base: string; doi?: string; title?: string }> => {
		const wanted = Array.isArray(list) ? list.filter((base): base is string => typeof base === "string") : [];
		const papers = new Map(listLibrary(root, cwd, deps.matchLibrary(root)).papers.map((paper) => [paper.base, paper]));
		return cleanMembers(wanted.map((base) => papers.get(base)).filter((paper) => paper !== undefined).map((paper) => ({
			base: paper.base,
			doi: paper.doi || (paper.arxiv_id ? `10.48550/arxiv.${paper.arxiv_id}` : ""),
			title: paper.title ?? "",
		})));
	};

	return {
		chatDirOf,
		chatDirs,
		collectionFolderFor,
		collectionMembers,
		collectionNotebookFolder,
		collectionOf,
		collectionView,
		dataRoots,
		deleteNoteEntry,
		deleteNotebookEntry,
		noteEntries,
		noteHome,
		notePaper,
		notebookEntries,
		paperTextIn,
		rehomeChatsAndReports,
		runPayload,
		workFolderCache,
		workFolderOf,
	};
}

export type WorkFoldersPart = ReturnType<typeof createWorkFolders>;

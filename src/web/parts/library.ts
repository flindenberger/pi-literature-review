/* The library as the server sees it: the list of papers, PDF folders that
   moved, PDFs taken in, the embedding check and the background index. */
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { llmConfig, outerFolders, pdfFolders, replacePdfFolder } from "../../config.ts";
import type { WorkFacts } from "../../sources/openalex.ts";
import { chatPool } from "../../synthesis.ts";
import { libraryFiles } from "../../corpus.ts";
import { inboxDir, pdfBase } from "../../library.ts";
import { findMovedFolder, knownPdfPaths, moveFolderRecords } from "../../folderfix.ts";
import type { DoctorState } from "../../doctor.ts";
import { Indexer } from "../indexer.ts";
import type { LiveLibrary } from "../../collections.ts";
import { indexSummary, listLibrary } from "../files.ts";
import type { HeadFacts } from "../../notebook.ts";
import { storePlaces } from "../../store.ts";
import { HttpError, errorMessage, samePdf, uploadName, type ServerCore } from "./core.ts";

/** The library part of one server. Its state: the remembered list, the embedding check's result, the background indexer. */
export function createLibrary(core: ServerCore) {
	const { connections, cwd, deps, jobs, options, provider, root } = core;
	let embedState: DoctorState | null = null;

	/** The embedding model must exist before index, report and chat jobs;
	 * the Settings page offers the pull. */
	const requireEmbedding = async (signal: AbortSignal): Promise<void> => {
		const state = await deps.checkEmbedModel(signal);
		embedState = state;
		if (state.state === "ok" || state.state === "not-ollama") return;
		if (state.state === "missing") {
			throw new Error(`embedding model ${state.model} is not available at ${state.baseUrl} -- fetch it on the Settings page (or run: ollama pull ${state.model})`);
		}
		throw new Error(`embedding server ${state.baseUrl} is unreachable (${state.error}) -- start it or change the address on the Settings page`);
	};

	/* Background indexing: every PDF of the library without an index gets
	 * one, while no chat or report runs; progress goes to the page as SSE
	 * event "index" and into GET /api/library. */
	const indexDir = storePlaces(root).index;
	/** A job that reads or writes indexes (the background pass waits for it). */
	const readsIndexes = (): boolean => jobs.snapshot().running.some((job) => job.kind === "chat" || job.kind === "report" || job.kind === "chat-report" || job.kind === "index" || job.kind === "selection");
	const indexer = new Indexer({
		ready: requireEmbedding,
		pool: async (signal) => chatPool(await deps.ensureLibrary(root, () => {}, signal)),
		isIndexed: (paper) => {
			const summary = indexSummary(join(indexDir, `${paper.base}.json`));
			return Boolean(summary && summary.key === paper.key && summary.model === llmConfig().embedModel);
		},
		indexOne: async (paper, signal) => {
			const wiring = provider.wiring();
			const outcome = await deps.ensureIndexed([paper], indexDir, llmConfig().embedModel, (texts, s) => wiring.backend.embed(texts, s), { onProgress: () => {}, signal });
			return outcome.failures[0]?.reason ?? null;
		},
		busy: () => readsIndexes(),
		fileStamp: (file) => {
			try {
				const info = statSync(file);
				return `${info.size}:${info.mtimeMs}`;
			} catch {
				return "";
			}
		},
		sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
	});
	indexer.subscribe((status) => {
		for (const connection of connections) connection.send("index", status);
	});
	/** Number and total size of the index files (Settings, "Saved data"). */
	const indexUsage = (): { dir: string; count: number; bytes: number } => {
		let count = 0;
		let bytes = 0;
		try {
			for (const name of readdirSync(indexDir)) {
				if (!name.endsWith(".json")) continue;
				count++;
				bytes += statSync(join(indexDir, name)).size;
			}
		} catch {
			// no index folder yet
		}
		return { dir: indexDir, count, bytes };
	};
	/** Start (or queue) a background pass; a no-op without the option. */
	const kickIndex = (): void => {
		if (options.backgroundIndex) indexer.kick();
	};

	/** PDF folders renamed or moved in the file manager: a configured
	 * folder that no longer exists is looked for next to its old place
	 * (folderfix.ts); found, the config and the store's records follow.
	 * A folder not found stays listed as missing; the next look waits
	 * 30 s. Not while the folders come from the environment, not in the
	 * demo. */
	const folderLookedAt = new Map<string, number>();
	const relinkFolder = (from: string, to: string): void => {
		replacePdfFolder(from, to);
		moveFolderRecords(root, from, to);
		libraryMemo = null;
		kickIndex();
	};
	const healFolders = (): { missing: string[]; renamed: Array<{ from: string; to: string }> } => {
		const renamed: Array<{ from: string; to: string }> = [];
		if (options.demo || process.env.PI_LITERATURE_REVIEW_PDF_FOLDERS !== undefined) return { missing: [], renamed };
		const isDir = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };
		let known: string[] | null = null;
		for (const folder of pdfFolders()) {
			if (isDir(folder)) { folderLookedAt.delete(folder); continue; }
			if (Date.now() - (folderLookedAt.get(folder) ?? 0) < 30_000) continue;
			folderLookedAt.set(folder, Date.now());
			known ??= knownPdfPaths(root);
			const found = findMovedFolder(root, folder, pdfFolders(), known);
			if (!found) continue;
			relinkFolder(folder, found);
			folderLookedAt.delete(folder);
			renamed.push({ from: folder, to: found });
		}
		return { missing: outerFolders(pdfFolders()).filter((folder) => !isDir(folder)), renamed };
	};

	/** Copy one PDF into the inbox ("Added Documents"). A PDF the library already
	 * holds (byte for byte, in any folder or the inbox) is not copied
	 * again: the existing paper is used. The name must not clash with a PDF
	 * already in the library (the earlier folder would win and hide it). */
	const importPdf = (bytes: Buffer, wantedName: string): { base: string; file: string; existing?: boolean } => {
		if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new HttpError(400, "not a PDF file");
		const inbox = inboxDir(root);
		mkdirSync(inbox, { recursive: true });
		const files = libraryFiles(root, { cwd }).files;
		const same = samePdf(files, bytes);
		if (same) return { base: pdfBase(same), file: same, existing: true };
		const taken = new Set(files.map((file) => pdfBase(file).toLowerCase()));
		let name = uploadName(wantedName);
		const stem = name.slice(0, -4);
		for (let n = 2; taken.has(name.slice(0, -4).toLowerCase()) || existsSync(join(inbox, name)); n++) name = `${stem}_${n}.pdf`;
		writeFileSync(join(inbox, name), bytes);
		return { base: name.slice(0, -4), file: join(inbox, name) };
	};
	const workFactsCache = new Map<string, { at: number; facts: WorkFacts | null }>();
	/* ---- where the work on papers is kept (store.ts): one folder per
	 * paper, one per set of several papers (a collection) ---- */

	/** The collection of exactly these library papers, made when there is
	 * none yet (named after its papers' first authors and years). */
	/** The library's papers, read at most once in three seconds (a
	 * conversation is saved after every change; the start moves many). */
	let libraryMemo: { at: number; papers: ReturnType<typeof listLibrary>["papers"] } | null = null;
	const libraryNow = () => {
		if (!libraryMemo || Date.now() - libraryMemo.at > 3_000) libraryMemo = { at: Date.now(), papers: listLibrary(root, cwd, deps.matchLibrary(root)).papers };
		return libraryMemo.papers;
	};

	/** OpenAlex facts of a paper (journal, citations ...), cached 6 hours;
	 * a single-work lookup costs no credits. */
	const paperFacts = async (doi: string): Promise<{ openalex: WorkFacts | null; checked: string | null; error: string | null }> => {
		if (!doi) return { openalex: null, checked: null, error: null };
		let openalex: WorkFacts | null = null;
		let error: string | null = null;
		const cached = workFactsCache.get(doi.toLowerCase());
		if (cached && Date.now() - cached.at < 6 * 3600_000) ({ facts: openalex } = cached);
		else {
			try {
				openalex = await deps.workFacts(doi, AbortSignal.timeout(15_000));
				workFactsCache.set(doi.toLowerCase(), { at: Date.now(), facts: openalex });
			} catch (failure) {
				error = errorMessage(failure);
			}
		}
		const checked = new Date(workFactsCache.get(doi.toLowerCase())?.at ?? Date.now()).toISOString();
		return { openalex, checked, error };
	};
	/** The notebook head's OpenAlex part (journal, citations); null when
	 * OpenAlex is not reachable, so the head still gets the library details. */
	const headFacts = async (doi: string): Promise<HeadFacts | null> => {
		const { openalex, checked } = await paperFacts(doi);
		return openalex ? { venue: openalex.venue || null, citations: openalex.cited_by, checked } : null;
	};
	/** The library as collections.ts sees it (bases, bases by DOI). */
	const liveLibrary = (): LiveLibrary => {
		const papers = listLibrary(root, cwd, deps.matchLibrary(root)).papers;
		const byDoi = new Map<string, string>();
		for (const paper of papers) {
			const doi = paper.doi || (paper.arxiv_id ? `10.48550/arxiv.${paper.arxiv_id}` : "");
			if (doi) byDoi.set(doi.toLowerCase(), paper.base);
		}
		return { bases: new Set(papers.map((paper) => paper.base)), byDoi };
	};
	/** These bases and every other copy of their papers in the library (a
	 * paper's note and notebooks belong to all its copies). */
	const withCopies = (bases: string[]): string[] => {
		const papers = listLibrary(root, cwd, deps.matchLibrary(root)).papers;
		const doiOf = (paper: { doi?: string; arxiv_id?: string }) => (paper.doi || (paper.arxiv_id ? `10.48550/arxiv.${paper.arxiv_id}` : "")).toLowerCase();
		const wanted = new Set(bases);
		const dois = new Set(papers.filter((paper) => wanted.has(paper.base)).map(doiOf).filter(Boolean));
		return [...new Set([...bases, ...papers.filter((paper) => dois.has(doiOf(paper))).map((paper) => paper.base)])];
	};
	/** The copy of an entry's paper that is in the library now (the one the
	 * entry was made with first), null when none is. */
	const liveBase = (papers: Map<string, unknown>, entry: { paper: string; bases: string[] }): string | null =>
		[entry.paper, ...entry.bases].find((base) => base && papers.has(base)) ?? null;

	return {
		get embedState() { return embedState; },
		set embedState(value) { embedState = value; },
		headFacts,
		healFolders,
		importPdf,
		indexDir,
		indexUsage,
		indexer,
		kickIndex,
		libraryNow,
		liveBase,
		liveLibrary,
		paperFacts,
		readsIndexes,
		relinkFolder,
		requireEmbedding,
		withCopies,
	};
}

export type LibraryPart = ReturnType<typeof createLibrary>;

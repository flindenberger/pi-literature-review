/* What every part of the web server shares: its options, the store's
   place, the engine calls (WebDeps), the job runner, the open pages,
   addresses of files, and the small HTTP helpers. */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, join } from "node:path";
import { llmConfig, rememberDownloadDir } from "../../config.ts";
import { canPickFolder, pickFiles, pickFolder } from "../../folderpick.ts";
import { type AuthorFacts, lookupAuthorFacts, lookupTopWorkDoi, lookupWorkAuthors, lookupWorkFacts, type WorkFacts } from "../../sources/openalex.ts";
import { type Employment, lookupOrcidByDoi, lookupOrcidEmployments, type OrcidPerson } from "../../sources/orcid.ts";
import { ensureLibrary, runChatReport, runReport, runRound, type ChatAnswer, type ChatDeps, type ChatReport, type ChatReportOptions, type ChatOptions, type ReportOptions, type SynthReport } from "../../synthesis.ts";
import { ensureIndexed, type LibraryMatch, type LibraryPaper, matchLibrary, realCorpusDeps } from "../../corpus.ts";
import { checkEmbedModel, type DoctorState, pullEmbedModel } from "../../doctor.ts";
import { fetchAuthorMetrics, fetchJournalScores } from "../../enrich.ts";
import { writeNetworkPage } from "../../network.ts";
import { htmlPathFor, jsonPathFor, outputRoot, synthReportName, writeRunOutputs } from "../../output.ts";
import type { ModelProvider } from "../../provider.ts";
import { blockCachePath } from "../blockcache.ts";
import { historyDir } from "../history.ts";
import { searchLabel, renderPaperChatReportHtml, renderSynthReportHtml, webPdfHref } from "../../render.ts";
import { runSearch, type SearchOptions, type SearchPayload } from "../../search.ts";
import { runSelection, type SelectionRunOptions } from "../../selection.ts";
import { listsForTopic } from "../../sources/ecosystems.ts";
import { type AuthorMatch, autocompleteAuthors, autocompleteSources, type JournalMatch, authorFacets, type FacetPage, type FacetScope, journalFacets } from "../../sources/openalex.ts";
import { MarimoManager } from "../marimo.ts";
import { relayModelNames } from "../nbrelay.ts";
import { REPORTS_PART } from "../../store.ts";
import { notebookSandbox } from "../../config.ts";
import { JobBusyError, JobRunner } from "../jobs.ts";
import type { SseConnection } from "../sse.ts";

/** Engine calls the routes make; every one replaceable for offline tests. */
export interface WebDeps {
	runSearch: (options: SearchOptions) => Promise<SearchPayload>;
	writeSearch: (payload: SearchPayload) => { htmlPath: string; jsonPath: string };
	runSelection: (options: SelectionRunOptions) => ReturnType<typeof runSelection>;
	ensureLibrary: (root: string, onWarn: (message: string) => void, signal?: AbortSignal) => Promise<LibraryMatch>;
	matchLibrary: (root: string) => LibraryMatch;
	ensureIndexed: (papers: LibraryPaper[], indexDir: string, embedModel: string, embed: (texts: string[], signal?: AbortSignal) => Promise<number[][]>, options: { force?: boolean; onProgress: (message: string) => void; signal: AbortSignal }) => Promise<{ indexed: number; failures: Array<{ file: string; reason: string }> }>;
	runReport: (options: ReportOptions, deps?: ChatDeps) => Promise<SynthReport>;
	/** `htmlPath` names the file; without it the default place is used. */
	writeReport: (report: SynthReport, htmlPath?: string) => { htmlPath: string; jsonPath: string };
	runRound: (options: ChatOptions, deps?: ChatDeps) => Promise<ChatAnswer>;
	runChatReport: (options: ChatReportOptions, deps?: ChatDeps) => Promise<ChatReport>;
	writeChatReport: (report: ChatReport, htmlPath?: string) => { htmlPath: string; jsonPath: string };
	journalFacets: (query: string, limit: number, scope: FacetScope) => Promise<FacetPage>;
	journalScores: (ids: string[]) => Promise<Map<string, number>>;
	authorFacets: (query: string, limit: number, scope: FacetScope) => Promise<FacetPage>;
	authorMetrics: (ids: string[]) => Promise<Map<string, { cites?: number; works?: number; hIndex?: number; topics?: string[]; institution?: string }>>;
	/** DOI of an author's most cited work (the ORCID fallback without a card). */
	topWorkDoi: (authorId: string, signal?: AbortSignal) => Promise<string>;
	autocompleteAuthors: (prefix: string, signal: AbortSignal) => Promise<AuthorMatch[]>;
	autocompleteJournals: (prefix: string, signal: AbortSignal) => Promise<JournalMatch[]>;
	listsForTopic: (topic: string, signal: AbortSignal) => Promise<{ lists: number; names: string[] } | null>;
	checkEmbedModel: (signal?: AbortSignal) => Promise<DoctorState>;
	pullEmbedModel: (onProgress: (line: string) => void, signal: AbortSignal) => Promise<void>;
	/** True when an HTTP server answers at the address (any status), false
	 * on a network error (nothing listening, timeout). */
	probe: (baseUrl: string, signal: AbortSignal) => Promise<boolean>;
	/** The system's folder window: the chosen folder, null on cancel;
	 * throws when no window exists here (canPick false). */
	pickFolder: (title: string, start: string) => Promise<string | null>;
	/** The system's "open PDF files" window: the chosen paths ([] = cancelled). */
	pickFiles: (title: string, start: string) => Promise<string[]>;
	/** OpenAlex facts of one work by DOI (citations, venue, access, abstract). */
	workFacts: (doi: string, signal?: AbortSignal) => Promise<WorkFacts | null>;
	/** The authors of one work by DOI (OpenAlex ids and names). */
	workAuthors: (doi: string, signal?: AbortSignal) => Promise<Array<{ id: string; name: string; raw: string }>>;
	/** One OpenAlex author record. */
	authorFacts: (id: string, signal?: AbortSignal) => Promise<AuthorFacts | null>;
	/** Current employments from the public ORCID record. */
	orcidEmployments: (orcid: string, signal?: AbortSignal) => Promise<Employment[]>;
	/** ORCID records that list a DOI among their own works. */
	orcidByDoi: (doi: string, signal?: AbortSignal) => Promise<OrcidPerson[]>;
	canPickFolder: () => boolean;
	/** Keep the download folder for next time and read it as a PDF folder. */
	rememberDownloadDir: (folder: string) => void;
}

/** The port the interface asks for first (see WebServerOptions.preferPort). */
export const DEFAULT_WEB_PORT = 37619;

export interface WebServerOptions {
	/** Data root (lit-search/ ... live here); default outputRoot(). */
	root?: string;
	/** Working directory for the loose-PDF folder chain; default process.cwd(). */
	cwd?: string;
	/** Folder of the conversation history; default historyDir() (next to the configuration file). */
	historyDir?: string;
	/** File of the saved keyword blocks; default blockCachePath() (next to the configuration file). */
	blockCacheFile?: string;
	/** 0 (default) = any free port. */
	port?: number;
	/** Tried first when `port` is not given; taken already = any free port.
	 * A browser keeps its settings per address, so the same port from start
	 * to start keeps zoom, widths and the opened rail lists. */
	preferPort?: number;
	token?: string;
	provider: ModelProvider;
	deps?: Partial<WebDeps>;
	/** Called after /api/stop closed the server (the pi command clears its handle). */
	onStop?: () => void;
	/** Index the library's PDFs in the background (server start, folder
	 * added, upload, download). Off by default (tests); the CLI and the pi
	 * command turn it on. */
	backgroundIndex?: boolean;
	/** Mount path in front of every address the server hands out ("" =
	 * the root; the browser demo lives below a folder). Requests arrive
	 * with or without it. */
	basePath?: string;
	/** The browser demo: /api/state says so, and the page offers the
	 * installation where the demo cannot act (no model, no disk). */
	demo?: boolean;
	/** The browser demo's recorded paper chat: these questions are answered
	 * (from the recording the injected runRound / runReport play back) and
	 * offered as the chat box's examples. */
	chatReplay?: { questions: string[]; recordedWith: string; paper: { base: string; label: string } };
}

export interface WebServer {
	url: string;
	port: number;
	token: string;
	root: string;
	close(): Promise<void>;
}
export const AUTHOR_MATCH_LIMIT = 6;
export const LOOKUP_TIMEOUT_MS = 8_000;
export const PDF_ROUTE = "/pdf";

export function realWebDeps(): WebDeps {
	return {
		runSearch,
		// The browser shows the run as cards from the JSON; the HTML report
		// is written on the user's click (POST /api/runs/report), so only the
		// sidecar and the network page land here. htmlPath names the file a
		// click would write.
		writeSearch: (payload) => {
			const htmlPath = htmlPathFor(outputRoot(), payload.generated, searchLabel(payload).replace(/ \(no query\)$/, ""), (path) => existsSync(path) || existsSync(jsonPathFor(path)));
			const jsonPath = jsonPathFor(htmlPath);
			mkdirSync(dirname(htmlPath), { recursive: true });
			writeFileSync(jsonPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
			writeNetworkPage(htmlPath);
			return { htmlPath, jsonPath };
		},
		runSelection,
		ensureLibrary: async (root, onWarn, signal) => (await ensureLibrary(root, onWarn, { signal })).match,
		matchLibrary: (root) => matchLibrary(root, () => {}),
		ensureIndexed: async (papers, indexDir, embedModel, embed, options) => {
			const { indexes, failures } = await ensureIndexed(papers, indexDir, embedModel, realCorpusDeps(embed), options);
			return { indexed: indexes.length, failures };
		},
		runReport,
		writeReport: (report, htmlPath) => writeRunOutputs(renderSynthReportHtml(report), report, htmlPath, "lit-synthesis", synthReportName(report.papers)),
		runRound,
		runChatReport,
		writeChatReport: (report, htmlPath) => writeRunOutputs(renderPaperChatReportHtml(report), report, htmlPath, "lit-synthesis"),
		journalFacets,
		journalScores: (ids) => fetchJournalScores(ids, () => {}),
		authorFacets,
		authorMetrics: (ids) => fetchAuthorMetrics(ids, () => {}),
		autocompleteAuthors,
		autocompleteJournals: autocompleteSources,
		listsForTopic: async (topic, signal) => {
			const lists = await listsForTopic(topic, signal);
			return { lists: lists.length, names: lists.slice(0, 2).map((list) => list.slug.split("/")[1] ?? list.slug) };
		},
		checkEmbedModel: (signal) => checkEmbedModel(llmConfig(), fetch, signal),
		pullEmbedModel: (onProgress, signal) => pullEmbedModel(llmConfig(), onProgress, fetch, signal),
		probe: probeServer,
		pickFolder,
		pickFiles,
		workFacts: lookupWorkFacts,
		workAuthors: lookupWorkAuthors,
		authorFacts: lookupAuthorFacts,
		orcidEmployments: lookupOrcidEmployments,
		orcidByDoi: lookupOrcidByDoi,
		topWorkDoi: lookupTopWorkDoi,
		canPickFolder,
		rememberDownloadDir,
	};
}

/** Is a server listening at a model address? One GET of `<base>/models`
 * (OpenAI-compatible servers, llama.cpp and Ollama all answer it); any
 * HTTP status counts as alive, only a network error as down. */
async function probeServer(baseUrl: string, signal: AbortSignal): Promise<boolean> {
	try {
		const response = await fetch(`${baseUrl.replace(/\/+$/, "")}/models`, { signal });
		await response.body?.cancel();
		return true;
	} catch {
		return false;
	}
}

export class HttpError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

export function json(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
	res.end(JSON.stringify(body));
}

/** The raw request body (an uploaded PDF), up to `limit` bytes. */
export function readRawBody(req: IncomingMessage, limit: number): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > limit) {
				reject(new HttpError(413, `file larger than ${Math.round(limit / 1_000_000)} MB`));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => resolve(Buffer.concat(chunks)));
		req.on("error", reject);
	});
}

/** A library paper in words: "“Title” (Smith et al., 2021)" from its
 * metadata; "this PDF" when it has none (a file name reads badly). Pure. */
/** The short form for History: "Lee and Kim 2021 · Title"; null without
 * metadata (the first question names the chat then). Pure. */
export function paperShortLabel(paper: { title: string; authors: string[]; year: string | null }): string | null {
	if (!paper.title) return null;
	const last = (name: string) => name.trim().split(/\s+/).pop() ?? name;
	const who = paper.authors.length ? `${last(paper.authors[0])}${paper.authors.length > 2 ? " et al." : paper.authors.length === 2 ? ` and ${last(paper.authors[1])}` : ""}` : "";
	return `${[who, paper.year].filter(Boolean).join(" ")}${who || paper.year ? " · " : ""}${paper.title}`;
}

export function paperLabel(paper: { base: string; title: string; authors: string[]; year: string | null }): string {
	if (!paper.title) return "this PDF";
	const last = (name: string) => name.trim().split(/\s+/).pop() ?? name;
	const who = paper.authors.length ? `${last(paper.authors[0])}${paper.authors.length > 2 ? " et al." : paper.authors.length === 2 ? ` and ${last(paper.authors[1])}` : ""}` : "";
	const meta = [who, paper.year].filter(Boolean).join(", ");
	return `“${paper.title}”${meta ? ` (${meta})` : ""}`;
}

/** The library file with exactly these bytes, if any (only files of the
 * same size are read). */
export function samePdf(files: string[], bytes: Buffer): string | undefined {
	for (const file of files) {
		try {
			if (statSync(file).size === bytes.length && readFileSync(file).equals(bytes)) return file;
		} catch {
			// A file that vanished or cannot be read is no match.
		}
	}
	return undefined;
}

/** A dropped file's name made safe for the inbox: letters, digits and a
 * few marks kept, everything else "_", ".pdf" at the end. Pure. */
/** PDFs in a folder and its subfolders, as the library would read it
 * (hidden folders skipped, depth and count capped). */
export function countPdfs(folder: string, depth = 6, cap = 5000): number {
	let count = 0;
	const walk = (dir: string, level: number): void => {
		if (count >= cap || level > depth) return;
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			if (entry.isDirectory()) walk(join(dir, entry.name), level + 1);
			else if (/\.pdf$/i.test(entry.name) && ++count >= cap) return;
		}
	};
	walk(folder, 0);
	return count;
}

export function uploadName(name: string): string {
	const stem = name.replace(/\.pdf$/i, "").replace(/[^\p{L}\p{N} ._()-]+/gu, "_").replace(/\s+/g, " ").replace(/^[ ._]+|[ ._]+$/g, "").slice(0, 120);
	return `${stem || "dropped"}.pdf`;
}

export function readBody(req: IncomingMessage, limit = 2_000_000): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > limit) {
				reject(new HttpError(413, "request body too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			const text = Buffer.concat(chunks).toString("utf8");
			if (!text.trim()) return resolve({});
			try {
				resolve(JSON.parse(text));
			} catch {
				reject(new HttpError(400, "request body is not JSON"));
			}
		});
		req.on("error", reject);
	});
}

/** The loopback hosts a request may name (DNS-rebinding guard). Pure. */
export function hostAllowed(host: string | undefined, port: number): boolean {
	if (!host) return false;
	const normalized = host.trim().toLowerCase();
	return normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}` || normalized === `[::1]:${port}`;
}

/** Session id for the browser's chat rounds: readable, unique per server
 * start, distinct from pi's UUIDs. */
export function webSessionId(now = new Date()): string {
	return `web-${now.toISOString().slice(0, 10)}-${randomBytes(2).toString("hex")}`;
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** One request as a route sees it. `route` is method and path, e.g. "GET /api/state". */
export interface RouteCall { req: IncomingMessage; res: ServerResponse; url: URL; path: string; method: string; route: string }

/** Routes of one file: "METHOD /api/path" -> what answers it. */
export type Routes = Record<string, (call: RouteCall) => unknown>;

/** The same answer under several routes. */
export function each(keys: string[], handler: (call: RouteCall) => unknown): Routes {
	return Object.fromEntries(keys.map((key) => [key, handler]));
}

/** The shared base of one server: made first, handed to every other part. */
export function createCore(options: WebServerOptions) {
	const root = options.root ?? outputRoot();
	const cwd = options.cwd ?? process.cwd();
	const token = options.token ?? randomBytes(16).toString("hex");
	const provider = options.provider;
	const deps: WebDeps = { ...realWebDeps(), ...(options.deps ?? {}) };
	const jobs = new JobRunner();
	const connections = new Set<SseConnection>();
	let port = 0;

	const basePath = (options.basePath ?? "").replace(/\/+$/, "");
	const pdfHref = webPdfHref(`${basePath}${PDF_ROUTE}`);
	/** Report pages served to the browser link their citations to the
	 * interface's PDF viewer, which highlights the passage in every browser. */
	const viewerPdfHref: typeof pdfHref = (path, page, snippet) => {
		const href = pdfHref(path, page, snippet);
		const cut = href.indexOf("#");
		const file = cut < 0 ? href : href.slice(0, cut);
		return `${basePath}/static/pdfview.html?file=${encodeURIComponent(file)}${cut < 0 ? "" : href.slice(cut)}`;
	};
	const fileUrl = (htmlPath: string): string => {
		const name = htmlPath.split(/[\\/]/).pop() ?? "";
		// Paper reports keep their address whichever report folder holds them.
		const stage = htmlPath.includes(`${join(root, "lit-synthesis")}`) || basename(dirname(htmlPath)) === REPORTS_PART ? "lit-synthesis" : "lit-search";
		return `${basePath}/files/${stage}/${encodeURIComponent(name)}`;
	};

	/** Conversation id per job the dialog started: the outcome goes to that
	 * conversation, open or parked (see applyTo below). */
	const jobOwner = new Map<string, string>();

	/** Starting a job answers 409 when the runner refuses it (a single
	 * kind already running, or the cap of parallel jobs reached). */
	const startJob: JobRunner["start"] = (kind, label, work) => {
		try {
			return jobs.start(kind, label, work);
		} catch (error) {
			if (error instanceof JobBusyError) throw new HttpError(409, error.message);
			throw error;
		}
	};

	/* ---------------- conversation history ---------------- */

	/** Conversations live as JSON snapshots in the history folder
	 * (history.ts); the current one is the live `dialog`, saved after every
	 * change once it has a title. "+" starts an empty conversation under a
	 * new id; opening an entry loads its file. A conversation without a
	 * request or question (only chip clicks) has no title and is never
	 * saved. */
	const historyRoot = options.historyDir ?? historyDir();
	const blockCacheFile = options.blockCacheFile ?? blockCachePath();

	/* ---------------- paper notebooks (marimo; notebook.ts, marimo.ts) ---------------- */

	const marimo = new MarimoManager({
		store: root,
		relayUrl: (key) => `http://127.0.0.1:${port}/nb-llm/${key}/v1`,
		modelNames: async () => relayModelNames(),
		sandbox: () => notebookSandbox(),
	});

	return {
		basePath,
		blockCacheFile,
		connections,
		cwd,
		deps,
		fileUrl,
		historyRoot,
		jobOwner,
		jobs,
		marimo,
		options,
		pdfHref,
		get port() { return port; },
		set port(value) { port = value; },
		provider,
		root,
		startJob,
		token,
		viewerPdfHref,
	};
}

export type ServerCore = ReturnType<typeof createCore>;

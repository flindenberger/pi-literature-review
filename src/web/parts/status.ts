/* What the page reads as the server's state: models and whether they
   answer, counts, the notebook model. */
import { CODE_SEARCHERS } from "../../codesearch.ts";
import { configPath, configuredGenerateModel, llmConfig, s2ApiKey, storedConfigView, thinkingFor, thinkingSetting, type ThinkingSetting } from "../../config.ts";
import type { ProviderStatus } from "../../provider.ts";
import { webEngine } from "../../sources/websearch.ts";
import { keyRequirement, SEARCHERS } from "../../search.ts";
import { contactMailto } from "../../types.ts";
import { listLibrary, listReports, listSearchRuns, listSessions } from "../files.ts";
import { notebookModel, notebookThinking } from "../../config.ts";
import { QUERY_BLOCK_MAX, QUERY_BLOCK_MIN } from "../intake.ts";
import { errorMessage, type ServerCore } from "./core.ts";
import type { LibraryPart } from "./library.ts";
import type { JobStartsPart } from "./jobstarts.ts";

/** Addresses on this machine: probed for the rail's status dots. */
const LOCAL_URL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:|\/|$)/i;

/** The status part of one server (no state of its own). */
export function createStatus(core: ServerCore, lib: LibraryPart, starts: JobStartsPart) {
	const { basePath, cwd, deps, jobs, options, provider, root } = core;

	/* ---------------- state and listings ---------------- */

	/** Local model servers are probed on every state read (1.5 s cap each)
	 * so the rail shows red when llama.cpp or Ollama is not running;
	 * remote services are not probed (null). */
	const reachability = async (status: ProviderStatus): Promise<{ modelReachable: boolean | null; embeddingsReachable: boolean | null }> => {
		const check = async (url: string | null): Promise<boolean | null> => {
			if (!url || !LOCAL_URL.test(url)) return null;
			return deps.probe(url, AbortSignal.timeout(1500));
		};
		const [modelReachable, embeddingsReachable] = await Promise.all([check(status.model ? status.baseUrl : null), check(status.embeddingsBaseUrl)]);
		return { modelReachable, embeddingsReachable };
	};
	/** The Coding Notebook LLM: name, local or not, whether a local server
	 * answers (null = online or not probeable), own choice or the LLM. */
	const notebookLlmStatus = async (): Promise<{ model: string | null; local?: boolean; reachable?: boolean | null; own?: boolean; thinking: ThinkingSetting; error: string | null }> => {
		const thinking = notebookThinking();
		if (!provider.notebookTarget) return { model: null, thinking, error: "this interface has no notebook model" };
		let target;
		try {
			target = await provider.notebookTarget();
		} catch (error) {
			return { model: null, thinking, error: errorMessage(error) };
		}
		const reachable = target.kind === "openai" && target.local ? await deps.probe(target.v1, AbortSignal.timeout(1500)) : null;
		return { model: target.label, local: target.local, reachable, own: Boolean(notebookModel()), thinking, error: null };
	};

	/** The three model rows of the Settings: what runs each role, where,
	 * and whether a local server answers (null = remote, not probed). */
	const modelRows = async () => {
		const status = provider.status();
		const cfg = llmConfig();
		const check = async (url: string | null): Promise<boolean | null> => (url && LOCAL_URL.test(url) ? deps.probe(url, AbortSignal.timeout(1500)) : null);
		const generateBase = cfg.generateBaseUrl || cfg.baseUrl;
		const generation = configuredGenerateModel() || (status.kind === "endpoint" ? cfg.generateModel : "");
		const embedBase = cfg.embedBaseUrl || cfg.baseUrl;
		const [llmOk, generationOk, embedOk, notebook] = await Promise.all([
			check(status.model ? status.baseUrl : null),
			check(generation ? generateBase : null),
			check(embedBase),
			notebookLlmStatus(),
		]);
		return {
			llm: { model: status.model, via: status.via, kind: status.kind, reachable: llmOk },
			generation: { model: generation || null, base: generateBase, reachable: generation ? generationOk : llmOk },
			embedding: { model: cfg.embedModel, base: embedBase, reachable: embedOk },
			notebook,
		};
	};

	const state = async () => {
		const status = provider.status();
		const reachable = await reachability(status);
		const runs = listSearchRuns(root);
		const library = listLibrary(root, cwd, deps.matchLibrary(root));
		const reports = listReports(root);
		const sessions = listSessions(root);
		const view = storedConfigView();
		const cfg = llmConfig();
		return {
			...(options.demo ? { demo: true } : {}),
			...(options.chatReplay ? { replay: options.chatReplay } : {}),
			/** The user's web search engine ("searxng" | "exa"), or null. */
			webSearch: webEngine(),
			root,
			cwd,
			url: `http://127.0.0.1:${core.port}/`,
			provider: { ...status, ...reachable, thinking: thinkingSetting(), generateThinking: thinkingFor("generation") },
			job: jobs.snapshot().current,
			chatSession: starts.chatSession,
			counts: {
				// Written reports only: a run whose report was not asked for is a card list, not a file.
				runs: runs.filter((run) => run.html).length,
				pdfs: library.papers.length,
				reports: reports.filter((report) => report.kind === "synthesis").length,
				sessions: sessions.length,
			},
			recent: [
				...runs.slice(0, 6).map((run) => ({ kind: "search", name: run.name, label: run.query, date: run.generated.slice(0, 10), url: run.html ? `${basePath}/files/lit-search/${encodeURIComponent(run.name)}.html` : null })),
				...reports.slice(0, 6).map((report) => ({ kind: report.kind === "chat" ? "chat report" : "report", name: report.name, label: report.name.replace(/^\d{4}-\d{2}-\d{2}_/, ""), date: report.generated.slice(0, 10), url: report.html ? `${basePath}/files/lit-synthesis/${encodeURIComponent(report.name)}.html` : null })),
				...sessions.slice(0, 3).map((session) => ({ kind: "chat", name: session.session, label: `${session.session} · ${session.rounds.length} round${session.rounds.length === 1 ? "" : "s"}`, date: session.last.slice(0, 10), url: null })),
			].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8),
			library: library.papers.slice(0, 8).map((paper) => ({ base: paper.base, year: paper.year, title: paper.title, authors: paper.authors })),
			config: {
				path: configPath(),
				mailto: contactMailto(),
				mailtoStored: Boolean(view.mailto),
				keys: { ...view.keys, s2Active: Boolean(s2ApiKey()) },
				codeListTopics: view.codeListTopics,
				llm: cfg,
				generateModelConfigured: configuredGenerateModel(),
				embedState: lib.embedState,
			},
			sources: Object.keys(SEARCHERS).map((id) => ({ id, keyNote: keyRequirement(id) })),
			codeSources: Object.keys(CODE_SEARCHERS),
			queryBlocks: { min: QUERY_BLOCK_MIN, max: QUERY_BLOCK_MAX },
		};
	};

	return {
		modelRows,
		notebookLlmStatus,
		state,
	};
}

export type StatusPart = ReturnType<typeof createStatus>;

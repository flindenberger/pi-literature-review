/* Routes: paper chat and reports started outside the dialog, example
   questions. */
import { EXAMPLES_SYSTEM, type ExamplePaper, examplePaperName, examplesPrompt, parseExamples } from "../examples.ts";
import { listLibrary, listSessions } from "../files.ts";
import { HttpError, json, readBody, webSessionId, type Routes, type ServerCore } from "../parts/core.ts";
import type { LibraryPart } from "../parts/library.ts";
import type { WorkFoldersPart } from "../parts/workfolders.ts";
import type { JobStartsPart } from "../parts/jobstarts.ts";

/** Cap for the model's example questions (a warm model needs 1-2 s). */
const EXAMPLES_TIMEOUT_MS = 6_000;

/** The chat routes of one server. */
export function chatRoutes(core: ServerCore, lib: LibraryPart, work: WorkFoldersPart, starts: JobStartsPart) {
	const { cwd, deps, fileUrl, options, pdfHref, provider, root, startJob } = core;
	const { requireEmbedding } = lib;
	const { workFolderOf } = work;
	const { reportPathIn, startChatJob, startReportJob } = starts;
	/** Files chosen in the system's file window (only these may be imported). */
	const exampleCache = new Map<string, string[] | null>();

	const routes: Routes = {
		// Example questions for the paper chat's box: the model words them
		// from the chosen papers' names, titles and keywords (thinking off),
		// fixed rules check them (examples.ts); null keeps the page's templates.
		"POST /api/chat/examples": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const wanted = Array.isArray(body.bases) ? body.bases.filter((base): base is string => typeof base === "string").slice(0, 5000) : [];
			const single = body.single === true;
			if (options.chatReplay && wanted.length) return json(res, 200, { examples: options.chatReplay.questions });
			if (!wanted.length || !provider.hasModel()) return json(res, 200, { examples: null });
			const key = `${single ? 1 : 0}:${[...wanted].sort().join("\n")}`;
			if (exampleCache.has(key)) return json(res, 200, { examples: exampleCache.get(key) });
			const set = new Set(wanted);
			const papers: ExamplePaper[] = listLibrary(root, cwd, deps.matchLibrary(root)).papers.filter((paper) => set.has(paper.base)).map((paper) => ({
				name: examplePaperName(paper.authors, paper.year, paper.base),
				title: paper.title,
				keywords: paper.keywords,
			}));
			if (!papers.length) return json(res, 200, { examples: null });
			// A warm local model answers in 1-2 s; a cold or busy one runs into
			// the short cap and the templates stay. Only a real answer (lines
			// that passed or failed the check) is cached, so a timeout is
			// tried again for the next selection or visit.
			let examples: string[] | null = null;
			try {
				const raw = await provider.generate({ system: EXAMPLES_SYSTEM, user: examplesPrompt(papers, single), maxTokens: 160, temperature: 0.5, noThinking: true, signal: AbortSignal.timeout(EXAMPLES_TIMEOUT_MS) });
				examples = parseExamples(raw, papers, single);
				if (exampleCache.size > 200) exampleCache.clear();
				exampleCache.set(key, examples);
			} catch {
				examples = null;
			}
			return json(res, 200, { examples });
		},
		"POST /api/report": async ({ req, res }) => {
			const job = startReportJob((await readBody(req)) as Record<string, unknown>);
			return json(res, 202, { job });
		},

		/* ---- paper chat ---- */
		"GET /api/chat/sessions": async ({ res }) => {
			const library = listLibrary(root, cwd, deps.matchLibrary(root));
			const pathByKey = new Map(library.papers.map((paper) => [paper.verified ? (paper.doi ? `doi:${paper.doi.toLowerCase()}` : `arxiv:${paper.arxiv_id.replace(/v\d+$/i, "").toLowerCase()}`) : `file:${paper.base}`, paper.file]));
			const sessions = listSessions(root).map((session) => ({
				...session,
				current: session.session === starts.chatSession,
				rounds: session.rounds.map((round) => ({
					...round,
					hrefs: (round.sites ?? []).map((site) => {
						const path = pathByKey.get(site.paper_key);
						return path ? pdfHref(path, site.page, site.snippet) : null;
					}),
				})),
			}));
			return json(res, 200, { current: starts.chatSession, sessions });
		},
		"POST /api/chat/session": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const wanted = typeof body.session === "string" ? body.session.trim() : "";
			starts.chatSession = wanted || webSessionId();
			return json(res, 200, { current: starts.chatSession });
		},
		"POST /api/chat": async ({ req, res }) => {
			const job = startChatJob((await readBody(req)) as Record<string, unknown>);
			return json(res, 202, { job });
		},
		"POST /api/chat/report": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const paper = typeof body.paper === "string" ? body.paper.trim() : "";
			if (!paper) throw new HttpError(400, "the session report covers ONE paper -- choose it");
			const focus = typeof body.question === "string" && body.question.trim() ? body.question.trim() : undefined;
			const session = typeof body.session === "string" && body.session.trim() ? body.session.trim() : starts.chatSession;
			const job = startJob("chat-report", `session report: ${paper}`, async ({ signal, log }) => {
				await requireEmbedding(signal);
				const wiring = provider.wiring();
				const report = await deps.runChatReport({ paper, session, question: focus, root, model: wiring.explainModel, onWarn: log, signal }, { backend: wiring.backend });
				const written = deps.writeChatReport(report, reportPathIn(workFolderOf([paper]), report.generated, report.question || "output"));
				log(`written ${written.htmlPath}`);
				return { htmlPath: written.htmlPath, htmlUrl: fileUrl(written.htmlPath), grounded: report.grounded };
			});
			return json(res, 202, { job });
		},
	};
	return { routes };
}

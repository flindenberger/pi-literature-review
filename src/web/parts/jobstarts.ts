/* Job starts, shared by the routes and the dialog: keyword proposals by
   the model, search, download, paper chat and reports. */
import { mkdirSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { isPlausibleMailto, storedConfigView, updateStoredConfig } from "../../config.ts";
import type { AnsweredQuestion } from "../../synthesis.ts";
import { renderDigest, renderReportDigest } from "../../digest.ts";
import { arxivVariantPrompt, formatGroupExpression, isProseQuery, needsTranslation, ownBlocksPrompt, parseArxivSuggestion, parseOwnBlocks, parseTopicLines, parseVariantSuggestions, queryBlocks, TOPIC_SYSTEM_PROMPT, topicPrompt, VARIANT_SYSTEM_PROMPT, variantPrompt, type VariantSuggestion } from "../../intake.ts";
import { synthReportName } from "../../output.ts";
import { sanitizeTermGroups } from "../../pipeline.ts";
import { type BlockMode, cachedBlocks, saveBlocks } from "../blockcache.ts";
import { candidatesFromRecords, type CandidateRecord } from "../../pick.ts";
import { parseSocialReply, SOCIAL_SYSTEM, socialCandidate } from "../help.ts";
import { fallbackWebQuery, type FreeAnswer, gateMemoryAnswer, gateWebAnswer, isAskSource, libraryQuestion, MEMORY_RETRY, MEMORY_SYSTEM, memoryPrompt, parseWebQuery, WEB_ANSWER_SYSTEM, WEB_QUERY_SYSTEM, webAnswerPrompt, webQueryPrompt } from "../beyond.ts";
import { webEngine, webSearch } from "../../sources/websearch.ts";
import type { SearchPayload } from "../../search.ts";
import { MAX_SEEDS } from "../../snowball.ts";
import { mergeSnowball, payloadKeys } from "../../snowmerge.ts";
import { parseIdentifier, renderFetchReport } from "../../selection.ts";
import type { FacetScope } from "../../sources/openalex.ts";
import { contactMailto } from "../../types.ts";
import { type Candidate, type DownloadOutcome, type SearchAgainFilters, authorsOnlyLabel, type SearchOutcome } from "../dialog.ts";
import { listLibrary } from "../files.ts";
import { reportPathIn as newReportPath } from "../../workfolder.ts";
import { intakeFromForm, type SearchForm } from "../intake.ts";
import type { JobInfo } from "../jobs.ts";
import { HttpError, LOOKUP_TIMEOUT_MS, errorMessage, paperLabel, webSessionId, type ServerCore } from "./core.ts";
import type { LibraryPart } from "./library.ts";
import type { WorkFoldersPart } from "./workfolders.ts";

/** Sampling temperature of "Propose again": the first proposal for a
 * request runs at 0 (repeatable), a new one must be able to differ. */
const FRESH_TEMPERATURE = 0.8;
const CODE_TOPIC_LIMIT = 5;

/** The job starts of one server. Its state: the session id of the paper chat. */
export function createJobStarts(core: ServerCore, lib: LibraryPart, work: WorkFoldersPart) {
	const { blockCacheFile, cwd, deps, fileUrl, pdfHref, provider, root, startJob } = core;
	const { requireEmbedding } = lib;
	const { runPayload, workFolderOf } = work;
	let chatSession = webSessionId();

	const facetBlocks = (query: string): string[][] => sanitizeTermGroups(queryBlocks(query));
	const yearScope = (body: Record<string, unknown>): FacetScope => {
		const scope: FacetScope = {};
		if (typeof body.yearFrom === "number") scope.yearFrom = body.yearFrom;
		if (typeof body.yearTo === "number") scope.yearTo = body.yearTo;
		return scope;
	};

	/* ---------------- model helpers (routes and the dialog) ---------------- */

	/** Query variants from the writing model: three concept-block rows
	 * (plus1, plus2, arxiv), the arXiv row retried once when missing.
	 * `prose` switches the prompt's distillation rule on (the dialog does
	 * so for every request that is not a block expression: the plus1 row
	 * must cover the request's own concepts, not vary them). */
	const proposeVariants = async (query: string, hint: string, prose = isProseQuery(query), temperature = 0): Promise<{ variants: VariantSuggestion[]; note: string | null }> => {
		const signal = AbortSignal.timeout(60_000);
		const raw = await provider.generate({ system: VARIANT_SYSTEM_PROMPT, user: variantPrompt(query, hint, prose), maxTokens: 500, temperature, signal });
		const suggestions: VariantSuggestion[] = parseVariantSuggestions(raw, query);
		let note: string | null = null;
		if (!suggestions.some((entry) => entry.role === "arxiv")) {
			try {
				const retry = await provider.generate({ system: VARIANT_SYSTEM_PROMPT, user: arxivVariantPrompt(query, hint), maxTokens: 200, temperature, signal });
				const arxiv = parseArxivSuggestion(retry, query, suggestions.map((entry) => entry.text));
				if (arxiv) suggestions.push({ text: arxiv, role: "arxiv" });
				else note = "the model gave no arXiv variant";
			} catch (error) {
				note = `arXiv variant failed: ${errorMessage(error)}`;
			}
		}
		return { variants: suggestions, note };
	};

	/** The browser's default blocks: the request's own words grouped by
	 * the model (temperature 0), every term checked against the request in
	 * code (parseOwnBlocks). One row "plus1", or none when nothing usable
	 * came back. */
	const proposeOwnBlocks = async (query: string, temperature = 0): Promise<{ variants: VariantSuggestion[]; note: string | null }> => {
		const translate = needsTranslation(query);
		const raw = await provider.generate({ system: VARIANT_SYSTEM_PROMPT, user: ownBlocksPrompt(query, translate), maxTokens: 200, temperature, signal: AbortSignal.timeout(60_000) });
		const lines = parseOwnBlocks(raw, query, translate);
		if (!lines) return { variants: [], note: "no usable blocks from the request's own words" };
		return { variants: [{ role: "plus1", text: formatGroupExpression(lines.map((line) => queryBlocks(`(${line})`).flat())) }], note: null };
	};

	/** Keyword blocks for a request: the saved proposal when there is one
	 * (same text, same blocks), else a model call whose usable answer is
	 * saved. `fresh` ("Propose again") skips the saved one and lets the
	 * model vary (temperature FRESH_TEMPERATURE; at 0 it would repeat
	 * itself word for word); the new proposal replaces the saved one. */
	const proposeBlocksFor = async (query: string, mode: BlockMode, fresh: boolean): Promise<{ variants: VariantSuggestion[]; note: string | null; cached: boolean }> => {
		const saved = fresh ? null : cachedBlocks(blockCacheFile, mode, query);
		if (saved) return { variants: saved, note: null, cached: true };
		const temperature = fresh ? FRESH_TEMPERATURE : 0;
		const ask = () => (mode === "own" ? proposeOwnBlocks(query, temperature) : proposeVariants(query, "", true, temperature));
		let { variants, note } = await ask();
		// A varied answer can miss the format; one more try before falling back.
		if (fresh && !variants.some((variant) => variant.role === "plus1")) ({ variants, note } = await ask());
		if (variants.some((variant) => variant.role === "plus1")) {
			try {
				saveBlocks(blockCacheFile, mode, query, variants);
			} catch {
				// Not saved: the next identical request asks the model again.
			}
		}
		return { variants, note, cached: false };
	};

	/** GitHub list topics for the awesome-lists code source: the stored
	 * topics plus the model's suggestions, each checked for list counts. */
	const codeTopics = async (query: string): Promise<{ topics: Array<{ topic: string; lists: number | null; names: string[] }>; note: string | null }> => {
		const topics = new Set<string>(storedConfigView().codeListTopics ?? []);
		let note: string | null = null;
		if (provider.hasModel()) {
			try {
				const raw = await provider.generate({ system: TOPIC_SYSTEM_PROMPT, user: topicPrompt(query, facetBlocks(query), CODE_TOPIC_LIMIT), maxTokens: 200, signal: AbortSignal.timeout(60_000) });
				for (const topic of parseTopicLines(raw, CODE_TOPIC_LIMIT)) topics.add(topic);
			} catch (error) {
				note = `topic suggestions failed: ${errorMessage(error)}`;
			}
		} else {
			note = "no model selected -- only the configured topics are listed";
		}
		const rows = await Promise.all([...topics].map(async (topic) => {
			try {
				const found = await deps.listsForTopic(topic, AbortSignal.timeout(LOOKUP_TIMEOUT_MS));
				return { topic, lists: found?.lists ?? 0, names: found?.names ?? [] };
			} catch {
				return { topic, lists: null, names: [] };
			}
		}));
		return { topics: rows, note };
	};

	/* ---------------- job starts (routes and the dialog) ---------------- */

	/** The records of a finished search as pick candidates for the dialog
	 * (results first, dropped table after; code = repository or data link). */
	const candidatesOf = (payload: SearchPayload): Candidate[] =>
		candidatesFromRecords(payload.results as CandidateRecord[], payload.dropped as Array<{ record: CandidateRecord }>, listLibrary(root, cwd, deps.matchLibrary(root)).keys);

	/** "Search again with these filters" from the result list: the period and
	 * citation parts, read defensively. */
	const searchAgainFilters = (value: unknown): SearchAgainFilters | undefined => {
		if (!value || typeof value !== "object") return undefined;
		const body = value as Record<string, unknown>;
		const out: SearchAgainFilters = {};
		if (Number.isInteger(body.yearFrom) && (body.yearFrom as number) > 0) out.yearFrom = body.yearFrom as number;
		if (body.allYears === true) out.allYears = true;
		if (Number.isInteger(body.minCites) && (body.minCites as number) >= 0) out.minCites = body.minCites as number;
		return Object.keys(out).length ? out : undefined;
	};

	const startSearchJob = (form: SearchForm): { job: JobInfo; warnings: string[]; query: string } => {
		const intake = intakeFromForm(form);
		const byAuthors = !intake.options.query && intake.options.authorScope === "all" && Boolean(intake.options.filters?.pickedAuthors?.length);
		if (!intake.options.query && !byAuthors) throw new HttpError(400, "no query -- fill at least one concept block or the free text");
		const label = byAuthors ? authorsOnlyLabel((intake.options.filters?.pickedAuthors ?? []).map((name) => ({ name })), intake.options.filters?.authorPosition === "first") : intake.options.query;
		// Snowball over an earlier list: that list stays, the new finds join it.
		const extendRun = typeof form.extend?.run === "string" ? form.extend.run : "";
		const extendSeeds = Array.isArray(form.extend?.seeds) ? form.extend.seeds.filter((id): id is string => typeof id === "string" && Boolean(id.trim())).slice(0, MAX_SEEDS) : [];
		const prior = extendRun ? runPayload(extendRun) : null;
		if (extendRun && !prior) throw new HttpError(404, `no search run named ${extendRun}`);
		if (extendRun && !extendSeeds.length) throw new HttpError(400, "no seed papers to snowball from");
		const extendDirection = form.extend?.direction === "back" || form.extend?.direction === "forward" ? form.extend.direction : "both";
		const job = startJob("search", `${prior ? "snowball" : "search"}: ${label}`, async ({ signal, log }) => {
			for (const warning of intake.warnings) log(`note: ${warning}`);
			const payload = prior
				? mergeSnowball(prior as SearchPayload, await deps.runSearch({ ...intake.options, snowball: { seeds: extendSeeds, direction: extendDirection }, snowballOnly: true, knownKeys: payloadKeys(prior as SearchPayload), onWarn: log, signal }), extendSeeds)
				: await deps.runSearch({ ...intake.options, onWarn: log, signal });
			const written = deps.writeSearch(payload);
			log(`written ${written.jsonPath}`);
			const name = (written.htmlPath.split(/[\\/]/).pop() ?? "").replace(/\.html$/i, "");
			const outcome: SearchOutcome = { name, htmlUrl: fileUrl(written.htmlPath), included: payload.results.length, dropped: payload.dropped.length, candidates: candidatesOf(payload) };
			return {
				htmlPath: written.htmlPath,
				htmlUrl: outcome.htmlUrl,
				name,
				digest: renderDigest(payload, written.htmlPath, "user"),
				flow: payload.flow,
				accessCounts: payload.access_counts,
				outcome,
			};
		});
		return { job, warnings: intake.warnings, query: intake.options.query };
	};

	const startSelectionJob = (body: Record<string, unknown>): JobInfo => {
		const identifiers = Array.isArray(body.identifiers)
			? body.identifiers.filter((id): id is string => typeof id === "string").map((id) => id.trim()).filter(Boolean)
			: [];
		if (!identifiers.length) throw new HttpError(400, "no identifiers");
		if (body.confirmed !== true) throw new HttpError(400, "confirm the download first");
		// Contact email for Unpaywall: configured, given for this run (and
		// optionally stored), or explicitly skipped for this run.
		let mailto: string | undefined;
		if (!contactMailto()) {
			const given = typeof body.mailto === "string" ? body.mailto.trim() : "";
			if (given) {
				if (!isPlausibleMailto(given)) throw new HttpError(400, `"${given}" does not look like an email address`);
				if (body.saveMailto === true) updateStoredConfig({ mailto: given });
				mailto = given;
			} else if (body.withoutUnpaywall !== true) {
				throw new HttpError(400, "give a contact email for Unpaywall or choose to continue without it");
			}
		}
		// Target folder: the user's choice (absolute path; created when
		// missing), else the last download folder (runSelection's default).
		const folder = typeof body.folder === "string" && body.folder.trim() ? resolve(body.folder.trim()) : "";
		if (folder) {
			if (!isAbsolute(String(body.folder).trim())) throw new HttpError(400, "give the full path of the download folder");
			try { mkdirSync(folder, { recursive: true }); } catch (error) { throw new HttpError(400, `cannot use ${folder}: ${error instanceof Error ? error.message : error}`); }
		}
		const invalid = identifiers.filter((id) => parseIdentifier(id).kind === "unknown");
		return startJob("selection", `download ${identifiers.length} paper${identifiers.length === 1 ? "" : "s"}`, async ({ signal, log }) => {
			for (const id of invalid) log(`note: "${id}" is not a DOI or arXiv id`);
			const { results, papersDir } = await deps.runSelection({ identifiers, root, mailto, onWarn: log, signal, ...(folder ? { dir: folder } : {}) });
			if (folder) deps.rememberDownloadDir(folder);
			const count = (status: string) => results.filter((result) => result.status === status).length;
			const summary: DownloadOutcome = {
				downloaded: count("downloaded"),
				already: count("already"),
				browser: results.filter((result) => (result.status === "browser" || result.status === "restricted" || result.status === "not_free" || result.status === "dead_link") && result.browserUrl).map((result) => ({ id: result.id, url: result.browserUrl as string })),
				notFree: count("abstract_only") + results.filter((result) => (result.status === "not_free" || result.status === "dead_link") && !result.browserUrl).length,
				failed: count("invalid"),
				libraryCount: listLibrary(root, cwd, deps.matchLibrary(root)).papers.length,
				folder: papersDir,
			};
			return { results, papersDir, report: renderFetchReport(results, papersDir), summary };
		});
	};

	/** Reports from the chat follow the language of the user's questions
	 * (dialog effect); a direct POST without a language gets English,
	 * never the engine's German-preferred summary default (which would mix
	 * German summaries with answers in the question's language). */
	const WEB_REPORT_LANGUAGE = "English";

	/** The file of a new report in the reports/ part of a work folder;
	 * undefined without a folder (the default place is used then). */
	const reportPathIn = (folder: string | null, generated: string, name: string): string | undefined =>
		(folder ? newReportPath(root, folder, generated, name) : undefined);

	/** `answered`: chat answers for reuse -- only from the conversation's own
	 * state (the dialog effect), never from a request body, so every
	 * citation in a report still comes from the engine. */
	const startReportJob = (body: Record<string, unknown>, answered: AnsweredQuestion[] = [], paperLetters: Record<string, string> = {}): JobInfo => {
		const papers: string[] | "library" = body.papers === "library"
			? "library"
			: Array.isArray(body.papers) ? body.papers.filter((name): name is string => typeof name === "string" && name.trim() !== "") : [];
		if (papers !== "library" && !papers.length) throw new HttpError(400, "select at least one document");
		const questions = Array.isArray(body.questions) ? body.questions.filter((q): q is string => typeof q === "string").map((q) => q.trim()).filter(Boolean) : [];
		const summary = body.summary === "bullets" || body.summary === "prose" ? body.summary : "none";
		const detailMode = body.detailMode === "cross-paper" || body.detailMode === "both" ? body.detailMode : "per-paper";
		const includeReview = body.includeReview === true;
		if (summary === "none" && !questions.length && !includeReview) throw new HttpError(400, "nothing to generate -- choose a summary, add a question or include the review");
		const language = typeof body.language === "string" && body.language.trim() ? body.language.trim() : WEB_REPORT_LANGUAGE;
		const uiLanguage = body.uiLanguage === "de" ? "de" : "en";
		const session = typeof body.session === "string" && body.session ? body.session : chatSession;
		return startJob("report", "report", async ({ signal, log }) => {
			await requireEmbedding(signal);
			const wiring = provider.wiring();
			const report = await deps.runReport({
				papers, questions, summary, detailMode, includeReview, language, uiLanguage,
				session, root, answered, paperLetters,
				explainModel: wiring.explainModel, reviewModel: wiring.reviewModel,
				onWarn: log, onProgress: log, signal,
			}, { backend: wiring.backend });
			const written = deps.writeReport(report, reportPathIn(workFolderOf(papers, typeof body.scopeLabel === "string" ? body.scopeLabel : undefined), report.generated, synthReportName(report.papers) || report.question || "output"));
			log(`written ${written.htmlPath}`);
			const name = (written.htmlPath.split(/[\\/]/).pop() ?? "").replace(/\.html$/i, "");
			return {
				htmlPath: written.htmlPath,
				htmlUrl: fileUrl(written.htmlPath),
				name,
				digest: renderReportDigest(report, written.htmlPath),
				grounded: report.grounded,
				units: report.units.length,
			};
		});
	};

	const startChatJob = (body: Record<string, unknown>): JobInfo => {
		const question = typeof body.question === "string" ? body.question.trim() : "";
		if (!question) throw new HttpError(400, "empty question");
		const papers: string[] | "library" = body.papers === "library"
			? "library"
			: Array.isArray(body.papers) ? body.papers.filter((name): name is string => typeof name === "string" && name.trim() !== "") : [];
		if (papers !== "library" && !papers.length) throw new HttpError(400, "choose a document scope");
		const language = typeof body.language === "string" && body.language.trim() ? body.language.trim() : undefined;
		const session = typeof body.session === "string" && body.session ? body.session : chatSession;
		const source = isAskSource(body.source) ? body.source : "paper";
		if (source === "memory" || source === "web") return startFreeJob(source, question, papers, session);
		if (source === "library" && papers === "library") throw new HttpError(400, "this chat already asks the whole library");
		return startJob("chat", `question: ${question.slice(0, 60)}`, async ({ signal, log }) => {
			if (source === "library" && papers !== "library") {
				// The rest of the library: every indexed paper that is none of
				// the chat's papers (a second PDF of one of them counts as it).
				const entries = listLibrary(root, cwd, deps.matchLibrary(root)).papers;
				const own = entries.filter((entry) => papers.includes(entry.base));
				const ownIds = new Set(own.flatMap((entry) => [entry.doi && `doi:${entry.doi.toLowerCase()}`, entry.arxiv_id && `arxiv:${entry.arxiv_id.toLowerCase()}`].filter(Boolean) as string[]));
				const same = (entry: (typeof entries)[number]): boolean => papers.includes(entry.base)
					|| Boolean(entry.doi && ownIds.has(`doi:${entry.doi.toLowerCase()}`)) || Boolean(entry.arxiv_id && ownIds.has(`arxiv:${entry.arxiv_id.toLowerCase()}`));
				const others = entries.filter((entry) => entry.index && !same(entry)).map((entry) => entry.base);
				if (!others.length) throw new Error("no other indexed paper in your library");
				log(`searching ${others.length} papers`);
				await requireEmbedding(signal);
				const wiring = provider.wiring();
				// "Why do they use ..." names no topic: the titles of the chat's
				// papers go along, so the search finds passages on their subject.
				const asked = libraryQuestion(question, own.map((entry) => entry.title).filter(Boolean));
				const round = await deps.runRound({ question: asked, papers: others, session, language, root, model: wiring.explainModel, onWarn: log, signal }, { backend: wiring.backend });
				const answer = { ...round, question };
				const pathByKey = new Map(answer.papers.map((paper) => [paper.key, paper.pdf_path]));
				return {
					session,
					answer,
					searched: others.length,
					hrefs: answer.sites.map((site) => {
						const path = pathByKey.get(site.paper_key);
						return path ? pdfHref(path, site.page, site.snippet) : null;
					}),
					pdfUrls: Object.fromEntries(answer.papers.map((paper) => [paper.key, pdfHref(paper.pdf_path)])),
				};
			}
			// A short message without a question mark may be small talk: one
			// short model check first. Any doubt, failure or timeout looks the
			// message up in the papers as usual.
			if (body.social !== false && socialCandidate(question) && provider.hasModel()) {
				try {
					const raw = await provider.generate({ system: SOCIAL_SYSTEM, user: question, maxTokens: 120, temperature: 0.3, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
					const reply = parseSocialReply(raw);
					if (reply) return { session, reply };
				} catch (error) {
					if (signal.aborted) throw error;
					log(`small-talk check skipped: ${errorMessage(error)}`);
				}
			}
			await requireEmbedding(signal);
			const wiring = provider.wiring();
			const answer = await deps.runRound({ question, papers, session, language, root, model: wiring.explainModel, onWarn: log, signal }, { backend: wiring.backend });
			const pathByKey = new Map(answer.papers.map((paper) => [paper.key, paper.pdf_path]));
			// Links are built by code from the engine's citation sites; the
			// prose and references pass through untouched.
			return {
				session,
				answer,
				hrefs: answer.sites.map((site) => {
					const path = pathByKey.get(site.paper_key);
					return path ? pdfHref(path, site.page, site.snippet) : null;
				}),
				pdfUrls: Object.fromEntries(answer.papers.map((paper) => [paper.key, pdfHref(paper.pdf_path)])),
			};
		});
	};

	/** A question answered without passages of the library: from the
	 * model's memory, or from the hits of the user's own search engine.
	 * The model's text passes the gates of beyond.ts; a link is always the
	 * address of a hit. */
	const startFreeJob = (kind: "memory" | "web", question: string, papers: string[] | "library", session: string): JobInfo => {
		if (kind === "web" && !webEngine()) throw new HttpError(400, "no web search engine is set up (Settings: SearXNG address or Exa key)");
		return startJob("chat", `question: ${question.slice(0, 60)}`, async ({ signal, log }) => {
			if (!provider.hasModel()) throw new Error("no model is set up");
			// What the chat is about, from the papers' records.
			const entries = papers === "library" ? [] : listLibrary(root, cwd, deps.matchLibrary(root)).papers.filter((entry) => papers.includes(entry.base));
			const labels = [...new Set(entries.map((entry) => paperLabel(entry)))];
			const model = provider.status().model ?? "";
			const base = { question, model, generated: new Date().toISOString() };
			// A reply that cannot be read is asked for once more.
			const write = async (call: { system: string; user: string; temperature: number }): Promise<string> => {
				try {
					return await provider.generate({ ...call, maxTokens: 2500, signal });
				} catch (error) {
					if (signal.aborted) throw error;
					log(`asking the model again (${errorMessage(error)})`);
					return provider.generate({ ...call, maxTokens: 2500, signal });
				}
			};
			if (kind === "memory") {
				log("writing the answer");
				const user = memoryPrompt(question, labels);
				let gated = gateMemoryAnswer(await write({ system: MEMORY_SYSTEM, user, temperature: 0.3 }));
				if (gated && (gated.mentions.length || gated.removed)) {
					log("the answer named publications; asking once more without them");
					const again = gateMemoryAnswer(await write({ system: MEMORY_SYSTEM, user: user + MEMORY_RETRY, temperature: 0.3 }));
					if (again && again.mentions.length <= gated.mentions.length) gated = again;
				}
				if (!gated) throw new Error("the model returned no answer");
				const free: FreeAnswer = { kind, ...base, prose: gated.prose, ...(gated.mentions.length ? { mentions: gated.mentions } : {}) };
				return { session, free };
			}
			log("asking your search engine");
			let query = "";
			try {
				query = parseWebQuery(await provider.generate({ system: WEB_QUERY_SYSTEM, user: webQueryPrompt(question, labels), maxTokens: 400, temperature: 0, noThinking: true, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) })) ?? "";
			} catch (error) {
				if (signal.aborted) throw error;
			}
			if (!query) query = fallbackWebQuery(question, labels);
			if (!query) throw new Error("the question holds no words to search for");
			log(`search request: ${query}`);
			const found = await webSearch(query, signal);
			const hits = found.hits.filter((hit) => hit.text.trim() || hit.title.trim());
			if (!hits.length) throw new Error(`your search engine found nothing for: ${query}`);
			log(`reading ${hits.length} results`);
			log("writing the answer");
			const gated = gateWebAnswer(await write({ system: WEB_ANSWER_SYSTEM, user: webAnswerPrompt(question, hits), temperature: 0.2 }), hits);
			if (!gated) throw new Error("the model returned no answer");
			const free: FreeAnswer = { kind, ...base, prose: gated.prose, links: gated.links, hits: hits.length, engine: found.engine, query };
			return { session, free };
		});
	};

	return {
		get chatSession() { return chatSession; },
		set chatSession(value) { chatSession = value; },
		codeTopics,
		facetBlocks,
		proposeBlocksFor,
		proposeVariants,
		reportPathIn,
		searchAgainFilters,
		startChatJob,
		startReportJob,
		startSearchJob,
		startSelectionJob,
		yearScope,
	};
}

export type JobStartsPart = ReturnType<typeof createJobStarts>;

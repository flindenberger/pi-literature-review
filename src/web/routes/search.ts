/* Routes: search requests, result lists and their reports, authors,
   BibTeX, download. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Employment } from "../../sources/orcid.ts";
import { bibtexFor, registryFetcher } from "../../bibtex.ts";
import { blocksForEditing, deriveGroupsFromQuery, formatGroupExpression, isBlockExpression, parseGroupSpec } from "../../intake.ts";
import { writeNetworkPage } from "../../network.ts";
import { writeRunOutputs } from "../../output.ts";
import { sameAuthorName } from "../../pipeline.ts";
import type { BlockMode } from "../blockcache.ts";
import { describeFilters, prismaSvgFor, renderHtml, searchLabel } from "../../render.ts";
import type { SearchPayload } from "../../search.ts";
import { type FileCard, isHandBuilt } from "../dialog.ts";
import { listLibrary, listReports, listSearchRuns, listSessions, searchCandidates } from "../files.ts";
import { applyCardFilters, cardRows, describeCardFilters, hasCardFilters, parseCardFilters } from "../results.ts";
import { storePlaces } from "../../store.ts";
import type { SearchForm } from "../intake.ts";
import { AUTHOR_MATCH_LIMIT, HttpError, LOOKUP_TIMEOUT_MS, errorMessage, json, readBody, type Routes, type ServerCore } from "../parts/core.ts";
import type { WorkFoldersPart } from "../parts/workfolders.ts";
import type { JobStartsPart } from "../parts/jobstarts.ts";
import type { ConversationPart } from "../parts/conversation.ts";

const JOURNAL_LIMIT = 12;
const AUTHOR_LIMIT = 12;
const JOURNAL_MATCH_LIMIT = 4;

/** The search routes of one server. */
export function searchRoutes(core: ServerCore, work: WorkFoldersPart, starts: JobStartsPart, talk: ConversationPart) {
	const { basePath, cwd, deps, options, provider, root } = core;
	const { runPayload } = work;
	const { codeTopics, facetBlocks, proposeBlocksFor, proposeVariants, startSearchJob, startSelectionJob, yearScope } = starts;
	const { applyDialog } = talk;
	const authorCache = new Map<string, { at: number; body: Record<string, unknown> }>();

	const routes: Routes = {
		"GET /api/runs": async ({ res }) => {
			return json(res, 200, {
				runs: listSearchRuns(root).map((run) => ({
					...run,
					htmlUrl: run.html ? `${basePath}/files/lit-search/${encodeURIComponent(run.name)}.html` : null,
					jsonUrl: `${basePath}/files/lit-search/${encodeURIComponent(run.name)}.json`,
				})),
				reports: listReports(root).map((report) => ({
					...report,
					htmlUrl: report.html ? `${basePath}/files/lit-synthesis/${encodeURIComponent(report.name)}.html` : null,
					jsonUrl: `${basePath}/files/lit-synthesis/${encodeURIComponent(report.name)}.json`,
				})),
				sessions: listSessions(root).map((session) => ({
					session: session.session,
					rounds: session.rounds.length,
					last: session.last,
					scope: session.scope,
					lastQuestion: session.rounds[session.rounds.length - 1]?.question ?? "",
				})),
			});
		},
		// One paper's facts for the info window: the library record, and from
		// OpenAlex (by DOI, an arXiv id as its DataCite DOI) citations, venue,
		// access and abstract, kept for six hours.
		// The author window: the author record behind a name on a result
		// card, found through the card's work (so a namesake never answers),
		// plus the current employment from ORCID when the record links one.
		"GET /api/author": async ({ res, url }) => {
			let id = (url.searchParams.get("id") ?? "").trim();
			const doi = (url.searchParams.get("doi") ?? "").trim();
			const name = (url.searchParams.get("name") ?? "").trim();
			if (!/^A\d+$/.test(id)) {
				if (!doi || !name) throw new HttpError(400, "an author id, or a DOI and a name, is needed");
				const authors = await deps.workAuthors(doi, AbortSignal.timeout(15_000));
				const match = authors.find((author) => sameAuthorName(author.name, name) || (author.raw && sameAuthorName(author.raw, name)));
				if (!match) throw new HttpError(404, `OpenAlex does not list ${name} for this paper`);
				id = match.id;
			}
			const cached = authorCache.get(id);
			if (cached && Date.now() - cached.at < 6 * 3600_000) return json(res, 200, cached.body);
			const facts = await deps.authorFacts(id, AbortSignal.timeout(15_000));
			if (!facts) throw new HttpError(404, "OpenAlex has no record of this author");
			let employments: Employment[] = [];
			let orcidError: string | null = null;
			// No ORCID iD at OpenAlex: the ORCID record that lists this paper
			// among its own works and carries the same name (exactly one).
			let orcidVia: "openalex" | "paper" | null = facts.orcid ? "openalex" : null;
			if (!facts.orcid) {
				try {
					// From the author list there is no card: the author's most cited work.
					const workDoi = doi || await deps.topWorkDoi(id, AbortSignal.timeout(8_000));
					const people = !workDoi ? [] : (await deps.orcidByDoi(workDoi, AbortSignal.timeout(8_000)))
						.filter((person) => person.names.some((form) => sameAuthorName(form, name) || sameAuthorName(form, facts.name)));
					if (people.length === 1) {
						facts.orcid = people[0].orcid;
						orcidVia = "paper";
					}
				} catch (failure) {
					orcidError = errorMessage(failure);
				}
			}
			if (facts.orcid) {
				try {
					employments = await deps.orcidEmployments(facts.orcid, AbortSignal.timeout(8_000));
				} catch (failure) {
					orcidError = errorMessage(failure);
				}
			}
			const body = { author: facts, employments, orcidVia, orcidError, checked: new Date().toISOString() };
			if (!orcidError) authorCache.set(id, { at: Date.now(), body });
			return json(res, 200, body);
		},
		// BibTeX of library papers for LaTeX / Overleaf (bibtex.ts): fields
		// from the DOI registry, the library record when there is none.
		"POST /api/bibtex": async ({ req, res }) => {
			if (options.demo) throw new HttpError(409, "the BibTeX export runs in the installed version");
			const body = (await readBody(req)) as Record<string, unknown>;
			const wanted = Array.isArray(body.bases) ? body.bases.filter((entry): entry is string => typeof entry === "string") : [];
			const byBase = new Map(listLibrary(root, cwd, deps.matchLibrary(root)).papers.map((paper) => [paper.base, paper]));
			const papers = wanted.map((base) => byBase.get(base)).filter((paper): paper is NonNullable<typeof paper> => Boolean(paper));
			if (!papers.length) throw new HttpError(400, "no library papers given");
			return json(res, 200, await bibtexFor(papers.map((paper) => ({ base: paper.base, title: paper.title, authors: paper.authors, year: paper.year, doi: paper.doi ?? "", arxiv_id: paper.arxiv_id ?? "" })), registryFetcher(root)));
		},

		/* ---- search ---- */
		"POST /api/search/variants": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const query = typeof body.query === "string" ? body.query.trim() : "";
			if (!query) throw new HttpError(400, "query is empty");
			if (!provider.hasModel()) return json(res, 200, { model: null, variants: [], note: "no model selected -- variants need a model" });
			const hint = typeof body.hint === "string" ? body.hint.trim() : "";
			const { variants, note } = await proposeVariants(query, hint);
			return json(res, 200, { model: provider.status().model, variants, note });
		},
		// The keyword blocks of a request before the search (the "+" menu
		// shows the synonym blocks and counts its journal and author lists
		// over the own-words blocks): a typed block
		// expression as typed, else the model's own-words blocks (saved, so
		// the search that follows uses the same ones), else word by word.
		"POST /api/search/blocks": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const request = typeof body.request === "string" ? body.request.trim() : "";
			if (!request) throw new HttpError(400, "request is empty");
			// `mode` "synonyms": the model's blocks with one synonym each (the
			// menu shows them for editing); `fresh` asks the model again.
			const mode: BlockMode = body.mode === "synonyms" ? "synonyms" : "own";
			let lines = mode === "own" && isHandBuilt(request) && isBlockExpression(request) ? blocksForEditing(request) : null;
			let note: string | null = null;
			if (!lines && provider.hasModel()) {
				const proposal = await proposeBlocksFor(request, mode, body.fresh === true);
				const plus1 = proposal.variants.find((variant) => variant.role === "plus1");
				lines = plus1 ? blocksForEditing(plus1.text) : null;
				note = proposal.note;
			}
			if (!lines) lines = deriveGroupsFromQuery(request).map((group) => group.join(" OR "));
			const query = formatGroupExpression(lines.map((line) => parseGroupSpec(line).flat()));
			return json(res, 200, { blocks: lines, query, note });
		},
		"POST /api/search/journals": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const query = typeof body.query === "string" ? body.query.trim() : "";
			if (!query) throw new HttpError(400, "query is empty");
			const page = await deps.journalFacets(query, JOURNAL_LIMIT, { ...yearScope(body), blocks: facetBlocks(query) });
			const scores = await deps.journalScores(page.listed.map((facet) => facet.id));
			return json(res, 200, {
				journals: page.listed.map((facet) => ({ id: facet.id, name: facet.name, works: facet.count, score: scores.get(facet.id) ?? null })),
				otherCount: page.otherCount,
			});
		},
		"POST /api/search/authors": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const query = typeof body.query === "string" ? body.query.trim() : "";
			if (!query) throw new HttpError(400, "query is empty");
			const sourceIds = Array.isArray(body.sourceIds) ? body.sourceIds.filter((id): id is string => typeof id === "string") : [];
			const page = await deps.authorFacets(query, AUTHOR_LIMIT, { ...yearScope(body), ...(sourceIds.length ? { sourceIds } : {}), blocks: facetBlocks(query) });
			const metrics = await deps.authorMetrics(page.listed.map((facet) => facet.id));
			return json(res, 200, {
				authors: page.listed.map((facet) => ({ id: facet.id, name: facet.name, works: facet.count, ...(metrics.get(facet.id) ?? {}) })),
				otherCount: page.otherCount,
			});
		},
		// "@" in the request box: journals by name (OpenAlex sources).
		"POST /api/search/journal-lookup": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const prefix = typeof body.q === "string" ? body.q.trim() : "";
			if (prefix.length < 3) return json(res, 200, { matches: [] });
			const matches = (await deps.autocompleteJournals(prefix, AbortSignal.timeout(LOOKUP_TIMEOUT_MS))).slice(0, JOURNAL_MATCH_LIMIT);
			return json(res, 200, { matches });
		},
		"POST /api/search/author-lookup": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const prefix = typeof body.q === "string" ? body.q.trim() : "";
			if (prefix.length < 3) return json(res, 200, { matches: [] });
			const matches = (await deps.autocompleteAuthors(prefix, AbortSignal.timeout(LOOKUP_TIMEOUT_MS))).slice(0, AUTHOR_MATCH_LIMIT);
			const metrics = await deps.authorMetrics(matches.map((match) => match.id));
			return json(res, 200, { matches: matches.map((match) => ({ ...match, ...(metrics.get(match.id) ?? {}) })) });
		},
		"POST /api/search/code-topics": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const query = typeof body.query === "string" ? body.query.trim() : "";
			if (!query) throw new HttpError(400, "query is empty");
			const { topics, note } = await codeTopics(query);
			return json(res, 200, { topics, note });
		},
		"POST /api/search/run": async ({ req, res }) => {
			const started = startSearchJob((await readBody(req)) as SearchForm);
			return json(res, 202, started);
		},

		/* ---- result cards and reports from the list ---- */
		"GET /api/runs/cards": async ({ res, url }) => {
			const name = url.searchParams.get("name") ?? "";
			const payload = runPayload(name);
			if (!payload) throw new HttpError(404, "no such search run");
			const library = listLibrary(root, cwd, deps.matchLibrary(root));
			return json(res, 200, {
				name,
				query: payload.query,
				generated: payload.generated,
				flow: payload.flow ?? null,
				access_counts: payload.access_counts ?? null,
				sources_used: payload.sources_used ?? [],
				code_sources_used: payload.code_sources_used ?? null,
				per_source: payload.per_source ?? null,
				yearFrom: typeof payload.filters?.yearFrom === "number" ? payload.filters.yearFrom : null,
				thisYear: new Date().getFullYear(),
				rows: cardRows(payload as never, library.keys),
				notFound: Array.isArray((payload as { ids_not_found?: unknown }).ids_not_found) ? (payload as { ids_not_found: string[] }).ids_not_found : [],
			});
		},
		// Provenance behind a flow diagram (the PRISMA viewer's Details):
		// request, date, raw hits per source, filters. A filtered diagram
		// reads its own sidecar when one exists, else the run's.
		"GET /api/runs/facts": async ({ res, url }) => {
			const name = url.searchParams.get("name") ?? "";
			const payload = runPayload(name) ?? runPayload(name.replace(/_filtered(_\d+)?$/, ""));
			if (!payload) throw new HttpError(404, "no such search run");
			const run = payload as unknown as SearchPayload & { list_filters?: string[] | null };
			return json(res, 200, {
				query: searchLabel(run),
				generated: run.generated,
				perSource: run.per_source,
				sources: (run.source_counts ?? []).map((entry) => ({ source: entry.source, query: entry.query, count: entry.count })),
				skipped: (run.sources_skipped ?? []).map((entry) => entry.source),
				failures: (run.source_failures ?? []).map((failure) => failure.source),
				filters: describeFilters(run.filters),
				listFilters: run.list_filters ?? null,
			});
		},
		// A report from the (filtered) list: the run's payload with the list
		// filters applied as a screening step, rendered by the unchanged
		// renderer; written next to the run, shown as a card in the chat.
		"POST /api/runs/report": async ({ req, res, url }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const name = typeof body.name === "string" ? body.name : "";
			const kind = body.kind === "prisma" ? "prisma" : "html";
			const payload = runPayload(name);
			if (!payload) throw new HttpError(404, "no such search run");
			const filters = parseCardFilters(body.filters);
			const thisYear = new Date().getFullYear();
			const active = hasCardFilters(filters);
			const filtered = applyCardFilters(payload as never, filters, thisYear) as unknown as SearchPayload & { list_filters: string[] | null };
			const dir = storePlaces(root).searches;
			// A filtered report gets its own name next to the run; a second one
			// with other filters counts up. The HTML pair and the SVG count
			// separately, so the diagram of a list shares its report's name.
			let base = name;
			if (active) {
				const taken = (candidate: string) => kind === "prisma" ? existsSync(join(dir, `${candidate}.prisma.svg`)) : existsSync(join(dir, `${candidate}.html`)) || existsSync(join(dir, `${candidate}.json`));
				base = `${name}_filtered`;
				for (let suffix = 2; taken(base); suffix++) base = `${name}_filtered_${suffix}`;
			}
			const filterLabel = active ? ` · list filters: ${describeCardFilters(filters, thisYear).join("; ")}` : "";
			let card: FileCard;
			if (kind === "prisma") {
				const svg = prismaSvgFor(filtered);
				if (!svg) throw new HttpError(400, "this run has no screening-flow counts");
				const file = `${base}.prisma.svg`;
				mkdirSync(dir, { recursive: true });
				writeFileSync(join(dir, file), svg, "utf8");
				card = { kind: "file", name: file, label: `PRISMA-style flow diagram, SVG · lit-search/${filterLabel}`, stage: "lit-search", url: `${basePath}/files/lit-search/${encodeURIComponent(file)}` };
			} else {
				const htmlPath = join(dir, `${base}.html`);
				const html = renderHtml(filtered, { network: true });
				if (active) writeRunOutputs(html, filtered, htmlPath);
				else { mkdirSync(dir, { recursive: true }); writeFileSync(htmlPath, html, "utf8"); }
				writeNetworkPage(htmlPath);
				card = { kind: "file", name: `${base}.html`, label: `Search report, HTML · lit-search/${filterLabel}`, stage: "lit-search", url: `${basePath}/files/lit-search/${encodeURIComponent(base)}.html` };
			}
			// From the rail (History) the report belongs to that conversation's
			// run, not to the open one: no card in the open conversation.
			if (body.rail !== true) applyDialog({ kind: "fileWritten", card, quiet: true });
			return json(res, 200, { card });
		},

		/* ---- selection ---- */
		"GET /api/selection/candidates": async ({ res, url }) => {
			const run = url.searchParams.get("run") ?? "";
			const library = listLibrary(root, cwd, deps.matchLibrary(root));
			const candidates = searchCandidates(root, run, library.keys);
			if (!candidates) throw new HttpError(404, "no such search run");
			return json(res, 200, { candidates });
		},
		"POST /api/selection/run": async ({ req, res }) => {
			const job = startSelectionJob((await readBody(req)) as Record<string, unknown>);
			return json(res, 202, { job });
		},
	};
	return { routes };
}

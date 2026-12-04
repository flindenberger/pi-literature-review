/**
 * Search engine: runSearch() runs the whole deterministic pipeline
 * (sources incl. the opt-in code-first searchers -> junk filter -> dedupe ->
 * late code pairs to dropped -> verify -> enrich -> abstract gate ->
 * user filters -> sort -> grouping -> code links -> access) and returns the payload
 * that the HTML page, the digest and the JSON sidecar are built from.
 * Shared by the pi tool/command and the CLI. No LLM call anywhere: every
 * record field traces to a search-API response; the only LLM influence
 * (query variants, block proposals) arrives upstream as plain input.
 */

import { type ListedId, lookupDoiList } from "./doilist.ts";
import { IN_BROWSER } from "./types.ts";
import {
	applyFilters,
	dedupe,
	dropLateCodePairs,
	dropNamesakes,
	dropOffTopicCodeRecords,
	dropWithoutAbstract,
	filterRecords,
	groupAcrossQueries,
	identityKey,
	type ResultFilters,
	sanitizeTermGroups,
	type SortKey,
	sortRecords,
	type TermGroups,
} from "./pipeline.ts";
import { blockQuery, CODE_SEARCHERS, searchWords, webQueries } from "./codesearch.ts";
import { codeListTopics, openAlexApiKey, s2ApiKey } from "./config.ts";
import { addAccessStatus, addCodeLinks, addDataLinks, addJournalScores, enrichAll, fetchAuthorMetrics } from "./enrich.ts";
import { queryBlocks } from "./intake.ts";
import { buildSearchQuery, searchArxiv } from "./sources/arxiv.ts";
import { buildCrossrefParams, searchCrossref } from "./sources/crossref.ts";
import { lookupAllDataLinks } from "./sources/datacite.ts";
import { type AccessInfo, type AccessLevel, buildWorksParams, searchOpenalex } from "./sources/openalex.ts";
import { buildHfQuery } from "./sources/huggingface.ts";
import { lookupOrcidDois } from "./sources/orcid.ts";
import { buildBulkQuery, searchSemanticScholar } from "./sources/semanticscholar.ts";
import { dataciteBlockQuery } from "./sources/datacite.ts";
import { webEngine } from "./sources/websearch.ts";
import { runSnowball, type SnowballDirection, type SnowballResult } from "./snowball.ts";
import type { DataLink, SourceRecord, SourceScope } from "./types.ts";
import { verifyAll } from "./verify.ts";

type Searcher = (query: string, perSource: number, scope?: SourceScope) => Promise<SourceRecord[]>;

export const SEARCHERS: Record<string, Searcher> = {
	arxiv: searchArxiv,
	crossref: searchCrossref,
	openalex: searchOpenalex,
	// Boolean via the bulk endpoint, citation-sorted. Queried only with an
	// API key (see keyRequirement).
	semanticscholar: searchSemanticScholar,
};

/** Why a source is not queried in this configuration, or null when it is.
 * Semantic Scholar needs an API key: its anonymous pool is saturated
 * nearly all the time, so without one it only produced rate-limit
 * failures. Read per call so a config change applies without a restart.
 * In a browser (the browser demo) arXiv is never asked: its API sends no
 * header that lets a web page read the answer. */
export function keyRequirement(source: string): string | null {
	if (source === "web-search") {
		if (IN_BROWSER) return "not queried in the browser demo: needs your own search engine (the installed version can use one)";
		return webEngine() ? null : "not queried: needs your own search engine -- an Exa API key or a SearXNG address in the settings (see docs/configuration.md)";
	}
	if (source === "arxiv" && IN_BROWSER) return "not queried in the browser demo: arXiv answers no requests from web pages (the installed version queries it)";
	return source === "semanticscholar" && !s2ApiKey()
		? "not queried: optional, needs a free API key (s2ApiKey in config.json, see docs/configuration.md)"
		: null;
}

export const DEFAULT_PER_SOURCE = 5;
/** Politeness cap towards the free APIs. */
export const MAX_PER_SOURCE = 50;
/** Cap for a search of picked authors' works without a query ("all their
 * work"): one OpenAlex page (200), the same for CrossRef and arXiv. */
export const MAX_AUTHOR_WORKS_PER_SOURCE = 200;

export interface SearchOptions {
	query: string;
	/** Additional phrasings of the same question, searched in the same run;
	 * results are deduplicated ACROSS variants and each record notes which
	 * variants found it (found_by). Variants may come from an LLM -- that is
	 * query shaping, never citation data. */
	queryVariants?: string[];
	perSource?: number;
	sources?: string[];
	/** Code-first sources (codesearch.ts: hf-papers, github-readme,
	 * awesome-lists, gee-github): repositories first, their papers resolved
	 * at arXiv/OpenAlex. Off unless named -- costs up to ~40 s per run. Runs
	 * regardless of `enrich` (identification, not enrichment). */
	codeSources?: string[];
	/** Citation searching from seed papers (DOIs or arXiv ids): their
	 * reference lists and/or the works citing them, from OpenAlex, one
	 * round (snowball.ts). The finds run through every gate like the rest;
	 * a find only the snowball delivered must fit the query blocks. */
	snowball?: { seeds: string[]; direction: SnowballDirection };
	/** Extend an earlier run (snowmerge.ts): no database or code source is
	 * queried, only the snowball round runs. */
	snowballOnly?: boolean;
	/** Identity keys (pipeline.ts identityKey) of the records the extended
	 * run already lists. Such finds leave right after dedupe as duplicates;
	 * their provenance travels in `snowball_known` for the merge. */
	knownKeys?: ReadonlySet<string>;
	/** GitHub topics for the awesome-lists searcher; default from config
	 * (codeListTopics(): env > config.json > remote-sensing,
	 * satellite-imagery, earth-observation). */
	codeListTopics?: string[];
	/** Concept blocks for the BASE query (term groups, see pipeline.ts):
	 * they label on_target/adjacent AND go out as the boolean source query
	 * (arXiv, OpenAlex, Semantic Scholar; CrossRef gets the flattened
	 * terms). Without them every query derives its own blocks (queryBlocks). */
	groupTerms?: unknown;
	/** Metadata filters (min citations, year range, venues, ...). Optional. */
	filters?: ResultFilters;
	/** Authors picked in the wizard's lookup, as OpenAlex ids (exact; the
	 * names travel in filters.pickedAuthors for the other sources and the
	 * post-filter). */
	authorIds?: string[];
	/** Picked journals as OpenAlex source ids (OpenAlex fetches only their
	 * papers; the venue post-filter covers the other sources). */
	sourceIds?: string[];
	/** A list of identifiers instead of a search: the papers are looked up
	 * by DOI / arXiv id at OpenAlex; no other source runs, no topic gates
	 * (the query is the list itself). */
	idList?: ListedId[];
	/** "all": the picked authors' works regardless of the query (OpenAlex
	 * by id citation-sorted, CrossRef/arXiv by name alone; Semantic Scholar
	 * cannot search by author and is skipped, noted as such); default
	 * "query" = author AND query. Only read with picked authors. */
	authorScope?: "query" | "all";
	/** Sort results descending by "cites" or "year" (unknown values last). */
	sort?: SortKey;
	/** Fill missing cites/venue via an OpenAlex identifier lookup; filled
	 * fields are marked in each record's `enriched` map. Default: true. */
	enrich?: boolean;
	/** Receives diagnostics (drops, failures, counts). Default: silent. */
	onWarn?: (message: string) => void;
	/** Abort signal from the agent (Esc). Checked between network steps;
	 * an aborted run throws instead of returning a partial payload. */
	signal?: AbortSignal;
}

/** What runSearch returns: the HTML page, the digest and the JSON sidecar
 * are built from this. */
export type SearchPayload = Awaited<ReturnType<typeof runSearch>>;

/** Records per access level (free, abstract_only, restricted, unknown);
 * records without an access field are not counted. Pure. */
export function countAccess(records: Array<{ access?: AccessInfo }>): Record<AccessLevel, number> {
	const counts: Record<AccessLevel, number> = { free: 0, abstract_only: 0, restricted: 0, unknown: 0 };
	for (const record of records) if (record.access) counts[record.access.level]++;
	return counts;
}

/**
 * Data links for `dois`, taken from the lookup started early in the run
 * (`early`, over `earlyDois`); DOIs that entered the record set only later
 * are looked up now. A failed early lookup is rethrown here, so the link
 * stage degrades it like any other failure. Exported for tests.
 */
export async function collectDataLinks(
	early: Promise<{ links: Map<string, DataLink[]>; error: unknown }> | null,
	earlyDois: string[],
	dois: string[],
	lookup: (dois: string[]) => Promise<Map<string, DataLink[]>> = lookupAllDataLinks,
): Promise<Map<string, DataLink[]>> {
	const links = new Map<string, DataLink[]>();
	if (early) {
		const outcome = await early;
		if (outcome.error) throw outcome.error;
		for (const [doi, found] of outcome.links) links.set(doi, found);
	}
	const asked = new Set(earlyDois.map((doi) => doi.toLowerCase()));
	const late = dois.filter((doi) => !asked.has(doi.toLowerCase()));
	if (late.length) {
		for (const [doi, found] of await lookup(late)) links.set(doi, found);
	}
	return links;
}

/** The DOIs the picked authors list in their own ORCID records; a failed
 * lookup only means less evidence, never a failed search. */
async function ownOrcidDois(authorIds: string[], warn: (message: string) => void, signal?: AbortSignal): Promise<Set<string>> {
	const all = new Set<string>();
	for (const author of (await fetchAuthorMetrics(authorIds, warn)).values()) {
		if (!author.orcid) continue;
		try {
			for (const doi of await lookupOrcidDois(author.orcid, signal)) all.add(doi);
		} catch (error) {
			warn(`ORCID work list not read: ${error instanceof Error ? error.message : error}`);
		}
	}
	return all;
}

export async function runSearch(options: SearchOptions) {
	const warn = options.onWarn ?? (() => {});
	// Author-only search: the picked authors' works ("all") need no topic;
	// every source then ignores the text, so one empty query carries them.
	const authorsOnly = options.authorScope === "all" && (options.filters?.pickedAuthors?.some(Boolean) ?? false)
		&& ![options.query, ...(options.queryVariants ?? [])].some((query) => typeof query === "string" && query.trim());
	const idList = options.idList?.length ? options.idList : null;
	const perSource = Math.min(
		Math.max(1, Math.trunc(options.perSource ?? DEFAULT_PER_SOURCE)),
		authorsOnly ? MAX_AUTHOR_WORKS_PER_SOURCE : MAX_PER_SOURCE,
	);
	const sources = options.sources?.length ? options.sources : Object.keys(SEARCHERS);
	const termGroups = sanitizeTermGroups(options.groupTerms);

	// The primary query plus distinct variants (trimmed, case-insensitive dedupe).
	const queries: string[] = [];
	for (const candidate of [options.query, ...(options.queryVariants ?? [])]) {
		const query = typeof candidate === "string" ? candidate.trim() : "";
		if (query && !queries.some((q) => q.toLowerCase() === query.toLowerCase())) {
			queries.push(query);
		}
	}
	if (!queries.length && authorsOnly) queries.push("");
	if (!queries.length) throw new Error("a search needs a query (or picked authors with the scope \"all their work\")");
	const multiQuery = queries.length > 1;

	// Concept blocks per query: passed group_terms override the BASE
	// query's blocks; every other query derives its own (an expression like
	// "(river OR stream) AND (mask)" parses, plain keywords become one block
	// per content word; quoted/field-syntax queries get none and pass
	// through unchanged). ONE structure per query drives both the boolean
	// source search AND the on_target labeling.
	const blocksByQuery: TermGroups[] = queries.map((query, index) =>
		(idList ? [] : index === 0 && termGroups.length ? termGroups : sanitizeTermGroups(queryBlocks(query))));

	const aborted = () => {
		if (options.signal?.aborted) throw new Error("search aborted by the user");
	};

	// Picked authors narrow the SOURCE queries themselves, so a small run
	// actually fetches the wanted authors' papers instead of the post-filter
	// dropping an author-less head. Only for a pure positive selection --
	// with the "other authors" row (authorsOther) the filter means "these OR
	// anyone unlisted", which no source query can express. The post-filter
	// keeps running either way: it is the guarantee, the scope is the fetch
	// optimization.
	const picked = options.filters?.pickedAuthors?.filter(Boolean) ?? [];
	const scopeAuthors = picked.length ? picked
		: options.filters?.authors?.length && !options.filters.authorsOther
			? options.filters.authors
			: undefined;
	const authorScope: "query" | "all" = picked.length && options.authorScope === "all" ? "all" : "query";
	const authorIds = picked.length ? options.authorIds?.filter(Boolean) : undefined;

	const records: SourceRecord[] = [];
	const sourcesUsed: string[] = [];
	// A failed source stays visible in the payload: the warn() line is
	// transient status chrome, and the reader must be able to tell a failed
	// source from one that honestly found nothing.
	const sourceFailures: Array<{ source: string; error: string }> = [];
	// Sources deliberately not queried (a missing optional key): a neutral
	// note, never a failure.
	const sourcesSkipped: Array<{ source: string; reason: string }> = [];
	// Raw per-source x query hit counts BEFORE any processing -- PRISMA-S
	// "records identified per database", the first number of the flow.
	// `candidates` only for code-first sources: repository->identifier pairs
	// gathered before resolution ("12 candidates, 4 resolved").
	const sourceCounts: Array<{ source: string; query: string; count: number; candidates?: number }> = [];
	const codeSources = options.codeSources ?? [];
	const codeSourcesUsed: string[] = [];
	// Curated lists the awesome-lists source actually read (run-wide; the
	// report names them next to the topics).
	const listsRead: string[] = [];
	// Scope per query: the picked authors are run-wide, the concept blocks
	// belong to THIS query.
	const scopeFor = (index: number): SourceScope => ({
		...(scopeAuthors ? { authors: scopeAuthors } : {}),
		...(authorIds?.length ? { authorIds } : {}),
		...(options.sourceIds?.length ? { sourceIds: options.sourceIds } : {}),
		...(authorScope === "all" ? { authorScope } : {}),
		...(blocksByQuery[index].length ? { blocks: blocksByQuery[index] } : {}),
	});
	// One source x every query; shared by the database and the code-first
	// sources. Sources run CONCURRENTLY (different servers; a server shared
	// by two sources is serialized by its paced client), the queries of one
	// source stay sequential. Everything a source produces is buffered and
	// merged below in the fixed source order, so records, counts, failures
	// and found_by come out exactly as with a sequential run.
	type SourceRun = {
		records: SourceRecord[];
		counts: typeof sourceCounts;
		failures: typeof sourceFailures;
		lists: string[];
		succeeded: boolean;
	};
	const runSource = async (
		source: string,
		run: (query: string, scope: SourceScope) => Promise<{ records: SourceRecord[]; candidates?: number; failures?: Array<{ step: string; error: string }>; listsRead?: string[] }>,
	): Promise<SourceRun> => {
		const out: SourceRun = { records: [], counts: [], failures: [], lists: [], succeeded: false };
		for (const [index, query] of queries.entries()) {
			aborted();
			const qLabel = multiQuery ? ` (Q${index + 1})` : "";
			const label = `source '${source}'${qLabel}`;
			try {
				const found = await run(query, scopeFor(index));
				const candidates = found.candidates !== undefined ? `, ${found.candidates} candidate(s)` : "";
				warn(`${label}: ${found.records.length} record(s)${candidates}`);
				out.counts.push({
					source, query, count: found.records.length,
					...(found.candidates !== undefined ? { candidates: found.candidates } : {}),
				});
				out.records.push(...(multiQuery ? found.records.map((r) => ({ ...r, found_by: [query] })) : found.records));
				out.lists.push(...(found.listsRead ?? []));
				// Partial failures (e.g. candidates found, arXiv resolution
				// rate-limited) are real failures of this run -- same list,
				// step-labelled, so the page and the digest show them.
				for (const failure of found.failures ?? []) {
					warn(`${label}: ${failure.step} failed: ${failure.error}`);
					out.failures.push({ source: `${source} (${failure.step}${qLabel ? `, Q${index + 1}` : ""})`, error: failure.error });
				}
				out.succeeded = true;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				warn(`${label} failed: ${message}`);
				out.failures.push({ source: `${source}${qLabel}`, error: message });
			}
		}
		return out;
	};
	// The picked authors' own ORCID work lists tell namesakes apart (below).
	const orcidLists = authorsOnly && authorIds?.length && options.enrich !== false && !options.snowballOnly
		? ownOrcidDois(authorIds, warn, options.signal)
		: Promise.resolve(new Set<string>());
	type Job = { source: string; kind: "database" | "code" | "citation"; run: Promise<SourceRun> | null; skip?: string };
	const jobs: Job[] = [];
	// A list of identifiers: one OpenAlex lookup replaces every source.
	let idsNotFound: string[] = [];
	if (idList) {
		jobs.push({ source: "openalex", kind: "database", run: (async (): Promise<SourceRun> => {
			const out: SourceRun = { records: [], counts: [], failures: [], lists: [], succeeded: false };
			try {
				const found = await lookupDoiList(idList);
				warn(`source 'openalex': ${found.records.length} of ${idList.length} identifier(s) found`);
				out.records.push(...found.records);
				out.counts.push({ source: "openalex", query: queries[0], count: found.records.length });
				idsNotFound = found.missing;
				if (found.missing.length) out.failures.push({ source: "openalex (identifier lookup)", error: `not found: ${found.missing.join(", ")}` });
				out.succeeded = true;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				warn(`source 'openalex' failed: ${message}`);
				out.failures.push({ source: "openalex", error: message });
			}
			return out;
		})() });
	}
	for (const source of options.snowballOnly || idList ? [] : sources) {
		const search = SEARCHERS[source];
		if (!search) {
			warn(`unknown source '${source}'; skipping (available: ${Object.keys(SEARCHERS).join(", ")})`);
			continue;
		}
		// "All publications of the picked authors": Semantic Scholar's bulk
		// search has no author field, so it cannot serve that scope -- said
		// in the payload instead of returning the query's unrelated head.
		const needsKey = keyRequirement(source);
		if (needsKey) {
			warn(`source '${source}': ${needsKey}`);
			sourcesSkipped.push({ source, reason: needsKey });
			continue;
		}
		if (authorScope === "all" && source === "semanticscholar") {
			const note = "not queried: the bulk search has no author field (author scope: all publications)";
			warn(`source '${source}': ${note}`);
			jobs.push({ source, kind: "database", run: null, skip: note });
			continue;
		}
		jobs.push({ source, kind: "database", run: runSource(source, async (query, scope) => ({ records: await search(query, perSource, scope) })) });
	}
	// Code-first sources: repositories first, papers resolved from what they
	// cite. Identification, not enrichment -- they run even with enrich:false.
	const listTopics = options.codeListTopics ?? codeListTopics();
	const codeContext = { signal: options.signal, warn, listTopics };
	for (const source of options.snowballOnly || idList ? [] : codeSources) {
		const search = CODE_SEARCHERS[source];
		if (!search) {
			warn(`unknown code source '${source}'; skipping (available: ${Object.keys(CODE_SEARCHERS).join(", ")})`);
			continue;
		}
		const codeNeedsKey = keyRequirement(source);
		if (codeNeedsKey) {
			warn(`code source '${source}': ${codeNeedsKey}`);
			sourcesSkipped.push({ source, reason: codeNeedsKey });
			continue;
		}
		jobs.push({ source, kind: "code", run: runSource(source, (query, scope) => search(query, perSource, scope, codeContext)) });
	}
	// Citation searching: once per run (not per query), from the seeds.
	let snowballInfo: (Omit<SnowballResult, "records"> & { direction: SnowballDirection }) | null = null;
	if (options.snowball?.seeds.length) {
		const { seeds, direction } = options.snowball;
		jobs.push({ source: "snowball", kind: "citation", run: (async (): Promise<SourceRun> => {
			const out: SourceRun = { records: [], counts: [], failures: [], lists: [], succeeded: false };
			try {
				const found = await runSnowball(seeds, direction, { signal: options.signal, warn });
				const { records: snowRecords, ...info } = found;
				snowballInfo = { ...info, direction };
				warn(`source 'snowball': ${snowRecords.length} record(s) from ${info.seeds.length} seed(s) (${info.backward} cited, ${info.forward} citing, ${info.requests} OpenAlex requests)`);
				out.records.push(...snowRecords);
				out.counts.push({ source: "snowball", query: `${direction === "back" ? "references of" : direction === "forward" ? "works citing" : "references of and works citing"} ${info.seeds.join(", ") || "(no seed found)"}`, count: snowRecords.length });
				out.succeeded = true;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				if (options.signal?.aborted) throw error;
				warn(`source 'snowball' failed: ${message}`);
				out.failures.push({ source: "snowball", error: message });
			}
			return out;
		})() });
	}
	// allSettled: every started source finishes (or hits the abort check)
	// before the run goes on; an abort then surfaces as the thrown error.
	const settled = await Promise.allSettled(jobs.map((job) => job.run ?? Promise.resolve(null)));
	for (const [index, job] of jobs.entries()) {
		const outcome = settled[index];
		if (outcome.status === "rejected") throw outcome.reason;
		if (job.skip) {
			sourceFailures.push({ source: job.source, error: job.skip });
			continue;
		}
		const result = outcome.value as SourceRun;
		records.push(...result.records);
		sourceCounts.push(...result.counts);
		sourceFailures.push(...result.failures);
		for (const list of result.lists) {
			if (!listsRead.includes(list)) listsRead.push(list);
		}
		if (result.succeeded && job.kind !== "citation") (job.kind === "database" ? sourcesUsed : codeSourcesUsed).push(job.source);
	}

	const { kept, dropped } = filterRecords(records);
	for (const { record, reason } of dropped) {
		const label = record.title || record.doi || record.arxiv_id || "(no identifier)";
		warn(`dropped [${record.source}] "${label}": ${reason}`);
	}
	const merged = dedupe(kept);
	if (merged.length < kept.length) {
		warn(`dedupe merged ${kept.length - merged.length} duplicate record(s)`);
	}
	// Extending an earlier run: finds it already lists are duplicates of it.
	const knownFinds: Array<{ key: string; snowball: string[] }> = [];
	const deduped = options.knownKeys?.size
		? merged.filter((record) => {
			const key = identityKey(record);
			if (!key || !options.knownKeys?.has(key)) return true;
			knownFinds.push({ key, snowball: record.snowball ?? [] });
			return false;
		})
		: merged;
	if (knownFinds.length) warn(`${knownFinds.length} find(s) already in the list`);
	// The data-link lookup needs only DOIs, and they are known from here on:
	// it starts now and runs alongside verification and enrichment (CrossRef
	// takes 1-3 s per batch); the link stage collects it. The outcome is
	// captured, never left as a floating rejection.
	const earlyDataDois = options.enrich === false
		? []
		: [...deduped, ...dropped.map((entry) => entry.record)].map((record) => record.doi).filter(Boolean);
	const earlyDataLinks = earlyDataDois.length
		? lookupAllDataLinks(earlyDataDois, warn).then(
			(links) => ({ links, error: null as unknown }),
			(error: unknown) => ({ links: new Map<string, DataLink[]>(), error }),
		)
		: null;
	// Code pairs that failed the date gate: records only a code source
	// delivered move to the dropped table (listed, selectable, reason named);
	// records a database also delivered lose the late link instead.
	const lateGate = dropLateCodePairs(deduped, (source) => source in CODE_SEARCHERS);
	for (const { record, reason } of lateGate.dropped) {
		warn(`dropped "${record.title}": ${reason}`);
	}
	for (const record of lateGate.stripped) {
		warn(`"${record.title}": late code repository link removed (the paper also came from ${record.sources.filter((s) => !(s in CODE_SEARCHERS)).join(", ")})`);
	}
	// Works of other people with the same name. Only against an answered
	// OpenAlex search by author id: without it nothing is known to compare.
	const namesakeGate = authorsOnly && authorIds?.length && sourcesUsed.includes("openalex")
		? dropNamesakes(lateGate.kept, picked, await orcidLists)
		: { kept: lateGate.kept, dropped: [] };
	if (namesakeGate.dropped.length) warn(`${namesakeGate.dropped.length} record(s) probably by other people with a similar name, moved to dropped`);
	aborted();
	const verified = await verifyAll(namesakeGate.kept, warn, options.signal);
	warn(`verified ${verified.filter((r) => r.verified).length}/${verified.length} records`);

	// Enrichment runs before the user filters so that e.g. min_cites can act
	// on a looked-up count instead of dropping an arXiv record as unknown.
	// The journal-score stage rides on the same switch: enrich: false turns
	// off all OpenAlex lookups beyond the search itself.
	aborted();
	const enrichment = options.enrich === false ? null : await enrichAll(verified, warn);
	const enriched = enrichment ? enrichment.records : verified;
	// Failed Semantic Scholar abstract lookups, by DOI: they word the drop
	// reason honestly ("failed", not "delivered none") and land in the
	// payload -- a transient warn() alone would make the failure
	// undiagnosable from the sidecar afterwards.
	const s2Failures = enrichment?.s2AbstractFailures ?? new Map<string, string>();
	aborted();
	const scored = options.enrich === false ? enriched : await addJournalScores(enriched, warn);

	// Abstract gate: a record still without an abstract AFTER enrichment
	// cannot be judged by the block labeling (title-only matching
	// under-matches systematically) and moves to the dropped table --
	// visible and selectable there, never silently gone. An author-only
	// search has no topic to judge, so it keeps every work (publishers
	// such as Elsevier withhold abstracts from the open sources).
	const abstractGate = authorsOnly || idList ? { kept: scored, dropped: [] } : dropWithoutAbstract(scored, (record) =>
		options.enrich === false
			? "no abstract (sources delivered none; enrichment disabled)"
			: !s2ApiKey()
				? "no abstract (sources and the OpenAlex lookup delivered none)"
			: s2Failures.has(record.doi)
				? "no abstract (sources and the OpenAlex lookup delivered none; the Semantic Scholar lookup failed -- the abstract may exist)"
				: "no abstract (sources, the OpenAlex and the Semantic Scholar lookup delivered none)");
	for (const { record, reason } of abstractGate.dropped) {
		warn(`dropped "${record.title}": ${reason}`);
	}
	if (abstractGate.dropped.length) {
		warn(`abstract gate removed ${abstractGate.dropped.length} record(s), kept ${abstractGate.kept.length}`);
	}

	// Topic gate for code-first finds: a paper only a code source
	// delivered must itself fit the query blocks (the repository matched,
	// not necessarily the paper). Runs after the abstract gate, so it
	// judges the final abstracts.
	const topicGate = dropOffTopicCodeRecords(abstractGate.kept, blocksByQuery, (source) => source in CODE_SEARCHERS || source === "snowball");
	const offTopicSnowball = topicGate.dropped.filter(({ record }) => record.sources.every((source) => source === "snowball")).length;
	for (const { record, reason } of topicGate.dropped) {
		warn(`dropped "${record.title}": ${reason}`);
	}

	const filters = options.filters ?? {};
	const filterResult = applyFilters(topicGate.kept, filters);
	for (const { record, reason } of filterResult.dropped) {
		warn(`${reason}: "${record.title}"`);
	}
	if (filterResult.dropped.length) {
		warn(`filters removed ${filterResult.dropped.length} record(s), kept ${filterResult.kept.length}`);
	}

	const sorted = options.sort ? sortRecords(filterResult.kept, options.sort) : filterResult.kept;
	// Labeling across ALL confirmed queries: on_target = full match of at
	// least one query's blocks, regardless of which query surfaced the
	// record (found_by stays pure provenance).
	const anyBlocks = blocksByQuery.some((blocks) => blocks.length);
	const grouped = groupAcrossQueries(sorted, blocksByQuery);
	if (anyBlocks) {
		const onTarget = grouped.filter((r) => r.group === "on_target").length;
		warn(`grouped: ${onTarget} on_target, ${grouped.length - onTarget} adjacent`);
	} else {
		warn("no grouping rules supplied; results are ungrouped");
	}

	// Link stages: ONE pass over kept + dropped records (interesting papers
	// land in the dropped table too). Ride the enrich switch like every
	// lookup beyond the search itself.
	aborted();
	const droppedEntries = [...dropped, ...lateGate.dropped, ...namesakeGate.dropped, ...abstractGate.dropped, ...topicGate.dropped, ...filterResult.dropped];
	let results: Array<(typeof grouped)[number] & { access?: AccessInfo }> = grouped;
	let droppedOut = droppedEntries;
	if (options.enrich !== false) {
		const combined = [...grouped, ...droppedEntries.map((entry) => entry.record)] as typeof grouped;
		// Code links named in the abstracts (no request), then the data and
		// code archives the publishers deposited at CrossRef (one batched
		// request per 100 DOIs) -- both on every search, for kept AND dropped
		// rows.
		const linked = addCodeLinks(combined, warn);
		aborted();
		const withData = await addDataLinks(linked, warn, (dois) => collectDataLinks(earlyDataLinks, earlyDataDois, dois));
		// Access stage over the same list: dropped rows are tickable too, so
		// they need the open-access level and the open PDF locations as well.
		aborted();
		const withLinks = await addAccessStatus(withData, warn);
		// All three stages map their input 1:1 (same length, same order). A
		// violation would silently re-pair drop reasons with the wrong
		// records, so it fails loudly here instead.
		if (linked.length !== combined.length || withData.length !== combined.length || withLinks.length !== combined.length) {
			throw new Error(`code-link/data-link/access stage returned ${withLinks.length} record(s) for ${combined.length} input(s)`);
		}
		results = withLinks.slice(0, grouped.length) as typeof results;
		droppedOut = droppedEntries.map((entry, index) => ({
			reason: entry.reason,
			record: withLinks[grouped.length + index],
		}));
	}

	// Dropped records stay inspectable: nothing disappears silently --
	// junk drops and user-filter drops alike ship with full record and
	// reason. Grouping rules and filters used are part of the payload, so
	// every label and every exclusion is reproducible by the reader.
	const filtersActive = Object.values(filters).some(
		(value) => value !== undefined && (!Array.isArray(value) || value.length),
	);
	return {
		query: queries[0] ?? options.query,
		query_variants: multiQuery ? queries.slice(1) : null,
		// A looked-up identifier list: the identifiers OpenAlex does not know.
		...(idList ? { ids_not_found: idsNotFound } : {}),
		generated: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
		sources_used: sourcesUsed,
		// Requested depth, logged by digest and HTML meta.
		per_source: perSource,
		source_failures: sourceFailures.length ? sourceFailures : null,
		// Failed abstract lookups are a fact about this run, like a failed
		// source: without this field a rate-limited Semantic Scholar pool is
		// invisible in the sidecar and its drops read as "the source has no
		// abstract". One entry per provider (only S2 looks up abstracts today).
		sources_skipped: sourcesSkipped.length ? sourcesSkipped : null,
		// Whether OpenAlex ran on an own API key or on the budget shared by
		// every machine behind the same IP address (null: OpenAlex unused).
		openalex_keyed: sourcesUsed.includes("openalex") ? Boolean(openAlexApiKey()) : null,
		abstract_lookup_failures: s2Failures.size
			? [{
				source: "semanticscholar",
				error: s2Failures.values().next().value ?? "",
				records: s2Failures.size,
			}]
			: null,
		// Per-source transparency (PRISMA-S: document the strategy per
		// database): the expression each source ACTUALLY received, per
		// query. arXiv = boolean all:-syntax incl. the au: author clause;
		// OpenAlex = the boolean block search (or the plain text without
		// blocks); CrossRef = the flattened block terms (no boolean there);
		// Semantic Scholar = the bulk endpoint's +/| syntax.
		arxiv_queries: sourcesUsed.includes("arxiv")
			? queries.map((query, index) => buildSearchQuery(query, scopeAuthors, blocksByQuery[index]))
			: null,
		openalex_queries: sourcesUsed.includes("openalex")
			? queries.map((query, index) => {
				const params = buildWorksParams(query, perSource, scopeFor(index));
				const search = params.get("search");
				const filter = params.get("filter");
				return `${search !== null ? search : `(no text search; sort=${params.get("sort")})`}${filter ? ` [filter: ${filter}]` : ""}`;
			})
			: null,
		crossref_queries: sourcesUsed.includes("crossref")
			? queries.map((query, index) => {
				const params = buildCrossrefParams(query, perSource, scopeFor(index));
				const text = params.get("query");
				const author = params.get("query.author");
				const filter = params.get("filter");
				return `${text !== null ? text : "(no text query; author field only)"}${author ? ` [query.author: ${author}]` : ""}${filter ? ` [filter: ${filter}]` : ""}`;
			})
			: null,
		semanticscholar_queries: sourcesUsed.includes("semanticscholar")
			? queries.map((query, index) => buildBulkQuery(query, blocksByQuery[index]))
			: null,
		// Code-first sources of this run and what each received (PRISMA
		// "other methods": the reader sees which repository search ran).
		code_sources_used: codeSourcesUsed.length ? codeSourcesUsed : null,
		// Citation searching of this run (null without seeds): seeds found,
		// seeds unknown to OpenAlex, direction, works per direction.
		snowball: snowballInfo as (Omit<SnowballResult, "records"> & { direction: SnowballDirection }) | null,
		// Extending an earlier run: finds that run already lists, with the
		// seeds that led to them (null otherwise).
		snowball_known: options.knownKeys ? knownFinds : null,
		code_queries: codeSourcesUsed.length
			? Object.fromEntries(codeSourcesUsed.map((source) => [source, queries.map((query, index) => {
				const words = searchWords(query, blocksByQuery[index]);
				switch (source) {
					case "hf-papers": return buildHfQuery(query, blocksByQuery[index]);
					case "github-readme": return `${words} "arxiv.org" in:readme`;
					case "gee-github": return `${blockQuery(query, blocksByQuery[index])} "code.earthengine.google.com" in:readme "doi.org" in:readme`;
					case "datacite-software": return `${dataciteBlockQuery(query, blocksByQuery[index])} [resource type: software]`;
					case "web-search": return `${webQueries(words).map((text) => `"${text}"`).join(" + ")} [${webEngine() === "searxng" ? "your SearXNG instance" : "Exa, your API key"}]`;
					case "awesome-lists": return `lists tagged ${listTopics.length ? listTopics.join(", ") : "(no topics)"}; lists read: ${listsRead.length ? listsRead.join(", ") : "none"}; entries matched against the blocks ${blocksByQuery[index].length ? blocksByQuery[index].map((b) => `(${b.join(" OR ")})`).join(" AND ") : "(none -- skipped)"}`;
					default: return words;
				}
			})]))
			: null,
		// Author lookup scope (null: no picked author): who was picked, in
		// which position, and whether the query still applied.
		author_scope: picked.length
			? {
				names: picked,
				ids: authorIds ?? [],
				position: options.filters?.authorPosition ?? "any",
				scope: authorScope,
			}
			: null,
		grouping: blocksByQuery[0].length ? blocksByQuery[0] : null,
		// Per-query blocks; null = that query carried no blocks (quoted/field
		// syntax) and passed through unchanged.
		grouping_by_query: multiQuery
			? queries.map((query, index) => ({
				query,
				groups: blocksByQuery[index].length ? blocksByQuery[index] : null,
			}))
			: null,
		// PRISMA flow numbers: every count is the plain length of a list this
		// run produced -- identified (raw per-source hits, pre-dedupe),
		// removed as uncitable by the junk filter, duplicates merged, screened
		// (= post-dedupe), removed without abstract, excluded by the requested
		// filters (reasons ship in `dropped`), included; with code sources
		// also the late code pairs and the off-topic code-only finds. Verification,
		// enrichment and grouping never change the count.
		source_counts: sourceCounts.length ? sourceCounts : null,
		flow: {
			identified: records.length,
			junk_removed: dropped.length,
			duplicates_removed: kept.length - merged.length + knownFinds.length,
			screened: deduped.length,
			// Optional: only present when a code-first source ran.
			...(codeSourcesUsed.length ? { late_code_pairs_removed: lateGate.dropped.length } : {}),
			...(namesakeGate.dropped.length ? { namesakes_removed: namesakeGate.dropped.length } : {}),
			no_abstract_removed: abstractGate.dropped.length,
			...(codeSourcesUsed.length ? { off_topic_code_removed: topicGate.dropped.length - offTopicSnowball } : {}),
			// Optional: only present when citation searching ran.
			...(snowballInfo ? { identified_citation: records.filter((record) => record.source === "snowball").length, off_topic_snowball_removed: offTopicSnowball } : {}),
			excluded_by_filters: filterResult.dropped.length,
			included: results.length,
		},
		// Access levels of the results table (OpenAlex open-access status;
		// null when enrichment is off).
		access_counts: options.enrich === false ? null : countAccess(results),
		filters: filtersActive ? filters : null,
		sort: options.sort ?? null,
		results,
		dropped: droppedOut,
	};
}

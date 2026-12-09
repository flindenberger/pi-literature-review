/**
 * OpenAlex client: the works search (boolean block search in the search
 * parameter, optional author filter) and the facet pre-queries behind the
 * wizard's journal and author pickers. OpenAlex ships abstracts as an
 * inverted index (word -> positions); reconstruction below is a
 * deterministic reassembly of API data. The DOI comes only from the API's
 * doi field -- never scraped out of text; the venue is plain API metadata.
 */

import { openAlexApiKey } from "../config.ts";
import { contactMailto, type SourceRecord, type SourceScope, userAgentHeader } from "../types.ts";
import { pacedClient } from "./polite.ts";

const BASE_URL = "https://api.openalex.org/works";
const AUTOCOMPLETE_URL = "https://api.openalex.org/autocomplete/authors";
/** OpenAlex accepts up to 50 pipe-joined values in one filter. */
const DOI_BATCH_SIZE = 50;

/** Appended to a rate-limit failure. Without a key every machine behind
 * the same IP address shares one small daily budget (a university network
 * uses it up quickly); a free key gives an own budget. */
const RATE_LIMIT_HINT = (): string => openAlexApiKey()
	? "the daily budget of your OpenAlex API key is used up or OpenAlex is busy; it resets daily"
	: "without an API key OpenAlex shares one small daily budget with everyone on your network; a free key "
		+ "(openalex.org/settings/api-key) gives you your own -- set openAlexApiKey in the configuration "
		+ "(browser: Settings, Sources) or PI_LITERATURE_REVIEW_OPENALEX_API_KEY";

/** A refused key (401/403): name the setting to fix. */
export const openAlexStatusHint = (status: number): string | null => (status === 401 || status === 403) && openAlexApiKey()
	? "OpenAlex did not accept the API key; check openAlexApiKey in the configuration (or remove it to search without a key)"
	: null;

/**
 * Three clients, because the endpoints have different needs. All three talk
 * to one server, so each keeps its own spacing module-wide and the retry
 * honors a Retry-After header (see polite.ts).
 *
 * Search cluster: the works search and the facet pre-queries. This is the
 * endpoint OpenAlex throttles; a 429 here is a wait, not a dead source.
 */
const fetchSearch = pacedClient({ label: "OpenAlex", spacingMs: 1_000, rateLimitHint: RATE_LIMIT_HINT, statusHint: openAlexStatusHint });

/** Identifier lookups (DOI batches, enrichment). Not throttled, but batched
 * and running alongside the other sources -- a small spacing keeps the burst
 * civil. Shared with enrich.ts so both paths queue in one line. */
export const fetchLookup = pacedClient({ label: "OpenAlex", spacingMs: 250, rateLimitHint: RATE_LIMIT_HINT, statusHint: openAlexStatusHint });

/** The wizard's author typing row. A retry would sleep seconds and freeze
 * the keystroke, so its caller sends a single attempt. */
const fetchType = pacedClient({ label: "OpenAlex", spacingMs: 100, statusHint: openAlexStatusHint });

/** Headers every OpenAlex request carries; the API key (when configured)
 * as a bearer header, so it never appears in a URL, a log or an error. */
export const openAlexHeaders = (): Record<string, string> => {
	const key = openAlexApiKey();
	return { ...userAgentHeader(), Accept: "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) };
};
const HEADERS = openAlexHeaders;

/** Query parameters every OpenAlex request carries: the contact address
 * opts into the polite pool whenever one is configured. One place, so no
 * call site can forget it. */
function withContact(params: URLSearchParams): URLSearchParams {
	const mailto = contactMailto();
	if (mailto) params.set("mailto", mailto);
	return params;
}

/** Rebuild the abstract text from OpenAlex's inverted index. String ops
 * only; the enrichment stage fills missing abstracts from the same work
 * objects. */
export function reconstructAbstract(invertedIndex: unknown): string {
	if (!invertedIndex || typeof invertedIndex !== "object") return "";
	const positioned: Array<[number, string]> = [];
	for (const [word, positions] of Object.entries(invertedIndex as Record<string, number[]>)) {
		if (!Array.isArray(positions)) continue;
		for (const position of positions) {
			if (Number.isInteger(position)) positioned.push([position, word]);
		}
	}
	positioned.sort((a, b) => a[0] - b[0]);
	return positioned.map(([, word]) => word).join(" ").trim();
}

/**
 * Author scope as an OpenAlex filter= value: raw_author_name.search is the
 * documented full-text search over author names as printed on the works;
 * "|" OR-joins the names. Commas and pipes are OpenAlex filter syntax and
 * are stripped from the names ("Kuenzer, C." arrives as a tool param like
 * that). Pure; exported for offline tests. Empty result = no filter.
 */
export function buildAuthorSearchFilter(authors: string[] | undefined): string {
	const names = (authors ?? [])
		.map((name) => name.replace(/[|,]/g, " ").replace(/\s+/g, " ").trim())
		.filter(Boolean);
	return names.length ? `raw_author_name.search:${names.join("|")}` : "";
}

/** Author ids as an OpenAlex filter= value: authorships.author.id takes
 * pipe-joined ids (A5059343226|A...). Ids are taken as given, URL prefixes
 * stripped. Pure. Empty = no filter. */
export function buildAuthorIdFilter(ids: string[] | undefined): string {
	const clean = (ids ?? [])
		.map((id) => id.replace(/^https?:\/\/openalex\.org\//i, "").trim())
		.filter((id) => /^A\d+$/.test(id));
	return clean.length ? `authorships.author.id:${clean.join("|")}` : "";
}

/** Picked journals as an OpenAlex filter: primary_location.source.id with
 * pipe-joined source ids. Pure. Empty = no filter. */
export function buildSourceIdFilter(ids: string[] | undefined): string {
	const clean = (ids ?? [])
		.map((id) => id.replace(/^https?:\/\/openalex\.org\//i, "").trim())
		.filter((id) => /^S\d+$/.test(id));
	return clean.length ? `primary_location.source.id:${clean.join("|")}` : "";
}

export interface JournalMatch {
	/** Short OpenAlex source id, "S141808269". */
	id: string;
	name: string;
	/** Publisher as OpenAlex prints it, empty when unknown. */
	hint: string;
	works: number | undefined;
	/** ISSN, empty when unknown. */
	issn: string;
}

/** Pure: the source autocomplete answer -> journals (measured shape
 * 2026-12-01: results[].id/display_name/hint/works_count/external_id). */
export function parseSourceAutocomplete(data: unknown): JournalMatch[] {
	const results = (data as { results?: unknown })?.results;
	if (!Array.isArray(results)) return [];
	const seen = new Set<string>();
	const matches: JournalMatch[] = [];
	for (const entry of results as Array<Record<string, unknown>>) {
		const id = typeof entry?.id === "string" ? entry.id.replace(/^https?:\/\/openalex\.org\//i, "").trim() : "";
		const name = typeof entry?.display_name === "string" ? entry.display_name.trim() : "";
		if (!/^S\d+$/.test(id) || !name || seen.has(id)) continue;
		seen.add(id);
		const hint = typeof entry.hint === "string" ? entry.hint.trim() : "";
		matches.push({
			id,
			name,
			hint: /unknown/i.test(hint) ? "" : hint,
			works: Number.isInteger(entry.works_count) ? (entry.works_count as number) : undefined,
			issn: typeof entry.external_id === "string" ? entry.external_id.trim() : "",
		});
	}
	return matches;
}

/** Journal name lookup for "@" in the request box: GET /autocomplete/
 * sources?q=<prefix>. An optional signal bounds the wait. */
export async function autocompleteSources(prefix: string, signal?: AbortSignal): Promise<JournalMatch[]> {
	const params = withContact(new URLSearchParams({ q: prefix.trim() }));
	const response = await fetchType(
		`${AUTOCOMPLETE_URL.replace(/authors$/, "sources")}?${params}`,
		{ headers: HEADERS(), ...(signal ? { signal } : {}) },
		{ retry: false },
	);
	return parseSourceAutocomplete(await response.json());
}

export interface AuthorMatch {
	/** Short OpenAlex id, "A5059343226". */
	id: string;
	name: string;
	/** Institution line as OpenAlex prints it ("University of Würzburg,
	 * Germany"), empty when unknown. */
	hint: string;
	works: number | undefined;
	cites: number | undefined;
	orcid: string;
}

/** Pure: the author autocomplete answer -> matches (measured shape
 * 2026-09-13: results[].id/display_name/hint/works_count/cited_by_count/
 * external_id). Entries without a usable id are skipped; duplicates by id
 * collapse (OpenAlex sometimes lists a person twice under DIFFERENT ids --
 * those stay, the row shows works and institution to tell them apart). */
export function parseAuthorAutocomplete(data: unknown): AuthorMatch[] {
	const results = (data as { results?: unknown })?.results;
	if (!Array.isArray(results)) return [];
	const seen = new Set<string>();
	const matches: AuthorMatch[] = [];
	for (const entry of results as Array<Record<string, unknown>>) {
		const id = typeof entry?.id === "string" ? entry.id.replace(/^https?:\/\/openalex\.org\//i, "").trim() : "";
		const name = typeof entry?.display_name === "string" ? entry.display_name.trim() : "";
		if (!/^A\d+$/.test(id) || !name || seen.has(id)) continue;
		seen.add(id);
		matches.push({
			id,
			name,
			hint: typeof entry.hint === "string" ? entry.hint.trim() : "",
			works: Number.isInteger(entry.works_count) ? (entry.works_count as number) : undefined,
			cites: Number.isInteger(entry.cited_by_count) ? (entry.cited_by_count as number) : undefined,
			orcid: typeof entry.external_id === "string" ? entry.external_id.trim() : "",
		});
	}
	return matches;
}

/** Author name lookup for the wizard's typing row: GET /autocomplete/
 * authors?q=<prefix>, the best ten. An optional signal bounds the wait. */
export async function autocompleteAuthors(prefix: string, signal?: AbortSignal): Promise<AuthorMatch[]> {
	const params = withContact(new URLSearchParams({ q: prefix.trim() }));
	// retry: false -- a rate-limit sleep here would freeze the typing row.
	const response = await fetchType(
		`${AUTOCOMPLETE_URL}?${params}`,
		{ headers: HEADERS(), ...(signal ? { signal } : {}) },
		{ retry: false },
	);
	return parseAuthorAutocomplete(await response.json());
}

/**
 * Concept blocks as an OpenAlex boolean search string. OpenAlex supports
 * full boolean queries in its search parameter:
 * UPPERCASE AND/OR/NOT, parentheses, quoted phrases (stemming and stopword
 * removal still apply on their side). Multi-word terms are quoted so they
 * match as phrases. Pure; exported for offline tests. Empty result = no
 * blocks, caller falls back to the plain query text.
 */
export function buildBlockSearch(blocks: string[][] | undefined): string {
	const groups = (blocks ?? [])
		.map((group) => group.map((term) => term.replace(/"/g, "").trim()).filter(Boolean))
		.filter((group) => group.length);
	if (!groups.length) return "";
	return groups
		.map((group) => {
			const terms = group.map((term) => (term.includes(" ") ? `"${term}"` : term));
			return terms.length > 1 ? `(${terms.join(" OR ")})` : terms[0];
		})
		.join(" AND ");
}

/** The parameters of one works request: the boolean block search (or the
 * plain text) plus the author scope -- picked authors by OpenAlex id
 * (exact) or by name (raw_author_name.search); with authorScope "all" the
 * text search is dropped and the author's works come citation-sorted.
 * Pure; exported so the payload can show what was sent. */
/** Record types EXCLUDED from OpenAlex work searches (negated filter):
 * peer-review reports and author replies of open review platforms,
 * supplementary material, datasets and paratext (covers, issue matter)
 * are not papers. Errata and retraction notices stay: they concern
 * papers. Only types OpenAlex still lists may appear: an unknown type
 * ("grant", removed by OpenAlex) fails every request with HTTP 400. */
const OPENALEX_EXCLUDED_TYPES = ["peer-review", "supplementary-materials", "paratext", "dataset"];

export function buildWorksParams(query: string, rows: number, scope?: SourceScope): URLSearchParams {
	const params = new URLSearchParams();
	const allByAuthor = scope?.authorScope === "all" && ((scope.authorIds?.length ?? 0) > 0 || (scope.authors?.length ?? 0) > 0);
	if (!allByAuthor) {
		// Blocks (OR synonyms, AND between concepts) go out as a REAL boolean
		// search; without blocks the plain text keeps the legacy behavior
		// (OpenAlex ANDs plain words by itself).
		params.set("search", buildBlockSearch(scope?.blocks) || query);
	} else {
		params.set("sort", "cited_by_count:desc");
	}
	params.set("per-page", String(Math.min(rows, 200)));
	// Picked authors narrow the fetch itself: OpenAlex then returns per-page
	// papers BY those authors on the topic instead of the global relevance
	// head the post-filter would decimate. Ids win over names (exact).
	const authorFilter = buildAuthorIdFilter(scope?.authorIds) || buildAuthorSearchFilter(scope?.authors);
	const sourceFilter = buildSourceIdFilter(scope?.sourceIds);
	// Type exclusion first, then the author and journal filters (comma = AND).
	params.set("filter", [`type:!${OPENALEX_EXCLUDED_TYPES.join("|")}`, authorFilter, sourceFilter].filter(Boolean).join(","));
	return params;
}

export async function searchOpenalex(query: string, rows: number, scope?: SourceScope): Promise<SourceRecord[]> {
	const params = withContact(buildWorksParams(query, rows, scope));
	const response = await fetchSearch(`${BASE_URL}?${params}`, { headers: HEADERS() });
	const data = (await response.json()) as Record<string, any>;
	const items: Array<Record<string, any>> = (data?.results ?? []).slice(0, rows);

	return items.map(toSourceRecord);
}

/** One OpenAlex work object -> our record shape. Pure; shared by the
 * search above and the DOI lookup below so both paths map identically. */
export function toSourceRecord(item: Record<string, any>): SourceRecord {
	const doi = typeof item.doi === "string"
		? item.doi.replace("https://doi.org/", "").trim()
		: "";
	const primary = item.primary_location ?? {};
	const openAccess = item.open_access ?? {};
	const year = Number.isInteger(item.publication_year)
		? String(item.publication_year)
		: typeof item.publication_date === "string" && /^\d{4}/.test(item.publication_date)
			? item.publication_date.slice(0, 4)
			: null;

	return {
		title: typeof item.title === "string" ? item.title.trim() : "",
		authors: ((item.authorships as Array<Record<string, any>>) ?? [])
			.map((authorship) => authorship?.author?.display_name)
			.filter((name: unknown): name is string => typeof name === "string" && !!name.trim())
			.map((name) => name.trim()),
		year,
		venue: typeof primary?.source?.display_name === "string"
			? primary.source.display_name.trim()
			: "",
		doi,
		arxiv_id: "",
		pdf_url: (typeof primary?.pdf_url === "string" && primary.pdf_url.trim())
			|| (openAccess?.is_oa && typeof openAccess?.oa_url === "string" && openAccess.oa_url.trim())
			|| "",
		url: (typeof primary?.landing_page_url === "string" && primary.landing_page_url.trim())
			|| (typeof item.id === "string" ? item.id.trim() : ""),
		cites: Number.isInteger(item.cited_by_count) ? (item.cited_by_count as number) : null,
		source: "openalex",
		abstract: reconstructAbstract(item.abstract_inverted_index),
		venue_id: typeof primary?.source?.id === "string"
			? primary.source.id.replace("https://openalex.org/", "").trim()
			: "",
	};
}

/**
 * Exact lookup by DOI (no relevance ranking involved): the code-first
 * search turns DOIs found in repository READMEs into records here. Batched
 * 50 per request via OpenAlex's pipe-joined filter; DOIs OpenAlex does not
 * know are simply absent from the result. Order follows the API answer.
 */
export async function lookupOpenalexDois(dois: string[]): Promise<SourceRecord[]> {
	const unique = [...new Set(dois.map((d) => d.trim().toLowerCase()).filter(Boolean))];
	const records: SourceRecord[] = [];
	for (let i = 0; i < unique.length; i += DOI_BATCH_SIZE) {
		const batch = unique.slice(i, i + DOI_BATCH_SIZE);
		const params = withContact(new URLSearchParams({
			filter: `doi:${batch.join("|")}`,
			"per-page": String(DOI_BATCH_SIZE),
		}));
		const response = await fetchLookup(`${BASE_URL}?${params}`, { headers: HEADERS() });
		const data = (await response.json()) as Record<string, any>;
		records.push(...((data?.results ?? []) as Array<Record<string, any>>).map(toSourceRecord));
	}
	return records;
}

/** Pure: the arXiv id a work names among its locations (an arxiv.org
 * page or the preprint's DataCite DOI), version suffix dropped; "" if none. */
export function arxivIdOfWork(item: Record<string, any>): string {
	for (const location of (item?.locations as Array<Record<string, any>>) ?? []) {
		const url = String(location?.landing_page_url ?? location?.pdf_url ?? "");
		const match = /arxiv\.org\/(?:abs|pdf)\/([^?#\s]+?)(?:\.pdf)?$/i.exec(url) ?? /10\.48550\/arxiv\.(.+)$/i.exec(url);
		if (match) return match[1].replace(/v\d+$/i, "");
	}
	return "";
}

/**
 * arXiv ids resolved through OpenAlex (for the browser demo, where the
 * arXiv API allows no requests from web pages): looked up by the DOI
 * DataCite registers for every preprint (10.48550/arXiv.<id>). OpenAlex
 * may answer with the journal version the preprint was merged into; the
 * id is matched back through the work's locations, never through its DOI.
 * Ids OpenAlex does not know are absent from the result.
 */
export async function lookupArxivViaOpenalex(ids: string[]): Promise<SourceRecord[]> {
	const wanted = new Set(ids.map((id) => id.trim().replace(/v\d+$/i, "").toLowerCase()).filter(Boolean));
	const records: SourceRecord[] = [];
	const unique = [...wanted];
	for (let i = 0; i < unique.length; i += DOI_BATCH_SIZE) {
		const batch = unique.slice(i, i + DOI_BATCH_SIZE).map((id) => `10.48550/arxiv.${id}`);
		const params = withContact(new URLSearchParams({ filter: `doi:${batch.join("|")}`, "per-page": String(DOI_BATCH_SIZE) }));
		const response = await fetchLookup(`${BASE_URL}?${params}`, { headers: HEADERS() });
		const data = (await response.json()) as Record<string, any>;
		for (const item of (data?.results ?? []) as Array<Record<string, any>>) {
			const arxivId = arxivIdOfWork(item);
			if (arxivId && wanted.has(arxivId.toLowerCase())) records.push({ ...toSourceRecord(item), arxiv_id: arxivId, resolved_via: "openalex" });
		}
	}
	return records;
}

/**
 * Access level of a paper, from the OpenAlex work object:
 *   free          -- open access per OpenAlex (gold, diamond, hybrid,
 *                    green, bronze); arXiv records are always free
 *   abstract_only -- work type conference-abstract: no paper PDF exists
 *   restricted    -- not open access; a subscription (e.g. a university
 *                    network) may still reach it in the browser
 *   unknown       -- no DOI, or OpenAlex does not know it
 */
export type AccessLevel = "free" | "abstract_only" | "restricted" | "unknown";

export interface AccessInfo {
	level: AccessLevel;
	/** OpenAlex open_access.oa_status verbatim (gold, green, closed, ...). */
	oa_status?: string;
	/** Every open-access PDF location OpenAlex lists, best location first. */
	pdf_urls?: string[];
	/** OpenAlex work type verbatim (article, conference-paper, preprint, ...). */
	work_type?: string;
	/** Type of the primary location's source verbatim (journal, conference, repository, ...). */
	source_type?: string;
	/** False when OpenAlex lists neither references nor citing works: the
	 * citation graph would have nothing to draw. */
	graph?: boolean;
}

/** Image files that OpenAlex sometimes lists as a pdf_url (graphical
 * abstracts) are no PDF and are left out. */
const IMAGE_URL = /\.(jpe?g|png|gif|webp|svg)(\?|$)/i;

/** Access info from one OpenAlex work object. Pure; every value is copied
 * from the API answer, the level follows fixed rules. */
export function accessFromWork(work: Record<string, any>): AccessInfo {
	const openAccess = work?.open_access ?? {};
	const oaStatus = typeof openAccess.oa_status === "string" ? openAccess.oa_status : undefined;
	const urls: string[] = [];
	const add = (value: unknown) => {
		if (typeof value !== "string") return;
		const url = value.trim();
		if (url && !IMAGE_URL.test(url) && !urls.includes(url)) urls.push(url);
	};
	add(work?.best_oa_location?.pdf_url);
	for (const location of (work?.locations ?? []) as Array<Record<string, any>>) {
		if (location?.is_oa === true) add(location.pdf_url);
	}
	const level: AccessLevel = work?.type === "conference-abstract"
		? "abstract_only"
		: openAccess.is_oa === true
			? "free"
			: openAccess.is_oa === false
				? "restricted"
				: "unknown";
	const workType = typeof work?.type === "string" && work.type ? work.type : undefined;
	const sourceType = typeof work?.primary_location?.source?.type === "string" && work.primary_location.source.type ? work.primary_location.source.type : undefined;
	return {
		level,
		...(oaStatus ? { oa_status: oaStatus } : {}),
		...(urls.length ? { pdf_urls: urls } : {}),
		...(workType ? { work_type: workType } : {}),
		...(sourceType ? { source_type: sourceType } : {}),
		...(typeof work?.referenced_works_count === "number" && typeof work?.cited_by_count === "number"
			? { graph: work.referenced_works_count > 0 || work.cited_by_count > 0 }
			: {}),
	};
}

/**
 * Access info for a list of DOIs, keyed by lowercased DOI. Batched 50 per
 * request; DOIs OpenAlex does not know are absent from the map. Throws on
 * a non-2xx answer (the caller degrades to "unknown").
 */
export async function lookupAccessByDoi(dois: string[]): Promise<Map<string, AccessInfo>> {
	const unique = [...new Set(dois.map((d) => d.trim().toLowerCase()).filter(Boolean))];
	const access = new Map<string, AccessInfo>();
	for (let i = 0; i < unique.length; i += DOI_BATCH_SIZE) {
		const batch = unique.slice(i, i + DOI_BATCH_SIZE);
		const params = withContact(new URLSearchParams({
			filter: `doi:${batch.join("|")}`,
			select: "doi,type,open_access,best_oa_location,locations,primary_location,referenced_works_count,cited_by_count",
			"per-page": String(DOI_BATCH_SIZE),
		}));
		const response = await fetchLookup(`${BASE_URL}?${params}`, { headers: HEADERS() });
		const data = (await response.json()) as Record<string, any>;
		for (const work of (data?.results ?? []) as Array<Record<string, any>>) {
			const doi = typeof work?.doi === "string" ? work.doi.replace("https://doi.org/", "").toLowerCase() : "";
			if (doi) access.set(doi, accessFromWork(work));
		}
	}
	return access;
}

/** One bucket of a facet query below: plain API metadata. Journals and
 * authors share the shape. */
export interface Facet {
	/** OpenAlex id -- a source id ("S43295729", feeds the journal score
	 * lookup) or an author id ("A5059343226", feeds the author metrics
	 * lookup). */
	id: string;
	name: string;
	count: number;
}

/**
 * Parse the group_by buckets of an OpenAlex works response into facets
 * (the wizard's journal and author pickers). Pure and exported for offline
 * tests. Buckets without a display name (works without a source, e.g. some
 * preprints) are dropped; order is by count descending, deterministic
 * tie-break by name.
 */
export function parseFacets(data: unknown, limit: number): Facet[] {
	const buckets = Array.isArray((data as Record<string, any>)?.group_by)
		? ((data as Record<string, any>).group_by as Array<Record<string, any>>)
		: [];
	return buckets
		.map((bucket) => ({
			id: typeof bucket?.key === "string" ? bucket.key.replace("https://openalex.org/", "").trim() : "",
			name: typeof bucket?.key_display_name === "string" ? bucket.key_display_name.trim() : "",
			count: Number.isInteger(bucket?.count) ? (bucket.count as number) : 0,
		}))
		.filter((facet) => facet.name && facet.name.toLowerCase() !== "unknown")
		.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
		.slice(0, Math.max(1, limit));
}

/** The listed head of a facet query plus everything behind it (the picker
 * shows an explicit "other ..." row, so selecting every row really means
 * "no filter"). */
export interface FacetPage {
	listed: Facet[];
	/** Works matching the query that sit OUTSIDE the listed facets:
	 * meta.count minus the listed buckets (works without a source / without
	 * a listed author included). Plain API arithmetic -- nothing estimated. */
	otherCount: number;
}

/**
 * Parse a facet response into the listed head AND the count behind it.
 * meta.count is the total number of matching works; without it (degenerate
 * responses) the bucket sum is the honest floor.
 */
export function parseFacetPage(data: unknown, limit: number): FacetPage {
	const listed = parseFacets(data, limit);
	const buckets = Array.isArray((data as Record<string, any>)?.group_by)
		? ((data as Record<string, any>).group_by as Array<Record<string, any>>)
		: [];
	const bucketSum = buckets.reduce(
		(sum, bucket) => sum + (Number.isInteger(bucket?.count) ? (bucket.count as number) : 0),
		0,
	);
	const total = Number.isInteger((data as Record<string, any>)?.meta?.count)
		? ((data as Record<string, any>).meta.count as number)
		: bucketSum;
	const listedSum = listed.reduce((sum, facet) => sum + facet.count, 0);
	return { listed, otherCount: Math.max(0, total - listedSum) };
}

/** Scope of a facet pre-query: the picker lists must reflect the run the
 * user is configuring -- search period and picked journals included -- not
 * the query text alone (the top authors over ALL years and journals hardly
 * ever appear in a small, scoped run's result table). */
export interface FacetScope {
	yearFrom?: number;
	yearTo?: number;
	/** OpenAlex source ids ("S...") of picked journals. */
	sourceIds?: string[];
	/** Concept blocks of the query (the same structure the works search
	 * sends as its boolean expression); absent: the plain query text. */
	blocks?: string[][];
}

/** Build the OpenAlex filter= value for a facet scope: documented from/to
 * publication-date filters plus an OR-joined source-id filter. Pure;
 * exported for offline tests. */
export function buildFacetFilter(scope: FacetScope): string {
	const parts: string[] = [];
	if (scope.yearFrom !== undefined) parts.push(`from_publication_date:${scope.yearFrom}-01-01`);
	if (scope.yearTo !== undefined) parts.push(`to_publication_date:${scope.yearTo}-12-31`);
	if (scope.sourceIds?.length) parts.push(`primary_location.source.id:${scope.sourceIds.join("|")}`);
	return parts.join(",");
}

/**
 * Parameters of a facet pre-query: the SAME boolean block expression the
 * works search sends (phrases quoted), matched in title and abstract only,
 * the same record-type exclusion, plus the live scope. Title and abstract
 * keep the lists on topic: matched anywhere in the full text, a query like
 * "water level" AND monitoring AND river reaches ~77,000 works and lists
 * prolific authors of neighbouring fields; in title and abstract ~3,300
 * works and the people who work on the topic (measured 2026-09-24).
 * Commas and pipes would split the filter value and are dropped from the
 * expression. NO per-page: sent alongside group_by it makes OpenAlex
 * return a single bucket; bare group_by returns 200. Pure.
 */
export function buildFacetParams(query: string, groupBy: string, scope: FacetScope = {}): URLSearchParams {
	const expression = (buildBlockSearch(scope.blocks) || query).replace(/[,|]/g, " ").replace(/\s+/g, " ").trim();
	const parts = [
		`title_and_abstract.search:${expression}`,
		`type:!${OPENALEX_EXCLUDED_TYPES.join("|")}`,
	];
	const scoped = buildFacetFilter(scope);
	if (scoped) parts.push(scoped);
	return new URLSearchParams({ filter: parts.join(","), group_by: groupBy });
}

/**
 * ONE cheap facet request over the query's works, grouped by the given
 * field -- the pre-query behind the wizard's pickers. Buckets arrive
 * ordered by their work count. Deterministic API data; the LLM is nowhere
 * near it.
 */
async function facetPage(query: string, groupBy: string, limit: number, scope?: FacetScope): Promise<FacetPage> {
	const params = buildFacetParams(query, groupBy, scope);
	// Same cluster as the works search, same throttle.
	const response = await fetchSearch(`${BASE_URL}?${withContact(params)}`, { headers: HEADERS() });
	return parseFacetPage(await response.json(), limit);
}

/** Which journals do results for this query appear in (scoped to the
 * wizard's live search period). */
export function journalFacets(query: string, limit: number, scope?: FacetScope): Promise<FacetPage> {
	return facetPage(query, "primary_location.source.id", limit, scope);
}

/** Which authors publish most on this query -- the same mechanics as the
 * journal list, one request; scoped to the live period AND the picked
 * journals; ordered by the number of matching works. */
export function authorFacets(query: string, limit: number, scope?: FacetScope): Promise<FacetPage> {
	return facetPage(query, "authorships.author.id", limit, scope);
}

/** What the paper info window shows from OpenAlex: citations (total and
 * per year), venue, work type, open access and the abstract. Straight
 * from the work object, nothing completed or guessed. */
export interface WorkFacts {
	openalex: string;
	cited_by: number | null;
	/** Citations per year, newest first (OpenAlex keeps about ten years). */
	cited_by_year: Array<{ year: number; count: number }>;
	venue: string;
	work_type: string;
	access: AccessInfo;
	abstract: string;
}

export function workFacts(work: Record<string, any>): WorkFacts {
	const years = Array.isArray(work?.counts_by_year) ? work.counts_by_year : [];
	return {
		openalex: typeof work?.id === "string" ? work.id : "",
		cited_by: typeof work?.cited_by_count === "number" ? work.cited_by_count : null,
		cited_by_year: years
			.filter((entry: any) => Number.isInteger(entry?.year) && typeof entry?.cited_by_count === "number")
			.map((entry: any) => ({ year: entry.year, count: entry.cited_by_count }))
			.sort((a: { year: number }, b: { year: number }) => b.year - a.year),
		venue: typeof work?.primary_location?.source?.display_name === "string" ? work.primary_location.source.display_name : "",
		work_type: typeof work?.type === "string" ? work.type : "",
		access: accessFromWork(work),
		abstract: reconstructAbstract(work?.abstract_inverted_index),
	};
}

/** One work by DOI (a single-entity lookup: OpenAlex charges no credits
 * for it, measured 2026-11-03). Null when OpenAlex does not know the DOI. */
export async function lookupWorkFacts(doi: string, signal?: AbortSignal): Promise<WorkFacts | null> {
	const params = withContact(new URLSearchParams({ select: "id,cited_by_count,counts_by_year,primary_location,type,open_access,best_oa_location,locations,abstract_inverted_index" }));
	let response: Response;
	try {
		response = await fetchLookup(`${BASE_URL}/doi:${encodeURIComponent(doi.trim().toLowerCase())}?${params}`, { headers: HEADERS(), signal });
	} catch (error) {
		if (/HTTP 404\b/.test(error instanceof Error ? error.message : String(error))) return null;
		throw error;
	}
	const data = (await response.json()) as Record<string, any>;
	return workFacts(data);
}

/* ---------------- Author facts (the author window) ---------------- */

const bareOpenAlexId = (value: unknown): string =>
	typeof value === "string" ? value.replace("https://openalex.org/", "").trim() : "";

/** The authors of one work as OpenAlex lists them: the way from a name on
 * a result card to the right author record (namesakes stay apart). */
export async function lookupWorkAuthors(doi: string, signal?: AbortSignal): Promise<Array<{ id: string; name: string; raw: string }>> {
	const params = withContact(new URLSearchParams({ select: "authorships" }));
	let response: Response;
	try {
		response = await fetchLookup(`${BASE_URL}/doi:${encodeURIComponent(doi.trim().toLowerCase())}?${params}`, { headers: HEADERS(), signal });
	} catch (error) {
		if (/HTTP 404\b/.test(error instanceof Error ? error.message : String(error))) return [];
		throw error;
	}
	const data = (await response.json()) as Record<string, any>;
	return ((data?.authorships ?? []) as Array<Record<string, any>>)
		.map((entry) => ({
			id: bareOpenAlexId(entry?.author?.id),
			name: typeof entry?.author?.display_name === "string" ? entry.author.display_name : "",
			raw: typeof entry?.raw_author_name === "string" ? entry.raw_author_name : "",
		}))
		.filter((entry) => entry.id && entry.name);
}

/** What the author window shows, straight from the author object. */
export interface AuthorFacts {
	id: string;
	name: string;
	orcid: string;
	works: number | null;
	cited_by: number | null;
	h_index: number | null;
	/** Citations per year, newest first. */
	cited_by_year: Array<{ year: number; count: number }>;
	topics: string[];
	/** OpenAlex's last known institutions (derived from the newest papers). */
	last_known: Array<{ name: string; country: string }>;
	/** Institutions with the years OpenAlex saw them, newest first. */
	affiliations: Array<{ name: string; years: number[] }>;
}

export function authorFacts(author: Record<string, any>): AuthorFacts {
	const num = (value: unknown) => (typeof value === "number" ? value : null);
	const years = Array.isArray(author?.counts_by_year) ? author.counts_by_year : [];
	return {
		id: bareOpenAlexId(author?.id),
		name: typeof author?.display_name === "string" ? author.display_name : "",
		orcid: typeof author?.orcid === "string" ? author.orcid.replace(/^https?:\/\/orcid\.org\//, "") : "",
		works: num(author?.works_count),
		cited_by: num(author?.cited_by_count),
		h_index: num(author?.summary_stats?.h_index),
		cited_by_year: years
			.filter((entry: any) => Number.isInteger(entry?.year) && typeof entry?.cited_by_count === "number")
			.map((entry: any) => ({ year: entry.year, count: entry.cited_by_count }))
			.sort((a: { year: number }, b: { year: number }) => b.year - a.year),
		topics: ((author?.topics ?? []) as Array<Record<string, any>>)
			.map((topic) => (typeof topic?.display_name === "string" ? topic.display_name : ""))
			.filter(Boolean)
			.slice(0, 3),
		last_known: ((author?.last_known_institutions ?? []) as Array<Record<string, any>>)
			.filter((entry) => typeof entry?.display_name === "string")
			.map((entry) => ({ name: entry.display_name, country: typeof entry.country_code === "string" ? entry.country_code : "" })),
		affiliations: ((author?.affiliations ?? []) as Array<Record<string, any>>)
			.filter((entry) => typeof entry?.institution?.display_name === "string")
			.map((entry) => ({
				name: entry.institution.display_name,
				years: (Array.isArray(entry.years) ? entry.years.filter((y: unknown) => Number.isInteger(y)) : []).sort((a: number, b: number) => b - a),
			}))
			.sort((a, b) => (b.years[0] ?? 0) - (a.years[0] ?? 0))
			.slice(0, 5),
	};
}

/** One author record (a single-entity lookup). */
export async function lookupAuthorFacts(id: string, signal?: AbortSignal): Promise<AuthorFacts | null> {
	const params = withContact(new URLSearchParams());
	let response: Response;
	try {
		response = await fetchLookup(`https://api.openalex.org/authors/${encodeURIComponent(id)}?${params}`, { headers: HEADERS(), signal });
	} catch (error) {
		if (/HTTP 404\b/.test(error instanceof Error ? error.message : String(error))) return null;
		throw error;
	}
	return authorFacts((await response.json()) as Record<string, any>);
}

/** DOI of an author's most cited work with a DOI ("" when none). */
export async function lookupTopWorkDoi(authorId: string, signal?: AbortSignal): Promise<string> {
	const params = withContact(new URLSearchParams({
		filter: `author.id:${authorId},has_doi:true`,
		sort: "cited_by_count:desc",
		"per-page": "1",
		select: "doi",
	}));
	const response = await fetchLookup(`${BASE_URL}?${params}`, { headers: HEADERS(), signal });
	const data = (await response.json()) as Record<string, any>;
	const doi = data?.results?.[0]?.doi;
	return typeof doi === "string" ? doi.replace(/^https?:\/\/doi\.org\//, "") : "";
}

/** One page of works for a filter expression (exact lookups: ids, DOIs,
 * cites:W...), with the cursor for the next page (null at the end).
 * Filter requests cost one credit each (measured 2026-11-15), unlike a
 * text search. */
export async function worksPage(filter: string, select: string, perPage: number, cursor = "*", sort?: string): Promise<{ items: Array<Record<string, any>>; next: string | null; count: number | null }> {
	const params = withContact(new URLSearchParams({ filter, select, "per-page": String(perPage), cursor }));
	if (sort) params.set("sort", sort);
	const response = await fetchLookup(`${BASE_URL}?${params}`, { headers: HEADERS() });
	const data = (await response.json()) as Record<string, any>;
	return {
		items: (data?.results ?? []) as Array<Record<string, any>>,
		next: typeof data?.meta?.next_cursor === "string" ? data.meta.next_cursor : null,
		count: Number.isInteger(data?.meta?.count) ? data.meta.count : null,
	};
}

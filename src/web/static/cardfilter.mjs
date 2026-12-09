// GENERATED from src/web/cardfilter.ts by src/web/static-gen.ts -- do not edit.
/**
 * The list filters of a results page as ONE rule for both sides: the
 * server applies it when a report is written from the filtered list, the
 * page applies it to the cards at once (static/cardfilter.mjs, generated
 * from this file by static-gen.ts). No imports besides types.
 */

                                                                    

const CONFERENCE = /\b(conference|symposium|proceedings|workshop|congress|igarss|isprs archives|river flow|meeting|colloquium)\b/i;

/** Publication types as the filter reasons and the report header name them. */
export const KIND_TEXT                            = {
	journal: "journal article", review: "review article", conference: "conference paper", abstract: "conference abstract",
	preprint: "preprint", book: "book or chapter", other: "other", unknown: "unknown",
};

/** Why a row falls out of the user's list filters, worded like the
 * pipeline's filter reasons ("filtered: ..."), so the report's flow
 * breakdown counts it under the matching category; null = kept. */
export function cardFilterReason(row         , filters             )                {
	if (filters.yearFrom !== undefined) {
		const year = row.year && /^\d{4}$/.test(row.year) ? Number(row.year) : null;
		if (year === null) return "filtered: publication year unknown, cannot prove it is in the requested range";
		if (year < filters.yearFrom) return `filtered: published ${year}, before requested ${filters.yearFrom}`;
	}
	if (filters.access && filters.access.length) {
		const level = row.access ?? "unknown";
		if (!filters.access.includes(level)) return `filtered: access "${level}" not among the requested (${filters.access.join(", ")})`;
	}
	if (filters.minCites !== undefined && row.cites !== null && row.cites < filters.minCites) {
		return `filtered: ${row.cites} citation(s) < requested minimum ${filters.minCites}`;
	}
	if (filters.codeOrData && !row.codeUrl && !row.dataLinks.length) return "filtered: no code repository or data link";
	if (filters.journalOnly && (!row.venue || CONFERENCE.test(row.venue))) {
		return row.venue ? `filtered: venue "${row.venue}" is not a journal` : "filtered: no venue in the metadata (e.g. preprint), journal articles requested";
	}
	const text = (filters.text ?? "").trim().toLowerCase();
	if (text) {
		const hit = row.venue.toLowerCase().includes(text) || row.authors.some((author) => author.toLowerCase().includes(text));
		if (!hit) return `filtered: venue and authors do not contain "${filters.text .trim()}"`;
	}
	if (filters.sources && filters.sources.length && !row.sources.some((source) => filters.sources .includes(source))) {
		return `filtered: not found by ${filters.sources.join(" or ")}`;
	}
	if (filters.links && filters.links.length) {
		const has = (filters.links.includes("code") && Boolean(row.codeUrl)) || (filters.links.includes("data") && row.dataLinks.length > 0);
		if (!has) return `filtered: no ${filters.links.map((link) => (link === "code" ? "code repository" : "data link")).join(" or ")}`;
	}
	if (filters.kinds && filters.kinds.length && !filters.kinds.includes(row.kind)) {
		return `filtered: publication type ${KIND_TEXT[row.kind]} not among the requested (${filters.kinds.map((kind) => KIND_TEXT[kind]).join(", ")})`;
	}
	if (filters.venues && filters.venues.length && !filters.venues.includes(row.venue)) {
		return row.venue ? `filtered: venue "${row.venue}" not among the picked journals` : "filtered: no venue in the metadata, journals picked";
	}
	if (filters.authors && filters.authors.length && !row.authors.some((author) => filters.authors .includes(author))) {
		return "filtered: none of the picked authors";
	}
	return null;
}

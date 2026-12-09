/**
 * A request that is only a list of identifiers (DOIs, doi.org links,
 * arXiv ids): the papers are looked up by identifier at OpenAlex instead
 * of searched, so they can be ticked and downloaded like any result.
 */

import { seedDois } from "./snowball.ts";
import { lookupArxivViaOpenalex, lookupOpenalexDois } from "./sources/openalex.ts";
import type { SourceRecord } from "./types.ts";

/** At most this many identifiers per request. */
const MAX_DOI_LIST = 100;

export interface ListedId {
	/** As typed (trimmed). */
	seed: string;
	/** Lower-case DOI; an arXiv id as its DataCite DOI. */
	doi: string;
	/** arXiv id without version, "" for a DOI. */
	arxiv: string;
}

/** Pure: the identifiers of a request made of identifiers only (split at
 * white space, commas and semicolons; trailing sentence punctuation
 * dropped), duplicates removed; null when any piece is something else or
 * nothing is left. */
export function parseDoiList(text: string): ListedId[] | null {
	const pieces = text.split(/[\s,;]+/).map((piece) => piece.replace(/[.)\]>"']+$/, "").replace(/^[(<\["']+/, "")).filter(Boolean);
	if (!pieces.length) return null;
	const out: ListedId[] = [];
	for (const piece of pieces) {
		const found = seedDois([piece]);
		if (found.length !== 1) return null;
		if (!out.some((entry) => entry.doi === found[0].doi)) out.push(found[0]);
	}
	return out.slice(0, MAX_DOI_LIST);
}

interface DoiListDeps {
	byDoi: (dois: string[]) => Promise<SourceRecord[]>;
	byArxiv: (ids: string[]) => Promise<SourceRecord[]>;
}

/** The listed papers as records (source "openalex"), in the order typed,
 * plus the identifiers OpenAlex does not know. */
export async function lookupDoiList(ids: ListedId[], deps: Partial<DoiListDeps> = {}): Promise<{ records: SourceRecord[]; missing: string[] }> {
	const d: DoiListDeps = { byDoi: lookupOpenalexDois, byArxiv: lookupArxivViaOpenalex, ...deps };
	const dois = ids.filter((id) => !id.arxiv);
	const arxiv = ids.filter((id) => id.arxiv);
	const [doiRecords, arxivRecords] = await Promise.all([
		dois.length ? d.byDoi(dois.map((id) => id.doi)) : Promise.resolve([]),
		arxiv.length ? d.byArxiv(arxiv.map((id) => id.arxiv)) : Promise.resolve([]),
	]);
	const records: SourceRecord[] = [];
	const missing: string[] = [];
	for (const id of ids) {
		const record = id.arxiv
			? arxivRecords.find((entry) => entry.arxiv_id.toLowerCase() === id.arxiv.toLowerCase())
			: doiRecords.find((entry) => entry.doi.toLowerCase() === id.doi);
		if (record) records.push(record);
		else missing.push(id.seed);
	}
	return { records, missing };
}

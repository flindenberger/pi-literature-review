/**
 * BibTeX export of library papers for LaTeX / Overleaf.
 *
 * Every field comes from the DOI registry: doi.org answers a DOI with the
 * registry's own BibTeX entry (CrossRef or DataCite, content negotiation
 * "application/x-bibtex"). Fixed code only re-keys and tidies it:
 *   - key in the Google Scholar form: first author's surname, year, first
 *     title word that is not a filler word ("balde2022low"); a and b ...
 *     appended on a clash;
 *   - capitals inside words and acronyms in the title protected with braces
 *     ({MEMI}, {System-Scale}) so no citation style lowers them;
 *   - en and em dashes as "--", other hyphen forms as "-", LaTeX special
 *     characters escaped, markup
 *     tags of the registry removed;
 *   - month as the standard macro (jan ... dec);
 *   - url, ISSN, ISBN and other registry extras left out (the DOI is kept).
 * A paper without a DOI (or one the registry cannot answer) gets an entry
 * from the library's own record: title, authors, year.
 * The registry answers are cached in <store>/system/bibtex/.
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { storePlaces } from "./store.ts";
import { userAgentHeader } from "./types.ts";

/** A paper to export, as the library knows it. */
export interface BibPaper {
	base: string;
	title: string;
	authors: string[];
	year: string | null;
	doi: string;
	arxiv_id: string;
}

/** One parsed BibTeX entry: type, key and fields in their order. Values
 * keep their raw form ("{...}" or a bare macro like Apr). */
interface BibEntry {
	type: string;
	key: string;
	fields: Array<[string, string]>;
}

/** One exported entry and where its fields came from. */
interface BibResult {
	key: string;
	bases: string[];
	title: string;
	doi: string;
	/** "registry" = doi.org; "record" = the library's own record. */
	from: "registry" | "record";
	text: string;
}

/** Title words skipped for the key, as Google Scholar does. */
const FILLER = new Set(["a", "an", "the", "on", "of", "in", "for", "and", "to", "at", "by", "from", "with", "is", "are", "toward", "towards"]);

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Fields kept, in this order. */
const KEEP = ["title", "author", "editor", "journal", "booktitle", "series", "edition", "chapter", "volume", "number", "pages", "year", "month", "publisher", "institution", "school", "address", "howpublished", "note", "doi"];

/** Parse BibTeX text into entries (balanced braces, quoted or bare values). */
export function parseBibtex(text: string): BibEntry[] {
	const entries: BibEntry[] = [];
	let i = 0;
	const skipSpace = () => { while (i < text.length && /[\s,]/.test(text[i])) i++; };
	const braced = (): string => {
		const start = i;
		let depth = 0;
		for (; i < text.length; i++) {
			if (text[i] === "{") depth++;
			else if (text[i] === "}" && --depth === 0) { i++; break; }
		}
		return text.slice(start, i);
	};
	while ((i = text.indexOf("@", i)) !== -1) {
		const head = /^@(\w+)\s*\{\s*([^,\s]*)\s*,/.exec(text.slice(i));
		if (!head) { i++; continue; }
		i += head[0].length;
		const entry: BibEntry = { type: head[1].toLowerCase(), key: head[2], fields: [] };
		for (;;) {
			skipSpace();
			if (i >= text.length || text[i] === "}") { i++; break; }
			const name = /^([\w-]+)\s*=\s*/.exec(text.slice(i));
			if (!name) { i++; continue; }
			i += name[0].length;
			let value: string;
			if (text[i] === "{") value = braced();
			else if (text[i] === "\"") { const end = text.indexOf("\"", i + 1); value = `{${text.slice(i + 1, end)}}`; i = end + 1; }
			else { const bare = /^[^,}\s]+/.exec(text.slice(i)); value = bare ? bare[0] : ""; i += value.length; }
			entry.fields.push([name[1].toLowerCase(), value]);
		}
		entries.push(entry);
	}
	return entries;
}

/** A braced value's inside; bare values unchanged. */
const inner = (value: string) => (value.startsWith("{") && value.endsWith("}") ? value.slice(1, -1) : value);

/** ASCII letters and digits only, lower case ("Kääb" -> "kaab"). */
function keyPart(text: string): string {
	return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Surname of a BibTeX or plain author name ("Balde, Alpha" / "Alpha Balde"). */
function surname(name: string): string {
	const clean = name.replace(/[{}]/g, "").trim();
	if (clean.includes(",")) return clean.split(",")[0].trim();
	return clean.split(/\s+/).pop() ?? "";
}

/** Google Scholar style key: surname + year + first non-filler title word. */
export function scholarKey(firstAuthor: string, year: string, title: string): string {
	const words = title.replace(/[{}\\$]/g, " ").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
	const word = words.find((entry) => !FILLER.has(entry.toLowerCase())) ?? "";
	return `${keyPart(surname(firstAuthor))}${keyPart(year)}${keyPart(word)}` || "paper";
}

/** Escape LaTeX special characters that are not escaped yet. */
function escapeLatex(text: string): string {
	return text.replace(/(?<!\\)([&%#])/g, "\\$1").replace(/(?<![\\$])_/g, "\\_");
}

/** Markup tags removed until none is left ("<<i>i>" leaves no "<i>"). */
function withoutTags(text: string): string {
	let out = text;
	for (let before = ""; before !== out;) {
		before = out;
		out = out.replace(/<[^<>]*>/g, "");
	}
	return out;
}

/** Registry markup and dashes out, specials escaped. */
function tidy(text: string): string {
	return escapeLatex(withoutTags(text)
		// Hyphen and minus forms pdflatex's default setup does not know.
		.replace(/[\u2010\u2011\u2212]/g, "-")
		.replace(/[\u00a0\u2009\u202f]/g, " ")
		.replace(/\s+/g, " ").replace(/[\u2013\u2014]/g, "--").trim());
}

/** Protect words with a capital after their first letter (acronyms,
 * {System-Scale}, {Sentinel-2}... ) with braces; text already braced is
 * left alone. */
export function protectTitle(title: string): string {
	if (title.includes("{")) return title;
	return title.split(" ").map((word) => {
		const match = /^([("'\u201c]*)(.*?)([)"'\u201d.,:;?!]*)$/u.exec(word);
		if (!match) return word;
		const [, lead, core, tail] = match;
		const capitals = /\p{Lu}/u.test(core.slice(1)) || (/\p{Lu}/u.test(core) && /\d/.test(core));
		return capitals ? `${lead}{${core}}${tail}` : word;
	}).join(" ");
}

/** Write an entry with aligned fields. */
function formatEntry(entry: BibEntry): string {
	const width = Math.max(...entry.fields.map(([name]) => name.length), 0);
	const lines = entry.fields.map(([name, value]) => `  ${name.padEnd(width)} = ${value}`);
	return `@${entry.type}{${entry.key},\n${lines.join(",\n")}\n}`;
}

/** The registry's entry, tidied, with the key set later. */
function cleanRegistryEntry(entry: BibEntry, doi: string): BibEntry {
	const fields: Array<[string, string]> = [];
	const byName = new Map(entry.fields.map(([name, value]) => [name, value]));
	for (const name of KEEP) {
		let value = byName.get(name);
		if (name === "doi") value = `{${doi}}`;
		if (value === undefined || !inner(value).trim()) continue;
		if (name === "publisher" && entry.type === "article") continue;
		// Month as the standard macro (jan ... dec); the registry may write "June".
		if (name === "month") {
			const month = inner(value).slice(0, 3).toLowerCase();
			if (!MONTHS.includes(month)) continue;
			value = month;
		} else if (value.startsWith("{")) {
			let text = tidy(inner(value));
			if (name === "title") text = protectTitle(text);
			value = `{${text}}`;
		}
		fields.push([name, value]);
	}
	return { type: entry.type, key: entry.key, fields };
}

/** A title from a file name without a record: the words after the year,
 * the author's name and short codes ("2024_Guccione_C6_Proficient_Calibration"
 * -> "Proficient Calibration"); the whole name when nothing is left. */
function titleFromFileName(base: string): string {
	const words = base.split(/[_\s]+/).filter(Boolean);
	let start = 0;
	while (start < words.length && (/^(?:19|20)\d\d$/.test(words[start]) || /^[A-Za-z]{0,2}\d+$/.test(words[start]) || (start <= 1 && /^\p{Lu}\p{Ll}+$/u.test(words[start]) && start === words.findIndex((word) => /^\p{Lu}\p{Ll}+$/u.test(word))))) start++;
	const rest = words.slice(start).join(" ").trim();
	return rest || base.replace(/_/g, " ");
}

/** An entry from the library's own record (no DOI, or no registry answer). */
export function recordEntry(paper: BibPaper): BibEntry {
	const fields: Array<[string, string]> = [["title", `{${protectTitle(tidy(paper.title || titleFromFileName(paper.base)))}}`]];
	if (paper.authors.length) fields.push(["author", `{${paper.authors.map((name) => tidy(name)).join(" and ")}}`]);
	const year = paper.year || (/(?:^|\D)((?:19|20)\d\d)(?:\D|$)/.exec(paper.base) ?? [])[1] || "";
	if (year) fields.push(["year", `{${year}}`]);
	if (paper.arxiv_id) fields.push(["eprint", `{${paper.arxiv_id}}`], ["archiveprefix", "{arXiv}"]);
	if (paper.doi) fields.push(["doi", `{${paper.doi}}`]);
	return { type: "misc", key: "", fields };
}

/** Field value of an entry without braces ("" when missing). */
export function fieldOf(entry: BibEntry, name: string): string {
	const value = entry.fields.find(([field]) => field === name)?.[1];
	return value ? inner(value) : "";
}

/** The key an entry gets (before clash suffixes). */
export function entryKey(entry: BibEntry, paper: BibPaper): string {
	const authors = fieldOf(entry, "author") || paper.authors[0] || paper.base.split(/[_\s.-]+/).find((word) => /^\p{Lu}\p{Ll}{2,}/u.test(word)) || "";
	return scholarKey(authors.split(/\s+and\s+/)[0], fieldOf(entry, "year") || paper.year || "", fieldOf(entry, "title") || paper.title || paper.base);
}

/** Give each entry its key; clashes get a, b, ... in a fixed order (by DOI or file name). */
function assignKeys(items: Array<{ entry: BibEntry; key: string; sortBy: string }>): void {
	const groups = new Map<string, typeof items>();
	for (const item of items) groups.set(item.key, [...(groups.get(item.key) ?? []), item]);
	for (const [key, group] of groups) {
		if (group.length === 1) { group[0].entry.key = key; continue; }
		group.sort((a, b) => a.sortBy.localeCompare(b.sortBy));
		group.forEach((item, index) => { item.entry.key = `${key}${String.fromCharCode(97 + index)}`; });
	}
}

/** Fetches a DOI's BibTeX from the registry; null when it cannot. */
type BibFetcher = (doi: string) => Promise<string | null>;

/** doi.org content negotiation, no contact address sent, cached per DOI. */
export function registryFetcher(root: string, timeoutMs = 15_000): BibFetcher {
	const dir = join(storePlaces(root).system, "bibtex");
	return async (doi) => {
		const file = join(dir, `${createHash("sha1").update(doi.toLowerCase()).digest("hex").slice(0, 20)}.bib`);
		try { return readFileSync(file, "utf8"); } catch { /* not cached */ }
		try {
			const ask = () => fetch(`https://doi.org/${encodeURI(doi)}`, {
				headers: { Accept: "application/x-bibtex", ...userAgentHeader(true) },
				redirect: "follow",
				signal: AbortSignal.timeout(timeoutMs),
			});
			let response = await ask();
			// CrossRef's public pool refuses parallel requests now and then: once more after a pause.
			if (response.status === 429) {
				await new Promise((resolve) => setTimeout(resolve, 1500));
				response = await ask();
			}
			if (!response.ok) return null;
			const text = await response.text();
			if (!parseBibtex(text).length) return null;
			mkdirSync(dir, { recursive: true });
			writeFileSync(file, text, "utf8");
			return text;
		} catch {
			return null;
		}
	};
}

/** The BibTeX of papers: one entry per DOI (copies of a paper merged),
 * registry first, the library record as fallback; sorted by key. */
export async function bibtexFor(papers: BibPaper[], fetchBib: BibFetcher, parallel = 2): Promise<{ entries: BibResult[]; text: string }> {
	const groups: Array<{ paper: BibPaper; bases: string[] }> = [];
	const byDoi = new Map<string, { paper: BibPaper; bases: string[] }>();
	for (const paper of papers) {
		const doi = (paper.doi || (paper.arxiv_id ? `10.48550/arXiv.${paper.arxiv_id}` : "")).toLowerCase();
		const known = doi ? byDoi.get(doi) : undefined;
		if (known) { known.bases.push(paper.base); continue; }
		const group = { paper, bases: [paper.base] };
		groups.push(group);
		if (doi) byDoi.set(doi, group);
	}
	const built: Array<{ entry: BibEntry; key: string; sortBy: string; bases: string[]; doi: string; from: BibResult["from"] }> = new Array(groups.length);
	let next = 0;
	const worker = async () => {
		while (next < groups.length) {
			const index = next++;
			const { paper, bases } = groups[index];
			const doi = paper.doi || (paper.arxiv_id ? `10.48550/arXiv.${paper.arxiv_id}` : "");
			const raw = doi ? await fetchBib(doi) : null;
			const parsed = raw ? parseBibtex(raw)[0] : undefined;
			const entry = parsed && fieldOf(parsed, "title") ? cleanRegistryEntry(parsed, doi) : recordEntry(paper);
			built[index] = { entry, key: entryKey(entry, paper), sortBy: doi || paper.base, bases, doi, from: parsed && fieldOf(parsed, "title") ? "registry" : "record" };
		}
	};
	await Promise.all(Array.from({ length: Math.min(parallel, groups.length) }, worker));
	assignKeys(built);
	built.sort((a, b) => a.entry.key.localeCompare(b.entry.key));
	const entries = built.map((item) => ({ key: item.entry.key, bases: item.bases, title: fieldOf(item.entry, "title").replace(/[{}]/g, ""), doi: item.doi, from: item.from, text: formatEntry(item.entry) }));
	return { entries, text: entries.map((entry) => entry.text).join("\n\n") + (entries.length ? "\n" : "") };
}

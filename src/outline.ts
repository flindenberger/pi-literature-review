/**
 * The outline of a paper: its sections with page, word count and text,
 * for the notebook's setup window. The user ticks which sections are the
 * method; their text goes to the notebook's LLM with page numbers.
 *
 * Three sources, the first that yields enough sections wins:
 *  1. the PDF's own bookmarks (most publishers ship them),
 *  2. numbered heading lines in the page text ("2.3. Shoreline detection"),
 *  3. one entry per page.
 * Code only proposes ticks (title words and the place in the outline, see
 * refineTicks); the user decides.
 */

import { readFileSync } from "node:fs";
import { cleanPageText } from "./extract.ts";
import { loadUnpdf, PDFJS_OPTIONS } from "./pdfjs-find.ts";

interface OutlineSection {
	/** Position in the list ("s0", "s1", ...); stable for one outline. */
	id: string;
	title: string;
	/** 1 = top level. */
	level: number;
	/** Page the section starts on (1-based). */
	page: number;
	words: number;
	/** The section's own text (without its subsections). */
	text: string;
	/** Proposed tick: the title reads like a method or the abstract. */
	preselect: boolean;
}

export interface PaperOutline {
	kind: "outline" | "headings" | "pages";
	sections: OutlineSection[];
}

/** A section start found in the PDF: page (1-based) and, when the heading
 * line was found in the page text, its line number on that page. */
interface SectionMark {
	title: string;
	level: number;
	page: number;
	line: number | null;
}

/** At least this many sections, else the next source is tried. */
const MIN_SECTIONS = 3;
/** Longest text kept per section (words); a missed heading must not pull a
 * whole paper into one section. */
const MAX_SECTION_WORDS = 6000;

const METHOD_TITLE = /\b(abstract|methods?|methodology|methodological|approach|algorithms?|data and methods?|materials and methods?|processing|workflow|model description|study design|experimental design|implementation)\b/i;
const NOT_METHOD_TITLE = /\b(results?|discussion|conclusions?|references?|acknowledge?ments?|bibliography|appendix|comparison|previous|performance)\b/i;
/** Lines that look like headings but are affiliations. */
const AFFILIATION = /\b(university|universit[äàé]t?|department|institute|institut|laboratory|centre|center|faculty|school of|college)\b/i;
/** A heading list whose largest section holds more than this share of the
 * words missed most headings; the page list is more honest then. */
const MAX_SECTION_SHARE = 0.4;

/** The proposed tick for a section title. */
export function proposeTick(title: string): boolean {
	return METHOD_TITLE.test(title) && !NOT_METHOD_TITLE.test(title);
}

/** Lowercase letters and digits only, numbering in front removed: the
 * form two spellings of one heading share. */
export function headingKey(text: string): string {
	return text.replace(/^\s*(?:\d{1,2}(?:\.\d{1,2}){0,3}\.?|[IVX]{1,5}\.)\s+/, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

const NUMBERED_HEADING = /^(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s+(\p{Lu}[^\n]{2,90})$/u;
const UNNUMBERED_HEADING = /^(abstract|introduction|background|methods?|materials and methods|methodology|data|data and methods|study area|results|results and discussion|discussion|conclusions?|summary|references|bibliography|acknowledge?ments?)$/i;

/** Compares two section numbers ("2.3" < "2.10" < "3"). */
function compareNumbers(a: string, b: string): number {
	const left = a.split(".").map(Number);
	const right = b.split(".").map(Number);
	for (let i = 0; i < Math.max(left.length, right.length); i++) {
		const diff = (left[i] ?? -1) - (right[i] ?? -1);
		if (diff !== 0) return diff;
	}
	return 0;
}

/**
 * Heading lines in the raw page text: numbered headings ("2.3. Title",
 * at most 12 words, no long numbers in the title) that keep the numbering
 * ascending (repeated running heads and numbered list items fall out), plus
 * the common unnumbered section names on a line of their own.
 */
export function headingMarks(rawPages: string[]): SectionMark[] {
	const marks: SectionMark[] = [];
	let last = "";
	const seen = new Set<string>();
	rawPages.forEach((page, pageIndex) => {
		page.split("\n").forEach((rawLine, line) => {
			const text = rawLine.trim().replace(/\s+/g, " ");
			const numbered = NUMBERED_HEADING.exec(text);
			if (numbered) {
				const [, number, title] = numbered;
				if (text.split(" ").length > 12 || /\d{3,}/.test(title) || /[.;,]$/.test(title) || AFFILIATION.test(title)) return;
				if (Number(number.split(".")[0]) > 15) return;
				if (last && compareNumbers(number, last) <= 0) return;
				last = number;
				seen.add(headingKey(title));
				marks.push({ title: `${number} ${title}`, level: number.split(".").length, page: pageIndex + 1, line });
				return;
			}
			if (UNNUMBERED_HEADING.test(text) && !seen.has(headingKey(text))) {
				seen.add(headingKey(text));
				marks.push({ title: text, level: 1, page: pageIndex + 1, line });
			}
		});
	});
	return marks;
}

/** Finds each bookmark's heading line on its page (or the next one), so a
 * section starts at its heading, not at the top of the page. */
export function locateMarks(rawPages: string[], marks: SectionMark[]): SectionMark[] {
	return marks.map((mark) => {
		const key = headingKey(mark.title);
		if (!key) return mark;
		for (const pageNumber of [mark.page, mark.page + 1]) {
			const lines = (rawPages[pageNumber - 1] ?? "").split("\n");
			const index = lines.findIndex((line) => {
				const lineKey = headingKey(line);
				return lineKey.length >= Math.min(key.length, 4) && (lineKey === key || (key.startsWith(lineKey) && lineKey.length >= 12) || (lineKey.startsWith(key) && lineKey.length <= key.length + 3));
			});
			if (index >= 0) return { ...mark, page: pageNumber, line: index };
		}
		return { ...mark, line: null };
	});
}

/** Cleaned page text without control characters (PDF text can carry NUL
 * and other codes that no notebook file may contain). */
export function plainText(raw: string): string {
	return cleanPageText(raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " "));
}

/** The sections between consecutive marks, each with its own text. */
export function sectionsFromMarks(rawPages: string[], marks: SectionMark[]): OutlineSection[] {
	const ordered = [...marks].sort((a, b) => a.page - b.page || (a.line ?? -1) - (b.line ?? -1));
	return ordered.map((mark, index) => {
		const next = ordered[index + 1];
		const parts: string[] = [];
		for (let page = mark.page; page <= (next ? next.page : rawPages.length); page++) {
			const lines = (rawPages[page - 1] ?? "").split("\n");
			const from = page === mark.page ? (mark.line === null ? 0 : mark.line + 1) : 0;
			const to = next && page === next.page ? (next.line ?? 0) : lines.length;
			if (to > from) parts.push(lines.slice(from, to).join("\n"));
		}
		const words = plainText(parts.join("\n")).split(" ").filter(Boolean);
		const text = words.slice(0, MAX_SECTION_WORDS).join(" ");
		return { id: `s${index}`, title: mark.title, level: mark.level, page: mark.page, words: words.length, text, preselect: proposeTick(mark.title) };
	});
}

/** True when no section holds most of the paper (headings were found
 * throughout, not just one or two). */
export function credible(sections: OutlineSection[]): boolean {
	const total = sections.reduce((sum, section) => sum + section.words, 0);
	return total > 0 && sections.every((section) => section.words <= total * MAX_SECTION_SHARE);
}

/** One section per page: the fallback when the paper shows no structure. */
export function pageSections(rawPages: string[]): OutlineSection[] {
	return rawPages.map((page, index) => {
		const text = plainText(page);
		return { id: `s${index}`, title: `Page ${index + 1}`, level: 1, page: index + 1, words: text ? text.split(" ").length : 0, text, preselect: false };
	});
}

/** A section ticked by the proposal ticks its subsections too. */
export function inheritTicks(sections: OutlineSection[]): OutlineSection[] {
	let parentLevel = 0;
	return sections.map((section) => {
		if (parentLevel && section.level > parentLevel) return { ...section, preselect: !NOT_METHOD_TITLE.test(section.title) };
		parentLevel = section.preselect ? section.level : 0;
		return section;
	});
}

/** Parts of a method chapter that the code never proposes: they describe
 * the place or the checking of the method, not the method itself. */
const NOT_PROPOSED = /\b(abstract|validation|uncertaint(?:y|ies)|in[ -]situ|study (?:areas?|sites?)|test sites?)\b/i;
/** A heading that opens the results part: nothing after it is proposed. */
const RESULTS_START = /^(?:(?:\d{1,2}(?:\.\d{1,2}){0,3}\.?|[IVX]{1,5}\.)\s+)?(?:results?|discussion|conclusions?)\b/i;

/**
 * Sharper proposal ticks, measured on six papers:
 *  - sections about checking or the place (validation, uncertainty, in situ
 *    data, study area, abstract) are not proposed, with their subsections;
 *  - nothing from the results heading on ("3 Results and discussion");
 *  - an unticked section between two ticked siblings is proposed with its
 *    subsections (2.2 and 2.4 ticked -> 2.3 too).
 */
export function refineTicks(sections: OutlineSection[]): OutlineSection[] {
	const out = sections.map((section) => ({ ...section }));
	const subtreeEnd = (index: number): number => {
		let end = index + 1;
		while (end < out.length && out[end].level > out[index].level) end++;
		return end;
	};
	const blocked = new Array<boolean>(out.length).fill(false);
	let results = false;
	for (let i = 0; i < out.length; i++) {
		if (!results && RESULTS_START.test(out[i].title)) results = true;
		if (results) blocked[i] = true;
		if (NOT_PROPOSED.test(out[i].title)) for (let j = i; j < subtreeEnd(i); j++) blocked[j] = true;
	}
	// Gaps between ticked siblings (same level, same parent).
	for (let i = 0; i < out.length; i++) {
		if (!out[i].preselect || blocked[i]) continue;
		let next = subtreeEnd(i);
		const gap: number[] = [];
		while (next < out.length && out[next].level === out[i].level) {
			if (out[next].preselect && !blocked[next]) {
				for (const index of gap) for (let j = index; j < subtreeEnd(index); j++) if (!blocked[j]) out[j].preselect = true;
				break;
			}
			gap.push(next);
			next = subtreeEnd(next);
		}
	}
	return out.map((section, index) => (blocked[index] ? { ...section, preselect: false } : section));
}

interface OutlineNode { title: string; dest: unknown; items?: OutlineNode[] }

/** The paper's outline from its PDF file. */
export async function paperOutline(file: string): Promise<PaperOutline> {
	const { getDocumentProxy, extractText } = await loadUnpdf();
	const document = await getDocumentProxy(new Uint8Array(readFileSync(file)), PDFJS_OPTIONS);
	const { text: rawPages } = await extractText(document, { mergePages: false });

	const bookmarks: SectionMark[] = [];
	try {
		let nodes = ((await document.getOutline()) ?? []) as OutlineNode[];
		// A single root (the paper's title) holding everything: its children are the sections.
		if (nodes.length === 1 && (nodes[0].items?.length ?? 0) >= MIN_SECTIONS) nodes = nodes[0].items ?? [];
		const walk = async (list: OutlineNode[], level: number): Promise<void> => {
			for (const node of list) {
				let dest = node.dest;
				if (typeof dest === "string") dest = await document.getDestination(dest);
				const ref = Array.isArray(dest) ? dest[0] : null;
				let page = 0;
				if (ref && typeof ref === "object") page = (await document.getPageIndex(ref as never)) + 1;
				else if (typeof ref === "number") page = ref + 1;
				const title = String(node.title ?? "").trim().replace(/\s+/g, " ");
				if (title && page > 0) bookmarks.push({ title, level, page, line: null });
				if (node.items?.length) await walk(node.items, level + 1);
			}
		};
		await walk(nodes, 1);
	} catch {
		bookmarks.length = 0; // a broken outline: the page text decides
	}
	if (bookmarks.length >= MIN_SECTIONS) {
		return { kind: "outline", sections: refineTicks(inheritTicks(sectionsFromMarks(rawPages, locateMarks(rawPages, bookmarks)))) };
	}
	const headings = headingMarks(rawPages);
	if (headings.length >= MIN_SECTIONS) {
		const sections = sectionsFromMarks(rawPages, headings);
		if (credible(sections)) return { kind: "headings", sections: refineTicks(inheritTicks(sections)) };
	}
	return { kind: "pages", sections: pageSections(rawPages) };
}

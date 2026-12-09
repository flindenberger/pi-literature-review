/**
 * Answers from beyond the chat's own papers: the model's memory and the
 * user's web search engine. Prompts and the code gates around the model's
 * text; no network and no file access here.
 *
 * The rule the gates keep: nothing that looks like a reference is ever
 * made clickable or completed from the model's text. A web link is the
 * address of a search hit; a DOI or web address the model wrote from
 * memory is taken out; an "Author (year)" mention it wrote from memory
 * stays as plain text and is listed, so the page can mark it.
 */

/** Where a chat question is answered from. */
export type AskSource = "paper" | "library" | "memory" | "web";

const ASK_SOURCES: readonly AskSource[] = ["paper", "library", "memory", "web"];

export function isAskSource(value: unknown): value is AskSource {
	return typeof value === "string" && (ASK_SOURCES as readonly string[]).includes(value);
}

/** One web page an answer rests on: the search hit, numbered as cited. */
interface WebLink {
	n: number;
	url: string;
	title: string;
	host: string;
}

/** An answer without passages of the library. */
export interface FreeAnswer {
	kind: "memory" | "web";
	question: string;
	prose: string;
	model: string;
	generated: string;
	/** Web: the cited hits in the order of their first citation. */
	links?: WebLink[];
	/** Web: hits the engine returned, and the engine's name. */
	hits?: number;
	engine?: string;
	/** Web: the search request that was sent. */
	query?: string;
	/** Memory: "Author (year)" mentions the model wrote from memory. */
	mentions?: string[];
}

/* ---------------- the rest of the library ---------------- */

/** The question as it goes to the search over the rest of the library:
 * with the titles of the chat's papers (at most three), so that a question
 * such as "why do they use ..." carries its subject. */
export function libraryQuestion(question: string, titles: string[]): string {
	const named = [...new Set(titles.map((title) => title.trim()).filter(Boolean))].slice(0, 3);
	if (!named.length) return question.trim();
	const about = named.length === 1 ? `the paper “${named[0]}”` : `the papers ${named.map((title) => `“${title}”`).join(", ")}`;
	return `${question.trim()} (The question is about ${about}.)`;
}

/* ---------------- memory ---------------- */

export const MEMORY_SYSTEM = [
	"You answer a researcher's question from your own knowledge. No documents are given to you.",
	"Answer in at most 150 words, in the language of the question.",
	"Do not name publications, authors with years, DOIs or web addresses.",
	"If you are not sure, say so plainly.",
].join(" ");

export const MEMORY_RETRY = "\n\nIMPORTANT: answer again WITHOUT naming any publication, author with a year, DOI or web address.";

/** The user message: which paper(s) the chat is about (labels built by
 * code from the papers' records), then the question. */
export function memoryPrompt(question: string, papers: string[]): string {
	const about = papers.filter(Boolean).slice(0, 8);
	const head = about.length === 1 ? `The question is about this paper: ${about[0]}.\n\n`
		: about.length ? `The question is about these papers:\n${about.map((label) => `- ${label}`).join("\n")}\n\n` : "";
	return `${head}Question: ${question.trim()}`;
}

const DOI = /\b(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?10\.\d{4,9}\/[^\s"<>)\]]+/gi;
const URL_TEXT = /\b(?:https?:\/\/|www\.)[^\s"<>)\]]+/gi;

/** Take DOIs and web addresses out of a text the model wrote from memory
 * (the surrounding brackets go with them). */
export function stripIdentifiers(text: string): { text: string; removed: number } {
	let removed = 0;
	// The sentence's own punctuation after an address stays.
	const drop = (match: string): string => { removed += 1; return /[.,;:]+$/.exec(match)?.[0] ?? ""; };
	const out = text.replace(DOI, drop).replace(URL_TEXT, drop)
		.replace(/\(\s*[,;]?\s*\)|\[\s*[,;]?\s*\]/g, "")
		.replace(/[ \t]+([.,;:])/g, "$1")
		.replace(/[ \t]{2,}/g, " ")
		.replace(/[ \t]+\n/g, "\n")
		.trim();
	return { text: out, removed };
}

const NAME = "[A-Z\\u00C0-\\u00DE][\\p{L}'’-]+";
const YEAR = "(?:1[89]|20)\\d{2}[a-z]?";
/** "Vos et al. (2019)", "Vos et al., 2019", "Xu (2006)", "(Otsu, 1979)",
 * "Lorensen and Cline 1987". A year alone or a name alone is no mention. */
const MENTION = new RegExp(`${NAME}(?:\\s+(?:et\\s+al\\.?|(?:and|&|und)\\s+${NAME}))?,?\\s*\\(?${YEAR}\\)?`, "gu");
/** Capitalised words before a year that are no author names. */
const NOT_A_NAME = /^(?:In|Since|Until|Before|After|Around|From|By|During|About|Between|Landsat|Sentinel|Version|Collection|Level|Tier|Around|Circa|Seit|Ab|Im|Um|Bis|Vor|Nach|January|February|March|April|May|June|July|August|September|October|November|December)\b/;

/** The "Author (year)" mentions of a text, each once, in reading order. */
export function referenceMentions(text: string): string[] {
	const found: string[] = [];
	for (const match of text.matchAll(MENTION)) {
		let mention = match[0].trim().replace(/[,;]$/, "");
		if (mention.endsWith(")") && !mention.includes("(")) mention = mention.slice(0, -1);
		if (NOT_A_NAME.test(mention)) continue;
		if (!found.includes(mention)) found.push(mention);
	}
	return found;
}

/** The model's raw memory answer -> the text the page shows and the
 * mentions it marks. Null when nothing is left. */
export function gateMemoryAnswer(raw: string): { prose: string; mentions: string[]; removed: number } | null {
	const { text, removed } = stripIdentifiers(raw.replace(/\r/g, ""));
	if (!text) return null;
	return { prose: text, mentions: referenceMentions(text), removed };
}

/* ---------------- web ---------------- */

interface WebHitText {
	url: string;
	title: string;
	text: string;
}

export const WEB_QUERY_SYSTEM = [
	"You turn a researcher's question into ONE web search request.",
	"Reply with the request only: 3 to 10 plain words, no quotes, no operators, no explanation.",
	"Use the topic words of the paper when the question needs them.",
].join(" ");

export function webQueryPrompt(question: string, papers: string[]): string {
	const about = papers.filter(Boolean).slice(0, 3);
	return `${about.length ? `Paper: ${about.join("; ")}\n` : ""}Question: ${question.trim()}`;
}

/** The request the model proposed, or null when it is not a plain line of
 * 2 to 14 words. */
export function parseWebQuery(raw: string): string | null {
	const line = raw.replace(/\r/g, "").split("\n").map((part) => part.trim()).find(Boolean) ?? "";
	const clean = line.replace(/^(?:search|query|request)\s*:\s*/i, "").replace(/^["'“”]+|["'“”.]+$/g, "").replace(/\s+/g, " ").trim();
	const words = clean.split(" ").filter(Boolean);
	if (words.length < 2 || words.length > 14 || clean.length > 160) return null;
	if (/[<>{}\[\]|\\]|https?:/i.test(clean)) return null;
	return clean;
}

const STOP = new Set(["the", "and", "not", "why", "how", "what", "which", "does", "do", "they", "their", "use", "used", "are", "is", "was", "for", "with", "from", "that", "this", "can", "could", "would", "than", "when", "where", "who", "its", "it", "of", "to", "in", "on", "an", "a", "be", "by", "or", "as", "at", "warum", "wie", "was", "der", "die", "das", "und", "nicht", "sie", "ein", "eine"]);

/** The request built by code alone: the question's own content words, then
 * words of the first paper title, at most twelve. */
export function fallbackWebQuery(question: string, papers: string[]): string {
	const words = (text: string): string[] => text.replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/\s+/).filter((word) => word.length > 1 && !STOP.has(word.toLowerCase()));
	const out: string[] = [];
	for (const word of [...words(question), ...words(papers[0] ?? "")]) {
		if (out.length >= 12) break;
		if (!out.some((known) => known.toLowerCase() === word.toLowerCase())) out.push(word);
	}
	return out.join(" ");
}

/** Characters of one hit's text that go into the prompt. */
const WEB_HIT_CHARS = 1200;

export const WEB_ANSWER_SYSTEM = [
	"You answer a researcher's question ONLY from the numbered web search results below.",
	"After every statement put the number of the result it rests on in square brackets, e.g. [2] or [1][3].",
	"Do not use knowledge the results do not contain; if they do not answer the question, say so.",
	"Do not write web addresses, DOIs or a list of sources. At most 170 words, in the language of the question.",
].join(" ");

export function webAnswerPrompt(question: string, hits: WebHitText[]): string {
	const list = hits.map((hit, index) => `[${index + 1}] ${hit.title.trim() || hostOf(hit.url)}\n${hit.text.replace(/\s+/g, " ").trim().slice(0, WEB_HIT_CHARS)}`).join("\n\n");
	return `Web search results:\n\n${list}\n\nQuestion: ${question.trim()}`;
}

export function hostOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return "";
	}
}

/** Only http(s) pages are linked. */
function linkable(url: string): boolean {
	try {
		const parsed = new URL(url);
		return parsed.protocol === "https:" || parsed.protocol === "http:";
	} catch {
		return false;
	}
}

/** The model's answer over the hits -> prose whose [n] are renumbered in
 * the order of their first use, and the links they stand for. Markers
 * that name no hit are dropped; addresses the model wrote are taken out.
 * Null when the answer is empty. */
export function gateWebAnswer(raw: string, hits: WebHitText[]): { prose: string; links: WebLink[]; invalid: number } | null {
	const { text } = stripIdentifiers(raw.replace(/\r/g, ""));
	if (!text) return null;
	const links: WebLink[] = [];
	const numberOf = new Map<number, number>();
	let invalid = 0;
	const prose = text.replace(/\[(\d+(?:\s*[,;]\s*\d+)*)\]/g, (_whole, inner: string) => {
		const marks: string[] = [];
		for (const part of inner.split(/[,;]/)) {
			const index = Number(part.trim());
			const hit = hits[index - 1];
			if (!hit || !linkable(hit.url)) { invalid += 1; continue; }
			let n = numberOf.get(index);
			if (!n) {
				n = links.length + 1;
				numberOf.set(index, n);
				links.push({ n, url: hit.url, title: hit.title.trim().slice(0, 200) || hostOf(hit.url), host: hostOf(hit.url) });
			}
			if (!marks.includes(`[${n}]`)) marks.push(`[${n}]`);
		}
		return marks.join("");
	}).replace(/[ \t]+([.,;:])/g, "$1").replace(/[ \t]{2,}/g, " ").trim();
	return prose ? { prose, links, invalid } : null;
}

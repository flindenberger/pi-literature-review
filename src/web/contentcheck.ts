/**
 * The notepad's content check: one statement of the user's notes against
 * the paper the notes are about. Passages are retrieved from the paper's
 * index, the model names a verdict, the passage and a quote, and fixed
 * code decides what of that is shown.
 *
 * The rules the code keeps:
 * - "supported" and "contradicted" exist only with a passage of the paper
 *   and a quote that stands in it word for word; otherwise the verdict is
 *   "not found".
 * - Numbers are compared by code, not by the model: every number of the
 *   statement that the cited passage does not hold is listed.
 * - The note is never changed.
 */
import type { LibraryPaper, PaperIndex } from "../corpus.ts";
import { retrieve, type RetrievedChunk } from "../retrieve.ts";
import { highlightPhrase } from "../synthesis.ts";

/** Longest statement checked in one call. */
export const CHECK_MAX_CHARS = 700;
export const CHECK_TIMEOUT_MS = 120_000;
/** Passages put before the model. */
const CHECK_PASSAGES = 5;
/** Passages added because they hold a number of the statement. */
const CHECK_NUMBER_PASSAGES = 2;
/** Papers of a shared note that are searched. */
const CHECK_MAX_PAPERS = 8;

type CheckVerdict = "supported" | "contradicted" | "not_found";

interface CheckPassage {
	/** PDF basename of the paper the passage is from. */
	base: string;
	title: string;
	page: number;
	text: string;
	/** Words the PDF viewer may highlight for this passage. */
	phrase: string | null;
}

interface CheckNumber {
	value: string;
	/** The number stands somewhere else in the paper's text. */
	inPaper: boolean;
}

interface CheckResult {
	statement: string;
	verdict: CheckVerdict;
	/** Index into `passages` of the passage the verdict rests on. */
	cited: number | null;
	/** The model's quote, verified to stand in that passage. */
	quote: string;
	passages: CheckPassage[];
	/** Numbers of the statement that the cited passage (without one: any
	 * passage) does not hold. */
	numbers: CheckNumber[];
	/** Why the model's verdict was not taken over (shown as a tooltip). */
	withdrawn?: string;
}

const CHECK_SYSTEM = [
	"You check one statement from a researcher's notes against numbered excerpts of the paper the notes are about.",
	"The statement may be terse, misspelled or mix languages; judge its content, not its wording.",
	"Decide: SUPPORTED when an excerpt says the same; CONTRADICTED when an excerpt says something different about the same thing (another number, year, sensor, method, class, or the opposite); NOT_FOUND when the excerpts do not speak about it.",
	"Compare every number, year and name of the statement with the excerpt. One that differs means CONTRADICTED.",
	"Reply with exactly three lines and nothing else:",
	"VERDICT: SUPPORTED or CONTRADICTED or NOT_FOUND",
	"EXCERPT: the number of the one excerpt you rely on (0 for NOT_FOUND)",
	"QUOTE: up to 25 consecutive words copied exactly from that excerpt (empty for NOT_FOUND)",
].join("\n");

export function checkPrompt(statement: string, passages: Array<{ page: number; text: string }>): string {
	const list = passages.map((passage, index) => `[${index + 1}] (page ${passage.page}) ${passage.text.replace(/\s+/g, " ").trim()}`).join("\n\n");
	return `Excerpts of the paper:\n\n${list}\n\nStatement from the notes: ${statement.replace(/\s+/g, " ").trim()}`;
}

/** Letters and digits only, lower case: how a quote is compared. */
function plain(text: string): string {
	return text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** The numbers of a text that the code compares: two digits or more, or
 * with a decimal point ("5,000" reads as 5000). Single digits are left to
 * the model: papers write them as words as often as not. */
export function numbersOf(text: string): string[] {
	const found: string[] = [];
	for (const match of text.replace(/(\d),(\d{3})(?!\d)/g, "$1$2").matchAll(/\d+(?:\.\d+)?/g)) {
		const value = match[0];
		if (value.length < 2) continue;
		if (!found.includes(value)) found.push(value);
	}
	return found;
}

/** True when the text holds the number as a number of its own. */
function holdsNumber(text: string, value: string): boolean {
	return numbersOf(text).includes(value);
}

/** The model's reply -> what is shown. A verdict other than "not found"
 * needs an existing passage and a quote of three words or more that
 * stands in it; a quote that stands in another passage moves the verdict
 * there. Null when the reply has no verdict line. */
export function gateVerdict(raw: string, passages: Array<{ text: string }>): { verdict: CheckVerdict; cited: number | null; quote: string; withdrawn?: string } | null {
	const said = /VERDICT:\s*\**\s*(SUPPORTED|CONTRADICTED|NOT[_ ]FOUND)/i.exec(raw)?.[1]?.toUpperCase().replace(" ", "_");
	if (!said) return null;
	if (said === "NOT_FOUND") return { verdict: "not_found", cited: null, quote: "" };
	const verdict: CheckVerdict = said === "SUPPORTED" ? "supported" : "contradicted";
	const named = Number(/EXCERPT:\s*\[?(\d+)/i.exec(raw)?.[1] ?? 0) - 1;
	const quote = (/QUOTE:\s*(.*)/i.exec(raw)?.[1] ?? "").trim().replace(/^["“”'‘’]+|["“”'‘’]+$/g, "").trim();
	const words = plain(quote);
	if (words.split(" ").filter(Boolean).length < 3) return { verdict: "not_found", cited: null, quote: "", withdrawn: "the model named no passage of the paper" };
	const holds = (index: number): boolean => Boolean(passages[index]) && plain(passages[index].text).includes(words);
	const cited = holds(named) ? named : passages.findIndex((_passage, index) => holds(index));
	if (cited < 0) return { verdict: "not_found", cited: null, quote: "", withdrawn: "the model's quote is not in the paper's passages" };
	return { verdict, cited, quote };
}

/** Numbers of the statement missing from the text they should stand in. */
export function missingNumbers(statement: string, shouldHold: string[], wholePaper: string[]): CheckNumber[] {
	const there = new Set(shouldHold.flatMap(numbersOf));
	const anywhere = new Set(wholePaper.flatMap(numbersOf));
	return numbersOf(statement).filter((value) => !there.has(value)).map((value) => ({ value, inPaper: anywhere.has(value) }));
}

/** Passages that hold numbers of the statement which the retrieved ones
 * lack: short notes made of numbers ("502 shorelines 1987-2018") give the
 * embedding search little to go on. Most numbers first. */
export function numberPassages(statement: string, retrieved: RetrievedChunk[], indexes: PaperIndex[], limit = CHECK_NUMBER_PASSAGES): RetrievedChunk[] {
	const known = new Set(retrieved.flatMap((chunk) => numbersOf(chunk.text)));
	const wanted = numbersOf(statement).filter((value) => !known.has(value));
	if (!wanted.length) return [];
	const shown = new Set(retrieved.map((chunk) => `${chunk.paper.key}#${chunk.page}#${chunk.text.slice(0, 80)}`));
	const candidates: Array<{ hits: number; chunk: RetrievedChunk }> = [];
	for (const index of indexes) {
		for (const chunk of index.chunks) {
			const hits = wanted.filter((value) => holdsNumber(chunk.text, value)).length;
			if (!hits || shown.has(`${index.paper.key}#${chunk.page}#${chunk.text.slice(0, 80)}`)) continue;
			candidates.push({ hits, chunk: { id: 0, paper: index.paper, page: chunk.page, score: 0, text: chunk.text, phrase_words: chunk.phrase_words } });
		}
	}
	return candidates.sort((a, b) => b.hits - a.hits).slice(0, limit).map((candidate) => candidate.chunk);
}

/** The words of a verified quote the PDF viewer is asked to highlight:
 * its first run of four to eight plain words. */
export function quotePhrase(quote: string): string | null {
	let run: string[] = [];
	for (const word of quote.split(/\s+/).filter(Boolean)) {
		const bare = word.replace(/[.,;:]$/, "");
		if (!/^[\p{L}\p{N}]+$/u.test(bare)) {
			if (run.length >= 4) break;
			run = [];
			continue;
		}
		run.push(bare);
		if (run.length === 8) break;
		if (bare !== word) {
			if (run.length >= 4) break;
			run = [];
		}
	}
	return run.length >= 4 ? run.join(" ") : null;
}

interface CheckDeps {
	/** The library's papers that can be asked. */
	pool: (signal?: AbortSignal) => Promise<LibraryPaper[]>;
	/** The indexes of these papers (made when missing). */
	indexes: (papers: LibraryPaper[], signal?: AbortSignal) => Promise<PaperIndex[]>;
	embed: (texts: string[], signal?: AbortSignal) => Promise<number[][]>;
	/** One model call without thinking. */
	generate: (system: string, user: string, signal?: AbortSignal) => Promise<string>;
}

/** Check one statement against the papers with these PDF basenames. */
export async function runCheck(statement: string, bases: string[], deps: CheckDeps, signal?: AbortSignal): Promise<CheckResult> {
	const text = statement.replace(/\s+/g, " ").trim();
	if (!text) throw new Error("no statement");
	const pool = await deps.pool(signal);
	const papers = bases.slice(0, CHECK_MAX_PAPERS).map((base) => pool.find((paper) => paper.base === base)).filter((paper): paper is LibraryPaper => Boolean(paper));
	if (!papers.length) throw new Error("the paper of these notes is not in the library");
	const indexes = await deps.indexes(papers, signal);
	if (!indexes.length) throw new Error("the paper has no extractable text");
	const cap = CHECK_PASSAGES + (papers.length > 1 ? 1 : 0);
	const found = await retrieve({ queries: [text], indexes, perQueryK: cap, cap, perPaperMin: papers.length > 1 ? 1 : 0, embed: deps.embed, translate: null, signal });
	const chunks = [...found.chunks, ...numberPassages(text, found.chunks, indexes)];
	const byKey = new Map(papers.map((paper) => [paper.key, paper]));
	const passages: CheckPassage[] = chunks.map((chunk) => {
		const paper = byKey.get(chunk.paper.key);
		return { base: paper?.base ?? "", title: paper?.entry.title ?? chunk.paper.title ?? "", page: chunk.page, text: chunk.text, phrase: highlightPhrase(chunk) };
	});
	const user = checkPrompt(text, passages);
	let gated = gateVerdict(await deps.generate(CHECK_SYSTEM, user, signal), passages);
	// A reply without a verdict line is asked for once more.
	if (!gated) gated = gateVerdict(await deps.generate(CHECK_SYSTEM, `${user}\n\nReply with the three lines VERDICT, EXCERPT, QUOTE only.`, signal), passages);
	if (!gated) throw new Error("the model gave no readable verdict");
	if (gated.cited !== null) passages[gated.cited].phrase = quotePhrase(gated.quote) ?? passages[gated.cited].phrase;
	const whole = indexes.flatMap((index) => index.chunks.map((chunk) => chunk.text));
	const shouldHold = gated.cited !== null ? [passages[gated.cited].text] : passages.map((passage) => passage.text);
	return { statement: text, ...gated, passages, numbers: missingNumbers(text, shouldHold, whole) };
}

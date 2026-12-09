/**
 * The store's layout: the one place that knows where things live below
 * the store folder (outputRoot(), the folder of the user config), and how
 * the folders of papers and collections are named.
 *
 *   papers/<paper>/        everything on ONE paper
 *   collections/<name>/    everything on several papers together
 *   searches/              search runs, search reports, flow diagrams
 *   inbox/                 PDFs added through the browser
 *   system/                derived and technical files (index, meta,
 *                          marimo configs, saved keyword blocks)
 *
 * A paper folder and a collection folder are built alike: notes/
 * (notes.md + img/), notebooks/, chats/, reports/, and the facts file
 * (paper.json or collection.json); a paper folder also holds paper.txt.
 *
 * A paper is ONE folder however many copies of its PDF the library holds:
 * the folder belongs to the paper's identity (DOI or arXiv id), not to a
 * file. Folder names use letters, digits, "_" and "-" only.
 *
 * Pure functions and plain file IO; no network, no model.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asciiPart, firstAuthorLastName } from "./types.ts";

/* ---------------- places ---------------- */

export const PAPERS_DIR = "papers";
export const COLLECTIONS_DIR = "collections";
export const SEARCHES_DIR = "searches";
const INBOX_DIR = "inbox";
export const SYSTEM_DIR = "system";

/** Parts of a paper folder or a collection folder. */
export const NOTES_PART = "notes";
export const NOTEBOOKS_PART = "notebooks";
export const CHATS_PART = "chats";
export const REPORTS_PART = "reports";
export const PAPER_FACTS_FILE = "paper.json";
const PAPER_TEXT_FILE = "paper.txt";
export const COLLECTION_FACTS_FILE = "collection.json";

/** Every place below the store. */
interface StorePlaces {
	papers: string;
	collections: string;
	searches: string;
	/** Conversations of the search stage (they belong to no paper). */
	searchChats: string;
	inbox: string;
	system: string;
	/** One index file per PDF (chunks and their embeddings). */
	index: string;
	/** Paper records of the user's own PDFs, by path hash. */
	meta: string;
	/** marimo's config folder per running notebook. */
	marimo: string;
	/** Round protocols of reports. */
	protocols: string;
	/** Saved keyword blocks per request text. */
	blockCache: string;
}

export function storePlaces(store: string): StorePlaces {
	const system = join(store, SYSTEM_DIR);
	const searches = join(store, SEARCHES_DIR);
	const home = workHome(store);
	return {
		papers: join(home, PAPERS_DIR),
		collections: join(home, COLLECTIONS_DIR),
		searches,
		searchChats: join(searches, CHATS_PART),
		inbox: join(store, INBOX_DIR),
		system,
		index: join(system, "index"),
		meta: join(system, "meta"),
		marimo: join(system, "marimo"),
		protocols: join(system, "protocols"),
		blockCache: join(system, "keyword-blocks.json"),
	};
}

/** The places of the layout before this one (still read, moved once). */
interface LegacyPlaces {
	notes: string;
	notebooks: string;
	history: string;
	search: string;
	synthesis: string;
	index: string;
	protocols: string;
	meta: string;
	marimo: string;
	blockCache: string;
}

export function legacyPlaces(store: string): LegacyPlaces {
	const synthesis = join(store, "lit-synthesis");
	return {
		notes: join(store, "notes"),
		notebooks: join(store, "notebooks"),
		history: join(store, "history"),
		search: join(store, "lit-search"),
		synthesis,
		index: join(synthesis, "index"),
		protocols: join(synthesis, "protocols"),
		meta: join(store, "meta"),
		marimo: join(store, "marimo"),
		blockCache: join(store, "keyword-blocks.json"),
	};
}

/** The parts of one paper folder or collection folder. */
interface WorkFolder {
	folder: string;
	notes: string;
	notebooks: string;
	chats: string;
	reports: string;
}

export function workFolder(folder: string): WorkFolder {
	return {
		folder,
		notes: join(folder, NOTES_PART),
		notebooks: join(folder, NOTEBOOKS_PART),
		chats: join(folder, CHATS_PART),
		reports: join(folder, REPORTS_PART),
	};
}

/* ---------------- names ---------------- */

/** Longest folder name this module makes. */
const FOLDER_NAME_MAX = 60;
/** Title words in a paper's folder name. */
const TITLE_WORDS = 5;

/** A text as a folder name part: umlauts written out, accents dropped,
 * everything but letters and digits becomes "_" (asciiPart), cut at `max`
 * without a trailing "_". Hyphens of the text are kept as "-". */
export function safeNamePart(text: string, max = FOLDER_NAME_MAX): string {
	const kept = text.split("-").map((piece) => asciiPart(piece)).filter(Boolean).join("-");
	return kept.slice(0, max).replace(/[_-]+$/, "");
}

/** Is this a folder name of this module's kind (no path, no dots)? */
export function isSafeFolderName(name: string): boolean {
	return /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(name);
}

interface NamedPaper {
	/** PDF base name; the name of a paper without year, author or title. */
	base: string;
	title?: string;
	authors?: string[];
	year?: string | null;
}

/** A paper's folder name: year, first author's last name, first title
 * words ("2019_Vos_CoastSat_A_Google_Earth_Engine_enabled"). Without year,
 * author or title the PDF's base name stands in. */
export function paperFolderName(paper: NamedPaper): string {
	const year = paper.year && /^\d{4}$/.test(paper.year) ? paper.year : "";
	const author = asciiPart(firstAuthorLastName(paper.authors ?? []));
	const words = (paper.title ?? "").split(/\s+/).map((word) => asciiPart(word)).filter(Boolean);
	if (!year || !author || !words.length) return safeNamePart(paper.base, FOLDER_NAME_MAX) || "paper";
	let name = `${year}_${author}`.slice(0, FOLDER_NAME_MAX);
	for (const word of words.slice(0, TITLE_WORDS)) {
		if (name.length + 1 + word.length > FOLDER_NAME_MAX) break;
		name += `_${word}`;
	}
	return name;
}

/** What makes two PDFs the same paper: the identity key of the verified
 * record (doi:... / arxiv:...); a PDF without a record is its own paper
 * ("file:<base>"). */
export function paperIdentity(paper: { key?: string | null; base: string }): string {
	return paper.key ? paper.key.toLowerCase() : `file:${paper.base}`;
}

/** The day part of a folder name ("2026-11-22") from a date or ISO text. */
function dayOf(created: Date | string): string {
	const date = typeof created === "string" ? new Date(created) : created;
	const valid = !Number.isNaN(date.getTime());
	const at = valid ? date : new Date(0);
	const two = (value: number) => String(value).padStart(2, "0");
	return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** Authors named in a collection's folder name before "plus<n>". */
const NAMED_UP_TO = 3;

/** A collection's folder name from the day it was made and its papers'
 * first authors, in the order chosen: up to three names, from four papers
 * on the first two and "plus<rest>"
 * ("2026-11-22_Du_Isikdogan_Phan", "2026-11-22_Du_Isikdogan_plus5"). A
 * paper without authors comes after the others and gives the start of
 * its PDF's name (a leading year left out). */
export function collectionFolderName(created: Date | string, papers: NamedPaper[]): string {
	// Papers with a known first author are named first.
	const known = papers.filter((paper) => asciiPart(firstAuthorLastName(paper.authors ?? [])));
	const ordered = [...known, ...papers.filter((paper) => !known.includes(paper))];
	const names = ordered.map((paper) => asciiPart(firstAuthorLastName(paper.authors ?? [])) || safeNamePart(paper.base.replace(/^\d{4}[ _-]+/, ""), 16) || "paper");
	const shown = names.length > NAMED_UP_TO ? [...names.slice(0, 2), `plus${names.length - 2}`] : names;
	const tail = shown.join("_").slice(0, FOLDER_NAME_MAX - 11).replace(/_+$/, "");
	return `${dayOf(created)}_${tail || "collection"}`;
}

/** A collection's folder name after the user named it
 * ("2026-11-22_Uferlinien-Methoden"); null when the name leaves nothing. */
export function namedCollectionFolder(created: Date | string, name: string): string | null {
	const part = safeNamePart(name.trim().replace(/\s+/g, "-"), FOLDER_NAME_MAX - 11);
	return part ? `${dayOf(created)}_${part}` : null;
}

/** The one collection folder of the whole library. */
export const LIBRARY_COLLECTION = "library";

/** The one collection folder of a library folder chosen as a whole
 * ("folder_paper-methods"); it stays the same when PDFs are added. */
export function folderCollectionName(folderName: string): string {
	return `folder_${safeNamePart(folderName, FOLDER_NAME_MAX - 7) || "folder"}`;
}

/** `name`, or `name_2`, `name_3` ... when it is taken (compared without
 * regard to case: some file systems do not tell "Vos" from "vos"). */
export function freeFolderName(name: string, taken: Iterable<string>): string {
	const used = new Set([...taken].map((entry) => entry.toLowerCase()));
	if (!used.has(name.toLowerCase())) return name;
	for (let n = 2; ; n += 1) {
		const next = `${name}_${n}`;
		if (!used.has(next.toLowerCase())) return next;
	}
}

/* ---------------- facts and text of a paper ---------------- */

const PAPER_FACTS_SCHEMA = 1;

/** paper.json: what the folder is about. Every field comes from the
 * verified record of the paper; nothing here is written by a model. */
interface PaperFacts {
	schema: number;
	/** paperIdentity of the paper. */
	key: string;
	title: string;
	authors: string[];
	year: string | null;
	doi: string;
	arxiv_id: string;
	/** Base names of the paper's PDFs in the library (several when the
	 * library holds copies). */
	bases: string[];
	/** Absolute paths of those PDFs, as last seen. */
	pdfs: string[];
}

export function paperFacts(input: { key: string; title?: string; authors?: string[]; year?: string | null; doi?: string; arxiv_id?: string; bases: string[]; pdfs: string[] }): PaperFacts {
	return {
		schema: PAPER_FACTS_SCHEMA,
		key: input.key,
		title: input.title ?? "",
		authors: input.authors ?? [],
		year: input.year ?? null,
		doi: input.doi ?? "",
		arxiv_id: input.arxiv_id ?? "",
		bases: [...new Set(input.bases)],
		pdfs: [...new Set(input.pdfs)],
	};
}

/** paper.json as read from disk; null when it is not one. */
export function parsePaperFacts(text: string): PaperFacts | null {
	try {
		const value = JSON.parse(text) as Record<string, unknown>;
		if (typeof value.key !== "string" || !value.key) return null;
		const strings = (list: unknown) => (Array.isArray(list) ? list.filter((item): item is string => typeof item === "string" && item !== "") : []);
		return paperFacts({
			key: value.key,
			title: typeof value.title === "string" ? value.title : "",
			authors: strings(value.authors),
			year: typeof value.year === "string" ? value.year : null,
			doi: typeof value.doi === "string" ? value.doi : "",
			arxiv_id: typeof value.arxiv_id === "string" ? value.arxiv_id : "",
			bases: strings(value.bases),
			pdfs: strings(value.pdfs),
		});
	} catch {
		return null;
	}
}

/** Longest stretch a chunk repeats from the end of the chunk before it. */
const OVERLAP_SEARCH_CHARS = 400;

/** `next` without the words it repeats from the end of `previous` (index
 * chunks start with the tail of the chunk before them). */
function withoutOverlap(previous: string, next: string): string {
	const limit = Math.min(OVERLAP_SEARCH_CHARS, previous.length, next.length);
	for (let size = limit; size >= 12; size -= 1) {
		if (previous.endsWith(next.slice(0, size))) return next.slice(size).replace(/^\s+/, "");
	}
	return next;
}

/** paper.txt: the paper's text page by page, joined from the index
 * chunks (their overlaps removed). The index leaves the reference list
 * out, so does this text; figures are not part of it. */
export function paperText(facts: Pick<PaperFacts, "title" | "authors" | "year" | "doi">, chunks: Array<{ page: number; text: string }>): string {
	const head = [
		facts.title,
		[facts.authors.join("; "), facts.year ?? ""].filter(Boolean).join(" · "),
		facts.doi ? `https://doi.org/${facts.doi}` : "",
		"",
		"Text of the PDF, page by page (reference list and figures left out).",
	].filter((line, index) => line !== "" || index === 3);
	const out: string[] = [...head];
	let page = 0;
	let previous = "";
	for (const chunk of chunks) {
		const text = withoutOverlap(previous, chunk.text.trim());
		previous = chunk.text.trim();
		if (!text) continue;
		if (chunk.page !== page) {
			page = chunk.page;
			out.push("", `--- page ${page} ---`, "");
		}
		out.push(text);
	}
	return `${out.join("\n")}\n`;
}

/* ---------------- a paper's folder on disk ---------------- */

/** A library paper as the store needs it: where it is, and what names it. */
export interface StorePaper extends NamedPaper {
	/** DOI ("" or missing = none); arXiv papers carry their DataCite DOI. */
	doi?: string;
	arxiv_id?: string;
	/** Absolute path of this copy's PDF. */
	file?: string;
}

/** paperIdentity of a StorePaper (a DOI names the paper, else the file). */
function storePaperKey(paper: StorePaper): string {
	return paperIdentity({ key: paper.doi ? `doi:${paper.doi}` : paper.arxiv_id ? `arxiv:${paper.arxiv_id}` : null, base: paper.base });
}

/** The folder names in papers/ (folders only, safe names only). */
export function paperDirs(store: string): string[] {
	const root = storePlaces(store).papers;
	if (!existsSync(root)) return [];
	return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory() && isSafeFolderName(entry.name)).map((entry) => entry.name);
}

/** A paper folder by its name; null unless it is a folder in papers/. */
export function paperFolderByDir(store: string, dir: string): string | null {
	if (!isSafeFolderName(dir)) return null;
	const folder = join(storePlaces(store).papers, dir);
	return existsSync(folder) ? folder : null;
}

export function readPaperFacts(folder: string): PaperFacts | null {
	try {
		return parsePaperFacts(readFileSync(join(folder, PAPER_FACTS_FILE), "utf8"));
	} catch {
		return null;
	}
}

function writeJson(file: string, value: unknown): void {
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
	renameSync(temp, file);
}

/** The folder name of a paper in papers/, or null when it has none yet.
 * A folder is the paper's by its identity; a folder made while the PDF
 * had no record yet (or the other way round) is the paper's by the PDF's
 * base name. */
export function findPaperDir(store: string, paper: StorePaper): string | null {
	const key = storePaperKey(paper);
	const root = storePlaces(store).papers;
	let byBase: string | null = null;
	for (const dir of paperDirs(store)) {
		const facts = readPaperFacts(join(root, dir));
		if (!facts) continue;
		if (facts.key === key) return dir;
		if (!byBase && facts.bases.includes(paper.base) && (facts.key.startsWith("file:") || key.startsWith("file:"))) byBase = dir;
	}
	return byBase;
}

/** The folder name a paper has or would get (nothing is created). */
export function paperDirFor(store: string, paper: StorePaper): string {
	return findPaperDir(store, paper) ?? freeFolderName(paperFolderName(paper), paperDirs(store));
}

/** The paper's folder, created when missing, with paper.json brought up
 * to date (this copy's base and PDF path added). Returns its name. */
export function ensurePaperDir(store: string, paper: StorePaper): string {
	const dir = paperDirFor(store, paper);
	const folder = join(storePlaces(store).papers, dir);
	mkdirSync(folder, { recursive: true });
	const old = readPaperFacts(folder);
	const key = storePaperKey(paper);
	const facts = paperFacts({
		// A record found later gives the folder its lasting identity.
		key: old && !old.key.startsWith("file:") && key.startsWith("file:") ? old.key : key,
		title: paper.title || old?.title || "",
		authors: paper.authors?.length ? paper.authors : old?.authors ?? [],
		year: paper.year ?? old?.year ?? null,
		doi: paper.doi || old?.doi || "",
		arxiv_id: paper.arxiv_id || old?.arxiv_id || "",
		bases: [...(old?.bases ?? []), paper.base],
		pdfs: [...(old?.pdfs ?? []), ...(paper.file ? [paper.file] : [])],
	});
	if (JSON.stringify(facts) !== JSON.stringify(old)) writeJson(join(folder, PAPER_FACTS_FILE), facts);
	return dir;
}

/** Remove a paper folder that holds nothing but its facts and text
 * (after its note, notebooks, chats and reports are gone). */
export function prunePaperFolder(folder: string): boolean {
	let names: string[];
	try {
		names = readdirSync(folder);
	} catch {
		return false;
	}
	const kept = names.filter((name) => name !== PAPER_FACTS_FILE && name !== PAPER_TEXT_FILE);
	for (const name of kept) {
		try {
			if (readdirSync(join(folder, name)).length) return false;
		} catch {
			return false;
		}
	}
	rmSync(folder, { recursive: true, force: true });
	return true;
}

/** Write paper.txt into a paper folder from the paper's index file (the
 * PDF's text, see paperText) when it is missing or older than the index.
 * False when there is no index yet, or nothing had to be written. */
export function writePaperText(folder: string, indexFile: string): boolean {
	let indexTime: number;
	try {
		indexTime = statSync(indexFile).mtimeMs;
	} catch {
		return false;
	}
	const target = join(folder, PAPER_TEXT_FILE);
	try {
		if (statSync(target).mtimeMs >= indexTime) return false;
	} catch { /* not written yet */ }
	try {
		const index = JSON.parse(readFileSync(indexFile, "utf8")) as { paper?: Record<string, unknown>; chunks?: Array<{ page: number; text: string }> };
		if (!Array.isArray(index.chunks) || !index.chunks.length) return false;
		const facts = readPaperFacts(folder);
		const from = index.paper ?? {};
		writeFileSync(target, paperText({
			title: facts?.title || (typeof from.title === "string" ? from.title : ""),
			authors: facts?.authors.length ? facts.authors : Array.isArray(from.authors) ? from.authors.filter((name): name is string => typeof name === "string") : [],
			year: facts?.year ?? (typeof from.year === "string" ? from.year : null),
			doi: facts?.doi || (typeof from.doi === "string" ? from.doi : ""),
		}, index.chunks.filter((chunk) => chunk && typeof chunk.text === "string" && typeof chunk.page === "number")));
		return true;
	} catch {
		return false;
	}
}

/* ---------------- where papers/ and collections/ lie ---------------- */

const workHomes = new Map<string, string>();

/** Keep the papers/ and collections/ folders of a store in another
 * folder (the user's choice, config `workHome`); an empty `home` puts
 * them back into the store. */
export function setWorkHome(store: string, home: string | null | undefined): void {
	if (home && home.trim()) workHomes.set(store, home.trim());
	else workHomes.delete(store);
}

/** The folder that holds papers/ and collections/ (the store unless moved). */
export function workHome(store: string): string {
	return workHomes.get(store) ?? store;
}

/**
 * Paper notes on disk: the notes/ part of a paper's folder
 * (<store>/papers/<paper>/notes/, see store.ts), holding notes.md (front
 * matter + Markdown, see notemd.ts) and the note's images in img/.
 *
 * The folder belongs to the paper, not to a PDF file: every copy of a
 * paper in the library shares one note, and a renamed PDF keeps it.
 *
 * A collection's note (collections.ts) lives in the notes/ part of the
 * collection's folder; the page names it "@<id>" (dir), which no paper
 * folder starts with.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { collectionDir, collectionKey, type Collection, isCollectionKey } from "./collections.ts";
import { ensurePaperDir, findPaperDir, NOTES_PART, paperDirFor, paperDirs, paperFolderByDir, prunePaperFolder, readPaperFacts, type StorePaper, storePlaces } from "./store.ts";
import { type Block, blocksToHtml, escapeHtml, type NoteBackground, NOTE_BACKGROUNDS, noteToMarkdown, parseNote } from "./notemd.ts";

export const NOTES_FILE = "notes.md";
export const NOTE_IMAGE_DIR = "img";
/** Largest notes.md accepted from the page (images are separate files). */
export const NOTE_MAX_BYTES = 2_000_000;
/** Largest single image accepted from the page. */
export const NOTE_IMAGE_MAX_BYTES = 15_000_000;
/** File names of note images: p<page>-<n>.png, pasted-<n>.png/.jpg/... */
export const NOTE_IMAGE_NAME = /^(p\d{1,5}|pasted)-\d{1,5}\.(png|jpe?g|gif|webp)$/;

/** A library paper as the notes need it (base, DOI and title; authors
 * and year name its folder, see store.ts). */
export type PaperRef = StorePaper;

interface StoredNote {
	/** The paper's folder name below papers/ (or "@<id>"). */
	dir: string;
	/** The Markdown body without the front matter. */
	markdown: string;
	background: NoteBackground;
	updated: string | null;
}

/** Where a note is kept: its folder, the name the page uses for it (in
 * image addresses), its front matter and its title. */
export interface NoteHome {
	folder: string;
	dir: string;
	meta: Record<string, string>;
	title: string;
	/** Run before the first write (a paper's folder gets its paper.json). */
	prepare?: () => void;
}

/** The note of a collection: notes.md and img/ in the collection's folder. */
export function collectionNoteHome(store: string, collection: Collection): NoteHome {
	const folder = collectionDir(store, collection.id);
	if (!folder) throw new Error("bad collection id");
	return {
		folder: join(folder, NOTES_PART),
		dir: collectionKey(collection.id),
		meta: { collection: collection.id, name: collection.name, papers: collection.papers.map((paper) => paper.base).join("; ") },
		title: collection.name,
	};
}

/** The note in a home, or null when none was written yet. */
export function readNoteIn(home: NoteHome): StoredNote | null {
	let text: string;
	try {
		text = readFileSync(join(home.folder, NOTES_FILE), "utf8");
	} catch {
		return null;
	}
	const { meta, blocks } = parseNote(text);
	const background = NOTE_BACKGROUNDS.includes(meta.background as NoteBackground) ? meta.background as NoteBackground : "blank";
	return { dir: home.dir, markdown: noteToMarkdown({}, blocks), background, updated: meta.updated || null };
}

/** Save a note from the page into a home: the Markdown is parsed and
 * written again in the canonical form, the front matter set from the home. */
export function writeNoteIn(home: NoteHome, markdown: string, background: NoteBackground): { dir: string; updated: string } {
	if (Buffer.byteLength(markdown) > NOTE_MAX_BYTES) throw new Error("note too large");
	home.prepare?.();
	mkdirSync(home.folder, { recursive: true });
	const { blocks } = parseNote(markdown);
	const updated = new Date().toISOString();
	const file = join(home.folder, NOTES_FILE);
	const temp = `${file}.${process.pid}.tmp`;
	writeFileSync(temp, noteToMarkdown({ ...home.meta, background, updated }, blocks));
	renameSync(temp, file);
	return { dir: home.dir, updated };
}

/** The notes/ part of a paper folder. */
function notesIn(store: string, dir: string): string {
	return join(storePlaces(store).papers, dir, NOTES_PART);
}

function readMeta(folder: string): Record<string, string> {
	try {
		return parseNote(readFileSync(join(folder, NOTES_FILE), "utf8")).meta;
	} catch {
		return {};
	}
}

/** The folder name of a paper that has a note, or null when it has none. */
export function findNoteDir(store: string, paper: PaperRef): string | null {
	const dir = findPaperDir(store, paper);
	return dir && existsSync(join(notesIn(store, dir), NOTES_FILE)) ? dir : null;
}

/** The note home of a paper (its folder need not exist yet). */
export function paperNoteHome(store: string, paper: PaperRef): NoteHome {
	const dir = paperDirFor(store, paper);
	return {
		folder: notesIn(store, dir),
		dir,
		meta: { paper: paper.base, doi: paper.doi ?? "", title: paper.title ?? "" },
		title: paper.title || paper.base,
		prepare: () => { ensurePaperDir(store, paper); },
	};
}

export function readNote(store: string, paper: PaperRef): StoredNote | null {
	if (!findNoteDir(store, paper)) return null;
	return readNoteIn(paperNoteHome(store, paper));
}

/** Save a note from the page: its Markdown is parsed and written again in
 * the canonical form, with the front matter set here (paper, DOI and title
 * from the library, never from the page). Returns the folder name. */
export function writeNote(store: string, paper: PaperRef, markdown: string, background: NoteBackground): { dir: string; updated: string } {
	return writeNoteIn(paperNoteHome(store, paper), markdown, background);
}

const IMAGE_TYPES: Array<[string, (bytes: Buffer) => boolean]> = [
	["png", (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
	["jpg", (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff],
	["gif", (bytes) => bytes.subarray(0, 4).toString("latin1") === "GIF8"],
	["webp", (bytes) => bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP"],
];

/** The image type by its first bytes; null for anything else. */
export function imageType(bytes: Buffer): string | null {
	for (const [type, test] of IMAGE_TYPES) if (bytes.length > 12 && test(bytes)) return type;
	return null;
}

/** Store one image of a note (a PDF clip of `page`, or a pasted image
 * without page); the note folder is created when needed. Returns the path
 * the Markdown refers to ("img/p4-1.png"). */
export function saveNoteImage(store: string, paper: PaperRef, bytes: Buffer, page: number | null): { dir: string; src: string } {
	return saveNoteImageIn(paperNoteHome(store, paper), bytes, page);
}

export function saveNoteImageIn(home: NoteHome, bytes: Buffer, page: number | null): { dir: string; src: string } {
	if (bytes.length > NOTE_IMAGE_MAX_BYTES) throw new Error("image too large");
	const type = imageType(bytes);
	if (!type) throw new Error("not a PNG, JPEG, GIF or WebP image");
	const dir = home.dir;
	const folder = join(home.folder, NOTE_IMAGE_DIR);
	home.prepare?.();
	mkdirSync(folder, { recursive: true });
	const stem = page && page > 0 ? `p${Math.floor(page)}` : "pasted";
	let n = 1;
	while (existsSync(join(folder, `${stem}-${n}.${type}`))) n += 1;
	const name = `${stem}-${n}.${type}`;
	writeFileSync(join(folder, name), bytes);
	return { dir, src: `${NOTE_IMAGE_DIR}/${name}` };
}

/** The bases that have a note: every copy of a paper with a note. */
export function notedBases(store: string): string[] {
	const out = new Set<string>();
	for (const dir of paperDirs(store)) {
		const folder = notesIn(store, dir);
		if (!existsSync(join(folder, NOTES_FILE))) continue;
		const meta = readMeta(folder);
		if (meta.paper) out.add(meta.paper);
		for (const base of readPaperFacts(join(storePlaces(store).papers, dir))?.bases ?? []) out.add(base);
	}
	return [...out];
}

/** A paper note as the History lists it. */
interface NoteEntry {
	/** The paper's folder name below papers/. */
	dir: string;
	/** Base, DOI and title from the note's front matter. */
	paper: string;
	/** The bases of all the paper's copies (paper.json). */
	bases: string[];
	doi: string;
	title: string;
	/** Last change of notes.md (ISO). */
	updated: string;
	images: number;
}

/** Number of note images in a note folder. */
export function noteImageCount(folder: string): number {
	try {
		return readdirSync(join(folder, NOTE_IMAGE_DIR)).filter((name) => NOTE_IMAGE_NAME.test(name)).length;
	} catch {
		return 0;
	}
}

/** Every paper note, newest first. */
export function listNoteEntries(store: string): NoteEntry[] {
	const out: Array<NoteEntry & { time: number }> = [];
	for (const dir of paperDirs(store)) {
		const folder = notesIn(store, dir);
		let time: number;
		try {
			time = statSync(join(folder, NOTES_FILE)).mtimeMs;
		} catch {
			continue;
		}
		const meta = readMeta(folder);
		const bases = readPaperFacts(join(storePlaces(store).papers, dir))?.bases ?? [];
		out.push({ dir, paper: meta.paper ?? "", bases, doi: meta.doi ?? "", title: meta.title ?? "", updated: new Date(time).toISOString(), images: noteImageCount(folder), time });
	}
	return out.sort((a, b) => b.time - a.time).map(({ time: _time, ...entry }) => entry);
}

/** The notes folder of a paper by the paper's folder name, or null
 * unless the name is a folder in papers/ (no paths, nothing outside). */
export function noteFolderByDir(store: string, dir: string): string | null {
	return paperFolderByDir(store, dir) ? notesIn(store, dir) : null;
}

/** Delete a note in a folder: notes.md and its images. The folder itself
 * goes too when nothing else is left in it. False when there was no note. */
export function deleteNoteIn(folder: string): boolean {
	if (!existsSync(join(folder, NOTES_FILE))) return false;
	rmSync(join(folder, NOTES_FILE), { force: true });
	rmSync(join(folder, NOTE_IMAGE_DIR), { recursive: true, force: true });
	return true;
}

/** Delete a paper's note by the paper's folder name (the notes part;
 * the paper folder goes too when nothing else is left in it). */
export function deletePaperNote(store: string, dir: string): boolean {
	const folder = noteFolderByDir(store, dir);
	if (!folder || !existsSync(folder)) return false;
	rmSync(folder, { recursive: true, force: true });
	prunePaperFolder(join(storePlaces(store).papers, dir));
	return true;
}

/** Absolute path of a note image, or null when the names are not ones
 * this module writes (no path tricks). */
export function noteImagePath(store: string, dir: string, name: string): string | null {
	if (!NOTE_IMAGE_NAME.test(name) || dir.includes("/") || dir.includes("\\") || dir.startsWith(".") || !dir) return null;
	const collection = isCollectionKey(dir) ? collectionDir(store, dir.slice(1)) : null;
	const home = collection ? join(collection, NOTES_PART) : dir.startsWith("@") ? null : noteFolderByDir(store, dir);
	if (!home) return null;
	const file = join(home, NOTE_IMAGE_DIR, name);
	return existsSync(file) ? file : null;
}

const IMAGE_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

/** A note as one file to take away: Markdown or an HTML page, its images
 * inside as data URLs; page links ("#page=N") become plain text, since
 * the PDF is not there. Null when the paper has no note. */
export function exportNote(store: string, paper: PaperRef, format: "md" | "html"): { name: string; type: string; body: string } | null {
	if (!findNoteDir(store, paper)) return null;
	return exportNoteIn(paperNoteHome(store, paper), format);
}

export function exportNoteIn(home: NoteHome, format: "md" | "html"): { name: string; type: string; body: string } | null {
	const folder = home.folder;
	let text: string;
	try {
		text = readFileSync(join(folder, NOTES_FILE), "utf8");
	} catch {
		return null;
	}
	const { meta, blocks } = parseNote(text);
	const inline = (src: string): string => {
		const name = /^img\/([^/]+)$/.exec(src);
		const file = name && NOTE_IMAGE_NAME.test(name[1]) && existsSync(join(folder, NOTE_IMAGE_DIR, name[1])) ? join(folder, NOTE_IMAGE_DIR, name[1]) : null;
		if (!file) return src;
		const type = IMAGE_MIME[file.toLowerCase().split(".").pop() ?? ""] ?? "application/octet-stream";
		return `data:${type};base64,${readFileSync(file).toString("base64")}`;
	};
	const plainPages = (list: Block[]): Block[] => list.map((block) => {
		const strip = (runs: Array<{ text: string; href?: string }>) => runs.map((run) => (run.href && /^#(page|pdf)=/.test(run.href) ? { ...run, href: undefined } : run));
		if (block.t === "p" || block.t === "h" || block.t === "quote") return { ...block, c: strip(block.c) };
		if (block.t === "ul" || block.t === "ol") return { ...block, items: block.items.map(strip) };
		if (block.t === "table") return { ...block, rows: block.rows.map((row) => row.map(strip)) };
		if (block.t === "img") return { ...block, page: undefined };
		return block;
	});
	const stem = home.dir.startsWith("@") ? (home.title.replace(/[^\p{L}\p{N} ._()-]+/gu, "_").trim() || "collection") : home.dir.replace(/-[0-9a-f]{8}$/, "");
	if (format === "md") {
		const front: Record<string, string> = meta.collection ? { collection: meta.collection, name: meta.name ?? "", papers: meta.papers ?? "", updated: meta.updated ?? "" } : { paper: meta.paper ?? "", doi: meta.doi ?? "", title: meta.title ?? "", updated: meta.updated ?? "" };
		const body = noteToMarkdown(front, plainPages(blocks).map((block) => (block.t === "img" ? { ...block, src: inline(block.src) } : block)));
		return { name: `${stem} - notes.md`, type: "text/markdown; charset=utf-8", body };
	}
	const title = meta.title || meta.name || home.title;
	const doi = meta.doi ? `<a href="https://doi.org/${escapeHtml(meta.doi)}">https://doi.org/${escapeHtml(meta.doi)}</a>` : "";
	const updated = meta.updated ? new Date(meta.updated).toISOString().slice(0, 10) : "";
	const body = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Notes: ${escapeHtml(title)}</title>
<style>
body { margin: 0; background: #fff; color: #1c1c1c; font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; }
main { max-width: 46rem; margin: 2.5rem auto; padding: 0 1.5rem; }
header { border-bottom: 1px solid #d9d9d4; margin-bottom: 1.6rem; padding-bottom: 0.8rem; }
header .kind { font-size: 0.8rem; letter-spacing: 0.06em; text-transform: uppercase; color: #6b6b6b; }
header h1.paper { font-size: 1.3rem; margin: 0.2rem 0 0.3rem; }
header .meta { font-size: 0.85rem; color: #6b6b6b; }
a { color: #1c1c1c; }
h1 { font-size: 1.45rem; } h2 { font-size: 1.2rem; } h3 { font-size: 1.02rem; }
main > p, ul, ol { margin: 0; }
p[data-indent="1"] { padding-left: 2rem; } p[data-indent="2"] { padding-left: 4rem; } p[data-indent="3"] { padding-left: 6rem; }
p[data-first="1"] { text-indent: 2rem; } p[data-first="2"] { text-indent: 4rem; } p[data-first="3"] { text-indent: 6rem; }
blockquote { margin: 1rem 0; padding-left: 0.9rem; border-left: 3px solid #c9c9c2; color: #3d3d3d; }
code { font-family: "DejaVu Sans Mono", Consolas, monospace; font-size: 0.88em; background: #f1f1ec; padding: 0 0.2em; }
table { border-collapse: collapse; margin: 1rem 0; } th, td { border: 1px solid #c9c9c2; padding: 0.15rem 0.55rem; text-align: left; vertical-align: top; } th { background: #f4f4f0; }
figure { margin: 1rem 0; } figure img { max-width: 100%; height: auto; border: 1px solid #e4e4de; } figcaption { font-size: 0.8rem; font-style: italic; color: #3d3d3d; }
figcaption:empty { display: none; }
hr { border: 0; border-top: 1px solid #c9c9c2; }
@media print { main { margin: 0 auto; max-width: none; } a { text-decoration: none; } figure, table { break-inside: avoid; } }
</style></head>
<body><main>
<header><div class="kind">Notes</div><h1 class="paper">${escapeHtml(title)}</h1><div class="meta">${[doi, updated ? `updated ${updated}` : ""].filter(Boolean).join(" · ")}</div></header>
${blocksToHtml(plainPages(blocks), inline)}
</main></body></html>
`;
	return { name: `${stem} - notes.html`, type: "text/html; charset=utf-8", body };
}

/**
 * One-time move from the store's layout before papers/ (store.ts): the
 * notes of <store>/notes/<paper>/, the notebook folders of
 * <store>/notebooks/<paper>/ and the collections named by their id go to
 * their paper folder or collection folder.
 *
 * Nothing is deleted. Each old folder is COPIED to its new place, marked
 * as done, and then set aside under <store>/system/old-layout/. A run that
 * was interrupted goes on where it stopped. Two notes of one paper (the
 * library held two copies of its PDF) become one: the second is added
 * below the first under a heading that names where it came from.
 * system/migration.log lists what went where.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { COLLECTION_FILE, COLLECTION_ID } from "./collections.ts";
import { copyTree as copyAll } from "./layout.ts";
import { type Block, noteToMarkdown, parseNote } from "./notemd.ts";
import { NOTE_IMAGE_DIR, NOTE_IMAGE_NAME, NOTES_FILE } from "./notes.ts";
import {
	collectionFolderName, ensurePaperDir, freeFolderName, legacyPlaces, NOTEBOOKS_PART, NOTES_PART, type StorePaper, storePlaces,
} from "./store.ts";

/** Written into an old folder once its content is at the new place. */
const DONE_MARK = ".moved";
const OLD_LAYOUT_DIR = "old-layout";
const LOG_FILE = "migration.log";

interface MigrationResult {
	notes: number;
	notebooks: number;
	collections: number;
	/** Notes added below the note another copy of the paper already had. */
	merged: number;
	failed: string[];
}

const copyTree = (from: string, to: string): void => copyAll(from, to, (name) => name === DONE_MARK);

function subfolders(root: string): string[] {
	if (!existsSync(root)) return [];
	return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

function readJson(file: string): Record<string, unknown> {
	try {
		const value = JSON.parse(readFileSync(file, "utf8")) as unknown;
		return value && typeof value === "object" ? value as Record<string, unknown> : {};
	} catch {
		return {};
	}
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** A file name not taken in `folder`: "a.py", then "a_2.py", "a_3.py". */
function freeFileName(folder: string, name: string): string {
	if (!existsSync(join(folder, name))) return name;
	const dot = name.lastIndexOf(".");
	const stem = dot > 0 ? name.slice(0, dot) : name;
	const ext = dot > 0 ? name.slice(dot) : "";
	for (let n = 2; ; n += 1) if (!existsSync(join(folder, `${stem}_${n}${ext}`))) return `${stem}_${n}${ext}`;
}

/** Add the note in `from` below the note in `to` (both folders hold
 * notes.md and maybe img/). Images whose name is taken get a free name. */
function mergeNote(from: string, to: string, origin: string): void {
	const mine = parseNote(readFileSync(join(to, NOTES_FILE), "utf8"));
	const theirs = parseNote(readFileSync(join(from, NOTES_FILE), "utf8"));
	const renamed = new Map<string, string>();
	const fromImages = join(from, NOTE_IMAGE_DIR);
	if (existsSync(fromImages)) {
		const toImages = join(to, NOTE_IMAGE_DIR);
		mkdirSync(toImages, { recursive: true });
		for (const name of readdirSync(fromImages)) {
			if (!NOTE_IMAGE_NAME.test(name)) continue;
			// p4-1.png -> the next free number of the same page.
			const match = /^(.*-)(\d+)(\.[a-z]+)$/.exec(name)!;
			let target = name;
			for (let n = Number(match[2]); existsSync(join(toImages, target)); n += 1) target = `${match[1]}${n + 1}${match[3]}`;
			writeFileSync(join(toImages, target), readFileSync(join(fromImages, name)));
			if (target !== name) renamed.set(`${NOTE_IMAGE_DIR}/${name}`, `${NOTE_IMAGE_DIR}/${target}`);
		}
	}
	const added: Block[] = theirs.blocks.map((block) => (block.t === "img" && renamed.has(block.src) ? { ...block, src: renamed.get(block.src)! } : block));
	const blocks: Block[] = [...mine.blocks, { t: "hr" }, { t: "h", level: 2, c: [{ text: `Notes from "${origin}"` }] }, ...added];
	writeFileSync(join(to, NOTES_FILE), noteToMarkdown(mine.meta, blocks));
}

/** Move the store's old layout to the new one. `library` is the library
 * as it is now: it gives the papers their names (year, author, title).
 * Returns what was moved; all zero when there was nothing to do. */
export function migrateStore(store: string, library: StorePaper[], now = new Date()): MigrationResult {
	const places = storePlaces(store);
	const legacy = legacyPlaces(store);
	const result: MigrationResult = { notes: 0, notebooks: 0, collections: 0, merged: 0, failed: [] };
	const lines: string[] = [];
	const byBase = new Map(library.map((paper) => [paper.base, paper]));
	const byDoi = new Map(library.filter((paper) => paper.doi).map((paper) => [paper.doi!.toLowerCase(), paper]));
	/** The library paper an old folder belongs to, else what the folder says. */
	const paperOf = (base: string, doi: string, title: string): StorePaper =>
		byBase.get(base) ?? byDoi.get(doi.toLowerCase()) ?? { base, ...(doi ? { doi } : {}), ...(title ? { title } : {}) };
	const setAside = (kind: string, folder: string, name: string): void => {
		const parent = join(places.system, OLD_LAYOUT_DIR, kind);
		mkdirSync(parent, { recursive: true });
		renameSync(folder, join(parent, freeFolderName(name, readdirSync(parent))));
	};
	const each = (kind: string, root: string, move: (folder: string, name: string) => string | null): number => {
		let moved = 0;
		for (const name of subfolders(root)) {
			const folder = join(root, name);
			try {
				if (!existsSync(join(folder, DONE_MARK))) {
					const target = move(folder, name);
					if (target === null) continue;
					writeFileSync(join(folder, DONE_MARK), `${target}\n`);
					lines.push(`${kind}/${name} -> ${target}`);
					moved += 1;
				}
				setAside(kind, folder, name);
			} catch (error) {
				result.failed.push(`${kind}/${name}: ${(error as Error).message}`);
			}
		}
		return moved;
	};

	// Collections first: a legacy collection keeps its note and notebooks
	// in its own folder, named by its id.
	result.collections = each("collections", places.collections, (folder, name) => {
		const body = readJson(join(folder, COLLECTION_FILE));
		// New collections hold their id; anything else here is not ours.
		if (text(body.id) || !COLLECTION_ID.test(name) || !existsSync(join(folder, COLLECTION_FILE))) return null;
		const members = Array.isArray(body.papers) ? body.papers.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === "object") : [];
		const hasNote = existsSync(join(folder, NOTES_FILE));
		const oldNotebooks = join(folder, "notebook");
		const hasNotebooks = existsSync(oldNotebooks) && readdirSync(oldNotebooks).length > 0;
		// A collection that holds nothing is not carried over (it is made
		// again when something is written for the same papers).
		if (!hasNote && !hasNotebooks) return "(empty, not carried over)";
		const created = text(body.created) || now.toISOString();
		const wanted = collectionFolderName(created, members.map((member) => paperOf(text(member.base), text(member.doi), text(member.title))));
		const target = join(places.collections, freeFolderName(wanted, subfolders(places.collections)));
		mkdirSync(target, { recursive: true });
		if (hasNote) {
			mkdirSync(join(target, NOTES_PART), { recursive: true });
			writeFileSync(join(target, NOTES_PART, NOTES_FILE), readFileSync(join(folder, NOTES_FILE)));
			if (existsSync(join(folder, NOTE_IMAGE_DIR))) copyTree(join(folder, NOTE_IMAGE_DIR), join(target, NOTES_PART, NOTE_IMAGE_DIR));
		}
		if (hasNotebooks) copyTree(oldNotebooks, join(target, NOTEBOOKS_PART));
		// The facts file last: with it the folder counts as a collection.
		writeFileSync(join(target, COLLECTION_FILE), `${JSON.stringify({ id: name, ...body }, null, 2)}\n`);
		return target;
	});

	result.notes = each("notes", legacy.notes, (folder, name) => {
		if (!existsSync(join(folder, NOTES_FILE))) return "(no note, not carried over)";
		const meta = parseNote(readFileSync(join(folder, NOTES_FILE), "utf8")).meta;
		const paper = paperOf(meta.paper || name, meta.doi ?? "", meta.title ?? "");
		const target = join(places.papers, ensurePaperDir(store, paper), NOTES_PART);
		if (existsSync(join(target, NOTES_FILE))) {
			mergeNote(folder, target, name);
			result.merged += 1;
			return `${target} (added below the note already there)`;
		}
		copyTree(folder, target);
		return target;
	});

	result.notebooks = each("notebooks", legacy.notebooks, (folder, name) => {
		const meta = readJson(join(folder, ".paper.json"));
		const paper = paperOf(text(meta.paper) || name, text(meta.doi), text(meta.title));
		const target = join(places.papers, ensurePaperDir(store, paper), NOTEBOOKS_PART);
		mkdirSync(target, { recursive: true });
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			if (entry.name === DONE_MARK) continue;
			const from = join(folder, entry.name);
			if (entry.isDirectory()) {
				if (!existsSync(join(target, entry.name))) copyTree(from, join(target, entry.name));
			} else if (entry.isFile()) {
				// Settings files of the folder already there stay; notebooks
				// with a taken name get a free one.
				const taken = existsSync(join(target, entry.name));
				if (taken && !entry.name.endsWith(".py")) continue;
				writeFileSync(join(target, taken ? freeFileName(target, entry.name) : entry.name), readFileSync(from));
			}
		}
		return target;
	});

	if (lines.length || result.failed.length) {
		mkdirSync(places.system, { recursive: true });
		const stamp = now.toISOString();
		const log = join(places.system, LOG_FILE);
		const before = existsSync(log) ? readFileSync(log, "utf8") : "";
		writeFileSync(log, before + [...lines.map((line) => `${stamp}  ${line}`), ...result.failed.map((line) => `${stamp}  FAILED ${line}`), ""].join("\n"));
	}
	// The old roots go once they are empty (every folder was set aside).
	for (const root of [legacy.notes, legacy.notebooks]) {
		try {
			if (existsSync(root) && !readdirSync(root).length) rmSync(root, { recursive: true });
		} catch { /* a root that stays does no harm */ }
	}
	return result;
}

/**
 * The store's folders of the layout before store.ts move to their new
 * names, once per process and before anything reads them:
 *
 *   lit-search/               -> searches/
 *   lit-synthesis/index/      -> system/index/
 *   lit-synthesis/protocols/  -> system/protocols/
 *   meta/, marimo/            -> system/meta/, system/marimo/
 *
 * and, next to the config file: history/ -> searches/chats/,
 * keyword-blocks.json -> system/keyword-blocks.json.
 *
 * A move is a rename (nothing is copied or deleted). Where the new folder
 * exists already, the old folder's entries move into it one by one and an
 * entry of the same name stays where it is. Papers' notes, notebooks,
 * chats and reports are moved by migrate.ts and the web server.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CHATS_PART, COLLECTIONS_DIR, legacyPlaces, PAPERS_DIR, SEARCHES_DIR, storePlaces, SYSTEM_DIR } from "./store.ts";

/** Move `from` to `to`; into `to` entry by entry when it exists. */
function moveInto(from: string, to: string): void {
	if (!existsSync(from)) return;
	if (!existsSync(to)) {
		mkdirSync(dirname(to), { recursive: true });
		renameSync(from, to);
		return;
	}
	if (!statSync(from).isDirectory() || !statSync(to).isDirectory()) return;
	for (const name of readdirSync(from)) {
		if (!existsSync(join(to, name))) renameSync(join(from, name), join(to, name));
	}
	if (!readdirSync(from).length) rmSync(from, { recursive: true });
}

/** Copy a folder with everything in it (files and folders only). */
export function copyTree(from: string, to: string, skip: (name: string) => boolean = () => false): void {
	mkdirSync(to, { recursive: true });
	for (const entry of readdirSync(from, { withFileTypes: true })) {
		if (skip(entry.name)) continue;
		if (entry.isDirectory()) copyTree(join(from, entry.name), join(to, entry.name), skip);
		else if (entry.isFile()) writeFileSync(join(to, entry.name), readFileSync(join(from, entry.name)));
	}
}

/** Number of files and their bytes below a folder (0, 0 when missing). */
function treeSize(folder: string): { files: number; bytes: number } {
	const out = { files: 0, bytes: 0 };
	if (!existsSync(folder)) return out;
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) {
			const inner = treeSize(path);
			out.files += inner.files;
			out.bytes += inner.bytes;
		} else if (entry.isFile()) {
			out.files += 1;
			out.bytes += statSync(path).size;
		}
	}
	return out;
}

/** Move papers/ and collections/ of a store from one home folder to
 * another: copied, compared by number of files and bytes, and only then
 * removed at the old place. Throws (and leaves the old place as it is)
 * when the new place holds papers or collections already, or the copy
 * does not match. */
export function moveWorkFolders(from: string, to: string): { files: number; bytes: number } {
	const total = { files: 0, bytes: 0 };
	const parts = [PAPERS_DIR, COLLECTIONS_DIR];
	for (const part of parts) {
		if (existsSync(join(to, part)) && readdirSync(join(to, part)).length) throw new Error(`${join(to, part)} is not empty`);
	}
	for (const part of parts) {
		const source = join(from, part);
		if (!existsSync(source)) continue;
		copyTree(source, join(to, part));
		const before = treeSize(source);
		const after = treeSize(join(to, part));
		if (before.files !== after.files || before.bytes !== after.bytes) throw new Error(`the copy of ${part}/ does not match (${after.files} of ${before.files} files)`);
		total.files += after.files;
		total.bytes += after.bytes;
	}
	for (const part of parts) rmSync(join(from, part), { recursive: true, force: true });
	return total;
}

/** Where the conversations of searches lie next to the config file. */
export function searchChatsDir(configDir: string): string {
	return join(configDir, SEARCHES_DIR, CHATS_PART);
}

/** Where the saved keyword blocks lie next to the config file. */
export function blockCacheIn(configDir: string): string {
	return join(configDir, SYSTEM_DIR, "keyword-blocks.json");
}

const done = new Set<string>();

/** Bring a store (and the files next to the config file) to the current
 * layout. Cheap when there is nothing to move; runs once per folder pair. */
export function ensureLayout(store: string, configDir: string = store): void {
	const key = `${store}\n${configDir}`;
	if (done.has(key)) return;
	done.add(key);
	try {
		const places = storePlaces(store);
		const old = legacyPlaces(store);
		moveInto(old.search, places.searches);
		moveInto(old.index, places.index);
		moveInto(old.protocols, places.protocols);
		moveInto(old.meta, places.meta);
		moveInto(old.marimo, places.marimo);
		moveInto(join(configDir, "history"), searchChatsDir(configDir));
		moveInto(join(configDir, "keyword-blocks.json"), blockCacheIn(configDir));
		// lit-synthesis/ goes once nothing is left in it (reports of the
		// terminal stay until the web server moves them to their papers).
		if (existsSync(old.synthesis) && !readdirSync(old.synthesis).length) rmSync(old.synthesis, { recursive: true });
	} catch {
		// A folder that could not be moved is tried again at the next start.
		done.delete(key);
	}
}

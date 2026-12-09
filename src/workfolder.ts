/**
 * The folder the work on papers is kept in (store.ts): a paper's folder
 * for one paper, a collection's folder for several, one fixed folder for
 * the whole library. Used wherever a chat or a paper report is saved,
 * from the browser and from the terminal alike.
 */

import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { type Collection, COLLECTION_MAX_PAPERS, collectionDir, createCollection, type LiveLibrary, listCollections } from "./collections.ts";
import { htmlPathFor, jsonPathFor } from "./output.ts";
import { collectionFolderName, ensurePaperDir, legacyPlaces, LIBRARY_COLLECTION, REPORTS_PART, type StorePaper, storePlaces } from "./store.ts";
import { firstAuthorLastName } from "./types.ts";

/** The collection of exactly these papers, made when there is none yet:
 * named after its papers' first authors and years, its folder after
 * `made` and the first authors. Null for fewer than two papers or more
 * than a collection holds. `live` lets renamed PDFs be found by DOI. */
export function collectionForPapers(store: string, members: StorePaper[], made = new Date(), live?: LiveLibrary): Collection | null {
	if (members.length < 2 || members.length > COLLECTION_MAX_PAPERS) return null;
	const wanted = members.map((paper) => paper.base).sort().join("\n");
	const found = listCollections(store, live).find((collection) => collection.papers.map((paper) => paper.base).sort().join("\n") === wanted);
	if (found) return found;
	const short = (paper: StorePaper) => [firstAuthorLastName(paper.authors ?? []) || paper.base, paper.year ?? ""].filter(Boolean).join(" ");
	const shown = members.length > 3 ? [...members.slice(0, 2).map(short), `${members.length - 2} more`] : members.map(short);
	return createCollection(
		store, shown.join(" · "),
		members.map((paper) => ({ base: paper.base, doi: paper.doi ?? "", title: paper.title ?? "" })),
		made, shown.join("-"),
		collectionFolderName(made, members),
	);
}

/** The reports folder of the layout before papers/, used only when a
 * report's papers have no work folder. */
export const LEGACY_REPORTS_DIR = "lit-synthesis";

/** The one folder of the whole library. */
export function libraryWorkFolder(store: string): string {
	return join(storePlaces(store).collections, LIBRARY_COLLECTION);
}

/** The work folder of these papers (created when missing): one paper's
 * folder, the collection's folder of several, the library's folder when
 * `wholeLibrary`. Null when there is no paper, or more than a collection
 * holds. */
function workFolderForPapers(store: string, papers: StorePaper[], wholeLibrary = false, made?: Date, live?: LiveLibrary): string | null {
	if (wholeLibrary) return libraryWorkFolder(store);
	if (!papers.length) return null;
	if (papers.length === 1) return join(storePlaces(store).papers, ensurePaperDir(store, papers[0]));
	const collection = collectionForPapers(store, papers, made, live);
	return collection ? collectionDir(store, collection.id) : null;
}

/** Every folder that holds paper reports: the reports/ part of each
 * paper folder and collection folder, and lit-synthesis/ of the layout
 * before them. Only folders that exist. */
export function reportDirs(store: string): string[] {
	const places = storePlaces(store);
	const out = [legacyPlaces(store).synthesis];
	for (const parent of [places.papers, places.collections]) {
		let names: string[] = [];
		try {
			names = readdirSync(parent);
		} catch { /* none yet */ }
		for (const name of names) out.push(join(parent, name, REPORTS_PART));
	}
	return out.filter((dir) => existsSync(dir));
}

/** The file of a new report in the reports/ part of a work folder. Its
 * name is free in every report folder of the store (a report is
 * addressed by its name alone). */
export function reportPathIn(store: string, folder: string, generated: string, name: string): string {
	const dirs = [join(folder, REPORTS_PART), ...reportDirs(store)];
	const taken = (path: string) => dirs.some((dir) => existsSync(join(dir, basename(path))) || existsSync(join(dir, basename(jsonPathFor(path)))));
	return htmlPathFor(folder, generated, name, taken, REPORTS_PART);
}

/** Where a report over these papers is written: the reports/ part of
 * their work folder; undefined when they have none (the caller's default
 * place is used then). */
export function paperReportPath(store: string, report: { papers: Parameters<typeof storePaperOf>[0][]; wholeLibrary?: boolean; generated: string }, name: string): string | undefined {
	const folder = workFolderForPapers(store, report.papers.map(storePaperOf), report.wholeLibrary === true, new Date(report.generated));
	return folder ? reportPathIn(store, folder, report.generated, name) : undefined;
}

/** A report paper (ChatPaper of synthesis.ts) as the store names it. */
function storePaperOf(paper: { base: string; title?: string; authors?: string[]; year?: string | null; doi?: string; arxiv_id?: string; pdf_path?: string }): StorePaper {
	return {
		base: paper.base,
		doi: paper.doi || (paper.arxiv_id ? `10.48550/arxiv.${paper.arxiv_id}` : ""),
		title: paper.title ?? "",
		authors: paper.authors ?? [],
		year: paper.year ?? null,
		...(paper.pdf_path ? { file: paper.pdf_path } : {}),
	};
}

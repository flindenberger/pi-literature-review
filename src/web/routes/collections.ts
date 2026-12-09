/* Routes: collections and the work folders (reveal, move). */
import { existsSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { pdfFolders, updateStoredConfig } from "../../config.ts";
import { collectionDir, createCollection, deleteCollection, listCollections, renameCollection, updateCollection } from "../../collections.ts";
import { revealFolder } from "../open.ts";
import { setWorkHome, storePlaces, workHome } from "../../store.ts";
import { moveWorkFolders } from "../../layout.ts";
import { HttpError, errorMessage, json, readBody, type Routes, type ServerCore } from "../parts/core.ts";
import type { LibraryPart } from "../parts/library.ts";
import type { WorkFoldersPart } from "../parts/workfolders.ts";
import type { ConversationPart } from "../parts/conversation.ts";
import type { NotebooksPart } from "../parts/notebooks.ts";

/** The collection routes of one server. */
export function collectionRoutes(core: ServerCore, lib: LibraryPart, work: WorkFoldersPart, talk: ConversationPart, notebooks: NotebooksPart) {
	const { jobs, marimo, root } = core;
	const { liveLibrary } = lib;
	const { chatDirOf, collectionFolderFor, collectionMembers, collectionNotebookFolder, collectionOf, collectionView, noteHome, workFolderCache } = work;
	const { conversationTitle } = talk;
	const { notebookSubject } = notebooks;

	const routes: Routes = {
		/* ---- collections (named sets of papers with notes and notebooks; collections.ts) ---- */
		"GET /api/collections": async ({ res }) => json(res, 200, { collections: listCollections(root, liveLibrary()).map(collectionView) }),
		"POST /api/collections": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const papers = collectionMembers(body.papers);
			if (!papers.length) throw new HttpError(400, "pick at least one paper of the library");
			try {
				return json(res, 200, { collection: collectionView(createCollection(root, typeof body.name === "string" ? body.name : "", papers, new Date(), typeof body.stem === "string" ? body.stem : undefined, collectionFolderFor(papers.map((paper) => paper.base)))) });
			} catch (error) {
				throw new HttpError(400, errorMessage(error));
			}
		},
		// Name a collection (History pencil): its entry and its folder carry
		// the name from then on; the key stays.
		"POST /api/collections/rename": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const collection = collectionOf(typeof body.key === "string" ? body.key : "");
			if (marimo.running(collectionNotebookFolder(collection)).length) throw new HttpError(409, "a notebook of this collection is running -- stop it first");
			try {
				const renamed = renameCollection(root, collection.id, typeof body.name === "string" ? body.name : "");
				workFolderCache.clear();
				return json(res, 200, { collection: collectionView(renamed), folder: collectionDir(root, renamed.id) });
			} catch (error) {
				throw new HttpError(400, errorMessage(error));
			}
		},
		// Show the folder of the open chat, note or notebook in the file
		// manager: the part itself when it exists, else the paper's or
		// collection's folder.
		"POST /api/work/reveal": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const key = typeof body.base === "string" ? body.base : "";
			let folder: string | null = null;
			if (body.kind === "notes") folder = noteHome(key).folder;
			else if (body.kind === "notebook") folder = notebookSubject(key).folder;
			else if (body.kind === "chat") {
				const title = conversationTitle(talk.dialog);
				folder = title === null ? null : chatDirOf(title, talk.dialog);
			}
			if (!folder) throw new HttpError(404, "nothing is saved for this yet");
			const shown = existsSync(folder) ? folder : existsSync(dirname(folder)) ? dirname(folder) : null;
			if (!shown) throw new HttpError(404, "nothing is saved for this yet");
			revealFolder(shown);
			return json(res, 200, { opened: shown });
		},
		// Move papers/ and collections/ to another folder (Settings), or back
		// into the store (empty path): copied, compared, then removed at the
		// old place. Not while a job or a notebook runs.
		"POST /api/work/move": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const wanted = typeof body.path === "string" ? body.path.trim() : "";
			if (wanted && !isAbsolute(wanted)) throw new HttpError(400, "give the whole path of the folder");
			const target = wanted ? resolve(wanted) : root;
			const from = workHome(root);
			if (target === from) return json(res, 200, { home: from, moved: null });
			if (jobs.snapshot().running.length || marimo.anyRunning()) throw new HttpError(409, "a job or a notebook is running -- try again when it has finished");
			const inside = (child: string, parent: string) => child === parent || child.startsWith(`${parent}/`) || child.startsWith(`${parent}\\`);
			const places = storePlaces(root);
			if (inside(target, places.papers) || inside(target, places.collections)) throw new HttpError(400, "the new folder lies inside the folders to move");
			if (pdfFolders().some((folder) => inside(target, resolve(folder)))) throw new HttpError(400, "this is a PDF folder of the library -- choose a folder outside the library");
			if (target !== root && inside(target, root)) throw new HttpError(400, "choose a folder outside the config folder (or none, to keep them there)");
			try {
				mkdirSync(target, { recursive: true });
				const moved = moveWorkFolders(from, target);
				updateStoredConfig({ workHome: target === root ? undefined : target });
				setWorkHome(root, target === root ? null : target);
				workFolderCache.clear();
				return json(res, 200, { home: workHome(root), moved });
			} catch (error) {
				throw new HttpError(400, errorMessage(error));
			}
		},
		"POST /api/collections/update": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const collection = collectionOf(typeof body.key === "string" ? body.key : "");
			const papers = body.papers === undefined ? undefined : collectionMembers(body.papers);
			if (papers && !papers.length) throw new HttpError(400, "pick at least one paper of the library");
			try {
				return json(res, 200, { collection: collectionView(updateCollection(root, collection.id, { ...(typeof body.name === "string" ? { name: body.name } : {}), ...(papers ? { papers } : {}) })) });
			} catch (error) {
				throw new HttpError(400, errorMessage(error));
			}
		},
		"POST /api/collections/delete": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const collection = collectionOf(typeof body.key === "string" ? body.key : "");
			// A running notebook of the collection is stopped first.
			marimo.stopFolder(collectionNotebookFolder(collection));
			return json(res, 200, { ok: deleteCollection(root, collection.id) });
		},
	};
	return { routes };
}

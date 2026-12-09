/* Routes: library, PDF folders, uploads, indexes, one paper's facts. */
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { addPdfFolder, configPath, lastDownloadDir, llmConfig, outerFolders, pdfFolders, removePdfFolder } from "../../config.ts";
import { chatPool } from "../../synthesis.ts";
import { libraryFiles } from "../../corpus.ts";
import { pdfBase } from "../../library.ts";
import { notedBases } from "../../notes.ts";
import { listLibrary, stageOf } from "../files.ts";
import { revealFolder } from "../open.ts";
import { notebookBases } from "../../notebook.ts";
import { ensurePaperDir, findPaperDir, storePlaces, workHome } from "../../store.ts";
import { HttpError, countPdfs, each, json, readBody, readRawBody, type Routes, type ServerCore } from "../parts/core.ts";
import type { LibraryPart } from "../parts/library.ts";
import type { WorkFoldersPart } from "../parts/workfolders.ts";

/** Largest PDF accepted by drag and drop. */
const UPLOAD_LIMIT = 200_000_000;

/** The library routes of one server. */
export function libraryRoutes(core: ServerCore, lib: LibraryPart, work: WorkFoldersPart) {
	const { blockCacheFile, cwd, deps, historyRoot, pdfHref, provider, root, startJob } = core;
	const { healFolders, importPdf, indexDir, indexer, kickIndex, paperFacts, readsIndexes, relinkFolder, requireEmbedding, withCopies } = lib;
	const { notePaper, paperTextIn } = work;
	const pickedFiles = new Set<string>();
	let lastPickDir = "";

	const routes: Routes = {
		"GET /api/paper": async ({ res, url }) => {
			const base = url.searchParams.get("base") ?? "";
			const paper = listLibrary(root, cwd, deps.matchLibrary(root)).papers.find((entry) => entry.base === base);
			if (!paper) throw new HttpError(404, "this PDF is not in the library");
			const doi = paper.doi || (paper.arxiv_id ? `10.48550/arxiv.${paper.arxiv_id}` : "");
			const { openalex, checked, error } = await paperFacts(doi);
			return json(res, 200, { paper: { ...paper, pdfUrl: pdfHref(paper.file) }, openalex, checked, error, embeddingModel: llmConfig().embedModel });
		},
		// Copy a library PDF into its paper's folder (the user's choice per
		// paper: the folder is then complete for an AI tool or to pass on).
		...each(["GET /api/paper/pdf-copy", "POST /api/paper/pdf-copy"], async ({ req, res, url, path, method }) => {
			const base = method === "GET" ? url.searchParams.get("base") ?? "" : String(((await readBody(req)) as Record<string, unknown>).base ?? "");
			const { paper } = notePaper(base);
			const name = `${basename(paper.file ?? `${paper.base}.pdf`)}`;
			if (method === "GET") {
				const dir = findPaperDir(root, paper);
				return json(res, 200, { copied: Boolean(dir && existsSync(join(storePlaces(root).papers, dir, name))) });
			}
			if (!paper.file || !existsSync(paper.file)) throw new HttpError(404, "the PDF file was not found");
			const folder = join(storePlaces(root).papers, ensurePaperDir(root, paper));
			const target = join(folder, name);
			const had = existsSync(target);
			if (!had) writeFileSync(target, readFileSync(paper.file));
			paperTextIn(folder, paper.base);
			return json(res, 200, { copied: true, already: had, path: target, folder });
		}),
		"GET /api/library": async ({ res }) => {
			const folderState = healFolders();
			const library = listLibrary(root, cwd, deps.matchLibrary(root));
			return json(res, 200, {
				missingFolders: folderState.missing,
				renamedFolders: folderState.renamed,
				papers: library.papers.map((paper) => ({ ...paper, pdfUrl: pdfHref(paper.file) })),
				dirs: library.dirs,
				copies: library.copies,
				folders: pdfFolders(),
				store: root,
				noted: withCopies(notedBases(root)),
				notebooks: withCopies(notebookBases(root)),
				embeddingModel: llmConfig().embedModel,
				indexing: indexer.snapshot(),
			});
		},

		/* ---- synthesis ---- */
		"POST /api/index": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const force = body.reindex === true;
			const job = startJob("index", force ? "re-index the library" : "index the library", async ({ signal, log }) => {
				await requireEmbedding(signal);
				const match = await deps.ensureLibrary(root, log, signal);
				const pool = chatPool(match);
				if (!pool.length) throw new Error("no PDFs in the library -- download papers first (2 Selection) or start pi in the folder holding the PDFs");
				const wiring = provider.wiring();
				const cfg = llmConfig();
				const outcome = await deps.ensureIndexed(pool, storePlaces(root).index, cfg.embedModel, (texts, s) => wiring.backend.embed(texts, s), { force, onProgress: log, signal });
				for (const failure of outcome.failures) log(`excluded: ${failure.file} -- ${failure.reason}`);
				log(`index ready: ${outcome.indexed} paper${outcome.indexed === 1 ? "" : "s"} (${cfg.embedModel})`);
				return outcome;
			});
			return json(res, 202, { job });
		},
		// Show a data folder in the file manager: one of the three stage
		// folders (the folder button of a file card) or the data root itself
		// (the folder icon in the rail). Nothing else.
		// Look for new or changed PDFs in the library folders and index
		// them (Settings button, opening the library or a folder).
		"POST /api/indexes/update": async ({ res }) => {
			kickIndex();
			return json(res, 200, { indexing: indexer.snapshot() });
		},
		// Delete every index file; the PDFs stay and the background pass
		// builds the indexes again. Refused while a chat, report or index
		// job reads them.
		"POST /api/indexes/clear": async ({ res }) => {
			if (readsIndexes()) throw new HttpError(409, "a chat, report or indexing job is running -- try again when it has finished");
			indexer.stop();
			await indexer.idle();
			let deleted = 0;
			for (const name of existsSync(indexDir) ? readdirSync(indexDir) : []) {
				if (!name.endsWith(".json")) continue;
				rmSync(join(indexDir, name), { force: true });
				deleted++;
			}
			kickIndex();
			return json(res, 200, { deleted });
		},
		"POST /api/reveal": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			// A known folder by path: one of the PDF folders (or a folder in
			// one of them, from the library tree) or the last download folder.
			if (typeof body.path === "string" && body.path.trim()) {
				const wantedPath = resolve(body.path.trim());
				const known = [...pdfFolders(), lastDownloadDir(), root, workHome(root), dirname(configPath()), historyRoot, dirname(blockCacheFile)].filter(Boolean);
				if (!isAbsolute(body.path.trim()) || !known.some((folder) => wantedPath === folder || wantedPath.startsWith(`${folder}/`) || wantedPath.startsWith(`${folder}\\`))) throw new HttpError(400, "not one of your folders");
				if (!existsSync(wantedPath)) throw new HttpError(404, `${wantedPath} does not exist`);
				revealFolder(wantedPath);
				return json(res, 200, { opened: wantedPath });
			}
			const wanted = typeof body.stage === "string" ? body.stage.replace(/\/$/, "") : "";
			const stage = wanted === "root" ? "" : stageOf(wanted);
			if (stage === null) throw new HttpError(400, "unknown folder");
			const folder = stage ? join(root, stage) : root;
			if (!existsSync(folder)) throw new HttpError(404, `${stage}/ does not exist yet`);
			revealFolder(folder);
			return json(res, 200, { opened: folder });
		},

		/* ---- drag and drop: a PDF from the user's desktop into the inbox ---- */
		"POST /api/library/upload": async ({ req, res, url }) => {
			const bytes = await readRawBody(req, UPLOAD_LIMIT);
			const added = importPdf(bytes, url.searchParams.get("name") ?? "");
			kickIndex();
			return json(res, 200, added);
		},
		/* ---- the upload button: the system's file window, then the folder question ---- */
		"POST /api/library/pick-files": async ({ res, path }) => {
			const start = lastPickDir || pdfFolders()[0] || lastDownloadDir() || "";
			let chosen: string[];
			try {
				chosen = await deps.pickFiles("Add PDFs to the library", start);
			} catch (error) {
				throw new HttpError(501, error instanceof Error ? error.message : String(error));
			}
			const files = chosen.map((path) => resolve(path)).filter((path) => /\.pdf$/i.test(path) && existsSync(path));
			if (!files.length) return json(res, 200, { files: [] });
			for (const file of files) pickedFiles.add(file);
			const folder = dirname(files[0]);
			lastPickDir = folder;
			const inLibrary = new Set(libraryFiles(root, { cwd }).files.map((file) => resolve(file)));
			return json(res, 200, {
				files: files.map((file) => ({ path: file, base: pdfBase(file), inLibrary: inLibrary.has(file) })),
				// The folder question only when all files share one folder that
				// the library does not read yet.
				folder: files.every((file) => dirname(file) === folder) && !files.every((file) => inLibrary.has(file)) ? folder : null,
				folderPdfs: countPdfs(folder),
			});
		},
		"POST /api/library/import": async ({ req, res, path }) => {
			// Only files the user just chose in the file window are copied.
			const body = (await readBody(req)) as Record<string, unknown>;
			const wanted = Array.isArray(body.files) ? body.files.filter((path): path is string => typeof path === "string").map((path) => resolve(path)) : [];
			const added: Array<{ base: string; file: string; existing?: boolean }> = [];
			for (const file of wanted) {
				if (!pickedFiles.has(file)) throw new HttpError(400, `${file} was not chosen in the file window`);
				added.push(importPdf(readFileSync(file), basename(file)));
			}
			kickIndex();
			return json(res, 200, { added });
		},

		/* ---- folders: the user's PDF folders and the folder window ---- */
		"GET /api/folders": async ({ res }) => {
			const folderState = healFolders();
			return json(res, 200, { missingFolders: folderState.missing, renamedFolders: folderState.renamed, pdfFolders: outerFolders(pdfFolders()), lastDownloadDir: lastDownloadDir(), store: root, workHome: workHome(root), workMoved: workHome(root) !== root, canPick: deps.canPickFolder() });
		},
		"POST /api/folders/pick": async ({ req, res, path }) => {
			// The window opens on this machine and waits for the user.
			const body = (await readBody(req)) as Record<string, unknown>;
			const title = body.purpose === "download" ? "Where should the PDFs go?" : body.purpose === "work" ? "Where should papers and collections be kept?" : "Choose a folder with PDFs";
			const start = typeof body.start === "string" && body.start.trim() ? body.start.trim() : lastDownloadDir() || pdfFolders()[0] || "";
			try {
				return json(res, 200, { path: await deps.pickFolder(title, start) });
			} catch (error) {
				throw new HttpError(501, error instanceof Error ? error.message : String(error));
			}
		},
		// A missing PDF folder pointed at its new place by the user.
		"POST /api/folders/relink": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const from = typeof body.from === "string" ? body.from.trim() : "";
			const to = typeof body.to === "string" ? body.to.trim() : "";
			if (!pdfFolders().includes(from)) throw new HttpError(400, "not one of your PDF folders");
			if (!to || !isAbsolute(to)) throw new HttpError(400, "give the full path of a folder");
			let isDir = false;
			try { isDir = statSync(to).isDirectory(); } catch { /* missing */ }
			if (!isDir) throw new HttpError(400, `${to} is not a folder`);
			relinkFolder(from, resolve(to));
			return json(res, 200, { pdfFolders: pdfFolders() });
		},
		...each(["POST /api/folders/add", "POST /api/folders/remove"], async ({ req, res, route }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const path = typeof body.path === "string" ? body.path.trim() : "";
			if (!path || !isAbsolute(path)) throw new HttpError(400, "give the full path of a folder");
			if (route === "POST /api/folders/add") {
				let isDir = false;
				try { isDir = statSync(path).isDirectory(); } catch { /* missing */ }
				if (!isDir) throw new HttpError(400, `${path} is not a folder`);
				const folders = addPdfFolder(path);
				kickIndex();
				return json(res, 200, { pdfFolders: folders });
			}
			return json(res, 200, { pdfFolders: removePdfFolder(path) });
		}),
	};
	return { routes };
}

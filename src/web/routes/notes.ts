/* Routes: notes of a paper or a collection, images, proofreading, the
   content check, export. */
import { join } from "node:path";
import { llmConfig } from "../../config.ts";
import { chatPool } from "../../synthesis.ts";
import { type PaperIndex, realCorpusDeps } from "../../corpus.ts";
import { type NoteBackground, NOTE_BACKGROUNDS } from "../../notemd.ts";
import { CHECK_MAX_CHARS, CHECK_TIMEOUT_MS, runCheck } from "../contentcheck.ts";
import { checkCorrection, PROOFREAD_MAX_CHARS, PROOFREAD_TIMEOUT_MS, type ProofreadMode, proofreadPrompt, systemFor } from "../proofread.ts";
import { NOTE_IMAGE_MAX_BYTES, NOTE_MAX_BYTES, exportNoteIn, notedBases, readNoteIn, saveNoteImageIn, writeNoteIn } from "../../notes.ts";
import { HttpError, each, errorMessage, json, readBody, readRawBody, type Routes, type ServerCore } from "../parts/core.ts";
import type { LibraryPart } from "../parts/library.ts";
import type { WorkFoldersPart } from "../parts/workfolders.ts";

/** The notes routes of one server. */
export function notesRoutes(core: ServerCore, lib: LibraryPart, work: WorkFoldersPart) {
	const { deps, options, provider, root } = core;
	const { indexDir, withCopies } = lib;
	const { collectionOf, deleteNoteEntry, deleteNotebookEntry, noteEntries, noteHome, notePaper } = work;

	const routes: Routes = {
		/* ---- paper notes (one per library paper; notes.ts) ---- */
		// "base" is a library paper's base, or "@<id>" for a collection's note.
		"GET /api/notes": async ({ res, url }) => {
			const key = url.searchParams.get("base") ?? "";
			const home = noteHome(key);
			return json(res, 200, { base: key, dir: home.dir, folder: home.folder, note: readNoteIn(home) });
		},
		"PUT /api/notes": async ({ req, res }) => {
			const body = (await readBody(req, NOTE_MAX_BYTES + 10_000)) as Record<string, unknown>;
			const home = noteHome(typeof body.base === "string" ? body.base : "");
			if (typeof body.markdown !== "string") throw new HttpError(400, "markdown missing");
			const background = NOTE_BACKGROUNDS.includes(body.background as NoteBackground) ? body.background as NoteBackground : "blank";
			return json(res, 200, writeNoteIn(home, body.markdown, background));
		},
		"POST /api/notes/image": async ({ req, res, url }) => {
			const home = noteHome(url.searchParams.get("base") ?? "");
			const page = Number(url.searchParams.get("page"));
			const bytes = await readRawBody(req, NOTE_IMAGE_MAX_BYTES);
			try {
				return json(res, 200, saveNoteImageIn(home, bytes, Number.isInteger(page) && page > 0 ? page : null));
			} catch (error) {
				throw new HttpError(400, errorMessage(error));
			}
		},
		"GET /api/notes/list": async ({ res }) => json(res, 200, { bases: withCopies(notedBases(root)) }),
		/* ---- notes and notebooks in the History (list, delete one, delete all) ---- */
		"GET /api/notes/entries": async ({ res }) => json(res, 200, { entries: noteEntries() }),
		...each(["POST /api/notes/delete", "POST /api/notebook/delete"], async ({ req, res, route }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const key = typeof body.key === "string" ? body.key : "";
			const deleted = route === "POST /api/notes/delete" ? deleteNoteEntry(key) : deleteNotebookEntry(key);
			if (!deleted) throw new HttpError(404, "nothing to delete under this name");
			return json(res, 200, { deleted });
		}),
		"POST /api/notes/clear": async ({ res }) => {
			let deleted = 0;
			for (const entry of noteEntries()) if (deleteNoteEntry(entry.key)) deleted++;
			return json(res, 200, { deleted });
		},
		// AI corrector: a piece of the user's own note text, corrected by
		// the model (thinking off); proofread.ts accepts only corrections.
		"POST /api/notes/proofread": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const text = typeof body.text === "string" ? body.text : "";
			if (!text.trim()) throw new HttpError(400, "no text");
			if (text.length > PROOFREAD_MAX_CHARS) throw new HttpError(413, `select at most ${PROOFREAD_MAX_CHARS} characters`);
			if (options.demo || !provider.hasModel()) throw new HttpError(409, "the AI corrector needs a model (Settings)");
			const mode: ProofreadMode = body.mode === "wording" ? "wording" : "spelling";
			let raw: string;
			try {
				raw = await provider.generate({ system: systemFor(mode), user: proofreadPrompt(text, mode), maxTokens: Math.ceil(text.length / (mode === "wording" ? 1.5 : 2)) + 200, temperature: mode === "wording" ? 0.3 : 0, noThinking: true, signal: AbortSignal.timeout(PROOFREAD_TIMEOUT_MS) });
			} catch (error) {
				throw new HttpError(502, `the model did not answer: ${errorMessage(error)}`);
			}
			return json(res, 200, checkCorrection(text, raw, mode));
		},
		// Content check: one statement of a note against the note's paper(s);
		// contentcheck.ts decides what of the model's verdict is shown.
		"POST /api/notes/check": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const text = typeof body.text === "string" ? body.text.trim() : "";
			if (!text) throw new HttpError(400, "no text");
			if (text.length > CHECK_MAX_CHARS) throw new HttpError(413, `a statement has at most ${CHECK_MAX_CHARS} characters`);
			if (options.demo || !provider.hasModel()) throw new HttpError(409, "the content check needs a model (Settings)");
			const key = typeof body.base === "string" ? body.base : "";
			const bases = key.startsWith("@") ? collectionOf(key).papers.map((member) => member.base) : [notePaper(key).paper.base];
			const signal = AbortSignal.timeout(CHECK_TIMEOUT_MS);
			const wiring = provider.wiring();
			const embed = (texts: string[], s?: AbortSignal): Promise<number[][]> => wiring.backend.embed(texts, s);
			try {
				const result = await runCheck(text, bases, {
					pool: async (s) => chatPool(await deps.ensureLibrary(root, () => {}, s)),
					indexes: async (papers, s) => {
						await deps.ensureIndexed(papers, indexDir, llmConfig().embedModel, embed, { onProgress: () => {}, signal: s ?? signal });
						return papers.map((paper) => realCorpusDeps(embed).loadIndex(join(indexDir, `${paper.base}.json`))).filter((index): index is PaperIndex => Boolean(index));
					},
					embed,
					generate: (system, user, s) => provider.generate({ system, user, maxTokens: 260, temperature: 0, noThinking: true, signal: s }),
				}, signal);
				return json(res, 200, result);
			} catch (error) {
				throw new HttpError(502, `the check did not finish: ${errorMessage(error)}`);
			}
		},
		// A note as one file (images inside): ?format=md|html; &inline=1
		// shows the page instead of a download (the print view).
		"GET /api/notes/export": async ({ res, url }) => {
			const home = noteHome(url.searchParams.get("base") ?? "");
			const format = url.searchParams.get("format") === "md" ? "md" : "html";
			const file = exportNoteIn(home, format);
			if (!file) throw new HttpError(404, "this paper has no note yet");
			const disposition = url.searchParams.get("inline") === "1" ? "inline" : "attachment";
			res.writeHead(200, { "content-type": file.type, "cache-control": "no-store", "content-disposition": `${disposition}; filename="${file.name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'")}"; filename*=UTF-8''${encodeURIComponent(file.name)}` });
			res.end(file.body);
			return;
		},
	};
	return { routes };
}

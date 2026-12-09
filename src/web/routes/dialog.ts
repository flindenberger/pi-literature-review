/* Routes: page state, live events, jobs, the dialog and its history. */
import { clearBlockCache } from "../blockcache.ts";
import { clearConversationsIn, deleteConversationIn, loadConversationIn } from "../history.ts";
import { isAskSource } from "../beyond.ts";
import { parseSearchOptions, parseChatOptions, type PeriodPreset } from "../dialog.ts";
import { listLibrary } from "../files.ts";
import { openSse } from "../sse.ts";
import { HttpError, json, paperLabel, paperShortLabel, readBody, type Routes, type ServerCore } from "../parts/core.ts";
import type { WorkFoldersPart } from "../parts/workfolders.ts";
import type { JobStartsPart } from "../parts/jobstarts.ts";
import type { ConversationPart } from "../parts/conversation.ts";
import type { StatusPart } from "../parts/status.ts";

/** The dialog routes of one server. */
export function dialogRoutes(core: ServerCore, work: WorkFoldersPart, starts: JobStartsPart, talk: ConversationPart, status: StatusPart) {
	const { blockCacheFile, connections, cwd, deps, jobs, root, token } = core;
	const { chatDirs } = work;
	const { searchAgainFilters } = starts;
	const { applyDialog, broadcastDialog, broadcastHistory, dialogView, historyView, labelOnePaper, parkCurrent, parked, persistCurrent, startFresh, stopJobOf } = talk;
	const { state } = status;

	const routes: Routes = {
		"GET /api/state": async ({ res }) => json(res, 200, await state()),
		// The full address with the key, for opening the page in another
		// browser (only an authorized page can ask for it).
		"GET /api/address": async ({ res, url }) => json(res, 200, { url: `http://127.0.0.1:${core.port}/?token=${token}` }),
		"GET /api/events": async ({ req, res }) => {
			const connection = openSse(res);
			connections.add(connection);
			const snapshot = jobs.snapshot();
			connection.send("snapshot", snapshot);
			connection.send("dialog", dialogView());
			req.on("close", () => {
				connections.delete(connection);
				connection.close();
			});
			return;
		},
		"GET /api/jobs": async ({ res }) => json(res, 200, jobs.snapshot()),
		"POST /api/jobs/cancel": async ({ res }) => json(res, 200, { cancelled: jobs.cancel() }),

		/* ---- the chat dialog ---- */
		"GET /api/dialog": async ({ res }) => json(res, 200, dialogView()),
		"POST /api/dialog/answer": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			if (talk.dialog.activeJob) throw new HttpError(409, "this conversation's job is still running -- wait for it or stop it");
			const strings = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined);
			const options = parseSearchOptions(body.options);
			const chat = parseChatOptions(body.chat);
			applyDialog({
				kind: "answer",
				text: typeof body.text === "string" ? body.text : undefined,
				chip: typeof body.chip === "string" ? body.chip : undefined,
				ids: strings(body.ids),
				blocks: strings(body.blocks),
				toggles: strings(body.toggles),
				ask: body.ask === true,
				...(isAskSource(body.source) ? { source: body.source } : {}),
				...(body.again === true ? { again: true } : {}),
				...(typeof body.code === "boolean" ? { code: body.code } : {}),
				...(typeof body.synonyms === "boolean" ? { synonyms: body.synonyms } : {}),
				...(typeof body.period === "string" && ["5y", "10y", "20y", "all"].includes(body.period) ? { period: body.period as PeriodPreset } : {}),
				...(options ? { options } : {}),
				...(chat ? { chat } : {}),
				...(typeof body.folder === "string" && body.folder.trim() ? { folder: body.folder.trim() } : {}),
				...(body.direction === "both" || body.direction === "back" || body.direction === "forward" ? { direction: body.direction } : {}),
				filters: searchAgainFilters(body.filters),
			});
			return json(res, 200, dialogView());
		},
		"POST /api/dialog/restart": async ({ res }) => {
			stopJobOf(talk.dialog);
			applyDialog({ kind: "restart" });
			return json(res, 200, dialogView());
		},
		// "+ New search" / "+ New paper chat": the current conversation stays
		// saved, an empty one starts, optionally straight at that stage.
		"POST /api/dialog/new": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			// A running job or model call keeps going in the parked conversation.
			parkCurrent();
			const scope = Array.isArray(body.scope) ? body.scope.filter((base): base is string => typeof base === "string" && base.length > 0 && base.length < 300).slice(0, 50) : undefined;
			// One PDF: the question names it from its metadata (title, first
			// author, year), never from a model.
			let about: string | undefined;
			let label: string | undefined;
			if (body.start === "synthesis" && scope && scope.length === 1) {
				const paper = listLibrary(root, cwd, deps.matchLibrary(root)).papers.find((entry) => entry.base === scope[0]);
				if (paper) {
					about = paperLabel(paper);
					label = paperShortLabel(paper) ?? undefined;
				}
			}
			startFresh(body.start === "search" || body.start === "synthesis" ? body.start : undefined, body.start === "synthesis" ? scope : undefined, about, label);
			return json(res, 200, dialogView());
		},
		"GET /api/history": async ({ res }) => json(res, 200, historyView()),
		// Continue a saved conversation; the current one stays saved.
		"POST /api/history/open": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const id = typeof body.id === "string" ? body.id : "";
			if (id === talk.currentId) return json(res, 200, { ...dialogView(), otherRoot: null });
			// A parked conversation comes back from memory (its newest state,
			// job still running); any other one from its file.
			const live = parked.get(id);
			const entry = live ? null : loadConversationIn(chatDirs(), id);
			if (!live && !entry) throw new HttpError(404, "no such conversation");
			parkCurrent();
			if (live) {
				parked.delete(id);
				talk.dialog = live.dialog;
				starts.chatSession = live.chatSession;
				talk.dialogStarted = live.started;
				talk.dialogComputed = live.computed;
			} else if (entry) {
				talk.dialog = entry.dialog;
				starts.chatSession = entry.chatSession;
				talk.dialogStarted = entry.started;
				talk.dialogComputed = entry.computed ?? null;
			}
			talk.currentId = id;
			// An older one-PDF chat whose paper is known by now gets its name.
			if (labelOnePaper(talk.dialog) !== talk.dialog) persistCurrent();
			broadcastDialog();
			broadcastHistory();
			return json(res, 200, { ...dialogView(), otherRoot: entry && entry.root !== root ? entry.root : null });
		},
		// Delete one conversation file; deleting the current one starts an empty conversation.
		"POST /api/history/delete": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const id = typeof body.id === "string" ? body.id : "";
			if (id === talk.currentId) stopJobOf(talk.dialog);
			const gone = parked.get(id);
			if (gone) { stopJobOf(gone.dialog); parked.delete(id); }
			const deleted = deleteConversationIn(chatDirs(), id);
			if (id === talk.currentId) startFresh();
			return json(res, 200, { deleted, dialog: dialogView() });
		},
		"POST /api/blocks/clear": async ({ res }) => {
			return json(res, 200, { deleted: clearBlockCache(blockCacheFile) });
		},
		"POST /api/history/clear": async ({ res }) => {
			// Every conversation goes, so every job of a conversation stops.
			stopJobOf(talk.dialog);
			for (const entry of parked.values()) stopJobOf(entry.dialog);
			parked.clear();
			const deleted = clearConversationsIn(chatDirs());
			startFresh();
			return json(res, 200, { deleted, dialog: dialogView() });
		},
	};
	return { routes };
}

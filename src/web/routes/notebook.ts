/* Routes: coding notebooks (marimo) and the relay between marimo's chat
   and the model. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { revealFolder } from "../open.ts";
import { checkTools, openTerminal, uvPython } from "../marimo.ts";
import { modelsList, relayChat, relayModelNames, sendRelayError, type RelayEnd } from "../nbrelay.ts";
import { appendRelayLog, relayLogLine, relayLogPath } from "../relaylog.ts";
import { afterReply, type ContextState, contextParts, firstQuestion, freshState, messageChars, trimForContext } from "../nbcontext.ts";
import { AGENTS_FILE, METHODS_FILE, PROGRESS_FILE, progressTemplate, AGENTS_PARTS, chosenPackages, isNotebookName, listNotebooks, nextNotebookName, PACKAGE_CHOICES, readLlmContext, setupNames, starterNotebookOf, withHeadMarkdown } from "../../notebook.ts";
import { notebookSandbox, notebookThinking } from "../../config.ts";
import { HttpError, each, errorMessage, json, readBody, type RouteCall, type Routes, type ServerCore } from "../parts/core.ts";
import type { WorkFoldersPart } from "../parts/workfolders.ts";
import type { StatusPart } from "../parts/status.ts";
import type { NotebooksPart } from "../parts/notebooks.ts";

/** The notebook routes of one server. */
export function notebookRoutes(core: ServerCore, work: WorkFoldersPart, status: StatusPart, notebooks: NotebooksPart) {
	const { marimo, options, provider, root } = core;
	const { deleteNotebookEntry, notebookEntries } = work;
	const { notebookLlmStatus } = status;
	const { agentsParts, agentsText, contextStates, contextView, methodsFor, notebookFileOf, notebookSubject, notebookUnavailable, notebookWindow, outlineOf, saveSubjectContext, windowOf, writeMethodsFile } = notebooks;

	// The notebook relay: marimo's chat reaches the model here, with the
	// per-process key in the path (marimo has no cookie of ours).
	const relay = async ({ req, res, path, method }: RouteCall): Promise<void> => {
		const [key, version, ...rest] = path.slice("/nb-llm/".length).split("/");
		const session = key ? marimo.byKey(key) : undefined;
		if (!session || version !== "v1") return sendRelayError(res, 401, "unknown notebook key");
		const endpoint = rest.join("/");
		if (!provider.notebookTarget) return sendRelayError(res, 409, "no notebook model");
		let target;
		try {
			target = await provider.notebookTarget();
		} catch (error) {
			return sendRelayError(res, 409, errorMessage(error));
		}
		if (method === "GET" && endpoint === "models") return json(res, 200, modelsList(relayModelNames()));
		if (method === "POST" && endpoint === "chat/completions") {
			const body = (await readBody(req, 30_000_000)) as Record<string, unknown>;
			const abort = new AbortController();
			res.on("close", () => abort.abort());
			let extra = "";
			try {
				extra = await methodsFor(session.folder);
			} catch {
				// the paper left the library or its PDF is unreadable: chat without the sections
			}
			const window = await windowOf(target);
			const states = contextStates.get(key) ?? new Map<string, ContextState & { at: number }>();
			contextStates.set(key, states);
			let chat = "";
			let sentChars = 0;
			let estimate = 0;
			// marimo's tools travel with every request (shapeRequest keeps them).
			const toolsChars = target.kind === "openai" && Array.isArray(body.tools) ? JSON.stringify(body.tools).length : 0;
			const prepare = (messages: Array<Record<string, unknown>>) => {
				chat = firstQuestion(messages);
				const before = states.get(chat);
				const result = trimForContext(messages, before ? { ...before, window } : freshState(chat, window), toolsChars);
				const parts = contextParts(result.messages, extra ? extra.length + 2 : 0, toolsChars);
				// Shown at once as an estimate; the server's count replaces it after the answer.
				states.set(chat, { ...result.state, used: result.estimate, cached: null, parts, at: Date.now() });
				while (states.size > 20) states.delete(states.keys().next().value!);
				sentChars = messageChars(result.messages) + toolsChars;
				estimate = result.estimate;
				if (result.overflow) return { messages: result.messages, error: `This chat no longer fits into the model's context (${window} tokens), even shortened. Start a new chat in marimo.` };
				return { messages: result.messages };
			};
			const onReply = (reply: { promptTokens: number | null; finish: string | null; counts: { cachedTokens: number | null } }) => {
				const state = states.get(chat);
				if (state) states.set(chat, { ...afterReply(state, sentChars, reply.promptTokens, reply.finish, estimate, reply.counts.cachedTokens), at: Date.now() });
			};
			const logFile = relayLogPath(root);
			const notebook = relative(root, session.folder) || session.folder;
			const onEnd = (end: RelayEnd) => appendRelayLog(logFile, relayLogLine(new Date(), notebook, target.label, end));
			return relayChat(body, target, res, abort.signal, { extra, thinking: notebookThinking(), prepare, onReply, onEnd });
		}
		return sendRelayError(res, 404, "not supported by the notebook relay");
	};

	const routes: Routes = {
		"GET /api/notebook/entries": async ({ res }) => json(res, 200, { entries: notebookEntries() }),
		"POST /api/notebook/clear": async ({ res }) => {
			let deleted = 0;
			for (const entry of notebookEntries()) if (deleteNotebookEntry(entry.key)) deleted++;
			return json(res, 200, { deleted });
		},
		/* ---- paper notebooks (marimo; notebook.ts, marimo.ts, nbrelay.ts) ---- */
		// "base" is a library paper's base, or "@<id>" for a collection.
		"GET /api/notebook": async ({ res, url }) => {
			const subject = notebookSubject(url.searchParams.get("base") ?? "");
			const folder = subject.folder;
			const tools = options.demo ? { uv: null, sandbox: false, platform: process.platform } : await checkTools();
			const running = folder ? marimo.running(folder) : [];
			return json(res, 200, {
				base: subject.key,
				folder,
				notebooks: folder ? listNotebooks(folder).map((file) => ({ ...file, running: running.includes(file.name) })) : [],
				agents: folder ? existsSync(join(folder, AGENTS_FILE)) : false,
				llm: folder ? readLlmContext(folder) : null,
				stem: subject.stem,
				...(subject.collection ? { collection: { name: subject.collection.name, papers: subject.papers.map((paper) => paper.base) } } : {}),
				tools,
				sandbox: notebookSandbox(),
				thinking: notebookThinking(),
				window: await notebookWindow(),
				packages: PACKAGE_CHOICES.map(({ id, preset }) => ({ id, preset })),
				agentsParts: AGENTS_PARTS,
				demo: Boolean(options.demo),
			});
		},
		// The model behind marimo's "LLM" entries, for the dot in the
		// notebook head.
		"GET /api/notebook/llm": async ({ res }) => json(res, 200, await notebookLlmStatus()),
		// The outline of the subject's paper (&paper=<base> picks one paper of a collection).
		"GET /api/notebook/outline": async ({ res, url }) => {
			notebookUnavailable();
			const subject = notebookSubject(url.searchParams.get("base") ?? "");
			const wanted = url.searchParams.get("paper");
			const paper = wanted ? subject.papers.find((entry) => entry.base === wanted) : subject.papers[0];
			if (!paper) throw new HttpError(404, "this paper is not part of the collection");
			try {
				const outline = await outlineOf(paper.pdf);
				return json(res, 200, { kind: outline.kind, sections: outline.sections.map(({ id, title, level, page, words, preselect }) => ({ id, title, level, page, words, preselect })) });
			} catch (error) {
				throw new HttpError(422, `could not read the PDF's text: ${errorMessage(error)}`);
			}
		},
		"POST /api/notebook/agents-preview": async ({ req, res }) => {
			notebookUnavailable();
			const body = (await readBody(req)) as Record<string, unknown>;
			const subject = notebookSubject(typeof body.base === "string" ? body.base : "");
			const name = (subject.folder ? listNotebooks(subject.folder)[0]?.name : undefined) ?? `${subject.stem}.py`;
			return json(res, 200, { text: await agentsText(subject, name, body.sections, agentsParts(body.parts)) });
		},
		"POST /api/notebook/create": async ({ req, res }) => {
			notebookUnavailable();
			const body = (await readBody(req)) as Record<string, unknown>;
			const subject = notebookSubject(typeof body.base === "string" ? body.base : "");
			const packages = chosenPackages(Array.isArray(body.packages) ? body.packages.filter((id): id is string => typeof id === "string") : []);
			notebooks.pythonMinor ??= uvPython();
			const head = await subject.head();
			const folder = subject.ensure();
			const name = nextNotebookName(folder, subject.stem);
			writeFileSync(join(folder, name), starterNotebookOf(head, packages, await notebooks.pythonMinor));
			await saveSubjectContext(subject, folder, body);
			const parts = agentsParts(body.agents);
			if (body.agents !== null && body.agents !== undefined && parts.length) {
				writeFileSync(join(folder, AGENTS_FILE), await agentsText(subject, name, body.sections, parts));
				// The agent's memory file, started by code (the rules tell the agent to keep it).
				if (parts.includes("rules") && !existsSync(join(folder, PROGRESS_FILE))) writeFileSync(join(folder, PROGRESS_FILE), progressTemplate(name));
			}
			return json(res, 200, { folder, file: name });
		},
		"POST /api/notebook/open": async ({ req, res }) => {
			notebookUnavailable();
			const body = (await readBody(req)) as Record<string, unknown>;
			const { folder } = notebookSubject(typeof body.base === "string" ? body.base : "");
			const file = notebookFileOf(folder, body.file);
			const source = readFileSync(join(folder!, file), "utf8");
			const names = setupNames(PACKAGE_CHOICES.filter((choice) => source.includes(`    ${choice.importLine}\n`)));
			// Folders made before methods.md existed get it on their next start.
			if (!existsSync(join(folder!, METHODS_FILE))) await writeMethodsFile(folder!);
			try {
				return json(res, 200, await marimo.start(folder!, file, names));
			} catch (error) {
				throw new HttpError(409, errorMessage(error));
			}
		},
		"GET /api/notebook/status": async ({ res, url }) => {
			const { folder } = notebookSubject(url.searchParams.get("base") ?? "");
			const file = url.searchParams.get("file") ?? "";
			if (!folder || !isNotebookName(file)) return json(res, 200, { file, state: "stopped", url: null, sandboxed: false, error: null, log: [], context: null });
			return json(res, 200, { ...marimo.status(folder, file), context: contextView(marimo.keyOf(folder, file)) });
		},
		"POST /api/notebook/stop": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const { folder } = notebookSubject(typeof body.base === "string" ? body.base : "");
			if (folder && typeof body.file === "string" && isNotebookName(body.file)) marimo.stop(folder, body.file);
			return json(res, 200, { ok: true });
		},
		"POST /api/notebook/sections": async ({ req, res }) => {
			notebookUnavailable();
			const body = (await readBody(req)) as Record<string, unknown>;
			const subject = notebookSubject(typeof body.base === "string" ? body.base : "");
			if (!subject.folder) throw new HttpError(404, "no notebook folder yet");
			await saveSubjectContext(subject, subject.folder, body);
			return json(res, 200, { ok: true, llm: readLlmContext(subject.folder) });
		},
		// The details of the paper (or of every paper of a collection), as the
		// notepad inserts them, as a Markdown cell at the top of the notebook;
		// marimo (--watch) reloads the file.
		"POST /api/notebook/head": async ({ req, res }) => {
			notebookUnavailable();
			const body = (await readBody(req)) as Record<string, unknown>;
			const subject = notebookSubject(typeof body.base === "string" ? body.base : "");
			const file = notebookFileOf(subject.folder, body.file);
			const path = join(subject.folder!, file);
			const before = readFileSync(path, "utf8");
			const after = withHeadMarkdown(before, await subject.head());
			if (after !== before) writeFileSync(path, after);
			return json(res, 200, { ok: true, changed: after !== before });
		},
		...each(["POST /api/notebook/terminal", "POST /api/notebook/reveal"], async ({ req, res, route }) => {
			notebookUnavailable();
			const body = (await readBody(req)) as Record<string, unknown>;
			const subject = notebookSubject(typeof body.base === "string" ? body.base : "");
			const folder = subject.folder ?? (route === "POST /api/notebook/terminal" ? subject.ensure() : null);
			if (!folder) throw new HttpError(404, "no notebook folder yet");
			if (route === "POST /api/notebook/reveal") {
				revealFolder(folder);
				return json(res, 200, { ok: true });
			}
			if (!openTerminal(folder)) throw new HttpError(409, "no terminal program found on this computer");
			return json(res, 200, { ok: true, folder });
		}),
	};
	return { routes, relay };
}

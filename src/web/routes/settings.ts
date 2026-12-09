/* Routes: Settings and the model lists. */
import { dirname } from "node:path";
import { configPath, isPlausibleMailto, llmConfig, storedConfigView, THINKING_SETTINGS, type ThinkingSetting, updateStoredConfig } from "../../config.ts";
import { listServerModels } from "../../llm.ts";
import { blockCacheSize } from "../blockcache.ts";
import { listConversationsIn } from "../history.ts";
import { contactMailto } from "../../types.ts";
import { checkTools } from "../marimo.ts";
import { paperDirs, storePlaces, workHome } from "../../store.ts";
import { HttpError, json, readBody, type Routes, type ServerCore } from "../parts/core.ts";
import type { LibraryPart } from "../parts/library.ts";
import type { WorkFoldersPart } from "../parts/workfolders.ts";
import type { StatusPart } from "../parts/status.ts";

/** The settings routes of one server. */
export function settingsRoutes(core: ServerCore, lib: LibraryPart, work: WorkFoldersPart, status: StatusPart) {
	const { blockCacheFile, deps, historyRoot, options, provider, root, startJob } = core;
	const { indexUsage } = lib;
	const { chatDirs, noteEntries, notebookEntries } = work;
	const { modelRows } = status;

	const routes: Routes = {
		/* ---- settings ---- */
		"GET /api/settings": async ({ res, path }) => {
			return json(res, 200, { ...storedConfigView(), notebookTools: options.demo ? null : await checkTools(), path: configPath(), resolved: llmConfig(), models: await modelRows(), mailtoResolved: contactMailto(), embedState: lib.embedState, historyDir: historyRoot, blockCacheDir: dirname(blockCacheFile), configDir: dirname(configPath()), indexes: indexUsage(), conversations: listConversationsIn(chatDirs()).conversations.length, notes: noteEntries().length, notebooks: notebookEntries().length, notesDir: storePlaces(root).papers, notebooksDir: storePlaces(root).papers, workHome: workHome(root), workHomeMoved: workHome(root) !== root, papersCount: paperDirs(root).length, savedBlocks: blockCacheSize(blockCacheFile) });
		},
		// The models a server offers, for the Settings' model lists: the
		// address and dialect as the page shows them (unsaved edits too);
		// inside pi also pi's own models for the browser's LLM choice.
		"GET /api/models": async ({ res, url }) => {
			const base = (url.searchParams.get("base") ?? "").trim();
			const api = url.searchParams.get("api") === "openai" ? "openai" : "ollama";
			const valid = /^https?:\/\/[^\s]+$/i.test(base);
			// The other dialect as a second try (a dialect left at its default).
			let models = valid ? await listServerModels(base, api) : [];
			if (valid && !models.length) models = await listServerModels(base, api === "openai" ? "ollama" : "openai");
			return json(res, 200, { models, ...(url.searchParams.get("pi") === "1" && provider.choices ? { pi: provider.choices() } : {}) });
		},
		"POST /api/settings": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const patch: Parameters<typeof updateStoredConfig>[0] = {};
			if (typeof body.mailto === "string") {
				const mailto = body.mailto.trim();
				if (mailto && !isPlausibleMailto(mailto)) throw new HttpError(400, `"${mailto}" does not look like an email address`);
				patch.mailto = mailto || undefined;
			}
			if (typeof body.searxngUrl === "string") {
				const url = body.searxngUrl.trim().replace(/\/+$/, "");
				if (url && !/^https?:\/\/[^\s/]+/i.test(url)) throw new HttpError(400, `"${url}" is not a web address (http:// or https://)`);
				patch.searxngUrl = url || undefined;
			}
			if (typeof body.thinking === "string") {
				if (!(THINKING_SETTINGS as readonly string[]).includes(body.thinking)) throw new HttpError(400, `thinking must be one of ${THINKING_SETTINGS.join(", ")}`);
				patch.thinking = body.thinking === "off" ? undefined : body.thinking as ThinkingSetting;
			}
			if (typeof body.browserModel === "string") {
				const id = body.browserModel.trim();
				if (id && !(provider.choices?.() ?? []).some((choice) => choice.id === id)) throw new HttpError(400, `"${id}" is not a model pi offers`);
				patch.browserModel = id || undefined;
			}
			if (typeof body.notebookModel === "string") {
				const id = body.notebookModel.trim();
				if (id && provider.choices && !provider.choices().some((choice) => choice.id === id)) throw new HttpError(400, `"${id}" is not a model pi offers`);
				patch.notebookModel = id || undefined;
			}
			if (typeof body.notebookSandbox === "boolean") patch.notebookSandbox = body.notebookSandbox ? undefined : false;
			if (typeof body.notebookThinking === "string") {
				if (!(THINKING_SETTINGS as readonly string[]).includes(body.notebookThinking)) throw new HttpError(400, `notebookThinking must be one of ${THINKING_SETTINGS.join(", ")}`);
				patch.notebookThinking = body.notebookThinking === "low" ? undefined : body.notebookThinking as ThinkingSetting;
			}
			if (typeof body.generateThinking === "string") {
				if (!(THINKING_SETTINGS as readonly string[]).includes(body.generateThinking)) throw new HttpError(400, `generateThinking must be one of ${THINKING_SETTINGS.join(", ")}`);
				patch.generateThinking = body.generateThinking as ThinkingSetting;
			}
			if (Array.isArray(body.codeListTopics)) {
				const topics = body.codeListTopics.filter((t): t is string => typeof t === "string").map((t) => t.trim()).filter(Boolean);
				patch.codeListTopics = topics.length ? topics : undefined;
			}
			if (body.llm && typeof body.llm === "object") {
				const given = body.llm as Record<string, unknown>;
				const current = storedConfigView().llm;
				const llm: Record<string, unknown> = { ...current };
				for (const key of ["baseUrl", "api", "generateModel", "embedModel", "embedBaseUrl", "embedApi", "generateBaseUrl", "generateApi", "chatModel", "chatBaseUrl", "chatApi"]) {
					if (!(key in given)) continue;
					const value = typeof given[key] === "string" ? (given[key] as string).trim() : "";
					if (value) llm[key] = value;
					else delete llm[key];
				}
				// The api key has its own route (POST /api/settings/key); an
				// existing value survives every save of the other fields.
				const stored = (storedConfigView().keys.llmApiKey ? { apiKey: llmConfig().apiKey } : {});
				patch.llm = { ...llm, ...stored } as typeof patch.llm;
			}
			const written = updateStoredConfig(patch);
			lib.embedState = null;
			return json(res, 200, { written, ...storedConfigView(), resolved: llmConfig(), mailtoResolved: contactMailto() });
		},
		// One key at a time: the page sends a value (empty = remove) and only
		// ever reads back set / not set, never the key itself.
		"POST /api/settings/key": async ({ req, res }) => {
			const body = (await readBody(req)) as Record<string, unknown>;
			const value = typeof body.value === "string" ? body.value.trim() : "";
			if (/\s/.test(value)) throw new HttpError(400, "a key has no spaces");
			if (body.name === "s2ApiKey" || body.name === "openAlexApiKey" || body.name === "exaApiKey" || body.name === "githubToken") {
				updateStoredConfig({ [body.name]: value || undefined });
			} else if (body.name === "llmApiKey") {
				const llm: Record<string, unknown> = { ...storedConfigView().llm };
				if (value) llm.apiKey = value;
				updateStoredConfig({ llm: llm as Parameters<typeof updateStoredConfig>[0]["llm"] });
			} else {
				throw new HttpError(400, "unknown key");
			}
			return json(res, 200, { keys: storedConfigView().keys });
		},
		"POST /api/settings/pull-embed": async ({ res }) => {
			const job = startJob("pull", `fetch the embedding model ${llmConfig().embedModel}`, async ({ signal, log }) => {
				await deps.pullEmbedModel(log, signal);
				lib.embedState = await deps.checkEmbedModel(signal);
				return { embedState: lib.embedState };
			});
			return json(res, 202, { job });
		},
	};
	return { routes };
}

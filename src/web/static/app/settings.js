/* The Settings window: models, keys, folders, saved data. */
import { $, BASE, esc, get, post, state, toast } from "./core.js";
import { lineHtml, render } from "./conversation.js";
import { confirmBox } from "./results.js";
import { closeWorkOf, histKind, ICON_REVEAL, loadLibrary, loadState, loadWork, updateIndex } from "./rail.js";
import { closeNotes, notesModule, notesOpen } from "./notesview.js";
import { nb, nbOpen, syncNbLlm } from "./notebook.js";
import { addFolder, loadCollections, loadHistory } from "./library.js";

/* ---------------- settings ---------------- */
export function renderSettingsProgress() {
	const lines = [...state.lines.entries()].filter(([job]) => /^(check|pull)-/.test(job)).flatMap(([, list]) => list).slice(-60);
	$("progress-settings").innerHTML = lines.map(lineHtml).join("");
}
/** A status dot: green = a local server answers, red = it does not,
 * grey = remote or not checked. */
function setDot(id, reachable, title) {
	const dot = $(id);
	dot.className = `dot${reachable === false ? " bad" : reachable === null || reachable === undefined ? " idle" : ""}`;
	dot.title = title;
}
async function loadSettings() {
	let data;
	try { data = await get(BASE + "/api/settings"); } catch (error) { $("set-error").textContent = error.message; return; }
	state.settingsConversations = data.conversations || 0;
	loadFolders();
	state.settingsBlocks = data.savedBlocks || 0;
	$("set-blocks").textContent = String(data.savedBlocks || 0);
	$("set-history").textContent = String(data.conversations || 0);
	$("reveal-history").innerHTML = ICON_REVEAL;
	$("reveal-history").dataset.path = data.historyDir;
	const ix = data.indexes || { count: 0, bytes: 0 };
	state.settingsIndexes = ix.count;
	$("set-indexes").textContent = ix.count ? `${ix.count} · ${formatBytes(ix.bytes)}` : "0";
	$("reveal-indexes").innerHTML = ICON_REVEAL;
	$("reveal-indexes").dataset.path = ix.dir;
	$("reveal-indexes").hidden = !ix.count;
	$("btn-indexes-clear").disabled = !ix.count;
	state.settingsNotes = data.notes || 0;
	state.settingsNotebooks = data.notebooks || 0;
	for (const [kind, n, dir] of [["notes", data.notes || 0, data.notesDir], ["notebooks", data.notebooks || 0, data.notebooksDir]]) {
		$(`set-${kind}`).textContent = String(n);
		$(`reveal-${kind}`).innerHTML = ICON_REVEAL;
		$(`reveal-${kind}`).dataset.path = dir;
		$(`reveal-${kind}`).hidden = !n;
		$(`btn-${kind}-clear`).disabled = !n;
	}
	$("reveal-blocks").innerHTML = ICON_REVEAL;
	$("reveal-blocks").dataset.path = data.blockCacheDir;
	$("set-title").title = `Configuration file: ${data.path}`;
	const llm = data.llm || {};
	const models = data.models || {};
	const inPi = models.llm && models.llm.kind === "pi";
	const reach = (row, where) => row.reachable === false ? `not reachable at ${where}` : row.reachable ? `running at ${where}` : `${where} (not checked)`;
	// LLM: inside pi a choice among pi's models (the terminal keeps its
	// own), standalone a model at an address.
	$("set-browser-model").hidden = !inPi;
	$("llm-fields").hidden = inPi;
	state.settingsData = data;
	if (inPi) $("set-browser-model").innerHTML = `<option value="">Follow pi (/model)</option>${data.browserModel ? `<option value="${esc(data.browserModel)}" selected>${esc(data.browserModel)}</option>` : ""}`;
	loadModelLists(data, inPi);
	fillNotebookModels(data, inPi);
	const nbTools = data.notebookTools || {};
	$("row-nb-sandbox").hidden = nbTools.platform !== "linux";
	$("set-nb-sandbox").checked = data.notebookSandbox !== false;
	$("set-notebook-thinking").value = data.notebookThinking || "low";
	$("set-nb-sandbox").disabled = !nbTools.sandbox;
	$("row-nb-sandbox").title = nbTools.sandbox ? "" : "bubblewrap is not installed or not allowed on this system";
	$("set-chat-model").value = llm.chatModel || "";
	$("set-chat-model").placeholder = "same as Generation";
	$("set-chat-url").value = llm.chatBaseUrl || "";
	$("set-chat-url").placeholder = data.resolved.generateBaseUrl || data.resolved.baseUrl;
	if (models.notebook) {
		const nbm = models.notebook;
		setDot("dot-notebook", nbm.model ? (nbm.reachable === false ? false : true) : false, nbm.model ? `${nbm.model}${nbm.local ? (nbm.reachable === false ? ": the local server does not answer" : ", local") : ", online service"}${nbm.own ? "" : " (same as the Main LLM)"}` : (nbm.error || "no model"));
	}
	if (models.llm) setDot("dot-llm", models.llm.model ? models.llm.reachable : false, models.llm.model ? `${models.llm.model} ${models.llm.via}` : "no model");
	$("set-generate-model").value = llm.generateModel || "";
	$("set-generate-model").placeholder = inPi ? "same as LLM" : data.resolved.generateModel;
	$("set-generate-url").value = llm.generateBaseUrl || "";
	$("set-generate-url").placeholder = data.resolved.generateBaseUrl || data.resolved.baseUrl;
	if (models.generation) setDot("dot-generation", models.generation.reachable, models.generation.model ? `${models.generation.model}: ${reach(models.generation, models.generation.base)}` : "the Main LLM writes the synthesis");
	$("set-embed-model").value = llm.embedModel || "";
	$("set-embed-model").placeholder = data.resolved.embedModel;
	$("set-embed-url").value = llm.embedBaseUrl || "";
	$("set-embed-url").placeholder = data.resolved.embedBaseUrl || data.resolved.baseUrl;
	const embed = data.embedState;
	if (embed && embed.state === "missing") setDot("dot-embedding", false, `${embed.model} is not present at ${embed.baseUrl}: Fetch downloads it`);
	else if (embed && embed.state === "unreachable") setDot("dot-embedding", false, `${embed.baseUrl} unreachable: ${embed.error}`);
	else if (models.embedding) setDot("dot-embedding", models.embedding.reachable, `${models.embedding.model}: ${reach(models.embedding, models.embedding.base)}`);
	const ollama = (data.resolved.embedApi || data.resolved.api) === "ollama";
	$("btn-pull-embed").hidden = !ollama;
	$("btn-pull-embed").disabled = Boolean(state.job);
	$("set-api").value = llm.api || "";
	$("set-base-url").value = llm.baseUrl || "";
	$("set-base-url").placeholder = data.resolved.baseUrl;
	$("set-mailto").value = data.mailto || "";
	$("set-searxng").value = data.searxngUrl || "";
	$("set-mailto").placeholder = data.mailtoResolved && !data.mailto ? `${data.mailtoResolved} (environment)` : "asked at each download";
	$("set-thinking").value = data.thinking || "off";
	$("set-generate-thinking").value = data.generateThinking || data.thinking || "off";
	showThinkingNote();
	renderKeys(data.keys || {});
	renderSettingsProgress();
}
/** The optional keys as chips: a click opens one write-only field (the
 * page never sees a stored key, only whether it is set). */
const KEYS = [
	{ name: "openAlexApiKey", label: "OpenAlex", title: "Free API key: your own daily budget instead of the one shared by everyone on your network", signup: "https://openalex.org/settings/api-key" },
	{ name: "exaApiKey", label: "Exa", title: "API key of your own Exa account: turns on the web search for papers with code (the query text goes to Exa)", signup: "https://dashboard.exa.ai/api-keys" },
	{ name: "s2ApiKey", label: "Semantic Scholar", title: "Free API key: Semantic Scholar becomes the fourth search source", signup: "https://www.semanticscholar.org/product/api" },
	{ name: "githubToken", label: "GitHub", title: "Token: GitHub search 30 instead of 10 requests per minute for the code sources" },
	{ name: "llmApiKey", label: "LLM API", title: "Bearer token for a remote model API" },
];
function renderKeys(keys) {
	state.settingsKeys = keys;
	$("set-keys").innerHTML = KEYS.map((k) => `<button type="button" class="key ${keys[k.name] ? "on" : ""}" data-key="${k.name}" title="${esc(`${k.title} (${keys[k.name] ? "set, click to change" : "not set, click to add"})`)}">${k.label} ${keys[k.name] ? "✓" : "–"}</button>`).join("");
	$("key-edit").hidden = true;
}
async function saveKey(value) {
	try {
		const result = await post(BASE + "/api/settings/key", { name: $("key-edit").dataset.key, value });
		renderKeys(result.keys);
		toast(value ? "Key saved." : "Key removed.");
	} catch (error) { $("set-error").textContent = error.message; }
}
/** 102400 -> "100 kB", 107000000 -> "102 MB". */
function formatBytes(bytes) {
	if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
	if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
	return `${Math.max(1, Math.round(bytes / 1e3))} kB`;
}
/** The model lists of the Settings: what each server offers (and,
 * inside pi, pi's models for the browser's LLM). A list replaces the
 * text field; "Other ..." and an unreachable server keep typing. */
const PICKS = [
	{ pick: "pick-chat", back: "back-chat", input: "set-chat-model", url: "set-chat-url", empty: () => "Same as Generation", api: (r) => r.chatApi || r.generateApi || r.api, base: (r) => r.chatBaseUrl || r.generateBaseUrl || r.baseUrl },
	{ pick: "pick-generate", back: "back-generate", input: "set-generate-model", url: "set-generate-url", empty: (r, inPi) => (inPi ? "Same as LLM" : `Default (${r.generateModel})`), api: (r) => r.generateApi || r.api, base: (r) => r.generateBaseUrl || r.baseUrl },
	{ pick: "pick-embed", back: "back-embed", input: "set-embed-model", url: "set-embed-url", empty: (r) => `Default (${r.embedModel})`, api: (r) => r.embedApi || r.api, base: (r) => r.embedBaseUrl || r.baseUrl },
];
async function loadPick(spec, data, inPi) {
	const r = data.resolved;
	const base = $(spec.url).value.trim() || spec.base(r);
	let list = [];
	try { list = (await get(`${BASE}/api/models?base=${encodeURIComponent(base)}&api=${encodeURIComponent(spec.api(r))}`)).models || []; } catch { list = []; }
	const select = $(spec.pick);
	const input = $(spec.input);
	if (!list.length) { select.hidden = true; input.hidden = false; $(spec.back).hidden = true; return; }
	const value = input.value.trim();
	// Ollama names carry a tag: "bge-m3" is "bge-m3:latest".
	const match = !value ? "" : list.find((name) => name === value || name === `${value}:latest`) || null;
	const host = base.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
	const where = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:|\/|$)/i.test(base) ? `Local · ${host}` : `Remote · ${host} (data leaves this machine)`;
	select.innerHTML = `<option value="">${esc(spec.empty(r, inPi))}</option><optgroup label="${esc(where)}">${list.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join("")}</optgroup>${match === null ? `<option value="${esc(value)}">${esc(value)} (not found here)</option>` : ""}<option value="__other">Other ...</option>`;
	select.value = match === null ? value : match;
	select.hidden = false;
	input.hidden = true;
	$(spec.back).hidden = true;
}
/** The notebook's model: pi's models inside pi, else the models on the LLM's server. */
async function fillNotebookModels(data, inPi) {
	const select = $("set-notebook-model");
	const current = data.notebookModel || "";
	let body = "";
	let known = [];
	try {
		if (inPi) {
			const choices = (await get(BASE + "/api/models?pi=1")).pi || [];
			known = choices.map((choice) => choice.id);
			const option = (choice) => `<option value="${esc(choice.id)}">${esc(choice.label)}${choice.label === choice.id ? "" : ` (${esc(choice.id)})`}</option>`;
			const group = (label, list) => (list.length ? `<optgroup label="${label}">${list.map(option).join("")}</optgroup>` : "");
			body = group("Local", choices.filter((choice) => choice.local)) + group("Remote (data leaves this machine)", choices.filter((choice) => !choice.local));
		} else {
			const r = data.resolved || {};
			const base = r.chatBaseUrl || r.generateBaseUrl || r.baseUrl || "";
			const api = r.chatApi || r.generateApi || r.api || "ollama";
			known = (await get(`${BASE}/api/models?base=${encodeURIComponent(base)}&api=${encodeURIComponent(api)}`)).models || [];
			body = known.map((name) => `<option value="${esc(name)}">${esc(name)}</option>`).join("");
		}
	} catch { /* the list stays short; the saved choice still shows */ }
	const missing = current && !known.includes(current) ? `<option value="${esc(current)}">${esc(current)} (not found here)</option>` : "";
	select.innerHTML = `<option value="">Same as the Main LLM</option>${body}${missing}`;
	select.value = current;
}
async function loadModelLists(data, inPi) {
	const jobs = PICKS.filter((spec) => !(inPi && spec.pick === "pick-chat")).map((spec) => loadPick(spec, data, inPi));
	if (inPi) {
		jobs.push(get(BASE + "/api/models?pi=1").then((reply) => {
			const select = $("set-browser-model");
			const current = data.browserModel || "";
			const p = (state.info && state.info.provider) || {};
			const choices = reply.pi || [];
			// Models on this machine first, then remote services.
			const option = (choice) => `<option value="${esc(choice.id)}">${esc(choice.label)}${choice.label === choice.id ? "" : ` (${esc(choice.id)})`}</option>`;
			const group = (label, list) => (list.length ? `<optgroup label="${label}">${list.map(option).join("")}</optgroup>` : "");
			select.innerHTML = `<option value="">Follow pi (/model)${p.piModel ? `: ${esc(p.piModel)}` : ""}</option>${group("Local", choices.filter((choice) => choice.local))}${group("Remote (data leaves this machine)", choices.filter((choice) => !choice.local))}`;
			select.value = choices.some((choice) => choice.id === current) ? current : "";
		}).catch(() => {}));
	}
	await Promise.all(jobs);
}
export async function openSettingsAt(focusId) {
	$("set-error").textContent = "";
	await loadSettings();
	if (!$("settings").open) $("settings").showModal();
	if (focusId && $(focusId)) { $(focusId).scrollIntoView({ block: "center" }); $(focusId).focus(); }
}
/** The PDF folders in Settings: each with its file-manager and remove buttons. */
async function loadFolders() {
	try {
		const data = await get(BASE + "/api/folders");
		const missing = new Set(data.missingFolders || []);
		$("set-folders").innerHTML = data.pdfFolders.length
			? data.pdfFolders.map((folder) => `<div class="folder${missing.has(folder) ? " missing" : ""}"><span title="${esc(folder)}${missing.has(folder) ? " -- not found" : ""}">${esc(folder)}</span><button type="button" class="ibtn" data-reveal-folder="${esc(folder)}" title="Show in the file manager" aria-label="Show in the file manager">${ICON_REVEAL}</button><button type="button" class="ibtn" data-remove-folder="${esc(folder)}" title="Stop reading this folder (its files stay where they are)" aria-label="Remove">×</button></div>`).join("")
			: "";
		$("btn-folder-pick").hidden = !data.canPick;
		// Without a folder window the path is typed.
		$("set-folder-path").hidden = data.canPick;
		$("btn-folder-add").hidden = data.canPick;
		$("set-work").innerHTML = `<div class="folder"><span title="${esc(data.workHome)}">${esc(data.workHome)}</span><button type="button" class="ibtn" data-reveal-folder="${esc(data.workHome)}" title="Show in the file manager" aria-label="Show in the file manager">${ICON_REVEAL}</button></div>`;
		$("btn-work-back").hidden = !data.workMoved;
		$("set-work-path").hidden = data.canPick;
		$("btn-work-go").hidden = data.canPick;
		$("btn-work-move").hidden = !data.canPick;
		state.canPickFolder = data.canPick;
		$("set-store").innerHTML = `<div class="folder"><span title="${esc(data.store)}">${esc(data.store)}</span><button type="button" class="ibtn" data-reveal-folder="${esc(data.store)}" title="Show in the file manager" aria-label="Show in the file manager">${ICON_REVEAL}</button></div>`;
	} catch (error) {
		$("set-error").textContent = error.message;
	}
}
/** Move papers/ and collections/ to `path` ("" = back into the config
 * folder) after the user confirmed it. */
async function moveWork(path) {
	const ok = await confirmBox(
		path ? "Move papers and collections?" : "Move papers and collections back?",
		path ? `They are copied to ${path}, checked, and then removed from where they are now.` : "They are copied into the config folder, checked, and then removed from where they are now.",
		"Move",
	);
	if (!ok) return;
	$("set-error").textContent = "";
	try {
		const result = await post(BASE + "/api/work/move", { path });
		toast(result.moved ? `Moved ${result.moved.files} file${result.moved.files === 1 ? "" : "s"}.` : "They are there already.");
	} catch (error) { $("set-error").textContent = error.message; }
	loadFolders();
}
const addTyped = async () => {
	const path = $("set-folder-path").value.trim();
	if (!path) return;
	if (await addFolder(path)) $("set-folder-path").value = "";
	loadFolders();
};
/** A level above Off can cut answers off on modest hardware. */
function showThinkingNote() { $("set-thinking-note").hidden = $("set-thinking").value === "off" && $("set-generate-thinking").value === "off"; }

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wireSettings() {
	$("set-keys").addEventListener("click", (event) => {
		const chip = event.target.closest("[data-key]");
		if (!chip) return;
		const spec = KEYS.find((k) => k.name === chip.dataset.key);
		const set = Boolean((state.settingsKeys || {})[spec.name]);
		const box = $("key-edit");
		if (!box.hidden && box.dataset.key === spec.name) { box.hidden = true; chip.classList.remove("editing"); return; }
		for (const other of $("set-keys").querySelectorAll(".key")) other.classList.toggle("editing", other === chip);
		box.dataset.key = spec.name;
		$("key-edit-name").textContent = `${spec.label} key`;
		$("key-edit-value").value = "";
		$("key-edit-value").placeholder = set ? "Set; type a new key to replace it" : "Paste the key";
		$("btn-key-remove").hidden = !set;
		const get = $("key-edit-get");
		get.hidden = !spec.signup;
		if (spec.signup) { get.href = spec.signup; get.title = `Opens ${spec.signup.replace(/^https:\/\/(www\.)?/, "")} in a new tab`; }
		box.hidden = false;
		$("key-edit-value").focus();
	});
	$("btn-key-save").addEventListener("click", () => { const value = $("key-edit-value").value.trim(); if (value) saveKey(value); });
	$("key-edit-value").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); $("btn-key-save").click(); } });
	$("btn-key-remove").addEventListener("click", () => saveKey(""));
	$("btn-key-cancel").addEventListener("click", () => renderKeys(state.settingsKeys || {}));
	$("btn-indexes-update").addEventListener("click", async () => {
		await updateIndex(true);
		if ($("rail-library").open) loadLibrary();
		toast("Looking for new or changed PDFs; they are indexed in the background.");
	});
	$("btn-indexes-clear").addEventListener("click", async () => {
		const n = state.settingsIndexes || 0;
		if (!confirm(`Delete all ${n} index${n === 1 ? "" : "es"}? Your PDFs stay. The indexes are rebuilt in the background, about 8 seconds per PDF.`)) return;
		try {
			const result = await post(BASE + "/api/indexes/clear");
			await loadSettings();
			toast(`${result.deleted} index${result.deleted === 1 ? "" : "es"} deleted; rebuilding in the background.`);
		} catch (error) { $("set-error").textContent = error.message; }
	});
	for (const id of ["reveal-history", "reveal-blocks", "reveal-indexes", "reveal-notes", "reveal-notebooks"]) {
		$(id).addEventListener("click", () => post(BASE + "/api/reveal", { path: $(id).dataset.path }).catch((error) => toast(error.message)));
	}
	for (const spec of PICKS) {
		$(spec.pick).addEventListener("change", () => {
			const select = $(spec.pick);
			if (select.value === "__other") {
				// Free typing; the back button returns to the list and its choice.
				select.dataset.before = $(spec.input).value;
				select.hidden = true;
				$(spec.input).hidden = false;
				$(spec.back).hidden = false;
				$(spec.input).value = "";
				$(spec.input).focus();
				return;
			}
			$(spec.input).value = select.value;
		});
		$(spec.back).addEventListener("click", () => {
			const select = $(spec.pick);
			const before = select.dataset.before || "";
			$(spec.input).value = before;
			select.value = [...select.options].some((option) => option.value === before) ? before : "";
			if (select.value !== before) select.value = [...select.options].find((option) => option.value === `${before}:latest`)?.value ?? "";
			select.hidden = false;
			$(spec.input).hidden = true;
			$(spec.back).hidden = true;
		});
		// A changed address asks that server for its list.
		$(spec.url).addEventListener("change", () => { if (state.settingsData) loadPick(spec, state.settingsData, state.settingsData.models && state.settingsData.models.llm && state.settingsData.models.llm.kind === "pi"); });
	}
	$("btn-settings").addEventListener("click", () => openSettingsAt(null));
	$("set-work").addEventListener("click", (event) => {
		const reveal = event.target.closest("[data-reveal-folder]");
		if (reveal) post(BASE + "/api/reveal", { path: reveal.dataset.revealFolder }).catch((error) => toast(error.message));
	});
	$("btn-work-move").addEventListener("click", async () => {
		try {
			const picked = await post(BASE + "/api/folders/pick", { purpose: "work" });
			if (picked.path) await moveWork(picked.path);
		} catch (error) { $("set-error").textContent = error.message; }
	});
	$("btn-work-go").addEventListener("click", () => { const path = $("set-work-path").value.trim(); if (path) moveWork(path); });
	$("btn-work-back").addEventListener("click", () => moveWork(""));
	$("set-store").addEventListener("click", (event) => {
		const reveal = event.target.closest("[data-reveal-folder]");
		if (reveal) post(BASE + "/api/reveal", { path: reveal.dataset.revealFolder }).catch((error) => toast(error.message));
	});
	$("set-folders").addEventListener("click", async (event) => {
		const reveal = event.target.closest("[data-reveal-folder]");
		if (reveal) { post(BASE + "/api/reveal", { path: reveal.dataset.revealFolder }).catch((error) => toast(error.message)); return; }
		const remove = event.target.closest("[data-remove-folder]");
		if (!remove) return;
		try { await post(BASE + "/api/folders/remove", { path: remove.dataset.removeFolder }); } catch (error) { $("set-error").textContent = error.message; }
		loadFolders();
		if ($("rail-library").open) loadLibrary();
	});
	$("btn-folder-pick").addEventListener("click", async () => { await addFolder(); loadFolders(); });
	$("btn-folder-add").addEventListener("click", addTyped);
	$("set-folder-path").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); addTyped(); } });
	$("set-thinking").addEventListener("change", showThinkingNote);
	$("set-generate-thinking").addEventListener("change", showThinkingNote);
	$("btn-settings-close").addEventListener("click", () => $("settings").close());
	$("btn-history-clear").addEventListener("click", async () => {
		const n = state.settingsConversations || 0;
		if (!confirm(`Delete all ${n} saved conversation${n === 1 ? "" : "s"}? Reports and PDFs on disk stay.`)) return;
		try {
			const result = await post(BASE + "/api/history/clear");
			state.dialog = result.dialog;
			render();
			loadHistory();
			await loadSettings();
			toast(`${result.deleted} conversation${result.deleted === 1 ? "" : "s"} deleted.`);
		} catch (error) { $("set-error").textContent = error.message; }
	});
	for (const kind of ["notes", "notebooks"]) {
		$(`btn-${kind}-clear`).addEventListener("click", async () => {
			const n = kind === "notes" ? state.settingsNotes || 0 : state.settingsNotebooks || 0;
			const what = kind === "notes" ? `all notes (${n}), with their images` : `all notebook folders (${n}), with their code; running notebooks stop first`;
			const ok = await confirmBox(`Delete all ${kind}?`, `Deletes ${what}. This cannot be undone. PDFs and chats stay.`, `Delete all ${kind}`);
			if (!ok) return;
			if (kind === "notes" && notesOpen() && notesModule) await closeNotes();
			if (kind === "notebooks" && nb.base) await closeWorkOf("notebooks", nb.base);
			try {
				const result = await post(`${BASE}/api/${kind === "notes" ? "notes" : "notebook"}/clear`);
				toast(`${result.deleted} ${kind === "notes" ? "note" : "notebook folder"}${result.deleted === 1 ? "" : "s"} deleted.`);
			} catch (error) { $("set-error").textContent = error.message; }
			await loadSettings();
			loadLibrary();
			loadCollections();
			if (histKind === kind) loadWork();
		});
	}
	$("btn-blocks-clear").addEventListener("click", async () => {
		try {
			const result = await post(BASE + "/api/blocks/clear");
			await loadSettings();
			toast(`${result.deleted} saved keyword block set${result.deleted === 1 ? "" : "s"} forgotten.`);
		} catch (error) { $("set-error").textContent = error.message; }
	});
	$("btn-settings-save").addEventListener("click", async () => {
		$("set-error").textContent = "";
		try {
			await post(BASE + "/api/settings", {
				mailto: $("set-mailto").value,
				searxngUrl: $("set-searxng").value,
				thinking: $("set-thinking").value,
				generateThinking: $("set-generate-thinking").value,
				...($("set-browser-model").hidden ? {} : { browserModel: $("set-browser-model").value }),
				notebookModel: $("set-notebook-model").value,
				notebookSandbox: $("set-nb-sandbox").checked,
				notebookThinking: $("set-notebook-thinking").value,
				llm: {
					api: $("set-api").value, baseUrl: $("set-base-url").value,
					...($("llm-fields").hidden ? {} : { chatModel: $("set-chat-model").value, chatBaseUrl: $("set-chat-url").value }),
					generateModel: $("set-generate-model").value, generateBaseUrl: $("set-generate-url").value,
					embedBaseUrl: $("set-embed-url").value, embedModel: $("set-embed-model").value,
				},
			});
			await loadState();
			await loadSettings();
			if (nbOpen()) syncNbLlm();
			$("progress-settings").innerHTML = `<span class="ok">saved to ${esc($("set-title").title.replace(/^Configuration file: /, ""))}</span>\n`;
		} catch (error) {
			$("set-error").textContent = error.message;
		}
	});
	$("btn-pull-embed").addEventListener("click", async () => {
		$("set-error").textContent = "";
		try { await post(BASE + "/api/settings/pull-embed"); } catch (error) { $("set-error").textContent = error.message; }
	});
}

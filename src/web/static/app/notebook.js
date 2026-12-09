/* The coding notebook view (marimo): setup window, head with model and
   context buttons, start and status. */
import { $, BASE, esc, get, post, state, toast } from "./core.js";
import { shell } from "./panel.js";
import { keepPlace, refreshWork, THINKING_LEVELS } from "./rail.js";
import { panelPaperBase } from "./paperinfo.js";
import { notesModule, notesOpen, paperLabel, showPaperPdf, showSubjectPdf, syncViewbar } from "./notesview.js";
import { isCollKey, loadCollections } from "./library.js";
import { openSettingsAt } from "./settings.js";
import { installBox, isDemo } from "./demo.js";

/* ---------------- paper notebooks (marimo; /api/notebook) ---------------- */
/** The open notebook view: paper, notebook file, the paper's info. */
export const nb = { base: null, file: null, info: null, poll: 0, beat: 0 };
export function nbOpen() { return !$("nbpane").hidden; }
const nbQuery = (base) => `base=${encodeURIComponent(base)}`;
/** The notebook view replaces the chat column; the PDF stays in the
 * panel. Hiding keeps marimo's page loaded (no restart on switching). */
export function showNbPane(show) {
	$("nbpane").hidden = !show;
	shell.classList.toggle("nb-open", show);
	if (!show) { clearInterval(nb.beat); nb.beat = 0; clearInterval(nb.ctxBeat); nb.ctxBeat = 0; }
	syncViewbar();
}
function nbStatus(text, error = false) {
	const box = $("nb-status");
	box.hidden = false;
	box.classList.toggle("error", error);
	box.classList.toggle("busy", !error);
	box.textContent = text;
}
/** uv builds every notebook's Python environment; nothing is installed for the user. */
function uvBox(platform) {
	const command = platform === "win32"
		? 'powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"'
		: "curl -LsSf https://astral.sh/uv/install.sh | sh";
	let box = document.getElementById("uvbox");
	if (!box) { box = document.createElement("dialog"); box.id = "uvbox"; box.className = "modal"; document.body.appendChild(box); }
	box.innerHTML = `<h3>Notebooks need uv</h3><p>uv (astral.sh) builds each notebook's own Python environment. Install it once in a terminal, then open the notebook again:</p><pre class="cmdline">${esc(command)}</pre><div class="modal-actions"><button type="button" class="primary" data-copy>Copy</button><button type="button" data-close>Close</button></div>`;
	box.onclick = async (event) => {
		if (event.target.closest("[data-copy]")) { try { await navigator.clipboard.writeText(command); toast("Copied"); } catch { /* the text stays selectable */ } }
		if (event.target.closest("[data-close]")) box.close();
	};
	box.showModal();
}
const AGENTS_LABELS = { paper: "Paper details", pdf: "PDF path", sections: "Method sections", note: "Your note", rules: "Working rules" };
const AGENTS_TIPS = { paper: "Title, authors, year, DOI from your library", pdf: "Where the PDF lies, so the agent can read it", sections: "The ticked sections with their pages", note: "Your notes on this paper, copied in as they stand (unchecked notes can mislead the agent; it can still read them in the notes folder)", rules: "Short working rules for the agent (no invented data or citations, marimo's one-cell rule)" };
/**
 * The setup window: the paper's outline with ticks (the user says which
 * sections are the method) and the switch that gives them to marimo's
 * chat, packages, AGENTS.md. mode "sections" shows the sections only
 * (saved for the paper's folder, applies to the next chat message).
 * Resolves the new notebook's file name, true after saving, null on
 * cancel.
 */
function setupNotebook(base, info, mode = "create") {
	return new Promise((resolve) => {
		let box = document.getElementById("nbsetup");
		if (!box) { box = document.createElement("dialog"); box.id = "nbsetup"; box.className = "modal nbsetup"; document.body.appendChild(box); }
		const create = mode === "create";
		const sandboxPossible = Boolean(info.tools.sandbox);
		const saved = info.llm;
		const methodsOn = saved ? saved.methods : true;
		const methodsTip = "Every message in marimo's chat carries the ticked sections (PDF text with pages) behind its system message; they are also written to methods.md in the notebook folder for agents in a terminal. Nothing is written into the notebook itself";
		const sectionsBlock = `<div class="nbsections" id="nbs-list"><span class="spin"></span></div>`;
		if (create) {
			const thinkingTip = "Hidden reasoning before each answer in the notebook, for every notebook (also in the Settings). Low = a short, limited think: measured best for small local models; online models get it as their reasoning effort";
			const sandboxTip = !sandboxPossible
				? (info.tools.platform === "linux" ? "bubblewrap is not available here" : "No sandbox on this system: the notebook's code can reach your files like any program you run")
				: "The notebook's code may write only into this paper's notebook folder; your keys, notes and other folders stay hidden. For every notebook (also in the Settings)";
			box.innerHTML = `<h3>${info.collection ? `New notebook · ${esc(info.collection.name)}` : "New notebook"}</h3>
					<p class="nbsub">${esc(info.collection ? `${info.collection.papers.length} papers` : paperLabel(base))}</p>
					<div class="nbgroup"><b title="Installed when the notebook first starts, into its own environment; more can be added later inside marimo">Python packages</b><div class="nbpkgs">${info.packages.map((pkg) => `<label><input type="checkbox" data-pkg="${esc(pkg.id)}" ${pkg.preset ? "checked" : ""}>${esc(pkg.id)}</label>`).join("")}</div></div>
					<details class="nbmore"><summary>More options</summary>
						<div class="nbsec nbsec-nb"><div class="nbsechd" title="For the notebook itself and for both ways of working with it: marimo&#39;s chat gets the method with every message, a terminal agent finds it in methods.md"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/><path d="M10 12.5l-2 2 2 2M14 12.5l2 2-2 2"/></svg>Notebook settings</div>
							<div class="nbopt"><label class="nbswitch" title="${esc(methodsTip)}"><input type="checkbox" id="nbs-methods" ${methodsOn ? "checked" : ""}>The notebook's AI knows the paper's method</label><span class="rec" title="Measured: without the method text the model invents the paper's parameters">recommended</span><span class="nbwords" id="nbs-words"></span>
								<details class="nbchoose"><summary>Choose sections</summary>${sectionsBlock}</details></div>
							<div class="nbopt"><label class="nbswitch" title="${esc(sandboxTip)}"><input type="checkbox" id="nbs-sandbox" ${sandboxPossible && info.sandbox ? "checked" : ""} ${sandboxPossible ? "" : "disabled"}>Sandbox</label>${sandboxPossible ? `<span class="rec" title="${esc(sandboxTip)}">recommended</span>` : ""}</div>
						</div>
						<div class="nbsec nbsec-chat"><div class="nbsechd" title="marimo&#39;s chat inside the notebook (the robot icon in its side bar)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="8" width="14" height="10" rx="2"/><path d="M12 8V5M9.5 13h.01M14.5 13h.01M3 12v2M21 12v2"/></svg>marimo AI chat</div>
							<div class="nbopt"><label class="nbswitch" title="${esc(thinkingTip)}">Thinking<select id="nbs-thinking">${["off", "low", "medium", "high"].map((level) => `<option value="${level}" ${level === (info.thinking || "low") ? "selected" : ""}>${level === "low" ? "Low (recommended)" : level[0].toUpperCase() + level.slice(1)}</option>`).join("")}</select></label></div>
						</div>
						<div class="nbsec nbsec-term"><div class="nbsechd" title="An agent you start with the terminal button (pi, Claude Code, Codex ...); it runs on its own model"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M7 9.5l3 2.5-3 2.5M12.5 15h4.5"/></svg>Terminal AI use</div>
							<div class="nbopt"><label class="nbswitch" title="A file for agents in a terminal (Claude Code, pi, Codex ...) started in this folder: what the paper is, where its PDF and methods.md lie, how to work step by step"><input type="checkbox" id="nbs-agents" checked>Briefing file for terminal agents (AGENTS.md)</label>
								<details class="nbchoose" id="nbs-parts-box"><summary>Choose parts</summary><div class="nbparts" id="nbs-parts">${info.agentsParts.map((part) => `<label title="${esc(AGENTS_TIPS[part] || "")}"><input type="checkbox" data-part="${esc(part)}" ${part === "note" ? "" : "checked"}>${esc(AGENTS_LABELS[part] || part)}</label>`).join("")}<details class="nbpreview" id="nbs-preview"><summary>Preview</summary><pre></pre></details></div></details></div>
						</div>
					</details>
					<p class="hint error" id="nbs-error"></p>
					<div class="modal-actions"><button type="button" class="primary" data-nbs="ok" disabled>Create notebook</button><button type="button" data-nbs="">Cancel</button></div>`;
		} else {
			box.innerHTML = `<h3>Method sections for the LLM</h3>
					<div class="nbgroup"><div class="nbsechead"><label class="nbswitch" title="${esc(methodsTip)}"><input type="checkbox" id="nbs-methods" ${methodsOn ? "checked" : ""}>Give the LLM the method sections</label><span class="nbwords" id="nbs-words"></span></div>${sectionsBlock}</div>
					<p class="hint error" id="nbs-error"></p>
					<div class="modal-actions"><button type="button" class="primary" data-nbs="ok" disabled>Save</button><button type="button" data-nbs="">Cancel</button></div>`;
		}
		const list = box.querySelector("#nbs-list");
		// A collection: the sections of every paper, grouped by paper.
		const coll = info.collection || null;
		let sections = [];
		const ticked = () => {
			if (!coll) return [...list.querySelectorAll("input[data-sec]:checked")].map((input) => input.dataset.sec);
			const out = {};
			for (const input of list.querySelectorAll("input[data-sec]:checked")) (out[input.dataset.paper] ||= []).push(input.dataset.sec);
			return out;
		};
		const methods = () => box.querySelector("#nbs-methods").checked;
		const words = () => {
			const on = [...list.querySelectorAll("input[data-sec]:checked")].map((input) => `${input.dataset.paper || ""}\n${input.dataset.sec}`);
			const ids = new Set(on);
			const total = sections.filter((section) => ids.has(`${section.paper || ""}\n${section.id}`)).reduce((sum, section) => sum + section.words, 0);
			const span = box.querySelector("#nbs-words");
			const enabled = methods();
			const tokens = Math.round(total * 1.35);
			const count = new Set(on).size;
			span.textContent = total ? `${count} section${count === 1 ? "" : "s"} · ~${tokenText(tokens)} tokens${info.window ? ` (${Math.max(1, Math.round((tokens / info.window) * 100))} % of ${windowText(info.window)})` : ""}` : "";
			span.classList.toggle("off", !enabled);
			// The share of the model's own window, not a fixed number: a model with a large window is not warned.
			const heavy = enabled && info.window && tokens > info.window * 0.1;
			span.classList.toggle("warn", Boolean(heavy));
			span.title = !enabled ? "Switched off: the chat gets none of these sections"
				: `${total.toLocaleString("en")} words, about ${tokens.toLocaleString("en")} tokens, sent with every chat message${info.window ? ` (${Math.round((tokens / info.window) * 100)} % of the model's ${info.window.toLocaleString()}-token context)` : ""}${heavy ? ". Long method text made a small model repeat itself in tests: untick what is not the method" : ""}`;
			list.classList.toggle("off", !enabled);
		};
		const preview = async () => {
			const details = box.querySelector("#nbs-preview");
			if (!details || !details.open) return;
			const parts = [...box.querySelectorAll("input[data-part]:checked")].map((input) => input.dataset.part);
			try { details.querySelector("pre").textContent = (await post(`${BASE}/api/notebook/agents-preview`, { base, sections: ticked(), parts })).text; } catch (error) { details.querySelector("pre").textContent = error.message; }
		};
		// Tokens estimated from words (about 1.35 per English word); a section over 2 % of the model's context is marked.
		const sectionTokens = (section) => Math.round(section.words * 1.35);
		const sectionHeavy = (section) => Boolean(info.window) && sectionTokens(section) > info.window * 0.02;
		const tokenText = (count) => (count >= 10000 ? `${Math.round(count / 1000)}k` : count >= 1000 ? `${(count / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(count));
		const windowText = (size) => (size % 1024 === 0 ? `${size / 1024}k` : `${Math.round(size / 1000)}k`);
		const rowHtml = (section, on, paper = "") => `<label class="lvl${Math.min(section.level, 4)}" title="${esc(section.title)} (p. ${section.page})"><input type="checkbox" data-sec="${esc(section.id)}" ${paper ? `data-paper="${esc(paper)}"` : ""} data-level="${section.level}" ${on ? "checked" : ""}><span class="t">${esc(section.title)}</span><small class="${sectionHeavy(section) ? "warn" : ""}" title="${esc(`${section.words.toLocaleString("en")} words, about ${sectionTokens(section).toLocaleString("en")} tokens${info.window ? ` (${((sectionTokens(section) / info.window) * 100).toFixed(1)} % of the model's context)` : ""}`)}">p. ${section.page} · ${sectionTokens(section) ? "~" : ""}${sectionTokens(section).toLocaleString("en")}</small></label>`;
		const loaded = coll
			// Nothing is ticked at first for a collection: several papers fill a small model fast.
			? Promise.all(coll.papers.map((paper) => get(`${BASE}/api/notebook/outline?${nbQuery(base)}&paper=${encodeURIComponent(paper)}`).then((outline) => ({ paper, outline }), (error) => ({ paper, error })))).then((all) => {
				sections = all.flatMap(({ paper, outline }) => (outline ? outline.sections.map((section) => ({ ...section, paper })) : []));
				const savedOf = (paper) => new Set(((saved && saved.papers) || []).find((entry) => entry.base === paper)?.sections.map((entry) => `${entry.id}\n${entry.title}`) || []);
				list.innerHTML = all.map(({ paper, outline, error }) => {
					const keep = savedOf(paper);
					const rows = outline ? outline.sections.map((section) => rowHtml(section, keep.has(`${section.id}\n${section.title}`), paper)).join("") || "<span>No text found in this PDF.</span>" : `<span>${esc(error.message)}</span>`;
					return `<div class="nbpaper"><b title="${esc(paperLabel(paper))}">${esc(paperLabel(paper))}</b>${rows}</div>`;
				}).join("");
			})
			: get(`${BASE}/api/notebook/outline?${nbQuery(base)}`).then((outline) => {
				sections = outline.sections;
				list.classList.toggle("pages", outline.kind === "pages");
				const savedIds = saved ? new Set(saved.sections.filter((entry) => sections.some((section) => section.id === entry.id && section.title === entry.title)).map((entry) => entry.id)) : null;
				list.innerHTML = sections.map((section) => rowHtml(section, savedIds ? savedIds.has(section.id) : section.preselect)).join("") || "<span>No text found in this PDF.</span>";
			});
		loaded.then(() => {
			box.querySelector("[data-nbs=ok]").disabled = false;
			words();
		}).catch((error) => {
			list.textContent = error.message;
			box.querySelector("[data-nbs=ok]").disabled = !create;
		});
		// A ticked section ticks its subsections.
		list.onchange = (event) => {
			const input = event.target.closest("input[data-sec]");
			if (input) {
				const level = Number(input.dataset.level);
				for (let next = input.closest("label").nextElementSibling; next; next = next.nextElementSibling) {
					const child = next.querySelector("input[data-sec]");
					if (!child || Number(child.dataset.level) <= level) break;
					child.checked = input.checked;
				}
			}
			words();
			preview();
		};
		box.onchange = (event) => {
			if (event.target.id === "nbs-methods") words();
			if (event.target.id === "nbs-agents") box.querySelector("#nbs-parts-box").hidden = !event.target.checked;
			if (event.target.matches("input[data-part]")) preview();
		};
		const details = box.querySelector("#nbs-preview");
		if (details) details.addEventListener("toggle", preview);
		const done = (value) => { box.close(); resolve(value); };
		box.onclick = async (event) => {
			const button = event.target.closest("[data-nbs]");
			if (!button) return;
			if (!button.dataset.nbs) return done(null);
			button.disabled = true;
			box.querySelector("#nbs-error").textContent = "";
			try {
				if (create) {
					const agentsOn = box.querySelector("#nbs-agents").checked;
					// Thinking and sandbox are settings of every notebook.
					const thinking = box.querySelector("#nbs-thinking").value;
					const sandboxBox = box.querySelector("#nbs-sandbox");
					const change = {};
					if (thinking !== (info.thinking || "low")) change.notebookThinking = thinking;
					if (!sandboxBox.disabled && sandboxBox.checked !== Boolean(info.sandbox)) change.notebookSandbox = sandboxBox.checked;
					if (Object.keys(change).length) await post(`${BASE}/api/settings`, change);
					const reply = await post(`${BASE}/api/notebook/create`, {
						base,
						sections: ticked(),
						methods: methods(),
						packages: [...box.querySelectorAll("input[data-pkg]:checked")].map((input) => input.dataset.pkg),
						agents: agentsOn ? [...box.querySelectorAll("input[data-part]:checked")].map((input) => input.dataset.part) : null,
					});
					done(reply.file);
				} else {
					const reply = await post(`${BASE}/api/notebook/sections`, { base, methods: methods(), sections: ticked() });
					info.llm = reply.llm;
					done(true);
				}
			} catch (error) {
				box.querySelector("#nbs-error").textContent = error.message;
				button.disabled = false;
			}
		};
		box.oncancel = (event) => { event.preventDefault(); done(null); };
		box.showModal();
	});
}
/**
 * The notebook's model in its head: the model marimo's "LLM" reaches
 * (read afresh, short name; full name in the tooltip) with its thinking
 * level. Dot green = a local server answers or an online service, red =
 * a local server does not answer or no model. A click opens a menu:
 * thinking off / low / medium / high (the Coding Notebook LLM's own
 * setting, next message on), and the Settings for another model.
 */
export async function syncNbLlm() {
	const dot = $("dot-nb-llm");
	const button = $("btn-nb-llm");
	let llm;
	try { llm = await get(`${BASE}/api/notebook/llm`); } catch (error) { llm = { model: null, error: error.message }; }
	nb.llm = llm;
	dot.className = `dot${!llm.model || llm.reachable === false ? " bad" : ""}`;
	$("nb-llm-name").textContent = llm.model ? llm.model.split("/").pop() : "no model";
	$("nb-llm-think").textContent = llm.thinking ? `· thinking ${llm.thinking}` : "";
	const where = !llm.model ? "" : llm.local ? (llm.reachable === false ? ", local, the server does not answer" : ", local") : ", online service (data leaves this machine)";
	const source = llm.own ? "Coding Notebook LLM in the Settings" : "same as the Main LLM";
	button.title = llm.model
		? `Coding Notebook LLM: ${llm.model}${where} (${source}). marimo's chat and cell generator use it.`
		: `No model for marimo's chat: ${llm.error || "choose one in the Settings"}`;
}
const nbMenu = document.createElement("div");
function closeNbMenu() {
	nbMenu.hidden = true;
	$("btn-nb-llm").setAttribute("aria-expanded", "false");
}
/** Tokens as "31k" / "2.4k" / "640". */
function kTokens(count) {
	if (count >= 10000) return `${Math.round(count / 1000)}k`;
	return count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count);
}
const CTX_PARTS = [
	["instructions", "marimo's instructions", "#3f6fb0"],
	["methods", "method sections", "#1c7361"],
	["tools", "marimo's tools", "#8a6db8"],
	["cells", "notebook cells", "#c08a2c"],
	["conversation", "conversation", "#6b6b66"],
];
function toggleNbCtx(open) {
	$("nb-ctxbox").hidden = !open;
	$("btn-nb-ctx").setAttribute("aria-expanded", String(open));
	if (open) showNbContext(nb.context);
}
/**
 * How full the model's context was with marimo's last request: a button
 * with a small bar and "31k / 64k" (amber once the relay shortens the
 * chat or the prompt nears the limit, red when the last answer was cut),
 * and on a click what the request was made of -- marimo's instructions,
 * the method sections, marimo's tools, the notebook cells, the
 * conversation -- with the room kept for the answer and what is free.
 * Hidden until the first message.
 */
function showNbContext(context) {
	nb.context = context;
	const button = $("btn-nb-ctx");
	if (!context || context.used === null || context.used === undefined) { button.hidden = true; toggleNbCtxHidden(); return; }
	button.hidden = false;
	const limit = context.window && context.room ? context.window - context.room : 0;
	const state = context.cut ? "cut" : context.trimmed || (limit && context.used > limit * 0.8) ? "near" : "";
	button.className = `nbctxbtn${state ? ` ${state}` : ""}`;
	$("nb-ctx-text").textContent = context.window ? `${kTokens(context.used)} / ${kTokens(context.window)}` : kTokens(context.used);
	$("nb-ctx-fill").style.width = context.window ? `${Math.min(100, Math.round((context.used / context.window) * 100))}%` : "0";
	button.title = "Context of the last chat message: what it is made of";
	const box = $("nb-ctxbox");
	if (box.hidden) return;
	const total = context.window || context.used;
	const parts = context.parts || {};
	const bar = CTX_PARTS.filter(([key]) => parts[key] > 0).map(([key, , colour]) => `<i style="width:${((parts[key] / total) * 100).toFixed(2)}%;background:${colour}"></i>`).join("")
		+ (context.window && context.room ? `<i style="width:${((context.room / total) * 100).toFixed(2)}%;margin-left:auto;background:repeating-linear-gradient(45deg,#e6e6e0 0 2px,#fff 2px 4px)"></i>` : "");
	const rows = CTX_PARTS.filter(([key]) => parts[key] > 0).map(([key, label, colour]) => `<div class="crow"><i class="sw" style="background:${colour}"></i><b>${label}</b><span>~${kTokens(parts[key])}</span></div>`);
	if (context.window) {
		const free = Math.max(0, context.window - context.used - (context.room || 0));
		if (context.room) rows.push(`<div class="crow"><i class="sw room"></i><b>kept free for the answer</b><span>${kTokens(context.room)}</span></div>`);
		rows.push(`<div class="crow"><i class="sw free"></i><b>free</b><span>${kTokens(free)}</span></div>`);
	}
	const notes = [];
	if (context.cached) notes.push(`<div class="cnote">${kTokens(context.cached)} of ${kTokens(context.used)} came from the model server's cache (not read again).</div>`);
	if (!context.window) notes.push('<div class="cnote">The model\'s context size is unknown, so nothing is shortened.</div>');
	const stages = ["", "code in older answers left out (the cells hold the current code)", "older answers shortened to their first paragraph", "the oldest turns left out (the first question stays; their cells are kept)", "older tool results left out (the newest five stay)"];
	if (context.trimmed) notes.push(`<div class="cnote warn">Shortened to fit: ${stages[context.stage]}. Your first question and the last three turns stay${context.stage === 4 ? ", apart from their older tool results" : " whole"}.</div>`);
	if (context.cut) notes.push('<div class="cnote bad">The last answer stopped at the length limit: ask for the rest, or start a new chat.</div>');
	box.innerHTML = `<div class="chead">Context of the last message<span>${kTokens(context.used)}${context.window ? ` of ${kTokens(context.window)}` : ""} tokens</span></div><div class="ctxstack">${bar}</div>${rows.join("")}${notes.join("")}`;
}
function toggleNbCtxHidden() {
	$("nb-ctxbox").hidden = true;
	$("btn-nb-ctx").setAttribute("aria-expanded", "false");
}
/** The notebook's state on the server: the sign of life that keeps
 * marimo from the idle stop, and the context button. */
async function pollNbStatus() {
	if (!nbOpen() || !nb.file) return;
	try {
		const view = await get(`${BASE}/api/notebook/status?${nbQuery(nb.base)}&file=${encodeURIComponent(nb.file)}`);
		showNbContext(view.context);
	} catch {
		// the next poll tries again
	}
}
function fillNbHead() {
	const info = nb.info;
	$("nb-title").textContent = paperLabel(nb.base);
	$("nb-title").title = "Show the PDF";
	const select = $("nb-file");
	select.innerHTML = info.notebooks.map((file) => `<option value="${esc(file.name)}">${esc(file.name)}</option>`).join("");
	select.value = nb.file || "";
	// Always shown, so a notebook made later (marimo's file panel, a
	// terminal agent) can be picked at once.
	select.hidden = info.notebooks.length < 1;
}
/**
 * One plain line for marimo's start: uv rebuilds the notebook's
 * environment from its cache on every start, so its raw lines read like
 * an install. Only a real download (first start, a new package release)
 * is named as such.
 */
function nbStartLine(log) {
	const last = log.length ? log[log.length - 1] : "";
	const download = /^Downloading\s+(\S+)/.exec(last);
	if (download) return `Downloading ${download[1]} (once, later starts use the saved copy) ...`;
	return "Preparing the Python environment ...";
}
/** Start (or reach) marimo for a notebook and show it. */
async function startNotebook(file) {
	nb.file = file;
	fillNbHead();
	const frame = $("nb-frame");
	const seq = ++nb.poll;
	nbStatus("Starting the notebook ...");
	frame.hidden = true;
	let view;
	try { view = await post(`${BASE}/api/notebook/open`, { base: nb.base, file }); } catch (error) { return nbStatus(error.message, true); }
	while (view.state === "starting" && seq === nb.poll) {
		nbStatus(`Starting the notebook ...\n${nbStartLine(view.log || [])}`);
		await new Promise((done) => setTimeout(done, 900));
		try { view = await get(`${BASE}/api/notebook/status?${nbQuery(nb.base)}&file=${encodeURIComponent(file)}`); } catch { break; }
	}
	if (seq !== nb.poll) return;
	if (view.state !== "ready") return nbStatus(`marimo did not start: ${view.error || "unknown error"}${view.log && view.log.length ? `\n\n${view.log.slice(-8).join("\n")}` : ""}`, true);
	$("nb-status").hidden = true;
	if (frame.dataset.src !== view.url) { frame.dataset.src = view.url; frame.src = view.url; }
	frame.hidden = false;
	const safe = $("nb-safe");
	safe.hidden = view.sandboxed;
	safe.textContent = "no sandbox";
	safe.title = "This notebook's code runs without a sandbox (Settings, or not available on this system)";
	// While the notebook is shown, a sign of life keeps marimo from the idle stop.
	clearInterval(nb.beat);
	nb.beat = setInterval(() => { if (nbOpen()) syncNbLlm(); }, 60_000);
	clearInterval(nb.ctxBeat);
	showNbContext(view.context);
	nb.ctxBeat = setInterval(pollNbStatus, 3000);
}
/** The paper's notebook beside its PDF: the setup window first when it has none. */
export async function openNotebook(base) {
	if (isDemo()) return installBox("Paper notebooks", "A notebook per paper runs marimo with your own model on your computer: install pi-literature-review to use it.");
	if (!notesOpen() && !nbOpen()) keepPlace();
	showSubjectPdf(base);
	let info;
	try { info = await get(`${BASE}/api/notebook?${nbQuery(base)}`); } catch (error) { toast(error.message); return; }
	if (!info.tools.uv) return uvBox(info.tools.platform);
	let file = nb.base === base && nb.file && info.notebooks.some((entry) => entry.name === nb.file) ? nb.file : info.notebooks[0] && info.notebooks[0].name;
	if (!file) {
		file = await setupNotebook(base, info, "create");
		if (!file) return;
		try { info = await get(`${BASE}/api/notebook?${nbQuery(base)}`); } catch (error) { toast(error.message); return; }
		markNotebook(base);
	}
	if (notesOpen() && notesModule) await (await notesModule).close();
	nb.base = base;
	nb.info = info;
	showNbPane(true);
	syncNbLlm();
	await startNotebook(file);
}
/** The notebook symbol stays in the library row once a paper has one. */
function markNotebook(base) {
	refreshWork("notebooks");
	if (isCollKey(base)) { loadCollections(); return; }
	if (!state.lib) return;
	const list = state.lib.notebooks || (state.lib.notebooks = []);
	if (!list.includes(base)) list.push(base);
	const button = $("rail-library-list").querySelector(`[data-nb="${CSS.escape(base)}"]`);
	if (button) { button.classList.add("has"); button.title = "Open notebook: this paper's notebook"; }
}
// The list is read again when the pointer comes near it, so files made
// outside this view are offered before it opens.
const refreshNbFiles = async () => {
	if (!nb.base) return;
	try { nb.info = await get(`${BASE}/api/notebook?${nbQuery(nb.base)}`); fillNbHead(); } catch { /* keeps the last list */ }
};
// The PDF shown in the panel goes into its paper's folder (a copy; the
// button is filled once the copy is there).
export async function syncPdfCopyButton() {
	const base = panelPaperBase();
	const button = $("btn-pdf-copy");
	button.hidden = !base || isDemo();
	button.classList.remove("on");
	if (button.hidden) return;
	try {
		const state = await get(`${BASE}/api/paper/pdf-copy?base=${encodeURIComponent(base)}`);
		if (panelPaperBase() !== base) return;
		button.classList.toggle("on", Boolean(state.copied));
		button.title = state.copied ? "This PDF is in the paper's folder (click shows the folder)" : "Copy this PDF into the paper's folder";
	} catch { /* the button stays as it is */ }
}

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wireNotebook() {
	nbMenu.className = "exportmenu thinkmenu nbmenu";
	nbMenu.setAttribute("role", "menu");
	nbMenu.hidden = true;
	document.body.appendChild(nbMenu);
	$("btn-nb-llm").addEventListener("click", (event) => {
		event.stopPropagation();
		if (!nbMenu.hidden) return closeNbMenu();
		const level = (nb.llm && nb.llm.thinking) || "low";
		nbMenu.innerHTML = `<div class="mhead">Thinking of the notebook's LLM</div>${THINKING_LEVELS.map((value) => `<button type="button" role="menuitemradio" aria-checked="${value === level}" class="${value === level ? "on" : ""}" data-nb-level="${value}">${value}</button>`).join("")}<hr><button type="button" role="menuitem" data-nb-settings>Change model ...</button>`;
		const box = $("btn-nb-llm").getBoundingClientRect();
		nbMenu.style.left = `${Math.round(box.left)}px`;
		nbMenu.style.top = `${Math.round(box.bottom + 4)}px`;
		nbMenu.style.bottom = "auto";
		nbMenu.hidden = false;
		$("btn-nb-llm").setAttribute("aria-expanded", "true");
		nbMenu.querySelector(".on")?.focus();
	});
	nbMenu.addEventListener("click", async (event) => {
		const item = event.target.closest("button");
		if (!item) return;
		closeNbMenu();
		if (item.hasAttribute("data-nb-settings")) return openSettingsAt("set-notebook-model");
		try {
			await post(BASE + "/api/settings", { notebookThinking: item.dataset.nbLevel });
			toast(`Notebook thinking: ${item.dataset.nbLevel}`);
		} catch (error) { toast(error.message); }
		syncNbLlm();
	});
	document.addEventListener("click", (event) => {
		if (!nbMenu.hidden && !nbMenu.contains(event.target)) closeNbMenu();
		if (!$("nb-ctxbox").hidden && !$("nb-ctxbox").contains(event.target) && !$("btn-nb-ctx").contains(event.target)) toggleNbCtx(false);
	});
	document.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") return;
		if (!nbMenu.hidden) closeNbMenu();
		if (!$("nb-ctxbox").hidden) toggleNbCtx(false);
	});
	$("btn-nb-ctx").addEventListener("click", (event) => { event.stopPropagation(); toggleNbCtx($("nb-ctxbox").hidden); });
	$("nb-file").addEventListener("change", () => startNotebook($("nb-file").value));
	$("nb-file").addEventListener("mouseenter", refreshNbFiles);
	$("nb-file").addEventListener("focus", refreshNbFiles);
	$("btn-nb-new").addEventListener("click", async () => {
		if (!nb.base) return;
		const file = await setupNotebook(nb.base, nb.info, "create");
		if (!file) return;
		try { nb.info = await get(`${BASE}/api/notebook?${nbQuery(nb.base)}`); } catch { /* the list refreshes on the next open */ }
		await startNotebook(file);
	});
	$("btn-nb-sections").addEventListener("click", async () => {
		if (!nb.base || !nb.file) return;
		if (await setupNotebook(nb.base, nb.info, "sections")) toast("Saved; applies to the next chat message");
	});
	$("btn-nb-head").addEventListener("click", async () => {
		if (!nb.base || !nb.file) return;
		try {
			const reply = await post(`${BASE}/api/notebook/head`, { base: nb.base, file: nb.file });
			toast(reply.changed ? "Paper details inserted at the top; marimo reloads the notebook" : "The paper details are already at the top");
		} catch (error) { toast(error.message); }
	});
	$("btn-chat-folder").addEventListener("click", async () => {
		try { await post(`${BASE}/api/work/reveal`, { kind: "chat" }); } catch (error) { toast(error.message); }
	});
	$("btn-pdf-copy").addEventListener("click", async () => {
		const base = panelPaperBase();
		if (!base) return;
		try {
			const result = await post(`${BASE}/api/paper/pdf-copy`, { base });
			if (result.already) await post(`${BASE}/api/reveal`, { path: result.folder });
			else toast(`PDF copied to ${result.folder}`);
			syncPdfCopyButton();
		} catch (error) { toast(error.message); }
	});
	$("btn-nb-folder").addEventListener("click", async () => {
		try { await post(`${BASE}/api/notebook/reveal`, { base: nb.base }); } catch (error) { toast(error.message); }
	});
	$("nb-title").addEventListener("click", () => showPaperPdf(nb.base));
	$("btn-rail-nb").addEventListener("click", () => $("btn-rail").click());
	// The terminal button beside the view tabs: a system terminal in the
	// paper's notebook folder (the folder is created when missing).
	document.addEventListener("click", async (event) => {
		const button = event.target.closest("[data-terminal]");
		if (!button) return;
		if (isDemo()) return installBox("Terminal", "The terminal opens in the paper's notebook folder of the installed version.");
		const base = nbOpen() ? nb.base : notesOpen() && notesModule ? (await notesModule).base() : panelPaperBase();
		if (!base) return;
		try {
			const reply = await post(`${BASE}/api/notebook/terminal`, { base });
			toast(`Terminal opened in ${reply.folder}`);
		} catch (error) { toast(error.message); }
	});
}

/* The rail: status line and thinking menu, the library tree, History per
   stage, the switch between the two stages, PDF drops and the rail's fold. */
import { $, BASE, esc, get, ICON_PENCIL, ICON_TRASH, PI_DEV_MARK_ALLOWED, post, state, toast, unbase } from "./core.js";
import { allowEntryTyping, authorsShort, chatIsAbout, closePanel, dismissEntryTyping, onePdfChat, RAIL_SUBS, railMemory, render, showConversationPdf, showLoading } from "./conversation.js";
import { confirmBox, ICON_FOLDER_SMALL, inputBox, redrawResults } from "./results.js";
import { renderOptions } from "./request.js";
import { chatLib, revealInLibrary } from "./paperchat.js";
import { activateTab, foldPanel, reportBox, setPopup, shell, shownFrame, showPanelAgain, showPdf, showReport } from "./panel.js";
import { showPaperInfo } from "./paperinfo.js";
import { closeNotes, notesModule, notesOpen, openNotes } from "./notesview.js";
import { nb, nbOpen, openNotebook, showNbPane } from "./notebook.js";
import { dropRowActs, HISTORY_SHORT, historyAll, isCollKey, loadCollections, loadHistory, renderIndexing, selChat, selOpen, selSvg, syncLibraryTicks } from "./library.js";
import { demoInfoHtml } from "./demo.js";

/* ---------------- rail ---------------- */
export async function loadState() {
	try { state.info = await get(BASE + "/api/state"); } catch (error) { $("status").innerHTML = `<span class="dot bad"></span>${esc(error.message)}`; return; }
	const info = state.info;
	const p = info.provider;
	// The brand mark: a plain Greek pi everywhere until pi.dev's permission
	// for its logo is confirmed; then the logo inside pi, the glyph standalone.
	const piDevMark = PI_DEV_MARK_ALLOWED && p.kind === "pi";
	document.querySelector(".brand .mark-pi").hidden = !piDevMark;
	document.querySelector(".brand .mark-glyph").hidden = piDevMark;
	// A local server that does not answer turns its dot red (the server
	// probes 127.0.0.1 addresses on every state read); remote services
	// are not probed.
	document.body.classList.toggle("demo", Boolean(info.demo));
	if (info.demo) {
		$("status").innerHTML = '<span class="dot"></span>Live demo · runs in your browser<br><span class="dot off"></span>AI models: installed version only';
		return;
	}
	// The thinking menu of the status line stays while it is open.
	if (thinkMenuOpen()) return;
	const dot = (reachable) => `<span class="dot ${reachable === false ? "bad" : ""}"></span>`;
	const level = p.thinking || "off";
	const thinkingPick = `<button type="button" class="thinkpick" data-thinking="${esc(level)}" aria-haspopup="menu" aria-expanded="false" title="Thinking of the Main LLM (the same as in Settings): above Off, answers can take much longer or break off on modest hardware">${esc(level)}</button>`;
	const down = (reachable, what) => (reachable === false ? ` <span class="down">-- not running: start ${what} first</span>` : "");
	const head = '<span class="statushead" title="The models of the paper chat, the paper reports and the search (Settings: Main LLM, Generation, Embedding). The notebook\'s model is set in the notebook\'s head.">Main models · paper chat, reports</span>';
	$("status").innerHTML = head + (p.model
		? `${dot(p.modelReachable)}model <b>${esc(p.model)}</b> ${esc(p.via)}${p.remote ? " (remote service)" : p.remote === false ? ", local" : ""} · <span class="nowrap">thinking ${thinkingPick}</span>${p.generateThinking && p.generateThinking !== (p.thinking || "off") ? `, synthesis ${esc(p.generateThinking)}` : ""}${down(p.modelReachable, "the model server")}<br>${dot(p.embeddingsReachable)}embeddings <b>${esc(p.embeddings)}</b>, ${esc(p.embeddingsVia)}${down(p.embeddingsReachable, "the embedding server")}`
		: `<span class="dot bad"></span>no model selected ${p.kind === "pi" ? "(choose one with /model in pi)" : "(set the generation model in Settings)"}<br>${dot(p.embeddingsReachable)}embeddings <b>${esc(p.embeddings)}</b>${down(p.embeddingsReachable, "the embedding server")}`);
}

// Thinking picked in the status line (a small menu above the word):
// saved like the Settings field.
export const THINKING_LEVELS = ["off", "low", "medium", "high"];
const thinkMenu = document.createElement("div");
const thinkMenuOpen = () => !thinkMenu.hidden;
function closeThinkMenu() {
	thinkMenu.hidden = true;
	const pick = $("status").querySelector("[data-thinking]");
	if (pick) pick.setAttribute("aria-expanded", "false");
}
export const historyOpen = () => $("hist-1").open || $("hist-2").open;

/** Pen: write a note; pen on a page: the paper has a note. */
export const ICON_NB = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/><path d="M10 12.5l-2 2 2 2M14 12.5l2 2-2 2"/></svg>';
export const ICON_NOTE_DOC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21H11"/><path d="M13 3l5 5v2"/><path d="M8.5 9h4M8.5 12.5h4"/><path d="M14 21h2.5l5-5-2.5-2.5-5 5z"/></svg>';
export const REPORT_ROW_TITLE = { write: "AI paper report: the AI model writes a report on this paper", open: "AI paper report: open this paper's report (a new one: Report button in its chat)" };
export const ICON_INFO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/></svg>';
export const ICON_REVEAL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';
/** The library as folders: each source folder with its subfolders (the
 * user's own structure), papers inside. */
/** The library's folder tree: each source folder with its subfolders,
 * papers in the folder that holds them. Shared by the rail and the chat
 * menu. */
/** The path separator a folder path uses (Windows paths carry "\\"). */
const sep = (path) => (path.includes("\\") && !path.includes("/") ? "\\" : "/");
export function libraryTree(papers, dirs, store, copies = []) {
	const split = (path) => path.split(/[\\/]/).filter(Boolean);
	const roots = [...dirs].sort((a, b) => b.length - a.length);
	const tree = new Map(dirs.map((dir) => [dir, { path: dir, children: new Map(), papers: [] }]));
	// A PDF whose file name the library already holds sits in its own
	// folder too: the same paper (same size), or a different PDF that
	// is not read (marked, never a source).
	const byBase = new Map(papers.map((paper) => [paper.base, paper]));
	const placed = [...papers, ...copies.filter((copy) => byBase.has(copy.base)).map((copy) => ({ ...byBase.get(copy.base), dir: copy.dir, copyOf: byBase.get(copy.base).dir, differs: !copy.same }))];
	for (const paper of placed) {
		const root = roots.find((dir) => paper.dir === dir || paper.dir.startsWith(dir + sep(dir)));
		if (!root) continue;
		let node = tree.get(root);
		for (const part of split(paper.dir.slice(root.length))) {
			if (!node.children.has(part)) node.children.set(part, { path: node.path + sep(root) + part, children: new Map(), papers: [] });
			node = node.children.get(part);
		}
		node.papers.push(paper);
	}
	// Copies came last: every folder in the library's order again (year, then file name).
	const byYear = (a, b) => (a.year || "").localeCompare(b.year || "") || a.base.localeCompare(b.base);
	const sortNode = (node) => { node.papers.sort(byYear); for (const child of node.children.values()) sortNode(child); };
	for (const node of tree.values()) sortNode(node);
	// PDFs added in the browser live in the store's inbox: "Added Documents".
	const isInbox = (dir) => Boolean(store) && dir === `${store}${sep(store)}inbox`;
	const nameOf = (dir) => {
		if (isInbox(dir)) return "Added Documents";
		const parts = split(dir);
		const last = parts[parts.length - 1] || dir;
		return last === "lit-selection" && parts.length > 1 ? `${parts[parts.length - 2]} / lit-selection` : last;
	};
	// The user's own folders first, the uploads last.
	const order = [...dirs.filter((dir) => !isInbox(dir)), ...dirs.filter(isInbox)];
	return { tree, nameOf, isInbox, order };
}
/** Every paper in a folder and its subfolders. */
export function papersUnder(node) {
	return [...node.papers.filter((paper) => !paper.differs), ...[...node.children.values()].flatMap(papersUnder)];
}
function libraryTreeHtml(papers, dirs, store, folders = [], copies = []) {
	const { tree, nameOf, isInbox, order } = libraryTree(papers, dirs, store, copies);
	const count = (node) => new Set(papersUnder(node).map((paper) => paper.base)).size;
	// Year and authors only where the metadata has them; else the file name.
	// A small box before every folder and paper ticks it as a source of
	// the paper chat; the title itself opens the PDF (and its chat).
	const embed = state.lib && state.lib.embeddingModel;
	const indexed = (paper) => Boolean(paper.index && (!embed || paper.index.model === embed));
	const noted = new Set((state.lib && state.lib.noted) || []);
	const nbs = new Set((state.lib && state.lib.notebooks) || []);
	const item = (paper) => {
		if (paper.differs) return `<div class="item paper differs" title="${esc(paper.dir)}${sep(paper.dir)}${esc(paper.base)}.pdf -- not read: a different PDF with this file name is already in the library (${esc(paper.copyOf)}). Rename this file to read it."><span>${esc(paper.base)}</span></div>`;
		const lead = [paper.year, authorsShort(paper.authors)].filter(Boolean).join(" ");
		const fresh = !indexed(paper);
		return `<a class="item paper ${fresh ? "noidx" : ""}" data-url="${esc(paper.pdfUrl)}" data-name="${esc(paper.base)}.pdf" data-base="${esc(paper.base)}" data-tip="${esc(paper.title || paper.base)}${fresh ? " (not indexed yet)" : ""}${paper.copyOf ? ` (same PDF also in ${esc(paper.copyOf)})` : ""}"${paper.copyOf ? ` data-copyof="${esc(paper.copyOf)}"` : ""}><label class="tickhit"><input type="checkbox" class="tick" data-tick-paper="${esc(paper.base)}" aria-label="Use as a source"></label><span>${lead ? `${esc(lead)} · ` : ""}${esc(paper.title || paper.base)}</span><span class="acts"><button type="button" class="newchat rchat${(state.paperHist.get(paper.base) || {}).chats ? " has" : ""}" data-row-chat="${esc(paper.base)}" title="AI paper chat: ask the AI model about this paper (continues its newest chat)" aria-label="AI paper chat">${selSvg("chat")}</button><button type="button" class="newchat rreport${(state.paperHist.get(paper.base) || {}).report ? " has" : ""}" data-row-report="${esc(paper.base)}" title="${(state.paperHist.get(paper.base) || {}).report ? REPORT_ROW_TITLE.open : REPORT_ROW_TITLE.write}" aria-label="AI paper report">${selSvg("report")}</button><button type="button" class="newchat note${noted.has(paper.base) ? " has" : ""}" data-note="${esc(paper.base)}" title="${noted.has(paper.base) ? "Open notes editor: your notes on this paper" : "Open notes editor: write notes on this paper"}" aria-label="Open notes editor">${ICON_NOTE_DOC}</button><button type="button" class="newchat nb${nbs.has(paper.base) ? " has" : ""}" data-nb="${esc(paper.base)}" title="${nbs.has(paper.base) ? "Open notebook: this paper's notebook" : "Open notebook: a marimo notebook on this paper"}" aria-label="Open notebook">${ICON_NB}</button><button type="button" class="newchat info" data-info="${esc(paper.base)}" title="About this paper: citations, journal, abstract" aria-label="About this paper">${ICON_INFO}</button></span></a>`;
	};
	const node = (entry, name, depth) => {
		const children = [...entry.children.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([part, child]) => node(child, part, depth + 1)).join("");
		return `<details class="lfolder" ${depth === 0 && dirs.length === 1 ? "open" : ""}><summary title="${esc(entry.path)}"><label class="tickhit"><input type="checkbox" class="tick" data-tick-folder="${esc(entry.path)}" aria-label="Use as a source"></label><span class="lname">${esc(name)}</span><span class="cnt">${count(entry)}</span><button type="button" class="reveal" data-reveal="${esc(entry.path)}" title="Show in the file manager" aria-label="Show in the file manager">${ICON_REVEAL}</button>${depth === 0 && !isInbox(entry.path) ? `<button type="button" class="reveal" data-unlink="${esc(entry.path)}" title="Remove from the library (the files stay where they are)" aria-label="Remove from the library">${ICON_TRASH}</button>` : ""}</summary>${children}${entry.papers.map(item).join("")}</details>`;
	};
	return order.map((dir) => node(tree.get(dir), nameOf(dir), 0)).join("");
}
/** The last part of a folder path (its name). */
export const lastPart = (path) => path.split(/[\\/]/).filter(Boolean).pop() || path;
/** PDF folders that no longer exist and were not found again next to
 * their old place (renamed elsewhere, moved, a drive not mounted):
 * listed so the user can point at the new place or remove them. */
function missingFoldersHtml(paths) {
	return paths.map((path) => `<div class="lmissing" title="${esc(path)} -- not found. Renamed or moved? Locate it, or remove it from the library."><span class="lname">${esc(lastPart(path))}</span><span class="cnt">not found</span><button type="button" class="reveal" data-relocate="${esc(path)}" title="Locate: choose the folder's new place" aria-label="Locate the folder">${ICON_FOLDER_SMALL}</button><button type="button" class="reveal" data-unlink="${esc(path)}" title="Remove from the library" aria-label="Remove from the library">${ICON_TRASH}</button></div>`).join("");
}
export async function loadLibrary() {
	const box = $("rail-library-list");
	try {
		const data = await get(BASE + "/api/library");
		state.lib = data;
		// Folders the reader opened stay open across the rebuild.
		const opened = new Set([...box.querySelectorAll("details.lfolder[open] > summary")].map((summary) => summary.title));
		const fresh = !box.querySelector("details.lfolder");
		box.innerHTML = (data.papers.length ? libraryTreeHtml(data.papers, data.dirs || [], data.store || "", data.folders || [], data.copies || []) : "") + missingFoldersHtml(data.missingFolders || []);
		for (const moved of data.renamedFolders || []) toast(`Folder found again: ${lastPart(moved.from)} → ${lastPart(moved.to)}`);
		const kept = fresh ? railMemory().folders : null;
		if (!fresh || kept) for (const details of box.querySelectorAll("details.lfolder")) details.open = (kept ? kept.includes(details.querySelector(":scope > summary").title) : opened.has(details.querySelector(":scope > summary").title));
		if (state.flash && Date.now() < state.flash.until) {
			for (const row of box.querySelectorAll("a.item.paper[data-base]")) {
				if (!state.flash.bases.has(row.dataset.base)) continue;
				row.classList.add("flash");
				for (let folder = row.closest("details.lfolder"); folder; folder = folder.parentElement.closest("details.lfolder")) folder.open = true;
			}
		}
		syncLibraryTicks();
		renderIndexing(data.indexing);
		filterLibrary();
		loadCollections();
	} catch (error) {
		box.innerHTML = `<div class="rail-note">${esc(error.message)}</div>`;
	}
}
/** Indexing progress: only the "not indexed yet" marks change, in place
 * (a rebuild of the tree under the pointer swallows clicks and ticks);
 * new or removed papers rebuild the list. */
export async function refreshIndexMarks() {
	const box = $("rail-library-list");
	let data;
	try { data = await get(BASE + "/api/library"); } catch { return; }
	const rows = new Map();
	for (const row of box.querySelectorAll("a.item.paper[data-base]")) rows.set(row.dataset.base, [...(rows.get(row.dataset.base) || []), row]);
	if (rows.size !== data.papers.length || data.papers.some((paper) => !rows.has(paper.base))) { loadLibrary(); return; }
	state.lib = data;
	const embed = data.embeddingModel;
	for (const paper of data.papers) {
		const fresh = !(paper.index && (!embed || paper.index.model === embed));
		for (const row of rows.get(paper.base)) {
			row.classList.toggle("noidx", fresh);
			row.dataset.tip = `${paper.title || paper.base}${fresh ? " (not indexed yet)" : ""}${row.dataset.copyof ? ` (same PDF also in ${row.dataset.copyof})` : ""}`;
		}
	}
	renderIndexing(data.indexing);
}
/** The sources are chosen in the library: open it, bring it into view
 * and let it light up for a moment. */
export function focusLibrary() {
	$("block-2").open = true;
	$("rail-library").open = true;
	loadLibrary();
	const box = $("rail-library");
	box.scrollIntoView({ block: "nearest", behavior: "smooth" });
	box.classList.remove("flash");
	void box.offsetWidth;
	box.classList.add("flash");
}
/** Find in the library: papers whose title, authors, year or file name
 * hold every typed word stay, with the folders around them (opened);
 * an empty box restores the tree as it was. */
function filterLibrary() {
	const box = $("rail-library-list");
	const words = $("lib-find").value.toLowerCase().split(/\s+/).filter(Boolean);
	const lib = chatLib();
	const byBase = new Map(lib.papers.map((paper) => [paper.base, paper]));
	if (!words.length) {
		for (const node of box.querySelectorAll(".lib-hidden")) node.classList.remove("lib-hidden");
		if (state.libOpenBefore) {
			for (const details of box.querySelectorAll("details.lfolder")) details.open = state.libOpenBefore.has(details.querySelector(":scope > summary").title);
			state.libOpenBefore = null;
		}
		return;
	}
	if (!state.libOpenBefore) state.libOpenBefore = new Set([...box.querySelectorAll("details.lfolder[open] > summary")].map((summary) => summary.title));
	for (const row of box.querySelectorAll("a.item.paper[data-base]")) {
		const paper = byBase.get(row.dataset.base) || {};
		const hay = [paper.title, (paper.authors || []).join(" "), paper.year, row.dataset.base, ...(paper.keywords || [])].join(" ").toLowerCase();
		row.classList.toggle("lib-hidden", !words.every((word) => hay.includes(word)));
	}
	for (const details of [...box.querySelectorAll("details.lfolder")].reverse()) {
		const any = details.querySelector("a.item.paper:not(.lib-hidden)");
		details.classList.toggle("lib-hidden", !any);
		details.open = Boolean(any);
	}
}

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wireRail() {
	thinkMenu.className = "exportmenu thinkmenu";
	thinkMenu.setAttribute("role", "menu");
	thinkMenu.hidden = true;
	document.body.appendChild(thinkMenu);
	$("status").addEventListener("click", (event) => {
		const pick = event.target.closest("button[data-thinking]");
		if (!pick) return;
		event.stopPropagation();
		if (thinkMenuOpen()) return closeThinkMenu();
		thinkMenu.innerHTML = THINKING_LEVELS.map((value) => `<button type="button" role="menuitemradio" aria-checked="${value === pick.dataset.thinking}" class="${value === pick.dataset.thinking ? "on" : ""}" data-level="${value}">${value}</button>`).join("");
		const box = pick.getBoundingClientRect();
		thinkMenu.style.left = `${Math.round(box.left)}px`;
		thinkMenu.style.bottom = `${Math.round(window.innerHeight - box.top + 4)}px`;
		thinkMenu.hidden = false;
		pick.setAttribute("aria-expanded", "true");
		thinkMenu.querySelector(".on")?.focus();
	});
	thinkMenu.addEventListener("click", async (event) => {
		const item = event.target.closest("[data-level]");
		if (!item) return;
		closeThinkMenu();
		try {
			await post(BASE + "/api/settings", { thinking: item.dataset.level });
			toast(`Thinking: ${item.dataset.level}`);
		} catch (error) { toast(error.message); }
		loadState();
	});
	document.addEventListener("click", (event) => { if (thinkMenuOpen() && !thinkMenu.contains(event.target)) closeThinkMenu(); });
	document.addEventListener("keydown", (event) => { if (event.key === "Escape" && thinkMenuOpen()) closeThinkMenu(); });
	$("lib-find").addEventListener("input", filterLibrary);
	$("lib-find").addEventListener("keydown", (event) => { if (event.key === "Escape") { $("lib-find").value = ""; filterLibrary(); } });
}

/* ---- History of stage 2: Chats | Notes | Notebooks ----
 * Notes and notebooks are listed per paper (or per shared folder of
 * several papers), newest change first; the trash deletes only that
 * kind, after a confirmation that names what is lost. */
export let histKind = "chats";
function syncHistKind() {
	for (const button of $("hist-2-kind").querySelectorAll("[data-hist-kind]")) {
		const on = button.dataset.histKind === histKind;
		button.classList.toggle("on", on);
		button.setAttribute("aria-pressed", String(on));
	}
}
/** The entries last shown, by key (for the delete confirmation). */
const workShown = new Map();
export async function loadWork() {
	const kind = histKind;
	const list = $("hist-2-list");
	let entries;
	try { entries = (await get(`${BASE}/api/${kind === "notes" ? "notes" : "notebook"}/entries`)).entries || []; } catch (error) { if (histKind === kind) list.innerHTML = `<div class="rail-note">${esc(error.message)}</div>`; return; }
	if (histKind !== kind) return;
	workShown.clear();
	for (const entry of entries) workShown.set(entry.key, entry);
	const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); };
	const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
	const trash = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
	const open = notesOpen() && notesModule ? state.notesKey : nbOpen() ? nb.base : null;
	const item = (entry) => {
		const extra = [entry.papers.length > 1 ? plural(entry.papers.length, "paper") : "", kind === "notebooks" && entry.notebooks > 1 ? plural(entry.notebooks, "notebook") : ""].filter(Boolean).join(" · ");
		const tip = entry.open ? `${entry.title}${entry.running ? " · running" : ""}` : `${entry.title} · the PDF is no longer in the library`;
		const current = entry.open && entry.open === open;
		return `<a class="item past work ${entry.open ? "" : "gone"} ${current ? "current" : ""}" data-work-key="${esc(entry.key)}"${entry.open ? ` data-work-open="${esc(entry.open)}"` : ""} title="${esc(tip)}"><span>${entry.running ? '<i class="dot" title="Running"></i>' : ""}${esc(entry.label)}</span><small>${esc(when(entry.updated))}${extra ? ` · ${esc(extra)}` : ""}</small><span class="acts">${entry.key.startsWith("@") ? `<button type="button" class="trash rename" data-work-rename="${esc(entry.key)}" data-name="${esc(entry.label)}" title="Rename this collection (its folder is named after it)" aria-label="Rename">${ICON_PENCIL}</button>` : ""}<button type="button" class="trash" data-work-del="${esc(entry.key)}" title="Delete ${kind === "notes" ? "these notes" : "this notebook folder"}" aria-label="Delete">${trash}</button></span></a>`;
	};
	const all = historyAll.has(kind) || entries.length <= HISTORY_SHORT + 2;
	const shown = all ? entries : entries.filter((entry, i) => i < HISTORY_SHORT || (entry.open && entry.open === open) || entry.running);
	const more = entries.length > HISTORY_SHORT + 2 ? `<button type="button" class="hist-more" data-hist-more="${kind}">${all ? "Show fewer" : `Show all ${entries.length}`}</button>` : "";
	list.innerHTML = shown.map(item).join("") + more;
}
/** Refresh the Notes or Notebooks list after a save or a new notebook
 * (at most every few seconds; only while that list is shown). */
let workTimer = 0;
export function refreshWork(kind) {
	if (histKind !== kind || !$("hist-2").open || workTimer) return;
	workTimer = setTimeout(() => { workTimer = 0; if (histKind === kind) loadWork(); }, 1500);
}
/** Close the notes or the notebook of a subject before it is deleted
 * (an open notepad would save it again). */
export async function closeWorkOf(kind, key) {
	if (kind === "notes" && notesOpen() && notesModule && state.notesKey === key) await closeNotes();
	if (kind === "notebooks" && nb.base === key) {
		nb.poll++;
		if (nbOpen()) showNbPane(false);
		const frame = $("nb-frame");
		frame.removeAttribute("src");
		delete frame.dataset.src;
		nb.base = null; nb.file = null; nb.info = null;
	}
}
async function deleteWork(kind, key) {
	const entry = workShown.get(key);
	if (!entry) return;
	const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
	const ok = kind === "notes"
		? await confirmBox("Delete these notes?", `${entry.label} -- the text${entry.images ? ` and ${plural(entry.images, "image")}` : ""} will be deleted. This cannot be undone. The PDF${entry.papers.length > 1 ? "s" : ""}, chats and notebooks stay.`, "Delete notes")
		: await confirmBox("Delete this notebook folder?", `${entry.label} -- ${plural(entry.notebooks, "notebook")} with everything in the folder (code, AGENTS.md) will be deleted${entry.running ? "; the running notebook stops first" : ""}. This cannot be undone. The PDF${entry.papers.length > 1 ? "s" : ""}, chats and notes stay.`, "Delete notebook folder");
	if (!ok) return;
	await closeWorkOf(kind, entry.open);
	try {
		await post(`${BASE}/api/${kind === "notes" ? "notes" : "notebook"}/delete`, { key });
		toast(kind === "notes" ? "Notes deleted." : "Notebook folder deleted.");
	} catch (error) { toast(error.message); }
	loadWork();
	loadLibrary();
	if (entry.open && isCollKey(entry.open)) loadCollections();
}
async function openWork(kind, key) {
	if (isCollKey(key)) await loadCollections();
	if (!state.lib) await loadLibrary();
	state.panelClosedByUser = false;
	if (kind === "notes") await openNotes(key); else await openNotebook(key);
	loadWork();
}
/** Look for new or changed PDFs in the library folders: the server
 * starts an index pass (new papers then rebuild the list). At most
 * once every few seconds unless forced (Settings button). */
let indexUpdateAt = 0;
export async function updateIndex(force) {
	if (!force && Date.now() - indexUpdateAt < 5_000) return;
	indexUpdateAt = Date.now();
	try { renderIndexing((await post(BASE + "/api/indexes/update")).indexing); } catch { /* the next opening tries again */ }
}

/** A paper's chat: its newest one continues (History), or a new one
 * starts (`fresh`, or no chat yet). */
export async function openPaperChat(base, fresh = false) {
	allowEntryTyping();
	let loaded = () => {};
	try {
		const current = !fresh && chatIsAbout(base);
		if (current) return;
		keepPlace();
		loaded = showLoading();
		const last = fresh ? null : ((await get(BASE + "/api/history")).history || []).find((entry) => entry.paper === base && !entry.current);
		state.dialog = last
			? await post(BASE + "/api/history/open", { id: last.id })
			: await post(BASE + "/api/dialog/new", { start: "synthesis", scope: [base] });
		loaded();
		render();
		loadHistory();
	} catch (error) { loaded(true); toast(error.message); }
}

// A stage block opens on click (its +, History and HTML reports); the
// block of the active stage opens by itself when the stage changes.
// "+": the current conversation stays in History, a new one starts at that stage.
export const startNew = async (start, { keepPanel = false } = {}) => {
	keepPlace();
	allowEntryTyping(); // a new conversation types its examples again
	// A running job keeps going in its own conversation (History marks it).
	// A new conversation starts without the PDF or report of the last one
	// (keepPanel: the PDF shown is one of the new chat's papers).
	try { state.dialog = await post(BASE + "/api/dialog/new", { start }); await closeNotes(); if (!keepPanel) closePanel(); render(); loadHistory(); } catch (error) { toast(error.message); }
};
/* ---- the two stages side by side ----
 * Each stage remembers the place it was left at: the conversation, open
 * notes or notebook, the PDF's position, the scroll position and a typed
 * but unsent request. A stage's title in the rail and Shift+Tab go back. */
const places = { 1: null, 2: null };
let lastStage = 1;
let stageBusy = false;
/** The stage on screen; null on the start screen. Notes and notebooks
 * belong to stage 2 whatever conversation lies under them. */
function stageHere() {
	if (notesOpen() || nbOpen()) return 2;
	const view = state.dialog;
	if (!view || document.querySelector(".chat").classList.contains("startscreen")) return null;
	return view.stage && view.stage.stage === 2 ? 2 : 1;
}
export function keepPlace() {
	const stage = stageHere();
	if (!stage || stageBusy) return;
	const answers = (state.dialog && state.dialog.answers) || {};
	const viewer = () => { try { return shownFrame().contentWindow.plrViewer.place(); } catch { return null; } };
	lastStage = stage;
	places[stage] = {
		id: state.dialog.id,
		scope: Array.isArray(answers.scope) && !answers.scopeLabel ? answers.scope : null,
		notes: notesOpen() ? state.notesKey : null,
		notesPlace: notesOpen() && state.notesApi ? state.notesApi.place() : null,
		notebook: nbOpen() ? nb.base : null,
		top: $("thread").scrollTop,
		input: $("input").value,
		// Not sent yet: the search options and the chat's chosen sources.
		options: state.options,
		chat: stage === 2 && !onePdfChat() ? state.chat : null,
		panel: stage === 2 && state.report && state.report.url ? {
			url: state.report.url,
			name: state.report.name,
			tab: state.activeTab,
			shown: !shell.classList.contains("no-report"),
			popup: reportBox.classList.contains("popup"),
			viewer: viewer(),
		} : null,
	};
}
/** Runs a step once it can work (a list or a PDF still loading), at most 5 s. */
export async function whenReady(step) {
	for (let i = 0; i < 50; i++) {
		try { if (step()) return; } catch { /* not there yet */ }
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}
function restorePanel(panel) {
	if (panel.tab && state.tabs.some((tab) => tab.id === panel.tab)) activateTab(panel.tab);
	else if (/^\/pdf\//.test(unbase(panel.url))) showPdf(panel.url);
	else if (!panel.tab) showReport(panel.url, panel.name);
	setPopup(panel.popup);
	if (panel.shown) showPanelAgain(); else foldPanel();
	if (panel.viewer) {
		const view = shownFrame();
		whenReady(() => view.contentWindow.plrViewer.goTo(panel.viewer));
	}
}
/** Go to a stage where it was left; after a page load both start empty. */
async function goStage(stage) {
	if (stageBusy || stageHere() === stage) return;
	keepPlace();
	stageBusy = true;
	const place = places[stage];
	const start = stage === 2 ? "synthesis" : "search";
	const loaded = showLoading();
	try {
		let view = null;
		state.autoCited = undefined; // the answers shown again are not replayed
		// An unsent conversation is in no History: it starts anew.
		if (place) view = await post(BASE + "/api/history/open", { id: place.id }).catch(() => null);
		if (!view) view = await post(BASE + "/api/dialog/new", { start, ...(place && place.scope ? { scope: place.scope } : {}) });
		await closeNotes();
		closePanel();
		loaded();
		allowEntryTyping();
		state.autoCited = undefined;
		$("input").value = place ? place.input : "";
		if (place) state.options = place.options;
		if (place && place.chat) { state.chat = place.chat; state.keepChat = true; }
		state.dialog = view;
		render();
		state.keepChat = false;
		loadHistory();
		$(`block-${stage}`).open = true;
		if (stage === 1) { renderOptions(false); closePanel(); }
		else if (place && place.panel) restorePanel(place.panel);
		else closePanel();
		if (place && place.notebook) await openNotebook(place.notebook);
		else if (place && place.notes) {
			await openNotes(place.notes);
			if (place.notesPlace) state.notesApi.goTo(place.notesPlace);
		}
		// The panel as it was: opening notes shows a folded one again.
		if (place && place.panel && !place.panel.shown) foldPanel();
		if (place && !place.notes && !place.notebook) {
			whenReady(() => { const thread = $("thread"); thread.scrollTop = place.top; return Math.abs(thread.scrollTop - place.top) < 2; });
		}
	} catch (error) { loaded(true); toast(error.message); }
	stageBusy = false;
}
/** Shift+Tab: to the other stage (from the start screen to the last one). */
function stageKey(event) {
	if (event.key !== "Tab" || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
	// Windows with fields keep the key for going one field back.
	if (document.querySelector("dialog[open]")) return;
	event.preventDefault();
	if (event.repeat) return;
	const here = stageHere();
	goStage(here ? 3 - here : lastStage);
}
/** The same key while a PDF or report in the panel has the focus. */
export function stageKeyIn(view) {
	try { view.contentDocument.addEventListener("keydown", stageKey); } catch { /* another origin */ }
}

/* Drag and drop: PDFs from the desktop go to the inbox (next to the
   history), then a chat over exactly these opens. */
let dragDepth = 0;
/** PDFs from the disk into the library's inbox; their basenames. */
export async function uploadPdfs(list) {
	const files = list.filter((file) => /\.pdf$/i.test(file.name) || file.type === "application/pdf");
	if (!files.length) { toast("Only PDF files can be added here."); return []; }
	const bases = [];
	// PDFs the library already holds (not copied again): shown where they are.
	const existing = [];
	bases.existing = existing;
	for (const file of files) {
		toast(`Adding ${file.name} ...`);
		try {
			const response = await fetch(`${BASE}/api/library/upload?name=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "content-type": "application/pdf" }, body: file });
			const data = await response.json().catch(() => ({}));
			if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
			bases.push(data.base);
			if (data.existing) existing.push(data.base);
		} catch (error) {
			toast(`${file.name}: ${error.message}`);
		}
	}
	return bases;
}
const hasFiles = (event) => Boolean(event.dataTransfer && [...event.dataTransfer.types].includes("Files"));
/* Narrow screens: the rail is a drawer (style.css), closed at start. */
const NARROW = window.matchMedia("(max-width: 48rem)");
const setRail = (open) => {
	shell.classList.toggle("rail-open", open);
	$("btn-rail").setAttribute("aria-expanded", String(open));
};
/** The package's citation (CITATION.cff; the concept DOI resolves to the latest version). */
export const CITE_TEXT = "Lindenberger, F. (2026). pi-literature-review [Computer software]. Zenodo. https://doi.org/10.5281/zenodo.22954995";
// Opens the data folder in the file manager (same launcher as the file cards).

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wireHistoryAndStages() {
	try { const kept = localStorage.getItem("plr-hist-kind"); if (kept === "notes" || kept === "notebooks") histKind = kept; } catch { /* no storage */ }
	syncHistKind();
	$("hist-2-kind").addEventListener("click", (event) => {
		const button = event.target.closest("[data-hist-kind]");
		if (!button || button.dataset.histKind === histKind) return;
		histKind = button.dataset.histKind;
		try { localStorage.setItem("plr-hist-kind", histKind); } catch { /* no storage */ }
		syncHistKind();
		// The other kind's entries go at once: until the new list arrives a
		// click would still open one of them.
		$("hist-2-list").innerHTML = "";
		loadHistory();
	});
	$("rail-library").addEventListener("toggle", () => { if ($("rail-library").open) { loadLibrary(); updateIndex(); } });
	{
		const kept = railMemory().subs;
		for (const id of RAIL_SUBS) if (kept[id]) $(id).open = true;
	}
	// Opening a folder in the library tree: fresh list + index pass. Clicks
	// on the tick box or the buttons in the folder row do not count.
	$("rail-library-list").addEventListener("click", (event) => {
		const summary = event.target.closest("details.lfolder > summary");
		if (!summary || event.target.closest("label, button, input")) return;
		if (summary.parentElement.open) return;
		loadLibrary();
		updateIndex();
	});
	document.querySelector(".rail").addEventListener("click", async (event) => {
		// The bar of a ticked row while several are ticked: the selection's actions.
		const selAct = event.target.closest("a.item.paper.selmode .acts button");
		if (selAct) {
			event.preventDefault();
			event.stopPropagation();
			dropRowActs();
			if ("rowChat" in selAct.dataset) selChat(false);
			else if ("rowReport" in selAct.dataset) selChat(true);
			else if ("note" in selAct.dataset) selOpen("notes");
			else if ("nb" in selAct.dataset) selOpen("notebook");
			return;
		}
		const more = event.target.closest("[data-hist-more]");
		if (more) {
			const n = /^\d+$/.test(more.dataset.histMore) ? Number(more.dataset.histMore) : more.dataset.histMore;
			if (historyAll.has(n)) historyAll.delete(n); else historyAll.add(n);
			loadHistory();
			return;
		}
		// A conversation's report or diagram: open it as a window; a search's
		// missing file is written first (the run unfiltered).
		const rep = event.target.closest("button.rep");
		if (rep) {
			event.preventDefault();
			event.stopPropagation();
			state.panelClosedByUser = false;
			if (rep.dataset.repUrl) { showReport(rep.dataset.repUrl, rep.dataset.repName); setPopup(true); return; }
			const run = rep.dataset.repRun; const kind = rep.dataset.repKind;
			const file = kind === "prisma" ? `${run}.prisma.svg` : `${run}.html`;
			rep.disabled = true;
			try {
				if (rep.classList.contains("new")) {
					await post(BASE + "/api/runs/report", { name: run, kind, rail: true });
					rep.classList.remove("new");
				}
				showReport(`${BASE}/files/lit-search/${encodeURIComponent(file)}`, file);
				setPopup(true);
			} catch (error) { toast(error.message); } finally { rep.disabled = false; }
			return;
		}
		const workRename = event.target.closest("button[data-work-rename]");
		if (workRename) {
			event.preventDefault();
			event.stopPropagation();
			const name = await inputBox("Rename the collection", workRename.dataset.name || "", "Rename");
			if (name === null || !name.trim() || name.trim() === workRename.dataset.name) return;
			try {
				await post(`${BASE}/api/collections/rename`, { key: workRename.dataset.workRename, name: name.trim() });
				loadWork();
			} catch (error) { toast(error.message); }
			return;
		}
		const workDel = event.target.closest("button.trash[data-work-del]");
		if (workDel) {
			event.preventDefault();
			event.stopPropagation();
			deleteWork(histKind, workDel.dataset.workDel);
			return;
		}
		const work = event.target.closest("a.item[data-work-key]");
		if (work) {
			event.preventDefault();
			if (work.dataset.workOpen) openWork(histKind, work.dataset.workOpen);
			return;
		}
		const del = event.target.closest("button.trash[data-del]");
		if (del) {
			event.preventDefault();
			event.stopPropagation();
			if (!confirm("Delete this conversation? Its reports and PDFs on disk stay.")) return;
			try {
				const result = await post(BASE + "/api/history/delete", { id: del.dataset.del });
				state.dialog = result.dialog;
				render();
				loadHistory();
				toast(result.deleted ? "Conversation deleted." : "Nothing to delete.");
			} catch (error) { toast(error.message); }
			return;
		}
		const past = event.target.closest("a.item[data-history]");
		if (past) {
			event.preventDefault();
			keepPlace();
			const loaded = showLoading();
			try {
				const view = await post(BASE + "/api/history/open", { id: past.dataset.history });
				await closeNotes();
				loaded();
				state.dialog = view;
				render();
				loadHistory();
				showConversationPdf();
			} catch (error) { loaded(true); toast(error.message); }
			return;
		}
		const info = event.target.closest("[data-info]");
		if (info) { event.preventDefault(); event.stopPropagation(); showPaperInfo(info.dataset.info); return; }
		// A paper row's "AI paper chat": its PDF and its newest chat (as the
		// title); "AI paper report": a new chat over this paper that writes one.
		const rowAct = event.target.closest("[data-row-chat], [data-row-report]");
		if (rowAct) {
			event.preventDefault();
			event.stopPropagation();
			const row = rowAct.closest("a.item.paper");
			const base = rowAct.dataset.rowChat || rowAct.dataset.rowReport;
			state.panelClosedByUser = false;
			// A written report opens as it is (over the view at hand); only a
			// paper without one starts a new chat that writes it.
			const written = rowAct.dataset.rowReport && !(row && row.classList.contains("selmode")) ? (state.paperHist.get(base) || {}).report : null;
			if (written) { showReport(written.url, written.name); setPopup(true); return; }
			if (row && row.dataset.url) showPdf(row.dataset.url);
			if (rowAct.dataset.rowChat) await closeNotes();
			if (rowAct.dataset.rowChat) openPaperChat(base);
			else selChat(true, base);
			return;
		}
		// The pen, or a paper title while the notepad is open: that paper's
		// notes beside its PDF.
		const nbButton = event.target.closest("[data-nb]");
		if (nbButton) {
			event.preventDefault();
			event.stopPropagation();
			openNotebook(nbButton.dataset.nb);
			return;
		}
		const pen = event.target.closest("[data-note]");
		const titleInNotes = !pen && notesOpen() && event.target.closest("a.item.paper[data-base] > span:not(.acts)");
		if (pen || titleInNotes) {
			event.preventDefault();
			event.stopPropagation();
			openNotes(pen ? pen.dataset.note : titleInNotes.closest("a.item.paper").dataset.base);
			return;
		}
		const item = event.target.closest("a.item[data-url]");
		if (!item || event.target.closest(".tickhit")) return;
		// A paper row opens from its title or its "+" only: a click beside
		// the small box must not open a chat (that would drop the ticks).
		if (item.classList.contains("paper") && !event.target.closest("a.item.paper > span:not(.acts), [data-newchat]")) { event.preventDefault(); return; }
		event.preventDefault();
		state.panelClosedByUser = false;
		// The "+" (a new chat) loads the PDF anew, without the marks of the last chat.
		if (/^\/pdf\//.test(unbase(item.dataset.url))) showPdf(item.dataset.url, Boolean(event.target.closest("[data-newchat]")));
		else showReport(item.dataset.url, item.dataset.name);
		// A paper of the library: its last chat continues (the newest one in
		// History); the "+" on the row, or a paper without a chat, starts a new one.
		if (item.dataset.base) openPaperChat(item.dataset.base, Boolean(event.target.closest("[data-newchat]")));
	});
	document.addEventListener("keydown", stageKey);
	for (const stage of [1, 2]) {
		const block = $(`block-${stage}`);
		$(`stage-${stage}`).addEventListener("click", (event) => {
			event.preventDefault();
			// The arrow folds; so does the title of the stage on screen.
			if (event.target.closest(".stagefold") || stageHere() === stage) { block.open = !block.open; return; }
			block.open = true;
			if (NARROW.matches) setRail(false);
			goStage(stage);
		});
	}
	/* The sidebar folds away and comes back by the handle on its right
	   border (at the left edge while folded); kept per browser. */
	(() => {
		const button = $("btn-rail-fold");
		const set = (off) => {
			shell.classList.toggle("rail-off", off);
			button.title = off ? "Show the sidebar" : "Hide the sidebar";
			button.setAttribute("aria-label", button.title);
			if (off) dropRowActs();
			try { if (off) localStorage.setItem("plr-rail-off", "1"); else localStorage.removeItem("plr-rail-off"); } catch { /* storage blocked */ }
			window.dispatchEvent(new Event("resize"));
		};
		button.addEventListener("click", () => set(!shell.classList.contains("rail-off")));
		try { if (localStorage.getItem("plr-rail-off")) set(true); } catch { /* storage blocked */ }
	})();
	/* The rail's width: drag its right edge (10-30 rem); kept per browser. */
	(() => {
		const handle = $("rail-resize");
		const apply = (px) => { shell.style.setProperty("--rail-w", `${Math.round(px)}px`); };
		try { const saved = Number(localStorage.getItem("plr-rail-w")); if (saved > 0) apply(saved); } catch { /* storage blocked */ }
		handle.addEventListener("pointerdown", (event) => {
			event.preventDefault();
			handle.setPointerCapture(event.pointerId);
			handle.classList.add("on");
			const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
			const move = (e) => apply(Math.min(30 * rem, Math.max(10 * rem, e.clientX)));
			const up = () => {
				handle.classList.remove("on");
				handle.removeEventListener("pointermove", move);
				try { localStorage.setItem("plr-rail-w", String(parseFloat(shell.style.getPropertyValue("--rail-w")))); } catch { /* fine */ }
			};
			handle.addEventListener("pointermove", move);
			handle.addEventListener("pointerup", up, { once: true });
		});
		handle.addEventListener("dblclick", () => { shell.style.removeProperty("--rail-w"); try { localStorage.removeItem("plr-rail-w"); } catch { /* fine */ } });
	})();
	document.addEventListener("dragenter", (event) => { if (!hasFiles(event)) return; event.preventDefault(); dragDepth++; $("dropzone").hidden = false; });
	document.addEventListener("dragover", (event) => { if (!hasFiles(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = "copy"; });
	document.addEventListener("dragleave", (event) => { if (!hasFiles(event)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $("dropzone").hidden = true; });
	document.addEventListener("drop", async (event) => {
		if (!hasFiles(event)) return;
		event.preventDefault();
		dragDepth = 0;
		$("dropzone").hidden = true;
		const bases = await uploadPdfs([...event.dataTransfer.files]);
		if (!bases.length) return;
		allowEntryTyping();
		try {
			state.dialog = await post(BASE + "/api/dialog/new", { start: "synthesis", scope: bases });
			render();
			loadHistory();
			showConversationPdf();
			if (bases.existing.length) await revealInLibrary(bases.existing);
			else if ($("rail-library").open) loadLibrary();
		} catch (error) {
			toast(error.message);
		}
	});
	$("input").addEventListener("pointerdown", dismissEntryTyping);
	$("input").addEventListener("keydown", dismissEntryTyping);
	$("btn-rail").addEventListener("click", () => setRail(!shell.classList.contains("rail-open")));
	$("rail-backdrop").addEventListener("click", () => setRail(false));
	// Choosing an entry closes the drawer; ticks, trash and info buttons keep it open.
	$("rail").addEventListener("click", (event) => {
		if (!NARROW.matches) return;
		const target = event.target;
		if (target.closest(".tickhit, .trash, [data-info], [data-reveal], [data-unlink]")) return;
		if (target.closest("a.item, #btn-new-search, #btn-new-chat, #brand-home")) setRail(false);
	});
	NARROW.addEventListener("change", () => setRail(false));
	$("btn-new-search").addEventListener("click", () => startNew("search"));
	$("btn-new-chat").addEventListener("click", () => startNew("synthesis"));
	// The package name returns to the start screen (a new conversation; the current one stays in History).
	$("brand-home").addEventListener("click", () => startNew());
	// Info: where the data goes and which sources are asked, from the server's state.
	$("btn-info").addEventListener("click", () => {
		const pop = $("info-pop");
		if (!pop.hidden) { pop.hidden = true; return; }
		if (state.info && state.info.demo) {
			pop.innerHTML = demoInfoHtml();
			pop.hidden = false;
			return;
		}
		const p = state.info && state.info.provider;
		const model = p && p.model ? `${esc(p.model)}${p.remote ? " (a remote service: the passages you ask about go there)" : " (local)"}` : "none selected yet";
		pop.innerHTML = `<p><b>Where your data goes.</b> Search queries go to arXiv, Crossref and OpenAlex (open, no account; Semantic Scholar only with a free key). Your PDFs stay on this machine. LLM: ${model}. Embeddings: ${esc(p ? p.embeddings : "")}, local.</p><p><b>Citations</b> are inserted and checked by code, never written by the model.</p><p><b>Downloads</b> are legal open access only; restricted papers are listed with a browser link.</p><p><b>License.</b> Free and open source under the MIT License: use, change and share it, also commercially, as long as the copyright notice stays. <a href="https://github.com/flindenberger/pi-literature-review/blob/main/LICENSE" target="_blank" rel="noopener">LICENSE</a></p><p class="cite"><b>Another browser.</b> This page opens only through its full address with the access key; copy it into any other browser.<button type="button" class="ibtn" id="btn-link-copy" title="Copy the full address with its access key">Copy link</button></p><p class="cite"><b>How to cite.</b> If this tool supports your academic work, please cite it:<span class="ref" id="cite-text">${esc(CITE_TEXT)}</span><button type="button" class="ibtn" id="btn-cite-copy" title="Copy the citation">Copy</button></p>`;
		pop.hidden = false;
		// Fetched now, so the copy click itself writes at once.
		state.fullAddress = "";
		get(BASE + "/api/address").then((data) => { state.fullAddress = data.url || ""; }).catch(() => {});
	});
	$("info-pop").addEventListener("click", async (event) => {
		if (event.target.closest("#btn-link-copy")) {
			try {
				const url = state.fullAddress || (await get(BASE + "/api/address")).url;
				await navigator.clipboard.writeText(url);
				toast("Link copied. Paste it into the other browser; it changes when Pi or the server restarts.");
			} catch { toast("Copying is blocked here; the full address is printed in Pi."); }
			return;
		}
		if (!event.target.closest("#btn-cite-copy")) return;
		try { await navigator.clipboard.writeText(CITE_TEXT); toast("Citation copied."); }
		catch { toast("Copying is blocked here; select the text instead."); }
	});
	document.addEventListener("click", (event) => { if (!event.target.closest("#btn-info") && !event.target.closest("#info-pop")) $("info-pop").hidden = true; });
	// An open sort menu closes on a click anywhere else.
	document.addEventListener("click", (event) => {
		if (event.target.closest(".sortwrap")) return;
		for (const [name, entry] of state.results) if (entry.sortOpen) { entry.sortOpen = false; redrawResults(name); }
	});
}

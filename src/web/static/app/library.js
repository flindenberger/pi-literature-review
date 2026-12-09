/* The library's selection: PDF folders, ticks, the button bar of a row,
   the selection's menu and the shared folders of several papers. */
import { $, BASE, esc, get, post, state, toast } from "./core.js";
import { confirmBox, REPORT_ACTIONS } from "./results.js";
import { chatLib, chatTicksChanged, freshChat, isInside, paperShort, reportPartsBox, scopeOf } from "./paperchat.js";
import { syncScopeTabs } from "./panel.js";
import { histKind, ICON_NB, ICON_NOTE_DOC, lastPart, loadLibrary, loadWork, REPORT_ROW_TITLE, startNew } from "./rail.js";
import { panelPaperBase } from "./paperinfo.js";
import { openNotes } from "./notesview.js";
import { openNotebook } from "./notebook.js";
import { openSettingsAt } from "./settings.js";
import { installBox, isDemo } from "./demo.js";

/** Add a PDF folder: the system's folder window, else the typed path in Settings. */
export async function addFolder(path) {
	try {
		let chosen = path;
		if (!chosen) {
			const picked = await post(BASE + "/api/folders/pick", { purpose: "pdf" });
			chosen = picked.path;
			if (!chosen) return false;
		}
		await post(BASE + "/api/folders/add", { path: chosen });
		toast(`Added ${chosen}`);
		loadLibrary();
		return true;
	} catch (error) {
		if (/no folder window/.test(error.message)) { openSettingsAt("set-folder-path"); return false; }
		toast(error.message);
		return false;
	}
}
/** The rail's boxes show the selection (not the chat's sources): a
 * ticked folder ticks everything under it; those ticks stay clickable
 * (untickInside). */
export function syncLibraryTicks() {
	const c = state.sel;
	syncSelCount();
	resyncRowActs();
	const box = $("rail-library-list");
	const ticked = (path) => !c.whole && [...c.folders].some((folder) => path === folder || isInside(path, folder));
	box.classList.toggle("has-ticks", c.whole || c.folders.size > 0 || c.papers.size > 0);
	for (const input of box.querySelectorAll("input[data-tick-folder]")) {
		const path = input.dataset.tickFolder;
		const under = !c.whole && [...c.folders].some((folder) => isInside(path, folder));
		input.checked = c.whole || ticked(path) || under;
	}
	for (const input of box.querySelectorAll("input[data-tick-paper]")) {
		const folder = input.closest("details.lfolder");
		const under = folder && ticked(folder.querySelector(":scope > summary input[data-tick-folder]").dataset.tickFolder);
		input.checked = c.whole || under || c.papers.has(input.dataset.tickPaper);
	}
}
/** A paper or subfolder unticked inside a ticked folder (or the whole
 * library): the folder's tick becomes ticks of everything else in it,
 * level by level down to the unticked item. True when it applied. */
function untickInside(input) {
	const c = state.sel;
	const item = input.closest(input.dataset.tickFolder ? "details.lfolder" : "a.item.paper");
	const folderOf = (details) => details.querySelector(":scope > summary input[data-tick-folder]").dataset.tickFolder;
	const chain = [item];
	let top = null;
	for (let details = item.parentElement.closest("details.lfolder"); details; details = details.parentElement.closest("details.lfolder")) {
		chain.push(details);
		if (c.folders.has(folderOf(details))) { top = details; break; }
	}
	if (!top && !c.whole) return false;
	if (top) c.folders.delete(folderOf(top));
	else {
		c.whole = false;
		for (const details of $("rail-library-list").querySelectorAll(":scope > details.lfolder")) if (details !== chain[chain.length - 1]) c.folders.add(folderOf(details));
	}
	for (let level = 1; level < chain.length; level++) {
		const parent = chain[level];
		const keep = chain[level - 1];
		for (const child of parent.querySelectorAll(":scope > details.lfolder")) if (child !== keep) c.folders.add(folderOf(child));
		for (const row of parent.querySelectorAll(":scope > a.item.paper[data-base]")) if (row !== keep) c.papers.add(row.dataset.base);
	}
	if (!input.dataset.tickFolder) c.papers.delete(input.dataset.tickPaper);
	return true;
}
/** After a tick: a folder whose papers and subfolders are now all
 * ticked one by one becomes one folder tick, level by level upwards. */
function tickUpwards(input) {
	const c = state.sel;
	const folderOf = (details) => details.querySelector(":scope > summary input[data-tick-folder]").dataset.tickFolder;
	for (let parent = input.closest(input.dataset.tickFolder ? "details.lfolder" : "a.item.paper").parentElement.closest("details.lfolder"); parent; parent = parent.parentElement.closest("details.lfolder")) {
		const folders = [...parent.querySelectorAll(":scope > details.lfolder")].map(folderOf);
		const papers = [...parent.querySelectorAll(":scope > a.item.paper[data-base]")].map((row) => row.dataset.base);
		if (!folders.length && !papers.length) return;
		if (!folders.every((path) => c.folders.has(path)) || !papers.every((base) => c.papers.has(base))) return;
		for (const path of folders) c.folders.delete(path);
		for (const base of papers) c.papers.delete(base);
		c.folders.add(folderOf(parent));
	}
}
/** Background indexing in the rail: "indexing 34/87" with a thin bar
 * while a pass runs; nothing once it is done. */
export function renderIndexing(status) {
	const line = $("rail-indexing");
	if (!line) return;
	state.indexing = status || null;
	const on = Boolean(status && status.running && status.total > status.done);
	line.hidden = !on;
	if (!on) return;
	line.title = status.current ? `Indexing ${status.current}` : "Indexing the library";
	line.querySelector("span").textContent = `indexing ${status.done}/${status.total}`;
	line.querySelector("i").style.width = `${Math.round((100 * status.done) / Math.max(1, status.total))}%`;
}
/** A tick in the rail only selects: nothing else changes (the chat,
 * its sources and the PDF stay). The counter next to "Library" offers
 * what to do with the selection. */
// A paper row's buttons leave the row on hover and sit as a small bar just
// outside the rail, level with the row (style.css .acts-on), so the title
// keeps its full width. The bar is position: fixed; its place comes from the
// row. It goes 300 ms after the pointer leaves row and bar, so the pointer
// can cross the rail's edge and scrollbar to reach it.
let actsRow = null, actsTimer = 0;
function placeRowActs(row) {
	const rail = row.closest(".rail");
	if (!rail) return;
	const r = row.getBoundingClientRect();
	row.style.setProperty("--acts-x", `${rail.getBoundingClientRect().right - 1}px`);
	row.style.setProperty("--acts-y", `${r.top + r.height / 2}px`);
}
// The row's full title as a quiet tip: only after the pointer rests 1.5 s
// on the row, and only when the title is cut off or the paper is not
// indexed yet (the browser's own title tooltip cannot be delayed).
let tipTimer = 0;
const rowTip = document.createElement("div");
function armRowTip(row) {
	clearTimeout(tipTimer);
	rowTip.hidden = true;
	tipTimer = setTimeout(() => {
		const span = row.querySelector(":scope > span");
		if (!row.isConnected || !span || !row.dataset.tip) return;
		if (span.scrollWidth <= span.clientWidth && !row.classList.contains("noidx")) return;
		const rail = row.closest(".rail"), r = row.getBoundingClientRect();
		rowTip.textContent = row.dataset.tip;
		rowTip.style.left = `${(rail ? rail.getBoundingClientRect().right : r.right) + 6}px`;
		rowTip.style.top = `${r.bottom + 6}px`;
		rowTip.hidden = false;
	}, 1500);
}
export function dropRowActs() {
	if (actsRow) { actsRow.classList.remove("acts-on"); setSelMode(actsRow, null); }
	actsRow = null;
	clearTimeout(tipTimer);
	rowTip.hidden = true;
	showComb(false);
}
/* A ticked paper while several are ticked: its bar acts on the whole
   selection. It starts with "n selected", and a comb at the rail's edge
   links the ticked rows in view (a tooth per ticked row, a line to the bar). */
const selComb = document.createElementNS("http://www.w3.org/2000/svg", "svg");
// An SVG element has no `hidden` property (only HTML elements do): the attribute itself.
function showComb(on) { selComb.toggleAttribute("hidden", !on); }
const SEL_TITLES = { rowChat: "AI paper chat: ask the AI model about the selected papers", rowReport: "AI paper report: the AI model writes a report on the selected papers", note: "Open notes editor: the shared notes of the selected papers", nb: "Open notebook: a shared marimo notebook on the selected papers" };
/** The selection when this row is one of 2 or more ticked papers. */
function rowSelection(row) {
	const pick = selScope();
	return pick.count >= 2 && pick.bases.includes(row.dataset.base) ? pick : null;
}
function setSelMode(row, pick) {
	row.classList.toggle("selmode", Boolean(pick));
	const acts = row.querySelector(".acts");
	if (!acts) return;
	let badge = acts.querySelector(".selbadge");
	if (pick) {
		if (!badge) { badge = document.createElement("span"); badge.className = "selbadge"; acts.prepend(badge); }
		badge.textContent = `${pick.count} selected`;
	} else if (badge) badge.remove();
	for (const button of acts.querySelectorAll("button")) {
		const kind = Object.keys(SEL_TITLES).find((key) => key in button.dataset);
		if (!kind) continue;
		if (pick) { if (!button.dataset.ownTitle) button.dataset.ownTitle = button.title; button.title = SEL_TITLES[kind]; }
		else if (button.dataset.ownTitle) { button.title = button.dataset.ownTitle; delete button.dataset.ownTitle; }
	}
}
/** Selection mode for the hovered row: badge, comb, the bar right of the comb. */
function syncSelBar(row) {
	const pick = rowSelection(row);
	setSelMode(row, pick);
	if (!pick) { showComb(false); return; }
	const rail = row.closest(".rail");
	if (!rail) return;
	const box = rail.getBoundingClientRect();
	const mid = (el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; };
	const ys = [...$("rail-library-list").querySelectorAll("a.item.paper")]
		.filter((el) => el.offsetParent && pick.bases.includes(el.dataset.base))
		.map(mid).filter((y) => y >= box.top && y <= box.bottom);
	const at = mid(row);
	if (!ys.includes(at)) ys.push(at);
	const top = Math.min(...ys), bottom = Math.max(...ys);
	// Dots on the rail's border line, the comb just outside it (clear of the scrollbar).
	const x0 = 4, x1 = 10, x2 = 16;
	selComb.style.left = `${box.right - 1 - x0}px`;
	selComb.setAttribute("width", "24");
	selComb.setAttribute("height", String(Math.ceil(window.innerHeight)));
	const teeth = ys.map((y) => `M${x0} ${y}H${x1}`).join("");
	selComb.innerHTML = `<path d="M${x1} ${top}V${bottom}${teeth}M${x1} ${at}H${x2}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>${ys.map((y) => `<circle cx="${x0}" cy="${y}" r="2" fill="currentColor"/>`).join("")}`;
	showComb(true);
	row.style.setProperty("--acts-x", `${box.right - 1 - x0 + x2}px`);
}
/** The pointer left the hovered row (not into its bar): the bar goes at
 * once, unless the pointer heads right, level with the row, towards the
 * bar -- then it has 300 ms to get there. */
function leaveRowActs(event) {
	if (!actsRow) return;
	const r = actsRow.getBoundingClientRect();
	const towardsBar = actsRow.isConnected && event.clientX >= r.right - 4 && event.clientY >= r.top - 6 && event.clientY <= r.bottom + 6;
	if (towardsBar) actsTimer = setTimeout(dropRowActs, 300);
	else dropRowActs();
}
/** Ticks changed under the hovered row: its bar and comb follow. */
function resyncRowActs() {
	if (!actsRow) return;
	if (!actsRow.isConnected) { dropRowActs(); return; }
	placeRowActs(actsRow);
	syncSelBar(actsRow);
}
/* ---------------- the selection's menu ---------------- */
/** A filled four-point spark at (x, y): marks the actions a language model does. */
const spark = (x, y, r = 3.4) => `<path fill="currentColor" stroke="none" d="M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}z"/>`;
const SEL_ICON = {
	// The chat tab's bubble, moved down-left, with the spark.
	chat: `<path transform="translate(-1.5 1.5)" d="M20 12a7.5 7.5 0 0 1-11 6.6L4 20l1.4-4.5A7.5 7.5 0 1 1 20 12z"/>${spark(19.6, 4.2)}`,
	report: `<path d="M4 2.8h8l3.5 3.5v14.9H4z"/><path d="M12 2.8v3.5h3.5M6.5 11.5h6.5M6.5 15h6.5M6.5 18.5h4"/>${spark(19.6, 4.2)}`,
};
export const selSvg = (key) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${SEL_ICON[key]}</svg>`;
const CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
export const selScope = () => scopeOf(state.sel);
/** The counter next to "Library" and its clear button: shown from one selected PDF on. */
function syncSelCount() {
	const button = $("sel-count");
	if (!button) return;
	const n = selScope().count;
	button.hidden = !n;
	$("sel-clear").hidden = !n;
	button.innerHTML = `${n}${CHEVRON}`;
	button.title = `${n} selected`;
	button.setAttribute("aria-label", `${n} selected: what to do with them`);
	if (!n) closeSelMenu();
}
function closeSelMenu() {
	const menu = document.getElementById("selmenu");
	if (menu) menu.remove();
	$("sel-count").setAttribute("aria-expanded", "false");
}
/** Same papers, any order. */
const sameSet = (a, b) => a.length === b.length && a.every((item) => b.includes(item));
function selMenuHtml() {
	const pick = selScope();
	const item = (act, icon, label, title) => `<button type="button" role="menuitem" data-sel="${act}" title="${esc(title)}">${icon}<span>${esc(label)}</span></button>`;
	const these = pick.count === 1 ? "this paper" : `these ${pick.count} papers`;
	return [
		`<div class="mh">${esc(`${pick.count} selected`)}</div>`,
		item("chat", selSvg("chat"), "AI paper chat", `Ask the AI model about ${these}; answers cite the PDF pages`),
		item("report", selSvg("report"), "AI paper report", `The AI model writes a report on ${these}`),
		"<hr>",
		item("notes", ICON_NOTE_DOC, "Open notes editor", `Your notes on ${these}`),
		item("notebook", ICON_NB, "Open notebook", `A marimo notebook on ${these}`),
		"<hr>",
		item("bibtex", ICON_BIBTEX, "BibTeX for LaTeX", `Citation entries of ${these} for LaTeX / Overleaf, from the DOI registry`),
	].join("");
}
function openSelMenu() {
	closeSelMenu();
	const button = $("sel-count");
	const menu = document.createElement("div");
	menu.id = "selmenu";
	menu.className = "selmenu";
	menu.setAttribute("role", "menu");
	menu.innerHTML = selMenuHtml();
	document.body.appendChild(menu);
	const at = button.getBoundingClientRect();
	menu.style.top = `${Math.round(at.bottom + 4)}px`;
	menu.style.left = `${Math.round(Math.min(at.left, window.innerWidth - menu.offsetWidth - 8))}px`;
	button.setAttribute("aria-expanded", "true");
	const first = menu.querySelector("button");
	if (first) first.focus();
}
const ICON_BIBTEX = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4C7 4 7 5 7 7v2c0 1.5-1 2.5-2.5 3C6 12.5 7 13.5 7 15v2c0 2 0 3 2 3M15 4c2 0 2 1 2 3v2c0 1.5 1 2.5 2.5 3-1.5.5-2.5 1.5-2.5 3v2c0 2 0 3-2 3"/></svg>';
/** "BibTeX for LaTeX": the selected papers' entries (from the DOI
 * registry, else the library record) in a window with their keys, to
 * copy or to download as references.bib. */
async function selBibtex() {
	const pick = selScope();
	if (!pick.count) return;
	if (isDemo()) return installBox("BibTeX for LaTeX", "The BibTeX export asks the DOI registry from your computer: install pi-literature-review to use it.");
	let box = document.getElementById("bibbox");
	if (!box) { box = document.createElement("dialog"); box.id = "bibbox"; box.className = "modal bibbox"; document.body.appendChild(box); }
	const head = (n) => `<h3 class="wtitle">${ICON_BIBTEX}BibTeX · ${n} ${n === 1 ? "paper" : "papers"}</h3>`;
	box.innerHTML = `${head(pick.count)}<div class="biblist"><div class="bibwait">Asking the DOI registry ...</div></div><div class="modal-actions"><button type="button" data-bib="close">Close</button></div>`;
	box.onclick = (event) => { if (event.target.closest("[data-bib=close]")) box.close(); };
	box.showModal();
	let reply;
	try { reply = await post(BASE + "/api/bibtex", { bases: pick.bases }); } catch (error) {
		box.querySelector(".biblist").innerHTML = `<div class="bibwait">${esc(error.message)}</div>`;
		return;
	}
	if (!box.open) return;
	const row = (entry) => {
		const copies = entry.bases.length > 1 ? ` (${entry.bases.length} PDFs, same DOI)` : "";
		const tip = entry.from === "record" ? `${entry.bases[0]}: ${entry.doi ? "the DOI registry did not answer" : "no DOI"} -- built from the library's own details (no journal, volume or pages)` : `${entry.title} · doi:${entry.doi}${copies}`;
		return `<div class="bibrow${entry.from === "record" ? " warn" : ""}" title="${esc(tip)}"><code>${esc(entry.key)}</code><span>${esc(entry.title)}${entry.from === "record" ? (entry.doi ? " · no registry answer" : " · no DOI") : esc(copies)}</span></div>`;
	};
	box.innerHTML = `${head(reply.entries.length)}<div class="biblist">${reply.entries.map(row).join("")}</div><div class="modal-actions"><button type="button" class="primary" data-bib="download">Download references.bib</button><button type="button" data-bib="copy">Copy</button><button type="button" data-bib="close">Close</button></div>`;
	box.onclick = async (event) => {
		const button = event.target.closest("[data-bib]");
		if (!button) return;
		if (button.dataset.bib === "close") { box.close(); return; }
		if (button.dataset.bib === "copy") {
			try { await navigator.clipboard.writeText(reply.text); toast("BibTeX copied"); } catch (error) { toast(error.message); }
			return;
		}
		const link = document.createElement("a");
		link.href = URL.createObjectURL(new Blob([reply.text], { type: "application/x-bibtex" }));
		link.download = "references.bib";
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
	};
}
/** The selection as chat sources (a copy: later ticks do not change them). */
export const selAsChat = () => ({ ...freshChat(), folders: new Set(state.sel.folders), papers: new Set(state.sel.papers) });
/** "AI paper chat" / "AI paper report": a new library chat over the selection.
 * The PDF on the right stays when it is one of the selected papers. */
export async function selChat(report, only = "") {
	const pick = only ? { count: 1, bases: [only] } : selScope();
	if (!pick.count) return;
	const shown = only || panelPaperBase();
	state.keepChat = true;
	state.chat = only ? { ...freshChat(), papers: new Set([only]) } : selAsChat();
	await startNew("synthesis", { keepPanel: Boolean(shown && pick.bases.includes(shown)) });
	chatTicksChanged();
	syncScopeTabs();
	if (!report) { $("input").focus(); return; }
	const parts = await reportPartsBox({ write: true });
	if (!parts) return;
	state.chat.reportPick = parts;
	$("composer").requestSubmit();
}
/* ---------------- shared folders (notes and notebooks over several papers) ----------------
 * Server side these are "collections" under <store>/collections/<id>/; the
 * page never shows the word. One folder per set of papers, found again by
 * exactly that set, made without asking. */
export const isCollKey = (key) => typeof key === "string" && /^@[a-z0-9]/.test(key);
export const collByKey = (key) => state.colls.find((coll) => coll.key === key) || null;
export const collPapers = (key) => (collByKey(key) || { papers: [] }).papers;
/** The shared folder of exactly these papers, if any. */
const collectionOf = (bases) => state.colls.find((coll) => sameSet(coll.papers, bases)) || null;
export async function loadCollections() {
	try { state.colls = (await get(BASE + "/api/collections")).collections; } catch { /* keep the old list */ }
}
/** First author's surname and year of a paper; without a record both
 * come from the file name ("2023_Vos_et_al_..." -> Vos, 2023). */
function surnameYear(base) {
	const paper = chatLib().papers.find((entry) => entry.base === base);
	const first = paper && paper.authors && paper.authors[0] ? paper.authors[0] : "";
	const surname = first ? (first.includes(",") ? first.split(",")[0] : first.split(/\s+/).pop())
		: base.split(/[_\s.-]+/).find((word) => /^\p{Lu}\p{Ll}{2,}/u.test(word)) || base.slice(0, 24);
	const year = paper && paper.year ? String(paper.year) : (base.match(/(?:^|\D)((?:19|20)\d\d)(?:\D|$)/) || [])[1] || "";
	return { paper, surname, year };
}
/** Title of a shared folder's notes: the papers' short labels ("Vos et al. 2023 · Calvillo et al. 2024"). */
export function sharedName(bases) {
	return bases.map((base) => {
		const { paper, surname, year } = surnameYear(base);
		return paper && (paper.authors || []).length ? paperShort(base) : [surname, year].filter(Boolean).join(" ");
	}).join(" · ");
}
/** Folder name: first author's surname + year per paper ("vos2023-calvillo2024"). */
const sharedStem = (bases) => bases.slice(0, 4).map((base) => { const { surname, year } = surnameYear(base); return `${surname}${year}`; }).join("-") + (bases.length > 4 ? `-${bases.length - 4}more` : "");
/** "Open notes editor" / "Open notebook": one paper opens its own; several
 * open their shared folder, made first when there is none. */
export async function selOpen(mode, bases = null) {
	const pick = bases ? { count: bases.length, bases } : selScope();
	if (!pick.count) return;
	let key = pick.bases[0];
	if (pick.count > 1) {
		await loadCollections();
		let coll = collectionOf(pick.bases);
		if (!coll) {
			try { coll = (await post(BASE + "/api/collections", { name: sharedName(pick.bases), stem: sharedStem(pick.bases), papers: pick.bases })).collection; } catch (error) { toast(error.message); return; }
			await loadCollections();
		}
		key = coll.key;
	}
	if (mode === "notebook") await openNotebook(key); else await openNotes(key);
}
/** Saved conversations (JSON files in the history folder, see
 * src/web/history.ts): one list per stage, newest first.
 * Name from the request or question ("Search: ...", "Report: ...",
 * "Chat: ..."), the start time small below; the current one is marked. */
/** A conversation's own files, next to its trash: a search's HTML report
 * and PRISMA diagram (written on the first click), a chat's or
 * synthesis report. */
function filesHtml(entry) {
	const icon = (kind) => REPORT_ACTIONS.find((action) => action.kind === kind).icon;
	if (entry.run) {
		return REPORT_ACTIONS.map((action) => `<button type="button" class="rep ${entry.written && entry.written[action.kind] ? "" : "new"}" data-rep-run="${esc(entry.run)}" data-rep-kind="${action.kind}" title="${esc(action.label)}${entry.written && entry.written[action.kind] ? "" : " (written on this click)"}" aria-label="${esc(action.label)}">${action.icon}</button>`).join("");
	}
	if (entry.report) {
		const tip = entry.report.stale ? "Paper report (newer questions are not in it yet)" : "Paper report";
		return `<button type="button" class="rep ${entry.report.stale ? "stale" : ""}" data-rep-url="${esc(entry.report.url)}" data-rep-name="${esc(entry.report.name)}" title="${tip}" aria-label="${tip}">${icon("html")}</button>`;
	}
	return "";
}
/** History lists show the newest HISTORY_SHORT entries until "Show all". */
export const HISTORY_SHORT = 10;
export const historyAll = new Set();
/** Per library paper: whether chats and a report exist (the marks on
 * its row's chat and report buttons). */
function markPaperHistory(entries) {
	const map = new Map();
	for (const entry of entries) {
		if (!entry.paper) continue;
		const seen = map.get(entry.paper) || { chats: 0, report: null };
		if (entry.asks || entry.current) seen.chats++;
		// The list is newest first: the first report found is the paper's newest.
		if (entry.report && !seen.report) seen.report = { url: entry.report.url, name: entry.report.name, current: Boolean(entry.current) };
		map.set(entry.paper, seen);
	}
	// A report that finished while another view was open: say so once
	// (its row button now opens it).
	if (state.paperHistLoaded) {
		for (const [base, seen] of map) {
			const before = (state.paperHist.get(base) || {}).report;
			if (!seen.report || seen.report.current || (before && before.url === seen.report.url)) continue;
			const who = surnameYear(base);
			toast(`Paper report ready: ${[who.surname, who.year].filter(Boolean).join(" ") || base}`);
		}
	}
	state.paperHistLoaded = true;
	state.paperHist = map;
	for (const button of $("rail-library-list").querySelectorAll("[data-row-chat]")) button.classList.toggle("has", Boolean((map.get(button.dataset.rowChat) || {}).chats));
	for (const button of $("rail-library-list").querySelectorAll("[data-row-report]")) {
		const has = Boolean((map.get(button.dataset.rowReport) || {}).report);
		button.classList.toggle("has", has);
		if (!button.dataset.ownTitle) button.title = has ? REPORT_ROW_TITLE.open : REPORT_ROW_TITLE.write;
	}
}
export async function loadHistory() {
	try {
		const data = await get(BASE + "/api/history");
		markPaperHistory(data.history || []);
		const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); };
		const trash = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
		// Under SEARCH & SELECT the "Search:" prefix says nothing; the
		// tooltip is the whole request (or question).
		const shown = (entry) => entry.title.replace(/^(Search|Chat):\s*/, "");
		const item = (entry) => `<a class="item past ${entry.current ? "current" : ""}" data-history="${esc(entry.id)}" title="${esc(shown(entry))}${entry.running ? " · still working" : ""}"><span>${entry.running ? '<i class="dot busy"></i>' : ""}${esc(shown(entry))}</span><small>${esc(when(entry.computed || entry.started))}</small><span class="acts">${filesHtml(entry)}<button type="button" class="trash" data-del="${esc(entry.id)}" title="Delete this conversation" aria-label="Delete">${trash}</button></span></a>`;
		// Search conversations under stage 1, chats and reports under stage 2.
		for (const [n, kind] of [[1, "search"], [2, "synthesis"]]) {
			if (n === 2 && histKind !== "chats") { loadWork(); continue; }
			// One list, newest first (older conversations from a working
			// folder included: their files are still found there).
			const mine = data.history.filter((entry) => entry.kind === kind);
			// The newest few, the rest behind "Show all" (the open or a
			// running conversation always stays in view).
			const all = historyAll.has(n) || mine.length <= HISTORY_SHORT + 2;
			const list = all ? mine : mine.filter((entry, i) => i < HISTORY_SHORT || entry.current || entry.running);
			const more = mine.length > HISTORY_SHORT + 2
				? `<button type="button" class="hist-more" data-hist-more="${n}">${all ? "Show fewer" : `Show all ${mine.length}`}</button>`
				: "";
			$(`hist-${n}-list`).innerHTML = list.map(item).join("") + more
				+ (n === 1 && data.skipped ? `<div class="rail-note">${data.skipped} unreadable file${data.skipped === 1 ? "" : "s"} skipped in ${esc(data.dir)}</div>` : "");
		}
	} catch (error) {
		$("hist-1-list").innerHTML = $("hist-2-list").innerHTML = `<div class="rail-note">${esc(error.message)}</div>`;
	}
}

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wireLibrary() {
	$("btn-add-folder").addEventListener("click", async () => { if (await addFolder()) $("rail-library").open = true; });
	rowTip.className = "rowtip";
	rowTip.hidden = true;
	document.body.append(rowTip);
	selComb.setAttribute("class", "selcomb");
	selComb.setAttribute("aria-hidden", "true");
	showComb(false);
	document.body.append(selComb);
	$("rail-library-list").addEventListener("mouseover", (event) => {
		const row = event.target.closest("a.item.paper");
		if (!row) return;
		clearTimeout(actsTimer);
		if (event.target.closest(".acts")) { clearTimeout(tipTimer); rowTip.hidden = true; } else if (!row.contains(event.relatedTarget) || event.relatedTarget?.closest(".acts")) armRowTip(row);
		if (row === actsRow && row.isConnected) return;
		dropRowActs();
		placeRowActs(row);
		row.classList.add("acts-on");
		actsRow = row;
		syncSelBar(row);
		if (!event.target.closest(".acts")) armRowTip(row);
	});
	$("rail-library-list").addEventListener("mouseout", (event) => {
		const row = event.target.closest("a.item.paper");
		if (!row || row.contains(event.relatedTarget)) return;
		clearTimeout(actsTimer);
		clearTimeout(tipTimer);
		rowTip.hidden = true;
		leaveRowActs(event);
	});
	// Scrolling the rail: the bar and the comb go (they would drift off their rows).
	document.querySelector(".rail")?.addEventListener("scroll", () => { if (actsRow) dropRowActs(); }, { passive: true });
	// The pointer anywhere but on a paper row or its bar: the bar and the comb
	// go. Catches what mouseout misses (a row rebuilt or removed under the pointer).
	document.addEventListener("mouseover", (event) => {
		if (!actsRow || event.target.closest("#rail-library-list a.item.paper")) return;
		clearTimeout(actsTimer);
		leaveRowActs(event);
	});
	$("rail-library-list").addEventListener("change", (event) => {
		const input = event.target.closest("input.tick");
		if (!input) return;
		const c = state.sel;
		if (!input.checked && untickInside(input)) { syncLibraryTicks(); return; }
		if (input.dataset.tickFolder) {
			const path = input.dataset.tickFolder;
			if (input.checked) {
				// A folder includes its subfolders: their own ticks are dropped.
				for (const folder of [...c.folders]) if (isInside(folder, path)) c.folders.delete(folder);
				c.folders.add(path);
			} else c.folders.delete(path);
		} else if (input.checked) c.papers.add(input.dataset.tickPaper);
		else c.papers.delete(input.dataset.tickPaper);
		if (input.checked) tickUpwards(input);
		syncLibraryTicks();
	});
	$("sel-count").addEventListener("click", (event) => {
		// Inside <summary>: the click must not fold the library.
		event.preventDefault();
		event.stopPropagation();
		if (document.getElementById("selmenu")) closeSelMenu(); else openSelMenu();
	});
	$("sel-clear").addEventListener("click", (event) => {
		event.preventDefault();
		event.stopPropagation();
		state.sel = freshChat();
		syncLibraryTicks();
	});
	document.addEventListener("pointerdown", (event) => {
		if (document.getElementById("selmenu") && !event.target.closest("#selmenu, #sel-count")) closeSelMenu();
	});
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && document.getElementById("selmenu")) { event.stopPropagation(); closeSelMenu(); $("sel-count").focus(); }
	}, true);
	document.addEventListener("click", (event) => {
		const button = event.target.closest("#selmenu [data-sel]");
		if (!button) return;
		const act = button.dataset.sel;
		closeSelMenu();
		if (act === "chat") selChat(false);
		else if (act === "report") selChat(true);
		else if (act === "notes" || act === "notebook") selOpen(act);
		else if (act === "bibtex") selBibtex();
	});
	state.colls = [];
	$("rail-library-list").addEventListener("click", async (event) => {
		const unlink = event.target.closest("button[data-unlink]");
		if (unlink) {
			event.preventDefault();
			event.stopPropagation();
			const ok = await confirmBox("Remove from the library?", `${unlink.dataset.unlink} -- the folder and its PDFs stay on your disk; only the library stops reading it.`, "Remove from library");
			if (!ok) return;
			try { await post(BASE + "/api/folders/remove", { path: unlink.dataset.unlink }); loadLibrary(); } catch (error) { toast(error.message); }
			return;
		}
		const relocate = event.target.closest("button[data-relocate]");
		if (relocate) {
			event.preventDefault();
			event.stopPropagation();
			const from = relocate.dataset.relocate;
			try {
				const picked = await post(BASE + "/api/folders/pick", { purpose: "pdf", start: from.replace(/[\\/][^\\/]*$/, "") });
				if (!picked.path) return;
				await post(BASE + "/api/folders/relink", { from, to: picked.path });
				toast(`Folder found again: ${lastPart(from)} → ${lastPart(picked.path)}`);
				loadLibrary();
			} catch (error) { toast(error.message); }
			return;
		}
		const reveal = event.target.closest("button.reveal[data-reveal]");
		if (!reveal) return;
		event.preventDefault();
		event.stopPropagation();
		post(BASE + "/api/reveal", { path: reveal.dataset.reveal }).catch((error) => toast(error.message));
	});
	for (const id of ["hist-1", "hist-2"]) $(id).addEventListener("toggle", () => { if ($(id).open) loadHistory(); });
}

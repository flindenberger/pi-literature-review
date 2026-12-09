/* The paper chat's box: sources, report button and window, uploads, the
   quote card. */
import { $, BASE, esc, get, post, state, toast } from "./core.js";
import { answer, ASK_ICON, ASK_ROW, askScope, askSources, askTitle, authorsShort, collect, currentAskSource, currentQuestion, editBlocks, entryArgs, entryKey, entryTyping, messageHtml, onePdfChat, placeholderFor } from "./conversation.js";
import { askBox, ICON_RELOAD } from "./results.js";
import { authorCount, closeMention, journalCount, mention, menuOpen, optionsPayload, renderOptions, resolveMentions, setMenu } from "./request.js";
import { hideCiteCard, openPaperTab, setPopup, showPdf, showReport } from "./panel.js";
import { focusLibrary, libraryTree, loadLibrary, papersUnder, startNew, uploadPdfs } from "./rail.js";
import { selAsChat, selScope, syncLibraryTicks } from "./library.js";
import { openSettingsAt } from "./settings.js";

/* ---------------- the "+" menu of the paper chat ---------------- */
// Which PDFs the question or report covers and whether Send writes a
// report instead of answering in the chat. The sources are ticked in the
// library of the rail or in this menu (the same ticks): folders (with
// their subfolders) and single papers together, or the whole library as
// its own choice. Nothing is chosen at first; Send then asks. One pill
// under the box names the sources.
export const freshChat = () => ({ whole: false, folders: new Set(), papers: new Set(), open: "", find: "", label: "" });
const CHAT_ICON = {
	library: '<path d="M4 4.5h3.5v15H4zM9.5 4.5H13v15H9.5zM15 5.2l3.3-.9 3.2 14.5-3.3.9z"/>',
	folders: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
	papers: '<path d="M6 2.8h8l4 4v14.4H6z"/><path d="M14 2.8v4h4M8.5 12h7M8.5 15.5h7"/>',
	upload: '<path d="M12 16V4M7 9l5-5 5 5M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
	report: '<path d="M6 2.8h8l4 4v14.4H6z"/><path d="M14 2.8v4h4M9 17v-3M12 17v-6M15 17v-4"/>',
};
const chatIcon = (key) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${CHAT_ICON[key]}</svg>`;
/* The paper chat's ONE report. It always holds the chat's questions,
   answered across the papers (the chat's own answers, taken as they
   stand); the Report window adds the optional parts. */
const REPORT_PARTS = {
	summary: { label: "Summary · each paper on its own", title: "Every paper summarized on its own: aim, methods, study area, results, discussion, outlook" },
	synthesis: { label: "Synthesis · all papers together", title: "One text over all papers: where they agree, where they differ, what remains open" },
};
export const REPORT_ICON = '<path d="M6 3h9l5 5v13H6z"/><path d="M14 3v6h6M9 13h6M9 17h6"/>';
/** The report button right of the source pill: "Report" opens the
 * window; once written it opens the report, and a small arrow updates it. */
function reportButtonsHtml() {
	const view = state.dialog;
	if (!view || !view.answers) return "";
	const a = view.answers;
	const written = a.report || (a.reports && (a.reports.synthesis || a.reports.summary) ? { url: a.reports.synthesis || a.reports.summary, parts: { summary: Boolean(a.reports.summary), synthesis: Boolean(a.reports.synthesis) }, questions: 0 } : null);
	const writing = view.activeJob && view.step === "reporting" && a.reportRequest;
	const busy = Boolean(view.activeJob || view.pending);
	const icon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${REPORT_ICON}</svg>`;
	if (writing) return `<span class="rbtns"><span class="rbtn busy"><button type="button" class="main" disabled><span class="dot busy"></span>Writing report ...</button></span></span>`;
	// Selected in the window: Send writes it (after the answer, when a
	// question is typed); × drops the selection.
	const pick = state.chat.reportPick;
	if (pick) {
		const what = [pick.summary ? "Summary" : "", pick.synthesis ? "Synthesis" : ""].filter(Boolean).join(" + ") || "Questions";
		return `<span class="rbtns"><span class="rbtn on"><button type="button" class="main" data-report-build ${busy ? "disabled" : ""} title="Send writes this report (after the answer, when you typed a question). Click to change.">${icon}Report · ${esc(what)}</button><button type="button" class="again" data-report-unpick title="Do not write a report" aria-label="Do not write a report">×</button></span></span>`;
	}
	if (!written) return `<span class="rbtns"><span class="rbtn none"><button type="button" class="main" data-report-build ${busy ? "disabled" : ""} title="No report yet. Write this chat up as one report: your questions with their answers, a summary of each paper, a synthesis of all">${icon}Report</button></span></span>`;
	const stale = (a.questions || []).length > written.questions;
	const time = a.report && a.report.at ? reportTime(a.report.at) : "";
	const status = stale ? "Report written; newer questions are not in it yet" : "Report written, up to date";
	return `<span class="rbtns"><span class="rbtn done"><button type="button" class="main" data-report-open title="${status}. Click to open it.">${`<i class="rdot ${stale ? "old" : "ok"}"></i>`}${icon}Report${time ? ` · ${esc(time)}` : ""}</button><button type="button" class="again ${stale ? "stale" : ""}" data-report-build ${busy ? "disabled" : ""} title="${stale ? "Update the report: newer questions are not in it yet" : "Update the report (other parts)"}" aria-label="Update the report">${ICON_RELOAD}</button></span></span>`;
}
/** When a report was written: the time today, else day and time. */
function reportTime(iso) {
	const when = new Date(iso);
	if (Number.isNaN(when.getTime())) return "";
	const hm = when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	return when.toDateString() === new Date().toDateString() ? hm : `${when.toLocaleDateString([], { day: "numeric", month: "short" })} ${hm}`;
}
/** The Report window: the parts to write. Resolves { summary, synthesis } or null. */
export function reportPartsBox({ write = false } = {}) {
	return new Promise((resolve) => {
		const a = state.dialog.answers;
		const before = state.chat.reportPick || (a.report && a.report.parts) || { summary: false, synthesis: false };
		const asked = (a.questions || []).length;
		const { label, count } = chatScope();
		let box = document.getElementById("reportbox");
		if (!box) { box = document.createElement("dialog"); box.id = "reportbox"; box.className = "modal"; document.body.appendChild(box); }
		const row = (key, part, on, disabled, title) => `<label class="askrow" title="${esc(title)}"><input type="checkbox" data-part="${key}" ${on ? "checked" : ""} ${disabled ? "disabled" : ""}><span>${esc(part)}</span></label>`;
		const rows = [
			asked || $("input").value.trim() ? row("questions", `Questions · answered across all papers (${asked + ($("input").value.trim() ? 1 : 0)})`, true, true, "The questions of this chat with their answers, as given in the chat") : "",
			row("summary", REPORT_PARTS.summary.label, before.summary, false, REPORT_PARTS.summary.title),
			row("synthesis", REPORT_PARTS.synthesis.label, before.synthesis && count > 1, count < 2, count < 2 ? "Needs at least two papers" : REPORT_PARTS.synthesis.title),
		].join("");
		box.innerHTML = `<h3>Report on ${esc(label || "the whole library")} · ${pdfCount(count)}</h3><div class="askrows">${rows}</div><div class="modal-actions"><button type="button" class="primary" data-ok="1">${asked || write ? "Write report" : "Select"}</button><button type="button" data-ok="0">Cancel</button></div>`;
		const ok = box.querySelector("[data-ok=\"1\"]");
		const parts = () => ({ summary: box.querySelector("[data-part=summary]").checked, synthesis: box.querySelector("[data-part=synthesis]").checked });
		// A question typed in the box counts: Send answers it first.
		const typed = $("input").value.trim().length > 0;
		const sync = () => { const p = parts(); ok.disabled = !asked && !typed && !p.summary && !p.synthesis; };
		sync();
		box.onchange = sync;
		const done = (value) => { box.close(); resolve(value); };
		box.onclick = (event) => { const button = event.target.closest("[data-ok]"); if (button && !button.disabled) done(button.dataset.ok === "1" ? parts() : null); };
		box.oncancel = (event) => { event.preventDefault(); done(null); };
		box.showModal();
		ok.focus();
	});
}
/** The Report window. A chat without answers yet only selects (Send
 * answers the first question, then writes the report); once the chat
 * has answers the report is written at once -- a question typed in the
 * box is answered first and goes into it. */
export async function buildReport() {
	if (!state.dialog || state.dialog.activeJob || state.dialog.pending) return;
	const parts = await reportPartsBox();
	if (!parts) return;
	state.chat.reportPick = parts;
	if ((state.dialog.answers.questions || []).length) {
		$("composer").requestSubmit();
		return;
	}
	$("pills").innerHTML = chatPillsHtml();
	$("input").focus();
}
export const isInside = (path, parent) => path.startsWith(parent + "/") || path.startsWith(parent + "\\");
export function chatLib() {
	return state.lib && Array.isArray(state.lib.papers) ? state.lib : { papers: [], dirs: [], store: "" };
}
export async function loadChatLib() {
	try { state.lib = await get(BASE + "/api/library"); } catch { /* the pill shows what is known */ }
	if (state.chatMenu) renderOptions(true);
	// The example questions may now name the chosen papers.
	if (entryArgs && entryKey) entryTyping(...entryArgs);
}
/** Every folder of the library, depth-first, with its depth. */
function folderNodes() {
	const lib = chatLib();
	const { tree, nameOf, order } = libraryTree(lib.papers, lib.dirs || [], lib.store || "", lib.copies || []);
	const out = [];
	const walk = (node, name, depth) => {
		out.push({ node, name, depth });
		for (const [part, child] of [...node.children.entries()].sort((a, b) => a[0].localeCompare(b[0]))) walk(child, part, depth + 1);
	};
	for (const dir of order) walk(tree.get(dir), nameOf(dir), 0);
	return out;
}
export function paperShort(base) {
	const paper = chatLib().papers.find((entry) => entry.base === base);
	if (!paper) return base;
	const lead = [authorsShort(paper.authors), paper.year].filter(Boolean).join(" ");
	return lead || paper.title || base;
}
/** The sources as the dialog takes them, with the pill's name: the
 * papers under the ticked folders plus the ticked papers, or the whole
 * library. chosen is false while nothing is ticked. */
export function chatScope() {
	return scopeOf(state.chat);
}
export function scopeOf(c) {
	const lib = chatLib();
	if (c.whole) return { scope: "library", label: "", count: lib.papers.length, chosen: true, bases: lib.papers.map((paper) => paper.base) };
	const nodes = c.folders.size ? folderNodes().filter((entry) => c.folders.has(entry.node.path)) : [];
	const inFolders = new Set(nodes.flatMap((entry) => papersUnder(entry.node).map((paper) => paper.base)));
	const known = new Set(lib.papers.map((paper) => paper.base));
	const loose = [...c.papers].filter((base) => !inFolders.has(base) && (known.has(base) || !lib.papers.length));
	const bases = [...inFolders, ...loose];
	if (!bases.length) return { scope: null, label: "", count: 0, chosen: false, bases: [] };
	// Every top folder ticked: that is the whole library.
	if (!c.label && lib.papers.length && lib.papers.every((paper) => inFolders.has(paper.base))) {
		return { scope: "library", label: "", count: lib.papers.length, chosen: true, bases: lib.papers.map((paper) => paper.base) };
	}
	const top = nodes.filter((entry) => !nodes.some((other) => other !== entry && isInside(entry.node.path, other.node.path)));
	const plural = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
	const label = c.label
		|| (top.length === 1 && !loose.length ? top[0].name
			: !top.length && loose.length === 1 ? paperShort(loose[0])
				: [top.length ? plural(top.length, "folder") : "", loose.length ? plural(loose.length, "paper") : ""].filter(Boolean).join(", "));
	return { scope: bases, label, count: bases.length, chosen: true, bases, single: !top.length && loose.length === 1 ? loose[0] : null, folders: top.length };
}
/** The menu as the conversation last used it (reopened from History):
 * its papers, or the whole library once it has asked over it. */
export function chatFromAnswers(answers) {
	const c = freshChat();
	if (answers && Array.isArray(answers.scope) && answers.scope.length) {
		c.papers = new Set(answers.scope);
		c.label = answers.scopeLabel || "";
	} else if (state.dialog && state.dialog.messages.some((message) => message.role === "answer")) c.whole = true;
	return c;
}
function chatPayload() {
	const { scope, label, chosen } = chatScope();
	const c = state.chat;
	if (!chosen) return {};
	return { chat: { scope, ...(label ? { scopeLabel: label } : {}) } };
}
/** The question over the box follows the ticks: one paper, several
 * PDFs, or the general sentence while nothing is chosen. */
export function chatQuestion(fallback) {
	const pick = chatScope();
	if (!pick.chosen) return fallback;
	if (pick.single) return `What would you like to know about “${paperShort(pick.single)}”?`;
	if (pick.scope === "library") return `What would you like to know about your library (${pdfCount(pick.count)})?`;
	return `What would you like to know about these ${pdfCount(pick.count)}?`;
}
/** Ticks changed (rail or menu): pill, badge, the question, the rail's boxes. */
export function chatTicksChanged() {
	state.chat.label = "";
	if (state.chatMenu) renderOptions(menuOpen());
	syncLibraryTicks();
	const question = document.querySelector(".chat.entry #thread .msg.assistant p");
	if (question && state.chatMenu) question.textContent = chatQuestion(state.chatEntryText || question.textContent);
	if (question && entryArgs && entryKey) entryTyping(...entryArgs);
}
const pdfCount = (n) => `${n} PDF${n === 1 ? "" : "s"}`;
/** The button under the box: where the next questions are answered from. */
export function askPillHtml() {
	if (!state.askPill) return "";
	const source = currentAskSource();
	return `<button type="button" class="askfrom src-${source}" id="btn-askfrom" title="Search scope: ${esc(ASK_ROW[source])}" aria-haspopup="menu">${ASK_ICON[source]}<span>${esc(askTitle(source, askScope()))}</span></button>`;
}
/** The list of sources, at a button: `onPick(source)`. */
function openAskMenu(anchor, { sources, current, up, onPick }) {
	closeAskMenu();
	const scope = askScope();
	const menu = document.createElement("div");
	menu.className = "askmenu";
	menu.id = "askmenu";
	menu.setAttribute("role", "menu");
	const noEngine = !(state.info && state.info.webSearch);
	menu.innerHTML = sources.map((source) => {
		const off = source === "web" && noEngine;
		return `<button type="button" role="menuitem" class="src-${source} ${source === current ? "on" : ""} ${off ? "off" : ""}" data-source="${source}" ${off ? 'title="No search engine is set up: a click opens the Settings"' : ""}>${ASK_ICON[source]}<span><span class="t">${esc(askTitle(source, scope))}</span><span class="s">${esc(off ? "Needs your own search engine (Settings)" : ASK_ROW[source])}</span></span></button>`;
	}).join("");
	document.body.append(menu);
	const box = anchor.getBoundingClientRect();
	const width = menu.offsetWidth;
	menu.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - width - 8))}px`;
	if (up) menu.style.bottom = `${window.innerHeight - box.top + 6}px`;
	else if (box.bottom + 6 + menu.offsetHeight > window.innerHeight - 8) menu.style.bottom = `${window.innerHeight - box.top + 6}px`;
	else menu.style.top = `${box.bottom + 6}px`;
	anchor.classList.add("open");
	state.askMenu = { anchor };
	menu.addEventListener("click", (event) => {
		const row = event.target.closest("button[data-source]");
		if (!row) return;
		closeAskMenu();
		if (row.classList.contains("off")) { openSettingsAt("set-searxng"); return; }
		onPick(row.dataset.source);
	});
}
function closeAskMenu() {
	const menu = $("askmenu");
	if (menu) menu.remove();
	if (state.askMenu) state.askMenu.anchor.classList.remove("open");
	state.askMenu = null;
}

export function chatPillsHtml() {
	const c = state.chat;
	const { label, count } = chatScope();
	const pick = chatScope();
	const pills = [!pick.chosen
		? `<span class="pill ask" data-go="scope" title="Tick papers or folders in the library, then choose “Paper chat” or “Use in this chat” from the counter next to “Library”">${chatIcon("library")}No sources chosen</span>`
		: pick.scope === "library"
			? `<span class="pill" data-go="scope" title="Whole library">${chatIcon("library")}Whole library · ${pdfCount(count)}<button type="button" class="x" data-clear="scope" aria-label="Clear the sources">×</button></span>`
			: `<span class="pill" data-go="scope" title="${esc(label)}">${chatIcon(pick.folders ? "folders" : "papers")}${esc(label)} · ${pdfCount(count)}<button type="button" class="x" data-clear="scope" aria-label="Clear the sources">×</button></span>`];
	return askPillHtml() + pills.join("") + reportButtonsHtml();
}
export function chatMenuHtml() {
	const c = state.chat;
	const lib = chatLib();
	const row = (key, name, control, title, attrs = "") => `<div class="row click" data-row="${key}" title="${esc(title)}" ${attrs}>${chatIcon(key)}<span class="name">${name}</span>${control}</div>`;
	const radio = (on) => `<span class="radio ${on ? "on" : ""}" aria-hidden="true"></span>`;
	const fold = (key) => `<span class="more" aria-hidden="true">${c.open === key ? "▾" : "›"}</span>`;
	const folderVal = !c.whole && c.folders.size ? `${c.folders.size} ticked` : "";
	const paperVal = !c.whole && c.papers.size ? `${c.papers.size} ticked` : "";
	return [
		row("library", "Whole library", `<span class="val">${pdfCount(lib.papers.length)}</span>${radio(c.whole)}`, "Every PDF in the library", 'data-cmode="library"'),
		row("folders", "Folders", `<span class="val">${folderVal}</span>${fold("folders")}`, "The PDFs in the ticked folders and their subfolders (the same ticks as in the library)", `data-cmode="folders" role="button" aria-expanded="${c.open === "folders"}"`),
		c.open === "folders" ? chatFoldersHtml() : "",
		row("papers", "Papers", `<span class="val">${paperVal}</span>${fold("papers")}`, "Single papers (the same ticks as in the library)", `data-cmode="papers" role="button" aria-expanded="${c.open === "papers"}"`),
		c.open === "papers" ? `<div class="sub">${lib.papers.length > 12 ? `<input type="text" class="lookup" id="chat-find" placeholder="Find a paper ..." autocomplete="off" value="${esc(c.find)}">` : ""}<div id="chat-papers">${chatPapersHtml()}</div></div>` : "",
	].join("");
}
function chatFoldersHtml() {
	const c = state.chat;
	const nodes = folderNodes();
	if (!nodes.length) return '<div class="sub"><div class="wait">No folders in the library.</div></div>';
	return `<div class="sub tree">${nodes.map((entry) => {
		const under = [...c.folders].some((path) => isInside(entry.node.path, path));
		const n = new Set(papersUnder(entry.node).map((paper) => paper.base)).size;
		return `<label style="padding-left:${entry.depth * 1.1}rem" title="${esc(entry.node.path)}"><input type="checkbox" data-cfolder="${esc(entry.node.path)}" ${!c.whole && (c.folders.has(entry.node.path) || under) ? "checked" : ""} ${under ? "disabled" : ""}><span>${esc(entry.name)}</span><small>${n}</small></label>`;
	}).join("")}</div>`;
}
export function chatPapersHtml() {
	const c = state.chat;
	const needle = c.find.trim().toLowerCase();
	const papers = chatLib().papers.filter((paper) => !needle || `${paper.title || ""} ${(paper.authors || []).join(" ")} ${paper.year || ""} ${paper.base}`.toLowerCase().includes(needle));
	// Ticked papers first, so a pick stays in view.
	const sorted = [...papers.filter((paper) => c.papers.has(paper.base)), ...papers.filter((paper) => !c.papers.has(paper.base))];
	return sorted.map((paper) => {
		const lead = [paper.year, authorsShort(paper.authors)].filter(Boolean).join(" ");
		return `<label title="${esc(paper.title || paper.base)}"><input type="checkbox" data-cpaper="${esc(paper.base)}" ${!c.whole && c.papers.has(paper.base) ? "checked" : ""}><span>${lead ? `${esc(lead)} · ` : ""}${esc(paper.title || paper.base)}</span></label>`;
	}).join("");
}
export function chatBadge() {
	return chatScope().chosen ? 1 : 0;
}
/** Send always answers in the chat (the report has its own button). */
export function chatSendLabel() {
	if (state.chatMenu) $("btn-send").textContent = "Send";
}
export function chatMenuClick(event) {
	const c = state.chat;
	const target = event.target.closest("[data-cmode],[data-cact],[data-ckind]");
	if (!target || event.target.closest("input")) return;
	if (target.dataset.cmode) {
		const mode = target.dataset.cmode;
		if (mode === "library") {
			c.whole = !c.whole;
			if (c.whole) { c.folders.clear(); c.papers.clear(); c.open = ""; }
			chatTicksChanged();
			return;
		}
		c.open = c.open === mode ? "" : mode;
	}
	renderOptions(true);
}
export function chatMenuChange(event) {
	const c = state.chat;
	const folder = event.target.closest("[data-cfolder]");
	const paper = event.target.closest("[data-cpaper]");
	if (!folder && !paper) return;
	c.whole = false;
	if (folder) {
		if (folder.checked) c.folders.add(folder.dataset.cfolder); else c.folders.delete(folder.dataset.cfolder);
	} else if (paper.checked) c.papers.add(paper.dataset.cpaper); else c.papers.delete(paper.dataset.cpaper);
	chatTicksChanged();
}
/** PDFs the library already held (an upload of the same file is not
 * copied again): the library opens at them, their rows light up for a
 * moment, and a note names the folder they live in. */
export async function revealInLibrary(bases) {
	if (!bases || !bases.length) return;
	$("block-2").open = true;
	$("rail-library").open = true;
	await loadLibrary();
	const box = $("rail-library-list");
	const lib = chatLib();
	let first = null;
	for (const base of bases) {
		const row = box.querySelector(`a.item.paper[data-base="${CSS.escape(base)}"]`);
		if (!row) continue;
		for (let folder = row.closest("details.lfolder"); folder; folder = folder.parentElement.closest("details.lfolder")) folder.open = true;
		row.classList.remove("flash");
		void row.offsetWidth; // restart the animation
		row.classList.add("flash");
		first = first || row;
	}
	if (first) first.scrollIntoView({ block: "center", behavior: "smooth" });
	// A rebuild of the list (background indexing) keeps the light on.
	state.flash = { bases: new Set(bases), until: Date.now() + 3000 };
	const paper = lib.papers.find((entry) => entry.base === bases[0]);
	let where = "";
	if (paper) {
		const root = [...(lib.dirs || [])].sort((a, b) => b.length - a.length).find((dir) => paper.dir === dir || isInside(paper.dir, dir));
		where = root ? [root.split(/[\\/]/).filter(Boolean).pop(), ...paper.dir.slice(root.length).split(/[\\/]/).filter(Boolean)].join(" / ") : paper.dir;
	}
	const more = bases.length > 1 ? ` (and ${bases.length - 1} more)` : "";
	toast(where ? `Already in your library: ${where}${more}` : `Already in your library${more}`);
}
/** The chosen PDFs become the chat's sources (the ticks are replaced). */
async function selectUploaded(bases) {
	Object.assign(state.chat, { whole: false, open: "", label: "" });
	state.chat.folders.clear();
	state.chat.papers = new Set(bases);
	await loadChatLib();
	if ($("rail-library").open) await loadLibrary();
	chatTicksChanged();
}
/** The upload button: the system's file window (the server knows the
 * paths), then "add the whole folder?" when the files share a folder the
 * library does not read yet. Without a desktop window (SSH, a remote
 * browser) the browser's own file chooser copies the files. */
export async function addPdfs() {
	let picked;
	try {
		picked = await post(BASE + "/api/library/pick-files");
	} catch (error) {
		if (error.status === 501) { chatFileInput().click(); return; }
		toast(error.message);
		return;
	}
	if (!picked.files.length) return;
	try {
		let bases = [];
		let copy = picked.files.filter((file) => !file.inLibrary);
		const known = picked.files.filter((file) => file.inLibrary).map((file) => file.base);
		if (picked.folder) {
			const name = picked.folder.split(/[\\/]/).filter(Boolean).pop() || picked.folder;
			const one = picked.files.length === 1;
			const others = Math.max(0, picked.folderPdfs - picked.files.length);
			const { button } = await askBox({
				title: one ? `Add “${picked.files[0].base}.pdf”?` : `Add these ${picked.files.length} PDFs?`,
				text: `The folder “${name}” holds ${others ? `${pdfCount(others)} more` : "more PDFs"} (with its subfolders). You can add the whole folder to your library instead; nothing is written into it.`,
				buttons: [{ id: "files", label: one ? "Only this file" : `Only these ${picked.files.length} files`, primary: true }, { id: "folder", label: "Add entire folder" }],
			});
			if (!button) return;
			if (button === "folder") {
				await post(BASE + "/api/folders/add", { path: picked.folder });
				toast(`Added ${picked.folder}`);
				bases = picked.files.map((file) => file.base);
				copy = [];
			}
		}
		const existing = [...known];
		if (copy.length) {
			const result = await post(BASE + "/api/library/import", { files: copy.map((file) => file.path) });
			bases.push(...result.added.map((entry) => entry.base));
			existing.push(...result.added.filter((entry) => entry.existing).map((entry) => entry.base));
		}
		await selectUploaded([...new Set([...known, ...bases])]);
		await revealInLibrary(existing);
	} catch (error) { toast(error.message); }
}
let chatFile = null;
/** The browser's own file chooser: the fallback of the upload button. */
function chatFileInput() {
	if (chatFile) return chatFile;
	chatFile = document.createElement("input");
	Object.assign(chatFile, { type: "file", accept: "application/pdf,.pdf", multiple: true, hidden: true });
	chatFile.addEventListener("change", async () => {
		const bases = await uploadPdfs([...chatFile.files]);
		chatFile.value = "";
		if (!bases.length) return;
		await selectUploaded(bases);
		await revealInLibrary(bases.existing);
	});
	document.body.appendChild(chatFile);
	return chatFile;
}

/** The drop-down under the request box: the proposed blocks (or the
 * wait for them). The request text stays in the box above it. */
export function renderDrop(view, dropMode) {
	const drop = $("drop");
	drop.hidden = !dropMode;
	if (!dropMode) {
		if (state.dropTopic !== undefined && $("input").value === state.dropTopic) $("input").value = "";
		state.dropTopic = undefined;
		drop.innerHTML = "";
		return;
	}
	if (state.dropTopic !== view.answers.topic) { state.dropTopic = view.answers.topic; $("input").value = view.answers.topic; }
	if (view.pending) { drop.innerHTML = `<div class="msg pending"><span class="dot busy"></span>${esc(view.pending)} ...</div>`; return; }
	const message = [...view.messages].reverse().find((entry) => entry.role === "assistant" && entry.step === "blocks");
	drop.innerHTML = message ? messageHtml(message) : "";
}

/** Seconds one PDF takes to index (measured: 4-23 s, about 8 s typical). */
const INDEX_SECONDS_PER_PDF = 8;
const LAST_SOURCES = "plr-last-sources";
/** Before a question or report goes out: sources must be chosen (the
 * window asks when nothing is ticked), and many PDFs without an index
 * are announced with their time. False = do not send. */
async function ensureSources() {
	const c = state.chat;
	let pick = chatScope();
	if (!pick.chosen) {
		let last = null;
		try { last = JSON.parse(localStorage.getItem(LAST_SOURCES) || "null"); } catch { /* storage blocked */ }
		const lib = chatLib();
		const paths = new Set(folderNodes().map((entry) => entry.node.path));
		const bases = new Set(lib.papers.map((paper) => paper.base));
		const lastOk = last && ((last.whole) || (last.folders || []).some((path) => paths.has(path)) || (last.papers || []).some((base) => bases.has(base)));
		const sel = selScope();
		const radios = [
			...(sel.count ? [{ id: "sel", label: `Your selection in the library`, hint: pdfCount(sel.count) }] : []),
			...(lastOk ? [{ id: "last", label: last.whole ? "Whole library" : last.label || "Your last sources", hint: "used last time" }] : []),
			{ id: "choose", label: "Choose folders or papers in the library" },
			{ id: "whole", label: "Whole library", hint: pdfCount(lib.papers.length) },
		];
		const { button, radio } = await askBox({ title: "Which PDFs should answer this?", radios, buttons: [{ id: "ok", label: "Continue", primary: true }] });
		if (!button) return false;
		if (radio === "choose") { focusLibrary(); return false; }
		if (radio === "sel") Object.assign(c, selAsChat());
		if (radio === "whole") Object.assign(c, { whole: true, label: "" });
		if (radio === "last") {
			Object.assign(c, { whole: Boolean(last.whole), label: "" });
			c.folders = new Set((last.folders || []).filter((path) => paths.has(path)));
			c.papers = new Set((last.papers || []).filter((base) => bases.has(base)));
		}
		chatTicksChanged();
		pick = chatScope();
	}
	// Many PDFs without an index: say how long, offer the indexed ones.
	const embed = chatLib().embeddingModel;
	const byBase = new Map(chatLib().papers.map((paper) => [paper.base, paper]));
	const missing = pick.bases.filter((base) => { const paper = byBase.get(base); return paper && !(paper.index && (!embed || paper.index.model === embed)); });
	if (missing.length * INDEX_SECONDS_PER_PDF >= 30) {
		const ready = pick.bases.filter((base) => !missing.includes(base));
		const minutes = Math.max(1, Math.round((missing.length * INDEX_SECONDS_PER_PDF) / 60));
		const { button } = await askBox({
			title: `${missing.length} of these PDFs are not indexed yet`,
			text: `Indexing them first takes about ${minutes} min. The index is kept: next time they are ready at once.`,
			buttons: [{ id: "all", label: "Index them and ask", primary: true }, ...(ready.length ? [{ id: "ready", label: `Ask the ${pdfCount(ready.length)} already indexed` }] : [])],
		});
		if (!button) return false;
		if (button === "ready") {
			Object.assign(c, { whole: false, label: "" });
			c.folders.clear();
			c.papers = new Set(ready);
			chatTicksChanged();
		}
	}
	try { localStorage.setItem(LAST_SOURCES, JSON.stringify({ whole: c.whole, folders: [...c.folders], papers: [...c.papers], label: chatScope().label })); } catch { /* storage blocked */ }
	return true;
}

/* A quote for the next question (from the notes): a card above the
   box; it is sent in front of the typed question, then it is gone. */
export function setQuote(text) {
	state.quote = text || "";
	$("quote").hidden = !state.quote;
	$("quote-text").textContent = state.quote;
}
const quoted = (text) => (state.quote && text && !text.startsWith("?") ? `\u201c${state.quote}\u201d ${text}` : text);
// A long or multi-line text pasted into a paper chat's box becomes the
// quote card too (the box has one line); short pastes stay in the box.
const QUOTE_PASTE_MIN = 200;

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wirePaperChat() {
	state.chat = freshChat();
	// The rail's ticks: a selection of its own, used only through the menu
	// of the counter next to "Library" (kept until cleared, not stored).
	state.sel = freshChat();
	document.addEventListener("click", (event) => {
		const pill = event.target.closest("#btn-askfrom");
		if (pill) {
			if (state.askMenu) { closeAskMenu(); return; }
			const scope = askScope();
			openAskMenu(pill, { sources: askSources(scope), current: currentAskSource(), up: true, onPick: (source) => {
				state.askSource = source;
				$("pills").innerHTML = state.chatMenu ? chatPillsHtml() : askPillHtml();
				$("input").placeholder = placeholderFor(state.dialog ? state.dialog.step : "");
				$("input").focus();
			} });
			return;
		}
		const again = event.target.closest(".again-btn");
		if (again) {
			if (state.askMenu) { closeAskMenu(); return; }
			const message = ((state.dialog && state.dialog.messages) || []).find((item) => String(item.id) === again.dataset.again);
			if (!message) return;
			const question = message.free ? message.free.question : message.answer && message.answer.answer ? message.answer.answer.question : "";
			const scope = askScope();
			const own = message.source || (message.free ? message.free.kind : "paper");
			openAskMenu(again, { sources: askSources(scope).filter((source) => source !== own), current: "", up: false, onPick: (source) => {
				if (!question) return;
				answer({ text: question, source, again: true, ...(state.chatMenu ? chatPayload() : {}) });
			} });
			return;
		}
		if (state.askMenu && !event.target.closest("#askmenu")) closeAskMenu();
	});
	document.addEventListener("keydown", (event) => { if (event.key === "Escape" && state.askMenu) closeAskMenu(); });
	$("quote-drop").addEventListener("click", () => { setQuote(""); $("input").focus(); });
	$("input").addEventListener("paste", (event) => {
		if (!state.dialog || !state.dialog.stage || state.dialog.stage.stage !== 2) return;
		const text = (event.clipboardData ? event.clipboardData.getData("text/plain") : "").trim();
		if (text.length < QUOTE_PASTE_MIN && !/\n/.test(text)) return;
		event.preventDefault();
		setQuote([state.quote, text.replace(/\s+/g, " ")].filter(Boolean).join("\n\n").slice(0, 4000));
	});
	$("composer").addEventListener("submit", async (event) => {
		event.preventDefault();
		let text = $("input").value.trim();
		// The paper chat needs its sources first (a "?" help question does not).
		const pick = state.chatMenu && !text.startsWith("?") ? state.chat.reportPick : null;
		if (state.chatMenu && !text.startsWith("?") && (text || pick) && state.dialog && !state.dialog.activeJob && !state.dialog.pending) {
			if (!(await ensureSources())) return;
		}
		// A selected report: Send answers the question (if any), then writes it.
		if (pick && state.dialog && !state.dialog.activeJob && !state.dialog.pending) {
			$("input").value = "";
			state.chat.reportPick = null;
			setMenu(false);
			answer({ text: quoted(text), chat: { ...chatPayload().chat, build: pick } });
			setQuote("");
			return;
		}
		// "@name" left in a request is resolved first (or the list opens).
		if (mention.open) closeMention();
		if (!(await resolveMentions())) return;
		text = $("input").value.trim();
		// An empty request box with ticked authors searches all their work.
		const authorsAlone = !text && !state.chatMenu && state.dialog && (state.dialog.step === "start" || state.dialog.step === "topic") && authorCount(state.options) > 0;
		if (authorsAlone) {
			setMenu(false);
			answer({ text: "", ...collect(currentQuestion()), ...optionsPayload() });
			return;
		}
		if (!text) {
			if (!state.chatMenu && journalCount(state.options) > 0) toast("Add search words or an author: the journal narrows a search.");
			return;
		}
		// Under the synonym drop-down the box still holds the request: the
		// same text searches with the edited blocks, a changed text asks for
		// new blocks.
		if (state.dropMode) {
			setMenu(false);
			const node = $("drop").querySelector(".msg.assistant[data-step]:not(.spent)");
			if (!node) return;
			if (text === state.dropTopic) answer({ chip: "use", ...collect(node) });
			else answer({ chip: "retopic", text });
			return;
		}
		// A leading "?" sends the text to the helper; otherwise the server
		// decides (parser answer, or a question when the step takes chips only
		// or the parser does not recognise a question-like text).
		const ask = text.startsWith("?");
		const request = !ask && state.dialog && (state.dialog.step === "start" || state.dialog.step === "topic");
		// The menu's settings are read while the box still holds the request
		// (its synonym blocks belong to that text).
		const extras = request ? optionsPayload() : state.chatMenu && !ask ? chatPayload() : {};
		if (!request && !ask && state.askPill) extras.source = currentAskSource();
		$("input").value = "";
		setMenu(false);
		answer({ text: quoted(text).replace(/^\?\s*/, ""), ...(ask ? { ask: true } : collect(currentQuestion())), ...extras });
		if (!ask) setQuote("");
	});
	$("drop").addEventListener("click", (event) => {
		if (editBlocks(event)) return;
		const chip = event.target.closest(".chips button[data-chip]");
		if (!chip) return;
		const node = chip.closest(".msg");
		if (node.classList.contains("spent")) return;
		setMenu(false);
		answer({ chip: chip.dataset.chip, ...collect(node) });
	});
	// A term box grows with its text; Enter in it searches (the primary chip).
	document.addEventListener("input", (event) => {
		if (event.target.matches(".blocks .term input")) event.target.size = Math.max(3, event.target.value.length);
	});
	document.addEventListener("keydown", (event) => {
		if (event.key !== "Enter" || !event.target.matches(".blocks .term input")) return;
		event.preventDefault();
		const message = event.target.closest(".msg");
		const primary = message && message.querySelector(".chips button.primary");
		if (primary) primary.click();
	});
	$("thread").addEventListener("click", (event) => {
		if (editBlocks(event)) return;
		// The start screen's tiles open a conversation at that stage's first
		// question, exactly like the rail's "+ New ..." rows.
		const tile = event.target.closest(".hero .tile[data-start]");
		if (tile && !tile.disabled) { startNew(tile.dataset.start); return; }
		const chip = event.target.closest(".chips button[data-chip]");
		if (chip) {
			const node = chip.closest(".msg");
			if (node.classList.contains("spent")) return;
			if (chip.classList.contains("toggle")) {
				if (node.dataset.single) node.querySelectorAll(".toggle.on").forEach((other) => { if (other !== chip) other.classList.remove("on"); });
				chip.classList.toggle("on");
				return;
			}
			answer({ chip: chip.dataset.chip, ...collect(node) });
			return;
		}
		const pdf = event.target.closest("a.pdf-link");
		if (pdf) {
			event.preventDefault();
			state.panelClosedByUser = false;
			hideCiteCard(true);
			if (pdf.dataset.paper && !onePdfChat()) openPaperTab(pdf.dataset.paper, pdf.getAttribute("href"));
			else showPdf(pdf.getAttribute("href"), true);
			return;
		}
		const open = event.target.closest(".card-open");
		if (open) {
			event.preventDefault();
			if (open.dataset.url) {
				state.panelClosedByUser = false;
				showReport(open.dataset.url, open.dataset.name);
				setPopup(true);
			}
			return;
		}
		const folder = event.target.closest(".folder[data-folder]");
		if (folder) {
			post(BASE + "/api/reveal", folder.dataset.path ? { path: folder.dataset.path } : { stage: folder.dataset.folder }).then((r) => toast(`Opened ${r.opened} in the file manager.`)).catch((error) => toast(error.message));
			return;
		}
		// Stop and Esc reach only the job of this conversation; jobs of other
		// conversations keep running in the background.
		const stop = event.target.closest(".stop-job");
		if (stop) {
			event.preventDefault();
			const job = stop.closest(".working").dataset.job;
			post(`${BASE}/api/jobs/${encodeURIComponent(job)}/cancel`).catch(() => {});
		}
	});
}

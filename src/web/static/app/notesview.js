/* The notes view of a paper or a collection: loads the editor
   (static/notes.js) on first use and connects it to the page. */
import { $, BASE, esc, get, post, state, toast } from "./core.js";
import { authorsShort, chatIsAbout, render, SEED_LETTERS_MAX, showConversationPdf, showLoading } from "./conversation.js";
import { setQuote } from "./paperchat.js";
import { chatSeeds, frame, showPanelAgain, showPdf, showScopeTabs } from "./panel.js";
import { keepPlace, loadLibrary, openPaperChat, refreshWork } from "./rail.js";
import { panelPaperBase, showPaperInfo } from "./paperinfo.js";
import { nb, nbOpen, openNotebook, showNbPane } from "./notebook.js";
import { collByKey, collPapers, isCollKey, loadHistory, selOpen, sharedName } from "./library.js";
import { installBox, isDemo } from "./demo.js";

/* ---------------- notepad (static/notes.js) ---------------- */
/** The editor's script lies one folder above this one: the browser demo
 * keeps both in the folder of its build version, so a new build never
 * meets an old cached copy. */
const NOTES_SCRIPT = new URL("../notes.js", import.meta.url).href;
export let notesModule = null;
const loadNotes = () => (notesModule ||= import(NOTES_SCRIPT).then((module) => module.createNotes({
	BASE, esc, get, post, toast, shell,
	demo: () => isDemo(),
	install: (title, text) => installBox(title, text),
	/** The PDF viewer showing `base` (clips, selected text), else null; a
	 * collection's note takes the PDF of any of its papers. */
	viewer: (base) => {
		const shown = panelPaperBase();
		if (!shown || frame.hidden || (shown !== base && !(isCollKey(base) && collPapers(base).includes(shown)))) return null;
		try { return frame.contentWindow.plrViewer || null; } catch { return null; }
	},
	/** "Author Year" of a paper for captions and quotes (from the library record). */
	citeLabel: (base) => {
		const paper = state.lib && state.lib.papers.find((entry) => entry.base === base);
		const label = paper ? [authorsShort(paper.authors), paper.year].filter(Boolean).join(" ") : "";
		return label || base;
	},
	showPage: (base, page) => { const real = isCollKey(base) ? panelPaperBase() : base; if (!real) return; state.panelClosedByUser = false; showPdf(`${BASE}/pdf/${encodeURIComponent(real)}.pdf#page=${page}`); },
	/** A passage of a paper in the PDF panel: its page, the words highlighted. */
	showPassage: (base, page, phrase) => { if (!base) return; state.panelClosedByUser = false; showPdf(`${BASE}/pdf/${encodeURIComponent(base)}.pdf#page=${page}${phrase ? `&search=${encodeURIComponent(phrase)}&phrase=true` : ""}`); },
	/** The paper a clip or quote comes from: the note's own, or for a
	 * collection the PDF shown on the right. */
	pdfBase: (base) => (isCollKey(base) ? panelPaperBase() || base : base),
	/** A piece of the note as a quote above the chat's question box:
	 * the paper's chat opens (a collection: the chat that is open),
	 * the box waits for the question. */
	askAbout: async (base, text) => {
		await closeNotes();
		if (!isCollKey(base) && !(chatIsAbout(base))) await openPaperChat(base);
		setQuote(text.slice(0, 4000));
		$("input").focus();
	},
	/** The papers whose details "Insert paper details" adds. */
	paperBases: (base) => (isCollKey(base) ? collPapers(base) : [base]),
	noted: (base) => {
		refreshWork("notes");
		if (!state.lib || isCollKey(base)) return;
		const list = state.lib.noted || (state.lib.noted = []);
		if (list.includes(base)) return;
		list.push(base);
		const pen = $("rail-library-list").querySelector(`[data-note="${CSS.escape(base)}"]`);
		if (pen) { pen.classList.add("has"); pen.title = "Open notes editor: your notes on this paper"; }
	},
})).catch((error) => { notesModule = null; throw error; }));
export const notesOpen = () => !$("notes").hidden;
export function paperLabel(base) {
	if (isCollKey(base)) { const coll = collByKey(base); return coll ? coll.name : "Notes"; }
	const paper = state.lib && state.lib.papers.find((entry) => entry.base === base);
	if (!paper) return base;
	const lead = [authorsShort(paper.authors), paper.year].filter(Boolean).join(" ");
	return [lead, paper.title || base].filter(Boolean).join(" · ");
}
/** The PDF beside a paper's notes or notebook: its own; beside a
 * collection's, the PDF shown when it is one of the collection's papers,
 * else the first paper's. */
export function showSubjectPdf(base) {
	if (isCollKey(base)) {
		const papers = collPapers(base);
		if (papers.length >= 2 && papers.length <= SEED_LETTERS_MAX) {
			if (papers.every((paper) => state.tabs.some((tab) => tab.id === `paper:${paper}`))) showPanelAgain();
			else showScopeTabs(papers);
			return;
		}
	}
	const real = isCollKey(base) ? (collPapers(base).includes(panelPaperBase()) ? panelPaperBase() : collPapers(base)[0]) : base;
	if (!real) return;
	if (panelPaperBase() !== real) { state.panelClosedByUser = false; showPdf(`${BASE}/pdf/${encodeURIComponent(real)}.pdf`); }
	else showPanelAgain();
}
/** The notes of a library paper or a collection ("@<id>"), the PDF beside them. */
export async function openNotes(base) {
	if (!notesOpen() && !nbOpen()) keepPlace();
	if (nbOpen()) showNbPane(false);
	if (isDemo() && !state.lib) await loadLibrary();
	const loaded = notesOpen() ? () => {} : showLoading();
	showSubjectPdf(base);
	try {
		const notes = await loadNotes();
		state.notesApi = notes;
		state.notesKey = base;
		await notes.open(base, paperLabel(base));
		loaded();
	} catch (error) { loaded(true); toast(`The notepad did not open: ${error.message}`); }
	syncViewbar();
}
export async function closeNotes() {
	if (nbOpen()) showNbPane(false);
	if (!notesModule || !notesOpen()) return;
	await (await notesModule).close();
	syncViewbar();
}
/** Chat | Notes above the chat while a library PDF is in the panel. */
export function syncViewbar() {
	const base = panelPaperBase();
	const bar = $("viewbar-chat");
	bar.hidden = !base || notesOpen() || nbOpen();
	// A chat over several chosen papers: the bar names them all; a new
	// chat and the earlier chats belong to one paper only.
	const seeds = chatSeeds();
	const several = seeds.length > 0 && seeds.includes(base);
	$("btn-paper-newchat").hidden = several;
	$("btn-paper-history").hidden = several;
	if (base) $("viewbar-label").textContent = several ? sharedName(seeds) : paperLabel(base);
}
// The paper's title above the chat or the notepad shows its PDF again.
export async function showPaperPdf(base) {
	if (!base) return;
	if (isCollKey(base)) { showSubjectPdf(base); return; }
	if (panelPaperBase() === base) showPanelAgain();
	else { state.panelClosedByUser = false; showPdf(`${BASE}/pdf/${encodeURIComponent(base)}.pdf`); }
}
function setPaperHistory(open) {
	$("paper-history-menu").hidden = !open;
	$("btn-paper-history").setAttribute("aria-expanded", String(open));
}

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wireNotes() {
	document.addEventListener("click", async (event) => {
		const tab = event.target.closest(".viewtabs [data-view]");
		if (!tab || tab.classList.contains("on")) return;
		const base = nbOpen() ? nb.base : notesOpen() && notesModule ? (await notesModule).base() : panelPaperBase();
		if (!base) return;
		// From a chat over several chosen papers: their shared notes or notebook.
		const seeds = !nbOpen() && !notesOpen() ? chatSeeds() : [];
		if (seeds.length && seeds.includes(base) && tab.dataset.view !== "chat") return selOpen(tab.dataset.view, seeds);
		if (tab.dataset.view === "notebook") return openNotebook(base);
		if (tab.dataset.view === "notes") return openNotes(base);
		await closeNotes();
		// A collection: back to the chat that is open.
		if (isCollKey(base)) return;
		// Back to the chat: this paper's chat, unless the open one is about it.
		if (!(chatIsAbout(base))) await openPaperChat(base);
	});
	$("viewbar-label").addEventListener("click", () => showPaperPdf(panelPaperBase()));
	// Above a paper's chat: a blank new chat about it, and its earlier chats.
	$("btn-paper-newchat").addEventListener("click", async () => {
		const base = panelPaperBase();
		if (!base) return;
		setPaperHistory(false);
		showPdf(`${BASE}/pdf/${encodeURIComponent(base)}.pdf`, true);
		await openPaperChat(base, true);
	});
	$("btn-paper-history").addEventListener("click", async (event) => {
		event.stopPropagation();
		const menu = $("paper-history-menu");
		if (!menu.hidden) return setPaperHistory(false);
		const base = panelPaperBase();
		if (!base) return;
		let chats = [];
		try { chats = ((await get(BASE + "/api/history")).history || []).filter((entry) => entry.paper === base); } catch (error) { toast(error.message); return; }
		const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }); };
		const count = (n) => (n ? ` · ${n} question${n === 1 ? "" : "s"}` : "");
		menu.innerHTML = chats.length
			? chats.map((entry) => `<button type="button" role="menuitem" class="${entry.current ? "current" : ""}" data-paper-history="${esc(entry.id)}"${entry.current ? ' aria-current="true"' : ""} title="${esc(entry.ask || "")}"><span class="q">${esc(entry.ask || "No question yet")}</span><small>${esc(when(entry.computed || entry.started))}${count(entry.asks)}${entry.current ? " · open" : ""}</small></button>`).join("")
			: '<span class="none">No earlier chats about this paper</span>';
		setPaperHistory(true);
	});
	$("paper-history-menu").addEventListener("click", async (event) => {
		const pick = event.target.closest("[data-paper-history]");
		if (!pick) return;
		setPaperHistory(false);
		if (pick.classList.contains("current")) return;
		const loaded = showLoading();
		try {
			state.dialog = await post(BASE + "/api/history/open", { id: pick.dataset.paperHistory });
			loaded();
			render();
			loadHistory();
			showConversationPdf();
		} catch (error) { loaded(true); toast(error.message); }
	});
	document.addEventListener("click", (event) => { if (!$("paper-history-menu").hidden && !event.target.closest("#paper-history-menu, #btn-paper-history")) setPaperHistory(false); });
	document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !$("paper-history-menu").hidden) setPaperHistory(false); });
	$("notes-title").addEventListener("click", async () => showPaperPdf(notesModule ? (await notesModule).base() : panelPaperBase()));
	$("btn-rail-notes").addEventListener("click", () => $("btn-rail").click());
	$("btn-paper-info").addEventListener("click", () => { const base = panelPaperBase(); if (base) showPaperInfo(base); });
}

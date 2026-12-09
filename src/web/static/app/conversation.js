/* The conversation: messages, answers with their citation marks, working
   lines, the start screen, the entry layout with typed examples, render()
   and sending answers. */
import { $, BASE, esc, ICON_DOC, ICON_FOLDER, ICON_FOLDER_BIG, ICON_TRASH, markup, post, state, toast, unbase } from "./core.js";
import { mountResults, renderModal, resultsHtml, tickedInResults } from "./results.js";
import { authorsOnlyAnswers, freshOptions, optionsFromAnswers, optionsPayload, pickedAuthors, pickedJournals, renderOptions, setCount, setMenu } from "./request.js";
import { askPillHtml, chatFromAnswers, chatLib, chatPillsHtml, chatQuestion, chatScope, loadChatLib, renderDrop, setQuote } from "./paperchat.js";
import { activateTab, chatReportUrl, chatSeeds, clearTabs, openPaperTab, openReportTab, paperTab, renderTabs, setPopup, shell, showPanelAgain, showPdf, showReport, syncScopeTabs } from "./panel.js";
import { syncPaperInfoButton } from "./paperinfo.js";
import { syncLibraryTicks } from "./library.js";
import { demoChatLocked, isDemo, renderDemoAsks } from "./demo.js";

/* ---------------- rendering the conversation ---------------- */
export function lineHtml(line) {
	const time = line.time.slice(11, 19);
	let cls = "";
	if (/done$|^written |verified \d|index ready|OK/.test(line.text)) cls = "ok";
	else if (/failed|error|unreachable|cancel/i.test(line.text)) cls = "bad";
	else if (/dropped|note:|warning|skipped|not queried/i.test(line.text)) cls = "warn";
	return `<span class="dim">${esc(time)}</span> <span class="${cls}">${esc(line.text)}</span>\n`;
}

function chipsHtml(message) {
	if (!message.chips || !message.chips.length) return "";
	return `<div class="chips">${message.chips.map((chip) => {
		const classes = ["chip", chip.toggle ? "toggle" : "", chip.toggle && chip.on ? "on" : "", chip.primary ? "primary" : ""].filter(Boolean).join(" ");
		return `<button type="button" class="${classes}" data-chip="${esc(chip.id)}" ${chip.disabled ? "disabled" : ""} ${chip.title ? `title="${esc(chip.title)}"` : ""}>${esc(chip.label)}</button>`;
	}).join("")}</div>`;
}

function listHtml(message) {
	const list = message.list;
	if (!list) return "";
	const type = list.single ? "radio" : "checkbox";
	return `<details class="list" ${list.open ? "open" : ""}><summary>${esc(list.summary)}</summary><div class="items">${list.items.map((item) => `<label><input type="${type}" name="list-${message.id}" data-id="${esc(item.id)}" ${item.on ? "checked" : ""} ${message.spent ? "disabled" : ""}><span>${esc(item.label)}</span></label>`).join("")}</div></details>`;
}

/** The keyword blocks as rows of terms: one row per block (a paper must
 * match every row), one small box per term (alternatives inside a row).
 * "+" adds a term, "x" removes one, "+ Add block" a new row. */
function termHtml(term, disabled) {
	return `<span class="term"><input type="text" value="${esc(term)}" size="${Math.max(3, term.length)}" ${disabled ? "disabled" : ""} aria-label="Term"><button type="button" class="ed" data-ed="rmterm" title="Remove this term" aria-label="Remove term">×</button></span>`;
}
function blockRowHtml(line, disabled) {
	const terms = String(line).split(/\s+OR\s+/).map((term) => term.trim()).filter(Boolean);
	return `<div class="brow">${(terms.length ? terms : [""]).map((term) => termHtml(term, disabled)).join("")}<button type="button" class="ed add" data-ed="addterm" title="Add a synonym to this block" aria-label="Add term">+</button><button type="button" class="ed rm" data-ed="rmblock" title="Remove this block" aria-label="Remove block">${ICON_TRASH}</button></div>`;
}
export function editorHtml(message) {
	if (!message.editor) return "";
	const disabled = Boolean(message.spent);
	return `<div class="blocks">${message.editor.map((line, index) => `${index ? '<div class="and">and</div>' : ""}${blockRowHtml(line, disabled)}`).join("")}<button type="button" class="ed addblock" data-ed="addblock">+ Add block</button></div>`;
}
/** Edits inside a block editor change the page only; the rows are read
 * when a chip is clicked (collect). */
export function editBlocks(event) {
	const button = event.target.closest("button[data-ed]");
	if (!button) return false;
	const blocks = button.closest(".blocks");
	const row = button.closest(".brow");
	const action = button.dataset.ed;
	if (action === "addterm") {
		button.insertAdjacentHTML("beforebegin", termHtml("", false));
		button.previousElementSibling.querySelector("input").focus();
	} else if (action === "rmterm") {
		const term = button.closest(".term");
		if (row.querySelectorAll(".term").length > 1) term.remove(); else term.querySelector("input").value = "";
	} else if (action === "rmblock") {
		if (blocks.querySelectorAll(".brow").length > 1) {
			const separator = row.previousElementSibling && row.previousElementSibling.classList.contains("and") ? row.previousElementSibling : row.nextElementSibling;
			if (separator && separator.classList.contains("and")) separator.remove();
			row.remove();
		}
	} else if (action === "addblock") {
		button.insertAdjacentHTML("beforebegin", `<div class="and">and</div>${blockRowHtml("", false)}`);
		button.previousElementSibling.querySelector("input").focus();
	}
	return true;
}
/** One "a OR b" line per block row, empty rows left out. */
export function blockLines(node) {
	return Array.from(node.querySelectorAll(".blocks .brow"))
		.map((row) => Array.from(row.querySelectorAll("input")).map((input) => input.value.trim()).filter(Boolean).join(" OR "))
		.filter(Boolean);
}

/** The engine's prose with its [n] markers turned into page links, and
 * the model's light markdown (bold, bullet lines, bold-only heading
 * lines) rendered. Everything is escaped first; links come from the
 * server's hrefs only. */
/** Passage numbers for the chat: the engine's markers are paper-level
 * [n] (one paper = every marker [1]); here each cited PASSAGE gets its
 * own number in order of first appearance, the same passage always the
 * same number. Pure display over the engine's `sites` (chunk_id, page);
 * the protocol and the HTML reports keep the paper numbering. */
/** Passage numbers counted within each paper (first occurrence order). */
function paperPassageNumbers(sites) {
	const numbers = new Map();
	const perPaper = new Map();
	for (const site of sites || []) {
		const key = `${site.paper_key}#${site.chunk_id}`;
		if (numbers.has(key)) continue;
		const n = (perPaper.get(site.paper_key) || 0) + 1;
		perPaper.set(site.paper_key, n);
		numbers.set(key, n);
	}
	return (site) => numbers.get(`${site.paper_key}#${site.chunk_id}`);
}
/** One letter per paper for the whole conversation, in the order the
 * answers first cite them, so A stays the same paper in every answer
 * and on its tab. */
/** Up to this many chosen papers get their letters and PDF tabs in the
 * order of the choice, before any citation. Keep in step with
 * SEED_LETTERS_MAX in src/web/dialog.ts. */
export const SEED_LETTERS_MAX = 8;
export const letterOf = (n) => (n < 26 ? String.fromCharCode(65 + n) : `${String.fromCharCode(65 + Math.floor(n / 26) - 1)}${String.fromCharCode(65 + (n % 26))}`);
/** The library base name in a served PDF link ("/pdf/<base>.pdf#page=3"). */
export function baseOfPdfHref(href) {
	const match = href ? /\/pdf\/([^?#/]+?)\.pdf(?:[?#]|$)/i.exec(href) : null;
	if (!match) return "";
	try { return decodeURIComponent(match[1]); } catch { return match[1]; }
}
/** The chosen papers that are lettered (and tabbed) up front: a set of 2..8. */
export function seedBases(view = state.dialog) {
	const scope = view && view.answers && view.answers.scope;
	return Array.isArray(scope) && scope.length >= 2 && scope.length <= SEED_LETTERS_MAX ? scope : [];
}
export function paperLetters(view = state.dialog) {
	const letters = new Map();
	const papers = new Map();
	const seeded = new Map(seedBases(view).map((base, i) => [base, letterOf(i)]));
	let n = seeded.size;
	for (const message of (view && view.messages) || []) {
		if (message.role !== "answer" || !message.answer || !message.answer.answer) continue;
		const round = message.answer.answer;
		for (const site of round.sites || []) {
			if (letters.has(site.paper_key)) continue;
			const pdf = message.answer.pdfUrls && message.answer.pdfUrls[site.paper_key];
			letters.set(site.paper_key, seeded.get(baseOfPdfHref(pdf)) || letterOf(n++));
			const ref = (round.references || []).find((entry) => entry.key === site.paper_key);
			if (ref) papers.set(site.paper_key, { ref, pdf });
		}
	}
	state.letterPapers = papers;
	return letters;
}
function passageNumbers(sites) {
	const numbers = new Map();
	for (const site of sites || []) {
		const key = `${site.paper_key}#${site.chunk_id}`;
		if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
	}
	return (site) => numbers.get(`${site.paper_key}#${site.chunk_id}`);
}
/** Citation marks: the paper's letter (fixed per conversation, see
 * paperLetters) plus the passage's number within that paper (A1, A2,
 * B1 ...); a chat on one PDF keeps plain numbers. Each mark opens its
 * passage; hovering it shows the passage (citeCard). */
function proseHtml(prose, sites, hrefs, msgId = "", letters = null) {
	let index = 0;
	const numberOf = letters ? paperPassageNumbers(sites) : passageNumbers(sites);
	const withMarkers = esc(prose).replace(/\[(\d+)\]/g, (match) => {
		const site = sites && sites[index];
		const href = hrefs && hrefs[index];
		const i = index++;
		if (!site) return match;
		const label = `${letters ? letters.get(site.paper_key) || "" : ""}${numberOf(site)}`;
		return `<a ${href ? `href="${esc(href)}"` : ""} class="cite ${href ? "pdf-link" : ""}" data-msg="${esc(msgId)}" data-i="${i}" data-paper="${esc(site.paper_key)}">${esc(label)}</a>`;
	});
	const inline = (text) => text.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:]|$)/g, "$1<i>$2</i>");
	const out = [];
	let list = null;
	const flush = () => { if (list) { out.push(`<ul>${list.join("")}</ul>`); list = null; } };
	for (const raw of withMarkers.split(/\n/)) {
		const line = raw.trim();
		if (!line) { flush(); continue; }
		const bullet = /^(?:[*\-\u2022]|\d+[.)])\s+(.*)$/.exec(line);
		if (bullet) { (list = list || []).push(`<li>${inline(bullet[1])}</li>`); continue; }
		flush();
		const heading = /^(?:#{1,4}\s+(.*)|\*\*([^*]+)\*\*:?)$/.exec(line);
		if (heading) { out.push(`<p class="h">${inline(heading[1] || heading[2])}</p>`); continue; }
		out.push(`<p>${inline(line)}</p>`);
	}
	flush();
	return out.join("");
}

export function authorsShort(authors) {
	if (!authors || !authors.length) return "";
	const first = String(authors[0]).split(/\s+/).pop();
	return authors.length > 2 ? `${first} et al.` : authors.length === 2 ? `${first} and ${String(authors[1]).split(/\s+/).pop()}` : first;
}

/** A chat on one PDF shows that PDF on the right (reopened from History);
 * any other conversation closes the panel. */
export function showConversationPdf() {
	if (onePdfChat()) {
		state.panelClosedByUser = false;
		showPdf(`${BASE}/pdf/${encodeURIComponent(state.dialog.answers.scope[0])}.pdf`, true);
	} else if (chatSeeds().length && state.tabs.length) showPanelAgain(); // its papers' tabs (render opened them)
	else closePanel();
}
/** Closes the panel and forgets what it showed: the title bar above the
 * chat and the right-edge handle follow the panel's PDF, so a hidden PDF
 * of the last conversation must not linger (folding keeps it). */
export function closePanel() {
	setPopup(false);
	shell.classList.add("no-report");
	state.report = { url: null, name: null };
	state.seedKey = ""; // a chat's paper tabs open again on the next render
	syncPaperInfoButton();
}
/** The open conversation is a chat on ONE PDF (from the library, or dropped). */
/** The open chat is about exactly this paper: a one-PDF chat, or a
 * library chat narrowed to it (the row's report button starts one). */
export function chatIsAbout(base, dialog = state.dialog) {
	const scope = dialog && dialog.answers ? dialog.answers.scope : null;
	return Array.isArray(scope) && scope.length === 1 && scope[0] === base;
}
export function onePdfChat(dialog = state.dialog) {
	// A single paper picked in the "+" menu carries a scope label: that is
	// a library chat narrowed to one paper, not a one-PDF chat.
	return Boolean(dialog && dialog.answers && Array.isArray(dialog.answers.scope) && dialog.answers.scope.length === 1 && !dialog.answers.scopeLabel);
}
// A reply without any cited passage (small talk, "thanks", a question
// the PDF does not answer): shown as it is, marked quietly as not
// backed by the PDF. The HTML reports keep their strong warning.
const UNCITED_TAG = '<span class="uncited" title="The model cited no passage: nothing in this reply is backed by the PDF">no source cited</span>';
/* ---- where a chat question is answered from ----
 * The chat's own papers, the rest of the library, the model's memory or
 * the web. Every answer is a block with a fine edge in its source's
 * colour; the head line names the source and carries the job's status. */
export const ASK_ICON = {
	paper: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l4 4v14H7z"/><path d="M14 3v4h4"/></svg>',
	library: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4v16"/><path d="M9 4v16"/><path d="M13 5l5 15"/><path d="M3 20h18"/></svg>',
	memory: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z"/><path d="M19 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/></svg>',
	web: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c3 3 3 15 0 18"/><path d="M12 3c-3 3-3 15 0 18"/></svg>',
};
const ASK_AGAIN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 0 1 13.7-5.6L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-13.7 5.6L4 15"/><path d="M4 20v-5h5"/></svg>';
const ASK_TIP = {
	paper: "Written by the model from passages of the chat's PDFs. Open the cited pages to check it.",
	library: "Written by the model from passages of the other papers in your library. Open the cited pages to check it.",
	memory: "Written from the model's memory, without any source. It may be wrong or invented.",
	web: "Written by the model from web pages your search engine found. Open the links to check it.",
};
export const ASK_ROW = {
	paper: "The chat's PDFs only, cited by page",
	library: "The other PDFs of your library, cited by page",
	memory: "No sources. May be wrong",
	web: "Via your search engine. The question leaves this machine",
};
const ASK_WAIT = { paper: "retrieving passages", library: "searching your library", memory: "writing the answer", web: "asking your search engine" };
/** The title of a source; the chat's own papers are named by their number. */
export function askTitle(source, scope) {
	if (source === "library") return "From your library";
	if (source === "memory") return "From model memory";
	if (source === "web") return "From the web";
	if (scope === "library") return "From your library";
	if (scope === "none") return "From the chosen papers";
	return Array.isArray(scope) && scope.length > 1 ? `From these ${scope.length} papers` : "From this paper";
}
/** The sources a chat offers: no "rest of the library" over the whole library. */
export function askSources(scope) {
	return scope === "library" ? ["paper", "memory", "web"] : ["paper", "library", "memory", "web"];
}
/** The papers the next question goes to: the ticks of a chat over several
 * papers ("none" while nothing is chosen), else the chat's own scope. */
export function askScope() {
	if (state.chatMenu) {
		const pick = chatScope();
		return pick.chosen ? pick.scope : "none";
	}
	return state.dialog && state.dialog.answers ? state.dialog.answers.scope : null;
}
export function currentAskSource() {
	const scope = askScope();
	const source = state.askSource || "paper";
	return askSources(scope).includes(source) ? source : "paper";
}
/** The job behind an answer: its own, or the working line before it. */
function jobOfMessage(message) {
	if (message.job) return message.job;
	const all = (state.dialog && state.dialog.messages) || [];
	for (let i = all.indexOf(message) - 1; i >= 0; i -= 1) {
		if (all[i].role === "working") return all[i].job || "";
		if (all[i].role === "answer" || all[i].role === "free") break;
	}
	return "";
}
const isChatJob = (message) => Boolean(message.source) || /^question:/.test(message.jobLabel || "");
/** The head line of an answer block: icon, title, then in grey the
 * running step, the reason of a failure, or what the answer used. A
 * click opens the job's log. */
function askHeadHtml({ source, scope, job, mode, status }) {
	const lines = (job && state.lines.get(job)) || [];
	const open = job && state.workingOpen.has(job);
	const live = mode === "running" || mode === "failed" || mode === "cancelled";
	return `<details class="working anshead" ${job ? `data-job="${esc(job)}"` : ""} ${open ? "open" : ""}><summary title="${esc(ASK_TIP[source])}"><span class="aico">${ASK_ICON[source]}</span><span class="attl">${esc(askTitle(source, scope))}</span><span class="${live ? "wstatus" : "afacts"}">${esc(status || "")}</span>${mode === "running" && job ? '<button type="button" class="stop-job" title="Stop the job (Esc)">Stop</button>' : ""}</summary><pre>${lines.slice(-200).map(lineHtml).join("") || '<span class="dim">no progress lines kept</span>'}</pre></details>`;
}
const seconds = (took) => (took ? `${took} s` : "");
function answerFacts(message) {
	const round = message.answer && message.answer.answer;
	const sites = (round && round.sites) || [];
	const parts = [];
	if ((message.source || "paper") === "library") {
		const cited = new Set(sites.map((site) => site.paper_key)).size;
		parts.push(message.searched ? `${cited} of ${message.searched} papers` : `${cited} paper${cited === 1 ? "" : "s"}`);
	} else {
		const passages = new Set(sites.map((site) => `${site.paper_key}#${site.chunk_id}`)).size;
		parts.push(`${passages} passage${passages === 1 ? "" : "s"}`);
	}
	if (message.took) parts.push(seconds(message.took));
	return parts.join(" · ");
}
/** "Ask again with": the same question put to another source. */
function againHtml(message) {
	if (isDemo()) return "";
	return `<div class="again"><button type="button" class="again-btn" data-again="${message.id}" title="Put the same question to another source">${ASK_AGAIN_ICON}Ask again with ▾</button></div>`;
}
/** An answer from the model's memory or the web. */
function freeHtml(message) {
	const free = message.free;
	let html = proseHtml(free.prose || "", [], []);
	if (free.kind === "web") {
		const byNumber = new Map((free.links || []).map((link) => [String(link.n), link]));
		html = html.replace(/\[(\d+)\]/g, (match, n) => {
			const link = byNumber.get(n);
			return link ? `<a class="cite web" href="${esc(link.url)}" target="_blank" rel="noopener noreferrer" title="${esc(`${link.title} · ${link.host}`)}">W${esc(n)}</a>` : "";
		});
	} else {
		// Publications the model named from memory: marked, never linked.
		for (const mention of free.mentions || []) html = html.split(esc(mention)).join(`<span class="memref" title="Named from the model's memory; not a checked reference">${esc(mention)}</span>`);
	}
	const list = free.kind === "web" && (free.links || []).length
		? `<ul class="websrcs">${free.links.map((link) => `<li><span class="n">W${link.n}</span><a href="${esc(link.url)}" target="_blank" rel="noopener noreferrer">${esc(link.title)}</a> <span class="host">${esc(link.host)}</span></li>`).join("")}</ul>` : "";
	const facts = [free.kind === "web" ? `${(free.links || []).length} of ${free.hits || 0} results` : "", seconds(message.took)].filter(Boolean).join(" · ");
	return `<div class="ans src-${free.kind}">${askHeadHtml({ source: free.kind, job: jobOfMessage(message), mode: "done", status: facts })}<div class="answer"><div class="prose">${html}</div>${list}</div>${againHtml(message)}</div>`;
}
/** The line of a chat question while it runs, was stopped or failed. A
 * finished one shows nothing: its answer carries the head line. */
function chatWorkingHtml(message) {
	if (message.jobState === "done") return "";
	const source = message.source || "paper";
	const mode = message.jobState === "running" ? "running" : message.jobState === "cancelled" ? "cancelled" : "failed";
	return `<div class="msg assistant"><div class="ans src-${source} ${mode === "running" ? "loading" : "failed"}">${askHeadHtml({ source, scope: state.dialog && state.dialog.answers ? state.dialog.answers.scope : null, job: message.job, mode, status: workingStatus(message) })}</div></div>`;
}
function answerHtml(view, msgId) {
	const round = view.answer;
	state.answerViews = state.answerViews || new Map();
	state.answerViews.set(String(msgId), view);
	// The prose with its citation marks, nothing below it: the passage,
	// the paper and its DOI show when hovering a mark.
	const own = ((state.dialog && state.dialog.messages) || []).find((message) => String(message.id) === String(msgId));
	const letters = onePdfChat() && !(own && own.source === "library") ? null : paperLetters();
	return `<div class="answer ${round.grounded ? "" : "ungrounded"}">${round.grounded ? "" : UNCITED_TAG}<div class="prose">${proseHtml(round.prose, round.sites || [], view.hrefs, msgId, letters)}</div></div>`;
}

function cardHtml(message) {
	const card = message.card;
	const folderButton = `<button type="button" class="folder" data-folder="${esc(card.stage)}" ${card.path ? `data-path="${esc(card.path)}"` : ""} title="Show ${esc(card.path || `${card.stage}/`)} in the file manager">${ICON_FOLDER}</button>`;
	if (card.kind === "folder") {
		return `<div class="filecard">${ICON_FOLDER_BIG}<div class="txt"><span class="name plain">${esc(card.name)}</span><small>${esc(card.label)}</small></div>${folderButton}</div>`;
	}
	return `<div class="filecard">${ICON_DOC}<div class="txt"><a href="${esc(card.url || "#")}" class="card-open" data-url="${esc(card.url || "")}" data-name="${esc(card.name)}" title="Open on the right">${esc(card.name)}</a><small>${esc(card.label)}</small></div>${folderButton}</div>`;
}

/** A job: one line with its dot and the current progress line; a click
 * opens the full log (the dark block). */
function workingStatus(message) {
	const lines = state.lines.get(message.job) || [];
	// A chat question: the running step, "stopped", or the reason.
	if (isChatJob(message)) {
		if (message.jobState === "running") return `${lines.length ? lines[lines.length - 1].text : ASK_WAIT[message.source || "paper"]} ...`;
		if (message.jobState === "cancelled") return "stopped";
		if (message.jobState === "done") return "";
		// The reason in short; the hint after " -- " and the rest are in the log.
		const why = String(message.jobError || "see the log").split(" -- ")[0].split(": LLM server at ")[0];
		return `failed: ${why.length > 160 ? `${why.slice(0, 157)}...` : why}`;
	}
	if (message.jobState === "running") return lines.length ? `${lines[lines.length - 1].text} ...` : `${message.jobLabel} ...`;
	return `${message.jobState === "done" ? "Done" : message.jobState === "cancelled" ? "Stopped" : "Failed"}: ${message.jobLabel}`;
}
export function workingHtml(message) {
	const lines = state.lines.get(message.job) || [];
	const running = message.jobState === "running";
	const open = state.workingOpen.has(message.job);
	return `<details class="working" data-job="${esc(message.job)}" ${open ? "open" : ""}><summary title="Show what is happening"><span class="dot ${running ? "busy" : message.jobState === "done" ? "" : "bad"}"></span><span class="wstatus">${esc(workingStatus(message))}</span>${running ? '<button type="button" class="stop-job" title="Stop the job (Esc)">Stop</button>' : ""}</summary><pre>${lines.slice(-200).map(lineHtml).join("") || '<span class="dim">waiting for the first progress line ...</span>'}</pre></details>`;
}

export function messageHtml(message) {
	switch (message.role) {
		case "user":
			return `<div class="msg user" data-id="${message.id}"><div class="bubble">${esc(message.text)}</div></div>`;
		case "working":
			return isChatJob(message) ? chatWorkingHtml(message) : workingHtml(message);
		case "free":
			return `<div class="msg assistant" data-id="${message.id}">${freeHtml(message)}</div>`;
		case "card":
			return `<div class="msg card" data-id="${message.id}">${cardHtml(message)}</div>`;
		case "results":
			return `<div class="msg results" data-id="${message.id}" data-run="${esc(message.run)}">${resultsHtml(message.run)}</div>`;
		case "answer":
			return `<div class="msg assistant ${message.spent ? "spent" : ""}" data-id="${message.id}" data-step="${esc(message.step || "")}"><div class="ans src-${esc(message.source || "paper")}">${askHeadHtml({ source: message.source || "paper", scope: message.answer.answer ? message.answer.answer.scope : null, job: jobOfMessage(message), mode: "done", status: answerFacts(message) })}${answerHtml(message.answer, message.id)}${againHtml(message)}</div>${onePdfChat() ? "" : chipsHtml(message)}</div>`;
		case "divider":
			return `<div class="msg divider" data-id="${message.id}"><span>${esc(message.text || "")}</span></div>`;
		default:
			return `<div class="msg assistant ${message.spent ? "spent" : ""} ${message.help ? "help" : ""}" data-id="${message.id}" data-step="${esc(message.step || "")}" ${message.single ? 'data-single="1"' : ""}>${message.text ? `<p>${markup(message.text)}</p>` : ""}${editorHtml(message)}${message.note ? `<p class="note">${markup(message.note)}</p>` : ""}${listHtml(message)}${chipsHtml(message)}</div>`;
	}
}

/** The input box says what the open step expects. */
export function placeholderFor(step) {
	switch (step) {
		case "ask": case "finished": {
			const source = state.askPill ? currentAskSource() : "paper";
			if (source === "library") return "Ask the rest of your library ...";
			if (source === "memory") return "Ask the model's memory ...";
			if (source === "web") return "Ask the web ...";
			return onePdfChat() ? "Ask another question about this PDF ..." : "Ask a question about the PDFs ...";
		}
		case "start": case "topic": return "Describe what you are looking for ...";
		case "blocks": return "Confirm or edit the blocks above, or type new lines ...";
		case "period": return "Pick a period, or type a range such as 2015-2024 ...";
		case "journals": return "Tick journals above, or type numbers, a name, or \"all\" ...";
		case "authors": return "Tick authors above, type numbers, a name, or \"all\" ...";
		case "pick": return "Tick papers in the list above, or type row numbers, DOIs, \"all\" or \"code\" ...";
		case "mailto": return "Your email address, or continue without Unpaywall ...";
		case "questions": return "Your questions, each ending with a question mark ...";
		case "confirm": return "Search, or type count 30 / cites 5 / code on / code off ...";
		default: return "Type your answer or question ...";
	}
}

/** The start screen: the opening question and two tiles, nothing else. */
/** The start screen (design/2026-10-28_startseite_entwuerfe, variant F
 * "two groups"): three lines slide in one after another, the fourth is
 * typed letter by letter in two colours -- sage up to "you run,", rosé
 * for "even small, local ones." -- and settles to ink. Played once per
 * browser session; reduced-motion users and later visits see the
 * settled state at once. The wording never changes with the setup. */
const HERO_LINES = ["Search the literature.", "Select the papers.", "Summarize and synthesize."];
const HERO_LAST = [["Streamlined for local AI models", "g1"]];
// The same mark as the favicon and the rail (index.html): a white bold
// italic serif pi on a disc, placed by its measured ink bounds. It stands
// from the first frame; only the lines and tiles animate.
const HERO_MARK = '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="16" fill="currentColor"/><text x="15.72" y="22" text-anchor="middle" font-family="Georgia,serif" font-weight="700" font-style="italic" font-size="22" fill="#fff">&pi;</text></svg>';
/* The page's first content (index.html): the start screen with only
   its pulsing pi mark visible. Shown again while a conversation loads. */
const BOOT_HTML = $("thread").innerHTML;
/** While another view is fetched (a conversation, a paper's notes),
 * the thread does not keep showing the view before it: the start
 * screen goes blank at once (it would jump aside when the PDF panel
 * opens), any view gives way to the pulsing mark when the wait gets
 * long. Returns the function that ends it: `failed` puts the old view
 * back. */
export function showLoading() {
	const chat = document.querySelector(".chat");
	const thread = $("thread");
	let swapped = false;
	if (thread.querySelector(".hero")) chat.classList.add("switching");
	const timer = setTimeout(() => {
		swapped = true;
		chat.classList.remove("entry", "resultsview", "dropmode", "switching");
		chat.classList.add("booting", "startscreen");
		thread.innerHTML = BOOT_HTML;
	}, 400);
	return (failed = false) => {
		clearTimeout(timer);
		chat.classList.remove("switching");
		if (failed) { if (swapped) render(); return; }
		chat.classList.add("arriving");
		setTimeout(() => chat.classList.remove("arriving"), 250);
	};
}
function heroHtml() {
	const stroke = 'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"';
	let played = false;
	try { played = sessionStorage.getItem("plr-hero-played") === "1"; } catch { /* storage blocked: animate every time */ }
	const reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	const animate = !played && !reduce;
	const last = animate ? "" : HERO_LAST.map(([text, group]) => `<i class="${group}">${esc(text)}</i>`).join("");
	return `<div class="hero ${animate ? "animate" : "settled"}">
<div class="hero-mark">${HERO_MARK}</div>
<h1>${HERO_LINES.map((line, i) => `<span class="fly" style="animation-delay: ${0.2 + i * 0.75}s">${esc(line)}</span>`).join("")}<span class="typed" id="hero-typed">${last}</span></h1>
<div class="tiles">
<button type="button" class="tile" data-start="search" title="Search papers, tick the ones you want, download the open-access PDFs"><svg viewBox="0 0 24 24" ${stroke}><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21M10.5 7.5v6M8.3 11.3l2.2 2.2 2.2-2.2"/></svg><span>search &amp; select</span></button>
<button type="button" class="tile" data-start="synthesis" title="Chat about one PDF, or write a report over several"><svg viewBox="0 0 24 24" ${stroke}><path d="M7 3h8l4 4v6"/><path d="M15 3v4h4M7 3v18h6"/><path d="M20.5 12.5l-6 6-2.5.6.6-2.5 6-6a1.3 1.3 0 0 1 1.9 1.9z"/></svg><span>summarize &amp; synthesize</span></button>
</div>
</div>`;
}

/** Type the fourth line (two colour groups) after the first three stand. */
function heroAnimate() {
	const el = $("hero-typed");
	const hero = el && el.closest(".hero.animate");
	if (!hero || hero.dataset.started) return;
	hero.dataset.started = "1";
	try { sessionStorage.setItem("plr-hero-played", "1"); } catch { /* fine */ }
	const chars = [];
	for (const [text, group] of HERO_LAST) for (const ch of text) chars.push([ch, group]);
	let k = 0;
	const step = () => {
		if (!document.body.contains(el)) return; // the conversation moved on
		const [ch, group] = chars[k++];
		const i = document.createElement("i");
		i.textContent = ch;
		i.className = group;
		el.appendChild(i);
		if (k < chars.length) { setTimeout(step, 34); return; }
		el.classList.remove("caret");
		hero.querySelector(".tiles").classList.add("in");
		setTimeout(() => hero.classList.add("settled"), 1600);
	};
	// Start typing when the third line has finished sliding in, never on
	// a fixed clock: browsers start CSS animations late on a busy first
	// paint and pause them in a tab that is not visible (a page opened
	// in the background), while timers keep running -- the fourth line
	// must not overtake the third. The animation's own `finished`
	// promise waits for both; a clock only where it is missing.
	let started = false;
	const begin = () => { if (started) return; started = true; el.classList.add("caret"); step(); };
	const lines = hero.querySelectorAll("h1 span.fly");
	const third = lines[lines.length - 1];
	const slide = third && typeof third.getAnimations === "function" ? third.getAnimations()[0] : null;
	if (slide) slide.finished.then(() => setTimeout(begin, 250), begin);
	else if (third) {
		third.addEventListener("animationend", () => setTimeout(begin, 250), { once: true });
		setTimeout(begin, 6000);
	} else begin();
}

export function render() {
	if (state.holdView) return; // the view before stays until the next one is ready
	const view = state.dialog;
	if (!view) return;
	const thread = $("thread");
	const first = view.messages[0];
	const alone = view.messages.length === 1 && !view.pending && !view.activeJob;
	// The start screen replaces the opening question; a conversation that
	// holds only its first stage question (the rail's "+ New ..." rows) is
	// laid out as an entry: question and input box together in the middle.
	const fresh = alone && view.step === "start" && Boolean(first.chips && first.chips.some((chip) => chip.id === "search"));
	const entry = alone && !fresh && first.role === "assistant";
	document.querySelector(".chat").classList.toggle("entry", entry);
	// The start screen offers the two tiles only; no input box.
	document.querySelector(".chat").classList.toggle("startscreen", fresh);
	document.querySelector(".chat").classList.remove("booting");
	// A fresh start screen is not rebuilt while it is already showing
	// (dialog frames arrive during the build-up; a rebuild would restart it).
	if (fresh && thread.querySelector(".hero:not(.boot)")) { renderStages(view); return; }
	// Stage 1 after a search is a results page, not a chat: the newest list
	// stands alone (a running search above it); download, contact and
	// edited blocks run in a window over it; the input box is away. The
	// quiet messages of those steps never enter the thread.
	const lists = view.messages.filter((message) => message.role === "results");
	const resultsView = !fresh && lists.length > 0 && view.stage && view.stage.stage === 1;
	document.querySelector(".chat").classList.toggle("resultsview", resultsView);
	// The synonym button: the model's blocks open as a drop-down under
	// the request box (the request stays in the box), edited there, then
	// searched. Also while the model is still proposing them.
	const asking = view.pending === "asking the model for keyword blocks";
	const dropMode = !fresh && !lists.length && Boolean(view.answers && view.answers.synonyms)
		&& (view.step === "blocks" || (asking && (view.step === "start" || view.step === "topic")));
	state.dropMode = dropMode;
	document.querySelector(".chat").classList.toggle("entry", entry || dropMode);
	document.querySelector(".chat").classList.toggle("dropmode", dropMode);
	renderDrop(view, dropMode);
	let parts;
	if (fresh) parts = [heroHtml()];
	else if (dropMode) {
		const question = view.messages.find((message) => message.role === "assistant" && message.step === "topic");
		parts = [`<div class="msg assistant"><p>${markup(question ? question.text : "What are you looking for?")}</p></div>`];
	} else if (resultsView) {
		// Above the list: the request in full and the search's own log
		// (collapsed once done, its dot green), then a running search.
		const lastList = lists[lists.length - 1];
		const index = view.messages.indexOf(lastList);
		const before = view.messages.slice(0, index);
		// One working line only: a follow-up search (add code, search
		// again) takes the place of the line of the search before it.
		const after = view.messages.slice(index + 1);
		const working = (message) => message.role === "working" && !message.quiet;
		const log = [...after].reverse().find(working) || [...before].reverse().find(working);
		const asked = view.answers ? view.answers.topic || authorsOnlyAnswers(view.answers) : "";
		const request = asked ? `<div class="msg user request"><div class="bubble">${esc(asked)}</div></div>` : "";
		parts = [request, log ? messageHtml(log) : "", messageHtml(lastList)];
	} else {
		// The opening and request questions leave the thread once answered
		// (a user message follows them).
		const answered = (message, index) => (message.step === "topic" || message.step === "start") && message.role === "assistant" && view.messages.slice(index + 1).some((later) => later.role === "user");
		parts = view.messages.filter((message, index) => !message.quiet && !answered(message, index)).map(messageHtml);
	}
	// A stage's start page names its stage above the question (the same
	// icon and name as in the rail).
	if ((entry || dropMode) && view.stage) {
		const n = view.stage.stage === 2 ? 2 : 1;
		const icon = document.querySelector(`#stage-${n} svg`);
		parts.unshift(`<div class="stagehead">${icon ? icon.outerHTML : ""}<span>${n === 2 ? "Summarize &amp; synthesize" : "Search &amp; select"}</span></div>`);
	}
	if (view.pending && !dropMode) {
		const asking = !resultsView && view.answers && view.answers.pendingSource && ["ask", "answering"].includes(view.step);
		parts[resultsView ? "unshift" : "push"](asking
			? `<div class="msg assistant"><div class="ans src-${esc(view.answers.pendingSource)} loading">${askHeadHtml({ source: view.answers.pendingSource, scope: view.answers.scope, job: "", mode: "running", status: `${view.pending} ...` })}</div></div>`
			: `<div class="msg pending"><span class="dot busy"></span>${esc(view.pending)} ...</div>`);
	}
	const keepTop = thread.scrollTop;
	thread.innerHTML = parts.join("");
	if (fresh) heroAnimate();
	mountResults();
	renderModal(view, resultsView);
	// Another conversation: the tabs of the last one go -- before the
	// tabs of this one are opened below.
	if (state.tabsSession !== view.chatSession) { setQuote(""); clearTabs(); state.tabsSession = view.chatSession; state.seedKey = ""; }
	// A chat over a chosen set of papers: their PDFs as tabs A, B ... at once
	// (again when the choice changes).
	syncScopeTabs(view);
	// A fresh answer while a PDF is open on the right: the PDF jumps to
	// the first cited passage, marked (a click on any [n] shows another).
	const answers = view.messages.filter((message) => message.role === "answer" && message.answer);
	const newest = answers[answers.length - 1];
	if (newest && state.autoCited !== newest.id) {
		const hrefs = newest.answer.hrefs || [];
		const firstIndex = hrefs.findIndex(Boolean);
		const first = hrefs[firstIndex];
		const fresh = state.autoCited !== undefined; // answers present at page load are not replayed
		state.autoCited = newest.id;
		const showingPdf = state.report && /^\/pdf\//.test(unbase(state.report.url || "")) && !state.panelClosedByUser;
		const sites = (newest.answer.answer && newest.answer.answer.sites) || [];
		if (!onePdfChat(view) && sites.length) {
			// Several papers: a tab for every paper the answer cites.
			for (const key of new Set(sites.map((site) => site.paper_key))) paperTab(key);
			renderTabs();
			// The demo opens it with every answer: the passage is the point.
			if (fresh && first && (showingPdf || isDemo() || state.tabs.some((tab) => tab.id === state.activeTab))) openPaperTab(sites[firstIndex].paper_key, first);
			else if (!state.activeTab && !shell.classList.contains("no-report")) activateTab(state.tabs[0].id);
		} else if (fresh && first && (showingPdf || isDemo()) && newest.source !== "library") showPdf(first);
	} else if (!newest && state.autoCited === undefined) state.autoCited = null;
	// Every dialog change follows an answer or finishes a wait: show it.
	// A results page keeps the reader's place; only a new list starts at its top.
	if (resultsView) {
		const run = lists[lists.length - 1].run;
		if (state.shownList !== run) { state.shownList = run; thread.scrollTop = 0; }
		else thread.scrollTop = keepTop;
	} else {
		state.shownList = null;
		thread.scrollTop = thread.scrollHeight;
	}
	renderStages(view);
	const busy = Boolean(view.activeJob) || Boolean(view.pending);
	$("input").disabled = busy;
	$("btn-send").disabled = busy;
	// The request box of a search says "Search" and carries the code,
	// synonym and period buttons.
	const request = (view.step === "start" && !fresh) || view.step === "topic" || dropMode;
	$("btn-send").textContent = request ? "Search" : "Send";
	// The paper chat's box carries its own "+": sources and reports.
	// A chat on one PDF stays a plain box.
	// It stays while an answer or report is written (the report buttons show it).
	const chatMenu = !request && ["ask", "finished", "answering", "reporting"].includes(view.step) && !onePdfChat(view);
	if (chatMenu !== Boolean(state.chatMenu)) {
		setMenu(false);
		state.chatMenu = chatMenu;
		// Leaving the paper chat: the pills under the box are the search's
		// again (the chat's source pill and Report button must not stay).
		if (!chatMenu) { $("pills").innerHTML = ""; renderOptions(false); }
	}
	// The paper chat chooses its sources in the library of the rail (one
	// place, with the folders); its box keeps the upload button only.
	$("plus-anchor").hidden = !request;
	$("input").title = request ? "Type @ and a name to add an author" : "";
	$("btn-upload").hidden = !chatMenu;
	$("btn-upload").disabled = busy;
	// The source button under the box: every paper chat has it (not the demo).
	const askPill = !request && !isDemo() && ["ask", "finished", "answering"].includes(view.step);
	if (askPill && state.askKey !== view.chatSession) {
		state.askKey = view.chatSession;
		state.askSource = (view.answers && view.answers.askSource) || "paper";
	}
	if (!askPill && state.askPill && !chatMenu) { $("pills").innerHTML = ""; renderOptions(false); }
	state.askPill = askPill;
	if (askPill && !chatMenu) $("pills").innerHTML = askPillHtml();
	$("pills").hidden = !request && !chatMenu && !askPill;
	$("btn-plus").disabled = busy;
	$("btn-plus").title = chatMenu ? "Sources and report" : "Search options";
	$("btn-plus").setAttribute("aria-label", $("btn-plus").title);
	if (!request && (setCount(state.options) || state.options.period !== "10y")) {
		state.options = freshOptions();
		if (!chatMenu) renderOptions(false);
	}
	if (chatMenu && state.chatKey !== view.chatSession) {
		state.chatKey = view.chatSession;
		// Ticks made in the rail before this chat existed stay.
		if (!state.keepChat) state.chat = chatFromAnswers(view.answers);
		state.keepChat = false;
		loadChatLib();
		syncLibraryTicks();
	}
	// The report buttons follow the dialog (written, writing, busy); a
	// report that just got written opens as a tab.
	if (chatMenu) $("pills").innerHTML = chatPillsHtml();
	const reportUrl = chatReportUrl(view.answers);
	const seen = state.seenReports && state.seenReports.session === view.chatSession ? state.seenReports : null;
	// A report written (or updated) just now opens as a tab.
	const reportJob = view.answers && view.answers.report ? view.answers.report.job || "" : "";
	if (seen && reportUrl && (seen.url !== reportUrl || seen.job !== reportJob)) {
		state.panelClosedByUser = false;
		openReportTab(reportUrl, seen.url === reportUrl);
	}
	state.seenReports = { session: view.chatSession, url: reportUrl, job: reportJob };
	// The entry question follows the ticks (one paper, several PDFs).
	if (entry && chatMenu) {
		const question = thread.querySelector(".msg.assistant p");
		if (question) { state.chatEntryText = question.textContent; question.textContent = chatQuestion(question.textContent); }
	}
	// "Edit search" after a stopped search: the request goes back into
	// the box and the "+" options are rebuilt from the answers, once.
	if (entry && first.prefill && state.prefilled !== first.id) {
		state.prefilled = first.id;
		$("input").value = first.prefill;
		state.options = optionsFromAnswers(view.answers || {}, first.prefill);
		renderOptions(false);
	}
	// One plain input box. On chip-only steps typed text is a question for
	// the helper (the server routes it); the placeholder says so.
	$("input").placeholder = view.activeJob ? "Please wait, or stop the job ..." : view.pending ? "One moment ..." : view.accepts === "choice" ? "Pick an answer above, or ask a question ..." : placeholderFor(view.step);
	if (entry && !dropMode) entryTyping(view.step, first.id); else stopEntryTyping();
	if (chatMenu) renderOptions(false);
	if (!busy && !resultsView) $("input").focus();
	// A fresh file card opens the panel (unless the user closed it for this card already).
	const cards = view.messages.filter((message) => message.role === "card" && message.card.url);
	const latest = cards[cards.length - 1];
	if (latest && latest.card.url !== state.report.url) {
		state.panelClosedByUser = false;
		showReport(latest.card.url, latest.card.name);
		setPopup(true); // a fresh report opens large first; Esc or the shrink icon puts it beside the chat
	}
	renderDemoAsks();
}

/* ---------------- entry layout: typed example requests ---------------- */

// Example inputs typed letter by letter into the (grey) placeholder of
// the input box while a conversation shows only its first question.
const ENTRY_EXAMPLES = {
	// One line only: a hint, typed once and then left standing.
	topic: [
		"Type your search query, use “@” for authors or journals, or paste DOIs",
	],
	ask: [
		"Which methods do these papers use to estimate water levels?",
		"What accuracy do the studies report, and against which reference data?",
	],
	// A chat on one PDF of the library.
	ask1: [
		"Which method does it use, and on which data?",
		"What are the main results and their limitations?",
	],
};
let entryTimer = null;
export let entryKey = "";
let entryDismissed = ""; // the question whose examples the user waved off
/** Typed examples may show again (a new conversation, a reopened one). */
export function allowEntryTyping() { entryDismissed = ""; }
function stopEntryTyping() {
	if (entryTimer) clearTimeout(entryTimer);
	entryTimer = null;
	entryKey = "";
}
/** A click or a key in the box ends the examples for this question: the
 * placeholder stays empty. (Bound to pointer and keys, not to focus: the
 * page focuses the box itself after every step.) */
export function dismissEntryTyping() {
	if (!entryKey) return;
	entryDismissed = entryKey;
	const hint = standingHint(entryKey.split(":")[0]);
	stopEntryTyping();
	$("input").placeholder = hint;
}
/** With authors or journals picked, the empty request box says what is
 * chosen and what Search does next (the pills sit below and are easy to
 * miss); without, the standing hint returns. */
function pickHint() {
	if (state.chatMenu || !state.dialog || (state.dialog.step !== "start" && state.dialog.step !== "topic")) return "";
	const authors = pickedAuthors(state.options);
	const journals = pickedJournals(state.options);
	if (!authors.length && !journals.length) return "";
	const inJournals = journals.length ? ` in ${journals.length === 1 ? journals[0].name : "these journals"}` : "";
	if (!authors.length) return `Add search words to search${inJournals}`;
	return `Add search words for ${authors.length === 1 ? authors[0].name : "these authors"}, or press Search for all their work${inJournals}`;
}
let pickHinted = false;
export function syncPickHint() {
	const hint = pickHint();
	const input = $("input");
	if (hint) {
		if (entryTimer) { clearTimeout(entryTimer); entryTimer = null; }
		input.placeholder = hint;
		pickHinted = true;
	} else if (pickHinted) {
		pickHinted = false;
		input.placeholder = standingHint("topic");
	}
}
/** A fresh "@" pick: the box rings once and its pill lights up. */
export function flashPick(kind) {
	const box = $("composer");
	const pill = $("pills").querySelector(`[data-go="${kind}"]`);
	for (const el of [box, pill]) {
		if (!el) continue;
		el.classList.remove("picked");
		void el.offsetWidth; // restart the animation
		el.classList.add("picked");
	}
}
/** A step with a single example line keeps it as a standing hint. */
function standingHint(step) {
	const lines = ENTRY_EXAMPLES[step];
	return lines && lines.length === 1 ? lines[0] : "";
}
/** Type the examples of this step in a loop; a running loop for the same
 * question is left alone (dialog frames re-render the page). While the
 * user types, the placeholder is hidden anyway, so the loop just waits. */
/** Example questions from the chosen papers: their names and the author
 * keywords of their first page (fixed templates, no model; papers
 * without keywords give their title). Null while nothing is chosen. */
function personalExamples(single) {
	const lib = chatLib();
	let papers;
	if (single) papers = lib.papers.filter((paper) => paper.base === state.dialog.answers.scope[0]);
	else {
		const pick = chatScope();
		if (!pick.chosen) return null;
		const bases = new Set(pick.bases);
		papers = lib.papers.filter((paper) => bases.has(paper.base));
	}
	if (!papers.length) return null;
	const name = (paper) => [authorsShort(paper.authors), paper.year].filter(Boolean).join(" ") || "this paper";
	const titleTopic = (paper) => {
		const title = String(paper.title || "").split(/[:?.]/)[0].trim();
		const words = title.split(/\s+/);
		return title && words.length <= 7 ? title.charAt(0).toLowerCase() + title.slice(1) : "";
	};
	const terms = (paper) => (paper.keywords || []).length ? paper.keywords : [titleTopic(paper)].filter(Boolean);
	if (single || papers.length === 1) {
		const paper = papers[0];
		const [a, b] = terms(paper);
		const who = single ? "it" : name(paper);
		return [
			a ? `How does ${who} approach ${a}?` : `Which method does ${who} use, and on which data?`,
			b ? `What does ${who} find about ${b}?` : `What are the main results of ${who}?`,
			`Which limitations does ${who} name?`,
		];
	}
	// Terms shared by several of the chosen papers come first.
	const counts = new Map();
	for (const paper of papers) for (const term of new Set(terms(paper).map((t) => t.toLowerCase()))) counts.set(term, (counts.get(term) || 0) + 1);
	const ranked = [...counts.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([term]) => {
		for (const paper of papers) { const hit = terms(paper).find((t) => t.toLowerCase() === term); if (hit) return hit; }
		return term;
	});
	const [t1, t2] = ranked;
	if (papers.length <= 3) {
		const names = papers.map(name);
		const both = names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]}, ${names[1]} and ${names[2]}`;
		return [
			t1 ? `How do ${both} differ in ${t1}?` : `How do the methods of ${both} differ?`,
			t2 ? `Which accuracy do these papers report for ${t2}?` : "Which accuracy do these papers report, and against which reference data?",
		];
	}
	return [
		t1 ? `What do these ${papers.length} papers say about ${t1}?` : `Which methods do these ${papers.length} papers use?`,
		t2 ? `Which methods are used for ${t2}, and how do they compare?` : "What accuracy do the studies report, and against which reference data?",
	];
}
function exampleSelection(single) {
	if (single) return { key: `1:${state.dialog.answers.scope[0]}`, bases: [state.dialog.answers.scope[0]], single: true };
	const pick = chatScope();
	if (!pick.chosen) return null;
	return { key: `0:${[...pick.bases].sort().join("\n")}`, bases: pick.bases, single: false };
}
function modelExamples(single) {
	const sel = exampleSelection(single);
	if (!sel || !state.info || !state.info.provider || !state.info.provider.model) return null;
	if (state.modelExamples.has(sel.key)) return state.modelExamples.get(sel.key);
	state.modelExamples.set(sel.key, null);
	post(BASE + "/api/chat/examples", { bases: sel.bases, single: sel.single }).then((reply) => {
		state.modelExamples.set(sel.key, reply.examples || null);
		const now = exampleSelection(single);
		if (reply.examples && now && now.key === sel.key && entryArgs && entryKey) entryTyping(...entryArgs);
	}).catch(() => {});
	return null;
}
export let entryArgs = null;
export function entryTyping(step, messageId) {
	entryArgs = [step, messageId];
	if (demoChatLocked()) { stopEntryTyping(); return; }
	const single = step === "ask" && onePdfChat();
	const personal = step === "ask" ? (modelExamples(single) || personalExamples(single)) : null;
	const examples = personal || ENTRY_EXAMPLES[single ? "ask1" : step];
	// New ticks give new examples.
	const key = `${step}:${messageId}:${personal ? personal.join("|") : ""}`;
	if (!examples) { stopEntryTyping(); return; }
	if (entryKey === key) return;
	stopEntryTyping();
	const input = $("input");
	if (entryDismissed && entryDismissed.split(":").slice(0, 2).join(":") === key.split(":").slice(0, 2).join(":")) { input.placeholder = personal ? "" : standingHint(single ? "ask1" : step); return; }
	entryKey = key;
	if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) { input.placeholder = examples[0]; return; }
	let which = 0;
	let pos = 0;
	const tick = () => {
		if (pickHinted) { entryTimer = null; return; }
		const text = examples[which];
		if (input.value) { entryTimer = setTimeout(tick, 600); return; }
		pos += 1;
		input.placeholder = text.slice(0, pos);
		if (pos < text.length) { entryTimer = setTimeout(tick, 38); return; }
		// A single line stays where it is.
		if (examples.length === 1) { entryTimer = null; return; }
		which = (which + 1) % examples.length;
		pos = 0;
		entryTimer = setTimeout(tick, 3400);
	};
	input.placeholder = "";
	entryTimer = setTimeout(tick, 450);
}

/* The rail's opened lists (History, Library, the library's folders) are
   kept per browser: the two stage blocks start closed, and opening one
   shows the lists as they were left. */
const RAIL_OPEN = "plr-rail-open";
export const RAIL_SUBS = ["hist-1", "rail-library", "hist-2"];
export function railMemory() {
	try {
		const kept = JSON.parse(localStorage.getItem(RAIL_OPEN) || "null") || {};
		return { subs: kept.subs && typeof kept.subs === "object" ? kept.subs : {}, folders: Array.isArray(kept.folders) ? kept.folders : null };
	} catch { return { subs: {}, folders: null }; }
}
function rememberRail() {
	const memory = railMemory();
	for (const id of RAIL_SUBS) memory.subs[id] = $(id).open;
	// Folders opened by the find box are not the reader's choice.
	const box = $("rail-library-list");
	if (box.querySelector("details.lfolder") && !state.libOpenBefore) memory.folders = [...box.querySelectorAll("details.lfolder[open] > summary")].map((summary) => summary.title);
	try { localStorage.setItem(RAIL_OPEN, JSON.stringify(memory)); } catch { /* storage blocked */ }
}

/** Update only the progress lines of a working bubble (cheap, frequent). */
export function renderWorking(jobId) {
	const details = document.querySelector(`.working[data-job="${CSS.escape(jobId)}"] pre`);
	if (!details) return;
	const lines = state.lines.get(jobId) || [];
	const message = state.dialog && [...state.dialog.messages].reverse().find((item) => item.role === "working" && item.job === jobId);
	document.querySelectorAll(`.working[data-job="${CSS.escape(jobId)}"] .wstatus`).forEach((node) => { if (message) node.textContent = workingStatus(message); });
	details.innerHTML = lines.slice(-200).map(lineHtml).join("");
	details.scrollTop = details.scrollHeight;
	// A chat follows its newest line; the results page stays where the
	// reader is (its working line sits above the list).
	if (!document.querySelector(".chat").classList.contains("resultsview")) {
		const thread = $("thread");
		thread.scrollTop = thread.scrollHeight;
	}
}

/** The rail shows no progress text; the block of a stage opens by itself
 * once the conversation is inside that stage (never at the start). */
function renderStages(view) {
	if (view.step === "start") return;
	const current = view.stage ? view.stage.stage : 1;
	if (state.lastStage !== current) { state.lastStage = current; $(`block-${current}`).open = true; }
}

/* ---------------- answering ---------------- */
export function tickedInReport() {
	try {
		const doc = $("frame").contentDocument;
		if (!doc || !state.report.url || !/\/files\/lit-search\//.test(state.report.url)) return [];
		return Array.from(doc.querySelectorAll("input.pick:checked")).map((box) => box.dataset.id).filter(Boolean);
	} catch {
		return [];
	}
}

export function currentQuestion() {
	const nodes = Array.from(document.querySelectorAll(".msg.assistant[data-step]:not(.spent)"));
	return nodes[nodes.length - 1] || null;
}

export function collect(node) {
	const body = {};
	if (!node) return body;
	const toggles = [
		...Array.from(node.querySelectorAll(".chips .toggle.on")).map((b) => b.dataset.chip),
		...Array.from(node.querySelectorAll(".list input:checked")).map((input) => input.dataset.id),
	];
	if (toggles.length) body.toggles = toggles;
	const blocks = blockLines(node);
	if (blocks.length) body.blocks = blocks;
	if (node.dataset.step === "pick") { const ticked = tickedInResults(); body.ids = ticked.length ? ticked : tickedInReport(); }
	return body;
}

export async function answer(body) {
	// Under the synonym drop-down the "+" menu still counts.
	if (state.dropMode) body = { ...optionsPayload(), ...body };
	try {
		// Every change is also pushed over the event stream. A push that
		// arrived while this request ran is at least as new as its reply
		// (an instant answer, e.g. saved keyword blocks, overtakes it).
		const pushes = state.pushes || 0;
		const reply = await post(BASE + "/api/dialog/answer", body);
		if ((state.pushes || 0) === pushes) state.dialog = reply;
		render();
	} catch (error) {
		if (error.status === 409) toast("This conversation is still working. Wait for it, press Stop (or Esc), or start a new search beside it.");
		else toast(error.message);
	}
}

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wireConversation() {
	/* The model's wording of the examples (POST /api/chat/examples, checked
	   by code on the server), per chosen set; the templates show until it
	   arrives, and stay when it fails. */
	state.modelExamples = new Map();
	// Opening or closing a job's log is remembered per job ("toggle" does not bubble).
	document.addEventListener("toggle", (event) => {
		const node = event.target;
		if (node instanceof HTMLDetailsElement && (RAIL_SUBS.includes(node.id) || node.classList.contains("lfolder"))) { rememberRail(); return; }
		if (!(node instanceof HTMLDetailsElement) || !node.classList.contains("working")) return;
		if (node.open) state.workingOpen.add(node.dataset.job); else state.workingOpen.delete(node.dataset.job);
	}, true);
}

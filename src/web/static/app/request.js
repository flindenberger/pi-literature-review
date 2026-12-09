/* The request box of a search: the "+" menu with its options and the "@"
   author and journal mentions. */
import { $, BASE, esc, post, state } from "./core.js";
import { blockLines, editBlocks, editorHtml, flashPick, syncPickHint } from "./conversation.js";
import { ICON_RELOAD } from "./results.js";
import { addPdfs, buildReport, chatBadge, chatMenuChange, chatMenuClick, chatMenuHtml, chatPapersHtml, chatPillsHtml, chatSendLabel, chatTicksChanged } from "./paperchat.js";
import { chatReportUrl, openReportTab } from "./panel.js";
import { focusLibrary, ICON_INFO } from "./rail.js";
import { showAuthorInfo } from "./paperinfo.js";

/* ---------------- the "+" menu of the request box ---------------- */
// The choices the terminal wizard offers, made before the search: kept
// on the page until Search; pills under the box show what is set.
const PER_SOURCE_DEFAULT = 30;
const PER_SOURCE_MAX = 50;
const freshFacet = () => ({ rows: null, on: new Set(), key: null, loading: false, open: false, error: "" });
export const freshOptions = () => ({ syn: { lines: null, key: null, loading: false, error: "", open: true }, synonyms: false, code: false, period: "10y", perSource: PER_SOURCE_DEFAULT, minCites: null, journals: { ...freshFacet(), picked: new Map() }, authors: { ...freshFacet(), matches: [], picked: new Map(), lookup: "", scope: "query", first: false } });
const OPTION_ICON = {
	synonyms: '<path d="M4 9.5c2.7-2.6 5.3-2.6 8 0s5.3 2.6 8 0M4 15.5c2.7-2.6 5.3-2.6 8 0s5.3 2.6 8 0"/>',
	code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16"/>',
	snowball: '<circle cx="12" cy="12" r="8"/><path d="M8 9.5a4.5 4.5 0 0 1 4-2.5M7.5 13.5a2 2 0 0 0 1.5 1.5"/>',
	period: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
	perSource: '<path d="M9 4L7 20M17 4l-2 16M4 9h16M3 15h16"/>',
	minCites: '<path d="M7 7h4v4c0 3-1.5 5-4 6M15 7h4v4c0 3-1.5 5-4 6"/>',
	journals: '<path d="M5 4h11a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2z"/><path d="M5 18a2 2 0 0 1 2-2h11"/>',
	authors: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c1-4 3.8-6 7-6s6 2 7 6"/>',
};
export const optionIcon = (key) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${OPTION_ICON[key]}</svg>`;
const PERIOD_TEXT = { "5y": "last 5 years", "10y": "last 10 years", "20y": "last 20 years", all: "all years" };

function periodYearFrom(preset) {
	const years = { "5y": 5, "10y": 10, "20y": 20 }[preset];
	return years ? new Date().getFullYear() - (years - 1) : undefined;
}
export function setCount(o) {
	return [o.synonyms, o.code, o.perSource !== PER_SOURCE_DEFAULT, o.minCites !== null, journalCount(o) > 0, authorCount(o) > 0].filter(Boolean).length;
}
/** Ticked journals: picked by "@" name plus ticked in the list. */
export function pickedJournals(o) {
	const rows = (o.journals.rows || []).filter((row) => o.journals.on.has(row.id) && !o.journals.picked.has(row.id));
	return [...o.journals.picked.values(), ...rows];
}
export function journalCount(o) {
	return pickedJournals(o).length;
}
/** Ticked authors: found by name plus ticked in the list. */
export function authorCount(o) {
	return pickedAuthors(o).length;
}
/** "Works by A and B" for a search of picked authors without a request
 * (dialog.ts authorsOnlyLabel), "" otherwise. */
export function authorsOnlyAnswers(a) {
	if ((a.topic || "").trim() || a.authorScope !== "all" || !Array.isArray(a.pickedAuthors) || !a.pickedAuthors.length) return "";
	const names = a.pickedAuthors.map((author) => author.name);
	return `Works by ${names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`}${a.authorPosition === "first" ? " as first author" : ""}`;
}
/** The ticked authors as OpenAlex matches (id + name), name finds first. */
export function pickedAuthors(o) {
	const rows = (o.authors.rows || []).filter((row) => o.authors.on.has(row.id) && !o.authors.picked.has(row.id));
	return [...o.authors.picked.values(), ...rows.map((row) => ({ id: row.id, name: row.name, hint: "", works: row.works }))];
}
/** The "+" options as the last search used them (dialog answers). */
export function optionsFromAnswers(a, text) {
	const o = freshOptions();
	if (a.period && PERIOD_TEXT[a.period.preset]) o.period = a.period.preset;
	o.code = Array.isArray(a.codeSources) && a.codeSources.length > 0;
	o.synonyms = Boolean(a.synonyms);
	if (o.synonyms && Array.isArray(a.blocks) && a.blocks.length) Object.assign(o.syn, { lines: a.blocks.slice(), key: text });
	if (typeof a.perSource === "number") o.perSource = a.perSource;
	if (typeof a.minCites === "number" && a.minCites > 0) o.minCites = a.minCites;
	if (Array.isArray(a.journalsOn) && a.journalsOn.length && Array.isArray(a.journals)) {
		Object.assign(o.journals, { rows: a.journals, on: new Set(a.journalsOn), key: `${text}\n${o.period}` });
	}
	for (const author of a.pickedAuthors || []) o.authors.picked.set(author.id, author);
	if (a.authorScope === "all") o.authors.scope = "all";
	if (a.authorPosition === "first") o.authors.first = true;
	return o;
}
export function menuOpen() { return !$("plus-menu").hidden; }
export function setMenu(show) {
	$("plus-menu").hidden = !show;
	$("btn-plus").setAttribute("aria-expanded", show ? "true" : "false");
	if (show) $("plus-menu").innerHTML = state.chatMenu ? chatMenuHtml() : menuHtml();
}
/** Pills and the badge; the menu itself only when asked (a rebuild
 * while typing in it would drop the focus). */
export function renderOptions(withMenu) {
	if (state.chatMenu) {
		if (withMenu && menuOpen()) {
			// Keep the paper list's scroll position across a rebuild.
			const list = $("plus-menu").querySelector("#chat-papers, .sub.tree");
			const top = list ? list.scrollTop : 0;
			const menuTop = $("plus-menu").scrollTop;
			$("plus-menu").innerHTML = chatMenuHtml();
			$("plus-menu").scrollTop = menuTop;
			const again = $("plus-menu").querySelector("#chat-papers, .sub.tree");
			if (again) again.scrollTop = top;
		}
		$("pills").innerHTML = chatPillsHtml();
		$("plus-badge").textContent = chatBadge() || "";
		chatSendLabel();
		return;
	}
	const o = state.options;
	if (withMenu && menuOpen()) $("plus-menu").innerHTML = menuHtml();
	$("pills").innerHTML = pillsHtml();
	$("plus-badge").textContent = setCount(o) || "";
	if (menuOpen()) {
		for (const kind of ["journals", "authors"]) {
			const value = $("plus-menu").querySelector(`[data-row="${kind}"] .val`);
			if (value) value.textContent = facetValue(kind);
		}
	}
	syncPickHint();
}
function facetValue(kind) {
	const facet = state.options[kind];
	const size = kind === "authors" ? authorCount(state.options) : journalCount(state.options);
	return size ? `${size} chosen` : "all";
}
function facetHtml(kind) {
	const facet = state.options[kind];
	if (!facet.open) return "";
	let body;
	if (facet.loading) body = `<div class="wait"><span class="dot busy"></span>${kind === "journals" ? "Journals" : "Authors"} for your keywords ...</div>`;
	else if (facet.error) body = `<div class="wait bad">${esc(facet.error)}</div>`;
	else body = (facet.rows || []).filter((row) => !(facet.picked && facet.picked.has(row.id))).map((row) => `<label><input type="checkbox" data-pick="${kind}" value="${esc(row.id)}" ${facet.on.has(row.id) ? "checked" : ""}>${kind === "authors" ? authorNameHtml(row) : `<span>${esc(row.name)}</span>`}<small${kind === "authors" && authorPlace(row) ? ` title="${esc(authorPlace(row))}"` : ""}>${kind === "authors" && authorPlace(row) ? `${esc(authorPlace(row))} · ` : ""}${row.works} paper${row.works === 1 ? "" : "s"}</small></label>`).join("");
	if (kind === "journals") {
		// Journals picked by "@" stay listed on top (untick to drop them).
		const o = state.options.journals;
		const picked = [...o.picked.values()].map((row) => `<label><input type="checkbox" data-jmatch="${esc(row.id)}" checked><span>${esc(row.name)}</span><small title="${esc(row.hint || "")}">${esc(row.hint || "")}</small></label>`).join("");
		body = picked + ($("input").value.trim() ? body : "");
	}
	if (kind === "authors") {
		const o = state.options.authors;
		// One scope for every ticked author (found by name or in the
		// list); it shows as soon as one is ticked, above the lists.
		const hasText = $("input").value.trim().length > 0;
		if (!hasText) body = "";
		const topic = authorCount(state.options) && hasText ? `<div class="seg scope">${[["query", "on this topic"], ["all", "all their work"]].map(([id, label]) => `<button type="button" data-scope="${id}" class="${o.scope === id ? "on" : ""}">${label}</button>`).join("")}</div>` : "";
		const position = authorCount(state.options) ? `<div class="seg scope" title="Only papers with a ticked author as first author">${[["0", "any position"], ["1", "first author"]].map(([id, label]) => `<button type="button" data-first="${id}" class="${String(Number(o.first)) === id ? "on" : ""}">${label}</button>`).join("")}</div>` : "";
		const scope = topic + position;
		body = `${scope}<input type="text" class="lookup" id="author-lookup" placeholder="Find an author by name ..." autocomplete="off" value="${esc(o.lookup)}"><div id="author-matches">${matchesHtml()}</div>${body}`;
	}
	return `<div class="sub">${body}</div>`;
}
function matchesHtml() {
	const o = state.options.authors;
	// Ticked name finds stay listed (untick to drop them), new finds below.
	const shown = [...o.picked.values(), ...o.matches.filter((match) => !o.picked.has(match.id))];
	return shown.map((match) => `<label><input type="checkbox" data-match="${esc(match.id)}" ${o.picked.has(match.id) ? "checked" : ""}>${authorNameHtml(match)}<small title="${esc(authorPlace(match) || match.hint || "")}">${esc(authorPlace(match) || match.hint || "")}</small></label>`).join("");
}
/** Place of work shown in the "+" menu lists: the ORCID employment once
 * the author window has loaded it, else OpenAlex's last known
 * institutions (all of them, not only the first). */
export const authorPlaces = new Map();
function authorPlace(author) {
	return authorPlaces.get(author.id) || author.institution || "";
}
/** An author's name in the "+" menu lists: opens the author window. */
function authorNameHtml(author) {
	return /^A\d+$/.test(author.id || "")
		? `<span class="au" data-author-id="${esc(author.id)}" role="button" tabindex="0" title="About ${esc(author.name)}">${esc(author.name)}</span>`
		: `<span>${esc(author.name)}</span>`;
}
function menuHtml() {
	const o = state.options;
	const text = $("input").value.trim().length > 0;
	const row = (key, name, control, title, extra = "", attrs = "") => `<div class="row ${extra}" data-row="${key}" title="${esc(title)}" ${attrs}>${optionIcon(key)}<span class="name">${name}</span>${control}</div>`;
	// A switch row flips on a click anywhere in the row.
	const toggleRow = (key, name, title) => row(key, name, `<span class="switch ${o[key] ? "on" : ""}" role="switch" aria-checked="${o[key]}" aria-label="${name}"></span>`, title, "click", `data-toggle="${key}"`);
	// The synonym row: only its switch switches; once on, a click on the
	// row folds the blocks under it open or shut.
	const synRow = () => {
		const shown = o.synonyms && text;
		const fold = shown ? `<span class="more" aria-hidden="true">${o.syn.open ? "▾" : "›"}</span>` : "";
		return row("synonyms", "Add synonyms", `<span class="switch ${o.synonyms ? "on" : ""}" role="switch" aria-checked="${o.synonyms}" aria-label="Add synonyms" data-toggle="synonyms"></span>${fold}`,
			"The model adds one synonym per keyword block; check and edit the blocks here", shown ? "click" : "", shown ? `data-synfold="1" role="button" aria-expanded="${o.syn.open}"` : "");
	};
	// A list row opens on a click anywhere in the row.
	const facetRow = (key, name, title) => text || key === "authors" || (key === "journals" && o.journals.picked.size)
		? `${row(key, name, `<span class="val">${esc(facetValue(key))}</span><span class="more" aria-hidden="true">${o[key].open ? "▾" : "›"}</span>`, title, "click", `data-open="${key}" role="button" aria-expanded="${o[key].open}"`)}${facetHtml(key)}`
		: row(key, name, '<span class="val">all</span>', "Type your request first: the list comes from its keywords", "off");
	return [
		synRow(),
		o.synonyms && text && o.syn.open ? synonymsHtml() : "",
		toggleRow("code", "Papers with code", "Also search Hugging Face Papers, GitHub README search, awesome lists, Google Earth Engine repositories (about 20-40 s more)"),
		'<div class="sep"></div>',
		row("period", "Published", `<span class="seg">${["5y", "10y", "20y", "all"].map((p) => `<button type="button" data-period="${p}" class="${o.period === p ? "on" : ""}">${p === "all" ? "all" : p.replace("y", " y")}</button>`).join("")}</span>`, "Publication years searched"),
		row("perSource", "Per source", `<span class="stepper"><button type="button" data-step="-10" aria-label="Fewer">-</button><input type="text" inputmode="numeric" data-num="perSource" value="${o.perSource}" aria-label="Papers per source"><button type="button" data-step="10" aria-label="More">+</button></span>`, "Papers asked from each source"),
		row("minCites", "Min. citations", `<span class="stepper"><input type="text" inputmode="numeric" data-num="minCites" value="${o.minCites ?? ""}" placeholder="any" aria-label="Minimum citations"></span>`, "Leave out papers cited fewer times than this; empty = no limit"),
		'<div class="sep"></div>',
		facetRow("journals", "Journals", "Only papers from the ticked journals"),
		facetRow("authors", "Authors", text ? "Only papers by the ticked authors" : "Find authors by name; Search with an empty box lists all their work"),
	].join("");
}
/** The synonym blocks under their switch: one row per block, one box
 * per term (the same editor as the drop-down), a new proposal on click. */
function synonymsHtml() {
	const syn = state.options.syn;
	const again = (label) => `<button type="button" class="ibtn regen" data-act="regen" title="Ask the model for new synonyms">${ICON_RELOAD}${label}</button>`;
	if (syn.loading) return '<div class="sub syn"><div class="wait"><span class="dot busy"></span>Synonyms for your keywords ...</div></div>';
	if (syn.error) return `<div class="sub syn"><div class="wait bad">${esc(syn.error)}</div>${again("Propose again")}</div>`;
	if (!syn.lines || syn.key !== $("input").value.trim()) return `<div class="sub syn">${again("Propose synonyms")}</div>`;
	return `<div class="sub syn">${editorHtml({ editor: syn.lines })}${again("Propose again")}</div>`;
}
async function loadSynonyms(fresh) {
	const syn = state.options.syn;
	const text = $("input").value.trim();
	if (!text || (!fresh && syn.key === text && (syn.lines || syn.loading))) return;
	Object.assign(syn, { key: text, lines: null, loading: true, error: "" });
	renderOptions(true);
	try {
		const data = await post(BASE + "/api/search/blocks", { request: text, mode: "synonyms", ...(fresh ? { fresh: true } : {}) });
		if (syn.key === text) syn.lines = data.blocks;
	} catch (error) {
		if (syn.key === text) syn.error = error.message;
	} finally {
		if (syn.key === text) { syn.loading = false; renderOptions(true); }
	}
}
/** Edits in the menu's block editor are kept in the options (a menu
 * rebuild redraws them from there). */
function syncSynonyms() {
	const box = $("plus-menu").querySelector(".sub.syn .blocks");
	if (box) state.options.syn.lines = blockLines(box.parentElement);
}

function pillsHtml() {
	const o = state.options;
	const pills = [`<span class="pill fixed" data-go="period">${optionIcon("period")}${PERIOD_TEXT[o.period]}</span>`];
	const add = (key, label) => pills.push(`<span class="pill" data-go="${key}">${optionIcon(key)}${esc(label)}<button type="button" class="x" data-clear="${key}" aria-label="Remove">×</button></span>`);
	if (o.synonyms) add("synonyms", "Synonyms");
	if (o.code) add("code", "Code");
	if (o.perSource !== PER_SOURCE_DEFAULT) add("perSource", `${o.perSource} per source`);
	if (o.minCites !== null) add("minCites", `≥ ${o.minCites} citations`);
	const journals = pickedJournals(o);
	if (journals.length) add("journals", journals.length === 1 ? journals[0].name : `Journals: ${journals.length}`);
	const authors = pickedAuthors(o);
	if (authors.length) add("authors", `${authors.length === 1 ? authors[0].name : `Authors: ${authors.length}`}${o.authors.first ? ", first author" : ""}${o.authors.scope === "all" || !$("input").value.trim() ? " (all their work)" : ""}`);
	return pills.join("");
}
/** What the menu adds to the request answer. */
export function optionsPayload() {
	const o = state.options;
	const journals = pickedJournals(o);
	const journalRows = [...o.journals.picked.values()].map((row) => ({ id: row.id, name: row.name, works: row.works ?? 0 })).concat((o.journals.rows || []).filter((row) => !o.journals.picked.has(row.id)));
	const options = {
		perSource: o.perSource,
		minCites: o.minCites,
		...(journals.length ? { journals: { rows: journalRows, on: journals.map((row) => row.id) } } : {}),
		...(authorCount(o) ? { pickedAuthors: pickedAuthors(o), authorScope: $("input").value.trim() ? o.authors.scope : "all", ...(o.authors.first ? { firstAuthor: true } : {}) } : {}),
	};
	const lines = o.synonyms && o.syn.lines && o.syn.key === $("input").value.trim() ? o.syn.lines.filter(Boolean) : [];
	return { code: o.code, synonyms: o.synonyms, period: o.period, options, ...(lines.length ? { blocks: lines } : {}) };
}
/** Journal / author list for the request in the box: its keyword blocks
 * (saved per request text, the search uses the same), then the OpenAlex
 * counts within the chosen period. */
async function loadFacet(kind) {
	const facet = state.options[kind];
	const text = $("input").value.trim();
	const key = `${text}\n${state.options.period}`;
	if (!text || (facet.key === key && (facet.rows || facet.loading))) return;
	Object.assign(facet, { key, rows: null, loading: true, error: "" });
	facet.on.clear();
	renderOptions(true);
	try {
		const blocks = await post(BASE + "/api/search/blocks", { request: text });
		const yearFrom = periodYearFrom(state.options.period);
		const data = await post(`${BASE}/api/search/${kind}`, { query: blocks.query, ...(yearFrom ? { yearFrom } : {}) });
		if (facet.key !== key) return;
		facet.rows = kind === "journals" ? data.journals : data.authors;
	} catch (error) {
		if (facet.key === key) facet.error = error.message;
	} finally {
		if (facet.key === key) { facet.loading = false; renderOptions(true); }
	}
}
/** A new request text or period makes the lists stale. */
function staleFacets() {
	for (const kind of ["journals", "authors"]) {
		const facet = state.options[kind];
		if (!facet.key) continue;
		Object.assign(facet, { key: null, rows: null, error: "" });
		facet.on.clear();
		if (facet.open && menuOpen()) loadFacet(kind);
	}
}

let lookupTimer = null;

/* ---------------- "@" author and journal mentions in the request box ---------------- */
// Typing "@" plus a name in the request box opens a list of OpenAlex
// authors and journals under the box. A pick removes "@name" from the
// text and ticks the author or journal exactly as the "+" menu does
// (same picked set, same pill), so the box keeps only the request. An
// author row carries an "i" for the author window. A name typed without
// a pick is resolved on Search: one match (or one exact name) is taken,
// several open the list.
export const mention = { open: false, token: null, matches: [], active: 0, loading: false, timer: null, seq: 0, note: "" };
function mentionAllowed() {
	return !state.chatMenu && !state.dropMode && state.dialog && (state.dialog.step === "start" || state.dialog.step === "topic");
}
/** The "@..." token ending at the caret: { start, end, name } or null. */
function mentionToken() {
	const input = $("input");
	const caret = input.selectionStart ?? input.value.length;
	const before = input.value.slice(0, caret);
	const m = /(?:^|\s)@([^@]*)$/.exec(before);
	if (!m) return null;
	return { start: caret - m[1].length - 1, end: caret, name: m[1] };
}
/** Every "@..." token in the text (to the next "@" or the end). */
function mentionTokens(text) {
	const out = [];
	const re = /(?:^|\s)@([^@]+)/g;
	let m;
	while ((m = re.exec(text))) out.push({ start: m.index + m[0].indexOf("@"), end: m.index + m[0].length, name: m[1].trim() });
	return out.filter((t) => t.name);
}
function mentionHtml() {
	const rows = mention.matches.map((match, i) => {
		const journal = match.kind === "journal";
		const place = journal ? match.hint || "" : authorPlace(match) || match.hint || "";
		const info = journal ? "" : `<button type="button" class="minfo" data-minfo="${i}" title="About ${esc(match.name)}" aria-label="About ${esc(match.name)}">${ICON_INFO}</button>`;
		return `<div class="mrow${i === mention.active ? " on" : ""}" role="option" data-mention="${i}" aria-selected="${i === mention.active}" title="${journal ? "Journal" : "Author"}">${optionIcon(journal ? "journals" : "authors")}<span class="mname" title="${esc(match.name)}">${esc(match.name)}</span><small title="${esc(place)}">${esc(place)}</small>${info}</div>`;
	}).join("");
	const wait = mention.loading ? '<div class="wait"><span class="dot busy"></span>Looking up ...</div>' : "";
	const empty = !mention.loading && !mention.matches.length ? `<div class="wait">${esc(mention.note || "No author or journal found")}</div>` : "";
	return rows + wait + empty;
}
function showMention() {
	const box = $("mention");
	box.innerHTML = mentionHtml();
	box.hidden = false;
	mention.open = true;
}
export function closeMention() {
	clearTimeout(mention.timer);
	mention.seq++;
	Object.assign(mention, { open: false, token: null, matches: [], active: 0, loading: false, note: "" });
	$("mention").hidden = true;
}
async function lookupMention(name) {
	const seq = ++mention.seq;
	mention.loading = true;
	showMention();
	let matches = [];
	const lookup = (kind) => post(`${BASE}/api/search/${kind}-lookup`, { q: name }).then((reply) => (reply.matches || []).map((match) => ({ ...match, kind })), () => []);
	const [authors, journals] = await Promise.all([lookup("author"), lookup("journal")]);
	matches = [...authors, ...journals];
	if (seq !== mention.seq) return null;
	Object.assign(mention, { matches, active: 0, loading: false, note: "" });
	showMention();
	return matches;
}
function pickMention(match, token) {
	const input = $("input");
	const t = token || mention.token || mentionToken();
	if (t) {
		const text = input.value;
		const joined = (text.slice(0, t.start).replace(/\s+$/, "") + " " + text.slice(t.end).replace(/^\s+/, "")).trim();
		input.value = joined ? `${joined} ` : "";
		input.setSelectionRange(input.value.length, input.value.length);
	}
	if (match.kind === "journal") state.options.journals.picked.set(match.id, { id: match.id, name: match.name, hint: match.hint || "", ...(match.works !== undefined ? { works: match.works } : {}) });
	else state.options.authors.picked.set(match.id, { id: match.id, name: match.name, hint: match.hint || "", ...(match.institution ? { institution: match.institution } : {}), ...(match.works !== undefined ? { works: match.works } : {}) });
	closeMention();
	staleFacets();
	renderOptions(true);
	flashPick(match.kind === "journal" ? "journals" : "authors");
	input.focus();
}
/** On Search: resolve "@name" left in the text. Returns true when the
 * text is clean (nothing to resolve or all resolved). A name with
 * several matches opens the list; with none, a two-word name followed
 * by request words is tried as name + request. */
export async function resolveMentions() {
	if (!mentionAllowed()) return true;
	for (const token of mentionTokens($("input").value).reverse()) {
		let matches = await lookupMention(token.name);
		if (matches === null) return false;
		let used = token;
		const words = token.name.split(/\s+/);
		if (!matches.length && words.length > 2) {
			const name = words.slice(0, 2).join(" ");
			matches = await lookupMention(name);
			if (matches === null) return false;
			used = { start: token.start, end: token.start + 1 + token.name.indexOf(words[1]) + words[1].length, name };
		}
		const exact = matches.filter((match) => match.name.toLowerCase() === used.name.trim().toLowerCase());
		if (matches.length === 1 || exact.length === 1) { pickMention(matches.length === 1 ? matches[0] : exact[0], used); continue; }
		mention.token = used;
		if (!matches.length) mention.note = `No author or journal found for “${token.name}”`;
		showMention();
		$("input").focus();
		return false;
	}
	return true;
}

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wireRequest() {
	state.options = freshOptions();
	$("btn-upload").addEventListener("click", () => { addPdfs(); });
	$("btn-plus").addEventListener("click", (event) => {
		event.stopPropagation();
		setMenu(!menuOpen());
		if (state.chatMenu) return;
		for (const kind of ["journals", "authors"]) if (menuOpen() && state.options[kind].open) loadFacet(kind);
		if (menuOpen() && state.options.synonyms) loadSynonyms(false);
	});
	$("plus-menu").addEventListener("click", (event) => {
		// An author's name opens the author window; the box ticks.
		const who = event.target.closest("[data-author-id]");
		if (who) { event.preventDefault(); event.stopPropagation(); showAuthorInfo({ id: who.dataset.authorId, name: who.textContent }); return; }
		event.stopPropagation();
		if (state.chatMenu) { chatMenuClick(event); return; }
		const o = state.options;
		if (editBlocks(event)) { syncSynonyms(); return; }
		if (event.target.closest('[data-act="regen"]')) { loadSynonyms(true); return; }
		const target = event.target.closest("[data-toggle],[data-period],[data-step],[data-open],[data-scope],[data-first],[data-synfold]");
		if (!target) return;
		if (target.dataset.synfold) { syncSynonyms(); o.syn.open = !o.syn.open; }
		if (target.dataset.toggle) {
			o[target.dataset.toggle] = !o[target.dataset.toggle];
			if (target.dataset.toggle === "synonyms") {
				o.syn.open = o.synonyms;
				if (o.synonyms) loadSynonyms(false);
			}
		}
		if (target.dataset.period && o.period !== target.dataset.period) { o.period = target.dataset.period; staleFacets(); }
		if (target.dataset.step) o.perSource = Math.min(PER_SOURCE_MAX, Math.max(10, o.perSource + Number(target.dataset.step)));
		if (target.dataset.scope) o.authors.scope = target.dataset.scope;
		if (target.dataset.first) o.authors.first = target.dataset.first === "1";
		if (target.dataset.open) {
			const facet = o[target.dataset.open];
			facet.open = !facet.open;
			if (facet.open) loadFacet(target.dataset.open);
		}
		renderOptions(true);
	});
	$("plus-menu").addEventListener("change", (event) => {
		if (state.chatMenu) { chatMenuChange(event); return; }
		const o = state.options;
		const pick = event.target.closest("[data-pick]");
		if (pick) {
			const set = o[pick.dataset.pick].on;
			if (pick.checked) set.add(pick.value); else set.delete(pick.value);
			// The author scope appears or goes with the first / last tick.
			renderOptions(pick.dataset.pick === "authors");
			return;
		}
		const jmatch = event.target.closest("[data-jmatch]");
		if (jmatch) {
			if (!jmatch.checked) o.journals.picked.delete(jmatch.dataset.jmatch);
			renderOptions(true);
			return;
		}
		const match = event.target.closest("[data-match]");
		if (match) {
			const id = match.dataset.match;
			if (!match.checked) o.authors.picked.delete(id);
			else {
				const found = o.authors.matches.find((entry) => entry.id === id);
				if (found) o.authors.picked.set(id, found);
			}
			renderOptions(true);
			return;
		}
		const num = event.target.closest("[data-num]");
		if (num) {
			const value = num.value.trim();
			if (num.dataset.num === "minCites") o.minCites = value === "" || !/^\d+$/.test(value) || Number(value) === 0 ? null : Number(value);
			else o.perSource = /^\d+$/.test(value) ? Math.min(PER_SOURCE_MAX, Math.max(1, Number(value))) : PER_SOURCE_DEFAULT;
			renderOptions(true);
		}
	});
	$("plus-menu").addEventListener("input", (event) => {
		if (state.chatMenu) {
			if (event.target.id !== "chat-find") return;
			state.chat.find = event.target.value;
			const box = document.getElementById("chat-papers");
			if (box) box.innerHTML = chatPapersHtml();
			return;
		}
		if (event.target.closest(".sub.syn")) { syncSynonyms(); return; }
		if (event.target.id !== "author-lookup") return;
		clearTimeout(lookupTimer);
		const prefix = event.target.value.trim();
		state.options.authors.lookup = event.target.value;
		lookupTimer = setTimeout(async () => {
			if (prefix.length < 3) { state.options.authors.matches = []; }
			else {
				const waiting = document.getElementById("author-matches");
				if (waiting) waiting.innerHTML = `${matchesHtml()}<div class="wait"><span class="dot busy"></span>Looking up ...</div>`;
				try { state.options.authors.matches = (await post(BASE + "/api/search/author-lookup", { q: prefix })).matches || []; } catch { state.options.authors.matches = []; }
			}
			const box = document.getElementById("author-matches");
			if (box) box.innerHTML = matchesHtml();
		}, 300);
	});
	// Enter inside the menu never sends the request (the menu sits in the form).
	$("plus-menu").addEventListener("keydown", (event) => {
		if (event.key !== "Enter") return;
		event.preventDefault();
		if (event.target.matches("[data-num]")) event.target.dispatchEvent(new Event("change", { bubbles: true }));
	});
	$("pills").addEventListener("click", async (event) => {
		const open = event.target.closest("[data-report-open]");
		if (open) {
			event.stopPropagation();
			const url = chatReportUrl(state.dialog.answers);
			if (url) { state.panelClosedByUser = false; openReportTab(url); }
			return;
		}
		if (event.target.closest("[data-report-unpick]")) {
			event.stopPropagation();
			state.chat.reportPick = null;
			$("pills").innerHTML = chatPillsHtml();
			return;
		}
		if (event.target.closest("[data-report-build]")) {
			event.stopPropagation();
			buildReport();
			return;
		}
		const o = state.options;
		const clear = event.target.closest("[data-clear]");
		if (state.chatMenu) {
			if (clear) {
				if (clear.dataset.clear === "scope") {
					Object.assign(state.chat, { whole: false, open: "", label: "", reportPick: null });
					state.chat.folders.clear();
					state.chat.papers.clear();
					chatTicksChanged();
					return;
				}
				renderOptions(true);
				return;
			}
			if (event.target.closest("[data-go]")) { event.stopPropagation(); focusLibrary(); }
			return;
		}
		if (clear) {
			const key = clear.dataset.clear;
			if (key === "synonyms" || key === "code") o[key] = false;
			else if (key === "perSource") o.perSource = PER_SOURCE_DEFAULT;
			else if (key === "minCites") o.minCites = null;
			else if (key === "journals") { o.journals.on.clear(); o.journals.picked.clear(); }
			else if (key === "authors") { o.authors.on.clear(); o.authors.picked.clear(); o.authors.first = false; }
			renderOptions(true);
			return;
		}
		if (event.target.closest("[data-go]")) { event.stopPropagation(); setMenu(true); }
	});
	$("input").addEventListener("input", () => {
		if (state.dropMode) return;
		staleFacets();
		// The author pill says "(all their work)" while the box is empty.
		if (!state.chatMenu && authorCount(state.options)) $("pills").innerHTML = pillsHtml();
	});
	// A window opened from the menu (the author window) keeps it open: clicks
	// and Esc inside a dialog belong to the dialog.
	document.addEventListener("click", (event) => { if (menuOpen() && !event.target.closest(".plusanchor") && !event.target.closest("dialog")) setMenu(false); });
	document.addEventListener("keydown", (event) => { if (event.key === "Escape" && menuOpen() && !document.querySelector("dialog[open]")) setMenu(false); });
	renderOptions(false);
	$("input").addEventListener("input", () => {
		if (!mentionAllowed()) { if (mention.open) closeMention(); return; }
		const token = mentionToken();
		if (!token) { if (mention.open) closeMention(); return; }
		mention.token = token;
		clearTimeout(mention.timer);
		const name = token.name.trim();
		if (name.length < 3) {
			mention.seq++;
			Object.assign(mention, { matches: [], loading: false, note: "" });
			$("mention").hidden = true;
			return;
		}
		mention.loading = true;
		showMention();
		mention.timer = setTimeout(() => lookupMention(name), 300);
	});
	$("input").addEventListener("keydown", (event) => {
		if (!mention.open) return;
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			if (!mention.matches.length) return;
			event.preventDefault();
			const n = mention.matches.length;
			mention.active = (mention.active + (event.key === "ArrowDown" ? 1 : n - 1)) % n;
			showMention();
		} else if ((event.key === "Enter" || event.key === "Tab") && mention.matches.length && !mention.loading) {
			event.preventDefault();
			event.stopPropagation();
			pickMention(mention.matches[mention.active]);
		} else if (event.key === "Enter" && mention.loading) {
			event.preventDefault();
		} else if (event.key === "Escape") {
			event.preventDefault();
			event.stopPropagation();
			closeMention();
		}
	});
	$("mention").addEventListener("pointerdown", (event) => {
		// pointerdown, not click: the box keeps its focus and caret.
		const info = event.target.closest("[data-minfo]");
		if (info) {
			// The author window; the list stays open for the pick.
			event.preventDefault();
			event.stopPropagation();
			const match = mention.matches[Number(info.dataset.minfo)];
			if (match) showAuthorInfo({ id: match.id, name: match.name });
			return;
		}
		const row = event.target.closest("[data-mention]");
		if (!row) return;
		event.preventDefault();
		pickMention(mention.matches[Number(row.dataset.mention)]);
	});
	document.addEventListener("click", (event) => { if (mention.open && !event.target.closest("#mention") && !event.target.closest("dialog") && event.target !== $("input")) closeMention(); });
}

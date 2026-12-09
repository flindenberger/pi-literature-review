/* The results page of a search: cards, filters, sort, ticks, and the
   window over the list (contact address, download, keywords). */
import { $, BASE, esc, get, markup, post, state, toast } from "./core.js";
import { answer, blockLines, editBlocks, editorHtml, workingHtml } from "./conversation.js";
import { authorsOnlyAnswers, optionIcon } from "./request.js";
import { setPopup, showReport } from "./panel.js";
import { showAuthorInfo } from "./paperinfo.js";

/* ---------------- result cards ---------------- */

const ACCESS_LABEL = { free: "full text free", abstract_only: "abstract only", restricted: "restricted", unknown: "unknown" };
const ICON_FILTER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg>';
const ICON_PLUS_MINI = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_CITES = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M9 7h8v8"/></svg>';
const ICON_CITED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 7 7 17M15 17H7V9"/></svg>';
export const ICON_RELOAD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
const ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M14 6l4 4"/></svg>';
const SORT_LABELS = { relevance: "Best match", cites: "Most cited", year: "Newest", journal: "Journal score" };
const ICON_SORT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M4 12h10M4 17h5"/></svg>';
const ICON_LINK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>';
const ICON_PDF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>';
const ICON_CODE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/></svg>';
const ICON_DATA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5.5" rx="7" ry="2.5"/><path d="M5 5.5v13c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-13M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5"/></svg>';
const ICON_GRAPH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.2 7l7.4.8M7.5 8l3.5 8M16.8 10l-3.6 6"/></svg>';
/** Reports written on click from the (filtered) list; further add-ons
 * are one more entry here (the server route decides what it writes). */
export const REPORT_ACTIONS = [
	{ kind: "html", label: "Search report", title: "The documented HTML report of this list (PRISMA-style flow, tables, BibTeX)", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h9l5 5v13H6z"/><path d="M14 3v6h6M9 13h6M9 17h6"/></svg>' },
	{ kind: "prisma", label: "PRISMA diagram", title: "The screening-flow diagram of this list as an SVG file", icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="8" height="5"/><rect x="13" y="10" width="8" height="5"/><rect x="3" y="17" width="8" height="4"/><path d="M7 8v9M11 5.5h5v4.5M11 12.5h2"/></svg>' },
];

const freshFilters = () => ({ yearFrom: null, access: new Set(), minCites: null, sources: new Set(), links: new Set(), kinds: new Set(), venues: new Set(), authors: new Set() });
const KIND_LABEL = { journal: "Journal article", review: "Review article", conference: "Conference paper", abstract: "Conference abstract", preprint: "Preprint", book: "Book or chapter", other: "Other", unknown: "Unknown" };
function resultsEntry(name) {
	let entry = state.results.get(name);
	if (!entry) {
		entry = { data: null, loading: false, error: null, filters: freshFilters(), sort: "relevance", open: false, listOpen: null, narrow: "", ticked: new Set(), showDropped: false, defaulted: false };
		// A snowball extends the list before it: ticks, filters and sort carry over.
		const earlier = extendedList(name);
		if (earlier) Object.assign(entry, { filters: structuredClone(earlier.filters), sort: earlier.sort, open: earlier.open, ticked: new Set(earlier.ticked), showDropped: earlier.showDropped, defaulted: earlier.defaulted });
		state.results.set(name, entry);
	}
	return entry;
}

/** The state of the list a snowball round extended into run `name`, if
 * that list is still in memory. */
function extendedList(name) {
	const messages = state.dialog ? state.dialog.messages : [];
	const index = messages.findIndex((message) => message.role === "results" && message.run === name);
	if (index < 1) return null;
	const before = messages.slice(0, index);
	const job = [...before].reverse().find((message) => message.role === "working");
	if (!job || !/^snowball:/.test(job.jobLabel || "")) return null;
	const list = [...before].reverse().find((message) => message.role === "results");
	return list ? state.results.get(list.run) || null : null;
}

/** Rows loaded once per run; the list is drawn from memory afterwards. */
async function loadResults(name) {
	const entry = resultsEntry(name);
	if (entry.data || entry.loading) return;
	entry.loading = true;
	try {
		entry.data = await get(`${BASE}/api/runs/cards?name=${encodeURIComponent(name)}`);
		// The period filter starts at the searched window, so the list shows what was searched.
		if (!entry.defaulted) { entry.filters.yearFrom = entry.data.yearFrom; entry.defaulted = true; }
	} catch (error) {
		entry.error = error.message;
	} finally {
		entry.loading = false;
	}
	document.querySelectorAll(`.msg.results[data-run="${CSS.escape(name)}"]`).forEach((node) => { node.innerHTML = resultsHtml(name); });
}

export function mountResults() {
	document.querySelectorAll(".msg.results[data-run]").forEach((node) => loadResults(node.dataset.run));
}

/** The same rules as src/web/results.ts (cardFilterReason), for the instant list. */
function keepRow(row, f) {
	if (f.yearFrom !== null && f.yearFrom !== undefined) {
		const year = row.year && /^\d{4}$/.test(row.year) ? Number(row.year) : null;
		if (year === null || year < f.yearFrom) return false;
	}
	if (f.access.size && !f.access.has(row.access || "unknown")) return false;
	if (f.minCites !== null && row.cites !== null && row.cites < f.minCites) return false;
	if (f.sources.size && !row.sources.some((source) => f.sources.has(source))) return false;
	if (f.links.size && !((f.links.has("code") && row.codeUrl) || (f.links.has("data") && row.dataLinks.length))) return false;
	if (f.kinds.size && !f.kinds.has(row.kind || "unknown")) return false;
	if (f.venues.size && !f.venues.has(row.venue)) return false;
	if (f.authors.size && !row.authors.some((author) => f.authors.has(author))) return false;
	return true;
}

/** The filters as the server route reads them (results.ts parseCardFilters). */
function filterBody(f) {
	const body = {};
	if (f.yearFrom !== null && f.yearFrom !== undefined) body.yearFrom = f.yearFrom;
	if (f.access.size) body.access = [...f.access];
	if (f.minCites !== null) body.minCites = f.minCites;
	if (f.sources.size) body.sources = [...f.sources];
	if (f.links.size) body.links = [...f.links];
	if (f.kinds.size) body.kinds = [...f.kinds];
	if (f.venues.size) body.venues = [...f.venues];
	if (f.authors.size) body.authors = [...f.authors];
	return body;
}

function describeFilters(entry) {
	const f = entry.filters; const thisYear = entry.data.thisYear; const parts = [];
	if (f.yearFrom !== null && f.yearFrom !== undefined) parts.push(`last ${thisYear - f.yearFrom + 1} years`);
	if (f.access.size) parts.push([...f.access].map((a) => ACCESS_LABEL[a]).join(" or "));
	if (f.minCites !== null) parts.push(`${f.minCites}+ citations`);
	if (f.sources.size) parts.push([...f.sources].join(" or "));
	if (f.links.size) parts.push(`with ${[...f.links].join(" or ")}`);
	if (f.kinds.size) parts.push([...f.kinds].map((kind) => KIND_LABEL[kind]).join(" or "));
	if (f.venues.size) parts.push(`${f.venues.size} journal${f.venues.size === 1 ? "" : "s"}`);
	if (f.authors.size) parts.push(`${f.authors.size} author${f.authors.size === 1 ? "" : "s"}`);
	return parts;
}

function visibleRows(entry) {
	const rows = entry.data.rows.filter((row) => entry.showDropped || !row.dropped).filter((row) => keepRow(row, entry.filters));
	if (entry.sort === "cites") return [...rows].sort((a, b) => (b.cites ?? -1) - (a.cites ?? -1));
	if (entry.sort === "journal") return [...rows].sort((a, b) => (b.journalScore ?? -1) - (a.journalScore ?? -1));
	if (entry.sort === "year") return [...rows].sort((a, b) => Number(b.year || 0) - Number(a.year || 0));
	return rows;
}

/** Names in the rows with their counts, most frequent first. */
function nameCounts(rows, pick) {
	const counts = new Map();
	for (const row of rows) for (const name of pick(row)) if (name) counts.set(name, (counts.get(name) || 0) + 1);
	return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}
/** A journal or author row: a button with the choice, under it (open)
 * the names of the list to tick, with a box to narrow long lists. */
function pickRowHtml(entry, key, rows, noun) {
	const set = entry.filters[key];
	const names = nameCounts(rows, key === "venues" ? (row) => [row.venue] : (row) => [...new Set(row.authors)]);
	const open = entry.listOpen === key;
	const label = set.size ? `${set.size} ${noun}${set.size === 1 ? "" : "s"}` : `All ${noun}s`;
	let body = `<button type="button" class="chip pickbtn ${set.size ? "on" : ""}" data-act="openlist" data-list="${key}" aria-expanded="${open}">${esc(label)} <span aria-hidden="true">${open ? "▾" : "›"}</span></button>`;
	if (set.size) body += `<button type="button" class="chip" data-act="clearlist" data-list="${key}" title="Back to all ${noun}s">×</button>`;
	if (open) {
		const narrow = entry.narrow.trim().toLowerCase();
		const shown = names.filter(([name]) => set.has(name) || !narrow || name.toLowerCase().includes(narrow));
		body += `<div class="picklist" data-list="${key}">${names.length > 12 ? `<input type="text" data-act="narrow" value="${esc(entry.narrow)}" placeholder="Find ..." aria-label="Find a name">` : ""}<div class="picks">${shown.map(([name, count]) => `<label><input type="checkbox" data-act="pickname" data-list="${key}" value="${esc(name)}" ${set.has(name) ? "checked" : ""}><span>${esc(name)}</span><small>${count}</small></label>`).join("")}</div></div>`;
	}
	return `<td class="pickcell">${body}</td>`;
}
/** The "+" menu's icon for an option, with a small arrow: this runs the search again. */
function rerunIcon(key) {
	return `<span class="rerun">${optionIcon(key)}<span class="mini">${ICON_RELOAD}</span></span>`;
}
/** An option's icon with a small "+": adds to the list. */
function addIcon(key) {
	return `<span class="rerun">${optionIcon(key)}<span class="mini">${ICON_PLUS_MINI}</span></span>`;
}
/** Small yes/no window (a confirmation before a new search). */
export function confirmBox(title, text, okLabel) {
	return new Promise((resolve) => {
		let box = document.getElementById("confirm");
		if (!box) { box = document.createElement("dialog"); box.id = "confirm"; box.className = "modal"; document.body.appendChild(box); }
		box.innerHTML = `<h3>${esc(title)}</h3><p>${esc(text)}</p><div class="modal-actions"><button type="button" class="primary" data-ok="1">${esc(okLabel)}</button><button type="button" data-ok="0">Cancel</button></div>`;
		const done = (ok) => { box.close(); resolve(ok); };
		box.onclick = (event) => { const button = event.target.closest("[data-ok]"); if (button) done(button.dataset.ok === "1"); };
		box.oncancel = (event) => { event.preventDefault(); done(false); };
		box.showModal();
		box.querySelector("[data-ok=\"1\"]").focus();
	});
}

/** A small window with one line of text to edit. Resolves the text,
 * or null when the user leaves it (Cancel, Esc). */
export function inputBox(title, value, okLabel) {
	return new Promise((resolve) => {
		let box = document.getElementById("inputbox");
		if (!box) { box = document.createElement("dialog"); box.id = "inputbox"; box.className = "modal"; document.body.appendChild(box); }
		box.innerHTML = `<h3>${esc(title)}</h3><input type="text" class="inputbox-text" maxlength="120" aria-label="${esc(title)}"><div class="modal-actions"><button type="button" class="primary" data-ok="1">${esc(okLabel)}</button><button type="button" data-ok="0">Cancel</button></div>`;
		const field = box.querySelector("input");
		field.value = value;
		const done = (ok) => { box.close(); resolve(ok ? field.value : null); };
		box.onclick = (event) => { const button = event.target.closest("[data-ok]"); if (button) done(button.dataset.ok === "1"); };
		box.onkeydown = (event) => { if (event.key === "Enter" && event.target === field) { event.preventDefault(); done(true); } };
		box.oncancel = (event) => { event.preventDefault(); done(false); };
		box.showModal();
		field.focus();
		field.select();
	});
}

/** A small window with a choice: optional radio rows, then buttons.
 * Resolves { button, radio } (button null on Esc). */
export function askBox({ title, text = "", radios = [], buttons }) {
	return new Promise((resolve) => {
		let box = document.getElementById("askbox");
		if (!box) { box = document.createElement("dialog"); box.id = "askbox"; box.className = "modal"; document.body.appendChild(box); }
		const rows = radios.map((radio, i) => `<label class="askrow"><input type="radio" name="askbox" value="${esc(radio.id)}" ${i === 0 ? "checked" : ""}><span>${esc(radio.label)}</span>${radio.hint ? `<small>${esc(radio.hint)}</small>` : ""}</label>`).join("");
		box.innerHTML = `<h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ""}${rows ? `<div class="askrows">${rows}</div>` : ""}<div class="modal-actions">${buttons.map((button) => `<button type="button" ${button.primary ? 'class="primary"' : ""} data-ask="${esc(button.id)}">${esc(button.label)}</button>`).join("")}<button type="button" data-ask="">Cancel</button></div>`;
		const done = (button) => {
			const picked = box.querySelector("input[name=askbox]:checked");
			box.close();
			resolve({ button, radio: picked ? picked.value : null });
		};
		box.onclick = (event) => { const button = event.target.closest("[data-ask]"); if (button) done(button.dataset.ask || null); };
		box.oncancel = (event) => { event.preventDefault(); done(null); };
		box.showModal();
		const primary = box.querySelector("button.primary");
		if (primary) primary.focus();
	});
}

function periodChips(entry) {
	const thisYear = entry.data.thisYear; const window = entry.data.yearFrom; const f = entry.filters;
	const chips = [5, 10, 20].map((years) => ({ years, yearFrom: thisYear - years + 1 }));
	const html = chips.map(({ years, yearFrom }) => {
		const local = window === null || yearFrom >= window;
		const on = f.yearFrom === yearFrom;
		return `<button type="button" class="chip ${on ? "on" : ""}" data-act="period" data-year="${yearFrom}" data-local="${local ? 1 : 0}" title="${local ? `Papers published ${yearFrom} or later` : `The search covered ${window} onwards: this runs the search again with a ${years}-year window`}">Last ${years} years${local ? "" : " ↻"}</button>`;
	}).join("");
	const allLocal = window === null;
	return html + `<button type="button" class="chip ${f.yearFrom === null ? "on" : ""}" data-act="period" data-year="" data-local="${allLocal ? 1 : 0}" title="${allLocal ? "Every year" : `The search covered ${window} onwards: this runs the search again without a window`}">All${allLocal ? "" : " ↻"}</button>`;
}

function cardRowHtml(row, entry) {
	const access = row.access || "unknown";
	// Names open the author window, found through this paper's DOI (an
	// arXiv id goes by its DataCite DOI); without either they stay text.
	const workDoi = row.doi || (row.arxiv ? `10.48550/arxiv.${row.arxiv.replace(/v\d+$/i, "")}` : "");
	const nameHtml = (author) => workDoi
		? `<button type="button" class="au" data-act="author" data-name="${esc(author)}" data-doi="${esc(workDoi)}" title="About ${esc(author)}">${esc(author)}</button>`
		: esc(author);
	const shown = entry.allAuthors && entry.allAuthors.has(row.n) ? row.authors : row.authors.slice(0, 3);
	const authors = shown.map(nameHtml).join(", ")
		+ (shown.length < row.authors.length ? ` <button type="button" class="au more" data-act="moreauthors" data-n="${row.n}">and ${row.authors.length - 3} more</button>` : "");
	const links = [];
	if (row.doi) links.push(`<a href="https://doi.org/${esc(row.doi)}" target="_blank" rel="noopener" title="Publisher page (doi.org/${esc(row.doi)})">${ICON_LINK}DOI</a>`);
	if (row.arxiv) links.push(`<a href="https://arxiv.org/abs/${esc(row.arxiv)}" target="_blank" rel="noopener" title="arXiv page">${ICON_LINK}arXiv</a>`);
	if (row.pdf) links.push(`<a href="${esc(row.pdf)}" target="_blank" rel="noopener" title="Open-access PDF">${ICON_PDF}PDF</a>`);
	if (row.codeUrl) links.push(`<a href="${esc(row.codeUrl)}" target="_blank" rel="noopener" title="Code repository">${ICON_CODE}Code</a>`);
	const seenArchives = new Set();
	for (const link of row.dataLinks) { if (seenArchives.has(link.archive)) continue; seenArchives.add(link.archive); links.push(`<a href="${esc(link.url)}" target="_blank" rel="noopener" title="Data archive">${ICON_DATA}Data${link.archive ? ` (${esc(link.archive)})` : ""}</a>`); }
	const graphHash = [row.doi ? `doi=${encodeURIComponent(row.doi)}` : "", `title=${encodeURIComponent(row.title)}`].filter(Boolean).join("&");
	if (row.graph !== false) links.push(`<a href="${BASE}/files/lit-search/network.html#${graphHash}&light=1" class="graph" data-act="graph" data-title="${esc(row.title)}" title="Citation neighbourhood of this paper (fetched live from OpenAlex)">${ICON_GRAPH}Graph</a>`);
	const tick = row.id
		? `<input type="checkbox" data-act="tick" data-id="${esc(row.id)}" ${entry.ticked.has(row.id) ? "checked" : ""} title="Tick for download">`
		: `<span class="notick" title="No DOI or arXiv id: cannot be downloaded here"></span>`;
	const meta = [esc(row.year || "n.d."), row.venue ? `<b>${esc(row.venue)}</b>` : "venue not given", row.journalScore !== null ? `journal score ${Number(row.journalScore).toFixed(1)}` : ""].filter(Boolean).join(" · ");
	const flags = [row.inLibrary ? '<span class="flag">in library</span>' : "", row.group === "on_target" ? '<span class="flag">on target</span>' : "", snowFlags(row), row.dropped ? `<span class="flag dropped" title="${esc(row.reason || "")}">dropped: ${esc(row.reason || "")}</span>` : ""].join("");
	return `<div class="pcard ${row.dropped ? "isdropped" : ""}" data-n="${row.n}">${tick}
<div class="body"><div class="t">${row.url ? `<a href="${esc(row.url)}" target="_blank" rel="noopener">${esc(row.title)}</a>` : esc(row.title)}</div>
<div class="a">${authors || "authors not given"}</div><div class="v">${meta}</div>${flags ? `<div class="flags">${flags}</div>` : ""}</div>
<div class="right"><span class="badge ${esc(access)}">${ACCESS_LABEL[access]}</span><span class="cites"><b>${row.cites === null ? "–" : row.cites}</b> citations</span></div>
<div class="links">${links.join("")}<span class="src">${esc(row.sources.join(" + "))}</span></div>
${row.abstract ? `<details class="abs"><summary>Abstract</summary>${esc(row.abstract)}</details>` : ""}</div>`;
}

/** Snowball marks of a card: "seed" for a paper the list rolled from,
 * "cites X" (this paper cites the seed X: found forward) and "cited by X"
 * (X cites this paper: found in its reference list). */
function snowFlags(row) {
	const cites = []; const citedBy = [];
	for (const label of row.snowball || []) {
		const match = /^(cites|references of):\s*(.+)$/.exec(label);
		if (match) (match[1] === "cites" ? cites : citedBy).push(match[2]);
	}
	const flag = (icon, word, names, tip) => `<span class="flag snow" title="${esc(names.map((name) => `${tip} ${name}`).join("\n"))}">${optionIcon("snowball")}${icon}${word} ${esc(names[0])}${names.length > 1 ? ` +${names.length - 1}` : ""}</span>`;
	return [
		row.seed ? `<span class="flag snow" title="Seed of the snowball: the list holds the papers it cites and the papers citing it">${optionIcon("snowball")}seed</span>` : "",
		cites.length ? flag(ICON_CITES, "cites", cites, "This paper cites") : "",
		citedBy.length ? flag(ICON_CITED, "cited by", citedBy, "This paper is cited by") : "",
	].join("");
}

export function resultsHtml(name) {
	const entry = resultsEntry(name);
	if (entry.error) return `<div class="rhead"><span class="rmeta">The result list could not be loaded: ${esc(entry.error)}</span></div>`;
	if (!entry.data) return `<div class="rhead"><span class="rmeta"><span class="dot busy"></span>loading the results ...</span></div>`;
	const data = entry.data; const f = entry.filters;
	const rows = visibleRows(entry);
	const total = data.rows.filter((row) => !row.dropped).length;
	// "show n dropped" counts the dropped records the active filters let through,
	// so showing them adds exactly that many cards.
	const droppedCount = data.rows.filter((row) => row.dropped && keepRow(row, f)).length;
	const free = rows.filter((row) => row.access === "free").length;
	const hidden = data.rows.filter((row) => entry.showDropped || !row.dropped).length - rows.length;
	const active = describeFilters(entry);
	// Download, add-on and "search again" act on the newest list only; older
	// lists keep their filters and the report buttons.
	const lists = state.dialog ? state.dialog.messages.filter((message) => message.role === "results") : [];
	const latest = lists.length && lists[lists.length - 1].run === name;
	const pickOpen = latest && state.dialog.step === "pick" && !state.dialog.activeJob && !state.dialog.pending;
	// While a follow-up search (snowball, add code, search again) runs, the
	// newest list keeps its buttons, greyed out.
	const busy = latest && !pickOpen && Boolean(state.dialog.activeJob || state.dialog.pending);
	const actions = pickOpen || busy;
	const sources = [...new Set(data.rows.flatMap((row) => row.sources))];
	// Choices of the type, code, journal and author rows come from the list itself.
	const pool = data.rows.filter((row) => entry.showDropped || !row.dropped);
	const kinds = nameCounts(pool, (row) => [row.kind || "unknown"]).sort((a, b) => Object.keys(KIND_LABEL).indexOf(a[0]) - Object.keys(KIND_LABEL).indexOf(b[0]));
	const codeOn = Boolean(data.code_sources_used && data.code_sources_used.length);
	// A search of picked authors' works (or a looked-up DOI list) has no
	// keywords to edit or pair code with.
	const byAuthors = Boolean(state.dialog && state.dialog.answers && (authorsOnlyAnswers(state.dialog.answers) || (state.dialog.answers.dois || []).length));
	const blocks = (state.dialog && state.dialog.answers && state.dialog.answers.blocks.length ? state.dialog.answers.blocks : String(data.query || "").split(" AND ").map((block) => block.replace(/^\(|\)$/g, ""))).map((block) => `(${block})`).join(" AND ");
	const missing = Array.isArray(data.notFound) ? data.notFound : [];
	const notFound = missing.length ? `, <span class="notfound" title="Not found at OpenAlex: ${esc(missing.join(", "))}">${missing.length} not found</span>` : "";
	return `<div class="rhead"><span class="rcount"><b>${rows.length}</b> paper${rows.length === 1 ? "" : "s"} <span class="rsub">(${free} with free full text${hidden ? `, ${hidden} hidden by filters` : ""}${notFound})</span></span>
</div>
<div class="rtools"><span class="sortwrap"><button type="button" class="ibtn ${entry.sortOpen ? "on" : ""}" data-act="sort" title="Sort the list" aria-haspopup="menu" aria-expanded="${entry.sortOpen ? "true" : "false"}">${ICON_SORT}${SORT_LABELS[entry.sort]}</button>${entry.sortOpen ? `<div class="sortmenu" role="menu">${Object.entries(SORT_LABELS).map(([key, label]) => `<button type="button" role="menuitemradio" aria-checked="${entry.sort === key}" class="${entry.sort === key ? "on" : ""}" data-act="sortby" data-sort="${key}">${label}</button>`).join("")}</div>` : ""}</span>
<button type="button" class="ibtn ${active.length ? "on" : ""}" data-act="filters" title="Filter the list">${ICON_FILTER}Filter${active.length ? ` (${active.length})` : ""}</button>
${latest && !byAuthors ? `<span class="tsep" aria-hidden="true"></span><button type="button" class="ibtn" data-act="editblocks" ${busy ? "disabled" : ""} title="Searched: ${esc(blocks)}. Change keywords or synonyms; a new search runs">${rerunIcon("synonyms")}Keywords &amp; synonyms</button>` : ""}${actions && !codeOn && !byAuthors ? `<button type="button" class="ibtn" data-act="addcode" ${busy ? "disabled" : ""} title="A new search with the code sources on (about 20-60 s more); list topics chosen automatically">${addIcon("code")}Add papers with code</button>` : ""}${actions ? snowballButton(entry, busy) : ""}</div>
<table class="rfilters" ${entry.open ? "" : "hidden"}><tbody>
<tr><th>Published</th><td class="chips">${periodChips(entry)}</td></tr>
<tr><th>Full text</th><td class="chips">${["free", "abstract_only", "restricted"].map((level) => `<button type="button" class="chip ${f.access.has(level) ? "on" : ""}" data-act="access" data-v="${level}">${ACCESS_LABEL[level]}</button>`).join("")}</td></tr>
<tr><th>Citations</th><td class="chips">${[1, 10, 50].map((n) => `<button type="button" class="chip ${f.minCites === n ? "on" : ""}" data-act="cites" data-v="${n}">${n}+</button>`).join("")}</td></tr>
<tr><th>Type</th><td class="chips">${kinds.map(([kind, count]) => `<button type="button" class="chip ${f.kinds.has(kind) ? "on" : ""}" data-act="kind" data-v="${kind}">${KIND_LABEL[kind]} <small>${count}</small></button>`).join("")}</td></tr>
<tr><th>Code / data</th><td class="chips"><button type="button" class="chip ${f.links.has("code") ? "on" : ""}" data-act="link" data-v="code" title="Papers with a code repository">Code <small>${pool.filter((row) => row.codeUrl).length}</small></button><button type="button" class="chip ${f.links.has("data") ? "on" : ""}" data-act="link" data-v="data" title="Papers with a data archive link">Data <small>${pool.filter((row) => row.dataLinks.length).length}</small></button></td></tr>
<tr><th>Journal</th>${pickRowHtml(entry, "venues", pool, "journal")}</tr>
<tr><th>Author</th>${pickRowHtml(entry, "authors", pool, "author")}</tr>
<tr><th>Source</th><td class="chips">${sources.map((source) => `<button type="button" class="chip ${f.sources.has(source) ? "on" : ""}" data-act="source" data-v="${esc(source)}">${esc(source)}</button>`).join("")}</td></tr>
<tr><th>Dropped</th><td class="chips"><button type="button" class="chip ${entry.showDropped ? "on" : ""}" data-act="dropped" title="Records the search set aside (no abstract, off topic, ...), each with its reason">Show dropped records <small>${data.rows.filter((row) => row.dropped).length}</small></button></td></tr>
<tr class="foot"><th></th><td><button type="button" class="chip" data-act="clear">Clear filters</button>${actions ? `<button type="button" class="chip" data-act="again" ${busy ? "disabled" : ""} title="Send the period and citation filters to the sources as a new query: more papers inside the filter">Search again with these filters</button>` : ""}</td></tr>
</tbody></table>
<div class="rlist">${rows.length ? rows.map((row) => cardRowHtml(row, entry)).join("") : '<div class="rempty">No paper matches these filters. Widen a filter, or search again with the filters sent to the sources.</div>'}</div>
<div class="ractions">${actions ? `<button type="button" class="ibtn primary" data-act="download" ${entry.ticked.size && !busy ? "" : "disabled"}>Download ${entry.ticked.size} ticked PDF${entry.ticked.size === 1 ? "" : "s"}</button><span class="sep"></span>` : ""}<span class="lbl">Reports from this list:</span>${REPORT_ACTIONS.map((action) => `<button type="button" class="ibtn" data-act="report" data-kind="${action.kind}" title="${esc(action.title)}">${action.icon}${action.label}</button>`).join("")}</div>`;
}

export function redrawResults(name) {
	document.querySelectorAll(`.msg.results[data-run="${CSS.escape(name)}"]`).forEach((node) => { node.innerHTML = resultsHtml(name); });
}

/** "Snowball from n ticked": citation searching from the ticked papers. */
function snowballButton(entry, busy) {
	const n = entry.ticked.size;
	return `<button type="button" class="ibtn" data-act="snowball" ${n && !busy ? "" : "disabled"} title="${n ? `Snowball from the ${n} ticked paper${n === 1 ? "" : "s"}: add` : "Tick papers to add"} the papers they cite and the papers citing them to this list (OpenAlex); new finds must fit your keywords">${addIcon("snowball")}Snowball</button>`;
}
/** Ticks of the newest result list on the page (the pick step reads them). */
export function tickedInResults() {
	const nodes = document.querySelectorAll(".msg.results[data-run]");
	const last = nodes[nodes.length - 1];
	if (!last) return [];
	return [...resultsEntry(last.dataset.run).ticked];
}

/* ---------------- the window over the list ---------------- */

export const ICON_FOLDER_SMALL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

function openWindow(html) {
	const modal = $("modal");
	$("modal-body").innerHTML = html;
	if (!modal.open) modal.showModal();
}
function closeWindow() {
	const modal = $("modal");
	if (modal.open) modal.close();
	$("modal-body").innerHTML = "";
}

/** What the window shows follows the dialog step: contact email, the
 * download question, the running download, its result (until closed).
 * Outside the results view the window stays closed (those steps then
 * show as chat messages for the pi-style walk-through, which never
 * happens in the browser now). */
export function renderModal(view, resultsView) {
	if (state.modal.blocks) return; // the edit-blocks window is open; it closes itself
	if (!resultsView) { closeWindow(); return; }
	const lastQuestion = [...view.messages].reverse().find((message) => message.role === "assistant" && message.step === view.step);
	if (view.step === "mailto") {
		const bad = lastQuestion && /does not look like/.test(lastQuestion.text || "");
		openWindow(`<h3>Contact email for Unpaywall</h3>
<p>${esc(lastQuestion ? lastQuestion.text : "Unpaywall needs a contact email (its policy).")}</p>
<p class="hint">${esc(lastQuestion ? lastQuestion.note || "" : "")}</p>
<form id="mailto-form"><label>Email address<input id="mailto-input" type="email" placeholder="name@example.org" autocomplete="email" ${bad ? 'aria-invalid="true"' : ""}></label>
<label class="check"><input id="mailto-save" type="checkbox" ${state.modal.save ? "checked" : ""}> Save it in the configuration for next time</label>
<div class="modal-actions"><button type="submit" class="primary">Use this address</button><button type="button" data-modal="without">Continue without Unpaywall</button><button type="button" data-modal="cancel">Cancel</button></div></form>`);
		const input = $("mailto-input");
		if (input && document.activeElement !== input) input.focus();
		return;
	}
	if (view.step === "mailtoSave") {
		// Answered from the checkbox of the previous screen.
		openWindow('<p><span class="dot busy"></span> One moment ...</p>');
		answer({ chip: state.modal.save ? "save" : "once" });
		return;
	}
	if (view.step === "download") {
		// Where the PDFs go: asked every time, the last folder preselected.
		if (state.modal.folderFor !== lastQuestion?.id) {
			state.modal.folderFor = lastQuestion?.id;
			state.modal.folder = "";
			get(BASE + "/api/folders").then((data) => {
				state.modal.canPick = data.canPick;
				if (!state.modal.folder) state.modal.folder = data.lastDownloadDir || "";
				renderDownloadWindow(lastQuestion);
			}).catch(() => renderDownloadWindow(lastQuestion));
		}
		renderDownloadWindow(lastQuestion);
		return;
	}
	if (view.step === "downloading") {
		const working = [...view.messages].reverse().find((message) => message.role === "working" && message.job === view.activeJob);
		openWindow(`<h3>Downloading ...</h3>${working ? workingHtml(working) : ""}`);
		return;
	}
	// A finished download: its summary and the folder, until the user closes it.
	const finished = [...view.messages].reverse().find((message) => message.quiet && message.role === "assistant" && /Download finished/.test(message.text || ""));
	if (finished && finished.id !== state.modal.reloaded) {
		// The library changed: the newest list reloads its cards (library
		// badges) and drops its ticks.
		state.modal.reloaded = finished.id;
		const lists = view.messages.filter((message) => message.role === "results");
		const name = lists.length ? lists[lists.length - 1].run : null;
		if (name) { const entry = resultsEntry(name); entry.data = null; entry.ticked.clear(); loadResults(name); }
	}
	if (finished && finished.id !== state.modal.dismissed) {
		const folder = view.messages.find((message) => message.role === "card" && message.quiet && message.id > finished.id);
		openWindow(`<h3>Download finished</h3><p>${markup(finished.text.replace(/^\*\*Download finished:\*\*\s*/, ""))}</p>${finished.note ? `<p class="hint">${markup(finished.note)}</p>` : ""}
${folder ? `<p class="folderline">${ICON_FOLDER_SMALL}<b title="${esc(folder.card.path || "")}">${esc(folder.card.name)}</b> ${esc(folder.card.label)} <button type="button" class="chip" data-modal="folder" ${folder.card.path ? `data-path="${esc(folder.card.path)}"` : ""}>Show in the file manager</button></p>` : ""}
<div class="modal-actions"><button type="button" class="primary" data-modal="close" data-id="${finished.id}">Back to the list</button></div>`);
		return;
	}
	closeWindow();
}

/** The download window: what is downloaded, into which folder (choose
 * in the system window, or type a path where there is none). */
function renderDownloadWindow(question) {
	const folder = state.modal.folder || "";
	const typed = state.modal.canPick === false;
	openWindow(`<h3>Download</h3><p>${markup(question ? question.text : "Download the ticked papers?")}</p>${question && question.note ? `<p class="hint">${markup(question.note)}</p>` : ""}
<div class="dlfolder">${ICON_FOLDER_SMALL}${typed
		? `<input type="text" id="dl-folder-path" value="${esc(folder)}" placeholder="/full/path/to/a/folder" aria-label="Download folder">`
		: `<span class="path" title="${esc(folder)}">${esc(folder || "No folder chosen")}</span><button type="button" class="chip" data-modal="choosefolder">${folder ? "Change ..." : "Choose folder ..."}</button>`}</div>
<div class="modal-actions"><button type="button" class="primary" data-modal="download" ${folder || typed ? "" : "disabled"}>Download</button><button type="button" data-modal="cancel">Cancel</button></div>`);
}

/** "Edit keywords": the current blocks in a text box; confirming searches again. */
function openBlocksWindow() {
	const blocks = state.dialog && state.dialog.answers ? state.dialog.answers.blocks : [];
	state.modal.blocks = true;
	openWindow(`<h3 class="wtitle">${optionIcon("synonyms")}Keywords &amp; synonyms</h3>
<form id="blocks-form"><div id="blocks-edit">${editorHtml({ editor: blocks.length ? blocks : [""] })}</div>
<button type="button" class="ibtn regen" data-modal="synonyms" title="Ask the model for synonyms of your request">${ICON_RELOAD}Propose synonyms</button>
<div class="modal-actions"><button type="submit" class="primary">Search</button><button type="button" data-modal="cancelblocks">Cancel</button></div></form>`);
}

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wireResults() {
	$("thread").addEventListener("change", (event) => {
		const box = event.target.closest(".msg.results input[data-act=\"tick\"]");
		if (!box) return;
		const name = box.closest(".msg.results").dataset.run; const entry = resultsEntry(name);
		if (box.checked) entry.ticked.add(box.dataset.id); else entry.ticked.delete(box.dataset.id);
		const button = box.closest(".msg.results").querySelector('[data-act="download"]');
		const busy = Boolean(state.dialog && (state.dialog.activeJob || state.dialog.pending));
		if (button) { button.disabled = !entry.ticked.size || busy; button.textContent = `Download ${entry.ticked.size} ticked PDF${entry.ticked.size === 1 ? "" : "s"}`; }
		const snow = box.closest(".msg.results").querySelector('[data-act="snowball"]');
		if (snow) snow.outerHTML = snowballButton(entry, busy);
	});
	$("thread").addEventListener("input", (event) => {
		const input = event.target.closest(".msg.results input[data-act=\"narrow\"]");
		if (!input) return;
		const node = input.closest(".msg.results"); const entry = resultsEntry(node.dataset.run);
		entry.narrow = input.value;
		// Only the names under the box change, so the box keeps the focus.
		const list = input.closest(".picklist");
		const fresh = document.createElement("div");
		fresh.innerHTML = resultsHtml(node.dataset.run);
		const picks = fresh.querySelector(`.picklist[data-list="${list.dataset.list}"] .picks`);
		if (picks) list.querySelector(".picks").innerHTML = picks.innerHTML;
	});
	// A ticked journal or author narrows the list; the open name list keeps its scroll position.
	$("thread").addEventListener("change", (event) => {
		const box = event.target.closest(".msg.results input[data-act=\"pickname\"]");
		if (!box) return;
		const node = box.closest(".msg.results"); const name = node.dataset.run; const entry = resultsEntry(name);
		const set = entry.filters[box.dataset.list];
		if (box.checked) set.add(box.value); else set.delete(box.value);
		const scroll = node.querySelector(`.picklist[data-list="${box.dataset.list}"] .picks`);
		const top = scroll ? scroll.scrollTop : 0;
		redrawResults(name);
		const again = node.querySelector(`.picklist[data-list="${box.dataset.list}"] .picks`);
		if (again) again.scrollTop = top;
	});
	$("thread").addEventListener("click", async (event) => {
		const target = event.target.closest(".msg.results [data-act]");
		if (!target || ["tick", "narrow", "pickname"].includes(target.dataset.act)) return;
		const node = target.closest(".msg.results"); const name = node.dataset.run; const entry = resultsEntry(name); const f = entry.filters;
		const act = target.dataset.act;
		if (act === "author") { event.preventDefault(); showAuthorInfo({ name: target.dataset.name, doi: target.dataset.doi }); return; }
		if (act === "moreauthors") { (entry.allAuthors ||= new Set()).add(Number(target.dataset.n)); redrawResults(name); return; }
		if (act === "graph") { event.preventDefault(); state.panelClosedByUser = false; showReport(target.getAttribute("href"), `Citation graph: ${target.dataset.title}`); setPopup(true); return; }
		if (act === "dropped") { event.preventDefault(); entry.showDropped = !entry.showDropped; redrawResults(name); return; }
		if (act === "filters") { entry.open = !entry.open; redrawResults(name); return; }
		if (act === "sort") { entry.sortOpen = !entry.sortOpen; redrawResults(name); return; }
		if (act === "sortby") { entry.sort = target.dataset.sort; entry.sortOpen = false; redrawResults(name); return; }
		if (act === "period") {
			const yearFrom = target.dataset.year === "" ? null : Number(target.dataset.year);
			if (target.dataset.local === "1") { f.yearFrom = yearFrom; redrawResults(name); return; }
			// Wider than the searched window: the sources are asked again, after a yes.
			const from = entry.data.yearFrom;
			const ok = await confirmBox("Start a new search?", `This list covers ${from} onwards. ${yearFrom === null ? "All years" : `Papers from ${yearFrom} on`} need a new search; this list is replaced.`, "Search");
			if (!ok) return;
			await answer({ chip: "searchAgain", filters: yearFrom === null ? { allYears: true } : { yearFrom } });
			return;
		}
		if (act === "access") { const v = target.dataset.v; f.access.has(v) ? f.access.delete(v) : f.access.add(v); redrawResults(name); return; }
		if (act === "cites") { const n = Number(target.dataset.v); f.minCites = f.minCites === n ? null : n; redrawResults(name); return; }
		if (act === "link" || act === "kind") { const set = act === "link" ? f.links : f.kinds; const v = target.dataset.v; set.has(v) ? set.delete(v) : set.add(v); redrawResults(name); return; }
		if (act === "openlist") { entry.listOpen = entry.listOpen === target.dataset.list ? null : target.dataset.list; entry.narrow = ""; redrawResults(name); return; }
		if (act === "clearlist") { f[target.dataset.list].clear(); redrawResults(name); return; }
		if (act === "source") { const v = target.dataset.v; f.sources.has(v) ? f.sources.delete(v) : f.sources.add(v); redrawResults(name); return; }
		if (act === "clear") { entry.filters = freshFilters(); entry.showDropped = false; redrawResults(name); return; }
		if (act === "again") {
			const filters = {};
			if (f.yearFrom !== null) filters.yearFrom = f.yearFrom; else filters.allYears = true;
			filters.minCites = f.minCites === null ? 0 : f.minCites;
			await answer({ chip: "searchAgain", filters });
			return;
		}
		if (act === "download") { state.modal.dismissed = 0; await answer({ chip: "ticked", ids: [...entry.ticked] }); return; }
		if (act === "snowball") {
			const n = entry.ticked.size;
			const choice = await askBox({
				title: `Snowball from ${n} paper${n === 1 ? "" : "s"}`,
				text: "This list stays as it is; the papers found through the citations are added. Papers that do not fit your keywords go to the dropped records.",
				radios: [
					{ id: "both", label: "References and citing papers" },
					{ id: "back", label: "Only their references" },
					{ id: "forward", label: "Only papers citing them" },
				],
				buttons: [{ id: "go", label: "Add to the list", primary: true }],
			});
			if (choice.button === "go") await answer({ chip: "snowball", ids: [...entry.ticked], direction: choice.radio || "both" });
			return;
		}
		if (act === "editblocks") { openBlocksWindow(); return; }
		if (act === "addcode") {
			const ok = await confirmBox("Start a new search?", "The same keywords are searched again with the code sources added (about 20-60 s more); this list is replaced.", "Search");
			if (ok) await answer({ chip: "addCode" });
			return;
		}
		if (act === "report") {
			target.disabled = true;
			// The report opens as a window over the list; closing it leaves the list alone.
			try {
				const { card } = await post(BASE + "/api/runs/report", { name, kind: target.dataset.kind, filters: filterBody(f) });
				state.panelClosedByUser = false;
				showReport(card.url, card.name);
				setPopup(true);
			} catch (error) { toast(error.message); } finally { target.disabled = false; }
			return;
		}
	});
	$("modal").addEventListener("submit", async (event) => {
		event.preventDefault();
		if (event.target.id === "mailto-form") {
			state.modal.save = $("mailto-save").checked;
			await answer({ text: $("mailto-input").value.trim() });
		}
		if (event.target.id === "blocks-form") {
			const blocks = blockLines($("blocks-edit"));
			if (!blocks.length) return;
			const ok = await confirmBox("Start a new search?", "The list is replaced by a search with these keywords.", "Search");
			if (!ok) return;
			state.modal.blocks = false;
			closeWindow();
			await answer({ chip: "reblocks", blocks });
		}
	});
	$("modal").addEventListener("click", async (event) => {
		if (editBlocks(event)) return;
		const button = event.target.closest("[data-modal]");
		if (!button) return;
		const what = button.dataset.modal;
		if (what === "without") { await answer({ chip: "without" }); return; }
		if (what === "cancel") { await answer(state.dialog && state.dialog.step === "download" ? { chip: "change" } : { text: "back" }); return; }
		if (what === "download") {
			const typed = $("dl-folder-path");
			const folder = typed ? typed.value.trim() : state.modal.folder;
			if (!folder) return;
			await answer({ chip: "download", folder });
			return;
		}
		if (what === "choosefolder") {
			button.disabled = true;
			try {
				const picked = await post(BASE + "/api/folders/pick", { purpose: "download", start: state.modal.folder || "" });
				if (picked.path) state.modal.folder = picked.path;
			} catch (error) {
				state.modal.canPick = false; // no system window here: type the path
				toast(error.message);
			}
			const question = state.dialog ? [...state.dialog.messages].reverse().find((message) => message.role === "assistant" && message.step === "download") : null;
			renderDownloadWindow(question);
			return;
		}
		if (what === "folder") { post(BASE + "/api/reveal", button.dataset.path ? { path: button.dataset.path } : { stage: "lit-selection" }).then((r) => toast(`Opened ${r.opened} in the file manager.`)).catch((error) => toast(error.message)); return; }
		if (what === "close") { state.modal.dismissed = Number(button.dataset.id); closeWindow(); return; }
		if (what === "cancelblocks") { state.modal.blocks = false; closeWindow(); return; }
		if (what === "synonyms") {
			// The same proposal as the synonym switch in the "+" menu, fresh each click.
			const topic = state.dialog && state.dialog.answers ? state.dialog.answers.topic : "";
			if (!topic) return;
			button.disabled = true;
			try {
				const data = await post(BASE + "/api/search/blocks", { request: topic, mode: "synonyms", fresh: true });
				if (data.blocks && data.blocks.length && $("blocks-edit")) $("blocks-edit").innerHTML = editorHtml({ editor: data.blocks });
			} catch (error) { toast(error.message); }
			button.disabled = false;
			return;
		}
	});
	// Esc closes the window like "Cancel" (the dialog step is left as it is;
	// the next render reopens it if the step still wants an answer).
	$("modal").addEventListener("cancel", (event) => {
		event.preventDefault();
		if (state.modal.blocks) { state.modal.blocks = false; closeWindow(); return; }
		const step = state.dialog ? state.dialog.step : "";
		if (step === "download") answer({ chip: "change" });
		else if (step === "mailto") answer({ text: "back" });
		else if (step !== "downloading") { const finished = [...(state.dialog ? state.dialog.messages : [])].reverse().find((message) => message.quiet && /Download finished/.test(message.text || "")); if (finished) state.modal.dismissed = finished.id; closeWindow(); }
	});
}

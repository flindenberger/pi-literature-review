/* The panel on the right: PDFs, reports and diagrams, tabs per paper, the
   citation card, layout bar, enlarge, fold and download. */
import { $, BASE, esc, post, state, toast, unbase } from "./core.js";
import { authorsShort, baseOfPdfHref, closePanel, letterOf, paperLetters, SEED_LETTERS_MAX, seedBases, tickedInReport } from "./conversation.js";
import { chatLib, REPORT_ICON, scopeOf } from "./paperchat.js";
import { stageKeyIn, whenReady } from "./rail.js";
import { panelPaperBase, syncPaperInfoButton } from "./paperinfo.js";
import { isDemo } from "./demo.js";

/* ---------------- report panel ---------------- */
export const shell = $("shell"), frame = $("frame"), reportBox = $("report");
export function showReport(url, name) {
	// A flow diagram opens in its viewer (export buttons, details).
	const diagram = /\.prisma\.svg$/i.test(url.replace(/[?#].*$/, ""));
	if (diagram) url = `${BASE}/static/prisma.html?file=${encodeURIComponent(url)}`;
	clearTabs();
	reportBox.classList.toggle("compact", diagram);
	state.report = { url, name };
	if (frame.getAttribute("src") !== url) frame.src = url;
	frame.dataset.used = "1";
	frame.hidden = false;
	$("report-empty").hidden = true;
	$("report-name").textContent = name || url;
	$("report-kind").textContent = /\.svg$/i.test(name || url) ? "Diagram" : "Report";
	syncPaperInfoButton();
	syncLayoutBar();
	$("ticked").textContent = "";
	if (!state.panelClosedByUser) shell.classList.remove("no-report");
}
/** A PDF at a page: the viewer inside the frame follows the fragment
 * (#page=..&search=..); a fragment-only change navigates in place. */
/** pagemode=none keeps the viewer's sidebar (thumbnails, outline)
 * closed, so the page itself gets the width; viewers without the
 * parameter ignore it. */
const withPagemode = (href) => /pagemode=/.test(href) ? href : `${href}${href.includes("#") ? "&" : "#"}pagemode=none`;
const pathOf = (url) => url.replace(/[?#].*$/, "");
const VIEWER = `${BASE}/static/pdfview.html`;
/** A library PDF opens in the interface's own viewer (pdfview.html),
 * which highlights the cited passage in every browser; other
 * addresses stay as they are. The fragment (#page, &search) carries over. */
function viewerHref(href) {
	if (!/^\/pdf\//.test(unbase(href))) return href;
	const hash = href.includes("#") ? href.slice(href.indexOf("#")) : "";
	return `${VIEWER}?file=${encodeURIComponent(pathOf(href))}${hash}`;
}
/** Point a viewer frame at a PDF passage. A viewer already loaded in the
 * frame takes the new PDF itself: no page load, no empty panel between. */
function navigateFrame(target, href, fresh = false) {
	const view = viewerHref(href);
	const loaded = target.getAttribute("src") || "";
	if (view !== href && loaded.startsWith(VIEWER)) {
		try { target.contentWindow.plrViewer.show(view, fresh); return; } catch { /* still loading */ }
	}
	if (loaded !== view) target.src = view;
}
export function showPdf(rawHref, fresh = false) {
	clearTabs();
	const href = withPagemode(rawHref);
	const name = decodeURIComponent(unbase(pathOf(href)).replace(/^\/pdf\//, ""));
	state.report = { url: href, name };
	frame.dataset.used = "1";
	frame.hidden = false;
	$("report-empty").hidden = true;
	$("report-name").textContent = name;
	$("report-kind").textContent = "PDF";
	$("layoutbar").hidden = true;
	$("ticked").textContent = "";
	navigateFrame(frame, href, fresh);
	syncPaperInfoButton();
	shell.classList.remove("no-report");
	setPopup(document.querySelector(".chat").classList.contains("resultsview"));
}
/* The card over a citation mark: paper, page, the passage itself and
   the DOI; "Show in the PDF" opens the passage like a click on the mark. */
let citeCard = null;
let citeTimer = null;
function showCiteCard(mark) {
	clearTimeout(citeTimer);
	const view = state.answerViews && state.answerViews.get(mark.dataset.msg);
	const round = view && view.answer;
	const site = round && (round.sites || [])[Number(mark.dataset.i)];
	if (!site) return;
	const ref = (round.references || []).find((entry) => entry.key === site.paper_key);
	const chunk = (round.chunks || []).find((entry) => entry.id === site.chunk_id);
	const text = String(site.snippet || (chunk && chunk.text) || "").replace(/\s+/g, " ").trim();
	const quote = text.length > 260 ? `${text.slice(0, 260).replace(/\s+\S*$/, "")} ...` : text;
	const who = ref ? [authorsShort(ref.authors), ref.year].filter(Boolean).join(" ") : site.paper_key;
	if (!citeCard) {
		citeCard = document.createElement("div");
		citeCard.className = "citecard";
		citeCard.hidden = true;
		document.body.appendChild(citeCard);
		citeCard.addEventListener("mouseenter", () => clearTimeout(citeTimer));
		citeCard.addEventListener("mouseleave", () => hideCiteCard());
		citeCard.addEventListener("click", (event) => {
			const open = event.target.closest("[data-open-cite]");
			if (!open) return;
			event.preventDefault();
			const target = document.querySelector(`#thread a.cite[data-msg="${CSS.escape(open.dataset.msg)}"][data-i="${CSS.escape(open.dataset.i)}"]`);
			if (target) target.click();
		});
	}
	const href = mark.getAttribute("href");
	citeCard.innerHTML = `<div class="hd"><span class="badge">${esc(mark.textContent)}</span><span>${esc(who)}, p. ${esc(site.page)}</span></div>${ref && ref.title ? `<div class="ttl">${esc(ref.title)}</div>` : ""}${quote ? `<q>${esc(quote)}</q>` : ""}<div class="lk">${href ? `<a href="#" data-open-cite data-msg="${esc(mark.dataset.msg)}" data-i="${esc(mark.dataset.i)}">Show in the PDF</a>` : ""}${ref && ref.doi ? `<a href="https://doi.org/${esc(ref.doi)}" target="_blank" rel="noopener">doi:${esc(ref.doi)}</a>` : ""}</div>`;
	citeCard.hidden = false;
	const box = mark.getBoundingClientRect();
	const width = citeCard.offsetWidth;
	const height = citeCard.offsetHeight;
	citeCard.style.left = `${Math.max(8, Math.min(box.left - 12, window.innerWidth - width - 8))}px`;
	citeCard.style.top = `${box.bottom + 6 + height > window.innerHeight ? Math.max(8, box.top - height - 6) : box.bottom + 6}px`;
}
export function hideCiteCard(now = false) {
	clearTimeout(citeTimer);
	if (!citeCard) return;
	if (now) { citeCard.hidden = true; return; }
	citeTimer = setTimeout(() => { citeCard.hidden = true; }, 200);
}

export function clearTabs() {
	reportBox.classList.remove("compact");
	// The single frame comes back with what it last showed.
	if (state.tabs.length) frame.hidden = !frame.dataset.used;
	for (const tab of state.tabs) tab.frame.remove();
	state.tabs = [];
	state.activeTab = null;
	renderTabs();
}
export function renderTabs() {
	const bar = $("tabs");
	const on = state.tabs.length > 0;
	bar.hidden = !on;
	$("report-kind").hidden = on;
	$("report-name").hidden = on;
	if (!on) return;
	bar.innerHTML = state.tabs.map((tab) => `<span class="tab ${tab.id === state.activeTab ? "on" : ""}" data-tab="${esc(tab.id)}" title="${esc(tab.title)}" role="tab" aria-selected="${tab.id === state.activeTab}">${tab.badge ? `<span class="badge">${esc(tab.badge)}</span>` : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${tab.icon}</svg>`}<span class="t">${esc(tab.label)}</span>${tab.closable ? `<button type="button" class="x" data-close-tab="${esc(tab.id)}" title="Close" aria-label="Close">×</button>` : ""}</span>`).join("");
}
function ensureTab(spec) {
	let tab = state.tabs.find((entry) => entry.id === spec.id);
	if (!tab) {
		const view = document.createElement("iframe");
		view.className = "tabframe";
		view.title = spec.label;
		view.hidden = true;
		view.addEventListener("load", syncLayoutBar);
		view.addEventListener("load", () => stageKeyIn(view));
		reportBox.appendChild(view);
		tab = { ...spec, frame: view, url: "" };
		// Papers in letter order, reports after them.
		state.tabs.push(tab);
		state.tabs.sort((a, b) => (a.badge ? 0 : 1) - (b.badge ? 0 : 1) || String(a.badge || "").length - String(b.badge || "").length || String(a.badge || a.id).localeCompare(String(b.badge || b.id)));
	}
	return tab;
}
export function activateTab(id) {
	const tab = state.tabs.find((entry) => entry.id === id);
	if (!tab) return;
	if (!tab.url && tab.home) { tab.url = tab.home; tab.frame.src = viewerHref(tab.home); }
	// Browsers forget the scroll position of a hidden frame.
	const left = state.tabs.find((entry) => entry.id === state.activeTab);
	if (left && left !== tab && !left.frame.hidden) { try { left.spot = left.frame.contentWindow.plrViewer.place(); } catch { left.spot = null; } }
	const spot = left !== tab ? tab.spot : null;
	tab.spot = null;
	state.activeTab = id;
	for (const entry of state.tabs) entry.frame.hidden = entry.id !== id;
	if (spot) whenReady(() => tab.frame.contentWindow.plrViewer.goTo(spot));
	frame.hidden = true;
	$("report-empty").hidden = true;
	$("ticked").textContent = "";
	state.report = { url: tab.url, name: tab.label };
	renderTabs();
	syncPaperInfoButton();
	syncLayoutBar();
	if (!state.panelClosedByUser) shell.classList.remove("no-report");
}
/** The tab of a cited paper (created when missing), from the letters of
 * the conversation. */
export function paperTab(key) {
	const letters = paperLetters();
	const info = state.letterPapers && state.letterPapers.get(key);
	const ref = info && info.ref;
	const short = ref ? [authorsShort(ref.authors), ref.year].filter(Boolean).join(" ") || ref.title || key : key;
	// Keyed by the PDF's base, so a chosen paper's tab (opened up front) is reused.
	const base = info && baseOfPdfHref(info.pdf);
	return ensureTab({ id: `paper:${base || key}`, badge: letters.get(key) || "", label: short, title: ref ? `${short} · ${ref.title || ""}` : key, home: info && info.pdf ? withPagemode(info.pdf) : "", closable: false });
}
/** The papers a chat is over, for its tabs: the conversation's chosen set,
 * or -- before the first question sends it -- the chat's sources here. */
export function chatSeeds(view = state.dialog) {
	const chosen = seedBases(view);
	if (chosen.length || !view || view.step !== "ask" || !state.chat) return chosen;
	// The sources still belong to the conversation shown before.
	if (!state.keepChat && state.chatKey !== view.chatSession) return chosen;
	const pick = scopeOf(state.chat);
	return Array.isArray(pick.scope) && pick.bases.length >= 2 && pick.bases.length <= SEED_LETTERS_MAX ? pick.bases : [];
}
/** Opens the chosen papers' tabs once per choice (not over notes or a notebook). */
export function syncScopeTabs(view = state.dialog) {
	const seeds = chatSeeds(view);
	const key = seeds.join("\n");
	if (seeds.length && state.seedKey !== key && $("notes").hidden && $("nbpane").hidden) showScopeTabs(seeds);
	state.seedKey = key;
}
/** One tab per chosen paper, lettered A, B ... in the order given, the
 * first one shown: a chat, notes or a notebook over several papers. */
export function showScopeTabs(bases) {
	clearTabs();
	bases.forEach((base, i) => {
		const paper = chatLib().papers.find((entry) => entry.base === base);
		const short = paper ? [authorsShort(paper.authors), paper.year].filter(Boolean).join(" ") || paper.title || base : base;
		ensureTab({ id: `paper:${base}`, badge: letterOf(i), label: short, title: paper ? `${short} · ${paper.title || ""}` : base, home: withPagemode(`${BASE}/pdf/${encodeURIComponent(base)}.pdf`), closable: false });
	});
	if (!state.tabs.length) return;
	state.panelClosedByUser = false;
	activateTab(state.tabs[0].id);
	shell.classList.remove("no-report");
}
export function openPaperTab(key, href) {
	const tab = paperTab(key);
	const target = withPagemode(href);
	tab.url = target;
	tab.spot = null; // the cited passage, not the place it was left at
	// Shown first: a hidden frame cannot scroll to the passage.
	activateTab(tab.id);
	navigateFrame(tab.frame, target, true);
}
/** The chat's report url (older conversations: one per button). */
export function chatReportUrl(answers) {
	if (!answers) return "";
	if (answers.report) return answers.report.url;
	const old = answers.reports || {};
	return old.synthesis || old.summary || "";
}
/** The report as a tab; `reload` loads the same file anew (updated). */
export function openReportTab(url, reload = false) {
	const tab = ensureTab({ id: "report", label: "Report", title: "The report of this chat", icon: REPORT_ICON, closable: true });
	if (tab.url !== url || reload) { tab.frame.src = reload ? `${url}${url.includes("?") ? "&" : "?"}v=${Date.now()}` : url; tab.url = url; }
	activateTab(tab.id);
}
export function setPopup(on) {
	// On the results page the panel is only a window: closing it hides it.
	const listPage = document.querySelector(".chat").classList.contains("resultsview");
	reportBox.classList.toggle("popup", on);
	$("backdrop").hidden = !on;
	// Enlarged, the close button (or Esc) brings it back: no second button.
	$("btn-enlarge").hidden = on;
	if (!on && listPage) shell.classList.add("no-report");
	$("btn-close-panel").title = on && !listPage ? "Back beside the chat (Esc)" : "Hide the panel";
	if (on) shell.classList.remove("no-report");
}
/** The layout switch of the report shown (a paper report over several
 * papers offers one): a row under the panel head that stays in place
 * whatever the layout. Reads window.plrLayouts of the same-origin frame. */
export function shownFrame() {
	const tab = state.activeTab && state.tabs.find((entry) => entry.id === state.activeTab);
	return tab ? tab.frame : frame;
}
function syncLayoutBar() {
	const bar = $("layoutbar");
	let api = null;
	try { api = shownFrame().contentWindow.plrLayouts || null; } catch { api = null; }
	if (!api || !api.list || !api.list.length) { bar.hidden = true; bar.innerHTML = ""; return; }
	const now = api.current();
	bar.innerHTML = `<span class="lbl">${esc(api.label || "Layout")}</span>${api.list.map((entry) => `<button type="button" class="${entry.name === now ? "on" : ""}" data-set-layout="${esc(entry.name)}" title="${esc(entry.title)}" aria-label="${esc(entry.label)}">${entry.icon}</button>`).join("")}`;
	bar.hidden = false;
}
/** The handle at the right edge folds a library PDF away and back. A
 * folded PDF stays loaded in the panel (the notepad has no card to
 * click). Not shown while the panel is enlarged. */
const HANDLE_FOLD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z"/><path d="M14 3v4h4"/><path d="M10 11l2.5 2.5L10 16"/></svg>';
const HANDLE_SHOW = $("btn-show-panel").innerHTML;
export function syncPanelHandle() {
	const button = $("btn-show-panel");
	const folded = shell.classList.contains("no-report");
	button.hidden = !panelPaperBase() || reportBox.classList.contains("popup");
	if (button.classList.contains("open") === !folded) return;
	button.classList.toggle("open", !folded);
	button.innerHTML = folded ? HANDLE_SHOW : HANDLE_FOLD;
	const label = folded ? "Show the PDF again" : "Fold the PDF away";
	button.title = label;
	button.setAttribute("aria-label", label);
}
export function showPanelAgain() { state.panelClosedByUser = false; shell.classList.remove("no-report"); }
export function foldPanel() { state.panelClosedByUser = true; shell.classList.add("no-report"); }

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wirePanel() {
	$("thread").addEventListener("mouseover", (event) => { const mark = event.target.closest("a.cite"); if (mark) showCiteCard(mark); });
	$("thread").addEventListener("mouseout", (event) => { if (event.target.closest("a.cite")) hideCiteCard(); });
	$("thread").addEventListener("scroll", () => hideCiteCard(true), { passive: true });
	// The viewer loads ahead of the first PDF (not in the demo: a download).
	setTimeout(() => { if (!frame.getAttribute("src") && state.info && !isDemo()) frame.src = VIEWER; }, 800);
	/* Tabs: a chat over several papers opens each cited paper in its own
	   tab (letter as in the citation marks) and its reports beside them;
	   every tab keeps its own viewer, page and marks. Other views (search
	   reports, a chat on one PDF) use the single frame without tabs. */
	state.tabs = [];
	state.activeTab = null;
	$("tabs").addEventListener("click", (event) => {
		const close = event.target.closest("[data-close-tab]");
		if (close) {
			const tab = state.tabs.find((entry) => entry.id === close.dataset.closeTab);
			if (!tab) return;
			tab.frame.remove();
			state.tabs = state.tabs.filter((entry) => entry !== tab);
			if (!state.tabs.length) { clearTabs(); closePanel(); return; }
			if (state.activeTab === tab.id) activateTab(state.tabs[0].id); else renderTabs();
			return;
		}
		const tab = event.target.closest("[data-tab]");
		if (tab) activateTab(tab.dataset.tab);
	});
	$("btn-enlarge").addEventListener("click", () => setPopup(!reportBox.classList.contains("popup")));
	$("backdrop").addEventListener("click", () => setPopup(false));
	document.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") return;
		if (reportBox.classList.contains("popup")) { setPopup(false); return; }
		if ($("modal").open || document.querySelector("dialog[open]")) return;
		if (state.dialog && state.dialog.activeJob) { event.preventDefault(); post(`${BASE}/api/jobs/${encodeURIComponent(state.dialog.activeJob)}/cancel`).catch(() => {}); toast("Stopping the job ..."); }
	});
	$("layoutbar").addEventListener("click", (event) => {
		const button = event.target.closest("[data-set-layout]");
		if (!button) return;
		try { shownFrame().contentWindow.plrLayouts.set(button.dataset.setLayout); } catch { return; }
		syncLayoutBar();
	});
	frame.addEventListener("load", syncLayoutBar);
	frame.addEventListener("load", () => stageKeyIn(frame));
	$("btn-newtab").addEventListener("click", () => { if (state.report.url) window.open(viewerHref(state.report.url), "_blank"); });
	/** The file behind the panel (a diagram's SVG, not its viewer page), saved under its own name. */
	$("btn-download").addEventListener("click", () => {
		let url = state.report && state.report.url;
		if (!url) return;
		const viewer = /^\/static\/prisma\.html\?file=([^&#]+)/.exec(unbase(url));
		if (viewer) url = decodeURIComponent(viewer[1]);
		url = url.replace(/[?#].*$/, "");
		const link = document.createElement("a");
		link.href = url;
		link.download = decodeURIComponent(url.split("/").pop() || "report.html");
		document.body.appendChild(link);
		link.click();
		link.remove();
	});
	// Close on an enlarged panel beside a chat shrinks it back into the
	// split; the results page has no split, so there it hides the window.
	$("btn-close-panel").addEventListener("click", () => {
		const listPage = document.querySelector(".chat").classList.contains("resultsview");
		if (reportBox.classList.contains("popup") && !listPage) { setPopup(false); return; }
		setPopup(false);
		state.panelClosedByUser = true;
		shell.classList.add("no-report");
	});
	$("btn-show-panel").addEventListener("click", () => (shell.classList.contains("no-report") ? showPanelAgain() : foldPanel()));
	new MutationObserver(syncPanelHandle).observe(shell, { attributes: true, attributeFilter: ["class"] });
	new MutationObserver(syncPanelHandle).observe(reportBox, { attributes: true, attributeFilter: ["class"] });
	frame.addEventListener("load", () => {
		const update = () => { const n = tickedInReport().length; $("ticked").textContent = n ? `${n} ticked` : ""; };
		try { frame.contentDocument.addEventListener("change", update); } catch { /* same origin always */ }
		update();
	});
}

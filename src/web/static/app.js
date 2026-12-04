/* The chat page of the web interface. Plain JavaScript, no build step.
   The conversation itself lives on the server (src/web/dialog.ts); this
   script renders the dialog state, sends answers, shows job progress from
   the SSE stream, and hosts the report panel, the rail lists and the
   Settings dialog. Everything shown as a citation or a file name comes
   from the server's data unchanged. */
(() => {
	"use strict";
	const $ = (id) => document.getElementById(id);
	const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
	/** The interface's mount path: "" when it is served at the root (pi,
	 * npx), the page's folder when it lives below one (the browser demo).
	 * Every address the page builds starts with it; route checks read
	 * addresses without it (unbase). */
	const BASE = new URL(".", location.href).pathname.replace(/\/$/, "");
	const unbase = (url) => (BASE && typeof url === "string" && url.startsWith(`${BASE}/`) ? url.slice(BASE.length) : url);

	/** pi.dev's three-colour logo is shown inside pi only once its use is
	 * confirmed with pi.dev (press kit names no terms); until then the plain
	 * Greek pi stands everywhere. */
	const PI_DEV_MARK_ALLOWED = false;

	const state = {
		paperHist: new Map(),
		dialog: null,
		/** Progress lines per job id (from the SSE stream). */
		lines: new Map(),
		/** Job ids whose log the user opened (survives the frequent re-renders). */
		workingOpen: new Set(),
		job: null,
		info: null,
		report: { url: null, name: null },
		panelClosedByUser: false,
		renderedKey: "",
		/** Stage whose rail block was opened last by the dialog (not by the user). */
		lastStage: null,
		/** Result lists by run name: rows from GET /api/runs/cards, the
		 * reader's filters, sort, ticks and panel state (browser memory only). */
		results: new Map(),
		/** The download window: whether to store a typed Unpaywall address, and the
		 * finished-download message the user already closed. */
		modal: { save: false, dismissed: 0, reloaded: 0, blocks: false },
	};

	/* ---------------- HTTP ---------------- */
	async function api(method, path, body) {
		const response = await fetch(path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
		let data = null;
		try { data = await response.json(); } catch { /* empty body */ }
		if (!response.ok) {
			const error = new Error((data && data.error) || `${response.status} ${response.statusText}`);
			error.status = response.status;
			throw error;
		}
		return data;
	}
	const get = (path) => api("GET", path);
	const post = (path, body) => api("POST", path, body || {});

	function toast(text) {
		const el = $("toast");
		el.textContent = text;
		el.hidden = false;
		clearTimeout(toast.timer);
		toast.timer = setTimeout(() => { el.hidden = true; }, 3200);
	}

	/* ---------------- inline markup ---------------- */
	/** Plain text with **bold** and `code` only; everything else escaped. */
	function markup(text) {
		return esc(text)
			.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
			.replace(/`([^`]+)`/g, "<code>$1</code>")
			.replace(/(https?:\/\/[^\s<]+)/g, (url) => `<a href="${url}" target="_blank" rel="noopener">${url}</a>`);
	}

	const ICON_DOC = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M6 2.8h8l4 4v14.4H6z"/><path d="M14 2.8v4h4"/><path d="M8.5 12h7M8.5 15.5h7M8.5 19h4" stroke-linecap="round"/></svg>';
	const ICON_FOLDER_BIG = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3 6.5h6l2 2h10v10H3z"/></svg>';
	const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
	const ICON_FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3 6.5h6l2 2h10v10H3z"/></svg>';
	const ICON_PENCIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l1-4L16.5 4.5a1.8 1.8 0 0 1 2.5 0l.5.5a1.8 1.8 0 0 1 0 2.5L8 19z"/><path d="M14.5 6.5l3 3"/></svg>';

	/* ---------------- rendering the conversation ---------------- */
	function lineHtml(line) {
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
	function editorHtml(message) {
		if (!message.editor) return "";
		const disabled = Boolean(message.spent);
		return `<div class="blocks">${message.editor.map((line, index) => `${index ? '<div class="and">and</div>' : ""}${blockRowHtml(line, disabled)}`).join("")}<button type="button" class="ed addblock" data-ed="addblock">+ Add block</button></div>`;
	}
	/** Edits inside a block editor change the page only; the rows are read
	 * when a chip is clicked (collect). */
	function editBlocks(event) {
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
	function blockLines(node) {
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
	const SEED_LETTERS_MAX = 8;
	const letterOf = (n) => (n < 26 ? String.fromCharCode(65 + n) : `${String.fromCharCode(65 + Math.floor(n / 26) - 1)}${String.fromCharCode(65 + (n % 26))}`);
	/** The library base name in a served PDF link ("/pdf/<base>.pdf#page=3"). */
	function baseOfPdfHref(href) {
		const match = href ? /\/pdf\/([^?#/]+?)\.pdf(?:[?#]|$)/i.exec(href) : null;
		if (!match) return "";
		try { return decodeURIComponent(match[1]); } catch { return match[1]; }
	}
	/** The chosen papers that are lettered (and tabbed) up front: a set of 2..8. */
	function seedBases(view = state.dialog) {
		const scope = view && view.answers && view.answers.scope;
		return Array.isArray(scope) && scope.length >= 2 && scope.length <= SEED_LETTERS_MAX ? scope : [];
	}
	function paperLetters(view = state.dialog) {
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

	function authorsShort(authors) {
		if (!authors || !authors.length) return "";
		const first = String(authors[0]).split(/\s+/).pop();
		return authors.length > 2 ? `${first} et al.` : authors.length === 2 ? `${first} and ${String(authors[1]).split(/\s+/).pop()}` : first;
	}

	/** A chat on one PDF shows that PDF on the right (reopened from History);
	 * any other conversation closes the panel. */
	function showConversationPdf() {
		if (onePdfChat()) {
			state.panelClosedByUser = false;
			showPdf(`${BASE}/pdf/${encodeURIComponent(state.dialog.answers.scope[0])}.pdf`, true);
		} else if (chatSeeds().length && state.tabs.length) showPanelAgain(); // its papers' tabs (render opened them)
		else closePanel();
	}
	/** Closes the panel and forgets what it showed: the title bar above the
	 * chat and the right-edge handle follow the panel's PDF, so a hidden PDF
	 * of the last conversation must not linger (folding keeps it). */
	function closePanel() {
		setPopup(false);
		shell.classList.add("no-report");
		state.report = { url: null, name: null };
		state.seedKey = ""; // a chat's paper tabs open again on the next render
		syncPaperInfoButton();
	}
	/** The open conversation is a chat on ONE PDF (from the library, or dropped). */
	/** The open chat is about exactly this paper: a one-PDF chat, or a
	 * library chat narrowed to it (the row's report button starts one). */
	function chatIsAbout(base, dialog = state.dialog) {
		const scope = dialog && dialog.answers ? dialog.answers.scope : null;
		return Array.isArray(scope) && scope.length === 1 && scope[0] === base;
	}
	function onePdfChat(dialog = state.dialog) {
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
	const ASK_ICON = {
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
	const ASK_ROW = {
		paper: "The chat's PDFs only, cited by page",
		library: "The other PDFs of your library, cited by page",
		memory: "No sources. May be wrong",
		web: "Via your search engine. The question leaves this machine",
	};
	const ASK_WAIT = { paper: "retrieving passages", library: "searching your library", memory: "writing the answer", web: "asking your search engine" };
	/** The title of a source; the chat's own papers are named by their number. */
	function askTitle(source, scope) {
		if (source === "library") return "From your library";
		if (source === "memory") return "From model memory";
		if (source === "web") return "From the web";
		if (scope === "library") return "From your library";
		if (scope === "none") return "From the chosen papers";
		return Array.isArray(scope) && scope.length > 1 ? `From these ${scope.length} papers` : "From this paper";
	}
	/** The sources a chat offers: no "rest of the library" over the whole library. */
	function askSources(scope) {
		return scope === "library" ? ["paper", "memory", "web"] : ["paper", "library", "memory", "web"];
	}
	/** The papers the next question goes to: the ticks of a chat over several
	 * papers ("none" while nothing is chosen), else the chat's own scope. */
	function askScope() {
		if (state.chatMenu) {
			const pick = chatScope();
			return pick.chosen ? pick.scope : "none";
		}
		return state.dialog && state.dialog.answers ? state.dialog.answers.scope : null;
	}
	function currentAskSource() {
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

	/* ---------------- result cards ---------------- */

	const ACCESS_LABEL = { free: "full text free", abstract_only: "abstract only", restricted: "restricted", unknown: "unknown" };
	const ICON_FILTER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg>';
	const ICON_PLUS_MINI = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>';
	const ICON_CITES = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M9 7h8v8"/></svg>';
	const ICON_CITED = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 7 7 17M15 17H7V9"/></svg>';
	const ICON_RELOAD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/></svg>';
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
	const REPORT_ACTIONS = [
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

	function mountResults() {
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
	function confirmBox(title, text, okLabel) {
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
	function inputBox(title, value, okLabel) {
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
	function askBox({ title, text = "", radios = [], buttons }) {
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

	function resultsHtml(name) {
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

	function redrawResults(name) {
		document.querySelectorAll(`.msg.results[data-run="${CSS.escape(name)}"]`).forEach((node) => { node.innerHTML = resultsHtml(name); });
	}

	/** "Snowball from n ticked": citation searching from the ticked papers. */
	function snowballButton(entry, busy) {
		const n = entry.ticked.size;
		return `<button type="button" class="ibtn" data-act="snowball" ${n && !busy ? "" : "disabled"} title="${n ? `Snowball from the ${n} ticked paper${n === 1 ? "" : "s"}: add` : "Tick papers to add"} the papers they cite and the papers citing them to this list (OpenAlex); new finds must fit your keywords">${addIcon("snowball")}Snowball</button>`;
	}
	/** Ticks of the newest result list on the page (the pick step reads them). */
	function tickedInResults() {
		const nodes = document.querySelectorAll(".msg.results[data-run]");
		const last = nodes[nodes.length - 1];
		if (!last) return [];
		return [...resultsEntry(last.dataset.run).ticked];
	}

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

	/* ---------------- the window over the list ---------------- */

	const ICON_FOLDER_SMALL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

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
	function renderModal(view, resultsView) {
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
	function workingHtml(message) {
		const lines = state.lines.get(message.job) || [];
		const running = message.jobState === "running";
		const open = state.workingOpen.has(message.job);
		return `<details class="working" data-job="${esc(message.job)}" ${open ? "open" : ""}><summary title="Show what is happening"><span class="dot ${running ? "busy" : message.jobState === "done" ? "" : "bad"}"></span><span class="wstatus">${esc(workingStatus(message))}</span>${running ? '<button type="button" class="stop-job" title="Stop the job (Esc)">Stop</button>' : ""}</summary><pre>${lines.slice(-200).map(lineHtml).join("") || '<span class="dim">waiting for the first progress line ...</span>'}</pre></details>`;
	}

	function messageHtml(message) {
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
	function placeholderFor(step) {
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
	function showLoading() {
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

	function render() {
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
	let entryKey = "";
	let entryDismissed = ""; // the question whose examples the user waved off
	function stopEntryTyping() {
		if (entryTimer) clearTimeout(entryTimer);
		entryTimer = null;
		entryKey = "";
	}
	/** A click or a key in the box ends the examples for this question: the
	 * placeholder stays empty. (Bound to pointer and keys, not to focus: the
	 * page focuses the box itself after every step.) */
	function dismissEntryTyping() {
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
	function syncPickHint() {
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
	function flashPick(kind) {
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
	/* The model's wording of the examples (POST /api/chat/examples, checked
	   by code on the server), per chosen set; the templates show until it
	   arrives, and stay when it fails. */
	state.modelExamples = new Map();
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
	let entryArgs = null;
	function entryTyping(step, messageId) {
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
	const RAIL_SUBS = ["hist-1", "rail-library", "hist-2"];
	function railMemory() {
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
	// Opening or closing a job's log is remembered per job ("toggle" does not bubble).
	document.addEventListener("toggle", (event) => {
		const node = event.target;
		if (node instanceof HTMLDetailsElement && (RAIL_SUBS.includes(node.id) || node.classList.contains("lfolder"))) { rememberRail(); return; }
		if (!(node instanceof HTMLDetailsElement) || !node.classList.contains("working")) return;
		if (node.open) state.workingOpen.add(node.dataset.job); else state.workingOpen.delete(node.dataset.job);
	}, true);

	/** Update only the progress lines of a working bubble (cheap, frequent). */
	function renderWorking(jobId) {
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
	function tickedInReport() {
		try {
			const doc = $("frame").contentDocument;
			if (!doc || !state.report.url || !/\/files\/lit-search\//.test(state.report.url)) return [];
			return Array.from(doc.querySelectorAll("input.pick:checked")).map((box) => box.dataset.id).filter(Boolean);
		} catch {
			return [];
		}
	}

	function currentQuestion() {
		const nodes = Array.from(document.querySelectorAll(".msg.assistant[data-step]:not(.spent)"));
		return nodes[nodes.length - 1] || null;
	}

	function collect(node) {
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

	async function answer(body) {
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

	/* ---------------- the "+" menu of the request box ---------------- */
	// The choices the terminal wizard offers, made before the search: kept
	// on the page until Search; pills under the box show what is set.
	const PER_SOURCE_DEFAULT = 30;
	const PER_SOURCE_MAX = 50;
	const freshFacet = () => ({ rows: null, on: new Set(), key: null, loading: false, open: false, error: "" });
	const freshOptions = () => ({ syn: { lines: null, key: null, loading: false, error: "", open: true }, synonyms: false, code: false, period: "10y", perSource: PER_SOURCE_DEFAULT, minCites: null, journals: { ...freshFacet(), picked: new Map() }, authors: { ...freshFacet(), matches: [], picked: new Map(), lookup: "", scope: "query", first: false } });
	state.options = freshOptions();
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
	const optionIcon = (key) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${OPTION_ICON[key]}</svg>`;
	const PERIOD_TEXT = { "5y": "last 5 years", "10y": "last 10 years", "20y": "last 20 years", all: "all years" };

	function periodYearFrom(preset) {
		const years = { "5y": 5, "10y": 10, "20y": 20 }[preset];
		return years ? new Date().getFullYear() - (years - 1) : undefined;
	}
	function setCount(o) {
		return [o.synonyms, o.code, o.perSource !== PER_SOURCE_DEFAULT, o.minCites !== null, journalCount(o) > 0, authorCount(o) > 0].filter(Boolean).length;
	}
	/** Ticked journals: picked by "@" name plus ticked in the list. */
	function pickedJournals(o) {
		const rows = (o.journals.rows || []).filter((row) => o.journals.on.has(row.id) && !o.journals.picked.has(row.id));
		return [...o.journals.picked.values(), ...rows];
	}
	function journalCount(o) {
		return pickedJournals(o).length;
	}
	/** Ticked authors: found by name plus ticked in the list. */
	function authorCount(o) {
		return pickedAuthors(o).length;
	}
	/** "Works by A and B" for a search of picked authors without a request
	 * (dialog.ts authorsOnlyLabel), "" otherwise. */
	function authorsOnlyAnswers(a) {
		if ((a.topic || "").trim() || a.authorScope !== "all" || !Array.isArray(a.pickedAuthors) || !a.pickedAuthors.length) return "";
		const names = a.pickedAuthors.map((author) => author.name);
		return `Works by ${names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`}${a.authorPosition === "first" ? " as first author" : ""}`;
	}
	/** The ticked authors as OpenAlex matches (id + name), name finds first. */
	function pickedAuthors(o) {
		const rows = (o.authors.rows || []).filter((row) => o.authors.on.has(row.id) && !o.authors.picked.has(row.id));
		return [...o.authors.picked.values(), ...rows.map((row) => ({ id: row.id, name: row.name, hint: "", works: row.works }))];
	}
	/** The "+" options as the last search used them (dialog answers). */
	function optionsFromAnswers(a, text) {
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
	function menuOpen() { return !$("plus-menu").hidden; }
	function setMenu(show) {
		$("plus-menu").hidden = !show;
		$("btn-plus").setAttribute("aria-expanded", show ? "true" : "false");
		if (show) $("plus-menu").innerHTML = state.chatMenu ? chatMenuHtml() : menuHtml();
	}
	/** Pills and the badge; the menu itself only when asked (a rebuild
	 * while typing in it would drop the focus). */
	function renderOptions(withMenu) {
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
	const authorPlaces = new Map();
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
	function optionsPayload() {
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
	let lookupTimer = null;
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

	/* ---------------- "@" author and journal mentions in the request box ---------------- */
	// Typing "@" plus a name in the request box opens a list of OpenAlex
	// authors and journals under the box. A pick removes "@name" from the
	// text and ticks the author or journal exactly as the "+" menu does
	// (same picked set, same pill), so the box keeps only the request. An
	// author row carries an "i" for the author window. A name typed without
	// a pick is resolved on Search: one match (or one exact name) is taken,
	// several open the list.
	const mention = { open: false, token: null, matches: [], active: 0, loading: false, timer: null, seq: 0, note: "" };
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
	function closeMention() {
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
	/** On Search: resolve "@name" left in the text. Returns true when the
	 * text is clean (nothing to resolve or all resolved). A name with
	 * several matches opens the list; with none, a two-word name followed
	 * by request words is tried as name + request. */
	async function resolveMentions() {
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

	/* ---------------- the "+" menu of the paper chat ---------------- */
	// Which PDFs the question or report covers and whether Send writes a
	// report instead of answering in the chat. The sources are ticked in the
	// library of the rail or in this menu (the same ticks): folders (with
	// their subfolders) and single papers together, or the whole library as
	// its own choice. Nothing is chosen at first; Send then asks. One pill
	// under the box names the sources.
	const freshChat = () => ({ whole: false, folders: new Set(), papers: new Set(), open: "", find: "", label: "" });
	state.chat = freshChat();
	// The rail's ticks: a selection of its own, used only through the menu
	// of the counter next to "Library" (kept until cleared, not stored).
	state.sel = freshChat();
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
	const REPORT_ICON = '<path d="M6 3h9l5 5v13H6z"/><path d="M14 3v6h6M9 13h6M9 17h6"/>';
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
	function reportPartsBox({ write = false } = {}) {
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
	async function buildReport() {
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
	const isInside = (path, parent) => path.startsWith(parent + "/") || path.startsWith(parent + "\\");
	function chatLib() {
		return state.lib && Array.isArray(state.lib.papers) ? state.lib : { papers: [], dirs: [], store: "" };
	}
	async function loadChatLib() {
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
	function paperShort(base) {
		const paper = chatLib().papers.find((entry) => entry.base === base);
		if (!paper) return base;
		const lead = [authorsShort(paper.authors), paper.year].filter(Boolean).join(" ");
		return lead || paper.title || base;
	}
	/** The sources as the dialog takes them, with the pill's name: the
	 * papers under the ticked folders plus the ticked papers, or the whole
	 * library. chosen is false while nothing is ticked. */
	function chatScope() {
		return scopeOf(state.chat);
	}
	function scopeOf(c) {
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
	function chatFromAnswers(answers) {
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
	function chatQuestion(fallback) {
		const pick = chatScope();
		if (!pick.chosen) return fallback;
		if (pick.single) return `What would you like to know about “${paperShort(pick.single)}”?`;
		if (pick.scope === "library") return `What would you like to know about your library (${pdfCount(pick.count)})?`;
		return `What would you like to know about these ${pdfCount(pick.count)}?`;
	}
	/** Ticks changed (rail or menu): pill, badge, the question, the rail's boxes. */
	function chatTicksChanged() {
		state.chat.label = "";
		if (state.chatMenu) renderOptions(menuOpen());
		syncLibraryTicks();
		const question = document.querySelector(".chat.entry #thread .msg.assistant p");
		if (question && state.chatMenu) question.textContent = chatQuestion(state.chatEntryText || question.textContent);
		if (question && entryArgs && entryKey) entryTyping(...entryArgs);
	}
	const pdfCount = (n) => `${n} PDF${n === 1 ? "" : "s"}`;
	/** The button under the box: where the next questions are answered from. */
	function askPillHtml() {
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

	function chatPillsHtml() {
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
	function chatMenuHtml() {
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
	function chatPapersHtml() {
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
	function chatBadge() {
		return chatScope().chosen ? 1 : 0;
	}
	/** Send always answers in the chat (the report has its own button). */
	function chatSendLabel() {
		if (state.chatMenu) $("btn-send").textContent = "Send";
	}
	function chatMenuClick(event) {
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
	function chatMenuChange(event) {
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
	async function revealInLibrary(bases) {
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
	async function addPdfs() {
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
	function renderDrop(view, dropMode) {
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
	function setQuote(text) {
		state.quote = text || "";
		$("quote").hidden = !state.quote;
		$("quote-text").textContent = state.quote;
	}
	const quoted = (text) => (state.quote && text && !text.startsWith("?") ? `\u201c${state.quote}\u201d ${text}` : text);
	$("quote-drop").addEventListener("click", () => { setQuote(""); $("input").focus(); });
	// A long or multi-line text pasted into a paper chat's box becomes the
	// quote card too (the box has one line); short pastes stay in the box.
	const QUOTE_PASTE_MIN = 200;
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

	/* ---------------- report panel ---------------- */
	const shell = $("shell"), frame = $("frame"), reportBox = $("report");
	function showReport(url, name) {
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
	function showPdf(rawHref, fresh = false) {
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
	function hideCiteCard(now = false) {
		clearTimeout(citeTimer);
		if (!citeCard) return;
		if (now) { citeCard.hidden = true; return; }
		citeTimer = setTimeout(() => { citeCard.hidden = true; }, 200);
	}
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
	function clearTabs() {
		reportBox.classList.remove("compact");
		// The single frame comes back with what it last showed.
		if (state.tabs.length) frame.hidden = !frame.dataset.used;
		for (const tab of state.tabs) tab.frame.remove();
		state.tabs = [];
		state.activeTab = null;
		renderTabs();
	}
	function renderTabs() {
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
	function activateTab(id) {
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
	function paperTab(key) {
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
	function chatSeeds(view = state.dialog) {
		const chosen = seedBases(view);
		if (chosen.length || !view || view.step !== "ask" || !state.chat) return chosen;
		// The sources still belong to the conversation shown before.
		if (!state.keepChat && state.chatKey !== view.chatSession) return chosen;
		const pick = scopeOf(state.chat);
		return Array.isArray(pick.scope) && pick.bases.length >= 2 && pick.bases.length <= SEED_LETTERS_MAX ? pick.bases : [];
	}
	/** Opens the chosen papers' tabs once per choice (not over notes or a notebook). */
	function syncScopeTabs(view = state.dialog) {
		const seeds = chatSeeds(view);
		const key = seeds.join("\n");
		if (seeds.length && state.seedKey !== key && $("notes").hidden && $("nbpane").hidden) showScopeTabs(seeds);
		state.seedKey = key;
	}
	/** One tab per chosen paper, lettered A, B ... in the order given, the
	 * first one shown: a chat, notes or a notebook over several papers. */
	function showScopeTabs(bases) {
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
	function openPaperTab(key, href) {
		const tab = paperTab(key);
		const target = withPagemode(href);
		tab.url = target;
		tab.spot = null; // the cited passage, not the place it was left at
		// Shown first: a hidden frame cannot scroll to the passage.
		activateTab(tab.id);
		navigateFrame(tab.frame, target, true);
	}
	/** The chat's report url (older conversations: one per button). */
	function chatReportUrl(answers) {
		if (!answers) return "";
		if (answers.report) return answers.report.url;
		const old = answers.reports || {};
		return old.synthesis || old.summary || "";
	}
	/** The report as a tab; `reload` loads the same file anew (updated). */
	function openReportTab(url, reload = false) {
		const tab = ensureTab({ id: "report", label: "Report", title: "The report of this chat", icon: REPORT_ICON, closable: true });
		if (tab.url !== url || reload) { tab.frame.src = reload ? `${url}${url.includes("?") ? "&" : "?"}v=${Date.now()}` : url; tab.url = url; }
		activateTab(tab.id);
	}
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
	function setPopup(on) {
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
	$("btn-enlarge").addEventListener("click", () => setPopup(!reportBox.classList.contains("popup")));
	$("backdrop").addEventListener("click", () => setPopup(false));
	document.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") return;
		if (reportBox.classList.contains("popup")) { setPopup(false); return; }
		if ($("modal").open || document.querySelector("dialog[open]")) return;
		if (state.dialog && state.dialog.activeJob) { event.preventDefault(); post(`${BASE}/api/jobs/${encodeURIComponent(state.dialog.activeJob)}/cancel`).catch(() => {}); toast("Stopping the job ..."); }
	});
	/** The layout switch of the report shown (a paper report over several
	 * papers offers one): a row under the panel head that stays in place
	 * whatever the layout. Reads window.plrLayouts of the same-origin frame. */
	function shownFrame() {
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
	/** The handle at the right edge folds a library PDF away and back. A
	 * folded PDF stays loaded in the panel (the notepad has no card to
	 * click). Not shown while the panel is enlarged. */
	const HANDLE_FOLD = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V7z"/><path d="M14 3v4h4"/><path d="M10 11l2.5 2.5L10 16"/></svg>';
	const HANDLE_SHOW = $("btn-show-panel").innerHTML;
	function syncPanelHandle() {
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
	function showPanelAgain() { state.panelClosedByUser = false; shell.classList.remove("no-report"); }
	function foldPanel() { state.panelClosedByUser = true; shell.classList.add("no-report"); }
	$("btn-show-panel").addEventListener("click", () => (shell.classList.contains("no-report") ? showPanelAgain() : foldPanel()));
	new MutationObserver(syncPanelHandle).observe(shell, { attributes: true, attributeFilter: ["class"] });
	new MutationObserver(syncPanelHandle).observe(reportBox, { attributes: true, attributeFilter: ["class"] });
	frame.addEventListener("load", () => {
		const update = () => { const n = tickedInReport().length; $("ticked").textContent = n ? `${n} ticked` : ""; };
		try { frame.contentDocument.addEventListener("change", update); } catch { /* same origin always */ }
		update();
	});

	/* ---------------- rail ---------------- */
	async function loadState() {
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
	const THINKING_LEVELS = ["off", "low", "medium", "high"];
	const thinkMenu = document.createElement("div");
	thinkMenu.className = "exportmenu thinkmenu";
	thinkMenu.setAttribute("role", "menu");
	thinkMenu.hidden = true;
	document.body.appendChild(thinkMenu);
	const thinkMenuOpen = () => !thinkMenu.hidden;
	function closeThinkMenu() {
		thinkMenu.hidden = true;
		const pick = $("status").querySelector("[data-thinking]");
		if (pick) pick.setAttribute("aria-expanded", "false");
	}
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
	const historyOpen = () => $("hist-1").open || $("hist-2").open;

	/** Pen: write a note; pen on a page: the paper has a note. */
	const ICON_NB = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z"/><path d="M14 3v5h5"/><path d="M10 12.5l-2 2 2 2M14 12.5l2 2-2 2"/></svg>';
	const ICON_NOTE_DOC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M13 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21H11"/><path d="M13 3l5 5v2"/><path d="M8.5 9h4M8.5 12.5h4"/><path d="M14 21h2.5l5-5-2.5-2.5-5 5z"/></svg>';
	const REPORT_ROW_TITLE = { write: "AI paper report: the AI model writes a report on this paper", open: "AI paper report: open this paper's report (a new one: Report button in its chat)" };
	const ICON_INFO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/></svg>';
	const ICON_REVEAL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-8 8M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';
	/** The library as folders: each source folder with its subfolders (the
	 * user's own structure), papers inside. */
	/** The library's folder tree: each source folder with its subfolders,
	 * papers in the folder that holds them. Shared by the rail and the chat
	 * menu. */
	/** The path separator a folder path uses (Windows paths carry "\\"). */
	const sep = (path) => (path.includes("\\") && !path.includes("/") ? "\\" : "/");
	function libraryTree(papers, dirs, store, copies = []) {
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
	function papersUnder(node) {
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
	const lastPart = (path) => path.split(/[\\/]/).filter(Boolean).pop() || path;
	/** PDF folders that no longer exist and were not found again next to
	 * their old place (renamed elsewhere, moved, a drive not mounted):
	 * listed so the user can point at the new place or remove them. */
	function missingFoldersHtml(paths) {
		return paths.map((path) => `<div class="lmissing" title="${esc(path)} -- not found. Renamed or moved? Locate it, or remove it from the library."><span class="lname">${esc(lastPart(path))}</span><span class="cnt">not found</span><button type="button" class="reveal" data-relocate="${esc(path)}" title="Locate: choose the folder's new place" aria-label="Locate the folder">${ICON_FOLDER_SMALL}</button><button type="button" class="reveal" data-unlink="${esc(path)}" title="Remove from the library" aria-label="Remove from the library">${ICON_TRASH}</button></div>`).join("");
	}
	async function loadLibrary() {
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
	async function refreshIndexMarks() {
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
	function focusLibrary() {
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
	$("lib-find").addEventListener("input", filterLibrary);
	$("lib-find").addEventListener("keydown", (event) => { if (event.key === "Escape") { $("lib-find").value = ""; filterLibrary(); } });

	/* ---------------- paper info window ---------------- */
	const ACCESS_TEXT = { free: "Full text free", abstract_only: "Abstract only", restricted: "Restricted", unknown: "Unknown" };
	/** About one library paper: the local record, and from OpenAlex its
	 * citations (total and per year), journal, access and abstract. */
	async function showPaperInfo(base) {
		let box = document.getElementById("paperinfo");
		if (!box) {
			box = document.createElement("dialog");
			box.id = "paperinfo";
			box.className = "modal paperinfo";
			document.body.appendChild(box);
			box.addEventListener("click", (event) => {
				if (event.target === box || event.target.closest("[data-close-info]")) { box.close(); return; }
				const reveal = event.target.closest("[data-reveal-path]");
				if (reveal) post(BASE + "/api/reveal", { path: reveal.dataset.revealPath }).then((r) => toast(`Opened ${r.opened} in the file manager.`)).catch((error) => toast(error.message));
			});
		}
		box.innerHTML = '<p class="wait"><span class="dot busy"></span>Loading ...</p>';
		if (!box.open) box.showModal();
		let data;
		try { data = await get(`${BASE}/api/paper?base=${encodeURIComponent(base)}`); } catch (error) { box.innerHTML = `<h3>About this paper</h3><p>${esc(error.message)}</p><div class="modal-actions"><button type="button" class="primary" data-close-info>Close</button></div>`; return; }
		const p = data.paper;
		const oa = data.openalex;
		const indexed = p.index && (!data.embeddingModel || p.index.model === data.embeddingModel);
		const rows = [];
		const row = (name, value) => { if (value) rows.push(`<tr><th>${name}</th><td>${value}</td></tr>`); };
		row("Authors", esc((p.authors || []).join("; ")));
		row("Year", esc(p.year || ""));
		row("Journal", oa && oa.venue ? esc(oa.venue) : "");
		row("Type", oa && oa.work_type ? esc(oa.work_type.replace(/-/g, " ")) : "");
		row("DOI", p.doi ? `<a href="https://doi.org/${esc(p.doi)}" target="_blank" rel="noopener">${esc(p.doi)}</a>` : "");
		row("arXiv", p.arxiv_id ? `<a href="https://arxiv.org/abs/${esc(p.arxiv_id)}" target="_blank" rel="noopener">${esc(p.arxiv_id)}</a>` : "");
		if (oa && oa.cited_by !== null) {
			const years = (oa.cited_by_year || []).slice(0, 8).reverse();
			const top = Math.max(1, ...years.map((entry) => entry.count));
			const bars = years.length ? `<span class="cbars" title="Citations per year">${years.map((entry) => `<span class="cbar" title="${entry.year}: ${entry.count}"><i style="height:${Math.round((100 * entry.count) / top)}%"></i><small>${String(entry.year).slice(2)}</small></span>`).join("")}</span>` : "";
			row("Citations", `<b>${oa.cited_by}</b> <span class="muted" title="Counted by OpenAlex">as of ${esc(new Date(data.checked).toLocaleDateString())}</span>${bars}`);
		} else if (data.error) row("Citations", `<span class="muted" title="${esc(data.error)}">OpenAlex could not be reached</span>`);
		else if (!p.doi && !p.arxiv_id) row("Citations", '<span class="muted" title="Citations are looked up by DOI">no DOI known</span>');
		row("Access", oa ? esc(ACCESS_TEXT[oa.access.level] || oa.access.level) + (oa.access.oa_status ? ` <span class="muted">(${esc(oa.access.oa_status)})</span>` : "") : "");
		row("Keywords", (p.keywords || []).length ? esc(p.keywords.join("; ")) : "");
		row("Index", indexed ? `${p.index.chunks} passages` : "not indexed yet");
		row("File", `<span class="path">${esc(p.file)}</span> <button type="button" class="icon" data-reveal-path="${esc(p.dir)}" title="Show in the file manager" aria-label="Show in the file manager">${ICON_REVEAL}</button>`);
		box.innerHTML = `<h3>${esc(p.title || p.base)}</h3><table class="infotable">${rows.join("")}</table>${oa && oa.abstract ? `<details class="abstract"><summary>Abstract</summary><p>${esc(oa.abstract)}</p></details>` : ""}<div class="modal-actions"><button type="button" class="primary" data-close-info>Close</button></div>`;
	}
	/** The author window: OpenAlex record (works, citations, h-index,
	 * citations per year, topics) and the place of work -- the current
	 * ORCID employment when the record links an ORCID iD, else OpenAlex's
	 * last known institution (derived from the newest papers). */
	async function showAuthorInfo(query) {
		let box = document.getElementById("authorinfo");
		if (!box) {
			box = document.createElement("dialog");
			box.id = "authorinfo";
			box.className = "modal paperinfo";
			document.body.appendChild(box);
			box.addEventListener("click", (event) => {
				if (event.target === box || event.target.closest("[data-close-info]")) box.close();
			});
		}
		box.innerHTML = `<h3>${esc(query.name)}</h3><p class="wait"><span class="dot busy"></span>Loading ...</p>`;
		if (!box.open) box.showModal();
		const params = new URLSearchParams(query.id ? { id: query.id } : { doi: query.doi, name: query.name });
		let data;
		try { data = await get(`${BASE}/api/author?${params}`); } catch (error) { box.innerHTML = `<h3>${esc(query.name)}</h3><p>${esc(error.message)}</p><div class="modal-actions"><button type="button" class="primary" data-close-info>Close</button></div>`; return; }
		const a = data.author;
		const rows = [];
		const row = (label, value) => { if (value) rows.push(`<tr><th>${label}</th><td>${value}</td></tr>`); };
		const job = (data.employments || [])[0];
		if (job) {
			row("Works at", `${esc(job.organization)}${job.role ? `<br><span class="muted">${esc(job.role)}</span>` : ""}${job.since ? ` <span class="muted">since ${job.since}</span>` : ""} <span class="muted" title="${data.orcidVia === "paper" ? "From the researcher's own ORCID record, found through this paper: the record lists it among its own works" : "From the researcher's own ORCID record"}">(ORCID)</span>`);
		} else if (a.last_known.length) {
			row("Works at", `${a.last_known.map((i) => esc(i.name)).join("; ")} <span class="muted" title="OpenAlex derives this from the affiliations in the newest papers">(per OpenAlex)</span>`);
		}
		// OpenAlex places beside the ORCID employment stay visible: a second
		// affiliation on recent papers (guest stay, joint post) is real too.
		const also = job ? a.last_known.filter((i) => i.name !== job.organization) : [];
		if (also.length) row("Also", `${also.map((i) => esc(i.name)).join("; ")} <span class="muted" title="OpenAlex derives this from the affiliations in the newest papers">(per OpenAlex)</span>`);
		if (a.id && job) {
			authorPlaces.set(a.id, job.organization);
			if (menuOpen()) for (const el of document.querySelectorAll(`#plus-menu [data-author-id="${CSS.escape(a.id)}"] + small`)) {
				// List rows end in "n papers"; name finds show the place alone.
				const facetRow = el.closest("label")?.querySelector("[data-pick]");
				el.textContent = facetRow ? `${job.organization} · ${el.textContent.split(" · ").pop()}` : job.organization;
				el.title = job.organization;
			}
		}
		const past = a.affiliations.filter((entry) => !(job && entry.name === job.organization) && !a.last_known.some((i) => i.name === entry.name));
		if (past.length) row("Earlier", past.slice(0, 3).map((entry) => `${esc(entry.name)}${entry.years.length ? ` <span class="muted">${entry.years[entry.years.length - 1]}${entry.years[0] !== entry.years[entry.years.length - 1] ? `–${entry.years[0]}` : ""}</span>` : ""}`).join("<br>"));
		row("Works", a.works !== null ? String(a.works) : "");
		if (a.cited_by !== null) {
			const years = (a.cited_by_year || []).slice(0, 8).reverse();
			const top = Math.max(1, ...years.map((entry) => entry.count));
			const bars = years.length ? `<span class="cbars" title="Citations per year">${years.map((entry) => `<span class="cbar" title="${entry.year}: ${entry.count}"><i style="height:${Math.round((100 * entry.count) / top)}%"></i><small>${String(entry.year).slice(2)}</small></span>`).join("")}</span>` : "";
			row("Citations", `<b>${a.cited_by}</b>${a.h_index !== null ? ` <span class="muted">· h-index ${a.h_index}</span>` : ""}${bars}`);
		}
		row("Topics", a.topics.map(esc).join("; "));
		const links = [a.orcid ? `<a href="https://orcid.org/${esc(a.orcid)}" target="_blank" rel="noopener">ORCID</a>` : "", `<a href="https://openalex.org/${esc(a.id)}" target="_blank" rel="noopener">OpenAlex</a>`].filter(Boolean).join(" · ");
		row("Profiles", links);
		const all = a.id ? '<button type="button" class="primary" data-all-works title="A new search for everything this author has published">Find all works</button>' : "";
		box.innerHTML = `<h3>${esc(a.name || query.name)}</h3><table class="infotable">${rows.join("")}</table><div class="modal-actions">${all}<button type="button" class="${all ? "ibtn" : "primary"}" data-close-info>Close</button></div>`;
		if (all) box.querySelector("[data-all-works]").onclick = () => { box.close(); searchAuthor({ id: a.id, name: a.name || query.name }); };
	}
	/** A new search for all works of one author, without search words. */
	async function searchAuthor(author) {
		setMenu(false);
		state.holdView = true; // without the empty request page in between
		try {
			await startNew("search");
			// Another step: no new conversation (startNew said why).
			if (state.dialog && ["start", "topic"].includes(state.dialog.step)) await answer({ text: "", options: { pickedAuthors: [author], authorScope: "all" } });
		} finally {
			state.holdView = false;
			render();
		}
	}
	/** The library PDF shown in the panel (single view or active tab), else null. */
	function panelPaperBase() {
		const url = state.report && state.report.url;
		const m = url && /^\/pdf\/([^?#]+)\.pdf/i.exec(unbase(url));
		return m ? decodeURIComponent(m[1]) : null;
	}
	function syncPaperInfoButton() { $("btn-paper-info").hidden = !panelPaperBase(); syncPdfCopyButton(); syncViewbar(); syncPanelHandle(); }

	/* ---------------- notepad (static/notes.js) ---------------- */
	/** The script's own ?v= (the demo's build version), passed on to the
	 * modules it loads, so a new build never meets an old cached copy. */
	const SCRIPT_QUERY = (document.currentScript && new URL(document.currentScript.src, location.href).search) || "";
	let notesModule = null;
	const loadNotes = () => (notesModule ||= import(`${BASE}/static/notes.js${SCRIPT_QUERY}`).then((module) => module.createNotes({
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
	const notesOpen = () => !$("notes").hidden;
	function paperLabel(base) {
		if (isCollKey(base)) { const coll = collByKey(base); return coll ? coll.name : "Notes"; }
		const paper = state.lib && state.lib.papers.find((entry) => entry.base === base);
		if (!paper) return base;
		const lead = [authorsShort(paper.authors), paper.year].filter(Boolean).join(" ");
		return [lead, paper.title || base].filter(Boolean).join(" · ");
	}
	/** The PDF beside a paper's notes or notebook: its own; beside a
	 * collection's, the PDF shown when it is one of the collection's papers,
	 * else the first paper's. */
	function showSubjectPdf(base) {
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
	async function openNotes(base) {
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
	async function closeNotes() {
		if (nbOpen()) showNbPane(false);
		if (!notesModule || !notesOpen()) return;
		await (await notesModule).close();
		syncViewbar();
	}
	/** Chat | Notes above the chat while a library PDF is in the panel. */
	function syncViewbar() {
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
	// The paper's title above the chat or the notepad shows its PDF again.
	async function showPaperPdf(base) {
		if (!base) return;
		if (isCollKey(base)) { showSubjectPdf(base); return; }
		if (panelPaperBase() === base) showPanelAgain();
		else { state.panelClosedByUser = false; showPdf(`${BASE}/pdf/${encodeURIComponent(base)}.pdf`); }
	}
	$("viewbar-label").addEventListener("click", () => showPaperPdf(panelPaperBase()));
	// Above a paper's chat: a blank new chat about it, and its earlier chats.
	$("btn-paper-newchat").addEventListener("click", async () => {
		const base = panelPaperBase();
		if (!base) return;
		setPaperHistory(false);
		showPdf(`${BASE}/pdf/${encodeURIComponent(base)}.pdf`, true);
		await openPaperChat(base, true);
	});
	function setPaperHistory(open) {
		$("paper-history-menu").hidden = !open;
		$("btn-paper-history").setAttribute("aria-expanded", String(open));
	}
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

	/* ---------------- paper notebooks (marimo; /api/notebook) ---------------- */
	/** The open notebook view: paper, notebook file, the paper's info. */
	const nb = { base: null, file: null, info: null, poll: 0, beat: 0 };
	function nbOpen() { return !$("nbpane").hidden; }
	const nbQuery = (base) => `base=${encodeURIComponent(base)}`;
	/** The notebook view replaces the chat column; the PDF stays in the
	 * panel. Hiding keeps marimo's page loaded (no restart on switching). */
	function showNbPane(show) {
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
	async function syncNbLlm() {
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
	nbMenu.className = "exportmenu thinkmenu nbmenu";
	nbMenu.setAttribute("role", "menu");
	nbMenu.hidden = true;
	document.body.appendChild(nbMenu);
	function closeNbMenu() {
		nbMenu.hidden = true;
		$("btn-nb-llm").setAttribute("aria-expanded", "false");
	}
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
	$("btn-nb-ctx").addEventListener("click", (event) => { event.stopPropagation(); toggleNbCtx($("nb-ctxbox").hidden); });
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
	async function openNotebook(base) {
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
	$("nb-file").addEventListener("change", () => startNotebook($("nb-file").value));
	// The list is read again when the pointer comes near it, so files made
	// outside this view are offered before it opens.
	const refreshNbFiles = async () => {
		if (!nb.base) return;
		try { nb.info = await get(`${BASE}/api/notebook?${nbQuery(nb.base)}`); fillNbHead(); } catch { /* keeps the last list */ }
	};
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
	// The PDF shown in the panel goes into its paper's folder (a copy; the
	// button is filled once the copy is there).
	async function syncPdfCopyButton() {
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

	/** Add a PDF folder: the system's folder window, else the typed path in Settings. */
	async function addFolder(path) {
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
	$("btn-add-folder").addEventListener("click", async () => { if (await addFolder()) $("rail-library").open = true; });
	/** The rail's boxes show the selection (not the chat's sources): a
	 * ticked folder ticks everything under it; those ticks stay clickable
	 * (untickInside). */
	function syncLibraryTicks() {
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
	function renderIndexing(status) {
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
	rowTip.className = "rowtip";
	rowTip.hidden = true;
	document.body.append(rowTip);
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
	function dropRowActs() {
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
	selComb.setAttribute("class", "selcomb");
	selComb.setAttribute("aria-hidden", "true");
	showComb(false);
	document.body.append(selComb);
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
	// Scrolling the rail: the bar and the comb go (they would drift off their rows).
	document.querySelector(".rail")?.addEventListener("scroll", () => { if (actsRow) dropRowActs(); }, { passive: true });
	// The pointer anywhere but on a paper row or its bar: the bar and the comb
	// go. Catches what mouseout misses (a row rebuilt or removed under the pointer).
	document.addEventListener("mouseover", (event) => {
		if (!actsRow || event.target.closest("#rail-library-list a.item.paper")) return;
		clearTimeout(actsTimer);
		leaveRowActs(event);
	});
	/** Ticks changed under the hovered row: its bar and comb follow. */
	function resyncRowActs() {
		if (!actsRow) return;
		if (!actsRow.isConnected) { dropRowActs(); return; }
		placeRowActs(actsRow);
		syncSelBar(actsRow);
	}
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
	/* ---------------- the selection's menu ---------------- */
	/** A filled four-point spark at (x, y): marks the actions a language model does. */
	const spark = (x, y, r = 3.4) => `<path fill="currentColor" stroke="none" d="M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}z"/>`;
	const SEL_ICON = {
		// The chat tab's bubble, moved down-left, with the spark.
		chat: `<path transform="translate(-1.5 1.5)" d="M20 12a7.5 7.5 0 0 1-11 6.6L4 20l1.4-4.5A7.5 7.5 0 1 1 20 12z"/>${spark(19.6, 4.2)}`,
		report: `<path d="M4 2.8h8l3.5 3.5v14.9H4z"/><path d="M12 2.8v3.5h3.5M6.5 11.5h6.5M6.5 15h6.5M6.5 18.5h4"/>${spark(19.6, 4.2)}`,
	};
	const selSvg = (key) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${SEL_ICON[key]}</svg>`;
	const CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
	const selScope = () => scopeOf(state.sel);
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
	const selAsChat = () => ({ ...freshChat(), folders: new Set(state.sel.folders), papers: new Set(state.sel.papers) });
	/** "AI paper chat" / "AI paper report": a new library chat over the selection.
	 * The PDF on the right stays when it is one of the selected papers. */
	async function selChat(report, only = "") {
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
	state.colls = [];
	const isCollKey = (key) => typeof key === "string" && /^@[a-z0-9]/.test(key);
	const collByKey = (key) => state.colls.find((coll) => coll.key === key) || null;
	const collPapers = (key) => (collByKey(key) || { papers: [] }).papers;
	/** The shared folder of exactly these papers, if any. */
	const collectionOf = (bases) => state.colls.find((coll) => sameSet(coll.papers, bases)) || null;
	async function loadCollections() {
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
	function sharedName(bases) {
		return bases.map((base) => {
			const { paper, surname, year } = surnameYear(base);
			return paper && (paper.authors || []).length ? paperShort(base) : [surname, year].filter(Boolean).join(" ");
		}).join(" · ");
	}
	/** Folder name: first author's surname + year per paper ("vos2023-calvillo2024"). */
	const sharedStem = (bases) => bases.slice(0, 4).map((base) => { const { surname, year } = surnameYear(base); return `${surname}${year}`; }).join("-") + (bases.length > 4 ? `-${bases.length - 4}more` : "");
	/** "Open notes editor" / "Open notebook": one paper opens its own; several
	 * open their shared folder, made first when there is none. */
	async function selOpen(mode, bases = null) {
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
	const HISTORY_SHORT = 10;
	const historyAll = new Set();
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
	async function loadHistory() {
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
	for (const id of ["hist-1", "hist-2"]) $(id).addEventListener("toggle", () => { if ($(id).open) loadHistory(); });
	/* ---- History of stage 2: Chats | Notes | Notebooks ----
	 * Notes and notebooks are listed per paper (or per shared folder of
	 * several papers), newest change first; the trash deletes only that
	 * kind, after a confirmation that names what is lost. */
	let histKind = "chats";
	try { const kept = localStorage.getItem("plr-hist-kind"); if (kept === "notes" || kept === "notebooks") histKind = kept; } catch { /* no storage */ }
	function syncHistKind() {
		for (const button of $("hist-2-kind").querySelectorAll("[data-hist-kind]")) {
			const on = button.dataset.histKind === histKind;
			button.classList.toggle("on", on);
			button.setAttribute("aria-pressed", String(on));
		}
	}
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
	/** The entries last shown, by key (for the delete confirmation). */
	const workShown = new Map();
	async function loadWork() {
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
	function refreshWork(kind) {
		if (histKind !== kind || !$("hist-2").open || workTimer) return;
		workTimer = setTimeout(() => { workTimer = 0; if (histKind === kind) loadWork(); }, 1500);
	}
	/** Close the notes or the notebook of a subject before it is deleted
	 * (an open notepad would save it again). */
	async function closeWorkOf(kind, key) {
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
	async function updateIndex(force) {
		if (!force && Date.now() - indexUpdateAt < 5_000) return;
		indexUpdateAt = Date.now();
		try { renderIndexing((await post(BASE + "/api/indexes/update")).indexing); } catch { /* the next opening tries again */ }
	}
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

	/** A paper's chat: its newest one continues (History), or a new one
	 * starts (`fresh`, or no chat yet). */
	async function openPaperChat(base, fresh = false) {
		entryDismissed = "";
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
	const startNew = async (start, { keepPanel = false } = {}) => {
		keepPlace();
		entryDismissed = ""; // a new conversation types its examples again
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
	function keepPlace() {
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
	async function whenReady(step) {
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
			entryDismissed = "";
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
	document.addEventListener("keydown", stageKey);
	/** The same key while a PDF or report in the panel has the focus. */
	function stageKeyIn(view) {
		try { view.contentDocument.addEventListener("keydown", stageKey); } catch { /* another origin */ }
	}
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

	/* Drag and drop: PDFs from the desktop go to the inbox (next to the
	   history), then a chat over exactly these opens. */
	let dragDepth = 0;
	/** PDFs from the disk into the library's inbox; their basenames. */
	async function uploadPdfs(list) {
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
		entryDismissed = "";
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
	/* Narrow screens: the rail is a drawer (style.css), closed at start. */
	const NARROW = window.matchMedia("(max-width: 48rem)");
	const setRail = (open) => {
		shell.classList.toggle("rail-open", open);
		$("btn-rail").setAttribute("aria-expanded", String(open));
	};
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
	/** The package's citation (CITATION.cff; the concept DOI resolves to the latest version). */
	const CITE_TEXT = "Lindenberger, F. (2026). pi-literature-review [Computer software]. Zenodo. https://doi.org/10.5281/zenodo.22954995";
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
	// Opens the data folder in the file manager (same launcher as the file cards).

	/* ---------------- SSE ---------------- */
	function connectEvents() {
		const source = new EventSource(BASE + "/api/events");
		source.addEventListener("snapshot", (event) => {
			const snapshot = JSON.parse(event.data);
			state.lines = new Map();
			for (const line of snapshot.lines || []) {
				if (!state.lines.has(line.job)) state.lines.set(line.job, []);
				state.lines.get(line.job).push(line);
			}
			state.job = snapshot.current;
			render();
		});
		source.addEventListener("line", (event) => {
			const line = JSON.parse(event.data);
			if (!state.lines.has(line.job)) state.lines.set(line.job, []);
			const list = state.lines.get(line.job);
			list.push(line);
			if (list.length > 500) list.splice(0, list.length - 500);
			renderWorking(line.job);
		});
		source.addEventListener("job", (event) => {
			const job = JSON.parse(event.data).job;
			state.job = job.state === "running" ? job : null;
			if (job.kind === "check" || job.kind === "pull") renderSettingsProgress();
			if (job.state !== "running") { loadState(); if ($("rail-library").open) loadLibrary(); if (historyOpen()) loadHistory(); }
		});
		// A conversation in the background changed (job started or finished).
		source.addEventListener("history", () => { loadHistory(); });
		// Background indexing: the rail's progress line; the list once a PDF is done.
		source.addEventListener("index", (event) => {
			const status = JSON.parse(event.data);
			const before = state.indexing;
			renderIndexing(status);
			if ($("rail-library").open && before && status.done !== before.done) refreshIndexMarks();
			if (!status.running) loadChatLib();
		});
		source.addEventListener("dialog", (event) => {
			state.dialog = JSON.parse(event.data);
			state.pushes = (state.pushes || 0) + 1;
			render();
			if (historyOpen()) loadHistory();
		});
		// EventSource reconnects by itself; the warning stays only while the
		// connection is down, the status line returns once it is back.
		let lost = false;
		source.onerror = () => {
			lost = true;
			$("status").innerHTML = '<span class="dot bad"></span>connection to the server lost -- is pi still running?';
		};
		source.onopen = () => {
			if (lost) { lost = false; loadState(); }
		};
	}

	/* ---------------- settings ---------------- */
	function renderSettingsProgress() {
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
	async function saveKey(value) {
		try {
			const result = await post(BASE + "/api/settings/key", { name: $("key-edit").dataset.key, value });
			renderKeys(result.keys);
			toast(value ? "Key saved." : "Key removed.");
		} catch (error) { $("set-error").textContent = error.message; }
	}
	$("btn-key-save").addEventListener("click", () => { const value = $("key-edit-value").value.trim(); if (value) saveKey(value); });
	$("key-edit-value").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); $("btn-key-save").click(); } });
	$("btn-key-remove").addEventListener("click", () => saveKey(""));
	$("btn-key-cancel").addEventListener("click", () => renderKeys(state.settingsKeys || {}));
	/** 102400 -> "100 kB", 107000000 -> "102 MB". */
	function formatBytes(bytes) {
		if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
		if (bytes >= 1e6) return `${Math.round(bytes / 1e6)} MB`;
		return `${Math.max(1, Math.round(bytes / 1e3))} kB`;
	}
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
	async function openSettingsAt(focusId) {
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
	$("set-work").addEventListener("click", (event) => {
		const reveal = event.target.closest("[data-reveal-folder]");
		if (reveal) post(BASE + "/api/reveal", { path: reveal.dataset.revealFolder }).catch((error) => toast(error.message));
	});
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
	const addTyped = async () => {
		const path = $("set-folder-path").value.trim();
		if (!path) return;
		if (await addFolder(path)) $("set-folder-path").value = "";
		loadFolders();
	};
	$("btn-folder-add").addEventListener("click", addTyped);
	$("set-folder-path").addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); addTyped(); } });
	/** A level above Off can cut answers off on modest hardware. */
	function showThinkingNote() { $("set-thinking-note").hidden = $("set-thinking").value === "off" && $("set-generate-thinking").value === "off"; }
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

	/* ---------------- scripted access (screenshots, tests) ---------------- */
	window.plr = {
		answer: (text) => answer({ text, ...collect(currentQuestion()) }),
		chip: (id) => answer({ chip: id, ...collect(currentQuestion()) }),
		state: () => state.dialog,
		options: () => state.options,
	};

	/* ---------------- browser demo ---------------- */
	/** The two ways to install, shown wherever the demo cannot act. */
	const INSTALL_LINES = [
		{ label: "In Pi", command: "pi install npm:pi-literature-review" },
		{ label: "Without Pi", command: "npx pi-literature-review web", node: true },
	];
	const isDemo = () => Boolean(state.info && state.info.demo);
	/** The install window: why (title), then the two commands with Copy. */
	function installBox(title, text = "") {
		let box = document.getElementById("installbox");
		if (!box) { box = document.createElement("dialog"); box.id = "installbox"; box.className = "modal"; document.body.appendChild(box); }
		const rows = INSTALL_LINES.map((line) => `<tr><th>${esc(line.label)}</th><td><code>${esc(line.command)}</code>${line.node ? ' <a href="https://nodejs.org/en/download" target="_blank" rel="noopener" title="The one prerequisite: Node.js 22.19 or newer">Get Node.js</a>' : ""}</td><td><button type="button" class="ibtn" data-copy="${esc(line.command)}">Copy</button></td></tr>`).join("");
		box.innerHTML = `<h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ""}<table class="installrows"><tbody>${rows}</tbody></table><div class="modal-actions"><a class="ibtn" href="https://github.com/flindenberger/pi-literature-review#install" target="_blank" rel="noopener">More on GitHub</a><button type="button" class="primary" data-close="1">Close</button></div>`;
		box.onclick = async (event) => {
			const copy = event.target.closest("[data-copy]");
			if (copy) {
				try { await navigator.clipboard.writeText(copy.dataset.copy); toast("Copied."); } catch { toast("Copying is blocked here; select the text instead."); }
				return;
			}
			if (event.target.closest("[data-close]")) box.close();
		};
		box.showModal();
	}
	/** Places the demo hands over to the installed version: a click there
	 * opens the install window instead (selector -> window title, text). */
	const DEMO_INSTALL = [
		["#btn-upload, #btn-add-folder, [data-unlink], [data-reveal]", "Add your own PDFs in the installed version", "There your library is your own folders of PDFs; summaries, answers and reports over them use the AI model you run."],
		["[data-act=download]", "Download PDFs with the installed version", "It fetches the legal open-access PDFs of the ticked papers into a folder you choose."],
		["#btn-settings", "Settings belong to the installed version", "There you choose your models, your PDF folders and optional API keys."],
	];
	document.addEventListener("click", (event) => {
		if (!isDemo()) return;
		for (const [selector, title, text] of DEMO_INSTALL) {
			if (!event.target.closest(selector)) continue;
			event.preventDefault();
			event.stopImmediatePropagation();
			installBox(title, text);
			return;
		}
	}, true);
	/** The recorded questions of the demo's example paper (null elsewhere). */
	function demoQuestions() {
		return isDemo() && state.info.replay ? state.info.replay.questions : null;
	}
	const sameQuestion = (a, b) => {
		const norm = (text) => String(text).toLowerCase().replace(/\s+/g, " ").replace(/[?.!\s]+$/, "").trim();
		return norm(a) === norm(b);
	};
	/** The demo's paper chat: the recorded questions as buttons under the
	 * box (asked ones drop out); the tooltip names the recording. */
	/** The example paper in the rail: library open, the paper ticked and
	 * made the chat's source, its row lit up for a moment. */
	async function showDemoPaper() {
		const base = state.info.replay.paper.base;
		$("block-2").open = true;
		$("rail-library").open = true;
		await loadLibrary();
		const row = $("rail-library-list").querySelector(`a.item.paper[data-base="${CSS.escape(base)}"]`);
		if (!row) return;
		for (let folder = row.closest("details.lfolder"); folder; folder = folder.parentElement.closest("details.lfolder")) folder.open = true;
		// The paper is ticked (selected) and becomes the chat's source.
		state.sel.papers.add(base);
		syncLibraryTicks();
		if (state.chatMenu) {
			state.chat = { ...freshChat(), papers: new Set([base]) };
			chatTicksChanged();
		} else {
			state.keepChat = true;
			state.chat = { ...freshChat(), papers: new Set([base]) };
			await startNew("synthesis");
			chatTicksChanged();
		}
		const lit = $("rail-library-list").querySelector(`a.item.paper[data-base="${CSS.escape(base)}"]`);
		if (lit) { lit.classList.remove("flash"); void lit.offsetWidth; lit.classList.add("flash"); }
		state.flash = { bases: new Set([base]), until: Date.now() + 3000 };
	}
	/** The demo's paper chat takes the recorded questions only: the box is
	 * greyed and read-only, its placeholder points to the installation. */
	function demoChatLocked() {
		return Boolean(demoQuestions() && demoPaperChat() && state.dialog.stage && state.dialog.stage.stage === 2);
	}
	/** A paper chat of the demo: the library chat (its "+" box) or the chat
	 * on one PDF that a click on a paper in the library opens. */
	function demoPaperChat() {
		return Boolean(state.dialog && (state.chatMenu || (onePdfChat() && ["ask", "finished", "answering", "reporting"].includes(state.dialog.step))));
	}
	const DEMO_LOCKED_PLACEHOLDER = "Install pi-literature-review to ask your own questions";
	function lockDemoBox(locked) {
		const input = $("input");
		const was = $("composer").classList.contains("demo-locked");
		$("composer").classList.toggle("demo-locked", locked);
		input.readOnly = locked;
		if (locked) input.placeholder = DEMO_LOCKED_PLACEHOLDER;
		else if (was) input.placeholder = "";
	}
	function renderDemoAsks() {
		let row = document.getElementById("demo-asks");
		const questions = demoQuestions();
		lockDemoBox(demoChatLocked());
		const show = Boolean(questions && demoPaperChat() && state.dialog.step === "ask");
		if (!show) { if (row) row.hidden = true; return; }
		if (!row) {
			row = document.createElement("div");
			row.id = "demo-asks";
			row.className = "demo-asks";
			$("composer").insertAdjacentElement("afterend", row);
			row.addEventListener("click", async (event) => {
				if (event.target.closest("[data-demo-example]")) {
					state.demoExample = true;
					await showDemoPaper();
					renderDemoAsks();
					return;
				}
				const button = event.target.closest("[data-demo-ask]");
				if (!button || state.dialog.activeJob || state.dialog.pending) return;
				$("input").value = button.dataset.demoAsk;
				$("composer").requestSubmit();
			});
		}
		const asked = state.dialog.answers.questions || [];
		// First one link to the example paper; its click opens the library at
		// the paper (ticked) and brings the recorded questions here.
		// A chat on one PDF already shows the paper: the questions at once.
		if (!state.demoExample && !asked.length && !onePdfChat()) {
			row.innerHTML = `<button type="button" class="demolink" data-demo-example="1" title="Opens the example paper in the library, with questions answered from a recording">Try it on an example paper (${esc(state.info.replay.paper.label)})</button>`;
			row.hidden = false;
			return;
		}
		const open = questions.filter((question) => !asked.some((done) => sameQuestion(done, question)));
		const tip = `A recorded answer: ${state.info.replay.recordedWith}`;
		row.innerHTML = open.map((question) => `<button type="button" class="chip" data-demo-ask="${esc(question)}" title="${esc(tip)}">${esc(question)}</button>`).join("");
		row.hidden = !open.length;
	}
	// In the demo's paper chat a recorded question runs over the whole
	// (one-paper) library; any other question opens the install window.
	$("composer").addEventListener("submit", (event) => {
		const questions = demoQuestions();
		if (!questions || !demoPaperChat() || state.dialog.step !== "ask") return;
		const text = $("input").value.trim();
		if (!text || text.startsWith("?")) return;
		if (questions.some((question) => sameQuestion(question, text))) {
			if (!onePdfChat() && !chatScope().chosen) state.chat.whole = true;
			return;
		}
		event.preventDefault();
		event.stopImmediatePropagation();
		// The box is emptied, so the next Send (or Report) does not ask it again.
		$("input").value = "";
		installBox("Your own questions need a model", "This demo plays back the recorded questions about its example paper. Installed, pi-literature-review answers any question over your own PDFs, with the AI model you run, every statement cited to the page.");
	}, true);
	$("input").addEventListener("click", () => {
		if (!$("composer").classList.contains("demo-locked")) return;
		installBox("Ask your own questions in the installed version", "This demo plays back the recorded questions about its example paper. Installed, pi-literature-review answers any question over your own PDFs, with the AI model you run, every statement cited to the page.");
	});
	// PDFs dropped on the demo page: the same window.
	document.addEventListener("drop", (event) => {
		if (!isDemo() || !event.dataTransfer || !event.dataTransfer.types.includes("Files")) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		const overlay = document.getElementById("dropzone");
		if (overlay) overlay.hidden = true;
		installBox("Add your own PDFs in the installed version", "There your library is your own folders of PDFs; summaries, answers and reports over them use the AI model you run.");
	}, true);
	/** The info popover of the demo: what runs where, and that nothing is collected. */
	function demoInfoHtml() {
		return `<p><b>A live demo.</b> This is the browser interface of pi-literature-review, running entirely in your browser: the search goes from here straight to OpenAlex, Crossref, DataCite and doi.org (and, for papers with code, GitHub, Hugging Face and ecosyste.ms). arXiv allows no requests from web pages; the installed version asks it too.</p><p><b>Nothing is collected.</b> No account, no cookies, no tracking, no server of ours. Your searches and History stay in this browser.</p><p><b>Citations</b> are inserted and checked by code, never written by a model.</p><p><b>Install pi-literature-review</b> to download PDFs, chat with them and write reports, with the AI model you run.<span class="demo-install-row"><button type="button" class="ibtn" id="btn-demo-install">Install</button></span></p><p><b>License.</b> MIT. <a href="https://github.com/flindenberger/pi-literature-review" target="_blank" rel="noopener">Source code on GitHub</a></p><p class="cite"><b>How to cite.</b><span class="ref" id="cite-text">${esc(CITE_TEXT)}</span><button type="button" class="ibtn" id="btn-cite-copy" title="Copy the citation">Copy</button></p>`;
	}
	document.addEventListener("click", (event) => {
		if (!event.target.closest("#btn-demo-install")) return;
		$("info-pop").hidden = true;
		installBox("Install pi-literature-review");
	});

	/* ---------------- start ---------------- */
	(async () => {
		await loadState();
		loadHistory();
		loadCollections();
		// A page load (or reload) always begins on the start screen: the
		// conversation so far stays in History. While a job or a model call
		// is running the server refuses (409) and the live conversation shows.
		try {
			state.dialog = await post(BASE + "/api/dialog/new");
		} catch {
			try { state.dialog = await get(BASE + "/api/dialog"); } catch (error) { toast(error.message); }
		}
		render();
		loadHistory();
		setTimeout(connectEvents, 50);
	})();
})();

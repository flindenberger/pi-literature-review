/* Shared by every part of the page: the page state, element and escape
   helpers, the mount path, HTTP calls, the toast, inline markup and the
   common icons. Imports nothing. */

export const $ = (id) => document.getElementById(id);
export const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
/** The interface's mount path: "" when it is served at the root (pi,
 * npx), the page's folder when it lives below one (the browser demo).
 * Every address the page builds starts with it; route checks read
 * addresses without it (unbase). */
export const BASE = new URL(".", location.href).pathname.replace(/\/$/, "");
export const unbase = (url) => (BASE && typeof url === "string" && url.startsWith(`${BASE}/`) ? url.slice(BASE.length) : url);

/** pi.dev's three-colour logo is shown inside pi only once its use is
 * confirmed with pi.dev (press kit names no terms); until then the plain
 * Greek pi stands everywhere. */
export const PI_DEV_MARK_ALLOWED = false;

export const state = {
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
export const get = (path) => api("GET", path);
export const post = (path, body) => api("POST", path, body || {});

export function toast(text) {
	const el = $("toast");
	el.textContent = text;
	el.hidden = false;
	clearTimeout(toast.timer);
	toast.timer = setTimeout(() => { el.hidden = true; }, 3200);
}

/* ---------------- inline markup ---------------- */
/** Plain text with **bold** and `code` only; everything else escaped. */
export function markup(text) {
	return esc(text)
		.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
		.replace(/`([^`]+)`/g, "<code>$1</code>")
		.replace(/(https?:\/\/[^\s<]+)/g, (url) => `<a href="${url}" target="_blank" rel="noopener">${url}</a>`);
}

export const ICON_DOC = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M6 2.8h8l4 4v14.4H6z"/><path d="M14 2.8v4h4"/><path d="M8.5 12h7M8.5 15.5h7M8.5 19h4" stroke-linecap="round"/></svg>';
export const ICON_FOLDER_BIG = '<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3 6.5h6l2 2h10v10H3z"/></svg>';
export const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
export const ICON_FOLDER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M3 6.5h6l2 2h10v10H3z"/></svg>';
export const ICON_PENCIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20l1-4L16.5 4.5a1.8 1.8 0 0 1 2.5 0l.5.5a1.8 1.8 0 0 1 0 2.5L8 19z"/><path d="M14.5 6.5l3 3"/></svg>';

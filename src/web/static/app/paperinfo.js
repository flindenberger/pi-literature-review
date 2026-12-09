/* The paper info window and the author window. */
import { $, BASE, esc, get, post, state, toast, unbase } from "./core.js";
import { answer, render } from "./conversation.js";
import { authorPlaces, menuOpen, setMenu } from "./request.js";
import { syncPanelHandle } from "./panel.js";
import { ICON_REVEAL, startNew } from "./rail.js";
import { syncViewbar } from "./notesview.js";
import { syncPdfCopyButton } from "./notebook.js";

/* ---------------- paper info window ---------------- */
const ACCESS_TEXT = { free: "Full text free", abstract_only: "Abstract only", restricted: "Restricted", unknown: "Unknown" };
/** About one library paper: the local record, and from OpenAlex its
 * citations (total and per year), journal, access and abstract. */
export async function showPaperInfo(base) {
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
export async function showAuthorInfo(query) {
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
export function panelPaperBase() {
	const url = state.report && state.report.url;
	const m = url && /^\/pdf\/([^?#]+)\.pdf/i.exec(unbase(url));
	return m ? decodeURIComponent(m[1]) : null;
}
export function syncPaperInfoButton() { $("btn-paper-info").hidden = !panelPaperBase(); syncPdfCopyButton(); syncViewbar(); syncPanelHandle(); }

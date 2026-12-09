/* What only the browser demo does: the install window, the locked chat box
   and the recorded example questions. */
import { $, esc, state, toast } from "./core.js";
import { onePdfChat } from "./conversation.js";
import { chatScope, chatTicksChanged, freshChat } from "./paperchat.js";
import { CITE_TEXT, loadLibrary, startNew } from "./rail.js";
import { syncLibraryTicks } from "./library.js";

/* ---------------- browser demo ---------------- */
/** The two ways to install, shown wherever the demo cannot act. */
const INSTALL_LINES = [
	{ label: "In Pi", command: "pi install npm:pi-literature-review" },
	{ label: "Without Pi", command: "npx pi-literature-review web", node: true },
];
export const isDemo = () => Boolean(state.info && state.info.demo);
/** The install window: why (title), then the two commands with Copy. */
export function installBox(title, text = "") {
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
export function demoChatLocked() {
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
export function renderDemoAsks() {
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
/** The info popover of the demo: what runs where, and that nothing is collected. */
export function demoInfoHtml() {
	return `<p><b>A live demo.</b> This is the browser interface of pi-literature-review, running entirely in your browser: the search goes from here straight to OpenAlex, Crossref, DataCite and doi.org (and, for papers with code, GitHub, Hugging Face and ecosyste.ms). arXiv allows no requests from web pages; the installed version asks it too.</p><p><b>Nothing is collected.</b> No account, no cookies, no tracking, no server of ours. Your searches and History stay in this browser.</p><p><b>Citations</b> are inserted and checked by code, never written by a model.</p><p><b>Install pi-literature-review</b> to download PDFs, chat with them and write reports, with the AI model you run.<span class="demo-install-row"><button type="button" class="ibtn" id="btn-demo-install">Install</button></span></p><p><b>License.</b> MIT. <a href="https://github.com/flindenberger/pi-literature-review" target="_blank" rel="noopener">Source code on GitHub</a></p><p class="cite"><b>How to cite.</b><span class="ref" id="cite-text">${esc(CITE_TEXT)}</span><button type="button" class="ibtn" id="btn-cite-copy" title="Copy the citation">Copy</button></p>`;
}

/** Connects this part's buttons, keys and first state. main.js calls it once, in the order of its list. */
export function wireDemo() {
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
	document.addEventListener("click", (event) => {
		if (!event.target.closest("#btn-demo-install")) return;
		$("info-pop").hidden = true;
		installBox("Install pi-literature-review");
	});
}

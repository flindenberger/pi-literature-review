/* The live connection to the server (SSE): dialog pushes, job progress,
   history and index updates. */
import { $, BASE, state } from "./core.js";
import { render, renderWorking } from "./conversation.js";
import { loadChatLib } from "./paperchat.js";
import { historyOpen, loadLibrary, loadState, refreshIndexMarks } from "./rail.js";
import { loadHistory, renderIndexing } from "./library.js";
import { renderSettingsProgress } from "./settings.js";

/* ---------------- SSE ---------------- */
export function connectEvents() {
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

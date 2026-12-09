/* The chat page of the web interface, plain JavaScript modules without a
   build step. The conversation itself lives on the server
   (src/web/dialog.ts); the page renders the dialog state, sends answers
   and shows job progress. Every other file of this folder only defines;
   this one connects the parts in a fixed order and starts the page. */
import { BASE, get, post, state, toast } from "./core.js";
import { answer, collect, currentQuestion, render, wireConversation } from "./conversation.js";
import { wireResults } from "./results.js";
import { wireRequest } from "./request.js";
import { wirePaperChat } from "./paperchat.js";
import { wirePanel } from "./panel.js";
import { loadState, wireHistoryAndStages, wireRail } from "./rail.js";
import { wireNotes } from "./notesview.js";
import { wireNotebook } from "./notebook.js";
import { loadCollections, loadHistory, wireLibrary } from "./library.js";
import { connectEvents } from "./live.js";
import { wireSettings } from "./settings.js";
import { wireDemo } from "./demo.js";

wireResults();
wireConversation();
wireRequest();
wirePaperChat();
wirePanel();
wireRail();
wireNotes();
wireNotebook();
wireLibrary();
wireHistoryAndStages();
wireSettings();

/* ---------------- scripted access (screenshots, tests) ---------------- */
window.plr = {
	answer: (text) => answer({ text, ...collect(currentQuestion()) }),
	chip: (id) => answer({ chip: id, ...collect(currentQuestion()) }),
	state: () => state.dialog,
	options: () => state.options,
};

wireDemo();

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

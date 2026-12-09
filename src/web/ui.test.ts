/**
 * Browser tests of the web interface: the page is opened in Chromium
 * without a window and used with real mouse clicks and key presses, over
 * a private store with two test papers and stand-ins for the network and
 * the model (uitest/world.ts). Every flow also fails on an error the
 * page reports. Skipped (not failed) when no Chrome or Chromium is found,
 * and on GitHub unless PLR_UI_TESTS=1.
 * Run: node src/web/ui.test.ts            (all flows)
 *      node src/web/ui.test.ts chat notes (only the named flows)
 */

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

import { findChromium, launchBrowser, type Page } from "./uitest/browser.ts";
import { findFirefox, launchFirefox } from "./uitest/firefox.ts";
import { createWorld, type World } from "./uitest/world.ts";

/** PLR_BROWSER=firefox runs the same flows in Firefox. */
const FIREFOX = process.env.PLR_BROWSER === "firefox";
const binary = FIREFOX ? findFirefox() : findChromium();
if (!binary || (process.env.CI && process.env.PLR_UI_TESTS !== "1")) {
	console.log(`ui.test.ts: skipped (${binary ? "on CI only with PLR_UI_TESTS=1" : FIREFOX ? "no Firefox found; set PLR_FIREFOX" : "no Chrome or Chromium found; set PLR_CHROMIUM"})`);
	process.exit(0);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** Where the demo's example PDF is kept between builds (never fetched here). */
const DEMO_PDF_CACHE = process.env.PLR_DEMO_PDF_CACHE || join(PACKAGE, ".demo-pdf-cache");
const SKIPPED = Symbol("skipped");

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".pdf": "application/pdf", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png" };

/** Serves a folder below a path, like GitHub Pages serves the demo. */
async function serveFolder(folder: string, mount: string): Promise<{ url: string; close(): Promise<void> }> {
	const server = createServer((req, res) => {
		const path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
		const inside = path.startsWith(`${mount}/`) ? normalize(path.slice(mount.length + 1) || "index.html") : null;
		const file = inside !== null && !inside.startsWith("..") ? join(folder, inside.endsWith("/") || inside === "." ? join(inside, "index.html") : inside) : null;
		if (!file || !existsSync(file) || !statSync(file).isFile()) {
			res.writeHead(404).end("not found");
			return;
		}
		res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
		res.end(readFileSync(file));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	return {
		url: `http://127.0.0.1:${port}${mount}/`,
		close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
	};
}
const CAMERAS = "2021_Rivera_Gauge_cameras";
const SHORELINE = "2019_Lindqvist_Shoreline_index";
const paperRow = (base: string) => `a.item.paper[data-base="${base}"]`;

/** Number of elements the selector finds that are shown. */
const shown = (page: Page, selector: string) => page.evaluate<number>(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => e.getClientRects().length > 0).length`);
const text = (page: Page, selector: string) => page.evaluate<string>(`(document.querySelector(${JSON.stringify(selector)})?.innerText ?? "")`);

/** Opens a foldable list of the rail unless it is open already. */
async function unfold(page: Page, id: string): Promise<void> {
	if (!(await page.evaluate<boolean>(`document.getElementById("${id}").open`))) await page.click(`#${id} > summary`);
}

/** A fresh page load: the start screen of a new conversation. What the
 * browser remembered of an earlier flow (opened lists, widths) is dropped
 * first, so every flow starts the same way. */
async function open(page: Page, world: World): Promise<void> {
	await page.goto(world.url);
	await page.evaluate("localStorage.clear(), sessionStorage.clear()");
	await page.goto(world.url);
	await page.until("window.plr && window.plr.state() && document.querySelector('#status .dot, #status span')", "the page with its first state");
}

/** Stage 2 with the library list open. */
async function openLibrary(page: Page, world: World): Promise<void> {
	await open(page, world);
	await page.click('[data-start="synthesis"]');
	await page.until("plr.state().step === 'ask'", "the paper chat's question");
	await unfold(page, "rail-library");
	await page.until(`document.querySelectorAll('#rail-library-list a.item.paper').length === 2`, "both papers in the library");
}

/** Ticks the papers and opens what the selection menu offers. */
async function chooseFromSelection(page: Page, bases: string[], action: string): Promise<void> {
	for (const base of bases) await page.click(`${paperRow(base)} input.tick`);
	await page.until(`document.getElementById('sel-count').innerText.trim().startsWith('${bases.length}')`, "the selection counter");
	await page.click("#sel-count");
	await page.click(`#selmenu [data-sel="${action}"]`);
}

const flows: Record<string, (page: Page, world: World) => Promise<void>> = {
	/** Start screen, rail, Settings and the info box open and close. */
	async start(page, world) {
		await open(page, world);
		assert.equal(await page.evaluate("plr.state().step"), "start");
		assert.equal(await shown(page, "[data-start]"), 2, "two tiles on the start screen");
		assert.match(await text(page, "#status"), /stub-model/);
		assert.equal(await shown(page, "#composer"), 0, "no input box on the start screen");

		await page.click("#btn-settings");
		await page.until("document.getElementById('settings').open", "the Settings window");
		await page.until("document.getElementById('set-folders').innerText.includes('Papers')", "the PDF folder in Settings");
		await page.click("#btn-settings-close");
		await page.until("!document.getElementById('settings').open", "Settings closed");

		await page.click("#btn-info");
		await page.until("!document.getElementById('info-pop').hidden", "the info box");
		assert.match(await text(page, "#info-pop"), /MIT/);
		await page.click("#thread");
		await page.until("document.getElementById('info-pop').hidden", "the info box closed by a click beside it");

		// The rail folds away and comes back.
		await page.click("#btn-rail-fold");
		await page.until("document.getElementById('rail').getBoundingClientRect().right <= 1", "the rail folded");
		await page.click("#btn-rail-fold");
		await page.until("document.getElementById('rail').getBoundingClientRect().right > 100", "the rail shown again");
	},

	/** Request -> cards -> filters, sort, ticks, the keywords window. */
	async search(page, world) {
		await open(page, world);
		await page.click('[data-start="search"]');
		await page.until("plr.state().step === 'topic'", "the request question");
		await page.click("#input");
		await page.type("river stage cameras");
		await page.click("#btn-send");
		await page.until("document.querySelectorAll('.msg.results .pcard').length === 5", "five result cards", 20_000);
		const cards = () => page.evaluate<string[]>("[...document.querySelectorAll('.msg.results .pcard .t')].map((e) => e.innerText.trim())");
		const first = await cards();
		assert.equal(first[0], "River stage from bridge cameras");
		assert.match(await text(page, ".msg.results .rcount"), /5 papers/);
		assert.ok(existsSync(join(world.root, "searches")), "the run is written into the store");

		// Filters act at once on the loaded list.
		await page.click('.msg.results [data-act="filters"]');
		await page.until("!document.querySelector('.msg.results .rfilters').hidden", "the filter table");
		await page.click('.rfilters [data-act="cites"][data-v="10"]');
		await page.until("document.querySelectorAll('.msg.results .pcard').length === 3", "three cards with 10+ citations");
		await page.click('.rfilters [data-act="access"][data-v="restricted"]');
		await page.until("document.querySelectorAll('.msg.results .pcard').length === 1", "one restricted card");
		assert.deepEqual(await cards(), ["A survey of optical water indices"]);
		await page.click('.rfilters [data-act="clear"]');
		await page.until("document.querySelectorAll('.msg.results .pcard').length === 5", "all cards after Clear filters");
		await page.click('.rfilters [data-act="dropped"]');
		await page.until("document.querySelectorAll('.msg.results .pcard').length === 6", "the dropped record shown too");
		await page.click('.rfilters [data-act="dropped"]');
		await page.until("document.querySelectorAll('.msg.results .pcard').length === 5", "dropped record hidden again");
		await page.click('.msg.results [data-act="filters"]');

		// Sort: most cited first.
		await page.click('.msg.results [data-act="sort"]');
		await page.click('.msg.results .sortwrap [data-sort="cites"]');
		await page.until("document.querySelector('.msg.results .pcard .t').innerText.trim() === 'A survey of optical water indices'", "most cited card first");

		// Ticks feed the download button.
		await page.click('.pcard input[data-act="tick"][data-id="10.5555/plr.hit.1"]');
		await page.click('.pcard input[data-act="tick"][data-id="10.5555/plr.hit.2"]');
		await page.until("/Download 2/.test(document.querySelector('.msg.results [data-act=\"download\"]').innerText)", "Download 2 on the button");
		assert.equal(await page.evaluate("document.querySelector('.msg.results [data-act=\"snowball\"]').disabled"), false, "Snowball is offered once papers are ticked");

		// The keywords window opens over the list and closes without a search.
		await page.click('.msg.results [data-act="editblocks"]');
		await page.until("document.getElementById('modal').open", "the keywords window");
		assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#modal input[type=text], #modal input:not([type])')].map((e) => e.value).filter(Boolean)"), ["river", "stage"], "the searched keyword blocks");
		await page.key("Escape");
		await page.until("!document.getElementById('modal').open", "the keywords window closed");
		assert.equal((await cards()).length, 5);
	},

	/** Two papers -> chat -> cited answer -> click on the citation shows the
	 * page with the passage marked -> second paper gets its own tab. */
	async chat(page, world) {
		await openLibrary(page, world);
		await chooseFromSelection(page, [CAMERAS, SHORELINE], "chat");
		await page.until("/2 PDFs/.test(document.getElementById('pills').innerText)", "the chat's sources under the box");
		await page.click("#input");
		await page.type("How was the camera mounted on the bridge railing?");
		await page.click("#btn-send");
		await page.until("document.querySelectorAll('#thread a.cite').length >= 1", "a cited answer", 30_000);
		assert.match(await text(page, "#thread .answer"), /described in the paper/);
		assert.equal(await text(page, "#thread a.cite"), "A1", "letter of the paper + number of the passage");
		assert.match(await page.evaluate<string>("document.querySelector('#thread a.cite').getAttribute('href')"), new RegExp(`^/pdf/${CAMERAS}\\.pdf#page=2&search=`));

		// The PDF opens beside the chat at the cited page, passage marked.
		await page.click("#thread a.cite");
		// (each paper tab has its own viewer frame; the shown one counts)
		const viewer = "[...document.querySelectorAll('#report iframe')].find((frame) => frame.getClientRects().length)?.contentDocument";
		await page.until(`${viewer} && ${viewer}.querySelectorAll('.hl').length > 0`, "the marked passage in the PDF", 20_000);
		assert.equal(await page.evaluate(`${viewer}.getElementById('page').value`), "2");
		assert.match(await page.evaluate<string>(`${viewer}.querySelector('.page[data-number="2"] .textLayer').innerText`), /mounted on a bridge railing/);
		assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#tabs .tab .badge')].map((e) => e.innerText)"), ["A"]);

		// A question the other paper answers: its citation is B1, tab B appears.
		await page.click("#input");
		await page.type("Which threshold between sand and water came from the histogram of every scene?");
		await page.click("#btn-send");
		await page.until("[...document.querySelectorAll('#thread a.cite')].some((a) => a.innerText === 'B1')", "a citation of the second paper", 30_000);
		await page.until("document.querySelectorAll('#tabs .tab').length === 2", "tabs A and B");
		await page.click('#tabs .tab[data-tab="paper:' + SHORELINE + '"]');
		await page.until("document.querySelector('#tabs .tab.on .badge')?.innerText === 'B'", "tab B in front");

		// The chat lies in the store, in a folder for the two papers.
		const collections = join(world.root, "collections");
		assert.ok(existsSync(collections) && readdirSync(collections, { recursive: true }).some((name) => String(name).includes("chats")), "the chat is saved in a collection folder");
		assert.equal(world.model.calls.filter((call) => /\[1\]/.test(call.user)).length, 2, "the model was asked once per question");
	},

	/** Notes: type, save, reload -- text and the empty line are kept. */
	async notes(page, world) {
		await openLibrary(page, world);
		await page.hover(paperRow(CAMERAS));
		await page.click(`[data-note="${CAMERAS}"]`);
		await page.until("!document.getElementById('notes').hidden && document.getElementById('notes-paper').isContentEditable", "the notes editor");
		assert.match(await text(page, "#notes-title"), /Gauge cameras/);
		await page.click("#notes-paper");
		await page.type("Cameras look at a painted staff.");
		await page.key("Enter");
		await page.key("Enter");
		await page.type("Check the night images.");
		await page.key("s", { ctrl: true });
		const noteFile = () => {
			const papers = join(world.root, "papers");
			const dir = existsSync(papers) ? readdirSync(papers).find((name) => existsSync(join(papers, name, "notes", "notes.md"))) : undefined;
			return dir ? readFileSync(join(papers, dir, "notes", "notes.md"), "utf8") : "";
		};
		for (let i = 0; i < 100 && !noteFile().includes("night images"); i++) await sleep(50);
		const saved = noteFile();
		assert.match(saved, /Cameras look at a painted staff\.\n\n&nbsp;\n\nCheck the night images\.\n$/, "two paragraphs with the empty line between them");
		assert.match(saved, /^---\npaper: "2021_Rivera_Gauge_cameras"\ndoi: "10\.5555\/plr\.test\.cameras"/, "the note names its paper");

		// A new page load shows the same note; saving again changes nothing.
		await openLibrary(page, world);
		await page.hover(paperRow(CAMERAS));
		await page.click(`[data-note="${CAMERAS}"]`);
		await page.until("document.getElementById('notes-paper').innerText.includes('night images')", "the saved note after a reload");
		assert.equal(await page.evaluate("document.querySelectorAll('#notes-paper > p').length"), 3, "three lines: text, empty line, text");
		await page.click("#btn-notes-save");
		await sleep(400);
		// (the time of the last save may move; the note itself may not)
		const body = (file: string) => file.replace(/^updated: .*\n/m, "");
		assert.equal(body(noteFile()), body(saved), "a second save leaves the note as it is");
		// The paper's row shows that notes exist.
		await page.until(`document.querySelector('[data-note="${CAMERAS}"]').classList.contains('has')`, "the green dot on the notes button");
	},

	/** Notes content check: the selected lines get a verdict each in the
	 * bar under the note, with the passage's page; the note stays as typed. */
	async check(page, world) {
		await openLibrary(page, world);
		await page.hover(paperRow(SHORELINE));
		await page.click(`[data-note="${SHORELINE}"]`);
		await page.until("!document.getElementById('notes').hidden && document.getElementById('notes-paper').isContentEditable", "the notes editor");
		await page.click("#notes-paper");
		await page.key("a", { ctrl: true });
		await page.key("Backspace");
		await page.type("The threshold came from the histogram of every scene.");
		await page.key("Enter");
		await page.type("A balloon carried the camera over the beach.");
		const typed = await page.evaluate<string>("document.getElementById('notes-paper').innerHTML");
		await page.key("a", { ctrl: true });
		await page.click('.notes-ai [data-ai="content"]');
		await page.until("document.querySelectorAll('.notes-check .check-verdict').length === 2 && !document.querySelector('.notes-check [data-check=stop]')", "a verdict for both lines", 30_000);
		assert.deepEqual(await page.evaluate("[...document.querySelectorAll('.notes-check .check-verdict')].map((node) => node.textContent)"), ["Supported", "Not found in the paper"]);
		assert.match(await text(page, ".notes-check .check-sum"), /1 supported · 1 not found/);
		assert.match(await text(page, ".notes-check li[data-row='0'] .check-page"), /p\. \d+/, "the supported line names its page");
		assert.ok(world.model.calls.some((call) => /VERDICT:/.test(call.system) && /Statement from the notes: The threshold came/.test(call.user)), "the model got the line with the paper's excerpts");
		assert.equal(await page.evaluate("document.getElementById('notes-paper').innerHTML"), typed, "the note is not changed");
		// The page chip shows the passage in the PDF beside the note.
		await page.click(".notes-check li[data-row='0'] .check-page");
		await page.until("[...document.querySelectorAll('iframe')].some((frame) => frame.offsetParent && /page=\\d+/.test(frame.contentWindow.location.href) && /search=/.test(frame.contentWindow.location.href))", "the passage in the PDF beside the note");
		await page.click(".notes-check [data-check=close]");
		await page.until("!document.querySelector('.notes-check') || document.querySelector('.notes-check').hidden", "the bar closed");
	},

	/** History of stage 2: Chats | Notes | Notebooks, open an entry, delete it.
	 * Makes its own chat and note first, so it also runs alone. */
	async history(page, world) {
		await openLibrary(page, world);
		await page.hover(paperRow(SHORELINE));
		await page.click(`[data-row-chat="${SHORELINE}"]`);
		// (the paper's name stands above the chat a moment before the new chat itself arrives)
		await page.until(`/Shoreline mapping/.test(document.getElementById('viewbar-label').innerText) && plr.state().answers.scope?.length === 1 && plr.state().answers.scope[0] === "${SHORELINE}"`, "the one-paper chat");
		await page.click("#input");
		await page.type("How was the water index computed from the bands?");
		await page.click("#btn-send");
		await page.until("document.querySelectorAll('#thread a.cite').length >= 1", "a cited answer", 30_000);
		await page.click('#viewbar-chat [data-view="notes"]');
		await page.until("!document.getElementById('notes').hidden && document.getElementById('notes-paper').isContentEditable", "the notes editor");
		await page.click("#notes-paper");
		await page.type("Index from green and infrared.");
		await page.key("s", { ctrl: true });
		await sleep(500);

		await openLibrary(page, world);
		await unfold(page, "hist-2");
		await page.until("[...document.querySelectorAll('#hist-2-list a.item')].some((a) => /Lindqvist/.test(a.innerText))", "the chat in the History");
		await page.click('#hist-2-kind [data-hist-kind="notes"]');
		await page.until("document.querySelectorAll('#hist-2-list a.item.work').length >= 1 && /Lindqvist|Shoreline/.test(document.getElementById('hist-2-list').innerText)", "the note in the Notes list");
		await page.click('#hist-2-kind [data-hist-kind="notebooks"]');
		await page.until("document.querySelectorAll('#hist-2-list a.item').length === 0", "an empty Notebooks list");
		await page.click('#hist-2-kind [data-hist-kind="notes"]');

		// Opening the entry shows the note beside its PDF.
		const entry = `#hist-2-list a.item.work[data-work-open="${SHORELINE}"]`;
		await page.click(`${entry} > span`);
		await page.until("document.getElementById('notes-paper').innerText.includes('green and infrared')", "the note opened from the History");

		// Trash -> confirmation -> gone, on disk too.
		await page.hover(entry);
		await page.click(`${entry} [data-work-delete], ${entry} button`);
		await page.until("document.getElementById('confirm')?.open", "the confirmation window");
		assert.match(await text(page, "#confirm"), /Delete these notes\?/);
		await page.click('#confirm [data-ok="1"]');
		await page.until(`!document.querySelector('${entry}')`, "the entry gone from the list");
		const papers = join(world.root, "papers");
		assert.ok(!readdirSync(papers).some((name) => /Lindqvist/.test(name) && existsSync(join(papers, name, "notes", "notes.md"))), "the note file is deleted");

		// Back to Chats: the chat is still there and opens with its answer.
		await page.click('#hist-2-kind [data-hist-kind="chats"]');
		await page.until("[...document.querySelectorAll('#hist-2-list a.item')].some((a) => /Lindqvist/.test(a.innerText))", "the chat still listed");
	},

	/** Shift+Tab switches between the two stages; each is as it was left. */
	async stages(page, world) {
		await open(page, world);
		await page.click('[data-start="search"]');
		await page.until("plr.state().step === 'topic'", "the request question");
		await page.click("#input");
		await page.type("river stage cameras");
		await page.click("#btn-send");
		await page.until("document.querySelectorAll('.msg.results .pcard').length === 5", "five result cards", 20_000);
		await page.click('.pcard input[data-act="tick"][data-id="10.5555/plr.hit.4"]');

		await page.key("Tab", { shift: true });
		await page.until("plr.state().step === 'ask' && document.querySelectorAll('.msg.results').length === 0", "stage 2 after Shift+Tab");
		await page.click("#input");
		await page.type("an unsent question");
		await page.key("Tab", { shift: true });
		await page.until("document.querySelectorAll('.msg.results .pcard').length === 5", "the result list again");
		assert.equal(await page.evaluate("document.querySelector('.pcard input[data-id=\"10.5555/plr.hit.4\"]').checked"), true, "the tick is still set");
		await page.key("Tab", { shift: true });
		await page.until("plr.state().step === 'ask'", "stage 2 again");
		assert.equal(await page.evaluate("document.getElementById('input').value"), "an unsent question", "the typed text is still in the box");
		// The stage title in the rail goes the same way.
		await page.click("#stage-1");
		await page.until("document.querySelectorAll('.msg.results .pcard').length === 5", "the result list via the rail");
	},

	/** The "New notebook" window lists the paper's sections; nothing is started. */
	async notebook(page, world) {
		await openLibrary(page, world);
		await page.hover(paperRow(CAMERAS));
		await page.click(`[data-nb="${CAMERAS}"]`);
		await page.until("document.getElementById('nbsetup')?.open || !document.getElementById('nbpane').hidden", "the notebook pane or its setup window", 20_000);
		if (!(await page.evaluate<boolean>("Boolean(document.getElementById('nbsetup')?.open)"))) await page.click("#btn-nb-new");
		await page.until("document.getElementById('nbsetup')?.open", "the setup window");
		assert.deepEqual(await page.evaluate("[...document.querySelectorAll('#nbsetup input[data-pkg]:checked')].map((box) => box.dataset.pkg)"), ["numpy", "pandas", "matplotlib"], "the pre-ticked packages");
		await page.click("#nbsetup details.nbmore > summary");
		await page.click("#nbsetup details.nbchoose > summary");
		await page.until("document.querySelectorAll('#nbsetup input[data-sec]').length >= 3", "the paper's sections with ticks");
		const sections = await page.evaluate<Array<{ title: string; on: boolean }>>("[...document.querySelectorAll('#nbsetup input[data-sec]')].map((box) => ({ title: box.closest('label').innerText.trim(), on: box.checked }))");
		assert.ok(sections.some((section) => /Methods/.test(section.title) && section.on), `the Methods section is pre-ticked: ${JSON.stringify(sections)}`);
		assert.ok(sections.some((section) => /Results/.test(section.title) && !section.on), "Results is not");
		await page.key("Escape");
		await page.until("!document.getElementById('nbsetup').open", "the setup window closed");
		assert.ok(!existsSync(join(world.root, "papers")) || !readdirSync(join(world.root, "papers"), { recursive: true }).some((name) => String(name).endsWith(".py")), "no notebook file was written");
	},

	/** Every window and menu opens and closes once without an error. */
	async tour(page, world) {
		await open(page, world);
		await page.click('[data-start="search"]');
		await page.until("plr.state().step === 'topic'", "the request question");
		// The "+" menu of the request box.
		await page.click("#btn-plus");
		await page.until("!document.getElementById('plus-menu').hidden", "the + menu");
		await page.key("Escape");
		await page.until("document.getElementById('plus-menu').hidden", "the + menu closed");

		await openLibrary(page, world);
		// The Report window of the chat.
		await page.click("[data-report-build]");
		await page.until("document.querySelector('dialog[open]')", "the Report window");
		await page.key("Escape");
		await page.until("!document.querySelector('dialog[open]')", "the Report window closed");
		// Paper info window from the library row.
		await page.hover(paperRow(CAMERAS));
		await page.click(`[data-info="${CAMERAS}"]`);
		await page.until("document.querySelector('dialog[open]') && /Gauge cameras/.test(document.querySelector('dialog[open]').innerText)", "the paper info window");
		await page.key("Escape");
		await page.until("!document.querySelector('dialog[open]')", "the paper info window closed");
		// The PDF beside the chat, enlarged and back, hidden and back.
		await page.click(`${paperRow(CAMERAS)} > span`);
		const viewer = "[...document.querySelectorAll('#report iframe')].find((frame) => frame.getClientRects().length)?.contentDocument";
		await page.until(`${viewer} && ${viewer}.querySelectorAll('.page').length === 2`, "the PDF with its two pages", 20_000);
		await page.click("#btn-enlarge");
		await page.until("document.getElementById('report').classList.contains('popup') || document.body.classList.contains('enlarged') || document.getElementById('report').getBoundingClientRect().width > 1000", "the enlarged panel");
		await page.key("Escape");
		await page.until("document.getElementById('report').getBoundingClientRect().width < 1000", "the panel at its place again");
		await page.click("#btn-close-panel");
		await page.until("document.getElementById('report').getClientRects().length === 0 || document.getElementById('report').getBoundingClientRect().width < 5", "the panel hidden");
		await page.click("#btn-show-panel");
		await page.until("document.getElementById('report').getBoundingClientRect().width > 100", "the panel back");
		// Selection menu and BibTeX refusal-free close.
		await page.click(`${paperRow(SHORELINE)} input.tick`);
		await page.click("#sel-count");
		await page.until("document.getElementById('selmenu') && !document.getElementById('selmenu').hidden", "the selection menu");
		await page.key("Escape");
		await page.click("#sel-clear");
		await page.until("document.querySelectorAll('#rail-library-list input.tick:checked').length === 0", "the selection cleared");
		// Thinking menu in the rail's status line.
		await page.click("#status [data-thinking]");
		await page.until("!document.querySelector('.thinkmenu').hidden", "the thinking menu");
		await page.key("Escape");
		await page.until("document.querySelector('.thinkmenu').hidden", "the thinking menu closed");
	},

	/** The browser demo: built, served from a folder below the address (as
	 * on GitHub Pages), the recorded example question answered, the PDF
	 * opened at the cited passage. Needs the example PDF in the cache. */
	async demo(page, world) {
		const examples = join(PACKAGE, "src", "web", "demo", "example");
		const example = JSON.parse(readFileSync(join(examples, readdirSync(examples).find((name) => name.endsWith(".json")) ?? ""), "utf8")) as { pdf: { name: string } };
		if (!existsSync(join(DEMO_PDF_CACHE, example.pdf.name))) throw Object.assign(new Error(`the example PDF is not in ${DEMO_PDF_CACHE} (a demo build with --pdf-cache puts it there)`), { skipped: SKIPPED });
		const { buildDemo } = await import("./demo-build.ts");
		const out = join(world.home, "demo-site");
		const built = await buildDemo(out, DEMO_PDF_CACHE);
		assert.ok(built.modules > 50, "the package's modules are in the build");
		const site = await serveFolder(out, "/pi-literature-review");
		try {
			await page.goto(site.url);
			await page.until("window.plr && window.plr.state() && /Live demo/.test(document.getElementById('status').innerText)", "the demo's start screen", 40_000);
			await page.click('[data-start="synthesis"]');
			await page.until("document.querySelector('[data-demo-example]')", "the link to the example paper");
			assert.equal(await page.evaluate("document.getElementById('input').readOnly || document.getElementById('input').disabled"), true, "own questions are locked in the demo");
			await page.click("[data-demo-example]");
			await page.until("document.querySelectorAll('[data-demo-ask]').length >= 3", "the recorded questions");
			await page.click("[data-demo-ask]");
			await page.until("document.querySelectorAll('#thread a.cite').length >= 1", "the recorded answer with citations", 40_000);
			assert.ok((await text(page, "#thread .answer")).length > 100, "the recorded answer's text");
			const viewer = "[...document.querySelectorAll('#report iframe')].find((frame) => frame.getClientRects().length)?.contentDocument";
			await page.until(`${viewer} && ${viewer}.querySelectorAll('.hl').length > 0`, "the cited passage marked in the example PDF", 60_000);
			assert.ok(Number(await page.evaluate(`${viewer}.getElementById('of').innerText.replace(/\\D/g, "")`)) > 5, "the example paper's pages are loaded");
			// The notes editor is a module of its own beside the page's modules.
			await page.hover("#rail-library a.item.paper");
			await page.click("[data-note]");
			await page.until("!document.getElementById('notes').hidden && document.getElementById('notes-paper').isContentEditable", "the notes editor in the demo");
			// What only the installed version can do offers the installation.
			await page.click("#btn-settings");
			await page.until("document.querySelector('dialog[open]') && /npx pi-literature-review web/.test(document.querySelector('dialog[open]').innerText)", "the install window");
			await page.key("Escape");
		} finally {
			await site.close();
		}
	},
};

const wanted = process.argv.slice(2);
for (const name of wanted) assert.ok(flows[name], `no flow "${name}" (there are: ${Object.keys(flows).join(", ")})`);

const world = await createWorld();
const browser = FIREFOX ? await launchFirefox(binary) : await launchBrowser(binary);
let failed = 0;
/** The browser as it names itself, for the last line. */
let browserName = "";
try {
	for (const [name, flow] of Object.entries(flows)) {
		if (wanted.length && !wanted.includes(name)) continue;
		const page = await browser.page();
		browserName ||= (/(Firefox|Chrome)\/[\d.]+/.exec(await page.evaluate<string>("navigator.userAgent")) ?? ["a browser"])[0];
		const started = Date.now();
		try {
			await flow(page, world);
			await sleep(150);
			assert.deepEqual(page.takeErrors(), [], "errors the page reported");
			assert.deepEqual(world.outside, [], "requests to other machines");
			console.log(`ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
		} catch (error) {
			if ((error as { skipped?: symbol }).skipped === SKIPPED) {
				console.log(`skip ${name}: ${(error as Error).message}`);
				await page.close();
				continue;
			}
			failed += 1;
			const picture = join(tmpdir(), `plr-ui-${name}.png`);
			try { writeFileSync(picture, await page.screenshot()); } catch { /* the page is gone */ }
			console.log(`FAIL ${name}: ${error instanceof Error ? error.message : error}\n     picture: ${picture}\n     page errors: ${JSON.stringify(page.takeErrors())}`);
		}
		// Every open page holds a connection for its live updates, and a
		// browser allows only a few to one address: close the flow's tab.
		await page.close();
	}
} finally {
	await browser.close();
	await world.close();
}
if (failed) process.exit(1);
console.log(`ui.test.ts: all flows passed in ${browserName}`);

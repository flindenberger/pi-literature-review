# Development and tests

## Layout

| Path | Holds |
|---|---|
| `index.ts` | Pi extension entry: registers the three tools in pipeline order, then the `/pi-literature-review` command |
| `extensions/` | Pi adapters: `search.ts`, `selection.ts`, `synthesis.ts` (one tool + command each), `web.ts` (browser command), `dialogs.ts` (wizard overlay + RPC fallback), `pi-model.ts` (calls on the Pi model) |
| `bin/pi-literature-review.mjs` | the installed command (`npx pi-literature-review`) |
| `src/` | the engines, Pi-free: search pipeline, render, network graph, selection, synthesis, wizard reducer, config, CLI |
| `src/sources/` | source clients (arXiv, CrossRef, OpenAlex, Semantic Scholar), link and person lookups (DataCite, ORCID), code-side clients (GitHub, Hugging Face, ecosyste.ms), `polite.ts` |
| `src/web/` | the browser interface: server, chat dialog, jobs, history, background indexer, `static/` (the page) |
| `src/web/demo/`, `src/web/demo-build.ts` | the live demo (GitHub Pages); not shipped in the npm package |
| `src/fixtures/` | test fixtures (not shipped) |
| `docs/` | this documentation; images under `docs/img/` |
| `.github/workflows/` | CI: `test.yml`, `pages.yml` |
| `tsconfig.json` | type-check settings (strict, NodeNext, `.ts` imports, no emit) |

- Adapters (`extensions/`) hold everything that touches Pi: tool schemas, dialogs, widgets, message rendering.
- Engines (`src/`) run without Pi; the CLI and the browser server drive them directly.
- Tests sit next to their modules (`src/`, `src/sources/`, `src/web/`) and use only Node's built-in `assert`.
- Node.js 22.19 or newer (`engines` in `package.json`). Node runs the `.ts` files directly.

## Running from a checkout

```
npm install            # add --no-bin-links on filesystems without symlinks (exFAT)
pi install /absolute/path/to/pi-literature-review
```

- Peer dependencies: `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, `@earendil-works/pi-ai`, `typebox`. Pi's extension loader provides them at runtime.
- They are optional peers, so a user install pulls only this package's own dependencies.
- They are also devDependencies, so `npm install` in a checkout brings them in for the editor, the type check and the index load check.
- Restart Pi after code changes. `/reload` is not guaranteed for package extensions.

Without Pi:

```
node src/cli.ts web [--port N] [--no-open] [--root DIR]
```

Other CLI modes: [CLI](cli.md).

## Installed command

- `bin/pi-literature-review.mjs` is plain JavaScript.
- Node refuses to strip TypeScript types under `node_modules`. The script registers a load hook (`registerHooks`) that strips types from this package's own `.ts` files with `stripTypeScriptTypes`, then imports `src/cli.ts`.
- The one-time experimental warning of `stripTypeScriptTypes` is muted.

## Type check and tests

```
node node_modules/typescript/bin/tsc -p tsconfig.json
for f in src/*.test.ts src/sources/*.test.ts src/web/*.test.ts; do node "$f" >/dev/null || echo "FAIL $f"; done
node -e "import('./index.ts').then(() => console.log('index loads'))"
```

- Type check: strict TypeScript over `index.ts`, `src/` and `extensions/`, tests included; no output files.
- Tests: standalone and offline; network clients run against captured fixtures and a stubbed `fetch`.
- Last line: the extension entry loads with the peers present.
- `static/pdfjs-find.mjs` is generated from `src/pdfjs-find.ts`, `static/notemd.mjs` from `src/notemd.ts`, `static/cardfilter.mjs` from `src/web/cardfilter.ts`. `src/web.test.ts` fails when a copy is stale; regenerate them with `node src/web/static-gen.ts`.

### Browser tests

| File | Checks |
|---|---|
| `src/web/ui-names.test.ts` | every name the browser scripts use exists (a call to a function defined nowhere, an import the other file does not export). The TypeScript checker reads `src/web/static/` and the demo runtime; only its "unknown name" and "missing export" findings count. No browser needed. |
| `src/web/ui.test.ts` | the page in Chromium without a window, driven with real mouse clicks and key presses over the DevTools protocol (Node's own `WebSocket`, no dependency) |
| `src/web/uitest/browser.ts` | start Chromium, click, type, read values, collect the page's errors |
| `src/web/uitest/firefox.ts` | the same for Firefox |
| `src/web/uitest/world.ts` | private configuration folder and store in a temporary folder, two test papers, the server with stand-ins for network and model |
| `src/web/uitest/pdf.ts` | builds the test papers' PDFs by code |

```
node src/web/ui.test.ts              # all flows
node src/web/ui.test.ts chat notes   # only the named flows
```

- Flows: `start`, `search`, `chat`, `notes`, `check` (notes content check), `history`, `stages`, `notebook`, `tour`, `demo`.
- The real engine extracts, indexes and retrieves the test papers; only the embedding and the written text are fixed code. A request to another machine fails the run.
- A flow also fails on an uncaught error, a `console.error` or an HTTP 5xx of the page. A failure saves a picture of the page in the temporary folder and prints its path.
- Browser: `PLR_CHROMIUM`, else the first `google-chrome`, `chromium` or `chromium-browser` on the `PATH`. Without one the file reports "skipped" and passes. On CI it runs only with `PLR_UI_TESTS=1`.
- `PLR_BROWSER=firefox node src/web/ui.test.ts` runs the same flows in Firefox (`src/web/uitest/firefox.ts`, WebDriver BiDi; `PLR_FIREFOX` names the binary). Its profile is made in the home folder, because a Firefox installed as a snap cannot read the temporary folder.
- `demo` builds the live demo and plays the recorded question. It needs the example PDF in `.demo-pdf-cache/` (or `PLR_DEMO_PDF_CACHE`); `node src/web/demo-build.ts _site --pdf-cache .demo-pdf-cache` puts it there. Without it the flow is skipped.
- Not covered: a real marimo, real models, the phone layout.

## Release acceptance gate

```
node src/cli.ts "sandbar detection rivers Sentinel-1 Sentinel-2" -n 5 -s arxiv,crossref,openalex
```

Pass criteria:

- DOIs `10.3390/rs13081505` and `10.3390/rs18010132` appear with `verified: true`
- Known junk records (empty titles, off-topic keyword matches) are dropped with reasons
- A fabricated DOI comes out `verified: false`

## Continuous integration

### `test.yml`

| Item | Value |
|---|---|
| Trigger | every push and pull request |
| Permissions | `contents: read` |
| Node | 24 |
| Steps | `npm ci`, type check, all tests in `src/`, `src/sources/`, `src/web/`, browser tests in the runner's Chrome (`PLR_UI_TESTS=1`; the `demo` flow is skipped there, it needs the example PDF), extension entry load |

### `pages.yml` (live demo)

| Item | Value |
|---|---|
| Trigger | push to `main`, manual run |
| Permissions | build job `contents: read`; deploy job `pages: write`, `id-token: write` |
| Node | 24 |
| Build | `npm ci`, `node src/web/demo-hosts.test.ts`, `node src/web/demo-replay.test.ts`, example PDF cache, `node src/web/demo-build.ts _site --pdf-cache .demo-pdf-cache`, upload of `_site` |
| Deploy | `actions/deploy-pages` |

- The build output is never committed.
- Example PDF cache: `actions/cache`, key from the hash of `src/web/demo/example/*.json`. The build fetches the PDF from the recorded publisher address and stops on a SHA-256 mismatch.
- GitHub setting needed once: Pages → Source "GitHub Actions".

## Live demo

The unchanged browser interface with its server running in the visitor's browser. No bundler.

| Part | Role |
|---|---|
| `src/web/demo-build.ts` | `node src/web/demo-build.ts <out-dir> [--pdf-cache <dir>]`: copies every module reachable from `demo/worker.ts` with types stripped, `.ts` imports rewritten to `.js`, Node modules mapped to shims |
| `src/web/demo/worker.ts` | starts `server.ts` in a Web Worker; plays back the recorded paper chat; no model |
| `src/web/demo/capture.ts` | turns one real paper chat (conversation + report JSON) into `example/<name>.json`; machine paths replaced by `{PDF}` |
| `src/web/demo/example/blanch-2026.json` | the recorded example (Blanch et al. 2026, CC BY 4.0), with PDF address and SHA-256 |
| `src/web/demo/runtime/boot.js` | page start: registers the Service Worker, starts the server in a SharedWorker (dedicated Worker as fallback), loads `static/app/main.js` from the folder of the build version |
| `src/web/demo/runtime/worker-boot.js` | worker entry: Node globals, persisted files, server start |
| `src/web/demo/runtime/sw.js` | Service Worker: hands `api/`, `files/`, `pdf/` requests to the worker |
| `src/web/demo/runtime/shims/` | stand-ins for `node:fs` (in memory, mirrored to IndexedDB), `node:http`, `node:path`, `node:crypto`, buffer, globals, small modules |
| `src/web/demo-hosts.test.ts` | privacy guard: every URL host in the shipped demo code must be on a fixed list; no external script, stylesheet or font |
| `src/web/demo-replay.test.ts` | playback over the committed example; no machine path or contact address in it |

Build output:

| Path | Content |
|---|---|
| `index.html` | the interface page, started by `v/<hash>/runtime/boot.js` |
| `sw.js` | the Service Worker (at the root, so its scope is the whole demo) |
| `static/` | page parts, styles, the PDF viewer and `pdfjs.mjs` |
| `v/<hash>/runtime/`, `v/<hash>/app/src/` | runtime and converted modules |
| `v/<hash>/static/` | the page's modules (`app/`) and the notes editor they load (`notes.js`, `notemd.mjs`) |
| `examples/` | the example JSON and its PDF |

- `<hash>` is a content hash of the code. The page's modules import each other by file name, so they lie in the versioned folder; `style.css` carries `?v=<hash>`. A new build never mixes with a cached old one.
- `package.json` `files` excludes `src/web/demo/`, `src/web/demo-build.ts`, `src/web/uitest/`, `src/**/*.test.ts` and `src/fixtures/`.

## Dependencies

A user install pulls nine small packages and runs no install scripts:

| Package | Role |
|---|---|
| `fast-xml-parser` | parses arXiv Atom responses |
| `unpdf` | PDF text extraction (pdf.js bundled, no further dependencies); also serves pdf.js to the browser PDF viewer |
| `fast-xml-builder`, `strnum`, `anynum`, `is-unsafe`, `xml-naming`, `path-expression-matcher`, `@nodable/entities` | internal helpers of `fast-xml-parser` |

- `unpdf` is loaded only through `loadUnpdf()` in `src/pdfjs-find.ts`. It first installs a `Math.sumPrecise` polyfill on Node versions without it; pdf.js needs it while parsing fonts, else ligatures such as "fi" vanish from the extracted text.

## Browser server routes

Defined in `src/web/routes/*.ts`, one table `"METHOD /api/path"` -> answer per file; `src/web/server.ts` checks the key and hands the request over.

Access:

- Host header must be `127.0.0.1`, `localhost` or `[::1]` with the server's port.
- `?token=` sets the `plr_token` cookie (HttpOnly, SameSite=Strict) and redirects to the clean address. Afterwards the cookie or a `Bearer` header counts.
- A `GET` without the key that accepts `text/html` gets an HTML page explaining how to open the full address. Other requests get a JSON 401.

Pages and files:

| Method | Path | Purpose |
|---|---|---|
| GET | `/`, `/index.html` | the interface page |
| GET | `/static/pdfjs.mjs` | pdf.js from `unpdf` (draws the pages) |
| GET | `/static/pdfjs/*` | pdf.js worker and image decoders, unchanged from `pdfjs-dist`. Same version as in `unpdf`: replace both together (`src/web.test.ts` checks it) |
| GET | `/static/*` | interface files |
| GET | `/files/<stage>/<name>` | output files; synthesis pages re-rendered with `/pdf/` links; search reports without tick column and paste steps; `network.html` rendered from code |
| GET | `/pdf/<name>` | a library PDF |
| GET | `/notes/<folder>/img/<file>` | an image of a paper note |

API:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/state` | server, model and source state |
| GET | `/api/address` | full address with token (for another browser) |
| GET | `/api/events` | SSE stream: `snapshot`, `line`, `job`, `dialog`, `history`, `index` |
| GET | `/api/jobs` | job snapshot |
| POST | `/api/jobs/<id>/cancel`, `/api/jobs/cancel` | stop one job / the running jobs |
| GET | `/api/runs` | search runs, reports, chat sessions |
| GET | `/api/runs/cards` | result cards of one run |
| GET | `/api/runs/facts` | provenance behind a flow diagram |
| POST | `/api/runs/report` | search report or PRISMA diagram from the filtered list |
| GET | `/api/author` | author window (OpenAlex via the card's work, ORCID) |
| GET, PUT | `/api/notes` | a paper's note (Markdown body, background) |
| POST | `/api/notes/image` | store an image of a note (`?base=&page=`) |
| GET | `/api/notes/list` | bases that have a note |
| GET | `/api/notes/entries` | History list of notes: paper folders and collections with key, label, last change, image count; `open` null when the paper left the library |
| POST | `/api/notes/delete` | `{key}` (folder name from the list or `@<id>`): delete one note (a collection keeps its notebook) |
| POST | `/api/notes/clear` | delete every listed note |
| POST | `/api/notes/proofread` | AI corrector: `{text, mode: spelling\|wording}` -> `{ok, corrected, diff, changes}` or `{ok: false, reason}` (409 without a model) |
| POST | `/api/notes/check` | AI content check: `{base, text}` (one statement, `base` = PDF basename or `@<collection id>`) -> `{statement, verdict: supported\|contradicted\|not_found, cited, quote, passages: [{base, title, page, text, phrase}], numbers: [{value, inPaper}], withdrawn?}` (409 without a model, 413 over 700 characters) |
| GET | `/api/notes/export` | a note as one file (`format=md\|html`, images inside; `inline=1` for the print view) |
| GET | `/api/paper` | paper info window (library record + OpenAlex) |
| GET | `/api/library` | library papers, folders, indexing state |
| POST | `/api/search/variants` | model query variants |
| POST | `/api/search/blocks` | keyword blocks of a request (own words or `mode: "synonyms"`, `fresh`) |
| POST | `/api/search/journals` | journal facets |
| POST | `/api/search/authors` | author facets |
| POST | `/api/search/author-lookup` | author name autocomplete |
| POST | `/api/search/code-topics` | awesome-list topics |
| POST | `/api/search/run` | start a search job |
| GET | `/api/selection/candidates` | download candidates of a run |
| POST | `/api/selection/run` | start a download job |
| POST | `/api/index` | index the library |
| POST | `/api/report` | start a synthesis report job |
| GET | `/api/chat/sessions` | chat sessions with PDF links |
| POST | `/api/chat/session` | switch or start a chat session |
| POST | `/api/chat` | one chat round |
| POST | `/api/chat/report` | one-paper session report |
| POST | `/api/chat/examples` | model-worded example questions |
| GET | `/api/dialog` | dialog view |
| POST | `/api/dialog/answer`, `/api/dialog/restart`, `/api/dialog/new` | drive the dialog state machine |
| GET | `/api/history` | conversation list |
| POST | `/api/history/open`, `/api/history/delete`, `/api/history/clear` | open, delete, clear conversations |
| POST | `/api/work/reveal` | `{kind: chat\|notes\|notebook, base?}`: show that part of the paper's or collection's folder in the file manager |
| GET, POST | `/api/paper/pdf-copy` | is the PDF of `base` in its paper folder; copy it there |
| POST | `/api/collections/rename` | `{key, name}`: name a collection, its folder is renamed after it (409 while its notebook runs) |
| POST | `/api/work/move` | `{path}`: move `papers/` and `collections/` there (`""` = back into the store); 409 while a job or a notebook runs |
| POST | `/api/blocks/clear` | forget saved keyword blocks |
| POST | `/api/indexes/clear` | delete all indexes |
| POST | `/api/reveal` | show a known folder in the file manager |
| POST | `/api/library/upload` | dropped PDFs into `inbox/` |
| POST | `/api/library/pick-files`, `/api/library/import` | upload button: system file window, copy of chosen files |
| GET | `/api/folders` | PDF folders |
| POST | `/api/folders/pick`, `/api/folders/add`, `/api/folders/remove` | folder window, add, remove |
| GET | `/api/settings` | settings view |
| POST | `/api/settings` | save settings |
| POST | `/api/settings/key` | save or remove one API key (write-only) |
| POST | `/api/settings/pull-embed` | fetch the embedding model |
| GET | `/api/models` | models offered by a server address |
| POST | `/api/stop` | stop the server |

- Every engine call is injectable (`WebDeps`) for offline tests.
- Server options: `backgroundIndex` (CLI and Pi command), `basePath`, `demo`, `chatReplay` (live demo).

## Web / RPC clients

- Pi web frontends drive Pi in RPC mode. There every wizard runs as a chain of modal dialogs: one select or editor per step, form tabs as a field menu.
- Result cards are a terminal feature. A finished command run hands its text to the agent for one verbatim chat answer.
- Progress widgets are invisible in clients that do not render them.
- Some clients report an empty editor save as cancelled. The dialog chain never treats an editor cancel as a run abort; cancelling is the Cancel row of a select step.

## Conventions

- No language model in the citation path. A model may shape a query or write prose over numbered excerpts; fixed code inserts and validates every citation.
- Gates, validation and state live in code, not in instructions to the agent. Every stage has an agent-free slash command.
- Third-party behaviour (Pi's TUI, pdf.js, the source APIs) is proven against the code or service that actually runs.
- Plain, emoji-free output.

## Module map

Adapter and engine of a stage share their basename.

<details>
<summary>Search</summary>

| File | Holds |
|---|---|
| `extensions/search.ts` | `pi-literature-search` tool + `/lit-search`: intake wizard (tabs, variant suggestions via the Pi model, journal/author loaders), digest card, download question |
| `src/search.ts` | run orchestration: per source and query fetch, pipeline steps, payload, source failures |
| `src/doilist.ts` | a request of identifiers only (DOIs, arXiv ids): `parseDoiList`, `lookupDoiList` at OpenAlex |
| `src/sources/arxiv.ts`, `crossref.ts`, `openalex.ts`, `semanticscholar.ts` | one client per source: query building (booleans, author scope), record normalization. OpenAlex also: facets, abstract reconstruction, access classification (`accessFromWork`, `lookupAccessByDoi`), author window lookups (`lookupWorkAuthors`, `lookupAuthorFacts`). CrossRef also: data links (`lookupDataLinksByDoi`, `DATA_ARCHIVES`) |
| `src/sources/datacite.ts` | DataCite related identifiers (`lookupDataciteLinks`, `dataLinksFromRelated`); combined CrossRef + DataCite lookup (`lookupAllDataLinks`); software search for the `datacite-software` code source (`searchSoftware`, `dataciteBlockQuery`, `parseSoftwareHits`) |
| `src/sources/websearch.ts` | the user's own web search engine for the `web-search` code source: SearXNG (`searxngUrl`) or Exa (`exaApiKey`); `webEngine`, response parsers |
| `src/sources/orcid.ts` | current employments from the public ORCID record (`lookupOrcidEmployments`, `currentEmployments`) |
| `src/sources/polite.ts` | shared request spacing, timeout, retry on rate-limit answers |
| `src/sources/github.ts` | GitHub: code-source pacer, aggregator-name filter, repository search, raw README fetch |
| `src/sources/huggingface.ts` | Hugging Face Papers search (arXiv id + linked repository; undocumented API, shape pinned) |
| `src/sources/ecosystems.ts` | repos.ecosyste.ms (repository created date) and awesome.ecosyste.ms (lists by topic) |
| `src/snowball.ts` | citation searching from seed papers at OpenAlex (`runSnowball`, `seedDois`, `seedLabel`, `MAX_CITING_PER_SEED`); runs as source `snowball` inside `runSearch` |
| `src/snowmerge.ts` | snowball as an extension of a finished run (`mergeSnowball`, `payloadKeys`, `seedKey`): browser Snowball button and the terminal `snowball 1 3` |
| `src/codesearch.ts` | code-first searchers (hf-papers, github-readme, awesome-lists, gee-github, datacite-software, web-search): repositories first, identifiers from READMEs, resolution at arXiv / OpenAlex, date gate |
| `src/pipeline.ts` | junk filter, deduplication, term matching, block labels with evidence, metadata filters, abstract gate |
| `src/verify.ts` | trust gate: DOI / arXiv ID resolution over HTTP |
| `src/enrich.ts` | OpenAlex lookup (cites, venue, abstract), journal citedness, author metrics, code links from abstracts, data links, access status (batched) |
| `src/intake.ts` | query parsing: block expressions, derived blocks, stopwords, prose detection, variant prompts and parsing, synonym caps, year ranges |
| `src/render.ts` | results page: tables, sorting, BibTeX, access markers, download steps, search documentation, PRISMA diagram, footnotes |
| `src/network.ts` | the citation-graph page (`network.html`) |
| `src/digest.ts` | agent-facing digest and transcript card text |
| `src/output.ts` | output folders and collision-safe file names |

</details>

<details>
<summary>Selection</summary>

| File | Holds |
|---|---|
| `extensions/selection.ts` | `pi-literature-selection` tool + `/lit-selection`: identifier, email, folder and consent dialogs, report widget (`gatedSelection`, `showSelectionReport` also serve `/lit-search`) |
| `src/pick.ts` | paper pick after a search (terminal and browser): candidates from a payload, the typed answer (report line, row numbers, identifiers, `all`, `code`) |
| `src/selection.ts` | identifier parsing, access gate, resolver chain (record link → OpenAlex locations → Unpaywall → `citation_pdf_url` behind robots.txt → arXiv), `%PDF` check, file naming, report |

</details>

<details>
<summary>Synthesis</summary>

| File | Holds |
|---|---|
| `extensions/synthesis.ts` | `pi-literature-synthesis` tool + `/lit-synthesis`: wizard, answer/report cards, paper chat, HTML-write gate, embedding-model dialog |
| `extensions/pi-model.ts` | the Pi model through Pi's model registry: completion calls, the synthesis backend's generate half, the browser's session provider (own model choice, never `setModel`) |
| `src/synthesis.ts` | engine: chat rounds, reports, prompts, citation gate (marker validation, reference insertion), report assembly |
| `src/retrieve.ts` | retrieval: query variants, lexical layer, embedding ranking, union, per-paper minimum |
| `src/extract.ts` | PDF text extraction, cleanup, bibliography cut, chunking, highlight-phrase check |
| `src/pdfjs-find.ts` | port of the PDF viewer's find normalization (guarantees highlights) |
| `src/notemd.ts` | paper notes as blocks, Markdown and HTML (no imports; browser copy `static/notemd.mjs`) |
| `src/web/proofread.ts` | the notepad's AI corrector: prompts per mode, language detection, reply cleanup, token diff, gates per mode |
| `src/web/contentcheck.ts` | the notepad's content check: prompt, verdict gate (passage + verbatim quote required), number comparison by code, passages for a statement's numbers, `runCheck` over injected library, index, embedding and model |
| `src/store.ts` | the store's layout in one place: `papers/`, `collections/`, `searches/`, `inbox/`, `system/` (`storePlaces`), the places of the layout before it (`legacyPlaces`), the parts of a paper or collection folder (`workFolder`: `notes/`, `notebooks/`, `chats/`, `reports/`); folder names from the paper's record (year, first author, title words) and for collections (day, first authors, `plus<n>`), letters, digits, `_` and `-` only; one folder per paper identity (`paperIdentity`); `paper.json` (`paperFacts`) and `paper.txt` (`paperText`, the index chunks joined page by page).; paper folders on disk (`findPaperDir`, `ensurePaperDir`, `prunePaperFolder`). Used by notes, notebooks and collections; `writePaperText`; `setWorkHome` / `workHome` for a moved `papers/` + `collections/` |
| `src/layout.ts` | the store's folders of the layout before `store.ts` renamed to their new places once per process (`ensureLayout`, called when the real store root is resolved in `output.ts`); `copyTree`, `treeSize`, `moveWorkFolders` (copy, compare, then remove) |
| `src/workfolder.ts` | the folder the work on papers is kept in, for browser and terminal: `collectionForPapers` (the collection of exactly these papers, made when missing), `workFolderForPapers`, `reportDirs`, `reportPathIn`, `paperReportPath` |
| `src/migrate.ts` | one-time move from the layout before `papers/` at the web server's start: notes, notebook folders and id-named collections are copied to their new folders, marked, then set aside under `<store>/system/old-layout/`; two notes of one paper are joined; `system/migration.log` |
| `src/notes.ts` | paper notes on disk: `<store>/papers/<paper>/notes/notes.md` + `img/` (the paper folder from `store.ts`, shared by every copy of the paper), image type check; the same functions on any folder (`NoteHome`) for a collection's note |
| `src/collections.ts` | shared folders over several papers ("collections" in code): `<store>/collections/<name>/collection.json` (id, name, members by base with DOI and title), id from a given stem or the name, the folder named apart from the id (`collectionDir` finds it by the id inside), members found again by DOI, create / update / delete |
| `src/notebook.ts` | paper notebooks on disk: `<store>/papers/<paper>/notebooks/`, notebook names, starter notebook (PEP 723 header, setup cell, marked head cell), head-cell rewrite, AGENTS.md (playbook form) and PROGRESS.md template, methods.md name, marimo's per-process configuration; a collection's head, method text and AGENTS.md |
| `src/outline.ts` | a paper's sections from its PDF: bookmarks, else numbered heading lines, else pages; text, page, words, proposed ticks (title words, then refineTicks: gaps between ticked siblings, no checking/place sections, nothing after the results heading) |
| `src/corpus.ts` | corpus PDFs (`libraryFiles`), library matching, embedding-index cache |
| `src/library.ts` | recursive capped walk of PDF folders, `inbox/`, `meta/` twins by path hash |
| `src/bibtex.ts` | BibTeX export: entries from doi.org (registry), Google-Scholar keys, tidying, record fallback, cache |
| `src/folderfix.ts` | a renamed or moved PDF folder found again (`findMovedFolder`), twins and `paper.json` carried along (`moveFolderRecords`) |
| `src/folderpick.ts` | system folder and file windows (zenity/kdialog, osascript, PowerShell), no shell |
| `src/adopt.ts` | adoption of loose PDFs: identifier from the PDF text, verified by lookup |
| `src/protocol.ts` | protocol files of validated rounds, sticky scope per session |
| `src/doctor.ts` | embedding-model probe and Ollama fetch |
| `src/llm.ts` | HTTP client for model backends (Ollama and OpenAI dialects, roles, thinking, model lists) |
| `src/pisession.ts` | current Pi session id for the CLI |

</details>

<details>
<summary>Web interface</summary>

| File | Holds |
|---|---|
| `extensions/web.ts` | `/pi-literature-review` command (`stop`, `--port`, `--no-open`), browser launch, close on `session_shutdown` |
| `src/web/server.ts` | node:http server: start, access checks (key, host name), error answers, hand-over of each request to the routes |
| `src/web/parts/`, `src/web/routes/` | the server's parts with state and its routes (table below) |
| `src/web/dialog.ts` | chat dialog as a pure state machine: fixed question order and wording, chips, free-text parsers, `reduce(state, event, ctx)` returning state and effects |
| `src/web/help.ts` | question channel: fixed help text per step, navigation intents and chips, small-talk check |
| `src/web/beyond.ts` | answers from beyond the chat's papers: prompts and code gates for the model's memory (identifiers removed, publication mentions listed) and the web (search request, links only from the engine's results) |
| `src/web/examples.ts` | model-worded example questions for the paper chat, checked by fixed rules |
| `src/web/keywords.ts` | author keywords from a paper's first pages, for the example questions |
| `src/web/results.ts` | result cards of a run and the list filters applied for a report; no model |
| `src/web/indexer.ts` | background indexing of the library, one PDF at a time, paused while a chat or report runs |
| `src/web/jobs.ts` | concurrent jobs (`MAX_RUNNING` 3; selection, index, pull, check run alone), abort, progress buffer |
| `src/web/history.ts` | conversation history: one JSON snapshot per conversation next to the config (`PI_LITERATURE_REVIEW_HISTORY`) |
| `src/web/blockcache.ts` | saved keyword blocks per request text and mode (`PI_LITERATURE_REVIEW_BLOCK_CACHE`) |
| `src/web/sse.ts` | Server-Sent Events framing and keepalive |
| `src/web/files.ts` | listings of runs, library, index state, reports, chat sessions; safe file names |
| `src/web/intake.ts` | posted search form as `SearchOptions` + filters |
| `src/web/open.ts` | open the browser or a folder without a shell |
| `src/web/static-gen.ts` | writes `static/pdfjs-find.mjs` from `src/pdfjs-find.ts`, `static/notemd.mjs` from `src/notemd.ts` and `static/cardfilter.mjs` from `src/web/cardfilter.ts` |
| `src/web/cardfilter.ts` | the list filters of a results page as one rule for server and page (no imports besides types) |
| `src/web/marimo.ts` | marimo processes per notebook (uvx, free port, token, readiness, idle stop, at most 3), bubblewrap arguments, uv / bwrap checks, system terminal |
| `src/web/nbrelay.ts` | the notebook relay: marimo's OpenAI requests to the Coding Notebook LLM (system messages merged, thinking level and budget, loop stop, prepare/onReply hooks for trimming, the server's counts (usage, llama.cpp timings) for the context display, onEnd = how each request ended, text bridge for non-OpenAI Pi models without tools) |
| `src/web/relaylog.ts` | the relay's log `system/logs/notebook-relay.log`: one line per request (time, notebook, model, status, ending, tokens, seconds, error), older half dropped past 512 KB |
| `src/web/nbcontext.ts` | context of the notebook chat: the model's window (Pi data or the local server), token estimate corrected by the server's count, staged trimming with a stage kept per chat, marimo's cell updates folded into the first question when turns are left out, the parts of a request (instructions, method sections, tools, cells, conversation) |
| `src/web/marimo-probe.ts` | upgrade probe for a marimo version (`node src/web/marimo-probe.ts [version]`; needs uv and the network) |
| `src/web/static/` | `index.html`, `app/` (the page's modules, table below), `style.css`; `pdfview.html` + `pdfview.js` (PDF viewer with passage highlight); `prisma.html` (diagram viewer); `pdfjs-find.mjs` (generated) |
| `src/provider.ts` | model provider interface and the endpoint provider for standalone use |

</details>

<details>
<summary>The server's parts and routes (<code>src/web/parts/</code>, <code>src/web/routes/</code>)</summary>

`startWebServer` makes the parts in this order; each gets the earlier ones it needs and keeps its state to itself.

| Part | State | Content |
|---|---|---|
| `parts/core.ts` | port | options, store place, engine calls (`WebDeps`, `realWebDeps`), job runner, open pages (SSE), file addresses, the marimo manager, HTTP helpers (`json`, `readBody`, `HttpError`), `Routes` |
| `parts/library.ts` | remembered paper list, embedding check, background indexer | library list, moved folders, PDF intake, index state, a paper's facts |
| `parts/workfolders.ts` | remembered folder per chat | folder of a paper or collection for chats, reports, notes, notebooks; History entries of notes and notebooks |
| `parts/jobstarts.ts` | chat session id | keyword proposals by the model; start of search, download, paper chat, reports |
| `parts/conversation.ts` | dialog, its id and times, parked conversations | dialog view, saving, History, effects of a dialog step, job outcomes |
| `parts/status.ts` | none | page state: models and whether they answer, notebook model |
| `parts/notebooks.ts` | outlines, context states and windows | subject of a notebook, outline, chosen sections, context window |

| Routes file | Routes |
|---|---|
| `routes/library.ts` | `/api/library*`, `/api/folders*`, `/api/indexes*`, `/api/index`, `/api/paper*`, `/api/reveal` |
| `routes/dialog.ts` | `/api/state`, `/api/address`, `/api/events`, `/api/jobs*`, `/api/dialog*`, `/api/history*`, `/api/blocks/clear` |
| `routes/chat.ts` | `/api/chat*`, `/api/report` |
| `routes/notes.ts` | `/api/notes*` |
| `routes/notebook.ts` | `/api/notebook*`, the relay `/nb-llm/` |
| `routes/collections.ts` | `/api/collections*`, `/api/work/*` |
| `routes/search.ts` | `/api/search/*`, `/api/runs*`, `/api/author`, `/api/bibtex`, `/api/selection/*` |
| `routes/settings.ts` | `/api/settings*`, `/api/models` |
| `routes/files.ts` | everything outside `/api/`: the page's files, `/files/`, `/pdf/`, `/notes/` |

- A part hands out functions and, for a value another file changes, a getter and setter (`talk.dialog`, `starts.chatSession`, `lib.embedState`, `core.port`). Such a value is never copied into a local name.
- `POST /api/stop` and the job cancel by id stay in `server.ts`.
- `src/web.test.ts` checks the routes from outside.

</details>

<details>
<summary>The page's modules (<code>src/web/static/app/</code>)</summary>

Plain JavaScript modules, loaded by the browser as they are (no build step).

| File | Content |
|---|---|
| `main.js` | start of the page: calls the `wire...` functions in a fixed order, sets `window.plr`, loads the first state |
| `core.js` | page state, element and escape helpers, mount path, HTTP calls, toast, inline markup, common icons; imports nothing |
| `conversation.js` | messages, answers with citation marks, working lines, start screen, entry layout with typed examples, `render()`, sending answers |
| `results.js` | result cards, filters, sort, ticks; the window over the list (contact address, download, keywords) |
| `request.js` | the request box: "+" menu with its options, "@" author and journal mentions |
| `paperchat.js` | the paper chat's box: sources, report button and window, uploads, quote card |
| `panel.js` | the panel on the right: PDFs, reports, diagrams, tabs per paper, citation card, layout bar, enlarge, fold, download |
| `rail.js` | status line and thinking menu, library tree, History per stage, switch between the two stages, PDF drops, the rail's fold |
| `library.js` | PDF folders, ticks, the button bar of a row, the selection's menu, shared folders of several papers |
| `paperinfo.js` | paper info window and author window |
| `notesview.js` | notes view; loads the editor `static/notes.js` on first use |
| `notebook.js` | coding notebook view: setup window, head with model and context buttons, start and status |
| `live.js` | the SSE connection: dialog pushes, job progress, history and index updates |
| `settings.js` | the Settings window |
| `demo.js` | what only the browser demo does: install window, locked chat box, recorded example questions |

- A module only defines. What has to run once (listeners, first values, elements added to the page) stands in its `wire...` function; `main.js` calls these in a fixed order. The modules import each other in circles, which is safe only under this rule.
- A name assigned from another module needs a function in its own module (an imported name cannot be assigned).
- `src/web/ui-names.test.ts` fails on a missing import or export.

</details>

<details>
<summary>Shared</summary>

| File | Holds |
|---|---|
| `src/dialog-state.ts` + `extensions/dialogs.ts` | tabbed wizard: pure reducer and its Pi adapter (overlay, keys, paste, RPC fallback) |
| `src/config.ts` | config file and environment overrides, PDF folders, keys, model roles |
| `src/cli.ts` | standalone command line over all engines and the browser server |
| `bin/pi-literature-review.mjs` | installed command, see [Installed command](#installed-command) |
| `src/types.ts` | shared record shapes and helpers (user agent, contact email, warnings) |
| `src/cardtext.ts` | transcript cards: formatting, file links as OSC 8 terminal links where supported |
| `index.ts` | registers the three tools and the browser command |

</details>

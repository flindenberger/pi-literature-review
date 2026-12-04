# Browser interface

Both stages in the browser, on a local server: search and select with a results page, summarize and synthesize as a chat over your PDFs. The same engines as the terminal commands. The server listens on `127.0.0.1` only.

## Start from Pi

```
/pi-literature-review                  start, or show the address again
/pi-literature-review stop             stop the server
/pi-literature-review --port 8765      fixed port
/pi-literature-review --no-open        print the address only
```

- The server runs inside the Pi process. Pi prints the address with its access token.
- It stops when Pi quits, on a session change (`/new`, `/resume`, `/fork`, `/reload`) or with `stop`.
- LLM: the model selected in Pi, or the browser's own choice among Pi's models (Settings, `browserModel`). Pi's model is never changed.
- The terminal wizards keep working; the browser is a second front end.

## Start without Pi

```
npx pi-literature-review web [--port N] [--no-open] [--root DIR]
```

- Port: 37619 by default, a free port when it is taken (a second server, another program). The browser keeps its view settings per address, so the same port keeps them from start to start.
- Kept per browser: rail width, whether the rail is folded away, the rail's opened lists (History, Library, library folders; the two stage blocks start closed and open as they were left), notes text size, zoom and page view, report layout.

- Needs Node.js 22.19 or newer. `npm install -g pi-literature-review` installs the command for good; from a checkout: `node src/cli.ts web`.
- LLM: `llm.chatModel` with its address; empty = the generation model (`llm.generateModel`). Both are set under Settings.
- `--root` sets the store (same as `PI_LITERATURE_REVIEW_HOME`).
- Ctrl+C stops the server.

Models in detail: [Requirements](requirements.md). How the installed command runs TypeScript: [Development](development.md#installed-command).

## Page layout

| Area | Content |
|---|---|
| Rail (left) | Two stage blocks, library, History, status line, info, Settings, GitHub and npm links. Width draggable (10-30 rem, kept per browser; double click resets). The handle on its right border folds it away; while folded, a tab at the left screen edge (mid height) brings it back. |
| Center | Start screen, results page (stage 1) or chat (stage 2) |
| Panel (right) | Reports, citation graphs, PDFs |

- Every page load opens a new conversation on the start screen. The previous one stays in History; a running job keeps running in it.
- The package name in the rail also returns to the start screen.
- **Shift+Tab**, or a click on a stage's title in the rail, switches between search and paper work. Each stage comes back as it was left: conversation, notes or notebook, PDF page and zoom, scroll position, unsent text. After a page load both start empty. The arrow beside the title folds the block. In a window with fields Shift+Tab goes one field back; inside marimo the key belongs to marimo.
- Switching to a chat, notes or a notebook: the old view goes at once; the pulsing pi mark shows only when loading takes longer than 0.4 s, and the new view fades in.
- Narrow screens (48 rem and less, phones): one column. The rail is a drawer from the left, closed at start, opened by the menu button top left; choosing an entry or tapping beside it closes it. The panel covers the whole screen.
- Status line: model, embeddings and thinking levels. A local model or embedding server that does not answer shows a red dot (probed on every state read).

## Start screen

- Four lines build up once per browser session: "Search the literature. / Select the papers. / Summarize and synthesize." slide in, "Streamlined for local AI models" is typed. No animation with reduced motion.
- Two tiles: **search & select** and **summarize & synthesize**. Each opens a new conversation at that stage's first question, like the rail's **+ New search** / **+ New paper chat**.
- No input box on the start screen.
- A stage's first question stands alone in the middle with the input box below; the placeholder types example requests until you click or type.
- Stage 2 with an empty library says how to add PDFs.

## Search

### Request and keyword blocks

- The request box button reads **Search**. Enter or the button starts the search at once.
- The model groups the request's own words into keyword blocks (temperature 0) and adds no word. Code drops every term not in the request. A request in another language is translated once per concept.
- A typed block expression, e.g. `(river OR stream) AND (bathymetry)`, is searched as typed.
- Without a model, the request is searched at once word by word: every word must occur. If the model gives no usable proposal, these word-by-word blocks are shown for confirmation first (with **More options**: the question chain for code sources, period, journals, authors and a summary).
- Blocks are saved per request text in `system/keyword-blocks.json` next to the config file (`PI_LITERATURE_REVIEW_BLOCK_CACHE`). The same request searches with the same blocks.
- Defaults: last 10 years, 30 records per source, no code sources, all journals and authors.

### Search options

The options button (sliders) left of **Search** opens the options. A badge counts options that differ from the defaults. Pills under the box show what is set (the period always); a pill opens the menu, its × resets the option.

| Row | Control |
|---|---|
| Add synonyms | Switch. The model adds one synonym per block; the blocks open as an editor under the switch (one box per term, **+**, ×, **+ Add block**, **Propose again**). Search uses exactly these blocks. First proposal at temperature 0 and saved; **Propose again** at 0.8 with one retry. |
| Papers with code | Switch. Adds the four code sources (Hugging Face Papers, GitHub README search, awesome lists, Google Earth Engine). Awesome-list topics are chosen without a question. |
| Published | 5 / 10 / 20 years / all |
| Per source | Stepper, 30 by default, up to 50 |
| Min. citations | Number, empty = no limit |
| Journals | OpenAlex facet list for the request's blocks and period; exact names. Needs a request. Ticked journals narrow the OpenAlex fetch itself (source id); the other sources are filtered by venue name. |
| Authors | OpenAlex facet list with institutions, plus name lookup. Ticked authors are searched by OpenAlex id. Scope "on this topic" / "all their work"; position "any position" / "first author". |

- A name click in the author list opens the author window (see [Results](#results)); the box still ticks.
- **`@name`** in the request box opens a list of authors and journals (OpenAlex; arrow keys, Enter or Tab picks, Esc closes). A pick removes the text and ticks the author or journal; the box rings once, the pill lights up, and the empty box says what is picked and what Search does next. The **i** on an author row opens the author window. An unpicked name is resolved on Search: one match or one exact name is taken, otherwise the list opens. A journal needs search words or an author beside it.
- **When the model cannot be reached**, the request is searched word by word at once, as without a model (with **Add synonyms** on, the word-by-word blocks are shown for editing instead).

### DOI list

A request made only of identifiers is looked up instead of searched:

- DOIs, doi.org links and arXiv ids, separated by spaces, commas, semicolons or line breaks; up to 100.
- One OpenAlex lookup, no other source, no filters, no abstract gate. The list keeps the typed order.
- Identifiers OpenAlex does not know: "n not found" beside the paper count, the identifiers in its tooltip.
- Tick and download as from any list; Snowball works from it.

### Author-only search

Empty box plus ticked authors lists all their work ("Works by A and B"):

- All years, up to 200 records per source, no keyword blocks, no model call, no code sources.
- OpenAlex by author id; CrossRef and arXiv by name; Semantic Scholar skipped.
- Works without an abstract stay in the list.
- Names match by surname and first initial ("Carl Legleiter" = "Carl J. Legleiter"). Works of namesakes move to the dropped records ([how they are told apart](search.md#author-only-search)).

## Results

A search turns the center into a results page: the request, one working line (log on click) and the list. No chat below, no input box. A follow-up search replaces the list; earlier runs stay in `searches/` and History.

### Cards

Loaded from the run's JSON (`GET /api/runs/cards`). Per card:

- Title (link), up to three authors ("and n more" expands), year, venue, journal score
- Access badge: full text free / abstract only / restricted / unknown; citations
- Flags: **in library**, **on target**, **dropped: \<reason\>**
- Links: DOI (publisher page), arXiv, PDF (open-access file from OpenAlex), Code, Data, **Graph**; the sources; the abstract (collapsed)
- **Graph** opens the paper's citation neighborhood (`network.html`, light view) as a window. Hidden when OpenAlex lists neither references nor citing works.
- A GitHub or GitLab link deposited at CrossRef or DataCite counts as Code when the record has none.
- A tick box for download; records without DOI or arXiv id cannot be ticked.

### Filters and sort

The filter button opens a table. Filters apply instantly to the loaded list.

| Filter | Choices |
|---|---|
| Published | Last 5 / 10 / 20 years, All. A period wider than the searched window carries ↻ and, after "Start a new search?", searches again. |
| Full text | free, abstract only, restricted |
| Citations | 1+, 10+, 50+ |
| Type | Journal article, review, conference paper, conference abstract, preprint, book or chapter, other, unknown (from the OpenAlex work and source type; arXiv-only = preprint) |
| Code / data | Code, Data |
| Journal, Author | Tick lists of the names in the list, exact match, find box for long lists |
| Source | One chip per source |
| Dropped | Shows the dropped records with their reasons |

- Type, code / data, journal and author choices carry counts.
- **Clear filters** resets. **Search again with these filters** sends period and citations to the sources as a new query.
- Sort: Best match (papers matching every keyword block first, then in the order of the databases), Most cited, Newest, Journal score (highest first, papers without one last).

### Toolbar

| Button | Action |
|---|---|
| **Keywords & synonyms** | Block editor in a window (term boxes, **Propose synonyms**); tooltip names the searched blocks |
| **Add papers with code** | Same blocks again with the four code sources on; up to three awesome-list topics from the model |
| **Snowball** | Adds the papers citing or cited by the ticked papers to this list ([Snowball](#snowball)) |

**Keywords & synonyms** and **Add papers with code** ask "Start a new search?" first; both are hidden for author-only searches. While a search runs, the buttons stay in place, greyed out.

### Download

**Download n ticked PDFs** opens a window over the list:

1. Contact email for Unpaywall, only while none is configured (save it, use it once, or continue without).
2. Confirmation with notes on restricted and abstract-only papers, and the target folder: asked every time, last folder preselected, **Change ...** opens the system folder window (a typed path where none exists). The folder becomes a PDF folder.
3. Progress, then the result with **Show in the file manager** and **Back to the list**. The cards reload with library flags; ticks are cleared.

Restricted and abstract-only papers are listed with browser links, not tried. Details: [Selection](selection.md).

### Snowball

**Snowball** in the toolbar (active once papers are ticked) opens a small window: references and citing papers, only references, or only citing papers. **Add to the list** runs only the citation searching from the ticked papers; the list stays as it is and the new finds join it (ticks kept). Marks on the cards: **seed** (a paper the list rolled from), **cites Lee 2021** (this paper cites the seed), **cited by Lee 2021** (the seed cites this paper); all seeds in the tooltip. A find already in the list only gains its mark. Finds that miss the keywords are in the dropped records. Details: [Search -> Snowball](search.md#snowball-citation-searching).

### Reports from the list

Written on click only:

| Report | File |
|---|---|
| **Search report** | `<run>.html`, filtered: `<run>_filtered[_n].html` |
| **PRISMA diagram** | `<run>.prisma.svg` |

- The active filters are documented as a screening step: removed records go to the dropped table with their reason, the flow counts them.
- Reports open as a window over the list and add nothing to the page. Esc, a click beside it or the close icon returns to the list.
- In the browser, a search report hides the tick column and the "paste into Pi" steps (style added when served; the file on disk keeps them).
- The PRISMA viewer (`static/prisma.html`): PRISMA 2020 phase bands, **SVG** and **PNG** download, **Details** (request, date, raw hits per source, cap, failed or skipped sources, filters; `GET /api/runs/facts`).

### Author window

A click on an author name (`GET /api/author`):

- The author is found through the card's work (DOI, or an arXiv id's DataCite DOI) and its OpenAlex authorships, matched by surname and first initial.
- Place of work: current employment from the public ORCID record (pub.orcid.org, no key, no contact address sent). Without an ORCID at OpenAlex, an ORCID record with the same name that lists the card's DOI is used. Else OpenAlex's last known institution.
- Also: earlier institutions, works, citations, h-index, citations per year, three topics, ORCID and OpenAlex links.
- **Find all works** starts a new search for everything the author has published (no search words, all years); the current search stays in History.
- Answers are cached for six hours.

## Paper chat

### Sources

Sources are chosen in the library of the rail: tick, then pick an action from the counter (see [Selection](#selection)).

- A pill under the box names the chat's sources ("Whole library · 87 PDFs", "2 folders, 1 paper · 19 PDFs"); × clears; a click opens the library.
- The question above the box follows the sources.
- Nothing chosen: Send opens a window (your selection in the library / last sources, kept per browser / choose in the library / whole library).
- Many PDFs without an index (30 s or more at ~8 s each): a window offers "Index them and ask" or "Ask the n already indexed".
- Changing sources mid-chat adds a divider ("now 3 PDFs"); later answers and the report use the new choice.
- A chat or report looks up the identity (DOI or arXiv ID in the PDF) of its own papers only.

### Selection

A tick in the library only selects: the open chat, its sources and the PDF stay as they are.

- A tick box before every folder and paper. A ticked folder includes its subfolders; its papers show ticked. Unticking one of them inside a ticked folder keeps the rest: the folder tick becomes ticks of everything else in it. Ticking every paper and subfolder of a folder one by one ticks the folder. Every top folder ticked = whole library.
- From one selected PDF on, a counter "3 ▾" sits right of **Library**, with **×** beside it to clear all ticks. A click on the counter opens the menu:

| Item | What it does |
|---|---|
| **AI paper chat** | A new chat over the selected papers; the model answers from their passages. 2 to 8 papers: their PDFs open on the right as tabs A, B ... (A shown), and the citation marks use the same letters. One paper: the PDF on the right stays when it is that paper. |
| **AI paper report** | The same new chat, then the Report window (summary, synthesis); the report is written at once. |
| **Open notes editor** | One paper: its own notes. Several: their [shared notes](#shared-notes-and-notebooks), with their PDFs as tabs A, B ... (2 to 8 papers). |
| **Open notebook** | One paper: its own notebook. Several: their shared notebook, PDFs as tabs like the notes. |
| **BibTeX for LaTeX** | A window with one entry per paper (copies with the same DOI merged): its citation key and title, **Download references.bib**, **Copy**. Fields from the DOI registry via doi.org (`POST /api/bibtex`, `src/bibtex.ts`; cached in `system/bibtex/`, at most two requests at a time, no contact address sent); keys in the Google Scholar form (`balde2022low`: first author, year, first title word that is not a filler word; `a`, `b` on a clash); capitals inside title words braced, dashes as `--`, url and ISSN left out. A paper without a DOI or registry answer: an entry from the library record (title, authors, year), shown amber. No language model. Not in the live demo. |

- Above a chat over several chosen papers, the title bar names them all; Notes and Notebook in its switch open their shared notes or notebook.
- The two AI items carry a spark in their icon. The notes and notebook icons are the same as in the view switch and the library rows.
- The same four actions without the menu: hover a ticked paper while two or more are ticked. Its bar starts with **n selected** and acts on all ticked papers; a comb at the sidebar's edge links the ticked rows in view. An unticked paper's bar acts on that paper alone.
- Ticks stay after an action. The selection is not stored: a page reload starts without ticks.

### Shared notes and notebooks

Several selected papers share one folder for notes and notebooks (`<store>/collections/<name>/`: `collection.json`, `notes/` with `notes.md` + `img/`, `notebooks/`). The folder is named after the day it was made and its papers' first authors (`2026-11-22_Du_Isikdogan_Phan`, from four papers on `2026-11-22_Du_Isikdogan_plus5`); the id in `collection.json` names it in addresses and never changes.

- Made without asking on the first **Open notes editor** or **Open notebook** over these papers. Folder name from first authors and years (`vos2023-calvillo2025`), title from the papers' short labels ("Vos et al. 2023 · Calvillo et al. 2025").
- Found again by exactly the same set of papers: tick them again and open notes or notebook. One paper more or less is another set and another folder. Also listed under **History → Notes / Notebooks** ("2 papers").
- The notes work like a paper's notes. A clip or a quote names the paper shown on the right ("Vos 2023, p. 4"); its page link (`#pdf=<base>&page=N`) opens that paper's PDF. **Insert paper details** adds one paragraph per paper.
- The notebook: see [Paper notebooks](notebook.md#several-papers).
- A renamed PDF stays a member: it is found again by its DOI.

### Library

Under **Summarize & synthesize**, order: tree, **+ Add folder**, find box.

- Tree: each PDF folder with its subfolders (a PDF folder inside another one is listed there), a legacy `lit-selection/`, and last **Added Documents** (`inbox/`). Counts per folder.
- Hover on a folder: show in the file manager, trash (removes it from the library; files stay; a folder read automatically is remembered as ignored).
- A paper reads "year authors · title", else its file name. Hover shows a small bar just right of the sidebar, level with the row, so the title keeps its width. It holds the four buttons of the selection menu and the paper info: **AI paper chat** (the PDF and its newest chat), **AI paper report** (no report yet: a new chat over this paper that writes one; with a report: opens the newest one as a window, a new one comes from the **Report** button in its chat), **Open notes editor**, **Open notebook**, **i** (paper info, also in the PDF panel head; not shown on the bar of a selection). A green dot in a button: the paper already has chats, a report, notes or a notebook. A paper report that finishes while another view is open is announced by a short note ("Paper report ready: Vos 2019"). A cut-off title shows in full after the pointer rests on the row for 1.5 s.
- A click on a paper title opens the PDF and continues its newest chat; without one, a new chat starts.
- Above a paper's chat, right of its title: a speech bubble with **+** starts a blank chat about the paper (the PDF stays); the clock lists the paper's chats (first question, date, number of questions, the open one marked) and opens the one clicked.
- Find box: keeps papers whose title, authors, year, file name or keywords hold every typed word. Esc restores the tree.
- **+ Add folder** opens the system folder window (zenity, kdialog, osascript or PowerShell).
- A PDF with a file name the library already holds (papers are keyed by file name; the earlier folder wins) is shown in its own folder too: same size = the same paper (same chats, notes, index; tooltip names the other folder), different size = struck through, not read, tooltip asks to rename the file. Folder counts count each paper once.
- A PDF folder renamed or moved in the file manager: on the next library load the folder that holds the same PDFs next to the old place is taken (`src/folderfix.ts`; the nearest missing folder on the path is matched among its siblings by the PDFs the store remembers, at least half of a sample, one clear winner). The config entry, the download folder, the metadata twins and `paper.json` follow; a short note names old and new name. Not found: the folder stays in the list struck through with **not found**, a folder button (choose the new place, `POST /api/folders/relink`) and the trash. Chats, reports and protocols keep the old paths.

Paper info window (`GET /api/paper`): authors, year, journal, type, DOI / arXiv link, citations per year, access, keywords, index state, file, abstract. OpenAlex data by DOI, a single-work lookup without credit cost, cached six hours.

### Adding PDFs

| Way | Behavior |
|---|---|
| Upload button left of the box | System "open PDF files" window (`POST /api/library/pick-files`). When the files share a folder the library does not read: **Only this file** (copied into `inbox/`, `POST /api/library/import`) or **Add entire folder** (read in place). Without a desktop window, the browser's file chooser. |
| Drag and drop anywhere | Copied into `inbox/` (`POST /api/library/upload`: `%PDF-` check, 200 MB cap). A chat over these PDFs opens. |

A PDF the library already holds byte for byte is not copied again: the library opens at it and a toast names its folder.

### Background indexing

- Every library PDF without an index is indexed, one after the other: shortly after server start, after **+ Add folder**, an upload or a download.
- PDFs put into a folder by hand are found when **Library** or one of its folders is opened, or with **Update** next to Indexes in Settings (`POST /api/indexes/update`). There is no folder watcher.
- Waits between two PDFs while a chat, report, index or download job runs.
- Rail: "indexing n/m" with a bar under **Library**. An unindexed PDF says so in its tooltip only.
- PDFs without text are not retried until the file changes.
- The index lives in `system/index/` of the store; nothing is written into PDF folders. Details: [Synthesis](synthesis.md#index).

### Answers

- Every answer comes from retrieved passages with page citations. An uncited reply is shown grey with a "no source cited" tag.
- Several papers: marks carry the paper's letter (fixed per conversation; a chosen set of 2 to 8 papers is lettered in the order of the choice, like its tabs, other papers at their first citation) and the passage number within that paper (A1, B2). Hover shows paper, page, passage, DOI and **Show in the PDF**.
- The panel shows one tab per cited paper plus the chat's report.
- Answers show prose and marks only; passage lists and provenance stay in the HTML reports.
- A short message (8 words or fewer, no "?", no question opening, no joining word) first gets a model check (20 s cap). Small talk gets a short reply without lookup; anything else, a failure or a timeout is looked up as usual.
- Quote card: a long text pasted into the box (200 characters or more, or with a line break) becomes a card above it (up to 4000 characters, × removes it); the question is sent with the quote in front of it. The notes' chat button fills the same card.
- Example questions in the placeholder come from the chosen papers' names and author keywords (`src/web/keywords.ts`), then are reworded once by the model (`POST /api/chat/examples`, no thinking, 6 s cap, code gate in `src/web/examples.ts`). Placeholder only; never part of an answer.

### Answer sources

A question is answered from one of four sources. The button under the input box chooses it for the next questions; a new chat starts with the chat's own papers.

| Title | Content comes from | How to check it |
|---|---|---|
| From this paper / From these n papers | passages of the chat's PDFs | marks open the page in the PDF |
| From your library | passages of every other indexed PDF | marks (A1, B2) open paper and page |
| From model memory | the model's memory, no passages | nothing to open |
| From the web | results of your own search engine | links W1, W2 and the list below the answer |

- Every answer starts with a head line in its source's colour that names the source; behind it stands, in grey, the running step, then what the answer used and the seconds it took. A failure turns the line red and names the reason. A click on the head line opens the job's log.
- **Ask again with** appears while the pointer is over an answer and puts the same question to another source. It does not move the button under the box.
- From your library: the chat's own papers are left out, a second PDF of one of them too. Only indexed PDFs are searched. The titles of the chat's papers (at most three) go along with the question, so "why do they use ..." carries its subject. A mark opens the cited paper in the panel.
- From model memory: one model call with the question and the papers' title, authors and year from their records. DOIs and web addresses in the reply are removed. A reply that names publications ("Vos et al. (2019)") is asked for once more without them; mentions that remain are underlined with the note "named from the model's memory".
- From the web: needs a SearXNG address or an Exa key (Settings); without one the row is greyed and opens the Settings. The model words one search request (code checks its form; else the question's own words and the title are used), the engine returns up to 10 results, the model answers from their excerpts only. A link is always the address of a result, never text of the model. The question text leaves the machine.
- Only answers from the chat's own papers go into its report.
- A chat over the whole library offers no "From your library" row (it is the first source there).
- The live demo has no source button.

### One-PDF chat

Opened from a library paper or by dropping one PDF.

- The question names the paper from its metadata.
- No buttons under questions or answers; marks are plain [n] (answers from the rest of the library carry letters).
- A fresh answer moves the open PDF to the first cited passage.
- Reopening it from History opens its PDF again.

### Report

One report per chat, from the **Report** button right of the source pill.

| Part | Content |
|---|---|
| Questions | Always included: the chat's questions answered across the papers. Answers given in the chat over the same sources are reused as they stand. |
| Summary · each paper on its own | Aim, methods, study area, results, discussion, outlook |
| Synthesis · all papers together | Agreement, differences, open points. Needs two or more papers. |

- With answers in the chat, the window's button **Write report** starts at once. Without answers, **Select** marks the choice and Send answers the typed question, then writes the report.
- Button state: dashed = none; dark border, dot (green up to date, amber when newer questions are missing) and time once written. A small arrow updates it.
- The report opens as a panel tab; nothing is added to the thread. Answer field: `chat.build {summary, synthesis}`.
- Language follows the questions (German or English); the interface stays English.
- Page layout of the report: [Synthesis](synthesis.md#report-page).

### Notes

One note per library paper, written beside its PDF.

- Open: the pen on the paper's row in the library, shown on hover (a pen on a page once the paper has a note), or the note icon in the chat/note switch above the chat while a library PDF is in the panel. The chat icon returns to the paper's newest chat.
- While the notepad is open, a paper title in the library opens that paper's note and PDF.
- Editing: as it looks (no Markdown on screen). Toolbar: undo, redo, normal text, three heading sizes, bold, italic, code, list, numbered list, outdent, indent, table tools, divider line, clip from the PDF, quote from the PDF, paper details. Pressed buttons follow the caret.
- Typing: `# `, `## `, `### `, `- `, `1. ` and `> ` at the start of an empty line start that block. Enter twice ends a list or a quote. Code: with text selected the button marks it; without, what is typed next is code until the button is pressed again.
- Indent: Tab or the indent button nests a list item under the one before it (up to three levels) or indents a paragraph (up to three steps): without a selection only its first line, with text selected the whole paragraphs; the outdent button goes back (the first-line indent first), at the top of a list out of it. Stored as nested Markdown lists (two spaces per level under `-`, three under `1.`) and, for paragraphs, two em spaces (U+2003) per step, followed by four en spaces (U+2002) per first-line step. Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y) use the notepad's own history (typing is grouped per pause; every command is a step).
- Tables: the table button opens a second row: insert a table, then (with the caret in a table) a row below, a column right, delete the row, the column or the table. Tab moves to the next cell and adds a row after the last one. Column widths follow the content (Markdown tables store none).
- Removing a table or picture: Backspace at the start of the line after it (Delete at the end of the line before it) selects it, a second press removes it; a click on a picture selects it too. A divider line goes at the first press.
- Clip: the camera button or Ctrl+Shift+S turns the PDF viewer grey with a crosshair (the dragged rectangle shows the page as it is); the dragged rectangle is drawn anew from the PDF at 3 pixels per point (at most 4000 px a side) and lands where the caret was, captioned "Author Year, p. N" with a link to the page. Esc or the button again cancels.
- Picture size: a click picks a picture, dragging the square at its lower right corner changes the width (the height follows). The width is stored in the image title (`![caption](img/p4-1.png "page 4, width 320")`).
- Arrows: typed `->`, `<-`, `<->` and `=>` become →, ←, ↔ and ⇒ (not inside code); undo gives the typed characters back. On a keyboard with a `<` key of its own (German and others) Ctrl + that key writes → and with Shift ←; elsewhere Ctrl + `>` writes → and Ctrl + `<` writes ←.
- A picked picture or table: Ctrl+C copies it, Ctrl+X cuts it, Ctrl+V puts it back at the caret (within the same note; the picture's file belongs to the note).
- The caret never rests inside a picture: it moves on to the line before or after it.
- Quote from the PDF: text selected in the viewer becomes a quote with "(Author Year, p. N)" linked to its page; a word split by a hyphen at a line end is joined again.
- AI corrector: selected text gets small buttons beside it, **spelling** (spelling, grammar, punctuation) and **wording** (alternative phrasing). The LLM runs with thinking off and is told the text's language (detected from its common small words). Fixed code (`src/web/proofread.ts`) checks the answer: a line break inside a paragraph is sent as a space (the model may join lines; a break goes only where its space is replaced); spelling allows only a correction (same paragraphs, length 70-140 %, at most about 30 % of the words changed); wording allows a rewrite but refuses another language, nearly all words replaced, a length outside 50-200 %, and any lost or new number, abbreviation or name with inner capitals or digits. A window opens at once and always reports: the changes (removed struck through, added green) with Apply or Discard, "No spelling or grammar mistakes found", or why nothing is offered. Applied word by word into the text, so bold, links and other marks stay; quotes, links, code and captions are never changed. Undo takes it back. Live demo: the buttons are greyed and open the install window.
- The buttons beside selected text come in two groups: **Writing** (spelling, wording) and **Content** (content check, chat).
- Chat: the selected text goes as a quote card above the box of the paper's chat (a shared note: the chat that is open), which then waits for the question.
- AI content check: the **Content** group's first button checks it against the paper of the notes (a shared note: against its papers), line by line. Lines shorter than three words and lines ending in a colon are left out; at most 60 lines. For each line the paper's index is searched for passages (plus passages that hold the line's numbers), and the LLM, with thinking off, names a verdict, a passage and a quote. Fixed code decides what is shown: **Supported** and **Contradicted** exist only with a passage of the paper and a quote that stands in it word for word, otherwise the line is **Not found in the paper**. Numbers are compared by code: every number of the line (two digits or more, or with a decimal point) that the cited passage does not hold is listed, with whether it stands elsewhere in the paper. The results stand in a bar under the note; a click on a page opens the passage in the PDF. The note is never changed. A line takes about 15 seconds on a small local model.
- Paper details: one button inserts title, authors, year, journal, DOI (or arXiv id) and citations, as in the paper's info window (library record; journal and citations from OpenAlex with the date of the count).
- Page: always blank. Lined and grid pages are still in the code and in a note's front matter (`background`), but not offered or shown.
- Enter starts the next paragraph on the next line, without an empty line between (lists, quotes, tables and pictures keep a line of space around them).
- Text size (in the head): 7 to 20 px (default 15); the line height follows it, headings scale with it. Zoom next to it: 50 to 200 % (Ctrl + mouse wheel steps through it), text and pictures together. Both change only the view, not the note, and are kept per browser.
- Page view (button left of the text size): the note as A4 pages with 20 mm margins, fitted to the column's width. A paragraph, list item, picture or table that does not fit the rest of a page starts on the next one; nothing is split inside. Only a view: the saved note has no page breaks, and the print export breaks pages as the browser does.
- Ctrl+B and Ctrl+I (Cmd on macOS) make bold and italic inside the notes; the browser's own shortcuts (Firefox: bookmarks, page info) do not open there.
- Paste: formatted text keeps only what a note can hold; text without structure (as copied from a PDF: one line per printed line, also when a PDF viewer wraps the lines in div or span elements) becomes paragraphs: blank lines separate them, and so does a clearly short line that ends a sentence (the printed paragraph's last line); the other lines are joined, a word split by a hyphen at a line end is joined again, PDF ligatures (ﬁ, ﬂ, ﬀ) become plain letters, list-like lines keep their breaks. Pasted images (PNG, JPEG, GIF, WebP) are stored with the note.
- Saved automatically shortly after typing. The save button in the head (or Ctrl+S, Cmd+S on macOS) saves at once and turns into a green tick briefly; Ctrl+S does not open the browser's "Save page" window while the notes are open. The button turns red when a save failed (tooltip says why; a click tries again).
- Export (arrow in the head): Markdown (.md) or web page (.html), each one file with the pictures inside as data URLs; PDF opens the print view of the web page ("Save as PDF" there); Show folder opens the note's folder (installed version only). In exports, page links become plain text.
- Live demo: notes work there too, kept in the visitor's browser (IndexedDB) like the History.

| Item | Where |
|---|---|
| Paper folder | `<store>/papers/<paper>/`, named from the paper's record: year, first author, first title words (`2019_Vos_CoastSat_A_Google_Earth_Engine_enabled`); the PDF's name when there is no record. One folder per paper: every copy of its PDF in the library shares it. `paper.json` holds title, authors, year, DOI and the paths of the copies |
| Note | `<store>/papers/<paper>/notes/notes.md`: front matter (paper, DOI, title from the library; background; updated), then Markdown |
| Images | `<store>/papers/<paper>/notes/img/`, `p<page>-<n>.png` for PDF clips, `pasted-<n>.<ext>` |
| Folder name | the paper's library name; a renamed PDF finds its note again by DOI |

Notes written before this layout (`<store>/notes/<paper>/`) move to their paper folder at the next start: copied, then set aside under `<store>/system/old-layout/`, nothing deleted. Two notes of one paper become one (the second below the first, under a heading). `<store>/system/migration.log` lists what went where.

Markdown subset: `#` to `###`, paragraphs, `**bold**`, `*italic*`, `` `code` ``, links (http, https, mailto, `#page=N`), `>` quotes, `-` and `1.` lists, GFM tables, `---`, images as `![caption](img/p4-1.png "page 4")`. An empty line between blocks is a paragraph holding `&nbsp;` (Markdown has no empty paragraph); empty lines at the end are not saved. The same module (`src/notemd.ts`, browser copy `static/notemd.mjs`) writes and reads it on both sides. Routes: `GET`/`PUT /api/notes`, `POST /api/notes/image?base=&page=`, `GET /api/notes/list`, `GET /api/notes/entries`, `POST /api/notes/delete`, `POST /api/notes/clear`, `GET /api/notes/export`?base=&format=md|html[&inline=1]`, `GET /notes/<folder>/img/<file>`.

### Notebook

A marimo notebook per paper beside its PDF: the notebook icon (page with `</>`) in the Chat | Notes | Notebook switch or on the paper's library row; the terminal button right of the switch opens a system terminal in the paper's notebook folder. Setup window (method sections from the paper's outline, packages, optional AGENTS.md), marimo's chat on the **Coding Notebook LLM**, sandbox and routes: [Paper notebooks](notebook.md).

## Conversation

Question order and wording are fixed in `src/web/dialog.ts`; the model only proposes content. Typed answers are read by fixed rules.

| Step | Question | Answer |
|---|---|---|
| Request | What are you looking for? | A sentence, keywords or a block expression |
| Blocks (no model, or on request) | Is it ok if I split your request into these keyword blocks? | Edit and confirm, or **More options** |
| Pick | Which papers do you want as PDFs? | Ticks, row numbers, DOIs, arXiv ids, `all`, `code` |
| Ask | Ask anything. Responses rely solely on passages retrieved from your sources and include exact citations. | Any question about the chosen PDFs |

### Typing and help

- On choice steps, typed text is a question unless it names a chip or is yes / no. On text steps, question-like text the parser does not recognize goes to the helper. A leading `?` forces the helper.
- The helper answers from a fixed help text per step (`src/web/help.ts`), tailored by the model (30 s cap). Without a model, the fixed text is shown and labeled so.
- Help answers carry chips from code: Continue, Edit keyword blocks, Back, Start over. The helper cannot change the search.
- A typed wish to change the keywords or the request ("change the keywords", "Suchbegriffe anpassen") reopens that question with answers kept. Decided in code.

## Jobs

- Up to three jobs run side by side. Download, index and embedding pull never twice at once.
- Each job belongs to its conversation. **+ New ...** or a History entry during a job parks the conversation; it receives the outcome and is saved. History marks it with a pulsing dot.
- The working line shows a dot and the newest progress line; a click opens the full log. Stop button on the line.
- Esc stops the open conversation's job when no window is open. Deleting a conversation stops its job.
- A stopped follow-up search returns to its list. A stopped first search offers **Search again** and **Edit search**.

## History

- One JSON snapshot per titled conversation, written atomically after every change. A chat lies with its papers: on one paper in `<store>/papers/<paper>/chats/`, on several in the `chats/` part of their collection folder (made when there is none), on a library folder ticked as a whole in `<store>/collections/folder_<name>/chats/`, on the whole library in `<store>/collections/library/chats/`. A chat whose papers change moves along. Searches lie in `searches/chats/` next to the config file (`~/.config/pi-literature-review/searches/chats/`, Windows `%APPDATA%\pi-literature-review\searches\chats\`; `PI_LITERATURE_REVIEW_HISTORY` overrides), as do chats on papers that left the library.
- Paper reports written in the browser lie in the `reports/` part of the same folder as their chat. Their address (`/files/lit-synthesis/<name>`) does not change; the name is looked up in every report folder.
- Chats and reports written before this layout move to their folders at the next start (`<store>/system/migration.log`).
- Folder buttons: the chat bar, the notes head and the notebook head each have a folder button that shows the paper's (or collection's) folder part in the file manager. The PDF panel's head has a button that copies the shown library PDF into its paper's folder (green once the copy is there; a click then shows the folder).
- A collection can be renamed in the Notes and Notebooks lists of the History (pencil): its folder is then named after the day it was made and the name. `paper.txt` in a paper folder holds the PDF's text page by page (from the index, written with the first note, chat or notebook).
- Each stage block has its own History: searches under stage 1, chats and reports under stage 2. Newest ten, the rest behind **Show all n**.
- Sorted by the start of the last search or report; opening an entry does not move it.
- Names: the request or question; "Report: ..." for reports; a one-PDF chat by its paper ("Lee and Kim 2021 · Title").
- Hover shows the entry's files next to its trash: a search's **Search report** and **PRISMA diagram** (faint = not written; the click writes the unfiltered run), a chat's **Paper report** (amber dot = newer questions missing). Files open as a window.
- Trash deletes the conversation file; reports and PDFs stay.
- Conversations from older working folders still open with their lists and reports.

### Notes and notebooks in the History

Stage 2's History has a switch **Chats | Notes | Notebooks** (the choice is kept per browser).

- **Notes**: one entry per paper and per shared folder, newest change of `notes.md` first. **Notebooks**: one entry per notebook folder with at least one notebook, newest notebook first; "3 notebooks" when there are several, a green dot while one runs.
- Names: the paper's short label ("Vos et al. 2019 · Title"), a shared folder by its title with "2 papers". Newest ten, the rest behind **Show all n**.
- Click: opens the notes or the notebook in the middle with the PDF (a shared folder with its paper tabs). A paper no longer in the library stays listed in grey (name from the folder's saved paper details) and does not open.
- Trash: a window names what is lost ("the text and 3 images", "2 notebooks") and deletes for good. Notes delete the paper's folder under `notes/` (a shared folder keeps its notebook); notebooks delete the folder under `notebooks/` (or a shared folder's `notebook/`) after stopping its marimo processes. PDFs, chats and the other kind stay.

## Report panel and PDF viewer

| Control | Action |
|---|---|
| Enlarge | Shows the panel large over the page; Esc shrinks it |
| Layout row | Paper reports over several papers: Column, Contents, Compare |
| **i** | Paper info, for a library PDF |
| Download | The file shown (a diagram as SVG, a PDF under its name) |
| New tab | The file on its own |
| Close | Hides the panel |
| Handle (right edge) | For a library PDF: folds the panel away and back; the PDF stays loaded. Hidden while the panel is enlarged |

- PDFs open in the interface's own viewer (`static/pdfview.html`, pdf.js from `unpdf`): pages and text layer, zoom, fit width, page number. Ctrl + mouse wheel (or a touchpad pinch) zooms at the pointer, a drag with the pressed mouse wheel moves the pages; the notes editor does the same in its zoom steps. It jumps to the cited page and highlights the passage in every browser.
- Synthesis reports are served with PDF links rewritten to `/pdf/<file>`; the file on disk keeps its `file://` links.

## Protection

- Binds to `127.0.0.1` only. The `Host` header must name the loopback address (DNS rebinding).
- Every request needs the random token. The first visit with `?token=` sets an `HttpOnly`, `SameSite=Strict` cookie and redirects to the clean address.
- The clean address in another browser has no cookie: a page request gets a short page explaining the full address. Info popover → **Copy link** gives it (`GET /api/address`, authorized pages only).
- API answers are `Cache-Control: no-store`.
- Files are served only from the store's stage folders and the PDF library (found by scanning, never built from the request).
- **Show in the file manager** works only for your folders: PDF folders, download folder, store, config, history and keyword-block folders.

Route list: [Development](development.md#browser-server-routes).

## Settings and keys

Settings writes `config.json` ([Configuration](configuration.md)); its path is the title's tooltip. Explanations are tooltips.

| Section | Rows |
|---|---|
| Models | **Main LLM** (search keywords, paper chat, summaries, notes corrector) + Thinking (in Pi: **Follow pi (/model)** or one of Pi's models, `browserModel`; standalone: `llm.chatModel` + address). **Generation** (synthesis reports) + Thinking (`llm.generateModel` + address, `generateThinking`). **Embedding** (finds passages, RAG) + **Fetch** for Ollama. **Coding Notebook LLM** (`notebookModel`; empty = the Main LLM; in Pi one of Pi's models, standalone a model on the Main LLM's server; thinking is picked in marimo's own model list). **Advanced**: API dialect, shared address. |
| Sources | Contact email; keys OpenAlex, Exa, Semantic Scholar, GitHub, LLM API; SearXNG address |
| Folders | **Library** (PDF folders: show, remove, **+ Add folder**); **Config & data** (the store); **Notebook sandbox** (Linux, `notebookSandbox`) |
| Saved data | Conversations (Delete all), Notes (Delete all), Notebooks (Delete all; running notebooks stop first), Indexes with size (Delete all), Keyword blocks (Forget); each with a show-folder button. Deleting notes or notebooks asks first |

- Each model row has a status dot: green = local server answers, red = it does not, grey = remote or not checked.
- Model fields list what the server offers (Ollama `/api/tags`, OpenAI-compatible `/v1/models`), with **Other ...** for free text. An unreachable server leaves a text field.
- Thinking above Off shows a red warning line. The Main LLM's thinking can also be changed in the status line at the bottom of the sidebar (click the level; same setting).
- Keys are write-only (`POST /api/settings/key`): Save key, Remove, Cancel; **Get a free key** for OpenAlex and Semantic Scholar, **Get a key** link for Exa. The page sees only set / not set.
- Delete all indexes (`POST /api/indexes/clear`) is refused while a chat, report or index job runs; the background pass rebuilds them.

## Info popover

The **i** next to the gear:

- Where data goes: sources, LLM, embeddings, citations by code, open-access downloads
- License (MIT, link to `LICENSE`)
- **Another browser**: **Copy link** copies the full address with its token
- **How to cite**: the Zenodo concept DOI, with **Copy**

## Live demo

The unchanged interface with its server running in the visitor's browser, published on GitHub Pages by `.github/workflows/pages.yml`. Build and internals: [Development](development.md#live-demo).

- Status line "Live demo · runs in your browser"; info popover says **Nothing is collected** (no account, no cookies, no tracking, no server).
- Search works: OpenAlex, CrossRef, DataCite, doi.org; code sources via GitHub, Hugging Face, ecosyste.ms. arXiv is not queried (no requests from web pages).
- History persists in the browser (IndexedDB).
- No model. Download, Settings, upload, **+ Add folder** and dropped PDFs open an install window with the two install commands and a "Get Node.js" link.
- Paper chat: the box is locked. **Try it on an example paper (Blanch et al., 2026)** ticks the recorded paper, makes it the chat's source (HESS 30, 797, CC BY 4.0) and shows three question buttons. Answers and report are played back from a real run with Qwen3.5-9B and bge-m3. Any other question opens the install window.

## Limits

- A model's reasoning is never shown.
- The terminal report option "answer in the chat only" has no browser counterpart.

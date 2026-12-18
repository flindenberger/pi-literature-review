# Changelog

All notable changes to this package are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.6.0] - 2026-12-18

The browser interface and its server are split into small modules, with
browser tests; nothing changes in how the tool is used.

### Security

- Stricter sandbox rules for code from notebooks (Linux).

### Changed

- For developers: the page script and the web server are split into
  modules (module tables in `docs/development.md`), and browser tests run
  in Chromium and Firefox.

## [0.5.3] - 2026-12-10

### Fixed

- Paper chat and reports failed on hosted models that accept only their
  default sampling temperature ("temperature is deprecated for this
  model"). Such a call is now repeated without the setting.
- Terminal: pi shows at most ten lines of a status block above the input
  and cut ours off with "... (widget truncated)". The blocks now fit, and
  their last line says where the full text is.

## [0.5.2] - 2026-12-09

A steadier PDF viewer, all works of an author, switching between the two
stages, and fixes for OpenCode models and terminal dialogs.

### Added

- Browser: Shift+Tab, or a click on a stage's title in the sidebar,
  switches between search and paper work; each comes back as it was left
  (conversation, notes, PDF page, scroll position, unsent text).
- Search results: sort by journal score.
- Author window: "Find all works" searches everything the author has
  published.

### Changed

- Notes: Shift+Tab no longer outdents; use the outdent button.
- Search results: the sort order "Relevance" is now called "Best match".

### Fixed

- All works of an author: works of other people with a similar name move to
  the dropped records.
- PDF viewer: scanned pages no longer stay white.
- PDF viewer: no empty grey panel while another PDF opens.
- Paper tabs keep their place in the PDF; a paper opened after a chat over
  several papers shows at the first click; a citation clicked again goes
  back to its passage.
- Browser: opening the library no longer holds up PDFs and clicks for
  seconds while PDFs without metadata are looked up again.
- Terminal dialogs: capital letters and shifted characters (such as `"`
  and `:`) are typed in terminals that send them as key codes, such as
  GNOME Terminal.
- Library: a PDF folder inside another PDF folder (such as a download
  folder) is listed as its subfolder, not a second time at the top.
- OpenCode models in pi (OpenCode Zen and Go) work for paper chats,
  reports and coding notebooks; OpenCode Go refused every call without
  pi's session id. Thanks to Paulo Rodrigues (@PauloFRC).
- PDFs with hidden LaTeXiT equation sources (some arXiv papers) no longer
  stop indexing; those sources are left out of the index, and indexes that
  still hold them are rebuilt once. Thanks to Paulo Rodrigues (@PauloFRC).

## [0.5.1] - 2026-12-02

Search by journal and by lists of DOIs, and a fix for libraries with a
PDF folder inside another PDF folder.

### Added

- Search: "@" in the request box finds journals as well as authors; a
  picked journal narrows the OpenAlex search to that journal.
- Search: an "i" on each author in the "@" list opens the author window.
- Search: a request of DOIs or arXiv ids only (pasted, up to 100) lists
  those papers for ticking and download; identifiers OpenAlex does not
  know are named.
- Search: after an "@" pick the request box rings once, the pill lights
  up, and the empty box says what is picked and what Search does next.
- Search: the options button left of Search shows sliders instead of "+".
- Search: the request box shows one standing hint ("@" for authors or
  journals, DOIs) instead of rotating example requests.

### Fixed

- Search: when the configured model could not be reached, the request
  stopped at a keyword-block question; it is now searched word by word at
  once, as without a model.
- Library: a PDF folder configured inside another PDF folder no longer
  lists every paper twice.

## [0.5.0] - 2026-11-30

Paper notebooks (marimo, set up from the paper's method sections), one
folder per paper in a reordered store (moved by itself at the first
start), BibTeX export, an AI content check for notes, and paper-chat
answers from the library, the model's memory or the web.

### Added

- Library: "BibTeX for LaTeX" in the selection menu writes
  references.bib for the selected papers (download or copy), e.g. for
  Overleaf. Fields come from the DOI registry; keys in the Google Scholar
  form (balde2022low); papers without a DOI get an entry from the
  library's own record.
- Notebook: a log of the model requests in
  `system/logs/notebook-relay.log` (one line each: how it ended, tokens,
  time, error), for finding out why an answer in marimo's chat broke off.
  Kept below 512 KB.
- Notebook: the relay stops an answer that loops. When the model
  repeats one line 40 times, the answer ends with a note in marimo's
  chat instead of running on until the length limit.
- Notebook: own thinking setting (Settings, Coding Notebook LLM; Low by
  default). Local servers get a thinking budget, online models that
  think their reasoning effort; "LLM (thinking off)" in marimo's model
  list still switches it off for a message.
- Notebook: the context line in the notebook head ("31k / 64k") after
  the first chat message. A chat that outgrows the model's context is
  shortened in stages (old code blocks, then old answers, then the
  oldest turns, then old tool results, also inside a long agent run);
  the first question and the last three questions always stay. Nothing is shortened when the context size is unknown.
- Notebook: marimo 0.26. Its chat (now "Ask" mode) sends the cells as
  updates inside the questions, so a local model server reuses the
  earlier conversation from its cache (seconds instead of minutes after
  a changed cell), and may call marimo's read-only tools. When the
  oldest turns are left out of a long chat, their cell updates are kept.
  Models without an OpenAI-compatible API answer in text, without tools.
- Notebook: marimo's chat and terminal agents (AGENTS.md) are asked to
  build the notebook as a recipe: a Markdown cell per method step with
  section, page and the values to set, short code cells, and a visible
  result, with a plot or map for spatial results.
- Notebook head: the notebook's model by name with its thinking level;
  a click sets the level (off / low / medium / high) or opens the
  Settings. marimo's model list holds one "LLM" entry. The context
  button stands apart and opens what the last request was made of
  (marimo's instructions, method sections, tools, cells, conversation,
  room for the answer, free, from cache).
- Sidebar: the model lines at the bottom are headed "Main models · paper
  chat, reports".
- Notebook: `methods.md` in the notebook folder holds the ticked method
  sections; AGENTS.md (now on by default) names it and gives terminal
  agents numbered steps and a `PROGRESS.md` to keep.
- Developers: `node src/web/marimo-probe.ts [version]` checks a marimo
  version against what the notebook relies on.
- Notes: AI content check. A third button beside selected text checks
  it against the paper, line by line: supported, contradicted or not
  found, each with the passage and its page (a click shows it in the
  PDF). A verdict needs a quote that stands in the paper word for word;
  numbers are compared by code and listed when the passage does not
  hold them. The note is never changed.
- Paper chat: a question can be put to four sources, chosen with a
  button under the input box: the chat's own papers (as before), the
  rest of your library (cited by paper and page), the model's memory
  (no sources) or the web through your own search engine (SearXNG
  address or Exa key; links to the pages). "Ask again with" on an
  answer puts the same question to another source. Only answers from
  the chat's own papers go into its report.
- Paper chat: every answer is a block whose head line names its source
  and shows the running step, then what the answer used and how long it
  took; a failed question shows its reason in red.
- History lists notes and notebooks: a switch Chats | Notes | Notebooks
  in the paper-chat History, entries per paper or shared folder with the
  date of the last change, open with the PDF, delete with a confirmation
  that names what is lost. Settings → Saved data counts notes and
  notebooks, each with Delete all.
- Notes editor: text size (7 to 20 px) and zoom (50 to 200 %) in the
  head, kept per browser; save button and Ctrl+S, confirmed by a
  short green tick (the notes still save by themselves).
- Ctrl + mouse wheel (or a touchpad pinch) over the PDF viewer or the
  notes editor zooms that view at the pointer instead of the whole
  browser page.
- PDF viewer: dragging with the pressed mouse wheel (middle button)
  moves the pages.
- Notes editor: page view (A4 pages; a paragraph, list item, picture
  or table that does not fit starts on the next page). Only a view,
  the note stays one running text.
- Notes editor: empty lines between paragraphs are kept when a note
  is saved and opened again (they were dropped).
- Notes editor: lists sit close to the text around them (no empty
  line added above and below).
- Notes editor: Tab without a selection indents only the first line of
  the paragraph; with text selected it indents the whole paragraphs as
  before. Shift+Tab takes it back.
- Notes editor: a picked picture has a square at its lower right
  corner; dragging it changes the width, which is stored with the
  picture. A picked picture or table can be copied, cut and pasted
  with Ctrl+C, Ctrl+X and Ctrl+V within its note. The caret no longer
  comes to rest inside a picture.
- Notes editor: typed `->`, `<-`, `<->` and `=>` become arrows; Ctrl
  + the `<` key writes a right arrow, with Shift a left one.
- Clip from the PDF: Ctrl+Shift+S starts it, and the PDF pages turn
  grey while a clip is awaited.
- One folder per paper: notes and notebooks now live together in
  `papers/<paper>/` (`notes/`, `notebooks/`, `paper.json`) below the
  config folder, named from the paper's record (year, first author,
  title words). Every copy of a paper in the library shares the folder.
  Shared folders over several papers are named after the day and the
  first authors. Existing notes and notebooks move at the next start:
  they are copied, the old folders are set aside under
  `system/old-layout/`, nothing is deleted.
- The config folder is ordered by content: `papers/`, `collections/`,
  `searches/`, `inbox/`, `system/` (index, metadata, saved keyword
  blocks). The old folders (`lit-search/`, `lit-synthesis/`, `meta/`,
  `history/` ...) are renamed at the first start.
- Settings: **Papers & collections** can be moved to another folder
  (copied, compared, then removed at the old place).
- Folder buttons for chat, notes and notebook; a button in the PDF
  panel copies the PDF into its paper's folder; `paper.txt` there holds
  the PDF's text for AI tools; collections can be renamed in the
  History.
- Chats and paper reports from the browser lie with their papers too
  (`chats/` and `reports/` in the paper's or collection's folder; one
  folder for the whole library, one per library folder ticked as a
  whole). Existing ones move at the next start. Reports from the
  terminal go to the same folders.
- Notebook sandbox: the notebook can read the rest of its paper folder
  (the note), and still write only to `notebooks/`.
- The rail remembers its opened lists (History, Library, library
  folders) per browser; the two stage blocks start closed.
- The web interface asks for port 37619 first (a free port when it is
  taken), so the browser keeps its view settings from start to start.
- Sidebar status line: the Main LLM's thinking as a small menu (the same
  setting as in Settings).

- Paper notebooks: a marimo notebook per library paper beside its PDF
  (notebook icon next to Chat and Notes, and on the paper's library
  row). The setup window lists the paper's sections from the PDF; the
  ticked method sections go with page numbers into the system message of
  marimo's chat (switch on by default, changeable later), the notebook
  itself starts with the paper's title, authors and DOI. Packages to
  tick, optional AGENTS.md for terminal agents, several notebooks per
  paper.
- marimo's chat runs on the new "Coding Notebook LLM" (Settings) through a
  relay in this package: one system message for strict chat templates,
  thinking as the model server has it or switched in marimo's model
  list ("LLM", "LLM (thinking on)", "LLM (thinking off)": fixed names,
  so a model change in the Settings applies without a restart), online
  keys stay here.
- Linux: notebooks run in a bubblewrap sandbox (only the paper's
  notebook folder writable); "Notebook sandbox" in the Settings.
- Terminal button beside the view switch: a system terminal in the
  paper's notebook folder, for agents such as Claude Code or pi.
- Browser: a counter next to "Library" once papers are ticked, with a
  clear button and a menu: AI paper chat, AI paper report, Open notes
  editor, Open notebook.
- Shared notes and notebooks over several papers: one folder per set of
  papers, made on first open, found again by the same ticks. Clips and
  quotes in a shared note name their paper; the notebook lists every
  paper in the head cell and takes method sections from each.

### Changed

- Library ticks: papers and subfolders of a ticked folder are no longer
  locked (grey); unticking one keeps the rest ticked, and ticking all
  of a folder's papers one by one ticks the folder.
- Notebook setup window: only the packages are visible; method
  sections, thinking, sandbox and AGENTS.md sit under "More options"
  with "recommended" marks. The proposed method sections leave out
  abstract, validation, uncertainty, in situ data and study area, stop
  at the results heading, and fill gaps between ticked siblings.
  "More options" is grouped into notebook settings, marimo AI chat and
  terminal AI use. Method sections show estimated tokens instead of
  words, in total with the share of the model's context. AGENTS.md
  leaves out your note unless you tick it.
- Notes: the buttons beside selected text form two groups, Writing
  (spelling, wording) and Content (content check, chat). The chat button
  puts the text as a quote card above the paper chat's box; a long text
  pasted into that box becomes such a card too.
- Library: the row bar has the paper info button again. Its report
  button opens the paper's newest report when there is one, and a
  report that finishes while another view is open is announced.
- The sidebar folds away with the handle on its border and comes back
  by a tab at the left screen edge; kept per browser.
- Switching views no longer blanks the screen at once: the loading mark
  shows only after a short wait, and the library opens faster (its file
  list is cached).
- Notes editor: Enter puts the next paragraph directly on the next line
  (no empty line between paragraphs); the HTML export matches.
- Notes editor: Ctrl+B and Ctrl+I always reach the editor (Firefox
  opened its bookmarks sidebar on Ctrl+B).
- Notes editor: the coloured save dot in the head is gone (it looked
  like the model's status dot); a failed save turns the save button red.
- Notes editor: the blank / lined / grid page buttons are gone; every
  page shows blank (the choice stays in the note's file).
- Browser: a tick in the library only selects. It no longer starts a
  new chat or closes the PDF; the counter's menu says what happens
  with the selection.
- Browser: the handle at the right edge is shown whenever a library PDF
  is in the panel and folds the PDF away and back (before, it appeared
  only once the PDF was closed).
- Browser: a library paper's buttons appear as a small bar just right
  of the sidebar on hover, so the paper's title is no longer cut short.
  They are the selection menu's four (AI paper chat, AI paper report,
  notes, notebook); a green dot marks what the paper already has. A
  notebook no longer keeps its icon beside the title. The full title shows only after
  the pointer rests on a cut-off row for 1.5 s.
- Browser: above a paper's chat, two buttons right of the title: a new
  blank chat about the paper, and a list of its earlier chats (first
  question, date, number of questions).
- Browser: a chat, notes or a notebook over 2 to 8 selected papers opens
  their PDFs on the right as tabs A, B ... (A shown). The chat's citation
  marks and its report use the same letters, in the order of the choice.
- Browser: with two or more papers ticked, the bar of a ticked paper
  acts on the whole selection ("n selected"), and a comb at the
  sidebar's edge links the ticked rows.

### Fixed

- A PDF copied into a second folder of the library showed only in the
  first one; copies now show in every folder that holds them, and a
  different PDF with an already used file name is shown struck through.
- A PDF folder renamed in the file manager vanished from the library
  and its papers lost their records. The library now finds it again
  next to its old place and carries the records along; a folder not
  found stays listed with a button to point at its new place.
- Back from the notes to the chat opened the paper's older chat when the
  newest one was a report chat; a chat over exactly this paper counts
  now.
- New notebook window: the AGENTS.md preview no longer runs past the
  window's edge.
- Browser: a new chat over several selected papers showed the title of
  the PDF that was open before (and its handle at the right edge); a
  new conversation now forgets the hidden PDF.
- Library: when pi starts inside a configured PDF folder, the whole
  folder and its subfolders are read (before, only the PDFs lying
  directly in it).
- Paper chat: a PDF whose file name ends in a space before ".pdf" could
  not be asked as part of a chosen set of papers ("paper not in the
  matched library").

## [0.4.2] - 2026-11-16

### Fixed

- Browser: the PDF panel could stay white after an answer or a click on
  a paper in the library (the tab of the cited paper was removed in the
  same step that opened it); the PDF now shows at once.

## [0.4.1] - 2026-11-16

### Security

- Notes: HTML pasted into a note could run script code in the page
  (e.g. an image with an error handler, copied from a prepared web
  page). Pasted HTML is now read in an inert document; nothing in it
  runs or loads. Affected: 0.3.0 and 0.4.0.

## [0.4.0] - 2026-11-16

### Added

- Papers with code: two more code sources. "Archived software
  (DataCite)" finds code releases archived at Zenodo, figshare and
  others that match the search and reads the paper from the record or
  the repository's README; open, no key. "Web search" sends the query to
  your own search engine -- your SearXNG instance or Exa with your own
  API key (Settings) -- and reads repositories and paper identifiers from
  the hits; skipped when neither is set up. Both run with "Add papers
  with code".
- Snowball search: from ticked papers, the search follows their
  citations at OpenAlex -- the papers they cite and the papers citing
  them (up to 200 per paper) -- and adds the finds to the list; the
  list itself stays as it is. Finds that miss your keywords go to the
  dropped records. Browser: Snowball button in the results toolbar;
  terminal: `snowball 1 3` in the download question; CLI: `--snowball`.
  Cards mark seeds and finds ("seed", "cites ...", "cited by ...");
  reports name where each find came from; the PRISMA diagram counts
  citation searching separately.

### Fixed

- Live demo: a hard reload (Ctrl+Shift+R) could leave the page at
  "connecting ..." for good.
- Browser: a search started in a conversation reopened from History
  after a restart showed the status line of an older finished search.
- Browser: the result list keeps its buttons, greyed out, while a
  follow-up search runs.

## [0.3.0] - 2026-11-15

### Added

- Notes per library paper in the browser. A notepad opens in place of
  the chat while the paper's PDF stays beside it: from the pen on the
  paper's row in the library, or the chat/note switch above the chat.
- Notes are written as they look and saved automatically as Markdown
  with their images next to them (`<store>/notes/<paper>/notes.md` and
  `img/`). A renamed PDF finds its note again by DOI.
- Editor: normal text, three heading sizes, bold, italic, code, lists
  and numbered lists with nesting, indent and outdent, divider line,
  undo and redo. Blank, lined or grid page.
- Tables: inserted from the table row, with a row below, a column right,
  and deleting the row, the column or the table. Tab moves through the
  cells.
- Tables and pictures are removed with Backspace or Delete in two steps
  (select, then remove).
- Clips from the PDF: drag a rectangle over the page; the picture is
  drawn anew from the PDF and captioned with author, year and page,
  linked to the page.
- Quotes from the PDF: the selected text with author, year and page.
- Paper details in one click: title, authors, year, journal, DOI and
  citations, as in the paper's info window.
- Text pasted from a PDF becomes paragraphs: lines joined, words split
  at a line end joined again, ligatures (ﬁ, ﬂ) as plain letters.
- AI corrector for selected text: spelling and grammar, or an
  alternative wording, by the LLM with thinking off. Fixed code refuses
  answers beyond the chosen mode, in another language, or with lost or
  new numbers, abbreviations and names. A window shows every change
  before it is applied; quotes, links, code and captions never change.
- Export as Markdown or web page (one file each, pictures inside) or as
  PDF from the print view; show the note's folder.
- Live demo: notes work there too, kept in the visitor's browser; the AI
  buttons are greyed.

## [0.2.1] - 2026-11-11

### Fixed

- PRISMA diagram viewer in the browser loads only diagram files from its
  own server; other addresses in the link are ignored.
- Typed number lists ("1, 3, 7") are parsed without slowing down on very
  long input.
- A library PDF whose first page prints an older Elsevier DOI with
  parentheses (e.g. `10.1016/S0022-1694(03)00129-X`) was matched to the
  wrong paper: the DOI was cut at the first parenthesis. The whole DOI is
  read now, and a looked-up record is accepted only when its title is
  printed on the PDF's first pages.
- The start page no longer shows an empty input box for a moment while
  the page loads; a pulsing pi mark shows that it is loading.

### Changed

- Browser interface and live demo on phones: one column, the rail is a
  drawer behind a menu button, closed at start; no sideways scrolling.
- Data and code archive lookup at CrossRef asks for 100 DOIs per request
  instead of 40: a search with 200 records spends about 8 s there instead
  of about 19 s.
- Gallery image on pi.dev is a static PNG (`docs/img/gallery.png`).

## [0.2.0] - 2026-11-09

### Added

- Browser interface: `/pi-literature-review` in Pi, or without Pi
  `npx pi-literature-review web` (new `bin` entry, Node.js 22.19 or newer).
  A local server on 127.0.0.1 with an access key; two stages in the rail,
  Search & select and Summarize & synthesize, each with its own history of
  saved conversations (one JSON file each next to the configuration file).
  Documented in `docs/web.md`.
- Search & select in the browser: the request starts the search at once
  (keyword blocks from the request's own words, saved per request so a
  repeated search is the same search); results as cards with instant
  filters (period, access, type, citations, code, data, journal, author,
  source) and sort; a "+" menu for synonyms, papers with code, period,
  records per source, minimum citations, journals and authors; search
  report and PRISMA diagram written on click from the filtered list;
  citation graph per card; an author window (works, citations, h-index,
  topics, current institution from ORCID).
- Author search: narrow a topic to chosen authors, or list all their work
  (empty request), optionally as first author only.
- Summarize & synthesize in the browser: chat over one paper, chosen papers
  or folders, or the whole library; answers cite passages by paper letter
  and number (A1, B2) with a hover card; the browser's own PDF viewer opens
  at the cited page and highlights the passage in every browser. One
  report per chat (summary per paper and/or synthesis across papers) that
  reuses the chat's answers; three report layouts (column, contents,
  compare).
- PDF library from your own folders (read recursively, never written to),
  drag and drop or an upload button for single PDFs, background indexing,
  a paper info window (citations per year, venue, access, abstract).
- Settings in the browser: models per role (chat, report writing,
  embeddings) with their own thinking level, model lists from the running
  server, API keys, PDF folders, saved data. Inside Pi the browser can use
  its own Pi model without changing the terminal's.
- Optional OpenAlex API key (`openAlexApiKey`,
  `PI_LITERATURE_REVIEW_OPENALEX_API_KEY`): OpenAlex now meters requests,
  and without a key every machine behind one IP address shares one small
  daily budget. The key goes as a bearer header, never in a URL.
- Code and data links from DataCite (Zenodo and other DataCite DOIs)
  besides CrossRef.
- Live demo of the browser interface on GitHub Pages: search runs for real
  in the visitor's browser, the paper chat replays one recorded example.

### Changed

- Two stages instead of three: "Search and selection" and "Summary and
  synthesis". `/lit-search` asks after its results which papers to
  download (the copied report line, row numbers, identifiers, `all`,
  `code`; empty or Esc = later) and downloads in the same dialog.
  `/lit-selection` stays as a side entrance.
- Where files live: search results and reports go to one store, the
  folder of the configuration file (`~/.config/pi-literature-review/`;
  `PI_LITERATURE_REVIEW_HOME` moves it, `.` restores the per-project
  layout). Downloads ask for a folder on every run. Older folders in
  working directories are left in place and their PDFs are still read.
- Thinking is off by default and set per role (`thinking`,
  `generateThinking`), independent of Pi's own level.
- Model calls on the Pi model go through Pi's model registry
  (`streamSimple`) instead of the deprecated `pi-ai/compat` entry.
- Reports and the citation graph use one near-black accent; the PRISMA
  diagram follows the PRISMA 2020 phase layout.
- Documentation rewritten in a compact reference style.

### Fixed

- OpenAlex removed the work type "grant" and answered every request that
  excluded it with HTTP 400, so every OpenAlex search failed in 0.1.1.
- Picked authors no longer drop their own papers when OpenAlex writes the
  name with a middle initial.
- The `/lit-search` download question skips papers already in the library
  for `all` and `code`.

## [0.1.1] - 2026-09-28

### Added

- Gallery preview image (`pi.image`) for the Pi package gallery.
- `CONTRIBUTING.md` and `SECURITY.md`; the README's Contributing section
  links to them.

### Fixed

- README images now load on pi.dev: they are referenced by absolute
  repository URLs, since `docs/img/` is not part of the npm package.

### Changed

- Republished so that the npm search index picks the package up; version
  0.1.0 stayed unindexed and therefore missing from the gallery list.

## [0.1.0] - 2026-09-24

First public release: three tools for a local, login-free literature review
in the Pi coding agent.

### Added

- `/lit-search`: block search over arXiv, CrossRef and OpenAlex (Semantic
  Scholar with a free API key), query variants suggested by the model,
  journal and author pickers, optional code-first sources. Every DOI and
  arXiv ID is verified over HTTP. Sortable HTML results page with BibTeX,
  open-access markers, code and data links, citation graph and a
  PRISMA-2020-style flow diagram.
- `/lit-selection`: downloads of the ticked papers through legal
  open-access routes only (record link, OpenAlex, Unpaywall, publisher page
  behind a robots.txt check, arXiv), with an honest per-paper report.
- `/lit-synthesis`: grounded chat and HTML reports over local PDFs with
  page-exact citations that open the PDF at the highlighted passage;
  per-paper summaries, detail questions and an optional review synthesis.
- Command line for all three stages without Pi.

[Unreleased]: https://github.com/flindenberger/pi-literature-review/compare/v0.6.0...HEAD
[0.6.0]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.6.0
[0.5.3]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.5.3
[0.5.2]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.5.2
[0.5.1]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.5.1
[0.5.0]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.5.0
[0.4.2]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.4.2
[0.4.1]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.4.1
[0.4.0]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.4.0
[0.3.0]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.3.0
[0.2.1]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.2.1
[0.2.0]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.2.0
[0.1.1]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.1.1
[0.1.0]: https://github.com/flindenberger/pi-literature-review/releases/tag/v0.1.0

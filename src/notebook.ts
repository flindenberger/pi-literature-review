/**
 * Notebooks per paper: the notebooks/ part of a paper's folder
 * (<store>/papers/<paper>/notebooks/, see store.ts), holding marimo
 * notebooks (<author>_<year>.py, then _2, _3 ...), the choice of method
 * sections for the notebook's LLM (.llm-context.json) and an optional
 * AGENTS.md for terminal agents.
 *
 * Everything written here comes from code: the paper's details from the
 * library record, the method sections the user ticked from the PDF text
 * (with page numbers), the packages the user ticked. No model writes any
 * of it. The method sections never go into the notebook: the relay adds
 * them to the system message of marimo's chat (methodsSystemText).
 *
 * A collection (collections.ts) has one notebook folder for all its
 * papers: the head cell lists every paper, the method sections are chosen
 * per paper (LlmContext.papers).
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PaperRef } from "./notes.ts";
import { ensurePaperDir, findPaperDir, NOTEBOOKS_PART, PAPER_FACTS_FILE, paperDirs, paperFolderByDir, prunePaperFolder, readPaperFacts, storePlaces } from "./store.ts";

/** The folder's link to its paper (base, DOI, title), for renamed PDFs. */
const PAPER_FILE = ".paper.json";
export const AGENTS_FILE = "AGENTS.md";
/** The ticked method sections as a file in the notebook folder: the same
 * text marimo's chat gets, for terminal agents and for the user to read. */
export const METHODS_FILE = "methods.md";
/** Which method sections marimo's chat gets (per paper folder). */
const LLM_CONTEXT_FILE = ".llm-context.json";
/** The marimo release the notebooks are written for and started with. */
export const MARIMO_VERSION = "0.26.0";
/** Marks the head cell (the paper's details). */
export const HEAD_MARK = "# pi-literature-review: paper head";

export interface NotebookPaper {
	base: string;
	title: string;
	authors: string[];
	year: string | null;
	doi: string;
	/** Absolute path of the PDF. */
	pdf: string;
}

export interface HeadSection {
	title: string;
	page: number;
	text: string;
}

interface PackageChoice {
	id: string;
	/** Name in the dependency list (PEP 723). */
	pip: string;
	/** The import line in the setup cell. */
	importLine: string;
	/** The names the import defines (told to the notebook's LLM). */
	names: string[];
	/** Ticked in the setup window by default. */
	preset: boolean;
}

/** The packages offered in the setup window, in display order. */
export const PACKAGE_CHOICES: PackageChoice[] = [
	{ id: "numpy", pip: "numpy", importLine: "import numpy as np", names: ["np"], preset: true },
	{ id: "pandas", pip: "pandas", importLine: "import pandas as pd", names: ["pd"], preset: true },
	{ id: "matplotlib", pip: "matplotlib", importLine: "import matplotlib.pyplot as plt", names: ["plt"], preset: true },
	{ id: "scipy", pip: "scipy", importLine: "import scipy", names: ["scipy"], preset: false },
	{ id: "scikit-learn", pip: "scikit-learn", importLine: "import sklearn", names: ["sklearn"], preset: false },
	{ id: "seaborn", pip: "seaborn", importLine: "import seaborn as sns", names: ["sns"], preset: false },
	{ id: "geopandas", pip: "geopandas", importLine: "import geopandas as gpd", names: ["gpd"], preset: false },
];

/** The notebooks/ part of a paper folder (by the paper's folder name). */
export function notebooksIn(store: string, dir: string): string {
	return join(storePlaces(store).papers, dir, NOTEBOOKS_PART);
}

function readPaperFile(folder: string): Record<string, string> {
	try {
		const value = JSON.parse(readFileSync(join(folder, PAPER_FILE), "utf8")) as Record<string, unknown>;
		const out: Record<string, string> = {};
		for (const [key, entry] of Object.entries(value)) if (typeof entry === "string") out[key] = entry;
		return out;
	} catch {
		return {};
	}
}

/** The folder name of a paper that has a notebook folder, or null. */
export function findNotebookDir(store: string, paper: PaperRef): string | null {
	const dir = findPaperDir(store, paper);
	return dir && existsSync(notebooksIn(store, dir)) ? dir : null;
}

function writePaperFile(folder: string, paper: PaperRef): void {
	writeFileSync(join(folder, PAPER_FILE), JSON.stringify({ paper: paper.base, doi: paper.doi ?? "", title: paper.title ?? "" }, null, 2) + "\n");
}

/** The paper's notebook folder, created when missing; absolute path. */
export function ensureNotebookDir(store: string, paper: PaperRef): string {
	const folder = notebooksIn(store, ensurePaperDir(store, paper));
	mkdirSync(folder, { recursive: true });
	writePaperFile(folder, paper);
	return folder;
}

interface NotebookFile {
	name: string;
	/** Last change (ISO). */
	updated: string;
}

/** The marimo notebooks in a folder (Python files that define a marimo
 * app), newest first. */
export function listNotebooks(folder: string): NotebookFile[] {
	if (!existsSync(folder)) return [];
	const out: Array<NotebookFile & { time: number }> = [];
	for (const entry of readdirSync(folder, { withFileTypes: true })) {
		if (!entry.isFile() || !entry.name.endsWith(".py") || entry.name.startsWith(".")) continue;
		const file = join(folder, entry.name);
		let head = "";
		try {
			head = readFileSync(file, "utf8").slice(0, 20_000);
		} catch {
			continue;
		}
		if (!/marimo\.App\(/.test(head)) continue;
		const time = statSync(file).mtimeMs;
		out.push({ name: entry.name, updated: new Date(time).toISOString(), time });
	}
	return out.sort((a, b) => b.time - a.time).map(({ name, updated }) => ({ name, updated }));
}

/** The bases of the papers that have at least one notebook (every copy
 * of such a paper). */
export function notebookBases(store: string): string[] {
	const out = new Set<string>();
	for (const dir of paperDirs(store)) {
		const folder = notebooksIn(store, dir);
		if (!listNotebooks(folder).length) continue;
		for (const base of notebookFolderBases(folder)) out.add(base);
	}
	return [...out];
}

/** A paper's notebook folder as the History lists it. */
interface NotebookEntry {
	/** The paper's folder name below papers/. */
	dir: string;
	/** The notebooks folder (absolute). */
	folder: string;
	/** Base, DOI and title from the folder's paper file. */
	paper: string;
	/** The bases of all the paper's copies. */
	bases: string[];
	doi: string;
	title: string;
	/** Last change of the newest notebook (ISO). */
	updated: string;
	/** Notebook files, newest first. */
	files: string[];
}

/** Every paper notebook folder with at least one notebook, newest first. */
export function listNotebookEntries(store: string): NotebookEntry[] {
	const out: NotebookEntry[] = [];
	for (const dir of paperDirs(store)) {
		const folder = notebooksIn(store, dir);
		const files = listNotebooks(folder);
		if (!files.length) continue;
		const meta = readPaperFile(folder);
		out.push({ dir, folder, paper: meta.paper ?? "", bases: notebookFolderBases(folder), doi: meta.doi ?? "", title: meta.title ?? "", updated: files[0].updated, files: files.map((file) => file.name) });
	}
	return out.sort((a, b) => b.updated.localeCompare(a.updated));
}

/** A paper's notebook folder by the paper's folder name, or null unless
 * the name is a folder in papers/ that has one (no paths, nothing outside). */
export function notebookFolderByDir(store: string, dir: string): string | null {
	if (!paperFolderByDir(store, dir)) return null;
	const folder = notebooksIn(store, dir);
	return existsSync(folder) ? folder : null;
}

/** Delete a notebook folder with everything in it (notebooks, AGENTS.md,
 * the paper and LLM files). The caller stops its marimo processes first. */
export function deleteNotebookFolder(folder: string): boolean {
	if (!existsSync(folder)) return false;
	rmSync(folder, { recursive: true, force: true });
	// A paper folder left with nothing but its facts goes too.
	if (existsSync(join(dirname(folder), PAPER_FACTS_FILE))) prunePaperFolder(dirname(folder));
	return true;
}

/** A safe notebook file name inside the folder (no paths). */
export function isNotebookName(name: string): boolean {
	return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}\.py$/.test(name) && !name.includes("..");
}

/** "vos_2019": the first author's surname and the year, ASCII only. */
export function notebookStem(paper: Pick<NotebookPaper, "authors" | "year" | "base">): string {
	const first = (paper.authors[0] ?? "").trim();
	// "Vos, Kilian" or "Kilian Vos": the surname.
	const surname = first.includes(",") ? first.split(",")[0] : first.split(/\s+/).pop() ?? "";
	const ascii = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
	const year = /^\d{4}$/.test(paper.year ?? "") ? paper.year : "";
	const stem = [ascii(surname), year].filter(Boolean).join("_") || ascii(paper.base).slice(0, 40);
	return /^[a-z]/.test(stem) ? stem : `paper_${stem || "notebook"}`;
}

/** The next free notebook name for a stem: stem.py, stem_2.py, ... */
export function nextNotebookName(folder: string, stem: string): string {
	if (!existsSync(join(folder, `${stem}.py`))) return `${stem}.py`;
	for (let n = 2; ; n++) if (!existsSync(join(folder, `${stem}_${n}.py`))) return `${stem}_${n}.py`;
}

/** The chosen packages in display order (unknown ids dropped). */
export function chosenPackages(ids: string[]): PackageChoice[] {
	return PACKAGE_CHOICES.filter((choice) => ids.includes(choice.id));
}

/** Text that is safe inside a Python r"""...""" string. */
function rawString(text: string): string {
	const safe = text.replace(/"""/g, '" " "');
	return /\\$/.test(safe) || /"$/.test(safe) ? `${safe} ` : safe;
}

/** PDF text that renders as plain text in marimo's Markdown (no math, no
 * accidental headings or lists from line starts). Backslashes are escaped
 * too, so a "\" in the text cannot undo the escape that follows it. */
function plainMarkdown(text: string): string {
	return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").replace(/([\\$*_`<>])/g, "\\$1");
}

/** What OpenAlex adds to the head: journal and citation count with the
 * day it was read (null when unknown or not reachable). */
export interface HeadFacts {
	venue: string | null;
	citations: number | null;
	checked: string | null;
}

/** The Markdown of the head cell: the same details as the notepad's
 * "Insert the paper's details" (title, authors, year, journal, DOI or
 * arXiv, citations), one line each. */
export function headMarkdown(paper: NotebookPaper, facts: HeadFacts | null = null): string {
	const lines = [`# ${plainMarkdown(paper.title || paper.base)}`, ""];
	const rows: string[] = [];
	const add = (label: string, value: string) => { if (value.trim()) rows.push(`**${label}:** ${value}`); };
	add("Authors", plainMarkdown(paper.authors.join("; ")));
	add("Year", paper.year ? plainMarkdown(String(paper.year)) : "");
	add("Journal", facts?.venue ? plainMarkdown(facts.venue) : "");
	const arxiv = /^10\.48550\/arxiv\.(.+)$/i.exec(paper.doi)?.[1];
	if (arxiv) add("arXiv", `[${arxiv}](https://arxiv.org/abs/${arxiv})`);
	else if (paper.doi) add("DOI", `[${paper.doi}](https://doi.org/${paper.doi})`);
	if (facts && facts.citations !== null) add("Citations", `${facts.citations} (OpenAlex, as of ${(facts.checked ?? new Date().toISOString()).slice(0, 10)})`);
	// <br>: a line break inside one paragraph (marimo's check flags the
	// Markdown form with two trailing spaces).
	if (rows.length) lines.push(rows.join("<br>\n"));
	return lines.join("\n").trimEnd();
}

/** The head of a collection's notebook: its name, then each paper with
 * the same details as a paper's head (one paragraph per paper). */
export function collectionHeadMarkdown(name: string, items: Array<{ paper: NotebookPaper; facts: HeadFacts | null }>): string {
	const parts = [`# ${plainMarkdown(name)}`];
	for (const { paper, facts } of items) {
		const one = headMarkdown(paper, facts).split("\n");
		// "# Title" of a paper becomes a smaller heading under the collection.
		parts.push([`### ${one[0].replace(/^# /, "")}`, ...one.slice(1)].join("\n").trimEnd());
	}
	return parts.join("\n\n");
}

/** The head cell's source (marked, so it can be found again). */
export function headCell(paper: NotebookPaper, facts: HeadFacts | null = null): string {
	return headCellOf(headMarkdown(paper, facts));
}

/** A head cell holding the given Markdown. */
function headCellOf(markdown: string): string {
	return `@app.cell(hide_code=True)
def _():
    ${HEAD_MARK}
    mo.md(r"""
${rawString(markdown).split("\n").map((line) => (line ? `    ${line}` : "")).join("\n")}
    """)
    return
`;
}

/** The setup cell: marimo plus the chosen packages, imported once for the
 * whole notebook. */
function setupCell(packages: PackageChoice[]): string {
	const lines = ["import marimo as mo", ...packages.map((choice) => choice.importLine)];
	return `with app.setup:\n${lines.map((line) => `    ${line}`).join("\n")}\n`;
}

/** A new marimo notebook: dependency header (PEP 723, so marimo's
 * --sandbox builds its environment), setup cell, head cell (the paper),
 * one empty cell. `python` pins the minor version ("3.12") so later package
 * installs resolve for the Python that runs. */
export function starterNotebook(paper: NotebookPaper, packages: PackageChoice[], python: string, facts: HeadFacts | null = null): string {
	return starterNotebookOf(headMarkdown(paper, facts), packages, python);
}

/** A new notebook with the given head Markdown (a paper's or a collection's). */
export function starterNotebookOf(head: string, packages: PackageChoice[], python: string): string {
	const deps = ["marimo", ...packages.map((choice) => choice.pip)];
	const requires = /^\d+\.\d+$/.test(python) ? `==${python}.*` : ">=3.12";
	return `# /// script
# requires-python = "${requires}"
# dependencies = [
${deps.map((dep) => `#     "${dep}",`).join("\n")}
# ]
# ///

import marimo

__generated_with = "${MARIMO_VERSION}"
app = marimo.App(width="medium")

${setupCell(packages)}

${headCellOf(head)}

@app.cell
def _():
    return


if __name__ == "__main__":
    app.run()
`;
}

/** The notebook with the head cell (the paper's details) in place:
 * a marked head cell is replaced, else one is inserted before the first
 * cell after the setup cell. Everything else stays as it is. */
export function withHeadCell(source: string, paper: NotebookPaper, facts: HeadFacts | null = null): string {
	return withHeadMarkdown(source, headMarkdown(paper, facts));
}

/** The notebook with a head cell holding the given Markdown (see withHeadCell). */
export function withHeadMarkdown(source: string, head: string): string {
	const lines = source.split("\n");
	const cell = headCellOf(head).trimEnd().split("\n");
	const isCellStart = (line: string) => /^(@app\.(cell|function|class_definition)\b|app\._unparsable_cell\()/.test(line);
	const mark = lines.findIndex((line) => line.trim() === HEAD_MARK);
	if (mark >= 0) {
		let start = mark;
		while (start > 0 && !lines[start].startsWith("@app.cell")) start--;
		if (lines[start].startsWith("@app.cell")) {
			let end = mark + 1;
			while (end < lines.length && !/^(@app\.|app\._unparsable_cell\(|with app\.|if __name__)/.test(lines[end])) end++;
			while (end > mark + 1 && lines[end - 1].trim() === "") end--;
			return [...lines.slice(0, start), ...cell, ...lines.slice(end)].join("\n");
		}
	}
	const setup = lines.findIndex((line) => line.startsWith("with app.setup"));
	let at = lines.findIndex((line, index) => index > setup && isCellStart(line));
	if (at < 0) at = lines.findIndex((line) => line.startsWith("if __name__"));
	if (at < 0) return `${source.trimEnd()}\n\n\n${cell.join("\n")}\n`;
	return [...lines.slice(0, at), ...cell, "", "", ...lines.slice(at)].join("\n");
}

/** The method sections marimo's chat gets: switched on or off, the
 * ticked sections of the outline (id and title, so a changed outline
 * drops a section instead of sending another). */
interface LlmContext {
	methods: boolean;
	sections: { id: string; title: string }[];
	/** A collection's folder: the ticked sections per paper. */
	papers?: { base: string; sections: { id: string; title: string }[] }[];
}

/** The folder's choice, or null when none was saved yet. */
export function readLlmContext(folder: string): LlmContext | null {
	try {
		const value = JSON.parse(readFileSync(join(folder, LLM_CONTEXT_FILE), "utf8")) as Record<string, unknown>;
		const sectionsOf = (list: unknown) => (Array.isArray(list)
			? list.filter((entry): entry is { id: string; title: string } => Boolean(entry) && typeof (entry as { id?: unknown }).id === "string" && typeof (entry as { title?: unknown }).title === "string")
				.map(({ id, title }) => ({ id, title }))
			: []);
		const context: LlmContext = { methods: value.methods !== false, sections: sectionsOf(value.sections) };
		if (Array.isArray(value.papers)) {
			context.papers = value.papers
				.filter((entry): entry is { base: string; sections: unknown } => Boolean(entry) && typeof (entry as { base?: unknown }).base === "string")
				.map((entry) => ({ base: entry.base, sections: sectionsOf(entry.sections) }));
		}
		return context;
	} catch {
		return null;
	}
}

export function writeLlmContext(folder: string, context: LlmContext): void {
	writeFileSync(join(folder, LLM_CONTEXT_FILE), JSON.stringify(context, null, 2) + "\n");
}

/** The paper base a notebook folder belongs to ("" when unknown). */
export function notebookFolderBase(folder: string): string {
	return readPaperFile(folder).paper ?? "";
}

/** The bases of every copy of the paper a notebook folder belongs to
 * (the one it was made for first). */
export function notebookFolderBases(folder: string): string[] {
	const made = readPaperFile(folder).paper;
	return [...new Set([...(made ? [made] : []), ...(readPaperFacts(dirname(folder))?.bases ?? [])])];
}

/** The text the relay appends to the system message of marimo's chat:
 * the paper and its ticked method sections (PDF text, PDF pages). Empty
 * when no section is ticked. */
export function methodsSystemText(paper: NotebookPaper, sections: HeadSection[]): string {
	if (!sections.length) return "";
	const byline = [paper.authors.join(", "), paper.year ? `(${paper.year})` : ""].filter(Boolean).join(" ");
	const lines = [
		"## The paper this notebook works on",
		"",
		`Title: ${paper.title || paper.base}`,
		...(byline ? [`Authors: ${byline}`] : []),
		...(paper.doi ? [`DOI: ${paper.doi}`] : []),
		"",
		"Method sections, taken from the PDF text (page numbers refer to the PDF). Base code on this text; when it leaves a value open, say so instead of inventing one.",
		"",
	];
	for (const section of sections) lines.push(`### ${section.title} (p. ${section.page})`, "", section.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " "), "");
	return lines.join("\n").trimEnd();
}

/** The relay's text for a collection: each paper with its ticked
 * sections, in collection order (papers without a ticked section left out). */
export function collectionMethodsText(name: string, items: Array<{ paper: NotebookPaper; sections: HeadSection[] }>): string {
	const used = items.filter((item) => item.sections.length);
	if (!used.length) return "";
	const blocks = used.map(({ paper, sections }, index) => methodsSystemText(paper, sections).replace(/^## The paper this notebook works on/, `## Paper ${index + 1} of ${used.length}`));
	return [`# The collection "${name}" this notebook works on`, "", ...blocks.flatMap((block) => [block, ""])].join("\n").trimEnd();
}

/** The names the setup cell defines (told to the notebook's LLM). */
export function setupNames(packages: PackageChoice[]): string[] {
	return ["mo", ...packages.flatMap((choice) => choice.names)];
}

/** The building blocks of AGENTS.md the setup window offers. */
export const AGENTS_PARTS = ["paper", "pdf", "sections", "note", "rules"] as const;
export type AgentsPart = (typeof AGENTS_PARTS)[number];
/** Ticked by default: AGENTS.md is on for a new notebook, with every part. */
export const AGENTS_DEFAULT_PARTS: AgentsPart[] = [...AGENTS_PARTS];
/** The progress file terminal agents keep in the notebook folder. */
export const PROGRESS_FILE = "PROGRESS.md";

interface AgentsInput {
	paper: NotebookPaper;
	notebook: string;
	sections: HeadSection[];
	/** The user's note on the paper (Markdown), when there is one. */
	note: string | null;
	parts: AgentsPart[];
}

/**
 * The working part of AGENTS.md, after the user's small-model playbook:
 * numbered steps, a progress file as the agent's memory across context
 * compaction, the method text read from one file, marimo's own checker,
 * rules that save context. Written for any model; a large one loses
 * nothing by it.
 */
/** How a notebook is laid out: as a recipe the user can follow and check
 * step by step. Given to marimo's chat (its rules) and to terminal agents
 * (AGENTS.md). */
export const RECIPE_RULE = "Build the notebook as a recipe, one step per step of the method. Each step: a Markdown cell \"## Step n: <name>\" (what the paper does, with section and page; the values used; what the user must set), then short code cells, then a result the user can see: a number or a small table, and a plot whenever the result is an image, a line, a map or a series (draw spatial results over the image they come from). Prefer short cells over large functions.";

function workingRules(notebook: string, hasMethods: boolean, collection: boolean): string[] {
	const source = hasMethods ? `\`${METHODS_FILE}\`` : collection ? "the papers' PDFs" : "the paper's PDF";
	return [
		"## How to work",
		"",
		`1. Read \`${PROGRESS_FILE}\` first. If it names a next step, continue there (also after a context compaction) and do not re-read what it lists as read.`,
		`2. Read ${source} once.${hasMethods ? " Open the PDF only for a detail it does not hold, a few pages at a time." : ""}`,
		`3. Read \`${notebook}\` once.`,
		`4. Write the plan into \`${PROGRESS_FILE}\`: one step per step of the method, each with the values it needs and the page they come from.`,
		`5. Do one step at a time, laid out as the recipe below, then run \`uvx marimo@${MARIMO_VERSION} check ${notebook}\` and fix what it reports. Then mark the step done in \`${PROGRESS_FILE}\` and write the next one.`,
		"6. When the plan is done: stop and report what runs, what was checked with numbers, and what was not checked. Do not polish.",
		"",
		"## Rules",
		"",
		`- Do not invent data, values or page citations; when ${collection ? "a paper" : "the paper"} leaves a value open, say so and mark your assumption in a Markdown cell.${collection ? " Name the paper you take a value from." : ""}`,
		`- ${RECIPE_RULE}`,
		"- marimo: a name may be defined in one cell only; the setup cell already imports the packages. Work with the running notebook through the marimo-pair skill when it is available; otherwise edit the .py file.",
		"- Read files longer than 150 lines in parts; never read a file twice.",
		"- Never repeat a failed command unchanged: read the error, change something. The same failure twice: write it into the progress file and ask the user.",
		"- Report numbers, not adjectives.",
		"",
	];
}

/** The progress file a new notebook folder starts with (the agent fills it). */
export function progressTemplate(notebook: string): string {
	return [
		"# PROGRESS",
		"",
		`Notebook: ${notebook}`,
		"",
		"## Read",
		"(files read so far, one per line)",
		"",
		"## Plan",
		"(one line per step of the method: values and their pages)",
		"",
		"## Done",
		"(step, one line, the check that passed)",
		"",
		"## Learned",
		"(one line each: values, names, errors not to repeat)",
		"",
		"## Next step",
		"How to work, step 2",
		"",
	].join("\n");
}

/** What lies around a notebook folder (told to terminal agents). */
const AROUND_PAPER = [
	"## This folder",
	"",
	"The notebooks lie in `notebooks/` of the paper's own folder. One level up, to read but not to change:",
	"",
	"- `paper.json`: title, authors, year, DOI and the paths of the paper's PDF",
	"- `paper.txt`: the PDF's text page by page (when the paper is indexed; no figures, no reference list)",
	"- `notes/notes.md`: the user's notes on the paper, with their images in `notes/img/`",
	"- `chats/` and `reports/`: earlier questions and answers on the paper (JSON, HTML)",
	"- a copy of the PDF, when the user put one there",
	"",
	"Write only inside `notebooks/`.",
];
const AROUND_COLLECTION = [
	"## This folder",
	"",
	"The notebooks lie in `notebooks/` of the collection's own folder. One level up, to read but not to change:",
	"",
	"- `collection.json`: the collection's name and its papers",
	"- `notes/notes.md`: the user's notes on the collection, with their images in `notes/img/`",
	"- `chats/` and `reports/`: earlier questions and answers over these papers (JSON, HTML)",
	"",
	"Write only inside `notebooks/`.",
];

export function agentsMarkdown(input: AgentsInput): string {
	const { paper, parts } = input;
	const out = ["# Paper notebook", "", `This folder belongs to one paper. The marimo notebook \`${input.notebook}\` works with it.`, "", ...AROUND_PAPER, ""];
	if (parts.includes("paper")) {
		out.push("## Paper", "", `- Title: ${paper.title || paper.base}`);
		if (paper.authors.length) out.push(`- Authors: ${paper.authors.join(", ")}`);
		if (paper.year) out.push(`- Year: ${paper.year}`);
		if (paper.doi) out.push(`- DOI: https://doi.org/${paper.doi}`);
		out.push("");
	}
	if (parts.includes("pdf")) out.push("## PDF", "", `The paper's PDF: \`${paper.pdf}\` (read it for details; cite pages as the PDF numbers them).`, "");
	if (parts.includes("sections") && input.sections.length) {
		out.push("## Method sections", "", `\`${METHODS_FILE}\` in this folder holds the paper's method sections as the PDF has them (page numbers refer to the PDF):`, "");
		for (const section of input.sections) out.push(`- ${section.title} (p. ${section.page})`);
		out.push("");
	}
	if (parts.includes("note") && input.note?.trim()) out.push("## The user's note on the paper", "", input.note.trim(), "");
	if (parts.includes("rules")) out.push(...workingRules(input.notebook, parts.includes("sections") && input.sections.length > 0, false));
	return out.join("\n").trimEnd() + "\n";
}

interface CollectionAgentsInput {
	name: string;
	notebook: string;
	papers: Array<{ paper: NotebookPaper; sections: HeadSection[] }>;
	/** The user's note on the collection (Markdown), when there is one. */
	note: string | null;
	parts: AgentsPart[];
}

/** AGENTS.md for a collection's notebook folder: every paper (details,
 * PDF, ticked sections), the collection's note, the rules when ticked. */
export function collectionAgentsMarkdown(input: CollectionAgentsInput): string {
	const { parts } = input;
	const out = ["# Collection notebook", "", `This folder belongs to the collection "${input.name}" (${input.papers.length} papers). The marimo notebook \`${input.notebook}\` works with them.`, "", ...AROUND_COLLECTION, ""];
	input.papers.forEach(({ paper, sections }, index) => {
		if (!parts.includes("paper") && !parts.includes("pdf") && !(parts.includes("sections") && sections.length)) return;
		out.push(`## Paper ${index + 1}: ${paper.title || paper.base}`, "");
		if (parts.includes("paper")) {
			if (paper.authors.length) out.push(`- Authors: ${paper.authors.join(", ")}`);
			if (paper.year) out.push(`- Year: ${paper.year}`);
			if (paper.doi) out.push(`- DOI: https://doi.org/${paper.doi}`);
		}
		if (parts.includes("pdf")) out.push(`- PDF: \`${paper.pdf}\` (cite pages as the PDF numbers them)`);
		out.push("");
		if (parts.includes("sections") && sections.length) {
			out.push(`Method sections in \`${METHODS_FILE}\` (page numbers refer to the PDF):`, "");
			for (const section of sections) out.push(`- ${section.title} (p. ${section.page})`);
			out.push("");
		}
	});
	if (parts.includes("note") && input.note?.trim()) out.push("## The user's note on the collection", "", input.note.trim(), "");
	if (parts.includes("rules")) out.push(...workingRules(input.notebook, parts.includes("sections") && input.papers.some((item) => item.sections.length > 0), true));
	return out.join("\n").trimEnd() + "\n";
}

/** "shoreline_methods": a notebook file stem from a collection's name. */
export function collectionStem(name: string): string {
	const stem = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40).replace(/_+$/, "");
	return /^[a-z]/.test(stem) ? stem : `collection_${stem || "notebook"}`;
}

/** TOML basic string (JSON escapes are valid TOML escapes). */
function tomlString(value: string): string {
	return JSON.stringify(value);
}

interface MarimoConfigInput {
	/** OpenAI-compatible address of our relay (…/v1). */
	relay: string;
	/** Relay key (marimo sends it as the API key). */
	key: string;
	/** Model names offered in marimo's model picker; the first is the default. */
	models: string[];
	/** Names the setup cell defines (rule against importing them again). */
	setupNames: string[];
	/** Our stylesheet for marimo's page (colours, font). */
	cssFile?: string;
}

/** marimo's user configuration for one notebook process: chat in Ask
 * mode on our relay, the model picker, the rules (no repeated imports,
 * the recipe layout). */
export function marimoConfig(input: MarimoConfigInput): string {
	const ids = input.models.map((model) => `openai_compatible/${model}`);
	const rules = `The notebook's setup cell already imports ${input.setupNames.join(", ")}. Never import them again in another cell: marimo allows each name in one cell only. Answer with complete cells. ${RECIPE_RULE}`;
	const lines = [
		"[ai]",
		`mode = "ask"`,
		`rules = ${tomlString(rules)}`,
		"",
		"[ai.models]",
		`chat_model = ${tomlString(ids[0] ?? "")}`,
		`edit_model = ${tomlString(ids[0] ?? "")}`,
		`custom_models = [${ids.map(tomlString).join(", ")}]`,
		`displayed_models = [${ids.map(tomlString).join(", ")}]`,
		"",
		"[ai.open_ai_compatible]",
		`base_url = ${tomlString(input.relay)}`,
		`api_key = ${tomlString(input.key)}`,
		"",
		"[package_management]",
		`manager = "uv"`,
		"",
		"[runtime]",
		`watcher_on_save = "lazy"`,
		"",
	];
	if (input.cssFile) lines.push("[display]", `custom_css = [${tomlString(input.cssFile)}]`, "");
	return lines.join("\n");
}

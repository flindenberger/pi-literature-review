/** Offline tests for src/notebook.ts (paper notebooks on disk). */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	agentsMarkdown, chosenPackages, deleteNotebookFolder, ensureNotebookDir, notebookFolderBases, listNotebookEntries, notebookFolderByDir, findNotebookDir, HEAD_MARK, headMarkdown, isNotebookName, listNotebooks, marimoConfig,
	methodsSystemText, nextNotebookName, progressTemplate, withHeadCell, notebookBases, notebookFolderBase, notebookStem, readLlmContext, setupNames, starterNotebook, writeLlmContext,
	RECIPE_RULE,
} from "./notebook.ts";

const store = mkdtempSync(join(tmpdir(), "plr-nb-"));
try {
	const paper = { base: "2019_Vos_C650", title: "CoastSat: a toolkit", authors: ["Kilian Vos", "Kristen D. Splinter"], year: "2019", doi: "10.1016/j.envsoft.2019.104528", pdf: "/papers/vos.pdf" };
	const ref = { base: paper.base, doi: paper.doi, title: paper.title, authors: paper.authors, year: paper.year };
	// The paper's folder is named from its record; notebooks lie in notebooks/.
	const dir = "2019_Vos_CoastSat_a_toolkit";

	// Names: surname and year, ASCII; the next free name in the folder.
	assert.equal(notebookStem(paper), "vos_2019");
	assert.equal(notebookStem({ authors: ["Müller, Jürgen"], year: "2021", base: "x" }), "muller_2021");
	assert.equal(notebookStem({ authors: [], year: null, base: "2003 Bjerklie: rivers" }), "paper_2003_bjerklie_rivers");
	assert.ok(isNotebookName("vos_2019.py"));
	assert.ok(!isNotebookName("../vos.py"));
	assert.ok(!isNotebookName("vos.txt"));

	// The notebooks part of the paper's folder; the paper file links it to the paper.
	assert.equal(findNotebookDir(store, ref), null);
	const folder = ensureNotebookDir(store, ref);
	assert.equal(folder, join(store, "papers", dir, "notebooks"));
	assert.equal(nextNotebookName(folder, "vos_2019"), "vos_2019.py");

	// The starter notebook: pinned Python, packages, setup cell, head cell
	// with the paper only (the method sections go to the chat, not here).
	const sections = [{ title: "2.3 Shoreline detection", page: 3, text: "MNDWI with Otsu; a \"\"\" quote, $x$ and *stars*\u0000" }];
	const source = starterNotebook({ ...paper, title: 'CoastSat: a """ toolkit $x$ *y*' }, chosenPackages(["matplotlib", "numpy", "nope"]), "3.12");
	assert.match(source, /^# \/\/\/ script\n# requires-python = "==3\.12\.\*"\n# dependencies = \[\n#     "marimo",\n#     "numpy",\n#     "matplotlib",\n# \]/);
	assert.match(source, /with app\.setup:\n    import marimo as mo\n    import numpy as np\n    import matplotlib\.pyplot as plt\n/);
	assert.ok(source.includes(HEAD_MARK));
	assert.ok(!/"""[^\n]*"""/.test(source.split('mo.md(r"""')[1].split('\n""")')[0]), "no triple quote inside the raw string");
	assert.ok(!source.includes("\u0000"));
	assert.ok(!source.includes("Shoreline detection"));
	assert.match(source, /\\\$x\\\$ \\\*y\\\*/);
	// A backslash in the text is escaped itself and cannot undo the escape of "<".
	assert.ok(starterNotebook({ ...paper, title: "a \\<b>c" }, [], "").includes("# a \\\\\\<b\\>c"));
	assert.match(starterNotebook(paper, [], ""), /requires-python = ">=3\.12"/);
	writeFileSync(join(folder, "vos_2019.py"), source);
	writeFileSync(join(folder, "helper.py"), "print('not a notebook')\n");
	assert.deepEqual(listNotebooks(folder).map((file) => file.name), ["vos_2019.py"]);
	assert.equal(nextNotebookName(folder, "vos_2019"), "vos_2019_2.py");
	assert.deepEqual(notebookBases(store), [paper.base]);
	assert.deepEqual(listNotebookEntries(store).map((entry) => [entry.dir, entry.paper, entry.files]), [[dir, paper.base, ["vos_2019.py"]]]);
	assert.equal(notebookFolderByDir(store, ".."), null);
	assert.equal(notebookFolderByDir(store, "a/b"), null);
	assert.equal(notebookFolderByDir(store, dir), folder);

	// The chat's method sections: saved per folder, appended by the relay.
	assert.equal(readLlmContext(folder), null);
	writeLlmContext(folder, { methods: true, sections: [{ id: "s3", title: "2.3 Shoreline detection" }] });
	assert.deepEqual(readLlmContext(folder), { methods: true, sections: [{ id: "s3", title: "2.3 Shoreline detection" }] });
	writeLlmContext(folder, { methods: false, sections: [] });
	assert.equal(readLlmContext(folder)?.methods, false);
	assert.equal(notebookFolderBase(folder), paper.base);
	const system = methodsSystemText(paper, sections);
	assert.match(system, /^## The paper this notebook works on\n\nTitle: CoastSat: a toolkit\nAuthors: Kilian Vos, Kristen D\. Splinter \(2019\)\nDOI: 10\.1016/);
	assert.match(system, /### 2\.3 Shoreline detection \(p\. 3\)\n\nMNDWI with Otsu; a """ quote, \$x\$ and \*stars\*$/);
	assert.equal(methodsSystemText(paper, []), "");
	// "Insert paper details": the head cell goes after the setup cell, or
	// replaces a marked one; user cells stay.
	const bare = source.replace(/@app\.cell\(hide_code=True\)\ndef _\(\):\n    # pi-literature-review: paper head[\s\S]*?    return\n\n\n/, "").replace("@app.cell\ndef _():\n    return\n", "@app.cell\ndef _():\n    x = np.arange(3)\n    return (x,)\n");
	assert.ok(!bare.includes(HEAD_MARK));
	const inserted = withHeadCell(bare, paper);
	assert.ok(inserted.indexOf(HEAD_MARK) > inserted.indexOf("with app.setup:"));
	assert.ok(inserted.indexOf(HEAD_MARK) < inserted.indexOf("x = np.arange(3)"));
	assert.match(inserted, /# CoastSat: a toolkit/);
	const again = withHeadCell(inserted, { ...paper, year: "2020" });
	assert.equal(again.split(HEAD_MARK).length, 2, "replaced, not doubled");
	assert.match(again, /\*\*Year:\*\* 2020/);
	assert.ok(again.includes("x = np.arange(3)"));
	assert.match(withHeadCell("import marimo\napp = marimo.App()\n", paper), /app = marimo\.App\(\)\n\n\n@app\.cell\(hide_code=True\)/);
	assert.equal(headMarkdown(paper), "# CoastSat: a toolkit\n\n**Authors:** Kilian Vos; Kristen D. Splinter<br>\n**Year:** 2019<br>\n**DOI:** [10.1016/j.envsoft.2019.104528](https://doi.org/10.1016/j.envsoft.2019.104528)");
	const full = headMarkdown(paper, { venue: "Environmental Modelling & Software", citations: 412, checked: "2026-11-19T10:00:00Z" });
	assert.match(full, /\*\*Journal:\*\* Environmental Modelling & Software<br>\n\*\*DOI:\*\* \[10\.1016/);
	assert.match(full, /\*\*Citations:\*\* 412 \(OpenAlex, as of 2026-11-19\)$/);
	assert.match(headMarkdown({ ...paper, doi: "10.48550/arxiv.2101.00001" }), /\*\*arXiv:\*\* \[2101\.00001\]\(https:\/\/arxiv\.org\/abs\/2101\.00001\)/);

	// AGENTS.md: material by the ticked parts; rules only when ticked.
	const agents = agentsMarkdown({ paper, notebook: "vos_2019.py", sections, note: "My idea", parts: ["paper", "pdf", "note"] });
	assert.match(agents, /- DOI: https:\/\/doi\.org\/10\.1016/);
	assert.match(agents, /`\/papers\/vos\.pdf`/);
	assert.match(agents, /## The user's note on the paper\n\nMy idea/);
	assert.ok(!agents.includes("## Method sections"));
	assert.ok(!agents.includes("## Rules"));
	assert.match(agentsMarkdown({ paper, notebook: "x.py", sections, note: null, parts: ["rules"] }), /## Rules\n\n- Do not invent data/);
	// The playbook form: methods.md named (not copied), numbered steps, the
	// progress file first, marimo's checker at the pinned version.
	const briefing = agentsMarkdown({ paper, notebook: "vos_2019.py", sections, note: null, parts: ["paper", "pdf", "sections", "rules"] });
	assert.match(briefing, /`methods\.md` in this folder holds/);
	assert.ok(!briefing.includes(sections[0].text), "the method text stays in methods.md");
	assert.match(briefing, /1\. Read `PROGRESS\.md` first/);
	assert.match(briefing, /uvx marimo@\d+\.\d+\.\d+ check vos_2019\.py/);
	assert.match(agentsMarkdown({ paper, notebook: "x.py", sections: [], note: null, parts: ["rules"] }), /2\. Read the paper's PDF once\./);
	assert.match(progressTemplate("vos_2019.py"), /^# PROGRESS\n\nNotebook: vos_2019\.py\n[\s\S]*## Next step\nHow to work, step 2\n$/);

	// marimo's configuration: Ask mode, our relay, the picker, the rule.
	const config = marimoConfig({ relay: "http://127.0.0.1:9/nb-llm/k/v1", key: "k", models: ["qwen", "qwen (thinking)"], setupNames: setupNames(chosenPackages(["numpy"])) });
	assert.match(config, /^\[ai\]\nmode = "ask"\nrules = "The notebook's setup cell already imports mo, np\./);
	assert.ok(config.includes("Build the notebook as a recipe"), "the recipe rule reaches marimo's chat");
	assert.ok(briefing.includes(`- ${RECIPE_RULE}`), "and terminal agents");
	assert.match(config, /chat_model = "openai_compatible\/qwen"/);
	assert.match(config, /custom_models = \["openai_compatible\/qwen", "openai_compatible\/qwen \(thinking\)"\]/);
	assert.match(config, /base_url = "http:\/\/127\.0\.0\.1:9\/nb-llm\/k\/v1"\napi_key = "k"/);

	// A renamed PDF (or a second copy) finds the same folder by its DOI.
	const renamed = { ...ref, base: "Vos et al 2019" };
	assert.equal(findNotebookDir(store, renamed), dir);
	assert.equal(ensureNotebookDir(store, renamed), folder);
	assert.ok(existsSync(join(folder, "vos_2019.py")));
	assert.deepEqual(notebookFolderBases(folder), ["Vos et al 2019", paper.base]);
	assert.deepEqual(notebookBases(store).sort(), [paper.base, "Vos et al 2019"].sort());
	// Deleting a notebook folder removes it with everything in it.
	const gone = ensureNotebookDir(store, { base: "to delete" });
	assert.equal(deleteNotebookFolder(gone), true);
	assert.equal(existsSync(gone), false);
	assert.equal(deleteNotebookFolder(gone), false);
	// The paper folder held nothing else: it went with its notebooks.
	assert.ok(!existsSync(join(store, "papers", "to_delete")));
} finally {
	rmSync(store, { recursive: true, force: true });
}

console.log("notebook.test.ts: ok");

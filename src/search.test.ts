/**
 * Offline tests for the search engine's source stage: sources run
 * concurrently, yet records, counts and sources_used come out in the fixed
 * source order. Fake searchers, a stubbed fetch for the verify HEADs, no
 * enrichment -- no network.
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dropNamesakes } from "./pipeline.ts";
import { collectDataLinks, keyRequirement, runSearch, SEARCHERS } from "./search.ts";
import type { SourceRecord } from "./types.ts";

// Hermetic config: an empty config dir, no S2 key in the environment.
process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), "pi-lit-search-test-"));
delete process.env.PI_LITERATURE_REVIEW_S2_API_KEY;

const record = (source: string, doi: string, title: string): SourceRecord => ({
	title, authors: ["A. Author"], year: "2022", venue: "Journal", doi, arxiv_id: "",
	pdf_url: "", url: "", cites: 1, source, abstract: "river sandbar satellite",
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

{
	const realFetch = globalThis.fetch;
	const saved = { ...SEARCHERS };
	// verify HEADs: every DOI resolves (3xx)
	globalThis.fetch = (async () => new Response(null, { status: 302 })) as typeof fetch;
	// The FIRST source is the slow one: a sequential engine would need
	// 300 + 300 ms, and a completion-order merge would put "fast" first.
	SEARCHERS.slow = async (query) => {
		await sleep(300);
		return [record("slow", `10.1/slow-${query.length}`, `Slow paper ${query}`)];
	};
	SEARCHERS.fast = async (query) => {
		await sleep(300);
		return [record("fast", `10.1/fast-${query.length}`, `Fast paper ${query}`)];
	};
	SEARCHERS.broken = async () => {
		throw new Error("source down");
	};
	try {
		const started = Date.now();
		const payload = await runSearch({
			query: "river sandbar",
			queryVariants: ["sandbar satellite imagery"],
			sources: ["slow", "broken", "fast"],
			enrich: false,
		});
		const elapsed = Date.now() - started;
		// two queries x 300 ms per source; concurrent sources -> ~600 ms, not 1200
		assert.ok(elapsed < 1100, `sources ran sequentially (${elapsed} ms)`);
		assert.deepEqual(payload.sources_used, ["slow", "fast"]);
		assert.deepEqual(payload.source_counts?.map((c) => c.source), ["slow", "slow", "fast", "fast"]);
		assert.deepEqual(payload.source_failures?.map((f) => f.source), ["broken (Q1)", "broken (Q2)"]);
		// merge order = source order, then query order (never completion order)
		assert.deepEqual(payload.results.map((r) => r.title), [
			"Slow paper river sandbar", "Slow paper sandbar satellite imagery",
			"Fast paper river sandbar", "Fast paper sandbar satellite imagery",
		]);
	} finally {
		globalThis.fetch = realFetch;
		for (const key of Object.keys(SEARCHERS)) if (!(key in saved)) delete SEARCHERS[key];
	}
}

// Semantic Scholar without an API key: not queried, reported as a neutral
// skip (never as a failed source); with a key it is a regular source.
{
	const realFetch = globalThis.fetch;
	globalThis.fetch = (async () => new Response(null, { status: 302 })) as typeof fetch;
	SEARCHERS.fast = async () => [record("fast", "10.1/fast", "Fast paper")];
	try {
		const payload = await runSearch({ query: "river sandbar", sources: ["fast", "semanticscholar"], enrich: false });
		assert.deepEqual(payload.sources_used, ["fast"]);
		assert.equal(payload.source_failures, null);
		assert.equal(payload.sources_skipped?.[0].source, "semanticscholar");
		assert.ok(payload.sources_skipped?.[0].reason.includes("needs a free API key"));
		assert.equal(keyRequirement("crossref"), null);
		process.env.PI_LITERATURE_REVIEW_S2_API_KEY = "test-key";
		assert.equal(keyRequirement("semanticscholar"), null);
	} finally {
		delete process.env.PI_LITERATURE_REVIEW_S2_API_KEY;
		globalThis.fetch = realFetch;
		delete SEARCHERS.fast;
	}
}

// collectDataLinks: the lookup started early in the run answers for the
// DOIs it was given; only DOIs that entered later are asked now (case-
// insensitive); a failed early lookup surfaces at the link stage.
{
	const zenodo = [{ url: "https://doi.org/10.5281/zenodo.1", archive: "Zenodo" }];
	const pangaea = [{ url: "https://doi.org/10.1594/PANGAEA.2", archive: "PANGAEA" }];
	const early = Promise.resolve({ links: new Map([["10.1/a", zenodo]]), error: null as unknown });
	const asked: string[][] = [];
	const links = await collectDataLinks(early, ["10.1/A", "10.1/b"], ["10.1/a", "10.1/b", "10.1/late"], async (dois) => {
		asked.push(dois);
		return new Map([["10.1/late", pangaea]]);
	});
	assert.deepEqual(asked, [["10.1/late"]]);
	assert.deepEqual(links.get("10.1/a"), zenodo);
	assert.deepEqual(links.get("10.1/late"), pangaea);
	assert.equal(links.get("10.1/b"), undefined);

	const none = await collectDataLinks(early, ["10.1/a"], ["10.1/a"], async () => { throw new Error("must not be asked"); });
	assert.deepEqual(none.get("10.1/a"), zenodo);

	const failed = Promise.resolve({ links: new Map(), error: new Error("CrossRef answered HTTP 503") as unknown });
	await assert.rejects(collectDataLinks(failed, ["10.1/a"], ["10.1/a"]), /HTTP 503/);
}


// Author-only search: no topic to judge, so a work without an abstract
// stays in the results; a topic search still moves it to the dropped table.
{
	const realFetch = globalThis.fetch;
	globalThis.fetch = (async () => new Response(null, { status: 302 })) as typeof fetch;
	SEARCHERS.authors = async () => [
		{ ...record("authors", "10.1/with", "With abstract"), authors: ["Jane Doe"] },
		{ ...record("authors", "10.1/without", "Without abstract"), authors: ["Jane Doe"], abstract: "" },
	];
	try {
		const all = await runSearch({ query: "", sources: ["authors"], enrich: false, authorScope: "all", filters: { pickedAuthors: ["Jane Doe"] } });
		assert.deepEqual(all.results.map((r) => r.title).sort(), ["With abstract", "Without abstract"]);
		assert.equal(all.flow?.no_abstract_removed, 0);
		const topic = await runSearch({ query: "river sandbar", sources: ["authors"], enrich: false });
		assert.deepEqual(topic.results.map((r) => r.title), ["With abstract"]);
		assert.equal(topic.dropped[0].record.title, "Without abstract");
	} finally {
		globalThis.fetch = realFetch;
		delete SEARCHERS.authors;
	}
}
// Author-only search with an author id: name-only finds stay with a shared
// co-author, the others move to the dropped table; not without OpenAlex.
{
	const realFetch = globalThis.fetch;
	const saved = { ...SEARCHERS };
	globalThis.fetch = (async () => new Response(null, { status: 302 })) as typeof fetch;
	SEARCHERS.openalex = async () => [{ ...record("openalex", "10.1/own", "Own"), authors: ["Jane Doe", "Ann Lee"] }];
	SEARCHERS.crossref = async () => [
		{ ...record("crossref", "10.1/own", "Own"), authors: ["Jane Doe", "Ann Lee"] },
		{ ...record("crossref", "10.1/shared", "Shared"), authors: ["J. Doe", "A. Lee"] },
		{ ...record("crossref", "10.1/other", "Other"), authors: ["Jane Doe", "Bo Kim"] },
	];
	const options = { query: "", enrich: false, authorScope: "all" as const, authorIds: ["A1"], filters: { pickedAuthors: ["Jane Doe"] } };
	try {
		const both = await runSearch({ ...options, sources: ["openalex", "crossref"] });
		assert.deepEqual(both.results.map((r) => r.title).sort(), ["Own", "Shared"]);
		assert.equal(both.dropped[0].record.title, "Other");
		assert.match(both.dropped[0].reason, /another person/);
		assert.equal(both.flow?.namesakes_removed, 1);
		const alone = await runSearch({ ...options, sources: ["crossref"] });
		assert.equal(alone.results.length, 3);
	} finally {
		globalThis.fetch = realFetch;
		Object.assign(SEARCHERS, saved);
	}
}
// The author's own ORCID list keeps a name-only find.
assert.equal(dropNamesakes([{ authors: ["J. Doe"], sources: ["crossref"], doi: "10.1/X" }], ["Jane Doe"], new Set(["10.1/x"])).kept.length, 1);
console.log("search.test.ts: all assertions passed");

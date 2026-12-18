/**
 * The world of the browser tests: a private configuration folder and
 * store in a temporary folder, a PDF folder with two small papers built
 * by code, and the web server with stand-ins for everything that would
 * need the network or a model. The real engine still extracts, indexes
 * and retrieves the test papers; only the embedding and the written text
 * come from fixed code. Any request to another machine fails the test.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import type { ModelProvider } from "../../provider.ts";
import type { WebDeps, WebServer } from "../server.ts";
import { textPdf } from "./pdf.ts";

export interface TestPaper {
	base: string;
	title: string;
	authors: string[];
	year: string;
	doi: string;
	pages: string[][];
}

/** Two papers with distinct words, so retrieval tells them apart. */
export const PAPERS: TestPaper[] = [
	{
		base: "2021_Rivera_Gauge_cameras",
		title: "Gauge cameras for river stage",
		authors: ["Ana Rivera", "Ben Okafor"],
		year: "2021",
		doi: "10.5555/plr.test.cameras",
		pages: [
			["Gauge cameras for river stage", "Ana Rivera and Ben Okafor", "", "Abstract", "We measure river stage with low-cost cameras at three bridges.", "", "1 Introduction", "River stage is the height of the water surface above a fixed mark.", "Classic gauges are costly to install and to maintain over many years."],
			["2 Methods", "Each camera was mounted on a bridge railing and looked at a painted staff.", "An image was taken every fifteen minutes during daylight hours.", "The waterline was found with an edge filter along the painted staff.", "", "3 Results", "The camera stage differed from the reference gauge by four centimetres on average.", "", "4 Discussion", "Fog and darkness hide the staff, so night images were left out of the record.", "A second staff on the far bank would show when the first one is covered by debris.", "", "5 Conclusions", "Cameras give a cheap second reading wherever a bridge and daylight are available."],
		],
	},
	{
		base: "2019_Lindqvist_Shoreline_index",
		title: "Shoreline mapping with a water index",
		authors: ["Maja Lindqvist"],
		year: "2019",
		doi: "10.5555/plr.test.shoreline",
		pages: [
			["Shoreline mapping with a water index", "Maja Lindqvist", "", "Abstract", "We map sandy shorelines from optical satellite scenes of the last thirty years.", "", "1 Introduction", "Shorelines move with storms, tides and the supply of sand along the coast."],
			["2 Methods", "A normalised water index was computed from the green and the infrared band.", "The threshold between sand and water came from the histogram of every scene.", "Contours at that threshold were traced at sub-pixel precision.", "", "3 Results", "The mapped shorelines lay within ten metres of the surveyed beach profiles.", "", "4 Discussion", "Wave run-up and wet sand shift the detected line towards the land at high tide.", "Scenes with clouds over the beach were removed by hand before the mapping.", "", "5 Conclusions", "Three decades of free scenes are enough to tell erosion from the seasonal cycle."],
		],
	},
];

/** One search hit as the engine reports it. */
function record(title: string, authors: string[], year: string, venue: string, doi: string, cites: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		title, authors, year, venue, doi, arxiv_id: "", pdf_url: "", url: `https://doi.org/${doi}`, cites, source: "openalex", sources: ["openalex"],
		abstract: `${title}. An abstract of the test record.`, access: { level: "free", oa_status: "gold", pdf_urls: [], work_type: "article", source_type: "journal" }, verified: true, group: "on_target", ...extra,
	};
}

/** The stand-in search result: five hits that differ in year, access,
 * citations, venue and code link, and one dropped record. */
export function searchPayload(query: string): Record<string, unknown> {
	const results = [
		record("River stage from bridge cameras", ["Ana Rivera", "Ben Okafor"], "2024", "Water Resources Research", "10.5555/plr.hit.1", 40, { code_url: "https://github.com/example/stage-cameras" }),
		record("Waterline detection in satellite scenes", ["Maja Lindqvist"], "2022", "Remote Sensing", "10.5555/plr.hit.2", 12),
		record("A survey of optical water indices", ["Chen Wei", "Ana Rivera"], "2020", "Remote Sensing", "10.5555/plr.hit.3", 95, { access: { level: "restricted", oa_status: "closed", pdf_urls: [], work_type: "article", source_type: "journal" } }),
		record("Low-cost stage sensing", ["Ben Okafor"], "2018", "Journal of Hydrology", "10.5555/plr.hit.4", 3),
		record("Camera gauging at night", ["Ines Duarte"], "2023", "Water Resources Research", "10.5555/plr.hit.5", 0, { access: { level: "abstract_only", oa_status: "closed", pdf_urls: [], work_type: "article", source_type: "journal" } }),
	];
	return {
		query, query_variants: null, generated: "2026-12-01T10:00:00Z", sources_used: ["openalex"], per_source: 30,
		source_failures: null, sources_skipped: null, abstract_lookup_failures: null, arxiv_queries: null, openalex_queries: null, crossref_queries: null, semanticscholar_queries: null,
		code_sources_used: null, code_queries: null, author_scope: null, grouping: null, grouping_by_query: null, source_counts: null,
		flow: { identified: 6, junk_removed: 0, duplicates_removed: 0, screened: 6, no_abstract_removed: 1, excluded_by_filters: 0, included: 5 },
		access_counts: { free: 3, abstract_only: 1, restricted: 1, unknown: 0 }, filters: {}, sort: null,
		results,
		dropped: [{ reason: "no abstract", record: record("A record without abstract", ["Sam Poe"], "2021", "", "10.5555/plr.hit.6", 1, { abstract: "", group: "other" }) }],
	};
}

/** Text embedding without a model: counts of the words' letters, so
 * passages sharing words lie close together. The same text always gives
 * the same vector. */
export function wordVector(text: string): number[] {
	const vector = new Array<number>(64).fill(0);
	for (const word of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) {
		let hash = 0;
		for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) % 64;
		vector[hash] += 1;
	}
	const length = Math.hypot(...vector) || 1;
	return vector.map((value) => value / length);
}

/** What the stand-in model was asked, newest last. */
export interface ModelLog {
	calls: Array<{ system: string; user: string }>;
}

/** The stand-in model's text: a keyword-block proposal for the search, a
 * cited sentence for questions over passages, a verdict for the notes'
 * content check (a statement about a balloon is "not found", any other
 * is backed by the first words of the first excerpt). */
function written(system: string, user: string): string {
	if (/VERDICT:/.test(system)) {
		if (/Statement from the notes:.*balloon/.test(user)) return "VERDICT: NOT_FOUND\nEXCERPT: 0\nQUOTE:";
		const first = /\[1\] \(page \d+\) (.*)/.exec(user)?.[1] ?? "";
		return `VERDICT: SUPPORTED\nEXCERPT: 1\nQUOTE: ${first.split(" ").slice(0, 6).join(" ")}`;
	}
	if (/\[1\]/.test(user)) return "The method is described in the paper [1]. A second point follows from it [1].";
	return "(river OR stream) AND (stage OR waterline)";
}

export function stubProvider(log: ModelLog): ModelProvider {
	return {
		status: () => ({ kind: "endpoint", model: "stub-model", via: "test stand-in", embeddings: "stub-embed", embeddingsVia: "test stand-in", remote: false, baseUrl: "http://127.0.0.1:9", embeddingsBaseUrl: "http://127.0.0.1:9" }),
		hasModel: () => true,
		generate: async (call) => {
			log.calls.push({ system: call.system, user: call.user });
			return written(call.system, call.user);
		},
		wiring: () => ({
			backend: {
				label: "test stand-in",
				embed: async (texts) => texts.map(wordVector),
				generate: async (system, user) => {
					log.calls.push({ system, user });
					return written(system, user);
				},
			},
			explainModel: "stub-model",
			reviewModel: "stub-model",
		}),
	};
}

export interface World {
	/** Temporary folder holding everything of this run. */
	home: string;
	/** The store (configuration folder). */
	root: string;
	pdfFolder: string;
	server: WebServer;
	/** The page's address with the key. */
	url: string;
	model: ModelLog;
	/** Addresses of other machines the code tried to reach (must stay empty). */
	outside: string[];
	close(): Promise<void>;
}

/** Builds the world and starts the server. The environment of this
 * process is pointed at the temporary folder first: nothing reads the
 * user's own configuration, store or contact address. */
export async function createWorld(): Promise<World> {
	const home = mkdtempSync(join(tmpdir(), "plr-ui-"));
	process.env.XDG_CONFIG_HOME = join(home, "config");
	process.env.APPDATA = join(home, "config");
	for (const name of Object.keys(process.env)) if (name.startsWith("PI_LITERATURE_REVIEW_")) delete process.env[name];

	// A stand-in for uv, found first on the PATH: the notebook window opens
	// on machines without uv too. It only answers --version.
	const bin = join(home, "bin");
	mkdirSync(bin);
	const windows = process.platform === "win32";
	writeFileSync(join(bin, windows ? "uv.cmd" : "uv"), windows
		? "@if \"%1\"==\"--version\" (echo uv 0.0.0) else (exit /b 1)\r\n"
		: "#!/bin/sh\n[ \"$1\" = --version ] && echo 'uv 0.0.0'\n", { mode: 0o755 });
	process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ""}`;

	// Requests leave this machine only by mistake: refuse and remember them.
	const outside: string[] = [];
	const realFetch = globalThis.fetch;
	globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
		const address = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(address)) {
			outside.push(address);
			throw new Error(`the browser tests reach no other machine: ${address}`);
		}
		return realFetch(input, init);
	}) as typeof fetch;

	// Loaded only now, with the environment in place.
	const { outputRoot } = await import("../../output.ts");
	const { addPdfFolder } = await import("../../config.ts");
	const { writeTwin } = await import("../../library.ts");
	const { matchLibrary } = await import("../../corpus.ts");
	const { htmlPathFor, jsonPathFor } = await import("../../output.ts");
	const { startWebServer } = await import("../server.ts");

	const root = outputRoot();
	const pdfFolder = join(home, "Papers");
	mkdirSync(pdfFolder, { recursive: true });
	for (const paper of PAPERS) {
		const file = join(pdfFolder, `${paper.base}.pdf`);
		writeFileSync(file, textPdf(paper.pages));
		writeTwin(root, file, { title: paper.title, authors: paper.authors, year: paper.year, doi: paper.doi, arxiv_id: "", pdf_url: "" });
	}
	addPdfFolder(pdfFolder);

	const model: ModelLog = { calls: [] };
	const none = async () => null;
	const deps: Partial<WebDeps> = {
		runSearch: async (options) => {
			options.onWarn?.("source 'openalex': 6 record(s)");
			return searchPayload(options.query) as never;
		},
		writeSearch: (payload) => {
			const htmlPath = htmlPathFor(root, payload.generated, "ui test search", () => false);
			const jsonPath = jsonPathFor(htmlPath);
			mkdirSync(join(root, "searches"), { recursive: true });
			writeFileSync(jsonPath, JSON.stringify(payload, null, 2));
			return { htmlPath, jsonPath };
		},
		runSelection: async () => ({ results: [], papersDir: pdfFolder }) as never,
		// Every test paper has its record: nothing to look up.
		ensureLibrary: async (store) => matchLibrary(store, () => {}),
		journalFacets: async () => ({ listed: [{ id: "S1", name: "Water Resources Research", count: 14 }, { id: "S2", name: "Remote Sensing", count: 11 }], otherCount: 30 }),
		journalScores: async () => new Map([["S1", 4.2]]),
		authorFacets: async () => ({ listed: [{ id: "A1", name: "Ana Rivera", count: 9 }], otherCount: 50 }),
		authorMetrics: async () => new Map(),
		topWorkDoi: async () => "",
		autocompleteAuthors: async () => [],
		autocompleteJournals: async () => [],
		listsForTopic: none,
		checkEmbedModel: async () => ({ state: "ok" }),
		pullEmbedModel: async () => {},
		probe: async () => true,
		pickFolder: none,
		pickFiles: async () => [],
		workFacts: none,
		workAuthors: async () => [],
		authorFacts: none,
		orcidEmployments: async () => [],
		orcidByDoi: async () => [],
		canPickFolder: () => false,
		rememberDownloadDir: () => {},
	};
	const server = await startWebServer({ root, cwd: home, provider: stubProvider(model), token: "ui-test", deps });
	return {
		home, root, pdfFolder, server, model, outside,
		url: `http://127.0.0.1:${server.port}/?token=ui-test`,
		close: async () => {
			await server.close();
			globalThis.fetch = realFetch;
			rmSync(home, { recursive: true, force: true });
		},
	};
}

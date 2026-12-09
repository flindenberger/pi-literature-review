/**
 * Every name the browser scripts use must exist: a call to a function
 * that is defined nowhere, or an import of something the other file does
 * not export, fails here instead of in the reader's browser when that
 * button is pressed. The TypeScript checker reads the scripts under
 * src/web/static/ (and the demo runtime); only its "unknown name" and
 * "missing export" findings count, since the scripts carry no types and
 * everything else it says about them is noise. Offline, no browser.
 * Run: node src/web/ui-names.test.ts
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGE = join(HERE, "..", "..");
const TSC = join(PACKAGE, "node_modules", "typescript", "bin", "tsc");

/** Checker findings that mean "this name does not exist". */
const NAME_CODES = new Map([
	["TS2304", "unknown name"],
	["TS2552", "unknown name"],
	["TS2580", "unknown name"],
	["TS2581", "unknown name"],
	["TS2582", "unknown name"],
	["TS2583", "unknown name"],
	["TS2584", "unknown name"],
	["TS2591", "unknown name"],
	["TS2592", "unknown name"],
	["TS2593", "unknown name"],
	["TS2632", "assignment to an imported name"],
	["TS2305", "missing export"],
	["TS2614", "missing export"],
	["TS2724", "missing export"],
	["TS2307", "unknown file"],
	["TS1192", "missing default export"],
]);

/** Addresses without a file beside the script: the server answers the
 * first from the pdf.js build, the demo build writes the second. */
const SERVED_ELSEWHERE = ["./pdfjs.mjs", "../app/src/web/demo/worker.js"];

/** Third-party builds copied into the package as they are. */
const VENDORED = ["pdfjs"];

function scripts(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		if (entry.isDirectory()) return VENDORED.includes(entry.name) ? [] : scripts(join(dir, entry.name));
		return /\.(js|mjs)$/.test(entry.name) ? [join(dir, entry.name)] : [];
	});
}

/** The checker's name findings for the given files, one line each. */
function nameFindings(files: string[]): string[] {
	const run = spawnSync(process.execPath, [
		TSC, "--ignoreConfig", "--allowJs", "--checkJs", "--noEmit", "--skipLibCheck", "--pretty", "false",
		"--target", "ES2023", "--module", "ESNext", "--moduleResolution", "bundler", "--lib", "ES2023,DOM,DOM.Iterable,WebWorker",
		...files,
	], { cwd: PACKAGE, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
	assert.ok(run.status === 0 || run.status === 1 || run.status === 2, `the type checker did not run: ${run.stderr || run.stdout}`);
	return run.stdout.split("\n").filter((line) => {
		const code = line.match(/error (TS\d+):/)?.[1];
		if (!code || !NAME_CODES.has(code)) return false;
		return !SERVED_ELSEWHERE.some((address) => line.includes(`'${address}'`));
	});
}

// The check itself must be alive: a script with a name defined nowhere and
// an import the other file lacks has to be reported.
const probeDir = mkdtempSync(join(tmpdir(), "plr-names-"));
try {
	writeFileSync(join(probeDir, "other.js"), "export const there = 1;\n");
	writeFileSync(join(probeDir, "probe.js"), 'import { there, missing } from "./other.js";\nexport const value = there + missing + definedNowhere();\n');
	const found = nameFindings([join(probeDir, "probe.js")]).join("\n");
	assert.match(found, /TS2304.*definedNowhere/, "an unknown name must be reported");
	assert.match(found, /TS2305.*missing/, "a missing export must be reported");
} finally {
	rmSync(probeDir, { recursive: true, force: true });
}

const files = [...scripts(join(HERE, "static")), ...scripts(join(HERE, "demo", "runtime"))];
assert.ok(files.length >= 5, "the browser scripts were not found");
const findings = nameFindings(files);
assert.deepEqual(findings, [], `names that do not exist in the browser scripts:\n${findings.join("\n")}`);

console.log(`ui-names.test.ts: every name exists in ${files.map((file) => relative(PACKAGE, file)).join(", ")}`);

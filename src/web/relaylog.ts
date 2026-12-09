/**
 * The notebook relay's log: one line per request in
 * system/logs/notebook-relay.log, for finding out why an answer in
 * marimo's chat broke off (the model ended, the model server failed, the
 * connection to marimo closed). Never shown in the page. The file stays
 * small: past LOG_MAX_BYTES only the newest half is kept.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { storePlaces } from "../store.ts";
import type { RelayEnd } from "./nbrelay.ts";

/** Size limit of the log file (characters; about the same in bytes). */
const LOG_MAX_BYTES = 512 * 1024;

/** The log file of a store. */
export function relayLogPath(root: string): string {
	return join(storePlaces(root).system, "logs", "notebook-relay.log");
}

const pad = (n: number) => String(n).padStart(2, "0");
const kilo = (n: number | null) => (n === null ? "?" : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

/** Local time as "2026-11-30 00:14:07". */
export function logTime(date: Date): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** One log line (no line break inside). */
export function relayLogLine(at: Date, notebook: string, model: string, end: RelayEnd): string {
	const parts = [logTime(at), notebook, model, String(end.status), end.outcome];
	if (end.finish) parts.push(`finish=${end.finish}`);
	const c = end.counts;
	if (c.promptTokens !== null) parts.push(`${kilo(c.promptTokens)} in${c.cachedTokens !== null ? ` (${kilo(c.cachedTokens)} cached)` : ""}`);
	if (c.outputTokens !== null) parts.push(`${kilo(c.outputTokens)} out`);
	parts.push(`${(end.ms / 1000).toFixed(1)} s`);
	if (end.error) parts.push(end.error);
	return parts.join("  ").replace(/[\r\n]+/g, " ");
}

/** Appends a line; past `max` bytes the oldest half of the file is
 * dropped (cut at a line start). A failing write is ignored: the log must
 * never stop a chat. */
export function appendRelayLog(file: string, line: string, max = LOG_MAX_BYTES): void {
	try {
		mkdirSync(dirname(file), { recursive: true });
		let text = "";
		try {
			text = readFileSync(file, "utf8");
		} catch {
			// first line
		}
		text += `${line}\n`;
		if (text.length > max) {
			const from = text.indexOf("\n", text.length - Math.floor(max / 2));
			text = from < 0 ? "" : text.slice(from + 1);
		}
		// Read and rewritten whole (at most LOG_MAX_BYTES): the demo's file
		// shim has no append.
		writeFileSync(file, text, "utf8");
	} catch {
		// disk full or read-only: no log
	}
}

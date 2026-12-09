/**
 * Firefox without a window for the browser tests, driven over WebDriver
 * BiDi (Firefox has no DevTools protocol) with Node's own WebSocket. The
 * pages it hands out behave like the Chromium ones of browser.ts, so the
 * same flows run in both browsers.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import type { Browser, Page } from "./browser.ts";

/** The Firefox to drive: PLR_FIREFOX, else `firefox` on the PATH; null when there is none. */
export function findFirefox(): string | null {
	const wanted = process.env.PLR_FIREFOX;
	if (wanted) return existsSync(wanted) ? wanted : null;
	for (const dir of (process.env.PATH ?? "").split(delimiter)) if (dir && existsSync(join(dir, "firefox"))) return join(dir, "firefox");
	return null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const COMMAND_TIMEOUT_MS = 30_000;

/** Keys as WebDriver names them. */
const KEYS: Record<string, string> = { Tab: "", Enter: "", Escape: "", Backspace: "" };
const SHIFT = "", CONTROL = "", ALT = "";

type Reply = { type?: string; id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: string; message?: string };

class Line {
	private socket: WebSocket;
	private next = 0;
	private pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
	private listeners: Array<(method: string, params: Record<string, unknown>) => void> = [];

	private constructor(socket: WebSocket) {
		this.socket = socket;
		socket.onmessage = (event) => {
			const message = JSON.parse(String(event.data)) as Reply;
			if (message.id !== undefined && message.id !== null) {
				const waiting = this.pending.get(message.id);
				this.pending.delete(message.id);
				if (!waiting) return;
				if (message.type === "error") waiting.reject(new Error(`${message.error}: ${message.message}`));
				else waiting.resolve(message.result ?? {});
			} else if (message.method) {
				for (const listener of this.listeners) listener(message.method, message.params ?? {});
			}
		};
	}

	static async open(url: string): Promise<Line> {
		const socket = new WebSocket(url);
		await new Promise<void>((resolve, reject) => {
			socket.onopen = () => resolve();
			socket.onerror = () => reject(new Error(`no connection to ${url}`));
		});
		return new Line(socket);
	}

	send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
		const id = ++this.next;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`the browser did not answer ${method} within ${COMMAND_TIMEOUT_MS / 1000} s`));
			}, COMMAND_TIMEOUT_MS);
			this.pending.set(id, {
				resolve: (value) => { clearTimeout(timer); resolve(value); },
				reject: (error) => { clearTimeout(timer); reject(error); },
			});
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}

	on(listener: (method: string, params: Record<string, unknown>) => void): void {
		this.listeners.push(listener);
	}

	close(): void {
		this.socket.close();
	}
}

async function openPage(line: Line, width: number, height: number): Promise<Page> {
	const context = String((await line.send("browsingContext.create", { type: "tab" })).context);
	await line.send("browsingContext.setViewport", { context, viewport: { width, height } });
	const errors: string[] = [];
	line.on((method, params) => {
		if (method === "log.entryAdded") {
			const entry = params as { level?: string; type?: string; text?: string; source?: { context?: string } };
			if (entry.source?.context !== context || entry.level !== "error") return;
			errors.push(`${entry.type === "javascript" ? "uncaught" : "console.error"}: ${entry.text ?? "error"}`);
		} else if (method === "network.responseCompleted") {
			const done = params as { context?: string; response?: { status: number; url: string } };
			if (done.context === context && done.response && done.response.status >= 500) errors.push(`HTTP ${done.response.status}: ${done.response.url}`);
		}
	});

	// The value travels as JSON text, so one reading rule covers every kind of value.
	const evaluate = async <T>(expression: string): Promise<T> => {
		const reply = await line.send("script.evaluate", {
			expression: `(async () => JSON.stringify(await (${expression})))()`,
			target: { context }, awaitPromise: true, resultOwnership: "none",
		}) as { type?: string; result?: { type: string; value?: string }; exceptionDetails?: { text?: string } };
		if (reply.type === "exception") throw new Error(`in the page: ${reply.exceptionDetails?.text} -- ${expression.slice(0, 200)}`);
		return (reply.result?.type === "string" ? JSON.parse(reply.result.value ?? "null") : undefined) as T;
	};
	const until = async <T>(expression: string, what: string, timeoutMs = 10_000): Promise<T> => {
		const end = Date.now() + timeoutMs;
		let last: unknown;
		for (;;) {
			try {
				const value = await evaluate<T>(expression);
				if (value) return value;
				last = value;
			} catch (error) {
				last = error instanceof Error ? error.message : error;
			}
			if (Date.now() > end) throw new Error(`waited ${timeoutMs} ms for: ${what} (last: ${JSON.stringify(last)?.slice(0, 300)})`);
			await sleep(50);
		}
	};
	const middle = async (selector: string): Promise<{ x: number; y: number }> => {
		const box = await until<{ x: number; y: number; w: number; h: number }>(`(() => {
			const element = document.querySelector(${JSON.stringify(selector)});
			if (!element) return null;
			element.scrollIntoView({ block: "center", inline: "center" });
			const r = element.getBoundingClientRect();
			return r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
		})()`, `a visible element ${selector}`);
		return { x: Math.round(box.x + box.w / 2), y: Math.round(box.y + box.h / 2) };
	};
	const pointer = (actions: Array<Record<string, unknown>>) => line.send("input.performActions", { context, actions: [{ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions }] });
	const keys = (actions: Array<Record<string, unknown>>) => line.send("input.performActions", { context, actions: [{ type: "key", id: "keyboard", actions }] });

	return {
		evaluate,
		until,
		click: async (selector) => {
			const { x, y } = await middle(selector);
			const hit = await evaluate<boolean>(`(() => { const wanted = document.querySelector(${JSON.stringify(selector)}); const at = document.elementFromPoint(${x}, ${y}); return Boolean(at && (wanted.contains(at) || at.contains(wanted))); })()`);
			if (!hit) throw new Error(`something covers ${selector}`);
			await pointer([{ type: "pointerMove", x, y }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }]);
		},
		hover: async (selector) => {
			const { x, y } = await middle(selector);
			await pointer([{ type: "pointerMove", x, y }]);
		},
		type: async (text) => {
			await keys([...text].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]));
		},
		key: async (key, modifiers) => {
			const held = [...(modifiers?.ctrl ? [CONTROL] : []), ...(modifiers?.alt ? [ALT] : []), ...(modifiers?.shift ? [SHIFT] : [])];
			const value = KEYS[key] ?? key;
			await keys([...held.map((held) => ({ type: "keyDown", value: held })), { type: "keyDown", value }, { type: "keyUp", value }, ...held.reverse().map((held) => ({ type: "keyUp", value: held }))]);
		},
		goto: async (url) => {
			await line.send("browsingContext.navigate", { context, url, wait: "complete" });
		},
		takeErrors: () => errors.splice(0),
		screenshot: async () => Buffer.from(String((await line.send("browsingContext.captureScreenshot", { context })).data), "base64"),
		close: async () => {
			await line.send("browsingContext.close", { context }).catch(() => {});
		},
	};
}

/** Starts Firefox; `close` ends it. */
export async function launchFirefox(binary: string, size = { width: 1500, height: 950 }): Promise<Browser> {
	// A fresh profile per run, in the home folder: a Firefox installed as
	// a snap cannot read the system's temporary folder.
	const profile = mkdtempSync(join(homedir(), "plr-ui-firefox-"));
	const child: ChildProcess = spawn(binary, ["--headless", "--no-remote", "--profile", profile, "--remote-debugging-port=0", `--width=${size.width}`, `--height=${size.height}`, "about:blank"], { stdio: ["ignore", "ignore", "pipe"], cwd: homedir() });
	const stop = async () => {
		const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
		child.kill("SIGTERM");
		await Promise.race([gone, sleep(5_000)]);
		if (child.exitCode === null) child.kill("SIGKILL");
		rmSync(profile, { recursive: true, force: true });
	};
	try {
		const port = await new Promise<number>((resolve, reject) => {
			let seen = "";
			const timer = setTimeout(() => reject(new Error(`Firefox did not start within 60 s: ${seen.slice(-400)}`)), 60_000);
			child.stderr?.on("data", (chunk: Buffer) => {
				seen += chunk.toString();
				const found = seen.match(/WebDriver BiDi listening on ws:\/\/127\.0\.0\.1:(\d+)/);
				if (found) { clearTimeout(timer); resolve(Number(found[1])); }
			});
			child.on("exit", (code) => { clearTimeout(timer); reject(new Error(`Firefox ended at once (code ${code}): ${seen.slice(-400)}`)); });
		});
		const line = await Line.open(`ws://127.0.0.1:${port}/session`);
		await line.send("session.new", { capabilities: {} });
		await line.send("session.subscribe", { events: ["log.entryAdded", "network.responseCompleted"] });
		return {
			page: () => openPage(line, size.width, size.height),
			close: async () => {
				line.close();
				await stop();
			},
		};
	} catch (error) {
		await stop();
		throw error;
	}
}

/**
 * Chromium without a window, driven over its remote-control interface
 * (CDP, Chrome DevTools Protocol) with Node's own WebSocket: real mouse
 * clicks and key presses on the page, values read back from it, and every
 * error the page reports collected. No dependency. Used by the browser
 * tests (src/web/ui.test.ts).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const NAMES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
const FIXED = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"];

/** The browser to drive: PLR_CHROMIUM, else the first Chrome or Chromium
 * on the PATH; null when there is none. */
export function findChromium(): string | null {
	const wanted = process.env.PLR_CHROMIUM;
	if (wanted) return existsSync(wanted) ? wanted : null;
	for (const dir of (process.env.PATH ?? "").split(delimiter)) {
		for (const name of NAMES) if (dir && existsSync(join(dir, name))) return join(dir, name);
	}
	return FIXED.find((path) => existsSync(path)) ?? null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Longest wait for the answer to one command sent to the browser. */
const COMMAND_TIMEOUT_MS = 20_000;

export interface Page {
	/** The value of a JavaScript expression in the page (promises awaited). */
	evaluate<T = unknown>(expression: string): Promise<T>;
	/** Waits until the expression is truthy and returns its value; fails
	 * with `what` after the time is up. */
	until<T = unknown>(expression: string, what: string, timeoutMs?: number): Promise<T>;
	/** A real mouse click on the middle of the first element the selector finds. */
	click(selector: string): Promise<void>;
	/** Moves the mouse over the element (hover). */
	hover(selector: string): Promise<void>;
	/** Types text into the focused element, as a keyboard would insert it. */
	type(text: string): Promise<void>;
	/** One key press, e.g. key("Tab", { shift: true }) or key("s", { ctrl: true }). */
	key(key: string, modifiers?: { shift?: boolean; ctrl?: boolean; alt?: boolean }): Promise<void>;
	goto(url: string): Promise<void>;
	/** Errors the page reported since the last call (uncaught errors,
	 * console.error, failed requests of its own address). */
	takeErrors(): string[];
	screenshot(): Promise<Buffer>;
	/** Closes the tab (and with it the page's open connections). */
	close(): Promise<void>;
}

export interface Browser {
	page(): Promise<Page>;
	close(): Promise<void>;
}

const KEY_CODES: Record<string, { code: string; vk: number; text?: string }> = {
	Tab: { code: "Tab", vk: 9 },
	Enter: { code: "Enter", vk: 13, text: "\r" },
	Escape: { code: "Escape", vk: 27 },
	Backspace: { code: "Backspace", vk: 8 },
};

class Session {
	private socket: WebSocket;
	private next = 0;
	private pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
	private listeners: Array<(method: string, params: Record<string, unknown>) => void> = [];

	private constructor(socket: WebSocket) {
		this.socket = socket;
		socket.onmessage = (event) => {
			const message = JSON.parse(String(event.data)) as { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message: string } };
			if (message.id !== undefined) {
				const waiting = this.pending.get(message.id);
				this.pending.delete(message.id);
				if (message.error) waiting?.reject(new Error(message.error.message));
				else waiting?.resolve(message.result ?? {});
			} else if (message.method) {
				for (const listener of this.listeners) listener(message.method, message.params ?? {});
			}
		};
	}

	static async open(url: string): Promise<Session> {
		const socket = new WebSocket(url);
		await new Promise<void>((resolve, reject) => {
			socket.onopen = () => resolve();
			socket.onerror = () => reject(new Error(`no connection to the browser at ${url}`));
		});
		return new Session(socket);
	}

	send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
		const id = ++this.next;
		return new Promise((resolve, reject) => {
			// A command the browser never answers (the page went away under
			// it) must not hold the test forever.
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

async function openPage(port: number, width: number, height: number): Promise<Page> {
	const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json() as { id: string; webSocketDebuggerUrl: string };
	const session = await Session.open(target.webSocketDebuggerUrl);
	const errors: string[] = [];
	const requests = new Map<string, string>();
	session.on((method, params) => {
		if (method === "Runtime.exceptionThrown") {
			const details = params.exceptionDetails as { text?: string; exception?: { description?: string } };
			errors.push(`uncaught: ${details.exception?.description ?? details.text ?? "error"}`);
		} else if (method === "Runtime.consoleAPICalled" && params.type === "error") {
			const args = params.args as Array<{ value?: unknown; description?: string }>;
			errors.push(`console.error: ${args.map((arg) => arg.description ?? String(arg.value)).join(" ")}`);
		} else if (method === "Network.requestWillBeSent") {
			requests.set(String(params.requestId), (params.request as { url: string }).url);
		} else if (method === "Network.responseReceived") {
			const response = params.response as { status: number; url: string };
			if (response.status >= 500) errors.push(`HTTP ${response.status}: ${response.url}`);
		}
	});
	await session.send("Runtime.enable");
	await session.send("Page.enable");
	await session.send("Network.enable");
	await session.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });

	const evaluate = async <T>(expression: string): Promise<T> => {
		const reply = await session.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }) as { result?: { value?: T }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
		if (reply.exceptionDetails) throw new Error(`in the page: ${reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text} -- ${expression.slice(0, 200)}`);
		return reply.result?.value as T;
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
		return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
	};
	const flags = (modifiers: { shift?: boolean; ctrl?: boolean; alt?: boolean } = {}): number => (modifiers.alt ? 1 : 0) + (modifiers.ctrl ? 2 : 0) + (modifiers.shift ? 8 : 0);

	return {
		evaluate,
		until,
		click: async (selector) => {
			const { x, y } = await middle(selector);
			// The element under the point must be the one meant (or inside
			// it): a window lying over it would take the click instead.
			const hit = await evaluate<boolean>(`(() => { const wanted = document.querySelector(${JSON.stringify(selector)}); const at = document.elementFromPoint(${x}, ${y}); return Boolean(at && (wanted.contains(at) || at.contains(wanted))); })()`);
			if (!hit) throw new Error(`something covers ${selector}`);
			await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
			await session.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
			await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
		},
		hover: async (selector) => {
			const { x, y } = await middle(selector);
			await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
		},
		type: async (text) => {
			await session.send("Input.insertText", { text });
		},
		key: async (key, modifiers) => {
			const known = KEY_CODES[key];
			const base = known
				? { key, code: known.code, windowsVirtualKeyCode: known.vk, ...(known.text ? { text: known.text } : {}) }
				: { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), ...(modifiers?.ctrl || modifiers?.alt ? {} : { text: key }) };
			await session.send("Input.dispatchKeyEvent", { type: "text" in base ? "keyDown" : "rawKeyDown", modifiers: flags(modifiers), ...base });
			await session.send("Input.dispatchKeyEvent", { type: "keyUp", modifiers: flags(modifiers), ...base });
		},
		goto: async (url) => {
			await session.send("Page.navigate", { url });
			await until("document.readyState === 'complete'", `the page ${url}`);
		},
		takeErrors: () => errors.splice(0),
		screenshot: async () => Buffer.from(String((await session.send("Page.captureScreenshot", { format: "png" })).data), "base64"),
		close: async () => {
			session.close();
			await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`).catch(() => {});
		},
	};
}

/** Starts the browser; `close` ends it. */
export async function launchBrowser(binary: string, size = { width: 1500, height: 950 }): Promise<Browser> {
	// A fresh profile per run: nothing remembered from an earlier one.
	const profile = mkdtempSync(join(tmpdir(), "plr-ui-profile-"));
	const args = [
		"--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, `--window-size=${size.width},${size.height}`,
		"--no-first-run", "--no-default-browser-check", "--disable-gpu", "--disable-extensions", "--disable-background-networking",
		...(process.env.CI ? ["--no-sandbox"] : []),
		"about:blank",
	];
	const child: ChildProcess = spawn(binary, args, { stdio: ["ignore", "ignore", "pipe"], cwd: tmpdir() });
	// The browser prints the port it listens on.
	const port = await new Promise<number>((resolve, reject) => {
		let seen = "";
		const timer = setTimeout(() => reject(new Error(`the browser did not start within 30 s: ${seen.slice(-400)}`)), 30_000);
		child.stderr?.on("data", (chunk: Buffer) => {
			seen += chunk.toString();
			const found = seen.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
			if (found) {
				clearTimeout(timer);
				resolve(Number(found[1]));
			}
		});
		child.on("exit", (code) => {
			clearTimeout(timer);
			reject(new Error(`the browser ended at once (code ${code}): ${seen.slice(-400)}`));
		});
	});
	return {
		page: () => openPage(port, size.width, size.height),
		close: async () => {
			const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
			child.kill("SIGTERM");
			await Promise.race([gone, sleep(5_000)]);
			if (child.exitCode === null) child.kill("SIGKILL");
			rmSync(profile, { recursive: true, force: true });
		},
	};
}

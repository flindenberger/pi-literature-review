/**
 * marimo processes for the paper notebooks: one `marimo edit` per open
 * notebook, on 127.0.0.1 with its own access token and a free port, in a
 * bubblewrap sandbox on Linux (only the paper's notebook folder is
 * writable; the store with the keys, the notes, other notebooks and the
 * usual secret folders are hidden). marimo builds the notebook's Python
 * environment from the file's dependency header (--sandbox, uv) and
 * reloads the file when a terminal agent changes it (--watch).
 *
 * The chat inside marimo is configured per process (its own
 * XDG_CONFIG_HOME): Ask mode (read-only tools), our relay as the OpenAI-compatible
 * address, the relay key as API key.
 */

import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { MARIMO_VERSION, marimoConfig } from "../notebook.ts";
import { storePlaces } from "../store.ts";

/** The extra marimo needs for its chat (not in a plain install). */
export const MARIMO_AI_EXTRA = "pydantic-ai-slim[openai]>=2.34,<3";
/** At most this many marimo processes run; the least recently used stops first. */
export const MAX_RUNNING = 3;
/** A notebook nobody looked at or chatted in for this long is stopped. */
const IDLE_MS = 30 * 60_000;
/** First start downloads marimo and the notebook's packages. */
const READY_TIMEOUT_MS = 300_000;
const LOG_LINES = 40;

/** Our look inside marimo: font and ink of the main page (colours and font
 * only; marimo's class names may change). */
const MARIMO_CSS = `:root { --marimo-text-font: system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; }
body { font-family: system-ui, -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; }
`;

interface ToolCheck {
	/** uv's version line, null when uv is missing. */
	uv: string | null;
	/** bubblewrap usable here (Linux, installed, user namespaces allowed). */
	sandbox: boolean;
	platform: NodeJS.Platform;
}

/** Where a program lives on PATH, or null. */
export function which(program: string, path = process.env.PATH ?? ""): string | null {
	const exts = process.platform === "win32" ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
	for (const dir of path.split(delimiter)) {
		if (!dir) continue;
		for (const ext of exts) {
			const file = join(dir, program + ext);
			try {
				if (statSync(file).isFile()) return file;
			} catch {
				// not here
			}
		}
	}
	return null;
}

function run(command: string, args: string[], timeout = 15_000): Promise<{ ok: boolean; out: string }> {
	return new Promise((resolve) => {
		execFile(command, args, { timeout, encoding: "utf8" }, (error, stdout, stderr) => resolve({ ok: !error, out: `${stdout}${stderr}`.trim() }));
	});
}

let toolCache: { at: number; value: ToolCheck } | null = null;

/** Is uv there, can bubblewrap run here (checked once a minute). */
export async function checkTools(): Promise<ToolCheck> {
	if (toolCache && Date.now() - toolCache.at < 60_000) return toolCache.value;
	const uv = which("uv") ? await run("uv", ["--version"]) : { ok: false, out: "" };
	let sandbox = false;
	if (process.platform === "linux" && which("bwrap")) {
		sandbox = (await run("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--unshare-pid", "true"])).ok;
	}
	const value: ToolCheck = { uv: uv.ok ? uv.out.split("\n")[0] : null, sandbox, platform: process.platform };
	toolCache = { at: Date.now(), value };
	return value;
}

let uvDirs: Promise<string[]> | null = null;

/** uv's cache, Python and tool folders (writable inside the sandbox). */
function uvFolders(): Promise<string[]> {
	uvDirs ??= Promise.all([run("uv", ["cache", "dir"]), run("uv", ["python", "dir"]), run("uv", ["tool", "dir"])]).then((answers) => answers
		.filter((answer) => answer.ok && answer.out)
		.map((answer) => answer.out.split("\n").pop()!.trim())
		.filter((dir) => {
			// bubblewrap binds only existing folders.
			try {
				mkdirSync(dir, { recursive: true });
				return true;
			} catch {
				return false;
			}
		}));
	return uvDirs;
}

/** The minor Python version uv would use ("3.12"), "" when unknown. */
export async function uvPython(): Promise<string> {
	const answer = await run("uv", ["python", "find"], 30_000);
	if (!answer.ok) return "";
	const found = await run(answer.out.split("\n").pop()!.trim(), ["-c", "import sys;print(f'{sys.version_info[0]}.{sys.version_info[1]}')"]);
	return found.ok && /^\d+\.\d+$/.test(found.out) ? found.out : "";
}

/** Folders and files a notebook never needs and that hold secrets. */
export function hiddenPaths(home = homedir()): { dirs: string[]; files: string[] } {
	const dirs = [
		// keys and cloud accounts
		".ssh", ".gnupg", ".config", ".aws", ".azure", ".kube", ".docker", ".pki", ".cert", ".password-store", ".local/share/keyrings", ".local/share/remmina",
		// AI tools with a login
		".pi", ".claude", ".codex", ".gemini", ".local/share/opencode",
		// browsers and mail, also as snap and Flatpak (not all of ~/snap: uv may live there)
		".mozilla", ".thunderbird", "snap/firefox", "snap/chromium", "snap/brave", "snap/thunderbird", ".var/app",
	].map((dir) => join(home, dir));
	const files = [
		".netrc", ".git-credentials", ".npmrc", ".pypirc", ".claude.json",
		// typed commands can contain passwords
		".bash_history", ".zsh_history", ".python_history", ".node_repl_history",
	].map((file) => join(home, file));
	return { dirs: dirs.filter((dir) => existsSync(dir)), files: files.filter((file) => existsSync(file)) };
}

/** bubblewrap's arguments: the whole disk read-only, secrets and the store
 * hidden, only the notebook folder, marimo's config folder and uv's
 * folders writable, own process namespace (ending bwrap ends everything).
 * `around` (the paper's or collection's folder the notebooks live in) is
 * shown read-only: its notes, chats and reports can be read, not changed. */
export function sandboxArgs(input: { folder: string; around?: string; configDir: string; store: string; uv: string[]; hidden: { dirs: string[]; files: string[] } }): string[] {
	const args = ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp"];
	for (const dir of input.hidden.dirs) args.push("--tmpfs", dir);
	for (const file of input.hidden.files) args.push("--ro-bind", "/dev/null", file);
	args.push("--tmpfs", input.store);
	for (const dir of input.uv) args.push("--bind", dir, dir);
	if (input.around) args.push("--ro-bind", input.around, input.around);
	args.push("--bind", input.folder, input.folder, "--bind", input.configDir, input.configDir);
	args.push("--unshare-pid", "--die-with-parent", "--chdir", input.folder);
	return args;
}

/** marimo's own arguments (after `uvx`). */
export function marimoArgs(file: string, port: number, token: string): string[] {
	return ["--with", MARIMO_AI_EXTRA, `marimo==${MARIMO_VERSION}`, "edit", "--sandbox", "--watch", "--headless", "--host", "127.0.0.1", "--port", String(port), "--token-password", token, file];
}

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const { port } = server.address() as { port: number };
			server.close(() => resolve(port));
		});
	});
}

type SessionState = "starting" | "ready" | "failed" | "stopped";

interface MarimoSession {
	/** Relay key (also names the config folder). */
	key: string;
	folder: string;
	file: string;
	port: number;
	token: string;
	sandboxed: boolean;
	state: SessionState;
	error: string | null;
	log: string[];
	started: number;
	lastUsed: number;
	child: ChildProcess | null;
}

interface SessionView {
	file: string;
	state: SessionState;
	url: string | null;
	sandboxed: boolean;
	error: string | null;
	log: string[];
}

interface MarimoManagerOptions {
	/** Data store (hidden inside the sandbox; marimo configs live in <store>/marimo/). */
	store: string;
	/** Our relay root for a key: http://127.0.0.1:<port>/nb-llm/<key>/v1. */
	relayUrl: (key: string) => string;
	/** Model names for marimo's picker (first = default). */
	modelNames: () => Promise<string[]>;
	/** Sandbox wanted (Settings). */
	sandbox: () => boolean;
}

export class MarimoManager {
	private readonly sessions = new Map<string, MarimoSession>();

	/** Is any notebook running? */
	anyRunning(): boolean {
		return this.sessions.size > 0;
	}
	private readonly timer: NodeJS.Timeout;
	private readonly options: MarimoManagerOptions;

	constructor(options: MarimoManagerOptions) {
		this.options = options;
		this.timer = setInterval(() => this.reapIdle(), 60_000);
		this.timer.unref();
	}

	/** The paper or collection folder a notebook folder lies in: the
	 * folder above it, when that is a folder of papers/ or collections/. */
	private around(folder: string): string | undefined {
		const above = dirname(folder);
		const places = storePlaces(this.options.store);
		return dirname(above) === places.papers || dirname(above) === places.collections ? above : undefined;
	}

	private id(folder: string, file: string): string {
		return join(folder, file);
	}

	view(session: MarimoSession | undefined, file: string): SessionView {
		if (!session) return { file, state: "stopped", url: null, sandboxed: false, error: null, log: [] };
		return {
			file,
			state: session.state,
			url: session.state === "ready" ? `http://127.0.0.1:${session.port}/?access_token=${session.token}` : null,
			sandboxed: session.sandboxed,
			error: session.error,
			log: session.log.slice(-12),
		};
	}

	status(folder: string, file: string): SessionView {
		const session = this.sessions.get(this.id(folder, file));
		if (session && session.state !== "stopped") session.lastUsed = Date.now();
		return this.view(session, file);
	}

	/** The running notebooks of one folder. */
	running(folder: string): string[] {
		return [...this.sessions.values()].filter((session) => session.folder === folder && (session.state === "ready" || session.state === "starting")).map((session) => session.file);
	}

	/** The relay key of a running notebook, null when it is not running. */
	keyOf(folder: string, file: string): string | null {
		const session = this.sessions.get(this.id(folder, file));
		return session && session.state !== "stopped" ? session.key : null;
	}

	byKey(key: string): MarimoSession | undefined {
		for (const session of this.sessions.values()) {
			if (session.key === key && session.state !== "stopped") {
				session.lastUsed = Date.now();
				return session;
			}
		}
		return undefined;
	}

	/** Start marimo for a notebook (or return the running one). */
	async start(folder: string, file: string, setupNames: string[]): Promise<SessionView> {
		const id = this.id(folder, file);
		const existing = this.sessions.get(id);
		if (existing && (existing.state === "ready" || existing.state === "starting")) {
			existing.lastUsed = Date.now();
			return this.view(existing, file);
		}
		const tools = await checkTools();
		if (!tools.uv) throw new Error("uv is not installed");
		const live = [...this.sessions.values()].filter((session) => session.state === "ready" || session.state === "starting");
		if (live.length >= MAX_RUNNING) {
			const oldest = live.sort((a, b) => a.lastUsed - b.lastUsed)[0];
			this.stopSession(oldest);
		}
		const key = randomBytes(18).toString("hex");
		const token = randomBytes(18).toString("hex");
		const port = await freePort();
		const configDir = join(storePlaces(this.options.store).marimo, key);
		mkdirSync(join(configDir, "marimo"), { recursive: true });
		const cssFile = join(configDir, "marimo", "pi-literature-review.css");
		writeFileSync(cssFile, MARIMO_CSS);
		writeFileSync(join(configDir, "marimo", "marimo.toml"), marimoConfig({
			relay: this.options.relayUrl(key),
			key,
			models: await this.options.modelNames(),
			setupNames,
			cssFile,
		}));
		const sandboxed = tools.sandbox && this.options.sandbox();
		const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: configDir };
		let command: string;
		let args: string[];
		if (sandboxed) {
			env.XDG_STATE_HOME = "/tmp/state";
			env.MPLCONFIGDIR = "/tmp/matplotlib";
			command = "bwrap";
			args = [...sandboxArgs({ folder, around: this.around(folder), configDir, store: this.options.store, uv: await uvFolders(), hidden: hiddenPaths() }), "uvx", ...marimoArgs(file, port, token)];
		} else {
			env.XDG_STATE_HOME = join(configDir, "state");
			env.MPLCONFIGDIR = join(configDir, "matplotlib");
			command = "uvx";
			args = marimoArgs(file, port, token);
		}
		const session: MarimoSession = { key, folder, file, port, token, sandboxed, state: "starting", error: null, log: [], started: Date.now(), lastUsed: Date.now(), child: null };
		this.sessions.set(id, session);
		const child = spawn(command, args, { cwd: folder, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" && !sandboxed });
		session.child = child;
		const keep = (chunk: Buffer) => {
			for (const line of chunk.toString("utf8").split(/\r?\n/)) {
				const text = line.replace(/\x1b\[[0-9;]*m/g, "").trim();
				// The access token appears in marimo's start banner; never keep it.
				if (text && !text.includes(token)) session.log.push(text.slice(0, 300));
			}
			if (session.log.length > LOG_LINES) session.log.splice(0, session.log.length - LOG_LINES);
		};
		child.stdout?.on("data", keep);
		child.stderr?.on("data", keep);
		child.on("error", (error) => {
			session.state = "failed";
			session.error = error.message;
		});
		child.on("exit", (code) => {
			if (session.state === "stopped") return;
			session.state = session.state === "ready" ? "stopped" : "failed";
			if (session.state === "failed") session.error ??= `marimo ended (exit code ${code ?? "?"})`;
			this.cleanup(session);
		});
		void this.waitReady(session);
		return this.view(session, file);
	}

	private async waitReady(session: MarimoSession): Promise<void> {
		const until = Date.now() + READY_TIMEOUT_MS;
		while (session.state === "starting" && Date.now() < until) {
			try {
				const response = await fetch(`http://127.0.0.1:${session.port}/health`, { signal: AbortSignal.timeout(2000) });
				if (response.ok) {
					session.state = "ready";
					return;
				}
			} catch {
				// not listening yet
			}
			await new Promise((resolve) => setTimeout(resolve, 700));
		}
		if (session.state === "starting") {
			session.error = "marimo did not start in time";
			this.stopSession(session, "failed");
		}
	}

	private cleanup(session: MarimoSession): void {
		try {
			rmSync(join(storePlaces(this.options.store).marimo, session.key), { recursive: true, force: true });
		} catch {
			// best effort
		}
	}

	private stopSession(session: MarimoSession, state: SessionState = "stopped"): void {
		const child = session.child;
		session.state = state;
		if (child && child.exitCode === null && child.pid) {
			try {
				if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
				else if (!session.sandboxed) process.kill(-child.pid, "SIGTERM");
				else child.kill("SIGTERM");
			} catch {
				child.kill("SIGTERM");
			}
		}
		this.cleanup(session);
	}

	stop(folder: string, file: string): void {
		const session = this.sessions.get(this.id(folder, file));
		if (session) this.stopSession(session);
	}

	/** Stop every notebook of one folder (the folder is about to be removed). */
	stopFolder(folder: string): void {
		for (const session of this.sessions.values()) if (session.folder === folder && (session.state === "ready" || session.state === "starting")) this.stopSession(session);
	}

	stopAll(): void {
		clearInterval(this.timer);
		for (const session of this.sessions.values()) if (session.state === "ready" || session.state === "starting") this.stopSession(session);
	}

	private reapIdle(): void {
		for (const session of this.sessions.values()) {
			if (session.state === "ready" && Date.now() - session.lastUsed > IDLE_MS) this.stopSession(session);
		}
	}
}

/** Terminal programs tried on Linux, with the argument that sets the
 * starting folder (empty: the process's working folder is used). */
const LINUX_TERMINALS: Array<[string, (dir: string) => string[]]> = [
	["ptyxis", (dir) => ["--new-window", `--working-directory=${dir}`]],
	["gnome-terminal", (dir) => [`--working-directory=${dir}`]],
	["konsole", (dir) => ["--workdir", dir]],
	["xfce4-terminal", (dir) => [`--working-directory=${dir}`]],
	["tilix", (dir) => ["-w", dir]],
	["kitty", (dir) => ["--directory", dir]],
	["alacritty", (dir) => ["--working-directory", dir]],
	["wezterm", (dir) => ["start", "--cwd", dir]],
	["foot", (dir) => ["-D", dir]],
	["x-terminal-emulator", () => []],
	["xterm", () => []],
];

/** The command that opens a terminal window in a folder, or null. */
export function terminalCommand(dir: string, platform: NodeJS.Platform = process.platform, find: (program: string) => string | null = which): { command: string; args: string[] } | null {
	if (platform === "darwin") return { command: "open", args: ["-a", "Terminal", dir] };
	if (platform === "win32") {
		if (find("wt")) return { command: "wt", args: ["-d", dir] };
		// PowerShell in a new console window; `start` opens it in the
		// working folder the process is spawned in (openTerminal sets it).
		return { command: "cmd", args: ["/c", "start", "", "powershell", "-NoExit"] };
	}
	for (const [program, args] of LINUX_TERMINALS) if (find(program)) return { command: program, args: args(dir) };
	return null;
}

/** Open the system terminal in a folder (outside the sandbox: the user's
 * own shell). False when no terminal program was found. */
export function openTerminal(dir: string): boolean {
	const found = terminalCommand(dir);
	if (!found) return false;
	try {
		spawn(found.command, found.args, { cwd: dir, stdio: "ignore", detached: true }).on("error", () => {}).unref();
		return true;
	} catch {
		return false;
	}
}

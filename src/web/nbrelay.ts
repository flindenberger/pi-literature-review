/**
 * The notebook relay: marimo's chat speaks to the model through this
 * server, never directly. marimo is configured with our address
 * (/nb-llm/<key>/v1) and a per-process key; the relay
 *  - sends every request to the model chosen in the Settings ("Notebook
 *    LLM"), whatever model name marimo sends,
 *  - merges marimo's system messages into one leading message (some chat
 *    templates, e.g. Qwen 3.5 on llama.cpp, accept only one at the start)
 *    and appends the paper's method sections when the user switched them
 *    on (invisible in the notebook, read anew on every request),
 *  - offers marimo one fixed model name ("LLM"), so the picker never goes
 *    stale when the Settings change while marimo runs,
 *  - sets the notebook's thinking level (Settings or the notebook head,
 *    default "low"): local servers get the
 *    template switch plus a token budget, online models that think get
 *    reasoning_effort, the text bridge the level,
 *  - keeps an online service's key here (marimo never sees it),
 *  - stops a streamed answer that loops (one line repeated over and over)
 *    and ends it with a note in the chat,
 *  - reads the server's counts at the end (prompt tokens, from cache) for
 *    the context display,
 *  - tells how every request ended (onEnd), for the relay's log.
 * Models that do not speak the OpenAI chat API (inside pi, e.g. Anthropic)
 * get a text-only bridge: marimo's tools are left out, the model answers
 * in text.
 */

import type { ServerResponse } from "node:http";
import type { ThinkingSetting } from "../config.ts";

/** The model name marimo's picker shows for the Coding Notebook LLM. */
const RELAY_MODEL = "LLM";
export const THINKING_SUFFIX = " (thinking on)";
export const NO_THINKING_SUFFIX = " (thinking off)";

export type NotebookTarget =
	| {
		kind: "openai";
		/** OpenAI-compatible root including /v1, no trailing slash. */
		v1: string;
		headers: Record<string, string>;
		/** Model name the upstream server expects. */
		model: string;
		/** Model name for messages (provider/id). */
		label: string;
		local: boolean;
		/** The model is known to think (pi's model data); an online model gets
		 * the thinking level as reasoning_effort only then. */
		reasoning?: boolean;
		/** Context window in tokens when known without asking the server
		 * (pi's model data). */
		contextWindow?: number;
	}
	| {
		kind: "text";
		label: string;
		local: boolean;
		/** One completion over the flattened conversation. */
		complete: (system: string, turns: ChatTurn[], thinking: ThinkingSetting, signal: AbortSignal) => Promise<string>;
	};

interface ChatTurn {
	role: "user" | "assistant";
	text: string;
}

/** The names marimo's model picker shows: one fixed name, whatever model
 * the Settings name, so a model change needs no marimo restart. The
 * thinking level is set in the notebook head, not in marimo. */
export function relayModelNames(): string[] {
	return [RELAY_MODEL];
}

/** true / false when the picked name asks for thinking on / off (names an
 * older marimo configuration may still send), undefined = the setting. */
export function thinkingOf(model: unknown): boolean | undefined {
	if (typeof model !== "string") return undefined;
	if (model.endsWith(THINKING_SUFFIX)) return true;
	if (model.endsWith(NO_THINKING_SUFFIX)) return false;
	return undefined;
}

/** Plain text of an OpenAI message content (string or parts). */
export function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content.map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "")).filter(Boolean).join("\n");
	}
	return "";
}

export type Message = Record<string, unknown> & { role?: unknown; content?: unknown };

/** All system messages merged into one at the start, order kept. */
export function mergeSystemMessages(messages: Message[]): Message[] {
	const system = messages.filter((message) => message.role === "system" || message.role === "developer");
	if (system.length === 0) return messages;
	const rest = messages.filter((message) => !(message.role === "system" || message.role === "developer"));
	const text = system.map((message) => contentText(message.content)).filter((part) => part.trim()).join("\n\n");
	return [{ role: "system", content: text }, ...rest];
}

/** The messages with `extra` appended to the leading system message (one
 * is added when there is none). */
export function appendSystem(messages: Message[], extra: string): Message[] {
	if (!extra) return messages;
	const [first, ...rest] = messages;
	if (first && (first.role === "system" || first.role === "developer")) {
		return [{ ...first, content: `${contentText(first.content)}\n\n${extra}` }, ...rest];
	}
	return [{ role: "system", content: extra }, ...messages];
}

/** Thinking budget per level for local servers (reasoning_budget_tokens).
 * Measured on a quantised coder model: "low" gave full points in 9 of 9
 * runs, unlimited thinking ran away. Online models get reasoning_effort
 * instead and keep their own limits. */
export const THINKING_BUDGET: Record<Exclude<ThinkingSetting, "off">, number> = { low: 1024, medium: 4096, high: 16384 };

/** The thinking level of one request: the picker's "thinking off" wins,
 * "thinking on" uses the setting (at least "low"), plain "LLM" the
 * setting. */
export function thinkingLevel(model: unknown, setting: ThinkingSetting): ThinkingSetting {
	const picked = thinkingOf(model);
	if (picked === false) return "off";
	if (picked === true) return setting === "off" ? "low" : setting;
	return setting;
}

/** The server's counts of one request, null when not sent. */
interface RelayCounts {
	promptTokens: number | null;
	cachedTokens: number | null;
	promptMs: number | null;
	outputTokens: number | null;
	outputMs: number | null;
}

interface RelayOptions {
	/** Appended to the system message (the paper's method sections). */
	extra?: string;
	/** The notebook's thinking setting (default "low"). */
	thinking?: ThinkingSetting;
	/** Last change of the shaped messages before they go out (trimming);
	 * `error` instead refuses the request with that message. */
	prepare?: (messages: Message[]) => { messages: Message[]; error?: string };
	/** Called once the answer is through: the server's prompt count (when
	 * it sent one) and why the answer ended. */
	onReply?: (reply: RelayReply) => void;
	/** Called once per request, whatever happened: how it ended. */
	onEnd?: (end: RelayEnd) => void;
}

/** How one relay request ended:
 *  - done: the model finished (`finish` tells why: stop, length,
 *    tool_calls ...),
 *  - loop: the relay stopped a looping answer,
 *  - cut: the model server's stream ended or broke without an end mark,
 *  - closed: marimo (the browser side) closed the connection first,
 *  - failed: the model server refused or did not answer,
 *  - refused: the relay refused the request (chat too long). */
export interface RelayEnd {
	status: number;
	outcome: "done" | "loop" | "cut" | "closed" | "failed" | "refused";
	finish: string | null;
	counts: RelayCounts;
	ms: number;
	error?: string;
}

export interface RelayReply {
	promptTokens: number | null;
	finish: string | null;
	/** The relay stopped a loop. */
	loop: boolean;
	counts: RelayCounts;
}

/** The request as it goes upstream: our model, one system message (plus
 * `extra`), the thinking level for the kind of server. */
export function shapeRequest(body: Record<string, unknown>, target: Extract<NotebookTarget, { kind: "openai" }>, options: RelayOptions = {}): Record<string, unknown> {
	const level = thinkingLevel(body.model, options.thinking ?? "low");
	const out: Record<string, unknown> = { ...body, model: target.model };
	if (Array.isArray(body.messages)) {
		out.messages = appendSystem(mergeSystemMessages(body.messages as Message[]), options.extra ?? "");
	}
	if (target.local) {
		// llama.cpp and compatible servers: the template switch plus a budget.
		const kwargs = (body.chat_template_kwargs && typeof body.chat_template_kwargs === "object") ? body.chat_template_kwargs as Record<string, unknown> : {};
		out.chat_template_kwargs = { ...kwargs, enable_thinking: level !== "off" };
		if (level !== "off") {
			out.reasoning_budget_tokens = THINKING_BUDGET[level];
			if (typeof body.max_tokens === "number") out.max_tokens = body.max_tokens + THINKING_BUDGET[level];
		}
	} else if (target.reasoning && level !== "off") {
		out.reasoning_effort = level;
	}
	return out;
}

/** The OpenAI model list marimo may ask for. */
export function modelsList(names: string[]): Record<string, unknown> {
	return { object: "list", data: names.map((id) => ({ id, object: "model", created: 0, owned_by: "pi-literature-review" })) };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
	res.end(JSON.stringify(body));
}

/** An OpenAI-style error marimo shows in its chat. */
export function sendRelayError(res: ServerResponse, status: number, message: string): void {
	sendJson(res, status, { error: { message, type: "relay_error" } });
}

/** A line repeated this often in one answer marks a loop. Measured on 60
 * answers of a small local model: good answers repeat a line at most 19
 * times, loops 82 times and more. */
export const LOOP_LINE_REPEATS = 40;

/** Lines that carry no words or legitimately come once per cell. */
function loopNeutral(line: string): boolean {
	return !/[\p{L}\p{N}]/u.test(line) || line.startsWith("```") || line.startsWith("@app.cell") || /^def _\(.*\):$/.test(line) || /^return\s*(\(\s*\))?$/.test(line);
}

/** Watches streamed text for one line repeated LOOP_LINE_REPEATS times;
 * `push` returns that line once it is reached. */
export class LoopWatch {
	private counts = new Map<string, number>();
	private partial = "";
	tripped: string | null = null;

	push(text: string): string | null {
		if (this.tripped !== null) return this.tripped;
		const lines = (this.partial + text).split("\n");
		this.partial = lines.pop() ?? "";
		for (const raw of lines) {
			const line = raw.trim();
			if (loopNeutral(line)) continue;
			const count = (this.counts.get(line) ?? 0) + 1;
			this.counts.set(line, count);
			if (count >= LOOP_LINE_REPEATS) {
				this.tripped = line;
				break;
			}
		}
		return this.tripped;
	}
}

/** The note the relay adds to the chat after stopping a loop. */
function loopNote(line: string): string {
	const shown = line.length > 80 ? `${line.slice(0, 80)}...` : line;
	return `\n\n[Stopped: the model repeated the line "${shown}" ${LOOP_LINE_REPEATS} times. Ask again.]`;
}

/** Reads the streamed answer (OpenAI server-sent events) as it passes and
 * reports a loop in the answer or in the model's thinking. */
class StreamWatch {
	private buffer = "";
	private decoder = new TextDecoder();
	private content = new LoopWatch();
	private reasoning = new LoopWatch();
	/** id, created and model of the last chunk, reused for our own chunks. */
	head: Record<string, unknown> = {};
	tripped: string | null = null;
	promptTokens: number | null = null;
	finish: string | null = null;
	counts: RelayCounts = { promptTokens: null, cachedTokens: null, promptMs: null, outputTokens: null, outputMs: null };

	/** Takes the next bytes (null at the end) and returns the complete
	 * lines among them, to be forwarded. */
	feed(bytes: Uint8Array | null): string {
		this.buffer += bytes ? this.decoder.decode(bytes, { stream: true }) : this.decoder.decode();
		const cut = bytes ? this.buffer.lastIndexOf("\n") + 1 : this.buffer.length;
		const complete = this.buffer.slice(0, cut);
		this.buffer = this.buffer.slice(cut);
		for (const raw of complete.split("\n")) {
			const line = raw.trim();
			if (!line.startsWith("data:")) continue;
			const data = line.slice(5).trim();
			if (data === "[DONE]") continue;
			let chunk: Record<string, unknown>;
			try {
				chunk = JSON.parse(data) as Record<string, unknown>;
			} catch {
				continue;
			}
			this.head = { id: chunk.id, created: chunk.created, model: chunk.model };
			const usage = chunk.usage as { prompt_tokens?: unknown } | undefined;
			if (usage && typeof usage.prompt_tokens === "number") this.promptTokens = usage.prompt_tokens;
			readCounts(chunk, this.counts);
			const choices = Array.isArray(chunk.choices) ? chunk.choices as Array<{ delta?: Record<string, unknown>; finish_reason?: unknown }> : [];
			for (const choice of choices) {
				if (typeof choice.finish_reason === "string") this.finish = choice.finish_reason;
				const delta = choice.delta ?? {};
				if (typeof delta.content === "string") this.tripped ??= this.content.push(delta.content);
				const thought = delta.reasoning_content ?? delta.reasoning;
				if (typeof thought === "string") this.tripped ??= this.reasoning.push(thought);
			}
		}
		return complete;
	}

	/** Our closing events after a stopped loop: the note, the end mark. */
	closing(line: string): string {
		const chunk = (delta: Record<string, unknown>, finish: string | null) => `data: ${JSON.stringify({ ...this.head, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
		return `\n${chunk({ content: loopNote(line) }, null)}${chunk({}, "stop")}data: [DONE]\n\n`;
	}
}

const emptyCounts = (): RelayCounts => ({ promptTokens: null, cachedTokens: null, promptMs: null, outputTokens: null, outputMs: null });

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** The counts of a chunk or reply into `counts`: OpenAI usage and
 * llama.cpp's timings (prompt_n = tokens read anew, cache_n = reused). */
function readCounts(chunk: Record<string, unknown>, counts: RelayCounts): void {
	const usage = chunk.usage as { prompt_tokens?: unknown; completion_tokens?: unknown; prompt_tokens_details?: { cached_tokens?: unknown } } | undefined;
	if (usage && typeof usage === "object") {
		counts.promptTokens = num(usage.prompt_tokens) ?? counts.promptTokens;
		counts.outputTokens = num(usage.completion_tokens) ?? counts.outputTokens;
		counts.cachedTokens = num(usage.prompt_tokens_details?.cached_tokens) ?? counts.cachedTokens;
	}
	const timings = chunk.timings as { prompt_n?: unknown; prompt_ms?: unknown; predicted_n?: unknown; predicted_ms?: unknown; cache_n?: unknown } | undefined;
	if (timings && typeof timings === "object") {
		const read = num(timings.prompt_n);
		const cached = num(timings.cache_n);
		if (cached !== null) counts.cachedTokens = cached;
		if (counts.promptTokens === null && read !== null) counts.promptTokens = read + (cached ?? 0);
		counts.promptMs = num(timings.prompt_ms) ?? counts.promptMs;
		counts.outputTokens ??= num(timings.predicted_n);
		counts.outputMs = num(timings.predicted_ms) ?? counts.outputMs;
	}
}

/** One chat completion through the relay; `extra` is appended to the
 * system message. A streamed answer is watched for loops: one line
 * repeated LOOP_LINE_REPEATS times stops the model and ends the answer with
 * a note. */
export async function relayChat(body: Record<string, unknown>, target: NotebookTarget, res: ServerResponse, signal: AbortSignal, options: RelayOptions = {}, fetchImpl: typeof fetch = fetch): Promise<void> {
	const started = Date.now();
	const end = (status: number, outcome: RelayEnd["outcome"], rest: { finish?: string | null; counts?: RelayCounts; error?: string } = {}) => {
		try {
			options.onEnd?.({ status, outcome, finish: rest.finish ?? null, counts: rest.counts ?? emptyCounts(), ms: Date.now() - started, ...(rest.error ? { error: rest.error } : {}) });
		} catch {
			// the log never stops a chat
		}
	};
	if (target.kind === "openai") {
		const request = shapeRequest(body, target, options);
		if (options.prepare && Array.isArray(request.messages)) {
			const prepared = options.prepare(request.messages as Message[]);
			if (prepared.error) {
				end(400, "refused", { error: prepared.error });
				return sendRelayError(res, 400, prepared.error);
			}
			request.messages = prepared.messages;
		}
		// The usage chunk tells how long the prompt really was.
		if (body.stream === true && !(body.stream_options && typeof body.stream_options === "object")) request.stream_options = { include_usage: true };
		let upstream: Response;
		const stop = new AbortController();
		try {
			upstream = await fetchImpl(`${target.v1}/chat/completions`, {
				method: "POST",
				headers: { "content-type": "application/json", ...target.headers },
				body: JSON.stringify(request),
				signal: AbortSignal.any([signal, stop.signal]),
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			end(502, signal.aborted ? "closed" : "failed", { error: message });
			return sendRelayError(res, 502, `the notebook's model server did not answer (${target.v1}): ${message}`);
		}
		res.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json", "cache-control": "no-store" });
		if (!upstream.body) {
			res.end();
			end(upstream.status, upstream.ok ? "cut" : "failed", { error: "empty reply" });
			return;
		}
		const reader = upstream.body.getReader();
		const watch = (upstream.headers.get("content-type") ?? "").includes("text/event-stream") ? new StreamWatch() : null;
		const whole: Uint8Array[] = [];
		let broke: string | null = null;
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (!watch) {
					if (done) break;
					res.write(value);
					whole.push(value);
					continue;
				}
				const complete = watch.feed(done ? null : value);
				if (complete) res.write(complete);
				if (done) break;
				if (watch.tripped !== null) {
					stop.abort();
					res.write(watch.closing(watch.tripped));
					break;
				}
			}
		} catch (error) {
			// the browser or the model server went away; end what was sent
			broke = error instanceof Error ? error.message : String(error);
		}
		res.end();
		if (!upstream.ok) {
			end(upstream.status, "failed", { error: Buffer.concat(whole).toString("utf8").trim().slice(0, 300) || upstream.statusText });
			return;
		}
		if (watch) {
			const loop = watch.tripped !== null;
			const outcome = loop ? "loop" : signal.aborted ? "closed" : broke !== null || watch.finish === null ? "cut" : "done";
			end(upstream.status, outcome, { finish: watch.finish, counts: watch.counts, ...(broke !== null && !signal.aborted ? { error: broke } : {}) });
			options.onReply?.({ promptTokens: watch.promptTokens, finish: loop ? "stop" : watch.finish, loop, counts: watch.counts });
			return;
		}
		let reply: { usage?: { prompt_tokens?: unknown }; choices?: Array<{ finish_reason?: unknown }> } = {};
		try {
			reply = JSON.parse(Buffer.concat(whole).toString("utf8"));
		} catch {
			// not JSON: nothing to learn
		}
		const promptTokens = typeof reply.usage?.prompt_tokens === "number" ? reply.usage.prompt_tokens : null;
		const finish = typeof reply.choices?.[0]?.finish_reason === "string" ? reply.choices[0].finish_reason as string : null;
		const counts: RelayCounts = { promptTokens: null, cachedTokens: null, promptMs: null, outputTokens: null, outputMs: null };
		readCounts(reply as Record<string, unknown>, counts);
		end(upstream.status, signal.aborted ? "closed" : broke !== null || finish === null ? "cut" : "done", { finish, counts, ...(broke !== null && !signal.aborted ? { error: broke } : {}) });
		options.onReply?.({ promptTokens, finish, loop: false, counts });
		return;
	}
	// Text-only bridge (a pi model without the OpenAI chat API). marimo
	// offers its tools with every request; the bridge leaves them out and
	// answers in text, so tool results never come back.
	const messages = Array.isArray(body.messages) ? body.messages as Message[] : [];
	const system = [...messages.filter((message) => message.role === "system" || message.role === "developer").map((message) => contentText(message.content)), options.extra ?? ""].filter(Boolean).join("\n\n");
	const turns: ChatTurn[] = messages
		.filter((message) => message.role === "user" || message.role === "assistant")
		.map((message) => ({ role: message.role as "user" | "assistant", text: contentText(message.content) }))
		.filter((turn) => turn.text.trim());
	let text: string;
	try {
		text = await target.complete(system, turns, thinkingLevel(body.model, options.thinking ?? "low"), signal);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		end(502, signal.aborted ? "closed" : "failed", { error: message });
		return sendRelayError(res, 502, `the notebook's model did not answer: ${message}`);
	}
	end(200, "done", { finish: "stop" });
	const id = `chatcmpl-${Date.now()}`;
	const created = Math.floor(Date.now() / 1000);
	const model = typeof body.model === "string" ? body.model : target.label;
	if (body.stream === true) {
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
		const chunk = (delta: Record<string, unknown>, finish: string | null) => `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
		res.write(chunk({ role: "assistant", content: text }, null));
		res.write(chunk({}, "stop"));
		res.end("data: [DONE]\n\n");
		return;
	}
	sendJson(res, 200, { id, object: "chat.completion", created, model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] });
}

/** A flat transcript for models that take one user message. */
export function transcript(turns: ChatTurn[]): string {
	if (turns.length === 1) return turns[0].text;
	return turns.map((turn) => `${turn.role === "user" ? "User" : "Assistant"}: ${turn.text}`).join("\n\n");
}

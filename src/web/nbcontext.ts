/**
 * Context of the notebook's chat: how full the model's window is, and
 * staged trimming when a long conversation no longer fits.
 *
 * The window size comes from the model (pi's model data, or the local
 * server's /props, /slots, /v1/models). When it is unknown -- an online
 * API -- nothing is trimmed: the limits follow the model actually
 * connected, so a model with a large window is never cut by numbers
 * measured on a small one.
 *
 * Trimming works on the OpenAI message list, in stages, only when the
 * estimated prompt passes the limit (window minus room for the answer):
 *   0  always kept: the system message, the first question, the last
 *      KEEP_TURNS questions with everything after them;
 *   1  code blocks in older answers become a placeholder (the current code
 *      is in the notebook's cells), older tool results too;
 *   2  older answers shrink to their first paragraph; questions stay whole;
 *   3  the oldest turns are left out (never the first question). marimo
 *      (0.26) sends the cells as "Notebook context update" parts in the
 *      questions: all cells with the first, then only the changed ones.
 *      The updates of the left-out turns are folded into the first
 *      question's update, so the model still sees every current cell;
 *   4  tool results are replaced by a placeholder from the oldest on, also
 *      inside the last turns (an agent run is one long turn: one question,
 *      dozens of tool calls); the newest KEEP_TOOL_RESULTS stay whole, the
 *      calls themselves and the model's text stay.
 * Once trimming starts it goes down to TARGET_SHARE of the limit, and a
 * reached stage stays for the conversation: the start of the prompt then
 * stays the same from turn to turn and the model server can reuse it.
 */

import { contentText, type Message } from "./nbrelay.ts";

/** The last questions kept whole, with their answers. */
export const KEEP_TURNS = 3;
/** Tool results always kept whole at stage 4 (the newest). */
export const KEEP_TOOL_RESULTS = 5;
/** After trimming the prompt is at most this share of the limit. */
export const TARGET_SHARE = 0.65;
/** Characters per token before the server reported a real count. */
const DEFAULT_CHARS_PER_TOKEN = 3.5;
export const CODE_PLACEHOLDER = "[code omitted - the current version is in the notebook cells]";
export const ANSWER_PLACEHOLDER = "[rest of the answer omitted]";
export const TOOL_PLACEHOLDER = "[tool result omitted]";

/** Room kept for the answer (thinking included): a fifth of the window,
 * at least 4096 and at most 16384 tokens, never more than half. */
export function answerRoom(window: number): number {
	return Math.min(Math.floor(window / 2), Math.max(4096, Math.min(16384, Math.round(window * 0.2))));
}

/** The longest prompt that leaves room for the answer. */
export function promptLimit(window: number): number {
	return window - answerRoom(window);
}

/** What the relay remembers about one chat. */
export interface ContextState {
	/** The first question: a new chat in marimo starts a new state. */
	first: string;
	/** Highest stage used so far (0 = nothing trimmed). */
	stage: 0 | 1 | 2 | 3 | 4;
	/** Turns left out at stage 3 (oldest first, never the first question). */
	dropped: number;
	/** Tool results replaced at stage 4 (oldest first). */
	toolsCut?: number;
	/** Characters per token, from the server's last count. */
	charsPerToken: number;
	/** The model's window, null = unknown (nothing is trimmed). */
	window: number | null;
	/** Prompt tokens of the last request (server count, else estimate). */
	used: number | null;
	/** The last answer was cut at the length limit. */
	cut: boolean;
	/** The last request left turns out or shortened them. */
	trimmed: boolean;
	/** What the last request was made of, in characters. */
	parts?: ContextParts;
	/** Prompt tokens the server took from its cache (when it said). */
	cached?: number | null;
}

/** The parts of one request, in characters. */
interface ContextParts {
	/** marimo's system prompt (without the method sections). */
	instructions: number;
	/** The paper's method sections appended by the relay. */
	methods: number;
	/** marimo's tool descriptions. */
	tools: number;
	/** The notebook's cells (marimo's context updates). */
	cells: number;
	/** Questions, answers, tool calls and results. */
	conversation: number;
}

/** What a request is made of: `methodsChars` = length of the method
 * sections in the system message, `toolsChars` = the tool list as sent. */
export function contextParts(messages: Message[], methodsChars: number, toolsChars: number): ContextParts {
	const parts: ContextParts = { instructions: 0, methods: 0, tools: toolsChars, cells: 0, conversation: 0 };
	for (const message of messages) {
		if (message.role === "system" || message.role === "developer") {
			const length = contentText(message.content).length;
			const methods = Math.min(methodsChars, length);
			parts.methods += methods;
			parts.instructions += length - methods;
			continue;
		}
		parts.conversation += 8;
		if (message.tool_calls) parts.conversation += JSON.stringify(message.tool_calls).length;
		if (message.role === "user" && Array.isArray(message.content)) {
			for (const part of message.content) {
				const text = part && typeof part === "object" ? (part as { text?: unknown }).text : undefined;
				if (typeof text !== "string") continue;
				if (text.startsWith(CONTEXT_UPDATE)) parts.cells += text.length;
				else parts.conversation += text.length + 1;
			}
			continue;
		}
		parts.conversation += contentText(message.content).length;
	}
	return parts;
}

export function freshState(first: string, window: number | null): ContextState {
	return { first, stage: 0, dropped: 0, charsPerToken: DEFAULT_CHARS_PER_TOKEN, window, used: null, cut: false, trimmed: false };
}

/** Characters of a message list as the model reads them. */
export function messageChars(messages: Message[]): number {
	let chars = 0;
	for (const message of messages) {
		chars += contentText(message.content).length + 8;
		if (message.tool_calls) chars += JSON.stringify(message.tool_calls).length;
	}
	return chars;
}

export function estimateTokens(messages: Message[], charsPerToken: number): number {
	return Math.ceil(messageChars(messages) / charsPerToken);
}

/** The conversation split into turns, each starting with a user message;
 * `head` holds what comes before the first question (the system message). */
function turnsOf(messages: Message[]): { head: Message[]; turns: Message[][] } {
	const head: Message[] = [];
	const turns: Message[][] = [];
	for (const message of messages) {
		if (message.role === "user") turns.push([message]);
		else if (turns.length) turns[turns.length - 1].push(message);
		else head.push(message);
	}
	return { head, turns };
}

function withText(message: Message, text: string): Message {
	return { ...message, content: text };
}

/** One older message at a stage (1 or 2); questions stay whole. */
function shorten(message: Message, stage: number): Message {
	if (message.role === "tool") return withText(message, TOOL_PLACEHOLDER);
	if (message.role !== "assistant") return message;
	let text = contentText(message.content).replace(/```[\s\S]*?(?:```|$)/g, CODE_PLACEHOLDER);
	if (stage >= 2) {
		const first = text.split(/\n\s*\n/).find((part) => part.trim()) ?? "";
		if (first.trim() !== text.trim()) text = `${first.trim()}\n\n${ANSWER_PLACEHOLDER}`;
	}
	return withText(message, text);
}

export const CONTEXT_UPDATE = "Notebook context update:\n";

interface CellUpdate {
	cellIds?: unknown;
	cells?: Array<{ id?: unknown; code?: unknown }>;
	[key: string]: unknown;
}

/** Index of the message's one context-update part and its data; null when
 * there is none, more than one, or it is not readable JSON. */
function updateOf(message: Message): { index: number; data: CellUpdate } | null {
	if (!Array.isArray(message.content)) return null;
	const found: number[] = [];
	message.content.forEach((part, index) => {
		const text = part && typeof part === "object" ? (part as { text?: unknown }).text : undefined;
		if (typeof text === "string" && text.startsWith(CONTEXT_UPDATE)) found.push(index);
	});
	if (found.length !== 1) return null;
	try {
		const data = JSON.parse((message.content[found[0]] as { text: string }).text.slice(CONTEXT_UPDATE.length)) as CellUpdate;
		if (!data || typeof data !== "object" || !Array.isArray(data.cells)) return null;
		return { index: found[0], data };
	} catch {
		return null;
	}
}

/**
 * The first question with the cell updates of the left-out turns folded
 * into its own: the newest code per cell, only the cells the newest update
 * still lists, in that order. null when a form is not as expected (the
 * turns are then left out as they are).
 */
export function foldUpdates(first: Message, droppedQuestions: Message[], newestIds: unknown): Message | null {
	const own = updateOf(first);
	if (!own) return null;
	const code = new Map<string, unknown>();
	let ids: unknown = own.data.cellIds;
	for (const update of [own.data, ...droppedQuestions.map((question) => updateOf(question)?.data)]) {
		if (!update) continue;
		for (const cell of update.cells ?? []) if (typeof cell?.id === "string") code.set(cell.id, cell.code);
		if (Array.isArray(update.cellIds)) ids = update.cellIds;
	}
	if (Array.isArray(newestIds)) ids = newestIds;
	if (!Array.isArray(ids)) return null;
	const cells = ids.filter((id): id is string => typeof id === "string" && code.has(id)).map((id) => ({ code: code.get(id), id }));
	const data = { ...own.data, cellIds: ids, cells };
	const content = [...(first.content as unknown[])];
	content[own.index] = { ...(content[own.index] as object), text: CONTEXT_UPDATE + JSON.stringify(data) };
	return { ...first, content };
}

/** The cellIds of the newest context update in the messages. */
function newestCellIds(messages: Message[]): unknown {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].role !== "user") continue;
		const update = updateOf(messages[i]);
		if (update && Array.isArray(update.data.cellIds)) return update.data.cellIds;
	}
	return undefined;
}

/** The messages at a stage with `dropped` older turns left out and, at
 * stage 4, the oldest `toolsCut` tool results replaced. */
export function applyStage(messages: Message[], stage: number, dropped: number, toolsCut = 0): Message[] {
	const turned = turnStage(messages, stage, dropped);
	return stage >= 4 && toolsCut > 0 ? cutToolResults(turned, toolsCut) : turned;
}

/** The oldest `count` tool results replaced by the placeholder; the newest
 * KEEP_TOOL_RESULTS always stay. */
function cutToolResults(messages: Message[], count: number): Message[] {
	const total = messages.filter((message) => message.role === "tool").length;
	let left = Math.min(count, total - KEEP_TOOL_RESULTS);
	if (left <= 0) return messages;
	return messages.map((message) => {
		if (message.role !== "tool" || left <= 0) return message;
		left--;
		return contentText(message.content) === TOOL_PLACEHOLDER ? message : withText(message, TOOL_PLACEHOLDER);
	});
}

/** Stages 1 to 3: older turns shortened or left out. */
function turnStage(messages: Message[], stage: number, dropped: number): Message[] {
	if (stage === 0) return messages;
	const { head, turns } = turnsOf(messages);
	if (turns.length <= KEEP_TURNS) return messages;
	const kept = turns.slice(-KEEP_TURNS);
	const older = turns.slice(0, -KEEP_TURNS);
	const out: Message[] = [...head];
	const leftOut = stage >= 3 ? older.slice(1, dropped + 1).map((turn) => turn[0]) : [];
	older.forEach((turn, index) => {
		const [question, ...rest] = turn;
		if (index === 0) {
			// The first question always stays (with the cells of the left-out
			// turns); its answer shrinks like the others.
			out.push(leftOut.length ? foldUpdates(question, leftOut, newestCellIds(messages)) ?? question : question);
			if (stage < 3 || dropped === 0) out.push(...rest.map((message) => shorten(message, stage)));
			return;
		}
		if (stage >= 3 && index <= dropped) return;
		out.push(...turn.map((message) => shorten(message, Math.min(stage, 2))));
	});
	for (const turn of kept) out.push(...turn);
	return out;
}

interface TrimResult {
	messages: Message[];
	state: ContextState;
	/** Estimated prompt tokens of the messages sent. */
	estimate: number;
	/** Even the kept part does not fit: the relay answers with a message. */
	overflow: boolean;
}

/** The messages to send for this request and the state to keep;
 * `fixedChars` = what is sent besides the messages (marimo's tools). */
export function trimForContext(messages: Message[], before: ContextState, fixedChars = 0): TrimResult {
	const state: ContextState = { ...before, trimmed: false };
	const tokensOf = (list: Message[]) => Math.ceil((messageChars(list) + fixedChars) / state.charsPerToken);
	const estimateAt = (stage: number, dropped: number, toolsCut: number) => {
		const list = applyStage(messages, stage, dropped, toolsCut);
		return { list, tokens: tokensOf(list) };
	};
	if (!state.window) {
		const tokens = tokensOf(messages);
		return { messages, state, estimate: tokens, overflow: false };
	}
	const limit = promptLimit(state.window);
	let current = estimateAt(state.stage, state.dropped, state.toolsCut ?? 0);
	if (current.tokens > limit) {
		// Go down to the target, one step at a time, and keep the step reached.
		// Going well below the limit means one cut serves several requests,
		// so the server's cache is not broken on every tool call.
		const target = Math.floor(limit * TARGET_SHARE);
		const olderTurns = Math.max(0, turnsOf(messages).turns.length - KEEP_TURNS - 1);
		const tools = messages.filter((message) => message.role === "tool").length;
		const steps: Array<[0 | 1 | 2 | 3 | 4, number, number]> = [[1, 0, 0], [2, 0, 0]];
		for (let dropped = 1; dropped <= olderTurns; dropped++) steps.push([3, dropped, 0]);
		for (let cut = 1; cut <= tools - KEEP_TOOL_RESULTS; cut++) steps.push([4, olderTurns, cut]);
		const reached = [state.stage, state.dropped, state.toolsCut ?? 0];
		const after = (step: number[]) => step[0] !== reached[0] ? step[0] > reached[0] : step[1] !== reached[1] ? step[1] > reached[1] : step[2] > reached[2];
		for (const [stage, dropped, cut] of steps) {
			if (!after([stage, dropped, cut])) continue;
			current = estimateAt(stage, dropped, cut);
			state.stage = stage;
			state.dropped = dropped;
			state.toolsCut = cut;
			if (current.tokens <= target) break;
		}
		if (current.tokens > limit) return { messages: current.list, state, estimate: current.tokens, overflow: true };
	}
	state.trimmed = state.stage > 0 && current.list !== messages;
	return { messages: current.list, state, estimate: current.tokens, overflow: false };
}

/** The state after a reply: the server's prompt count corrects the
 * characters per token; a stop at the length limit is remembered. */
export function afterReply(state: ContextState, sentChars: number, promptTokens: number | null, finish: string | null, estimate: number, cached: number | null = null): ContextState {
	const next = { ...state, cut: finish === "length", used: promptTokens ?? estimate, cached };
	if (promptTokens && promptTokens > 0 && sentChars > 0) next.charsPerToken = Math.min(8, Math.max(1.5, sentChars / promptTokens));
	return next;
}

/** The first question of a message list (the key of a chat). */
export function firstQuestion(messages: Message[]): string {
	const first = messages.find((message) => message.role === "user");
	return first ? contentText(first.content).slice(0, 2000) : "";
}

/** The context window a local server reports: llama.cpp style /props,
 * /slots, /v1/models (meta.n_ctx) or Ollama's /api/ps for the model in
 * use. null when none answers. */
export async function serverWindow(v1: string, model: string, fetchImpl: typeof fetch = fetch): Promise<number | null> {
	const root = v1.replace(/\/v1\/?$/, "");
	const get = async (url: string): Promise<unknown> => {
		try {
			const response = await fetchImpl(url, { signal: AbortSignal.timeout(1500) });
			return response.ok ? await response.json() : null;
		} catch {
			return null;
		}
	};
	const positive = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);
	const props = await get(`${root}/props`) as { default_generation_settings?: { n_ctx?: unknown }; n_ctx?: unknown } | null;
	const fromProps = positive(props?.default_generation_settings?.n_ctx) ?? positive(props?.n_ctx);
	if (fromProps) return fromProps;
	const slots = await get(`${root}/slots`);
	if (Array.isArray(slots)) {
		const fromSlots = positive((slots[0] as { n_ctx?: unknown } | undefined)?.n_ctx);
		if (fromSlots) return fromSlots;
	}
	const models = await get(`${v1.replace(/\/+$/, "")}/models`) as { data?: Array<{ id?: unknown; meta?: { n_ctx?: unknown } }> } | null;
	const entry = models?.data?.find((item) => item.id === model) ?? models?.data?.[0];
	const fromModels = positive(entry?.meta?.n_ctx);
	if (fromModels) return fromModels;
	const ps = await get(`${root}/api/ps`) as { models?: Array<{ name?: unknown; model?: unknown; context_length?: unknown }> } | null;
	const running = ps?.models?.find((item) => item.name === model || item.model === model) ?? ps?.models?.[0];
	return positive(running?.context_length);
}

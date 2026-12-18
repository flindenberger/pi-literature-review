/** Offline tests for src/web/nbrelay.ts (marimo's chat to the model) and
 * the pure parts of src/web/marimo.ts (sandbox and start commands). */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hiddenPaths, marimoArgs, sandboxArgs, terminalCommand } from "./marimo.ts";
import { appendSystem, contentText, LOOP_LINE_REPEATS, LoopWatch, mergeSystemMessages, THINKING_BUDGET, thinkingLevel, modelsList, relayChat, type RelayEnd, type RelayReply, relayModelNames, shapeRequest, thinkingOf, transcript, type NotebookTarget } from "./nbrelay.ts";

// Model names: the thinking switch only for local servers.
assert.deepEqual(relayModelNames(), ["LLM"]);
assert.equal(thinkingOf("LLM (thinking on)"), true);
assert.equal(thinkingOf("LLM (thinking off)"), false);
assert.equal(thinkingOf("qwen"), undefined);
assert.equal(modelsList(["a"]).object, "list");

// System messages merged into one at the start.
assert.deepEqual(mergeSystemMessages([{ role: "system", content: "A" }, { role: "user", content: "q" }, { role: "system", content: [{ type: "text", text: "B" }] }]), [{ role: "system", content: "A\n\nB" }, { role: "user", content: "q" }]);
assert.equal(contentText([{ type: "text", text: "x" }, { type: "image_url" }]), "x");

const local: Extract<NotebookTarget, { kind: "openai" }> = { kind: "openai", v1: "http://x/v1", headers: {}, model: "real-model", label: "real-model", local: true };
// Our model replaces marimo's; the thinking level from the setting, the
// picker's "thinking off" wins; a local server gets switch + budget.
const shaped = shapeRequest({ model: "LLM (thinking off)", messages: [{ role: "system", content: "A" }, { role: "system", content: "B" }, { role: "user", content: "q" }], stream: true }, local);
assert.equal(shaped.model, "real-model");
assert.deepEqual(shaped.chat_template_kwargs, { enable_thinking: false });
assert.equal(shaped.reasoning_budget_tokens, undefined);
assert.equal((shaped.messages as unknown[]).length, 2);
const lowLocal = shapeRequest({ model: "LLM", messages: [], max_tokens: 1000 }, local);
assert.deepEqual([lowLocal.chat_template_kwargs, lowLocal.reasoning_budget_tokens, lowLocal.max_tokens], [{ enable_thinking: true }, THINKING_BUDGET.low, 1000 + THINKING_BUDGET.low]);
assert.equal(shapeRequest({ model: "LLM", messages: [] }, local, { thinking: "medium" }).reasoning_budget_tokens, 4096);
assert.equal(thinkingLevel("LLM (thinking on)", "off"), "low");
assert.equal(thinkingLevel("LLM (thinking on)", "high"), "high");
assert.equal(thinkingLevel("LLM", "off"), "off");
// Online: nothing for a model not known to think; reasoning_effort for one that does.
const online = { ...local, local: false };
assert.deepEqual(Object.keys(shapeRequest({ model: "LLM", messages: [] }, online)).sort(), ["messages", "model"]);
assert.equal(shapeRequest({ model: "LLM", messages: [] }, { ...online, reasoning: true }).reasoning_effort, "low");
assert.equal(shapeRequest({ model: "LLM (thinking off)", messages: [] }, { ...online, reasoning: true }).reasoning_effort, undefined);
// The method sections go behind the merged system message.
const withMethods = shapeRequest({ model: "LLM", messages: [{ role: "system", content: "A" }, { role: "system", content: "B" }, { role: "user", content: "q" }] }, local, { extra: "METHODS" });
assert.deepEqual(withMethods.messages, [{ role: "system", content: "A\n\nB\n\nMETHODS" }, { role: "user", content: "q" }]);
assert.deepEqual(appendSystem([{ role: "user", content: "q" }], "M"), [{ role: "system", content: "M" }, { role: "user", content: "q" }]);
assert.deepEqual(appendSystem([{ role: "user", content: "q" }], ""), [{ role: "user", content: "q" }]);
assert.equal(transcript([{ role: "user", text: "a" }]), "a");
assert.equal(transcript([{ role: "user", text: "a" }, { role: "assistant", text: "b" }, { role: "user", text: "c" }]), "User: a\n\nAssistant: b\n\nUser: c");

// Loop watch: one line repeated LOOP_LINE_REPEATS times, across pushes;
// lines without words, code fences and marimo's per-cell lines never count.
const watch = new LoopWatch();
for (let i = 0; i < LOOP_LINE_REPEATS - 1; i++) assert.equal(watch.push("import concurrent\n```\n```python\n# -----\n@app.cell\ndef _():\n    return\n"), null);
assert.equal(watch.push("import conc"), null);
assert.equal(watch.push("urrent\n"), "import concurrent");
const quiet = new LoopWatch();
for (let i = 0; i < 200; i++) quiet.push(`x_${i} = ${i}\n# ------\n\n| --- | --- |\n`);
assert.equal(quiet.tripped, null);

// The sandbox: secrets and the store hidden, only the folders that need it writable.
const args = sandboxArgs({ folder: "/s/notebooks/p", configDir: "/s/marimo/k", store: "/s", uv: ["/h/.cache/uv"], hidden: { dirs: ["/h/.ssh"], files: ["/h/.netrc"] } });
const pairs = (flag: string) => args.flatMap((value, i) => (value === flag ? [args[i + 1]] : []));
assert.deepEqual(pairs("--tmpfs"), ["/tmp", "/h/.ssh", "/s"]);
assert.deepEqual(pairs("--bind"), ["/h/.cache/uv", "/s/notebooks/p", "/s/marimo/k"]);
assert.ok(args.indexOf("--tmpfs") < args.indexOf("--bind"), "the store is hidden before the notebook folder is bound back");
assert.ok(args.includes("--unshare-pid") && args.includes("--die-with-parent"));
assert.deepEqual(args.slice(args.indexOf("--ro-bind", 2), args.indexOf("--ro-bind", 2) + 3), ["--ro-bind", "/dev/null", "/h/.netrc"]);
assert.ok(hiddenPaths("/nonexistent-home").dirs.length === 0);
{
	// Logins of AI tools, snap browsers and command histories are hidden.
	const home = mkdtempSync(join(tmpdir(), "plr-home-"));
	for (const dir of [".claude", "snap/firefox", "snap/astral-uv"]) mkdirSync(join(home, dir), { recursive: true });
	for (const file of [".claude.json", ".bash_history"]) writeFileSync(join(home, file), "x");
	assert.deepEqual(hiddenPaths(home), { dirs: [join(home, ".claude"), join(home, "snap/firefox")], files: [join(home, ".claude.json"), join(home, ".bash_history")] });
	rmSync(home, { recursive: true, force: true });
}
const marimo = marimoArgs("vos.py", 1234, "tok");
assert.deepEqual(marimo.slice(-11), ["edit", "--sandbox", "--watch", "--headless", "--host", "127.0.0.1", "--port", "1234", "--token-password", "tok", "vos.py"]);
assert.ok(marimo[1].startsWith("pydantic-ai-slim[openai]"));

// The terminal per system.
assert.deepEqual(terminalCommand("/d", "darwin"), { command: "open", args: ["-a", "Terminal", "/d"] });
assert.deepEqual(terminalCommand("/d", "linux", (program) => (program === "konsole" ? "/usr/bin/konsole" : null)), { command: "konsole", args: ["--workdir", "/d"] });
assert.deepEqual(terminalCommand("/d", "linux", (program) => (program === "ptyxis" || program === "x-terminal-emulator" ? `/usr/bin/${program}` : null)), { command: "ptyxis", args: ["--new-window", "--working-directory=/d"] });
assert.equal(terminalCommand("/d", "linux", () => null), null);
assert.equal(terminalCommand("C:\\d", "win32", (program) => (program === "wt" ? "wt.exe" : null))?.command, "wt");
assert.deepEqual(terminalCommand("C:\\d", "win32", () => null), { command: "cmd", args: ["/c", "start", "", "powershell", "-NoExit"] });

// The relay against a fake model server: one system message arrives, the
// answer streams back unchanged.
const seen: Array<Record<string, unknown>> = [];
let loopAborted = false;
const upstream = createServer((req: IncomingMessage, res) => {
	let body = "";
	req.on("data", (chunk) => (body += chunk));
	req.on("end", () => {
		seen.push(JSON.parse(body));
		if ((JSON.parse(body) as { loop?: boolean }).loop) {
			// A looping model: the same line forever, events cut mid-line.
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.on("close", () => (loopAborted = true));
			const event = `data: ${JSON.stringify({ id: "c1", created: 1, model: "m", choices: [{ index: 0, delta: { content: "import concurrent\n" } }] })}\n\n`;
			const timer = setInterval(() => {
				if (res.destroyed) return clearInterval(timer);
				res.write(event.slice(0, 20));
				res.write(event.slice(20));
			}, 1);
			return;
		}
		if ((JSON.parse(body) as { slow?: unknown }).slow) {
			// One piece, then nothing for a while (marimo closes meanwhile).
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write('data: {"choices":[{"delta":{"content":"Par"}}]}\n\n');
			const timer = setTimeout(() => res.end(), 3000);
			res.on("close", () => clearTimeout(timer));
			return;
		}
		if ((JSON.parse(body) as { fail?: unknown }).fail) {
			res.writeHead(500, { "content-type": "application/json" });
			res.end('{"error":{"message":"out of memory"}}');
			return;
		}
		if ((JSON.parse(body) as { tools?: unknown }).tools) {
			// Thinking, a tool call in two pieces, llama.cpp's timings.
			res.writeHead(200, { "content-type": "text/event-stream" });
			const event = (delta: object, extra: object = {}) => `data: ${JSON.stringify({ choices: [{ index: 0, delta }], ...extra })}\n\n`;
			res.end(event({ reasoning_content: "Look at " }) + event({ reasoning_content: "the cells." })
				+ event({ tool_calls: [{ index: 0, id: "t1", function: { name: "get_cell_outputs", arguments: "{\"id\":" } }] })
				+ event({ tool_calls: [{ index: 0, function: { arguments: "\"a\"}" } }] })
				+ `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], timings: { prompt_n: 200, cache_n: 1800, prompt_ms: 1500, predicted_n: 40, predicted_ms: 2000 } })}\n\ndata: [DONE]\n\n`);
			return;
		}
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end('data: {"choices":[{"delta":{"content":"Paris"}}]}\n\ndata: [DONE]\n\n');
	});
});
await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
const front = createServer(async (req, res) => {
	let body = "";
	for await (const chunk of req) body += chunk;
	const port = (upstream.address() as AddressInfo).port;
	const target: NotebookTarget = req.url === "/text"
		? { kind: "text", label: "pi/claude", local: false, complete: async (system, turns, thinking) => `${system}|${turns.map((turn) => turn.text).join(",")}|${thinking}` }
		: { kind: "openai", v1: `http://127.0.0.1:${port}/v1`, headers: { authorization: "Bearer secret" }, model: "m", label: "m", local: true };
	// As the server does: marimo closing the connection aborts the request.
	const abort = new AbortController();
	res.on("close", () => abort.abort());
	await relayChat(JSON.parse(body), target, res, abort.signal, { onReply: (reply) => replies.push(reply), onEnd: (end) => ends.push(end) });
});
const replies: RelayReply[] = [];
const ends: RelayEnd[] = [];
await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
try {
	const url = `http://127.0.0.1:${(front.address() as AddressInfo).port}`;
	const reply = await fetch(`${url}/openai`, { method: "POST", body: JSON.stringify({ model: "LLM (thinking on)", stream: true, messages: [{ role: "system", content: "A" }, { role: "system", content: "B" }, { role: "user", content: "q" }] }) });
	assert.match(await reply.text(), /Paris/);
	assert.deepEqual(seen[0].messages, [{ role: "system", content: "A\n\nB" }, { role: "user", content: "q" }]);
	assert.deepEqual(seen[0].chat_template_kwargs, { enable_thinking: true });
	assert.equal(seen[0].reasoning_budget_tokens, THINKING_BUDGET.low);
	// A loop is stopped: the model's connection closed, a note and the end mark sent.
	const looped = await (await fetch(`${url}/openai`, { method: "POST", body: JSON.stringify({ model: "LLM", stream: true, loop: true, messages: [{ role: "user", content: "q" }] }) })).text();
	assert.match(looped, /\[Stopped: the model repeated the line \\"import concurrent\\" 40 times/);
	assert.match(looped, /"finish_reason":"stop"/);
	assert.match(looped, /data: \[DONE\]\n\n$/);
	assert.equal(looped.match(/import concurrent\\n/g)?.length, LOOP_LINE_REPEATS);
	for (const event of looped.split("\n\n").filter((part) => part.trim())) assert.match(event.trim(), /^data: /);
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(loopAborted, true);
	// The server's counts reach onReply (llama.cpp timings: read + cached).
	await (await fetch(`${url}/openai`, { method: "POST", body: JSON.stringify({ model: "LLM", stream: true, tools: [{ type: "function" }], messages: [{ role: "user", content: "q" }] }) })).text();
	const counted = replies.at(-1)!;
	assert.deepEqual([counted.finish, counted.counts.promptTokens, counted.counts.cachedTokens, counted.counts.outputTokens], ["tool_calls", 2000, 1800, 40]);
	// onEnd tells how each request ended: no end mark = cut, loop, done.
	assert.deepEqual(ends.map((end) => [end.status, end.outcome, end.finish]), [[200, "cut", null], [200, "loop", null], [200, "done", "tool_calls"]]);
	assert.equal(ends[2].counts.outputTokens, 40);
	// A refusing model server: failed, with its message.
	const failed = await fetch(`${url}/openai`, { method: "POST", body: JSON.stringify({ model: "LLM", stream: true, fail: true, messages: [{ role: "user", content: "q" }] }) });
	assert.equal(failed.status, 500);
	await failed.text();
	assert.deepEqual([ends.at(-1)!.status, ends.at(-1)!.outcome], [500, "failed"]);
	assert.match(ends.at(-1)!.error ?? "", /out of memory/);
	// marimo closes the connection in the middle of an answer: closed.
	const leave = new AbortController();
	const slow = await fetch(`${url}/openai`, { method: "POST", body: JSON.stringify({ model: "LLM", stream: true, slow: true, messages: [{ role: "user", content: "q" }] }), signal: leave.signal });
	const reader = slow.body!.getReader();
	await reader.read();
	leave.abort();
	await new Promise((resolve) => setTimeout(resolve, 200));
	assert.deepEqual([ends.at(-1)!.status, ends.at(-1)!.outcome], [200, "closed"]);
	// Text bridge: SSE in the OpenAI shape; marimo's tools left out.
	const text = await (await fetch(`${url}/text`, { method: "POST", body: JSON.stringify({ stream: true, messages: [{ role: "system", content: "S" }, { role: "user", content: "hi" }] }) })).text();
	assert.match(text, /"content":"S\|hi\|low"/);
	assert.match(text, /data: \[DONE\]/);
	const plain = await (await fetch(`${url}/text`, { method: "POST", body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }) })).json() as { choices: Array<{ message: { content: string } }> };
	assert.equal(plain.choices[0].message.content, "|hi|low");
	const withTools = await fetch(`${url}/text`, { method: "POST", body: JSON.stringify({ tools: [{ type: "function" }], tool_choice: "auto", messages: [{ role: "user", content: "hi" }] }) });
	assert.equal(withTools.status, 200);
	assert.deepEqual(ends.slice(-3).map((end) => end.outcome), ["done", "done", "done"]);
} finally {
	front.close();
	upstream.close();
}

console.log("nbrelay.test.ts: ok");

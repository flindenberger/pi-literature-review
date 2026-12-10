/**
 * The browser's own LLM inside pi (extensions/pi-model.ts
 * piSessionProvider): pi's models are offered, the stored choice is used
 * per call without touching pi's session model, an empty choice follows
 * pi. Offline: a fake pi context, a private config folder.
 */
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "plr-pimodel-"));
process.env.XDG_CONFIG_HOME = dir;
mkdirSync(join(dir, "pi-literature-review"), { recursive: true });
writeFileSync(join(dir, "pi-literature-review", "config.json"), JSON.stringify({ browserModel: "ollama/qwen3:8b" }));

const { piSessionProvider } = await import("../extensions/pi-model.ts");

const piModel = { provider: "llama-server", id: "unsloth/Qwen3.5-9B", name: "Qwen 9B", api: "openai-completions", baseUrl: "http://127.0.0.1:8080/v1/" };
const other = { provider: "ollama", id: "qwen3:8b", name: "qwen3:8b", api: "openai-completions", baseUrl: "http://127.0.0.1:11434/v1" };
const remote = { provider: "anthropic", id: "claude-x", name: "Claude X", api: "anthropic-messages", baseUrl: "https://api.example.com" };
// Not offered as a choice; reached by name only (the notebook setting).
const opencode = { provider: "opencode-go", id: "deepseek-v4.1-flash", name: "DeepSeek", api: "openai-completions", baseUrl: "https://opencode.ai/zen/go/v1" };
const used: string[] = [];
const sessionIds: Array<string | undefined> = [];
let setModelCalls = 0;
const ctx = {
	model: piModel,
	setModel: async () => { setModelCalls++; return true; },
	sessionManager: { getSessionId: () => "sess-1" },
	modelRegistry: {
		getAvailable: () => [piModel, other, remote],
		find: (provider: string, id: string) => [piModel, other, remote, opencode].find((m) => m.provider === provider && m.id === id),
		getApiKeyAndHeaders: async (model: { provider: string }) => ({ ok: true, apiKey: model.provider === "llama-server" ? "local-key" : undefined, headers: { "x-extra": "1" } }),
		streamSimple: (model: { provider: string; id: string }, _context: unknown, options?: { sessionId?: string }) => {
			used.push(`${model.provider}/${model.id}`);
			sessionIds.push(options?.sessionId);
			return { result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "ok" }] }) };
		},
	},
} as never;

const provider = piSessionProvider(ctx);
assert.deepEqual(provider.choices?.().map((choice) => [choice.id, choice.local]), [
	["llama-server/unsloth/Qwen3.5-9B", true], ["ollama/qwen3:8b", true], ["anthropic/claude-x", false],
]);
// The stored choice runs the call; pi keeps its model.
const status = provider.status();
assert.equal(status.model, "ollama/qwen3:8b");
assert.equal(status.piModel, "llama-server/unsloth/Qwen3.5-9B");
assert.equal(status.follows, false);
assert.equal(await provider.generate({ system: "s", user: "u" }), "ok");
assert.deepEqual(used, ["ollama/qwen3:8b"]);
assert.equal(setModelCalls, 0);
assert.equal((ctx as { model: unknown }).model, piModel);

// An empty choice follows pi again.
const { updateStoredConfig } = await import("./config.ts");
updateStoredConfig({ browserModel: undefined });
assert.equal(provider.status().model, "llama-server/unsloth/Qwen3.5-9B");
assert.equal(provider.status().follows, true);
await provider.generate({ system: "s", user: "u" });
assert.deepEqual(used, ["ollama/qwen3:8b", "llama-server/unsloth/Qwen3.5-9B"]);

// The notebook's model: the browser's LLM unless the Settings name one.
// OpenAI-compatible models are reached directly (pi's key as a header);
// others through the text bridge.
const direct = await provider.notebookTarget!();
assert.equal(direct.kind, "openai");
if (direct.kind === "openai") {
	assert.equal(direct.v1, "http://127.0.0.1:8080/v1");
	assert.equal(direct.model, "unsloth/Qwen3.5-9B");
	assert.deepEqual(direct.headers, { "x-extra": "1", authorization: "Bearer local-key" });
	assert.equal(direct.local, true);
}
updateStoredConfig({ notebookModel: "anthropic/claude-x" });
const bridged = await provider.notebookTarget!();
assert.equal(bridged.kind, "text");
assert.equal(bridged.local, false);
if (bridged.kind === "text") assert.equal(await bridged.complete("s", [{ role: "user", text: "u" }], "off", AbortSignal.timeout(1000)), "ok");
assert.equal(used.at(-1), "anthropic/claude-x");
assert.equal(setModelCalls, 0);

// pi's session id goes only to OpenCode models: other providers key their own
// state on it (Codex: the conversation's continuation), which side calls must not touch.
assert.deepEqual(sessionIds, [undefined, undefined, undefined]);
// An OpenCode model gets it: pi-ai's OpenCode providers turn it into
// x-opencode-session, without which OpenCode Go answers 400 MissingSessionID.
const { completeWithPiModel } = await import("../extensions/pi-model.ts");
assert.equal(await completeWithPiModel(ctx, { system: "s", user: "u" }, opencode as never), "ok");
assert.equal(sessionIds.at(-1), "sess-1");
// The direct OpenAI path bypasses pi-ai: the header is set here, for OpenCode only
// (the llama-server target above got none).
updateStoredConfig({ notebookModel: "opencode-go/deepseek-v4.1-flash" });
const openCodeDirect = await provider.notebookTarget!();
assert.equal(openCodeDirect.kind, "openai");
if (openCodeDirect.kind === "openai") assert.deepEqual(openCodeDirect.headers, { "x-extra": "1", "x-opencode-session": "sess-1" });

// A model that refuses a temperature is asked again without one, then never with one.
{
	const { completeWithPiModel } = await import("../extensions/pi-model.ts");
	const fixed = { provider: "gateway", id: "fixed-temp", name: "Fixed", api: "anthropic-messages", baseUrl: "https://api.example.com" };
	const sent: Array<number | undefined> = [];
	const refusing = {
		model: fixed,
		modelRegistry: {
			streamSimple: (_model: unknown, _context: unknown, options?: { temperature?: number }) => {
				sent.push(options?.temperature);
				return { result: async () => (options?.temperature !== undefined
					? { stopReason: "error", errorMessage: '400 {"message":"`temperature` is deprecated for this model."}', content: [] }
					: { stopReason: "stop", content: [{ type: "text", text: "fine" }] }) };
			},
		},
	} as never;
	assert.equal(await completeWithPiModel(refusing, { system: "s", user: "u", temperature: 0.2 }), "fine");
	assert.equal(await completeWithPiModel(refusing, { system: "s", user: "u", temperature: 0.2 }), "fine");
	assert.deepEqual(sent, [0.2, undefined, undefined]);
}

console.log("pimodel.test.ts: all assertions passed");

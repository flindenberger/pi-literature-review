/**
 * Keys in the terminal wizard (extensions/dialogs.ts): characters that a
 * terminal sends as an escape sequence type like plain ones, and control
 * keys never end up as text. Offline: a fake pi context drives the real
 * wizard component.
 */
import assert from "node:assert/strict";

const { runWizard } = await import("../extensions/dialogs.ts");

type Component = { handleInput(data: string): void };

/** Types the keys into a one-question wizard, confirms, returns the answer. */
async function type(keys: string[]): Promise<unknown> {
	const ctx = {
		hasUI: true,
		mode: "tui",
		ui: {
			custom: (build: (tui: unknown, theme: unknown, keybindings: unknown, done: (value: unknown) => void) => Component) =>
				new Promise((resolve) => {
					const component = build({ requestRender() {}, terminal: { rows: 50, columns: 100 } }, { fg: (_: string, text: string) => text }, {}, resolve);
					for (const key of [...keys, "\r"]) component.handleInput(key);
				}),
		},
	};
	const steps = [{ id: "q", kind: "text", label: "Q", title: "Q", plain: true }];
	const result = await runWizard(ctx as never, steps as never, undefined, { skipSubmit: true });
	return result?.q;
}

assert.equal(await type(["a", "R", "b"]), "aRb", "plain characters");
assert.equal(await type(["a", "\x1b[27;2;82~", "b"]), "aRb", "xterm modifyOtherKeys: R");
assert.equal(await type(["a", "\x1b[27;2;34~", "b"]), 'a"b', "xterm modifyOtherKeys: quote");
assert.equal(await type(["a", "\x1b[114:82;2u", "b"]), "aRb", "Kitty CSI-u: R");
assert.equal(await type(["a", "\x1b[27;2;32~", "b"]), "a b", "Shift+Space types a space");
assert.equal(await type(["a", "ä", "b"]), "aäb", "umlauts");
assert.equal(await type(["a", "b", "\x7f"]), "a", "Backspace");
assert.equal(await type(["a", "b", "\x1b[27;2;127~"]), "a", "Shift+Backspace deletes");
assert.equal(await type(["a", "\x1b[15~", "\x1b[27;5;120~", "b"]), "ab", "F5 and Ctrl+X type nothing");
assert.equal(await type(["\x1b[200~River Seine\x1b[201~"]), "River Seine", "a paste stays whole");

console.log("wizard-keys: ok");

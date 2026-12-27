import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const piBin = execFileSync("which", ["pi"]).toString().trim();
const piRoot = join(realpathSync(piBin), "..", "..");
const pkgRoot = join(piRoot, "lib", "node_modules", "pi-monorepo");
const nm = join(pkgRoot, "node_modules");
const { createJiti } = createRequire(join(nm, "jiti", "package.json"))("jiti");
const jiti = createJiti(import.meta.url, {
	alias: {
		"@earendil-works/pi-ai": join(nm, "@earendil-works", "pi-ai", "dist", "index.js"),
		"@earendil-works/pi-tui": join(nm, "@earendil-works", "pi-tui", "dist", "index.js"),
		"@earendil-works/pi-coding-agent": join(pkgRoot, "dist", "index.js"),
		typebox: join(nm, "typebox", "build", "index.mjs"),
	},
});

const { initTheme } = await jiti.import(join(pkgRoot, "dist", "index.js"));
initTheme("dark");
const mod = await jiti.import(
	new URL("./auto-collapse-thinking.ts", import.meta.url).pathname,
);
const { TurnTraceComponent } = mod;

const mode = { ui: { requestRender() {} }, chatContainer: { children: [] } };
const modeState = { nextItemIndex: 1 };
const trace = new TurnTraceComponent(mode, modeState);
const assistant = {
	lastMessage: {
		content: [
			{ type: "thinking", thinking: "first thought" },
			{ type: "toolCall", id: "call1", name: "bash", arguments: { command: "ls" } },
		],
		stopReason: "toolUse",
		durationMs: 1234,
		timestamp: 1000,
	},
	isStreaming: false,
	outputPad: 1,
};
const toolComponent = {
	toolCallId: "call1",
	toolName: "bash",
	args: { command: "ls" },
	expanded: false,
	result: { isError: false },
	setExpanded(value) {
		this.expanded = value;
	},
	render() {
		return ["TOOL OUTPUT"];
	},
	invalidate() {},
};

trace.attachAssistant(assistant);
trace.attachTool(toolComponent);
trace.sync(mode, true);

const items = trace.allItems().sort((a, b) => a.index - b.index);
assert.deepEqual(
	items.map((item) => [item.index, item.kind]),
	[
		[1, "think"],
		[2, "tool"],
	],
);

// Ctrl+O-style trace toggle must not expand individual items.
trace.toggleItem(items[0]);
assert.equal(items[0].expanded, true);
trace.setExpanded(false);
assert.equal(trace.expanded, false);
assert.equal(items[0].expanded, true);
trace.setExpanded(true);
assert.equal(trace.expanded, true);
assert.equal(items[0].expanded, true);

// Expanded thinking content is rendered gray/italic and clicking it collapses the item.
assert.equal(trace.render(80).some((line) => line.includes("first thought")), true);
const thinkingBlock = trace.children.find((child) => child.constructor.name === "ClickToToggle");
assert.ok(thinkingBlock);
thinkingBlock.handleMouse({ type: "click", button: "left" });
assert.equal(items[0].expanded, false);
assert.equal(trace.children.some((child) => child.constructor.name === "ClickToToggle"), false);

// Expanded tool is wrapped so clicking the expanded block collapses it too.
trace.toggleItem(items[1]);
const toolBlock = trace.children.find((child) => child.constructor.name === "ClickToToggle");
assert.ok(toolBlock);
assert.equal(toolComponent.expanded, true);
toolBlock.handleMouse({ type: "click", button: "left" });
assert.equal(items[1].expanded, false);
assert.equal(trace.children.some((child) => child.constructor.name === "ClickToToggle"), false);

// Ctrl+T opens the index prompt; Alt+T is gone.
let startHandler;
let inputHandler;
let shortcuts = [];
let lastStatus;
mod.default({
	on(event, handler) {
		if (event === "session_start") startHandler = handler;
	},
	registerShortcut(shortcut) {
		shortcuts.push(shortcut);
	},
	registerCommand() {},
});
await startHandler(
	{},
	{
		hasUI: true,
		ui: {
			theme: { fg: (_token, text) => text, italic: (text) => text },
			onTerminalInput(handler) {
				inputHandler = handler;
				return () => {};
			},
			setStatus(_key, text) {
				lastStatus = text;
			},
		},
	},
);
assert.equal(shortcuts.includes("alt+t"), false);
assert.deepEqual(inputHandler("\x14"), { consume: true });
assert.match(lastStatus, /Item #_ \(Enter toggles, Esc cancels\)/);
// Kitty-protocol key release for Ctrl+T must not dismiss the prompt.
assert.deepEqual(inputHandler("\x1b[116;5:3u"), { consume: true });
assert.match(lastStatus, /Item #_ \(Enter toggles, Esc cancels\)/);
assert.deepEqual(inputHandler("1"), { consume: true });
assert.match(lastStatus, /Item #1/);
assert.deepEqual(inputHandler("\x1b"), { consume: true });
assert.equal(lastStatus, undefined);

console.log("auto-collapse-thinking tests passed");

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { realpathSync } from "node:fs";

const piBin = execFileSync("which", ["pi"]).toString().trim();
const piRoot = join(realpathSync(piBin), "..", "..");
const nm = join(piRoot, "lib", "node_modules", "pi-monorepo", "node_modules");
const { createJiti } = createRequire(join(nm, "jiti", "package.json"))("jiti");
const jiti = createJiti(import.meta.url, {
	alias: {
		"@earendil-works/pi-ai": join(nm, "@earendil-works", "pi-ai", "dist", "index.js"),
		"@earendil-works/pi-tui": join(nm, "@earendil-works", "pi-tui", "dist", "index.js"),
		typebox: join(nm, "typebox", "build", "index.mjs"),
	},
});

const { default: register } = await jiti.import(new URL("./todo.ts", import.meta.url).pathname);

const events = new Map();
let tool;
const pi = {
	on(event, handler) {
		events.set(event, handler);
	},
	registerTool(definition) {
		tool = definition;
	},
	registerCommand() {},
};
register(pi);

const results = [];
const ctx = {
	sessionManager: {
		getBranch: () => results,
	},
};
const run = async (params) => {
	const result = await tool.execute("x", params, undefined, undefined, ctx);
	results.push({ type: "message", message: { role: "toolResult", toolName: "todo", details: result.details } });
	return result;
};

await events.get("session_start")({}, ctx);

assert.equal((await run({ action: "list" })).content[0].text, "No todos");
assert.equal((await run({ action: "add", text: "first" })).content[0].text, "Added todo #1: first");
await run({ action: "add", text: "second" });
await run({ action: "toggle", id: 1 });
assert.equal((await run({ action: "list" })).content[0].text, "[x] #1: first\n[ ] #2: second");

// Branch reconstruction: fresh session_start restores state from branch entries.
results.push({ type: "message", message: { role: "assistant", content: [] } });
await events.get("session_tree")({}, ctx);
assert.equal((await run({ action: "list" })).content[0].text, "[x] #1: first\n[ ] #2: second");

await run({ action: "clear" });
assert.equal((await run({ action: "list" })).content[0].text, "No todos");

console.log("todo tests passed");

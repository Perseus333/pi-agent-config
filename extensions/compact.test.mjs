import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { existsSync, readFileSync, realpathSync } from "node:fs";

const findPiRoot = () => {
	const piBin = realpathSync(execFileSync("which", ["pi"]).toString().trim());
	const roots = [join(piBin, "..", "..")];
	// The installed `pi` is a sandbox wrapper that execs the real package binary.
	const wrapper = readFileSync(piBin, "utf8");
	const execMatch = wrapper.match(/--\s+(\/nix\/store\/[^\s"']+\/bin\/pi)/);
	if (execMatch) roots.push(join(execMatch[1], "..", ".."));
	return roots.find((root) => existsSync(join(root, "lib", "node_modules", "pi-monorepo", "node_modules", "jiti")));
};
const nm = join(findPiRoot(), "lib", "node_modules", "pi-monorepo", "node_modules");
const { createJiti } = createRequire(join(nm, "jiti", "package.json"))("jiti");
const jiti = createJiti(import.meta.url, {
	alias: {
		"@earendil-works/pi-ai": join(nm, "@earendil-works", "pi-ai", "dist", "index.js"),
		"@earendil-works/pi-tui": join(nm, "@earendil-works", "pi-tui", "dist", "index.js"),
		typebox: join(nm, "typebox", "build", "index.mjs"),
	},
});

const { default: register } = await jiti.import(new URL("./compact.ts", import.meta.url).pathname);

const events = new Map();
let tool;
register({
	on(event, handler) {
		events.set(event, handler);
	},
	registerTool(definition) {
		tool = definition;
	},
});

assert.equal(tool.name, "compact");

const compactCalls = [];
const notifications = [];
const ctx = {
	hasUI: true,
	ui: { notify: (msg, level) => notifications.push({ msg, level }) },
	compact: (options) => compactCalls.push(options),
};

const settle = () => events.get("agent_settled")({ aborted: false }, ctx);

await settle();
assert.equal(compactCalls.length, 0, "no compaction without a request");

const result = await tool.execute("x", {}, undefined, undefined, ctx);
assert.match(result.content[0].text, /Compaction requested/);
assert.equal(compactCalls.length, 0, "compaction is deferred until settle");
await settle();
assert.equal(compactCalls.length, 1);
assert.equal(compactCalls[0].customInstructions, undefined);

await tool.execute("x", { instructions: "  focus on files  " }, undefined, undefined, ctx);
await settle();
assert.equal(compactCalls.length, 2);
assert.equal(compactCalls[1].customInstructions, "focus on files");

compactCalls[1].onError(new Error("boom"));
assert.equal(notifications.at(-1).level, "error");

await settle();
assert.equal(compactCalls.length, 2, "request is consumed by one settle");

console.log("compact tests passed");

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

// Resolve Pi's bundled runtime packages (extensions normally run inside Pi).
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

const { default: register } = await jiti.import(new URL("./project-memory.ts", import.meta.url).pathname);

const events = new Map();
let tool;
let command;
let entryRenderer;
const pi = {
	on(event, handler) {
		events.set(event, handler);
	},
	registerTool(definition) {
		tool = definition;
	},
	registerCommand(_name, definition) {
		command = definition;
	},
	registerEntryRenderer(_type, renderer) {
		entryRenderer = renderer;
	},
	appendEntry(customType, data) {
		command.lastEntry = { customType, data };
	},
};
register(pi);

const cwd = `/tmp/pi-agent/project-memory-test-${process.pid}`;
const ctx = { cwd, hasUI: false };
let memoryFile;

try {
	assert.equal((await tool.execute("1", { action: "read" }, undefined, undefined, ctx)).content[0].text.includes("(empty)"), true);

	const added = await tool.execute("2", { action: "add", entry: "repository layout note" }, undefined, undefined, ctx);
	assert.match(added.content[0].text, /Memory saved \(\d+\/500 words\)/);
	memoryFile = added.details.path;
	assert.equal(existsSync(memoryFile), true);

	const beforeOverflow = readFileSync(memoryFile, "utf8");
	const tooLong = Array.from({ length: 501 }, (_, i) => `w${i}`).join(" ");
	const rejectedAdd = await tool.execute("3", { action: "add", entry: tooLong }, undefined, undefined, ctx);
	assert.match(rejectedAdd.content[0].text, /over the limit/);
	assert.equal(readFileSync(memoryFile, "utf8"), beforeOverflow);

	const rejectedReplace = await tool.execute("4", { action: "replace", content: tooLong }, undefined, undefined, ctx);
	assert.match(rejectedReplace.content[0].text, /over the limit/);
	assert.equal(readFileSync(memoryFile, "utf8"), beforeOverflow);

	const nearLimit = Array.from({ length: 450 }, (_, i) => `word${i}`).join(" ");
	const replaced = await tool.execute("5", { action: "replace", content: nearLimit }, undefined, undefined, ctx);
	assert.equal(replaced.details.words, 450);
	const warned = await tool.execute("6", { action: "add", entry: "new note" }, undefined, undefined, ctx);
	assert.match(warned.content[0].text, /Warning: \d+\/500 words/);

	await events.get("session_start")();
	const injected = await events.get("before_agent_start")({}, ctx);
	assert.match(injected.message.content, /Project memory for/);
	assert.match(injected.message.content, /new note/);
	assert.equal(injected.message.display, false);
	assert.equal(await events.get("before_agent_start")({}, ctx), undefined);

	await command.handler("", ctx);
	assert.equal(command.lastEntry.customType, "project-memory-view");
	assert.equal(command.lastEntry.data.words, replaced.details.words + 4);
	assert.equal(
		typeof entryRenderer(command.lastEntry, { expanded: false }, { fg: (_t, s) => s, bold: (s) => s, bg: (_t, s) => s }),
		"object",
	);

	console.log("project memory tests passed");
} finally {
	if (memoryFile && existsSync(memoryFile)) unlinkSync(memoryFile);
}

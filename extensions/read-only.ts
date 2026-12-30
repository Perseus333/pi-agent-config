/**
 * Session read-only mode.
 *
 * Default mode is read-write. `/read-only` blocks write tools, mutating
 * tool actions, and non-allowlisted bash commands until `/allow-write`.
 * The mode is stored as a session entry so it survives reload/resume and
 * follows branch navigation.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

const CUSTOM_TYPE = "read-only-mode";

const READ_ONLY_TOOLS = new Set(["read", "ls", "grep", "find", "web_search", "web_fetch", "compact"]);

const SAFE_COMMANDS = new Set([
	"basename",
	"bat",
	"cal",
	"cat",
	"column",
	"cut",
	"date",
	"df",
	"diff",
	"dirname",
	"du",
	"echo",
	"eza",
	"fd",
	"file",
	"find",
	"free",
	"git",
	"grep",
	"head",
	"id",
	"jq",
	"ls",
	"printenv",
	"printf",
	"ps",
	"pwd",
	"readlink",
	"realpath",
	"rg",
	"sort",
	"stat",
	"tail",
	"tree",
	"tr",
	"type",
	"uname",
	"uptime",
	"wc",
	"whereis",
	"which",
	"whoami",
]);

const FORBIDDEN_ARGS: Record<string, RegExp[]> = {
	fd: [/^(-x|-X|--exec|--exec-batch)(?:=|$)/],
	file: [/^-C(?:=|$)/, /^--compile(?:=|$)/],
	find: [/^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)(?:=|$)/],
	rg: [/^--pre(?:=|$)/],
	sort: [/^-o/, /^--output(?:=|$)/],
	tree: [/^-o/, /^--output(?:=|$)/],
};

function isSafeGit(tokens: string[]): boolean {
	const subcommand = tokens[1];
	const args = tokens.slice(2);
	if (!subcommand) return false;
	if (args.some((arg) => /^--output(?:=|$)/.test(arg) || arg === "--ext-diff")) return false;

	switch (subcommand) {
		case "status":
		case "log":
		case "diff":
		case "show":
		case "ls-files":
		case "ls-tree":
		case "rev-parse":
		case "describe":
		case "blame":
		case "shortlog":
		case "grep":
			return true;
		case "branch":
			return args.every((arg) =>
				["--list", "-a", "--all", "-r", "--remotes", "-v", "-vv", "--verbose", "--show-current"].includes(
					arg,
				),
			);
		case "remote":
			if (args.length === 0) return true;
			if (args.every((arg) => arg === "-v" || arg === "--verbose")) return true;
			return (args[0] === "show" || args[0] === "get-url") && args.length >= 2;
		case "config": {
			const mutating = ["--add", "--replace-all", "--unset", "--unset-all", "--rename-section", "--remove-section", "--edit", "-e"];
			if (args.some((arg) => mutating.includes(arg))) return false;
			return args.some((arg) => ["--get", "--get-all", "--get-regexp", "--list", "-l"].includes(arg));
		}
		default:
			return false;
	}
}

export function isSafeBashCommand(command: string): boolean {
	const trimmed = command.trim();
	if (!trimmed) return false;
	if (/[;&|<>`$()\n\r\\]/.test(trimmed)) return false;

	const tokens = trimmed.split(/\s+/);
	const base = tokens[0];
	if (base === "git") return isSafeGit(tokens);
	if (!SAFE_COMMANDS.has(base)) return false;

	const args = tokens.slice(1);
	if (base === "date" && args.some((arg) => /^-s(?:=|$)/.test(arg) || /^--set(?:=|$)/.test(arg))) {
		return false;
	}
	const forbidden = FORBIDDEN_ARGS[base];
	if (forbidden?.some((pattern) => args.some((arg) => pattern.test(arg)))) return false;
	return true;
}

function isAllowedTool(toolName: string, input: Record<string, unknown> | undefined): boolean {
	if (READ_ONLY_TOOLS.has(toolName)) return true;
	if (toolName === "bash") return isSafeBashCommand(String(input?.command ?? ""));
	if (toolName === "memory") return input?.action === "read";
	if (toolName === "todo") return input?.action === "list";
	return false;
}

export default function (pi: ExtensionAPI) {
	let readOnly = false;

	const updateStatus = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		ctx.ui.setStatus("read-only", readOnly ? "read-only" : undefined);
	};

	const reconstructState = (ctx: ExtensionContext) => {
		readOnly = false;
		for (const entry of ctx.sessionManager.getBranch()) {
			if (entry.type === "custom" && entry.customType === CUSTOM_TYPE) {
				readOnly = (entry.data as { readOnly?: boolean } | undefined)?.readOnly === true;
			}
		}
		updateStatus(ctx);
	};

	pi.on("session_start", async (_event, ctx) => reconstructState(ctx));
	pi.on("session_tree", async (_event, ctx) => reconstructState(ctx));

	pi.registerCommand("read-only", {
		description: "Block writes for this session until /allow-write",
		handler: async (_args, ctx) => {
			if (readOnly) {
				if (ctx.hasUI) ctx.ui.notify("Already in read-only mode.", "info");
				return;
			}
			readOnly = true;
			pi.appendEntry(CUSTOM_TYPE, { readOnly: true });
			updateStatus(ctx);
			if (ctx.hasUI) ctx.ui.notify("Read-only mode enabled. Use /allow-write to exit.", "info");
		},
	});

	pi.registerCommand("allow-write", {
		description: "Exit read-only mode for this session",
		handler: async (_args, ctx) => {
			if (!readOnly) {
				if (ctx.hasUI) ctx.ui.notify("Read-write mode is already active.", "info");
				return;
			}
			readOnly = false;
			pi.appendEntry(CUSTOM_TYPE, { readOnly: false });
			updateStatus(ctx);
			if (ctx.hasUI) ctx.ui.notify("Read-write mode enabled.", "info");
		},
	});

	pi.on("tool_call", async (event) => {
		if (!readOnly) return;
		const input = event.input as Record<string, unknown> | undefined;
		if (isAllowedTool(event.toolName, input)) return;
		return {
			block: true,
			reason:
				`Read-only mode is active; ${event.toolName} was blocked. ` +
				`Use read-only tools or read-only bash commands, or /allow-write to allow writes.`,
		};
	});
}

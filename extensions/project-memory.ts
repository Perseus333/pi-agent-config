/**
 * Per-project memory for Pi.
 *
 * Stores durable project notes outside the repo in
 * ~/.pi/agent/memories/<project-slug>-<hash>.md, auto-loads them into context
 * at session start, and exposes a `memory` tool so the model can selectively
 * add notes and compact the file when it approaches the word limit.
 *
 * /memory renders the current project's memory in the chat transcript as a
 * TUI-only session entry (not sent to the LLM).
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

const WORD_LIMIT = 500;
const COMPACT_AT = 450;
const MEMORY_DIR = join(homedir(), ".pi", "agent", "memories");

const countWords = (text: string): number => {
	const trimmed = text.trim();
	return trimmed ? trimmed.split(/\s+/).length : 0;
};

const memoryPath = (cwd: string): string => {
	const abs = resolve(cwd);
	const slug =
		abs
			.replace(/^\/+/, "")
			.replace(/[^a-zA-Z0-9._-]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 80) || "root";
	const hash = createHash("sha256").update(abs).digest("hex").slice(0, 8);
	return join(MEMORY_DIR, `${slug}-${hash}.md`);
};

const readMemory = (cwd: string): string => {
	const file = memoryPath(cwd);
	return existsSync(file) ? readFileSync(file, "utf8") : "";
};

const writeMemory = (cwd: string, content: string): void => {
	mkdirSync(MEMORY_DIR, { recursive: true });
	writeFileSync(memoryPath(cwd), content.trim() ? `${content.trim()}\n` : "", "utf8");
};

interface MemoryView {
	title: string;
	path: string;
	content: string;
	words: number;
}

export default function (pi: ExtensionAPI) {
	let injected = false;

	pi.on("session_start", async () => {
		injected = false;
	});

	pi.on("before_agent_start", async (_event, ctx: ExtensionContext) => {
		if (injected) return;
		const content = readMemory(ctx.cwd).trim();
		if (!content) return;
		injected = true;
		const words = countWords(content);
		return {
			message: {
				customType: "project-memory-context",
				content: [
					`Project memory for ${resolve(ctx.cwd)} (${words}/${WORD_LIMIT} words, auto-loaded from ${memoryPath(ctx.cwd)}):`,
					"",
					content,
					"",
					"Use the memory tool to add durable project knowledge or compact this memory when it nears the word limit.",
				].join("\n"),
				display: false,
			},
		};
	});

	pi.registerTool({
		name: "memory",
		label: "Project Memory",
		description:
			"Read or update durable per-project memory stored outside the repository in ~/.pi/agent/memories. " +
			"Actions: read (show current memory), add (append one concise note via `entry`), " +
			"replace (overwrite the whole memory with compacted content via `content`). " +
			`The memory must stay under ${WORD_LIMIT} words; compact with replace when near the limit (${COMPACT_AT}+ words).`,
		promptSnippet: "Read, append to, or compact the durable per-project memory",
		promptGuidelines: [
			"After finishing a task, consider whether you learned lasting project knowledge worth passing to the next agent (repository structure, build/test quirks, pitfalls, user preferences). If so, call memory with action \"add\" before your final answer; do not add trivial or task-specific details and do not duplicate existing entries.",
			`Use memory with action "replace" to compact older or less relevant entries when the memory nears its ${WORD_LIMIT}-word limit (the tool warns at ${COMPACT_AT} words); replace overwrites the entire memory.`,
		],
		parameters: Type.Object({
			action: StringEnum(["read", "add", "replace"] as const),
			entry: Type.Optional(Type.String({ description: "Concise note to append (for add)" })),
			content: Type.Optional(
				Type.String({ description: "Full replacement memory content (for replace/compaction)" }),
			),
		}),

		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const file = memoryPath(ctx.cwd);

			if (params.action === "read") {
				const content = readMemory(ctx.cwd);
				return {
					content: [
						{
							type: "text",
							text: `Project memory (${file}, ${countWords(content)}/${WORD_LIMIT} words):\n\n${content.trim() || "(empty)"}`,
						},
					],
					details: { action: "read", path: file, words: countWords(content) },
				};
			}

			if (params.action === "add") {
				const entry = params.entry?.trim();
				if (!entry) {
					return {
						content: [{ type: "text", text: "memory add requires `entry`." }],
						details: { action: "add", error: "missing entry" },
					};
				}
				const existing = readMemory(ctx.cwd).trim();
				const date = new Date().toISOString().slice(0, 10);
				const line = `- ${date}: ${entry}`;
				const next = existing ? `${existing}\n${line}` : line;
				const words = countWords(next);
				if (words > WORD_LIMIT) {
					return {
						content: [
							{
								type: "text",
								text: `Memory would be ${words}/${WORD_LIMIT} words, over the limit; nothing was saved. Call memory with action "replace" using a compacted full memory, then add if still needed.`,
							},
						],
						details: { action: "add", path: file, words, error: "word limit" },
					};
				}
				writeMemory(ctx.cwd, next);
				const warning =
					words >= COMPACT_AT
						? `\n\nWarning: ${words}/${WORD_LIMIT} words; compact older/less relevant entries with action "replace" soon.`
						: "";
				return {
					content: [{ type: "text", text: `Memory saved (${words}/${WORD_LIMIT} words).${warning}` }],
					details: { action: "add", path: file, words },
				};
			}

			const content = params.content?.trim();
			if (content === undefined) {
				return {
					content: [{ type: "text", text: "memory replace requires `content`." }],
					details: { action: "replace", error: "missing content" },
				};
			}
			const words = countWords(content);
			if (words > WORD_LIMIT) {
				return {
					content: [
						{
							type: "text",
							text: `Replacement is ${words}/${WORD_LIMIT} words, over the limit; nothing was saved. Compact it further and retry.`,
						},
					],
					details: { action: "replace", path: file, words, error: "word limit" },
				};
			}
			writeMemory(ctx.cwd, content);
			return {
				content: [{ type: "text", text: `Memory replaced (${words}/${WORD_LIMIT} words).` }],
				details: { action: "replace", path: file, words },
			};
		},
	});

	pi.registerEntryRenderer<MemoryView>("project-memory-view", (entry, { expanded }, theme) => {
		const data = entry.data ?? {
			title: "Project memory",
			path: "",
			content: "(empty)",
			words: 0,
		};
		const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
		box.addChild(
			new Text(
				`${theme.fg("accent", theme.bold(data.title))} ${theme.fg("dim", `(${data.words}/${WORD_LIMIT} words)`)}`,
				0,
				0,
			),
		);
		if (expanded && data.path) {
			box.addChild(new Text(theme.fg("dim", data.path), 0, 0));
		}
		box.addChild(new Text(data.content.trim() || theme.fg("dim", "(no memories saved yet)"), 0, 0));
		return box;
	});

	pi.registerCommand("memory", {
		description: "Show the saved memory for this project",
		handler: async (_args, ctx) => {
			const content = readMemory(ctx.cwd);
			pi.appendEntry<MemoryView>("project-memory-view", {
				title: `Project memory — ${resolve(ctx.cwd)}`,
				path: memoryPath(ctx.cwd),
				content,
				words: countWords(content),
			});
		},
	});
}

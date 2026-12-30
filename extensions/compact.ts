/**
 * Compact tool.
 *
 * Lets the model trigger context compaction via a `compact` tool. The tool
 * only queues the request; compaction runs once the current agent run fully
 * settles (calling ctx.compact() mid-run would abort the run).
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function (pi: ExtensionAPI) {
  let pending: { instructions?: string } | null = null;

  pi.on("agent_settled", (_event, ctx) => {
    if (!pending) return;
    const { instructions } = pending;
    pending = null;
    ctx.compact({
      customInstructions: instructions,
      onError: (error) => {
        if (ctx.hasUI) ctx.ui.notify(`Compaction failed: ${error.message}`, "error");
      },
    });
  });

  pi.registerTool({
    name: "compact",
    label: "Compact",
    description:
      "Compact the conversation context to free up tokens. Summarizes older messages and keeps recent ones. " +
      "Optional instructions can focus the summary. Compaction runs after the current response finishes.",
    promptSnippet: "Compact the conversation context to free up tokens",
    promptGuidelines: [
      "Use compact when the context is getting large and older details are no longer needed; optionally pass instructions to focus the summary.",
    ],
    parameters: Type.Object({
      instructions: Type.Optional(
        Type.String({ description: "Optional instructions to focus the compaction summary" }),
      ),
    }),

    async execute(_toolCallId, params) {
      pending = { instructions: params.instructions?.trim() || undefined };
      return {
        content: [
          {
            type: "text",
            text: "Compaction requested; it will run after this response finishes.",
          },
        ],
        details: {},
      };
    },
  });
}

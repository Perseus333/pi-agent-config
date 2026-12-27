/**
 * Session titles extension.
 *
 * When a session gets its first user message, ask the current model for a
 * short title and store it as the session display name.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

function cleanPrompt(text: string): string {
  return text
    .replace(/<skill\b[^>]*>[\s\S]*?<\/skill>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function fallbackTitle(text: string): string {
  const clean = cleanPrompt(text);
  if (!clean) return "Untitled session";
  const short = clean.split(" ").slice(0, 7).join(" ");
  return short.length > 48 ? `${short.slice(0, 47).trimEnd()}…` : short;
}

async function generateTitle(prompt: string, ctx: ExtensionContext, signal: AbortSignal): Promise<string> {
  const cleaned = cleanPrompt(prompt);
  const model = ctx.model;
  if (!model || !cleaned) return fallbackTitle(prompt);

  const response = await ctx.modelRegistry.complete(
    model,
    {
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text:
                "Write a short title (2-5 words, no quotes, no trailing punctuation) for a chat session " +
                `that begins with this user message:\n\n${cleaned.slice(0, 1500)}`,
            },
          ],
          timestamp: Date.now(),
        },
      ],
    },
    {
      maxTokens: 32,
      cacheRetention: "none",
      signal,
      timeoutMs: 15_000,
      maxRetries: 0,
    },
  );

  const raw = response.content
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const title = raw.replace(/^["'`]+|["'`]+$/g, "").replace(/[.!?:;]+$/, "").trim();
  return title ? title.slice(0, 60) : fallbackTitle(prompt);
}

export default function (pi: ExtensionAPI) {
  let titleAbort: AbortController | undefined;

  pi.on("session_shutdown", () => {
    titleAbort?.abort();
    titleAbort = undefined;
  });

  pi.on("input", (event, ctx) => {
    if (event.source === "extension") return;
    if (pi.getSessionName()) return;
    if (titleAbort) return;
    const hasUserMessage = ctx.sessionManager
      .getEntries()
      .some((entry) => entry.type === "message" && entry.message.role === "user");
    if (hasUserMessage) return;

    const controller = new AbortController();
    titleAbort = controller;
    const prompt = event.text;
    void generateTitle(prompt, ctx, controller.signal)
      .then((title) => {
        if (!controller.signal.aborted && !pi.getSessionName()) pi.setSessionName(title);
      })
      .catch(() => {
        if (!controller.signal.aborted && !pi.getSessionName()) {
          try {
            pi.setSessionName(fallbackTitle(prompt));
          } catch {}
        }
      })
      .finally(() => {
        if (titleAbort === controller) titleAbort = undefined;
      });
  });
}

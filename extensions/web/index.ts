/**
 * Web Tools Extension
 *
 * Adds two tools:
 * - `web_fetch`: fetches an http(s) URL and returns its content as readable
 *   text (HTML is converted with html-to-text, JSON/text is returned as-is).
 *   No JavaScript is executed.
 * - `web_search`: searches the web through the local SearXNG JSON API
 *   (http://127.0.0.1:8888/search, override with PI_SEARXNG_URL) and returns
 *   titles, URLs and snippets.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { convert } from "html-to-text";
import { Type } from "typebox";
import { spawn, type ChildProcess } from "node:child_process";
import { lookup } from "node:dns/promises";
import { BlockList, createServer, isIP } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RESULTS = 20;
const MAX_RESULTS = 40;
const SNIPPET_MAX_CHARS = 300;
const DEFAULT_FETCH_CHARS = 1500;
const MAX_FETCH_CHARS = 10_000;
const CONFIGURED_SEARXNG_URL = process.env.PI_SEARXNG_URL?.trim();
const DEFAULT_SEARXNG_URL = "http://127.0.0.1:8888/search";
let searxngUrl = CONFIGURED_SEARXNG_URL || DEFAULT_SEARXNG_URL;
const AUTO_START_SEARXNG = !CONFIGURED_SEARXNG_URL;
const SEARXNG_DIR = join(homedir(), ".pi", "agent", "extensions", "web", "searx");
const SEARXNG_RUN = join(SEARXNG_DIR, "run.sh");
const SEARXNG_START_TIMEOUT_MS = 10_000;
const MAX_REDIRECTS = 10;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const blockedAddresses = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blockedAddresses.addSubnet(address, prefix, "ipv4");
}
for (const [address, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blockedAddresses.addSubnet(address, prefix, "ipv6");
}

function isBlockedAddress(address: string): boolean {
  const bare = address.split("%")[0];
  const family = isIP(bare);
  if (family === 4) return blockedAddresses.check(bare, "ipv4");
  if (family === 6) return blockedAddresses.check(bare, "ipv6");
  return true;
}

async function assertAllowedUrl(url: URL): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(
      `Unsupported URL scheme: ${url.protocol} (only http and https)`,
    );
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) throw new Error(`Invalid URL host: ${url.href}`);
  if (host.endsWith(".local")) {
    throw new Error(`Blocked local host: ${host}`);
  }
  if (isIP(host)) {
    if (isBlockedAddress(host)) {
      throw new Error(`Blocked private or local address: ${host}`);
    }
    return;
  }
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch (error) {
    throw new Error(`Could not resolve host ${host}: ${String(error)}`);
  }
  if (addresses.length === 0) {
    throw new Error(`Could not resolve host ${host}`);
  }
  for (const { address } of addresses) {
    if (isBlockedAddress(address)) {
      throw new Error(
        `Blocked host ${host}: resolves to private or local address ${address}`,
      );
    }
  }
}

let searxngChild: ChildProcess | null = null;
let searxngStart: Promise<void> | null = null;

async function searxngReady(): Promise<boolean> {
  try {
    const response = await fetch(new URL("/healthz", searxngUrl).href, {
      signal: AbortSignal.timeout(500),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function findFreePort(): Promise<number> {
  for (const preferred of [8888, 0]) {
    const server = createServer();
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(preferred, "127.0.0.1", resolve);
      });
      const address = server.address();
      const port =
        typeof address === "object" && address ? address.port : 0;
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (port) return port;
    } catch (error) {
      server.close();
      if (preferred === 0) throw error;
    }
  }
  throw new Error("Could not find a free port for SearXNG");
}

async function ensureSearxng(): Promise<void> {
  if (!AUTO_START_SEARXNG || (await searxngReady())) return;
  if (!searxngStart) {
    searxngStart = (async () => {
      const port = await findFreePort();
      searxngUrl = `http://127.0.0.1:${port}/search`;
      const child = spawn(SEARXNG_RUN, [String(port)], {
        cwd: SEARXNG_DIR,
        stdio: "ignore",
      });
      searxngChild = child;
      child.on("exit", () => {
        if (searxngChild === child) searxngChild = null;
      });
      child.on("error", () => {
        if (searxngChild === child) searxngChild = null;
      });
      const deadline = Date.now() + SEARXNG_START_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (await searxngReady()) return;
        if (searxngChild !== child) {
          throw new Error(`SearXNG failed to start (${SEARXNG_RUN})`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      child.kill("SIGTERM");
      throw new Error(
        `SearXNG did not become ready within ${SEARXNG_START_TIMEOUT_MS / 1000}s`,
      );
    })().finally(() => {
      searxngStart = null;
    });
  }
  await searxngStart;
}

function stopSearxng(): void {
  const child = searxngChild;
  searxngChild = null;
  child?.kill("SIGTERM");
}

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

interface WebSearchDetails {
  query: string;
  results: SearchResult[];
}

interface SearxngResponse {
  results?: Array<{
    title?: string;
    url?: string;
    content?: string;
  }>;
}

async function searchSearxng(
  query: string,
  maxResults: number,
  signal: AbortSignal,
): Promise<SearchResult[]> {
  const url = new URL(searxngUrl);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");

  const response = await fetch(url, {
    signal,
    headers: { Accept: "application/json" },
  });

  const bodyText = await response.text();
  if (!response.ok) {
    throw new Error(
      `SearXNG returned HTTP ${response.status}: ${bodyText.slice(0, 300)}`,
    );
  }

  let payload: SearxngResponse;
  try {
    payload = JSON.parse(bodyText) as SearxngResponse;
  } catch {
    throw new Error(`SearXNG returned invalid JSON from ${url.origin}`);
  }

  const seen = new Set<string>();
  const results: SearchResult[] = [];
  for (const item of payload.results ?? []) {
    const resultUrl = item.url?.trim();
    if (!resultUrl || seen.has(resultUrl)) continue;
    seen.add(resultUrl);
    const snippet = (item.content ?? "").replace(/\s+/g, " ").trim();
    results.push({
      title: (item.title ?? "").trim() || resultUrl,
      url: resultUrl,
      snippet:
        snippet.length > SNIPPET_MAX_CHARS
          ? `${snippet.slice(0, SNIPPET_MAX_CHARS).trimEnd()}…`
          : snippet,
    });
    if (results.length >= maxResults) break;
  }
  return results;
}

interface WebFetchDetails {
  url: string;
  contentType: string;
  bytesRead: number;
  totalChars: number;
  offset: number;
  returnedChars: number;
  nextOffset?: number;
}

async function readLimited(
  body: ReadableStream<Uint8Array> | null,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!body) return { bytes: new Uint8Array(), truncated: false };
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  for await (const chunk of body) {
    if (total + chunk.length > MAX_RESPONSE_BYTES) {
      chunks.push(chunk.subarray(0, MAX_RESPONSE_BYTES - total));
      total = MAX_RESPONSE_BYTES;
      truncated = true;
      break;
    }
    chunks.push(chunk);
    total += chunk.length;
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes, truncated };
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "web_fetch",
    label: "Web Fetch",
    description:
      `Fetch an http(s) URL and return its content as readable text. HTML is converted to plain text; JSON, XML and other text bodies are returned as-is. ` +
      `Does not execute JavaScript. Returns at most maxChars characters per call (default ${DEFAULT_FETCH_CHARS}, cap ${MAX_FETCH_CHARS}); ` +
      `if more remains, the output notes the offset for the next call.`,
    promptSnippet:
      "Fetch a URL over HTTP(S) and return a bounded chunk of readable text",
    promptGuidelines: [
      "Use web_fetch to read a web page or web API when the user gives a URL or asks for online information. web_fetch does not render JavaScript-driven pages and returns only a chunk of text; use its offset parameter only when you need more.",
    ],
    parameters: Type.Object({
      url: Type.String({
        description: "Absolute http:// or https:// URL to fetch",
      }),
      offset: Type.Optional(
        Type.Integer({
          minimum: 0,
          description: "Character offset to start reading from (default 0)",
        }),
      ),
      maxChars: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: MAX_FETCH_CHARS,
          description: `Maximum characters to return (default ${DEFAULT_FETCH_CHARS}, cap ${MAX_FETCH_CHARS})`,
        }),
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate) {
      let url: URL;
      try {
        url = new URL(params.url);
      } catch {
        throw new Error(`Invalid URL: ${params.url}`);
      }

      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

      let currentUrl = url;
      let response: Response;
      for (let redirects = 0; ; redirects++) {
        await assertAllowedUrl(currentUrl);
        try {
          response = await fetch(currentUrl, {
            signal: combined,
            redirect: "manual",
            headers: {
              "User-Agent":
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 pi-web-fetch/1.0",
              Accept:
                "text/html,application/xhtml+xml,application/json,text/plain,*/*;q=0.8",
            },
          });
        } catch (error) {
          const reason =
            combined.aborted && !signal?.aborted
              ? `timed out after ${TIMEOUT_MS / 1000}s`
              : String(error);
          throw new Error(`Fetch failed for ${currentUrl.href}: ${reason}`);
        }
        if (!REDIRECT_STATUSES.has(response.status)) break;
        const location = response.headers.get("location");
        if (!location) break;
        await response.body?.cancel().catch(() => {});
        if (redirects >= MAX_REDIRECTS) {
          throw new Error(`Too many redirects for ${url.href}`);
        }
        try {
          currentUrl = new URL(location, currentUrl);
        } catch {
          throw new Error(`Invalid redirect URL from ${currentUrl.href}: ${location}`);
        }
      }

      if (!response.ok) {
        throw new Error(
          `HTTP ${response.status} ${response.statusText} for ${currentUrl.href}`,
        );
      }

      const contentType = (
        response.headers.get("content-type") ?? ""
      ).toLowerCase();
      const { bytes, truncated: bodyTruncated } = await readLimited(
        response.body,
      );
      const rawText = new TextDecoder().decode(bytes);

      let text: string;
      const isHtml =
        contentType.includes("text/html") ||
        contentType.includes("application/xhtml+xml") ||
        (contentType === "" && /^\s*<(!doctype html|html)/i.test(rawText));
      if (isHtml) {
        text = convert(rawText, { wordwrap: false })
          .replace(/\n{3,}/g, "\n\n")
          .trim();
      } else if (
        contentType.startsWith("text/") ||
        contentType.includes("json") ||
        contentType.includes("xml") ||
        contentType.includes("javascript") ||
        contentType === ""
      ) {
        text = rawText;
      } else {
        throw new Error(
          `Unsupported content type: ${contentType} (${bytes.length} bytes at ${url.href})`,
        );
      }

      if (bodyTruncated) {
        text += `\n\n[Response body exceeded ${MAX_RESPONSE_BYTES} bytes and was cut off]`;
      }

      const totalChars = text.length;
      const offset = Math.max(0, Math.floor(params.offset ?? 0));
      const maxChars = Math.max(
        1,
        Math.min(
          Math.floor(params.maxChars ?? DEFAULT_FETCH_CHARS),
          MAX_FETCH_CHARS,
        ),
      );

      let resultText = "";
      let returnedChars = 0;
      let nextOffset: number | undefined;

      if (offset >= totalChars) {
        if (offset > 0 || totalChars > 0) {
          resultText = `[Offset ${offset} is at or beyond end of content (${totalChars} characters).]`;
        }
      } else {
        const end = Math.min(offset + maxChars, totalChars);
        const chunk = text.slice(offset, end);
        returnedChars = chunk.length;
        resultText = chunk;
        if (end < totalChars) {
          nextOffset = end;
          resultText += `\n\n[Showing characters ${offset}-${end} of ${totalChars}. Call web_fetch with offset=${end} for more.]`;
        } else if (offset > 0) {
          resultText += `\n\n[Showing characters ${offset}-${end} of ${totalChars} (end of content).]`;
        }
      }

      const details: WebFetchDetails = {
        url: url.href,
        contentType,
        bytesRead: bytes.length,
        totalChars,
        offset,
        returnedChars,
        nextOffset,
      };

      return {
        content: [{ type: "text", text: resultText }],
        details,
      };
    },
  });

  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description: `Search the web via local SearXNG and return up to ${MAX_RESULTS} results (default ${DEFAULT_MAX_RESULTS}) with title, URL and short snippet. Use web_fetch on a result URL to read the page.`,
    promptSnippet: "Search the web and return result titles, URLs and snippets",
    promptGuidelines: [
      "Use web_search when the user asks about current events, online information, or anything you cannot answer from the local files; use web_fetch on a promising result URL only when its snippet is not enough.",
    ],
    parameters: Type.Object({
      query: Type.String({ description: "Search query" }),
      maxResults: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: MAX_RESULTS,
          description: `Number of results to return (1-${MAX_RESULTS}, default ${DEFAULT_MAX_RESULTS})`,
        }),
      ),
    }),

    async execute(_toolCallId, params, signal) {
      const query = params.query.trim();
      if (!query) throw new Error("Search query must not be empty");
      const maxResults = Math.min(
        params.maxResults ?? DEFAULT_MAX_RESULTS,
        MAX_RESULTS,
      );

      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;

      let results: SearchResult[];
      try {
        await ensureSearxng();
        results = await searchSearxng(query, maxResults, combined);
      } catch (error) {
        const reason =
          combined.aborted && !signal?.aborted
            ? `timed out after ${TIMEOUT_MS / 1000}s`
            : String(error);
        throw new Error(`Web search failed for "${query}": ${reason}`);
      }

      if (results.length === 0) {
        return {
          content: [{ type: "text", text: `No results found for "${query}".` }],
          details: { query, results } satisfies WebSearchDetails,
        };
      }

      const text = results
        .map(
          (r, i) =>
            `${i + 1}. ${r.title}\n   ${r.url}${r.snippet ? `\n   ${r.snippet}` : ""}`,
        )
        .join("\n\n");

      return {
        content: [{ type: "text", text }],
        details: { query, results } satisfies WebSearchDetails,
      };
    },
  });

  pi.on("session_shutdown", () => {
    stopSearxng();
  });
}

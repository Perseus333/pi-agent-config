import assert from "node:assert/strict";
import http from "node:http";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "typebox") {
      return {
        url: "data:text/javascript," + encodeURIComponent("export const Type = new Proxy({}, { get: () => () => ({}) });"),
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

const { default: register } = await import("./index.ts");
const tools = new Map();
const handlers = new Map();
register({
  registerTool: (tool) => tools.set(tool.name, tool),
  on: (event, handler) => handlers.set(event, handler),
});
const webFetch = tools.get("web_fetch");

const pages = {
  "/small": "<html><body><p>small page</p></body></html>",
  "/medium": `<html><body><p>${"alpha beta ".repeat(400)}</p></body></html>`,
  "/long": `<html><body><p>${"alpha beta ".repeat(2000)}</p></body></html>`,
};
const server = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(pages[req.url] ?? pages["/small"]);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;

try {
  const small = await webFetch.execute("1", { url: `${base}/small` });
  assert.equal(small.content[0].text, "small page");
  assert.equal(small.details.returnedChars, 10);
  assert.equal(small.details.nextOffset, undefined);

  const full = await webFetch.execute("2", { url: `${base}/medium`, maxChars: 10000 });
  assert.equal(full.details.nextOffset, undefined);
  assert.equal(full.details.returnedChars, full.details.totalChars);
  const fullText = full.content[0].text;

  const first = await webFetch.execute("3", { url: `${base}/medium` });
  assert.equal(first.details.offset, 0);
  assert.equal(first.details.returnedChars, 1500);
  assert.equal(first.details.nextOffset, 1500);
  assert.ok(first.content[0].text.startsWith(fullText.slice(0, 1500)));
  assert.match(first.content[0].text, /Call web_fetch with offset=1500 for more\./);

  const second = await webFetch.execute("4", { url: `${base}/medium`, offset: first.details.nextOffset });
  assert.equal(second.details.offset, 1500);
  assert.equal(second.details.returnedChars, 1500);
  assert.ok(second.content[0].text.startsWith(fullText.slice(1500, 3000)));
  assert.match(second.content[0].text, /Call web_fetch with offset=3000 for more\./);

  const last = await webFetch.execute("5", { url: `${base}/medium`, offset: second.details.nextOffset });
  assert.equal(last.details.nextOffset, undefined);
  assert.ok(last.content[0].text.startsWith(fullText.slice(3000)));
  assert.match(last.content[0].text, /\(end of content\)\./);

  const capped = await webFetch.execute("6", { url: `${base}/long`, maxChars: 999999 });
  assert.equal(capped.details.returnedChars, 10_000);
  assert.equal(capped.details.nextOffset, 10_000);

  const beyond = await webFetch.execute("7", { url: `${base}/medium`, offset: full.details.totalChars + 10 });
  assert.equal(beyond.details.returnedChars, 0);
  assert.match(beyond.content[0].text, /at or beyond end of content/);
} finally {
  server.close();
}

console.log("web tools tests passed");

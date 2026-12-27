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
    if (specifier === "node:dns/promises") {
      return {
        url: "data:text/javascript," + encodeURIComponent(`
          export async function lookup(host) {
            if (host === "private.test") return [{ address: "10.0.0.1", family: 4 }];
            if (host === "mixed.test") return [
              { address: "93.184.216.34", family: 4 },
              { address: "127.0.0.1", family: 4 },
            ];
            return [{ address: "93.184.216.34", family: 4 }];
          }
        `),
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
let privateRedirect;
const server = http.createServer((req, res) => {
  if (req.url === "/redirect") {
    res.writeHead(302, { location: "/small" });
    res.end();
    return;
  }
  if (req.url === "/redirect-private") {
    res.writeHead(302, { location: privateRedirect });
    res.end();
    return;
  }
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(pages[req.url] ?? pages["/small"]);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const base = `http://localhost:${port}`;
privateRedirect = `http://127.0.0.1:${port}/small`;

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

  const redirected = await webFetch.execute("8", { url: `${base}/redirect` });
  assert.equal(redirected.content[0].text, "small page");

  const blockedUrls = [
    `http://127.0.0.1:${port}/small`,
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "http://private.test/",
    "http://mixed.test/",
    "http://printer.local/",
  ];
  for (const url of blockedUrls) {
    await assert.rejects(() => webFetch.execute("9", { url }), /blocked|private|local/i, url);
  }
  await assert.rejects(
    () => webFetch.execute("10", { url: `${base}/redirect-private` }),
    /blocked|private|local/i,
  );
} finally {
  server.close();
}

console.log("web tools tests passed");

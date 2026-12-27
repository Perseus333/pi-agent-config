import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const handlers = new Map();
const { default: register } = await import("./temp-dir.ts");
register({ on: (event, handler) => handlers.set(event, handler) });

const id = `test-${process.pid}`;
const expected = join("/tmp/pi-agent", id);
const original = process.env.TMPDIR;

try {
  await handlers.get("session_start")({}, { sessionManager: { getSessionId: () => id } });
  assert.equal(process.env.TMPDIR, expected);
  writeFileSync(join(tmpdir(), "probe"), "x");
  assert.equal(existsSync(join(expected, "probe")), true);

  await handlers.get("session_shutdown")();
  assert.equal(existsSync(expected), false);
  assert.equal(process.env.TMPDIR, original);
  console.log("temp dir tests passed");
} finally {
  if (existsSync(expected)) rmSync(expected, { recursive: true, force: true });
  if (original === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = original;
}

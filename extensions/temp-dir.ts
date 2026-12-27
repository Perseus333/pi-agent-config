/**
 * Routes temporary files to /tmp/pi-agent/<sessionId> and clears that
 * directory when the session shuts down.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const ROOT = "/tmp/pi-agent";
const SAFE_ID = /^[A-Za-z0-9._-]+$/;

export default function (pi: ExtensionAPI) {
  let dir: string | undefined;
  let originalTmpdir: string | undefined;
  let hadOriginalTmpdir = false;

  pi.on("session_start", (_event, ctx) => {
    if (!hadOriginalTmpdir) {
      originalTmpdir = process.env.TMPDIR;
      hadOriginalTmpdir = true;
    }
    const id = ctx.sessionManager.getSessionId();
    const name = SAFE_ID.test(id) ? id : `pid-${process.pid}`;
    dir = join(ROOT, name);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    process.env.TMPDIR = dir;
  });

  pi.on("session_shutdown", () => {
    if (!dir) return;
    rmSync(dir, { recursive: true, force: true });
    dir = undefined;
    if (!hadOriginalTmpdir) return;
    if (originalTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = originalTmpdir;
    hadOriginalTmpdir = false;
  });
}

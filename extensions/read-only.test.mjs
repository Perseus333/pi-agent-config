import assert from "node:assert/strict";

const load = async (entries) => {
  const handlers = new Map();
  const commands = new Map();
  const { default: register } = await import("./read-only.ts");
  register({
    on(event, handler) {
      handlers.set(event, handler);
    },
    registerCommand(name, options) {
      commands.set(name, options);
    },
    appendEntry(customType, data) {
      entries.push({ type: "custom", customType, data });
    },
  });
  const ctx = { hasUI: false, sessionManager: { getBranch: () => entries } };
  await handlers.get("session_start")({}, ctx);
  return { handlers, commands, ctx };
};

const call = (handlers, toolName, input) => handlers.get("tool_call")({ toolName, input });
const assertBlocked = async (handlers, toolName, input) => {
  const result = await call(handlers, toolName, input);
  assert.equal(result?.block, true, `${toolName} ${JSON.stringify(input)} should be blocked`);
};
const assertAllowed = async (handlers, toolName, input) => {
  const result = await call(handlers, toolName, input);
  assert.equal(result, undefined, `${toolName} ${JSON.stringify(input)} should be allowed`);
};

{
  const entries = [];
  const { handlers, commands } = await load(entries);

  assert.equal(commands.has("read-only"), true);
  assert.equal(commands.has("allow-write"), true);

  await assertAllowed(handlers, "write", { path: "x", content: "y" });
  await assertAllowed(handlers, "edit", { path: "x" });
  await assertAllowed(handlers, "bash", { command: "rm -rf x" });

  await commands.get("read-only").handler("", { hasUI: false });
  assert.deepEqual(entries.at(-1), {
    type: "custom",
    customType: "read-only-mode",
    data: { readOnly: true },
  });

  for (const tool of ["write", "edit", "unknown_tool"]) {
    await assertBlocked(handlers, tool, { path: "x" });
  }
  for (const tool of ["read", "ls", "grep", "find", "web_search", "web_fetch"]) {
    await assertAllowed(handlers, tool, {});
  }
  await assertAllowed(handlers, "memory", { action: "read" });
  await assertBlocked(handlers, "memory", { action: "add", entry: "x" });
  await assertAllowed(handlers, "todo", { action: "list" });
  await assertBlocked(handlers, "todo", { action: "add", text: "x" });

  for (const command of [
    "rm -rf x",
    "touch x",
    "ls | cat",
    "cat x > y",
    "cat $(pwd)",
    "find . -delete",
    "find . -exec rm {} \\;",
    "rg --pre ./x foo",
    "sort -o out in",
    "tree -o out",
    "git commit -m x",
    "git branch -D x",
    "git diff --output=x",
    "date -s now",
  ]) {
    await assertBlocked(handlers, "bash", { command });
  }
  for (const command of [
    "cat file",
    "ls -la",
    "grep foo file",
    "find . -name '*.ts'",
    "rg foo file",
    "git status",
    "git log --oneline -5",
    "git diff",
    "git branch --list",
    "git remote -v",
    "git config --get user.name",
    "date +%s",
  ]) {
    await assertAllowed(handlers, "bash", { command });
  }

  await commands.get("allow-write").handler("", { hasUI: false });
  assert.deepEqual(entries.at(-1), {
    type: "custom",
    customType: "read-only-mode",
    data: { readOnly: false },
  });
  await assertAllowed(handlers, "write", { path: "x", content: "y" });
  await assertAllowed(handlers, "bash", { command: "rm -rf x" });

  // A fresh runtime restores the mode from the session branch.
  await commands.get("read-only").handler("", { hasUI: false });
  const restored = await load(entries);
  await assertBlocked(restored.handlers, "write", { path: "x", content: "y" });

  entries.push({ type: "custom", customType: "read-only-mode", data: { readOnly: false } });
  await restored.handlers.get("session_tree")({}, restored.ctx);
  await assertAllowed(restored.handlers, "write", { path: "x", content: "y" });

  console.log("read-only tests passed");
}

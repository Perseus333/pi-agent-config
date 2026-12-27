import assert from "node:assert/strict";

const { default: register, fallbackTitle } = await import("./index.ts");

assert.equal(fallbackTitle('<skill name="x">noise</skill> Build a sessions list'), "Build a sessions list");

const events = new Map();
let sessionName;
const pi = {
  on(event, handler) {
    events.set(event, handler);
  },
  getSessionName() {
    return sessionName;
  },
  setSessionName(name) {
    sessionName = name;
  },
};
register(pi);

let completed = false;
const promptCtx = {
  cwd: "/home/perseus/.pi/agent",
  mode: "tui",
  model: { provider: "test", id: "model" },
  sessionManager: { getEntries: () => [] },
  modelRegistry: {
    async complete() {
      completed = true;
      return { content: [{ type: "text", text: '"Auto title."' }] };
    },
  },
};
events.get("input")({ source: "interactive", text: "make a title please" }, promptCtx);
await new Promise((resolve) => setTimeout(resolve, 10));
assert.equal(completed, true);
assert.equal(sessionName, "Auto title");

console.log("session titles tests passed");

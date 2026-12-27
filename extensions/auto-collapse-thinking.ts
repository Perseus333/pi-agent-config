/**
 * DeepSeek-style thinking trace for Pi.
 *
 * Each user turn's thinking blocks and tool calls are grouped into one
 * collapsible trace. Thinking blocks and tool calls share one indexed item
 * list:
 *
 *   Collapsed:
 *     Thought for 12s
 *     <assistant output>
 *
 *   Expanded:
 *     [1] Think - <thinking preview>
 *     [2] bash - <command preview>
 *     [3] Think - <thinking preview>
 *     [4] read - <path preview>
 *     <assistant output>
 *
 * While a turn is still working (thinking or running tools), its trace stays
 * expanded. Once the final assistant message finishes, the trace collapses by
 * default. Clicking the trace header toggles the trace between the
 * "Thought for Xs" header and the item summary list.
 *
 * Individual thinking/tool items can be toggled open/closed with:
 *   - Ctrl+T, then the index, then Enter
 *   - /tool <index>
 *   - clicking the item summary line or the expanded block
 *
 * Pressing Ctrl+O toggles all traces between collapsed and the summary list;
 * it does not expand individual item outputs.
 *
 * This pairs with `"hideThinkingBlock": true` in settings.json for the default
 * auto-collapse mode.
 */

import {
  AssistantMessageComponent,
  getMarkdownTheme,
  InteractiveMode,
  ToolExecutionComponent,
  UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Markdown,
  MouseRegion,
  Spacer,
  Text,
  isKeyRelease,
  matchesKey,
} from "@earendil-works/pi-tui";

const STATE_KEY = Symbol.for("pi.deepseekThinkingTrace.state");
const TRACE_KEY = Symbol.for("pi.deepseekThinkingTrace.trace");

const PREVIEW_CHARS = 60;

type TraceState = {
  theme?: any;
  latestMode?: any;
  uiContext?: any;
  pendingToolNumber?: string;
  unsubscribeInput?: () => void;
  modeStates: WeakMap<object, { nextItemIndex: number }>;
  componentToTrace: WeakMap<object, any>;
  patched: boolean;
};

class ClickToToggle {
  child: any;
  onClick: () => void;

  constructor(child: any, onClick: () => void) {
    this.child = child;
    this.onClick = onClick;
  }

  render(width: number): string[] {
    return this.child.render(width);
  }

  invalidate(): void {
    this.child.invalidate?.();
  }

  handleMouse(event: any): any {
    if (event?.type === "click" && event.button === "left") {
      this.onClick();
      return { handled: true };
    }
    return undefined;
  }
}

const state: TraceState =
  (globalThis as any)[STATE_KEY] ??
  ((globalThis as any)[STATE_KEY] = {
    modeStates: new WeakMap(),
    componentToTrace: new WeakMap(),
    patched: false,
  });

function fg(token: string, text: string): string {
  try {
    return state.theme?.fg?.(token, text) ?? text;
  } catch {
    return text;
  }
}

function italic(text: string): string {
  try {
    return state.theme?.italic?.(text) ?? text;
  } catch {
    return text;
  }
}

function firstLinePreview(value: unknown, maxChars = PREVIEW_CHARS): string {
  const raw =
    typeof value === "string" ? value : value == null ? "" : String(value);
  const line =
    raw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? "";
  const compact = line.replace(/\s+/g, " ").trim();
  if (compact.length <= maxChars) {
    return compact;
  }
  return `${compact.slice(0, maxChars).trimEnd()}…`;
}

function toolPreview(name: string, args: unknown): string {
  const a =
    args && typeof args === "object" ? (args as Record<string, any>) : {};
  let raw: string;
  if (typeof a.command === "string") {
    raw = a.command;
  } else if (typeof a.path === "string" || typeof a.file_path === "string") {
    const path = (a.path ?? a.file_path) as string;
    raw = typeof a.pattern === "string" ? `${a.pattern} ${path}` : path;
  } else if (typeof a.pattern === "string") {
    raw = a.pattern;
  } else if (typeof a.query === "string") {
    raw = a.query;
  } else if (typeof a.url === "string") {
    raw = a.url;
  } else {
    try {
      raw = JSON.stringify(a);
    } catch {
      raw = String(a);
    }
  }
  return firstLinePreview(raw || name);
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return "0s";
  }
  const seconds = ms / 1000;
  if (seconds < 1) {
    return `${Math.max(0.1, seconds).toFixed(1)}s`;
  }
  if (seconds < 10) {
    return `${seconds.toFixed(1)}s`;
  }
  if (seconds < 60) {
    return `${Math.round(seconds)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return `${minutes}m ${remainder}s`;
}

function messageHasTraceContent(message: any): boolean {
  if (!Array.isArray(message?.content)) {
    return false;
  }
  return message.content.some(
    (block: any) => block?.type === "thinking" || block?.type === "toolCall",
  );
}

function isTraceComponent(child: any): boolean {
  return !!child && child[TRACE_KEY] === true;
}

function getModeState(mode: any): { nextItemIndex: number } {
  let modeState = state.modeStates.get(mode);
  if (!modeState) {
    modeState = { nextItemIndex: 1 };
    state.modeStates.set(mode, modeState);
  }
  return modeState;
}

export class TurnTraceComponent extends Container {
  [TRACE_KEY] = true;
  mode: any;
  modeState: { nextItemIndex: number };
  assistantComponents: any[] = [];
  toolItems = new Map<string, any>();
  thinkItems = new Map<string, any>();
  manualExpanded: boolean | undefined;
  expanded = false;
  completed = false;
  dirty = true;

  constructor(mode: any, modeState: { nextItemIndex: number }) {
    super();
    this.mode = mode;
    this.modeState = modeState;
  }

  markDirty(): void {
    this.dirty = true;
  }

  attachAssistant(component: any): void {
    if (!this.assistantComponents.includes(component)) {
      this.assistantComponents.push(component);
      state.componentToTrace.set(component, this);
    }
    this.dirty = true;
  }

  ensureIndex(item: any): void {
    if (item.index === undefined) {
      item.index = this.modeState.nextItemIndex++;
    }
  }

  getOrCreateToolItem(callId: string, name: string, args: unknown): any {
    let item = this.toolItems.get(callId);
    if (!item) {
      item = {
        kind: "tool",
        callId,
        index: undefined,
        name,
        args,
        component: undefined,
        expanded: false,
      };
      this.toolItems.set(callId, item);
    }
    if (name) {
      item.name = name;
    }
    if (args !== undefined) {
      item.args = item.component?.args ?? args;
    }
    return item;
  }

  getOrCreateThinkItem(key: string, text: string): any {
    let item = this.thinkItems.get(key);
    if (!item) {
      item = {
        kind: "think",
        key,
        index: undefined,
        text,
        expanded: false,
      };
      this.thinkItems.set(key, item);
    } else {
      item.text = text;
    }
    return item;
  }

  allItems(): any[] {
    return [...this.thinkItems.values(), ...this.toolItems.values()];
  }

  attachTool(component: any): void {
    const item = this.getOrCreateToolItem(
      component.toolCallId,
      component.toolName,
      component.args,
    );
    item.component = component;
    item.name = component.toolName ?? item.name;
    item.args = component.args ?? item.args;
    state.componentToTrace.set(component, this);
    this.dirty = true;
  }

  clearManualState(): void {
    this.manualExpanded = undefined;
    this.dirty = true;
  }

  computeCompleted(): boolean {
    if (this.assistantComponents.length === 0) {
      return false;
    }
    const last = this.assistantComponents[this.assistantComponents.length - 1];
    if (last?.isStreaming) {
      return false;
    }
    const msg = last?.lastMessage;
    if (!msg) {
      return false;
    }
    if (msg.stopReason === "toolUse") {
      return false;
    }
    if (
      Array.isArray(msg.content) &&
      msg.content.some((b: any) => b?.type === "toolCall")
    ) {
      return false;
    }
    return true;
  }

  getDurationMs(): number {
    let total = 0;
    let firstStart: number | undefined;
    let lastEnd: number | undefined;
    for (const comp of this.assistantComponents) {
      const msg = comp?.lastMessage;
      if (!msg) {
        continue;
      }
      if (messageHasTraceContent(msg)) {
        if (
          typeof msg.durationMs === "number" &&
          Number.isFinite(msg.durationMs)
        ) {
          total += msg.durationMs;
        } else if (comp.isStreaming && typeof msg.timestamp === "number") {
          total += Math.max(0, Date.now() - msg.timestamp);
        }
      }
      if (typeof msg.timestamp === "number" && Number.isFinite(msg.timestamp)) {
        if (firstStart === undefined) {
          firstStart = msg.timestamp;
        }
        const end =
          msg.timestamp +
          (typeof msg.durationMs === "number" ? msg.durationMs : 0);
        if (lastEnd === undefined || end > lastEnd) {
          lastEnd = end;
        }
      }
    }
    if (
      total === 0 &&
      firstStart !== undefined &&
      lastEnd !== undefined &&
      lastEnd > firstStart
    ) {
      total = lastEnd - firstStart;
    }
    return total;
  }

  collectItems(): any[] {
    const items: any[] = [];
    const seenCalls = new Set<string>();
    for (let compIndex = 0; compIndex < this.assistantComponents.length; compIndex++) {
      const comp = this.assistantComponents[compIndex];
      const msg = comp?.lastMessage;
      if (!msg || !Array.isArray(msg.content)) {
        continue;
      }
      let thinkRunIndex = 0;
      for (let i = 0; i < msg.content.length; i++) {
        const block = msg.content[i];
        if (block?.type === "thinking") {
          const parts: string[] = [];
          let j = i;
          for (; j < msg.content.length; j++) {
            const current = msg.content[j];
            if (current?.type !== "thinking") {
              break;
            }
            if (
              typeof current.thinking === "string" &&
              current.thinking.trim()
            ) {
              parts.push(current.thinking.trim());
            }
          }
          i = j - 1;
          const runIndex = thinkRunIndex++;
          if (parts.length > 0) {
            const key = `${compIndex}:${runIndex}`;
            const think = this.getOrCreateThinkItem(key, parts.join("\n\n"));
            this.ensureIndex(think);
            items.push({ kind: "think", item: think });
          }
        } else if (block?.type === "toolCall") {
          const tool = this.getOrCreateToolItem(
            block.id,
            block.name,
            block.arguments,
          );
          if (tool.component) {
            tool.name = tool.component.toolName ?? tool.name;
            tool.args = tool.component.args ?? tool.args;
          }
          this.ensureIndex(tool);
          seenCalls.add(block.id);
          items.push({ kind: "tool", item: tool });
        }
      }
    }
    for (const tool of this.toolItems.values()) {
      if (!seenCalls.has(tool.callId)) {
        items.push({ kind: "tool", item: tool });
      }
    }
    return items;
  }

  collectOutputText(): string {
    const parts: string[] = [];
    for (const comp of this.assistantComponents) {
      const msg = comp?.lastMessage;
      if (!msg || !Array.isArray(msg.content)) {
        continue;
      }
      for (const block of msg.content) {
        if (
          block?.type === "text" &&
          typeof block.text === "string" &&
          block.text.trim()
        ) {
          parts.push(block.text.trim());
        }
      }
    }
    return parts.join("\n\n");
  }

  getOutputPad(): number {
    if (typeof this.mode?.outputPad === "number") {
      return this.mode.outputPad;
    }
    const first = this.assistantComponents[0];
    return typeof first?.outputPad === "number" ? first.outputPad : 1;
  }

  getMarkdownTheme(): any {
    const first = this.assistantComponents[0];
    return first?.markdownTheme ?? getMarkdownTheme();
  }

  rebuild(mode: any): void {
    this.clear();
    if (this.assistantComponents.length === 0 && this.toolItems.size === 0) {
      return;
    }

    const pad = this.getOutputPad();
    const duration = this.getDurationMs();
    this.addChild(new Spacer(1));

    const header = new Text(
      italic(fg("muted", `Thought for ${formatDuration(duration)}`)),
      pad,
      0,
    );
    this.addChild(
      new MouseRegion(header, (event: any) => {
        if (event.type !== "click" || event.button !== "left") {
          return undefined;
        }
        this.toggleExpanded();
        return { handled: true };
      }),
    );

    const items = this.collectItems();
    if (this.expanded) {
      for (const entry of items) {
        const item = entry.item;
        if (entry.kind === "think") {
          const preview = firstLinePreview(item.text);
          const summaryText = italic(
            fg("thinkingText", `[${item.index}] Think - ${preview}`),
          );
          const summary = new Text(summaryText, pad, 0);
          this.addChild(
            new MouseRegion(summary, (event: any) => {
              if (event.type !== "click" || event.button !== "left") {
                return undefined;
              }
              this.toggleItem(item);
              return { handled: true };
            }),
          );
          if (item.expanded) {
            const content = new Markdown(
              item.text,
              pad,
              0,
              this.getMarkdownTheme(),
              {
                color: (text: string) => fg("thinkingText", text),
                italic: true,
              },
            );
            this.addChild(
              new ClickToToggle(content, () => this.toggleItem(item)),
            );
          }
        } else {
          const tool = item;
          const toolName = tool.name || "tool";
          const nameStyled = tool.component?.result?.isError
            ? fg("error", toolName)
            : fg("toolTitle", toolName);
          const preview = toolPreview(
            toolName,
            tool.component?.args ?? tool.args,
          );
          const line = `${fg("dim", `[${tool.index}]`)} ${nameStyled}${fg("muted", " - ")}${preview}`;
          const summary = new Text(line, pad, 0);
          this.addChild(
            new MouseRegion(summary, (event: any) => {
              if (event.type !== "click" || event.button !== "left") {
                return undefined;
              }
              this.toggleItem(tool);
              return { handled: true };
            }),
          );
          if (tool.expanded && tool.component) {
            if (!tool.component.expanded) {
              tool.component.setExpanded(true);
            }
            this.addChild(
              new ClickToToggle(tool.component, () => this.toggleItem(tool)),
            );
          }
        }
      }
    }

    const output = this.collectOutputText();
    if (output.trim()) {
      this.addChild(
        new Markdown(output.trim(), pad, 0, this.getMarkdownTheme()),
      );
    }

    for (const comp of this.assistantComponents) {
      const msg = comp?.lastMessage;
      if (!msg) {
        continue;
      }
      const hasToolCalls =
        Array.isArray(msg.content) &&
        msg.content.some((b: any) => b?.type === "toolCall");
      if (msg.stopReason === "length") {
        this.addChild(
          new Text(
            fg("error", "Response was truncated before completion."),
            pad,
            0,
          ),
        );
      } else if (!hasToolCalls && msg.stopReason === "aborted") {
        const abortMessage =
          msg.errorMessage && msg.errorMessage !== "Request was aborted"
            ? msg.errorMessage
            : "Operation aborted";
        this.addChild(new Text(fg("error", abortMessage), pad, 0));
      } else if (!hasToolCalls && msg.stopReason === "error") {
        this.addChild(
          new Text(
            fg("error", `Error: ${msg.errorMessage || "Unknown error"}`),
            pad,
            0,
          ),
        );
      }
    }
  }

  sync(mode: any, force = false): boolean {
    if (!force && !this.dirty) {
      return false;
    }
    this.dirty = false;
    this.mode = mode;
    const completed = this.computeCompleted();
    const defaultExpanded =
      mode?.hideThinkingBlock === false ? true : !completed;
    const nextExpanded = this.manualExpanded ?? defaultExpanded;
    this.completed = completed;
    this.expanded = nextExpanded;
    this.rebuild(mode);
    return true;
  }

  toggleExpanded(): void {
    this.manualExpanded = !this.expanded;
    this.expanded = this.manualExpanded;
    this.dirty = true;
    this.sync(this.mode, true);
    this.mode?.ui?.requestRender?.();
  }

  toggleItem(item: any): void {
    item.expanded = !item.expanded;
    if (item.expanded && !this.expanded) {
      this.manualExpanded = true;
      this.expanded = true;
    }
    this.dirty = true;
    this.sync(this.mode, true);
    this.mode?.ui?.requestRender?.();
  }

  toggleTool(tool: any): void {
    this.toggleItem(tool);
  }

  // Built-in Ctrl+O calls setExpanded() on expandable transcript components.
  // It toggles trace summaries only; individual item outputs stay as they are.
  setExpanded(expanded: boolean): void {
    this.manualExpanded = expanded;
    this.expanded = expanded;
    this.dirty = true;
    this.sync(this.mode, true);
  }

  // Built-in layout/padding updates call setOutputPad() on direct transcript children.
  setOutputPad(padding: number): void {
    if (this.mode) {
      this.mode.outputPad = padding;
    }
    this.dirty = true;
    this.sync(this.mode, true);
  }
}

function createTrace(
  mode: any,
  modeState: { nextItemIndex: number },
): TurnTraceComponent {
  return new TurnTraceComponent(mode, modeState);
}

function organize(
  mode: any,
  dirtyComponents: any[] = [],
  forceAll = false,
): void {
  if (!mode?.chatContainer?.children) {
    return;
  }
  state.latestMode = mode;
  const modeState = getModeState(mode);
  const oldChildren = [...mode.chatContainer.children];

  // Reset item numbering after the transcript is cleared/rebuilt.
  if (!oldChildren.some(isTraceComponent)) {
    modeState.nextItemIndex = 1;
  }

  const newChildren: any[] = [];
  let currentTrace: any = null;
  let adoptedRawChild = false;

  for (const child of oldChildren) {
    if (isTraceComponent(child)) {
      newChildren.push(child);
      currentTrace = child;
      continue;
    }
    if (child instanceof UserMessageComponent) {
      newChildren.push(child);
      currentTrace = null;
      continue;
    }
    if (child instanceof AssistantMessageComponent) {
      const hasTraceContent = messageHasTraceContent(
        (child as any).lastMessage,
      );
      // A plain assistant answer with no reasoning/tools before any trace stays normal.
      if (!currentTrace && !hasTraceContent) {
        newChildren.push(child);
        continue;
      }
      if (!currentTrace) {
        currentTrace = createTrace(mode, modeState);
        newChildren.push(currentTrace);
      }
      currentTrace.attachAssistant(child);
      adoptedRawChild = true;
      continue;
    }
    if (child instanceof ToolExecutionComponent) {
      if (!currentTrace) {
        currentTrace = createTrace(mode, modeState);
        newChildren.push(currentTrace);
      }
      currentTrace.attachTool(child);
      adoptedRawChild = true;
      continue;
    }
    newChildren.push(child);
  }

  if (adoptedRawChild) {
    mode.chatContainer.children = newChildren;
    mode.chatContainer.invalidate();
  }

  for (const comp of dirtyComponents) {
    if (!comp) {
      continue;
    }
    const trace = state.componentToTrace.get(comp);
    if (trace) {
      trace.markDirty();
    }
  }
  if (adoptedRawChild && currentTrace) {
    currentTrace.markDirty();
  }

  const traces = adoptedRawChild ? newChildren : mode.chatContainer.children;
  if (forceAll) {
    for (const child of traces) {
      if (isTraceComponent(child)) {
        child.clearManualState();
      }
    }
  }

  let rebuilt = false;
  for (const child of traces) {
    if (isTraceComponent(child)) {
      if (child.sync(mode, forceAll)) {
        rebuilt = true;
      }
    }
  }

  if (rebuilt) {
    mode.ui?.requestRender?.();
  }
}

function getTraces(mode: any = state.latestMode): any[] {
  const children = mode?.chatContainer?.children;
  if (!Array.isArray(children)) {
    return [];
  }
  return children.filter(isTraceComponent);
}

function findItemByIndex(
  index: number,
  mode: any = state.latestMode,
): { trace: any; item: any } | undefined {
  for (const trace of getTraces(mode)) {
    for (const item of trace.allItems()) {
      if (item.index === index) {
        return { trace, item };
      }
    }
  }
  return undefined;
}

function toggleToolByIndex(index: number, ctx?: any): boolean {
  const mode = state.latestMode;
  const uiCtx = ctx ?? state.uiContext;
  if (!mode) {
    uiCtx?.ui?.notify?.("No active Pi session", "warning");
    return false;
  }
  const found = findItemByIndex(index, mode);
  if (!found) {
    uiCtx?.ui?.notify?.(`No item #${index}`, "warning");
    return false;
  }
  found.trace.toggleItem(found.item);
  mode.showStatus?.(
    `Item #${index} ${found.item.expanded ? "expanded" : "collapsed"}`,
  );
  return true;
}

function updatePendingStatus(): void {
  const ctx = state.uiContext;
  if (!ctx?.ui?.setStatus) {
    return;
  }
  if (state.pendingToolNumber === undefined) {
    ctx.ui.setStatus("trace-tool", undefined);
    return;
  }
  const current = state.pendingToolNumber || "_";
  ctx.ui.setStatus(
    "trace-tool",
    `Item #${current} (Enter toggles, Esc cancels)`,
  );
}

function cancelPendingToolNumber(): void {
  state.pendingToolNumber = undefined;
  updatePendingStatus();
}

function handleTerminalInput(data: string): { consume: true } | undefined {
  // Terminal input listeners run before Pi's key-release filter; ignore releases
  // so Kitty-protocol Ctrl+T release events do not immediately dismiss the prompt.
  if (isKeyRelease(data)) {
    return { consume: true };
  }
  if (state.pendingToolNumber === undefined) {
    if (matchesKey(data, "ctrl+t")) {
      state.pendingToolNumber = "";
      updatePendingStatus();
      return { consume: true };
    }
    return undefined;
  }
  if (
    matchesKey(data, "escape") ||
    matchesKey(data, "ctrl+c") ||
    matchesKey(data, "ctrl+t")
  ) {
    cancelPendingToolNumber();
    return { consume: true };
  }
  if (matchesKey(data, "enter") || matchesKey(data, "return")) {
    const text = state.pendingToolNumber;
    cancelPendingToolNumber();
    if (text) {
      const index = Number.parseInt(text, 10);
      if (Number.isFinite(index) && index > 0) {
        toggleToolByIndex(index);
      }
    }
    return { consume: true };
  }
  if (matchesKey(data, "backspace")) {
    state.pendingToolNumber = state.pendingToolNumber.slice(0, -1);
    updatePendingStatus();
    return { consume: true };
  }
  if (/^\d+$/.test(data)) {
    state.pendingToolNumber += data;
    updatePendingStatus();
    return { consume: true };
  }
  return { consume: true };
}

function installPatches(): void {
  if (state.patched) {
    return;
  }
  state.patched = true;

  const proto = InteractiveMode.prototype as any;

  const originalHandleEvent = proto.handleEvent;
  proto.handleEvent = async function (event: any) {
    const previousStreamingComponent = this.streamingComponent;
    let trackedToolComponent: any;
    if (
      typeof event?.type === "string" &&
      event.type.startsWith("tool_execution")
    ) {
      trackedToolComponent = this.pendingTools?.get?.(event.toolCallId);
    }

    const result = await originalHandleEvent.call(this, event);

    const dirtyComponents: any[] = [];
    if (previousStreamingComponent) {
      dirtyComponents.push(previousStreamingComponent);
    }
    if (
      this.streamingComponent &&
      this.streamingComponent !== previousStreamingComponent
    ) {
      dirtyComponents.push(this.streamingComponent);
    }
    if (trackedToolComponent) {
      dirtyComponents.push(trackedToolComponent);
    }
    if (
      typeof event?.type === "string" &&
      event.type.startsWith("tool_execution")
    ) {
      const currentToolComponent = this.pendingTools?.get?.(event.toolCallId);
      if (
        currentToolComponent &&
        currentToolComponent !== trackedToolComponent
      ) {
        dirtyComponents.push(currentToolComponent);
      }
    }

    organize(this, dirtyComponents);
    return result;
  };

  const originalRenderSessionEntries = proto.renderSessionEntries;
  proto.renderSessionEntries = function (entries: any, options: any) {
    const result = originalRenderSessionEntries.call(this, entries, options);
    organize(this);
    return result;
  };

  const originalRenderSessionItems = proto.renderSessionItems;
  proto.renderSessionItems = function (
    items: any,
    messageMeta: any,
    options: any,
  ) {
    const result = originalRenderSessionItems.call(
      this,
      items,
      messageMeta,
      options,
    );
    organize(this);
    return result;
  };

  const originalUpdateThinkingBlockVisibility =
    proto.updateThinkingBlockVisibility;
  proto.updateThinkingBlockVisibility = function () {
    const result = originalUpdateThinkingBlockVisibility.call(this);
    organize(this, [], true);
    this.ui?.requestRender?.();
    return result;
  };

  const originalToggleToolOutputExpansion = proto.toggleToolOutputExpansion;
  proto.toggleToolOutputExpansion = function () {
    const traces = getTraces(this);
    if (traces.length === 0) {
      return originalToggleToolOutputExpansion.call(this);
    }
    const expand = traces.some((trace) => !trace.expanded);
    // Keep the built-in flag opposite so setToolsExpanded() does not early-return.
    this.toolOutputExpanded = !expand;
    this.setToolsExpanded(expand);
    this.showStatus?.(`Trace: ${expand ? "expanded" : "collapsed"}`);
  };
}

export default function (pi: any): void {
  installPatches();

  pi.on("session_start", async (_event: any, ctx: any) => {
    state.uiContext = ctx;
    state.theme = ctx?.ui?.theme ?? state.theme;
    if (state.unsubscribeInput) {
      try {
        state.unsubscribeInput();
      } catch {
        // ignore stale subscription
      }
      state.unsubscribeInput = undefined;
    }
    if (ctx?.hasUI && ctx.ui?.onTerminalInput) {
      state.unsubscribeInput = ctx.ui.onTerminalInput(handleTerminalInput);
    }
  });

  pi.on("session_shutdown", async () => {
    if (state.unsubscribeInput) {
      try {
        state.unsubscribeInput();
      } catch {
        // ignore stale subscription
      }
      state.unsubscribeInput = undefined;
    }
    state.pendingToolNumber = undefined;
  });

  pi.registerCommand("tool", {
    description:
      "Toggle full output for a thinking/tool item by index (usage: /tool <index>)",
    handler: async (args: string, ctx: any) => {
      state.uiContext = ctx;
      const trimmed = String(args ?? "").trim();
      if (!trimmed) {
        const entries: string[] = [];
        for (const trace of getTraces()) {
          for (const item of trace.allItems()) {
            if (item.index === undefined) continue;
            if (item.kind === "think") {
              entries.push(
                `#${item.index} Think - ${firstLinePreview(item.text)}`,
              );
            } else {
              const name = item.name || "tool";
              entries.push(
                `#${item.index} ${name} - ${toolPreview(name, item.component?.args ?? item.args)}`,
              );
            }
          }
        }
        entries.sort(
          (a, b) =>
            Number(a.slice(1).split(" ")[0]) - Number(b.slice(1).split(" ")[0]),
        );
        ctx.ui.notify(
          entries.length > 0 ? entries.join("\n") : "No items yet",
          "info",
        );
        return;
      }
      const index = Number.parseInt(trimmed, 10);
      if (!Number.isFinite(index) || index <= 0) {
        ctx.ui.notify("Usage: /tool <index>", "warning");
        return;
      }
      toggleToolByIndex(index, ctx);
    },
  });
}

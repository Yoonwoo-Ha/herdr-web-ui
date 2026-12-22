import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import type { ConversationResponse } from "../../../../packages/protocol/protocol.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { MachineSessionRegistry } from "../lib/machineSession.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import { messageQueues } from "../lib/messageQueue.ts";
import { actUntil, openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { SocketListeners } from "../lib/socketListeners.fixture.ts";
import { PaneTerminal, type PaneTerminalProps } from "./PaneTerminal.tsx";
import { PendingMessages } from "./PendingMessages.tsx";

class LiveSocket extends SocketListeners {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: LiveSocket[] = [];
  readyState = LiveSocket.CONNECTING;
  constructor(readonly url: string) { super(); LiveSocket.all.push(this); }
  send(): void {}
  close(): void { this.readyState = LiveSocket.CLOSED; }
  emit(type: string, event: unknown): void { for (const listener of this.listeners.get(type) ?? []) listener(event); }
}

const COLORS = { background: "#000000", foreground: "#ffffff", cursor: "#ffffff", selectionBackground: "#333333" };
const CONVERSATION: ConversationResponse = {
  pane_id: "p1", source: "agy-transcript", history_id: "h1", cursor: null, activity: "idle",
  turns: [{ role: "user", ts: null, parts: [{ kind: "text", text: "the prompt" }] }, { role: "assistant", ts: null, parts: [{ kind: "text", text: "the answer" }] }],
} as unknown as ConversationResponse;
const LINE = "This PC can't send to the selected conversation. Your draft stayed here. Use the terminal.";

describe("the chat of a conversation its PC can only read", () => {
  let page: Page;
  let sessions: MachineSessionRegistry;
  let fetched: ReturnType<typeof spyOn>;
  let targets: string[] = [];

  beforeEach(() => {
    LiveSocket.all = [];
    targets = [];
    page = openPage();
    sessions = new MachineSessionRegistry();
    const raf = () => 1, caf = () => {};
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: raf });
    Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: caf });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
    page.setGlobals({
      // happy-dom cannot parse CSS.escape() output inside ChatView's row selectors
      CSS: { escape: (key: string) => key.replaceAll('"', "'") }, WebSocket: LiveSocket, requestAnimationFrame: raf, cancelAnimationFrame: caf,
      localStorage: page.window.localStorage, sessionStorage: page.window.sessionStorage,
      HTMLElement: page.window.HTMLElement, HTMLDivElement: page.window.HTMLDivElement, HTMLInputElement: page.window.HTMLInputElement, HTMLTextAreaElement: page.window.HTMLTextAreaElement,
      MutationObserver: page.window.MutationObserver, ResizeObserver: page.window.ResizeObserver, Element: page.window.Element, Node: page.window.Node,
      Event: page.window.Event, CustomEvent: page.window.CustomEvent, KeyboardEvent: page.window.KeyboardEvent, MouseEvent: page.window.MouseEvent, PointerEvent: page.window.PointerEvent,
      dispatchEvent: page.window.dispatchEvent.bind(page.window), addEventListener: page.window.addEventListener.bind(page.window), removeEventListener: page.window.removeEventListener.bind(page.window),
    });
    const realFetch = globalThis.fetch;
    fetched = spyOn(globalThis, "fetch").mockImplementation(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("file:")) return realFetch(input, init);
      if (url.includes("pane/model")) return Promise.resolve(new Response(JSON.stringify({ error: { code: "model_unsupported", message: "no" } }), { status: 404, headers: { "content-type": "application/json" } }));
      let body: unknown = { commands: [], prompt: null };
      if (url.includes("session/passive")) {
        targets.push(url);
        const refusal = { code: "platform_unsupported", message: "why" };
        body = { snapshot: { panes: [{ pane_id: "p1", agent: "agy" }, { pane_id: "p2", agent: "codex" }] }, targets: {}, refusals: url.includes("windows") ? { p1: refusal, p2: refusal } : {} };
      } else if (url.includes("conversation")) body = CONVERSATION;
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
    }) as typeof fetch);
  });

  afterEach(async () => {
    await page.render(null);
    sessions.closeAll();
    await page.close();
    fetched.mockRestore();
  });

  const count = (selector: string) => page.container.querySelectorAll(selector).length;
  const draw = async (machineId: string, props: Partial<PaneTerminalProps> = {}) => {
    await page.render(<SettingsProvider><MachineContext.Provider value={machineId}><MachineSessionsProvider machineIds={[machineId]} sessions={sessions}>
      <div className="terminal-host"><PaneTerminal paneId="p1" terminalId="p1:term" agent="agy" agentStatus="idle" view="chat" active terminalFontSize={13} terminalWheelSpeed={1}
        terminalFontFamily="monospace" colors={COLORS} cwd="/work" {...props} /></div>
    </MachineSessionsProvider></MachineContext.Provider></SettingsProvider>);
    const socket = LiveSocket.all[0]!;
    if (socket.readyState !== LiveSocket.OPEN) await act(async () => {
      socket.readyState = LiveSocket.OPEN;
      socket.emit("open", {});
      socket.emit("message", { data: JSON.stringify({ type: "features", features: ["input-ready"] }) });
      socket.emit("message", { data: JSON.stringify({ type: "input-ready", pane_id: "p1" }) });
    });
    // the virtual list has no height here and makes no rows: its source says that the conversation is there
    if (props.view !== "terminal") await actUntil(() => count('.chat-view[data-conversation-source="agy-transcript"]') === 1, "the conversation is shown");
    for (let turn = 0; turn < 20; turn++) await act(async () => { await Promise.resolve(); });
  };
  const buttons = () => [...page.container.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") ?? button.textContent ?? "");

  it("has one line and Open Terminal where its composer would be, and nothing that sends", async () => {
    messageQueues.add(paneStorageId("windows-1", "p1"), "held before");
    let opened = 0;
    await draw("windows-1", { onOpenTerminal: () => { opened++; } });
    expect(targets).toEqual(["/api/machines/windows-1/session/passive?targets=1"]);
    expect(count(".composer-text") + count(".composer-surface") + count(".composer-model-switch") + count(".composer-action") + count(".composer-greeting") + count("input[type=file]")).toBe(0);
    expect([...page.container.querySelectorAll(".composer.is-read-only .composer-notice-text")].map((node) => node.textContent)).toEqual([LINE]);
    // its row goes only with the pane's own Discard: what was held can be read, not edited or sent
    expect(page.one<HTMLTextAreaElement>(".composer-queue-text").readOnly).toBe(true);
    expect(page.one(".composer-queue-caption").textContent).toBe("1 message");
    expect(buttons().filter((label) => /send|attach|model|dictat|comment|quote/i.test(label))).toEqual([]);
    const open = [...page.container.querySelectorAll<HTMLButtonElement>(".composer.is-read-only button")];
    expect(open.map((button) => button.textContent)).toEqual(["Open Terminal"]);
    await act(async () => { open[0]!.click(); });
    expect(opened).toBe(1);
  });

  it("keeps the composer on a PC that refuses nothing, and for another agent on one that does", async () => {
    await draw("linux-1");
    expect(targets).toHaveLength(1);
    expect([count(".composer-text"), count(".is-read-only")]).toEqual([1, 0]);
    await page.render(null);
    LiveSocket.all = [];
    targets = [];
    await draw("windows-2", { paneId: "p2", terminalId: "p2:term", agent: "codex" });
    expect(targets).toEqual([]);
    expect([count(".composer-text"), count(".is-read-only")]).toEqual([1, 0]);
  });

  it("gives the composer back when another agent runs in the pane, and leaves the terminal lens alone", async () => {
    await draw("windows-3");
    expect([count(".composer-text"), count(".is-read-only")]).toEqual([0, 1]);
    await draw("windows-3", { agent: "claude" });
    expect([count(".composer-text"), count(".is-read-only")]).toEqual([1, 0]);
    await draw("windows-3", { view: "terminal" });
    expect([count(".composer-text"), count(".is-read-only")]).toEqual([0, 0]);
  });

  it("lets a message that waits be copied and discarded, never sent or taken back to a composer", async () => {
    const row = { id: "m1", request_id: 1, text: "waiting", state: "held" as const, created_at: "2026-12-22T00:00:00Z", serverOwned: true };
    const props = { messages: [row], connected: true, blocked: false, unsaved: false, isBusy: () => false, onSendNow: async () => {}, onEdit: async () => {}, onDiscard: async () => {} };
    const draws = async (readOnly: boolean) => {
      await page.render(createElement(SettingsProvider, { children: createElement(PendingMessages, { ...props, readOnly }) }));
      return [[...page.container.querySelectorAll("button")].map((button) => button.title), page.container.querySelectorAll('[role="status"]').length];
    };
    expect(await draws(false)).toEqual([["Send now", "Edit queued message", "Discard"], 1]);
    expect(await draws(true)).toEqual([["Copy message", "Discard"], 0]);
  });
});

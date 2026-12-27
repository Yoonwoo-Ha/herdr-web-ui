import { SocketListeners } from "../lib/socketListeners.fixture.ts";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { OUTPUT_STALLED_CLOSE_CODE } from "../../../../packages/protocol/terminal-flow.ts";
import * as api from "../lib/api.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { sessionBinding } from "../../../../packages/protocol/live-session.ts";
import { observePaneSessions } from "../lib/liveSessions.ts";
import { MachineSessionRegistry } from "../lib/machineSession.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { keptOpenFailure } from "../lib/relay/keptPcFacts.ts";
import { indexedDeviceStore } from "../../../../next/bridge/lib/relay/device.ts";
import { getTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import { PagePcs } from "./PagePcs.tsx";
import { PaneCanvas } from "./PaneCanvas.tsx";
import { PaneTerminal } from "./PaneTerminal.tsx";

class FakeSocket extends SocketListeners {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  readonly sent: { type: string; [key: string]: unknown }[] = [];
  constructor(readonly url: string) { super(); FakeSocket.all.push(this); }
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { this.readyState = FakeSocket.CLOSED; }
  open(): void {
    this.readyState = FakeSocket.OPEN;
    for (const listener of this.listeners.get("open") ?? []) listener({});
  }
  receive(message: unknown): void {
    const data = JSON.stringify(message);
    for (const listener of this.listeners.get("message") ?? []) listener({ data });
  }
  drop(code: number): void {
    this.readyState = FakeSocket.CLOSED;
    for (const listener of this.listeners.get("close") ?? []) listener({ code });
  }
}

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const COLORS = { background: "#000000", foreground: "#ffffff", cursor: "#ffffff", selectionBackground: "#333333" };

const makePane = (id: string, tabId: string, focused = false): HerdrPane =>
  ({ pane_id: id, workspace_id: "w1", tab_id: tabId, terminal_id: `${id}:term`, revision: 1, focused, agent_status: "idle", label: id }) as HerdrPane;

const twoTabsSnapshot: SessionSnapshot = {
  protocol: 22, version: "test", agents: [],
  workspaces: [{ workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 2, pane_count: 2, focused: true, agent_status: "idle", worktree: null }],
  tabs: [
    { tab_id: "t1", workspace_id: "w1", label: "tab-1", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
    { tab_id: "t2", workspace_id: "w1", label: "tab-2", number: 2, pane_count: 1, focused: false, agent_status: "idle" },
  ],
  panes: [makePane("p1", "t1", true), makePane("p2", "t2")],
  layouts: [
    {
      tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 100, height: 40 },
      panes: [{ pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 100, height: 40 } }],
      splits: [],
    },
    {
      tab_id: "t2", workspace_id: "w1", focused_pane_id: "p2", zoomed: false, area: { x: 0, y: 0, width: 100, height: 40 },
      panes: [{ pane_id: "p2", focused: true, rect: { x: 0, y: 0, width: 100, height: 40 } }],
      splits: [],
    },
  ],
};

const splitSnapshot = (zoomed: boolean, focusedPaneId = "p1"): SessionSnapshot => ({
  protocol: 22, version: "test", agents: [],
  workspaces: [{ workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 2, focused: true, agent_status: "idle", worktree: null }],
  tabs: [{ tab_id: "t1", workspace_id: "w1", label: "split", number: 1, pane_count: 2, focused: true, agent_status: "idle" }],
  panes: [makePane("p1", "t1", focusedPaneId === "p1"), makePane("p2", "t1", focusedPaneId === "p2")],
  layouts: [{
    tab_id: "t1", workspace_id: "w1", focused_pane_id: focusedPaneId, zoomed, area: { x: 0, y: 0, width: 100, height: 40 },
    panes: [
      { pane_id: "p1", focused: focusedPaneId === "p1", rect: { x: 0, y: 0, width: 50, height: 40 } },
      { pane_id: "p2", focused: focusedPaneId === "p2", rect: { x: 50, y: 0, width: 50, height: 40 } },
    ],
    splits: [{ id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 40 } }],
  }],
});

describe("PaneTerminal output overload banner visibility (#5298)", () => {
  let page: Page;
  let sessions: MachineSessionRegistry;
  let fetchSpy: ReturnType<typeof spyOn> | null = null;
  let readPrompt: (() => Promise<Response>) | undefined;

  beforeEach(() => {
    FakeSocket.all = [];
    readPrompt = undefined;
    page = openPage();
    sessions = new MachineSessionRegistry();
    const raf = () => 1;
    const caf = () => {};
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: raf });
    Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: caf });
    Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
    page.setGlobals({
      WebSocket: FakeSocket,
      requestAnimationFrame: raf,
      cancelAnimationFrame: caf,
      localStorage: page.window.localStorage,
      sessionStorage: page.window.sessionStorage,
      HTMLElement: page.window.HTMLElement,
      HTMLDivElement: page.window.HTMLDivElement,
      MutationObserver: page.window.MutationObserver,
      HTMLInputElement: page.window.HTMLInputElement,
      HTMLTextAreaElement: page.window.HTMLTextAreaElement,
      Element: page.window.Element,
      Node: page.window.Node,
      Event: page.window.Event,
      dispatchEvent: page.window.dispatchEvent.bind(page.window),
      addEventListener: page.window.addEventListener.bind(page.window),
      removeEventListener: page.window.removeEventListener.bind(page.window),
      CustomEvent: page.window.CustomEvent,
      KeyboardEvent: page.window.KeyboardEvent,
      MouseEvent: page.window.MouseEvent,
      PointerEvent: page.window.PointerEvent,
      ResizeObserver: page.window.ResizeObserver,
    });
    const realFetch = globalThis.fetch;
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("file:")) return realFetch(input, init);
      if (url.includes("pane/prompt?") && readPrompt) return readPrompt();
      if (url.includes("pane/conversation?")) return Promise.resolve(Response.json({ source: "scrollback", turns: [], unavailable: "not_found" }));
      if (url.includes("pane/model?")) return Promise.resolve(Response.json({ error: { code: "no_model_control" } }, { status: 404 }));
      return Promise.resolve(new Response(JSON.stringify({ commands: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    }) as typeof fetch);
  });

  afterEach(async () => {
    await page.render(null);
    sessions.closeAll();
    await page.close();
    fetchSpy?.mockRestore();
    fetchSpy = null;
  });

  const draw = async (snapshot: SessionSnapshot, selectedPaneId: string, hosted?: { machine: Machine; lost?: boolean }) => {
    const selected = snapshot.panes.find((item) => item.pane_id === selectedPaneId) ?? null;
    const canvas = <PaneCanvas snapshot={snapshot} pane={selected} selectedPaneId={selectedPaneId}
      onSelect={() => {}} onChanged={() => {}} onNewTab={() => {}} onNewTerminal={async () => {}} onMoveToWorkspace={async () => {}}
      renderPane={(item, active, split) => <PaneTerminal paneId={item?.pane_id ?? null} terminalId={item?.terminal_id ?? null}
        title={item?.label ?? null} view="terminal" active={active} split={split} terminalFontSize={13}
        terminalWheelSpeed={1} terminalFontFamily="monospace" colors={COLORS} />} />;
    await page.render(
      <SettingsProvider>
        <AppLayoutContext.Provider value={TUI}>
          <MachineSessionsProvider machineIds={["local"]} sessions={sessions}>
            {hosted ? <PagePcs shown={false} machines={[hosted.machine]} carrierLost={hosted.lost === true} terminal={sessions.get("local").socket}>{canvas}</PagePcs> : canvas}
          </MachineSessionsProvider>
        </AppLayoutContext.Provider>
      </SettingsProvider>,
    );
    await act(async () => { await Promise.resolve(); });
  };

  const banners = () => [...page.container.querySelectorAll(".terminal-banner-output-error")];
  const bannerPanes = () => banners().map((node) => node.closest<HTMLElement>(".pane-frame")?.dataset["layoutPane"]);

  it.each(["live", "closed"] as const)("retries a timed-out opening snapshot in the PC's terminal with a %s carrier", async (carrier) => {
    const id = "a".repeat(32);
    page.window.history.replaceState({}, "", `/s/${id}/`);
    document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
    const machine: Machine = { id: "local", kind: "local", name: "Desk", state: "connected", enabled: true, error: null, snapshot: twoTabsSnapshot };
    const before = getTransport();
    const list = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
    let checks = 0, carrierOpens = 0, recovered = false, lost = false;
    setTransport({ ...before, kind: "relay", get route() { return lost ? undefined : "relay" as const; },
      get unreached() { return lost ? "pc" as const : undefined; }, reconnectNow: () => { carrierOpens++; }, fetch: async (url) => {
      if (String(url).endsWith("/session")) {
        checks++;
        return recovered ? Response.json({ snapshot: twoTabsSnapshot }) : new Response(null, { status: 504 });
      }
      return Response.json({});
    } });
    try {
      await draw(twoTabsSnapshot, "p1", { machine });
      const socket = FakeSocket.all[0]!;
      await act(async () => {
        socket.open();
        socket.receive({ type: "features", features: ["input-ready"] });
        socket.receive({ type: "error", code: "timeout", message: "herdr session.snapshot timed out after 10000ms" });
      });
      const retry = () => [...page.container.querySelectorAll<HTMLButtonElement>(".terminal-stack button")].find(b => b.textContent === "Check again");
      expect(retry()).toBeDefined();
      expect(keptOpenFailure(id)).toBe("pc-unresponsive");
      if (carrier === "closed") {
        lost = true;
        await act(async () => socket.drop(1006));
        await draw(twoTabsSnapshot, "p1", { machine, lost });
        await act(async () => retry()!.click());
        expect([checks, carrierOpens]).toEqual([0, 1]);
        return;
      }
      await act(async () => retry()!.click());
      expect([checks, FakeSocket.all.length, carrierOpens]).toEqual([1, 1, 0]);
      recovered = true;
      await act(async () => retry()!.click());
      expect([checks, FakeSocket.all.length, carrierOpens]).toEqual([2, 2, 0]);
      const next = FakeSocket.all[1]!;
      await act(async () => {
        next.open();
        next.receive({ type: "snapshot", snapshot: twoTabsSnapshot, features: ["input-ready"] });
        next.receive({ type: "input-ready", pane_id: "p1" });
      });
      expect(next.sent).toContainEqual(expect.objectContaining({ type: "attach", pane_id: "p1" }));
      expect(retry()).toBeUndefined();
      expect(keptOpenFailure(id)).toBeUndefined();
    } finally { await page.render(null); setTransport(before); list.mockRestore(); }
  });

  const renderCodex = (target: string | null, status: "idle" | "working" | "blocked" = "blocked", view: "chat" | "terminal" = "chat") => page.render(
    <SettingsProvider><MachineSessionsProvider machineIds={["local"]} sessions={sessions}>
      <PaneTerminal paneId="p1" terminalId="p1:term" agent="codex" agentStatus={status} view={view} active codexTarget={target}
        terminalFontSize={13} terminalWheelSpeed={1} terminalFontFamily="monospace" colors={COLORS} />
    </MachineSessionsProvider></SettingsProvider>,
  );

  it("submits the selected Codex conversation and keeps the draft after a refusal without typing it", async () => {
    const item = { ...twoTabsSnapshot.panes[0]!, agent: "codex", agent_session: { agent: "codex", kind: "id", source: "ovis:codex", value: "thread", selection: "first" } };
    const snapshot = { ...twoTabsSnapshot, panes: [item], herdr_lifetime: "runtime" };
    observePaneSessions([{ id: "local", snapshot }]);
    readPrompt = async () => Response.json({ prompt: null });
    try {
      const target = sessionBinding(item, snapshot.herdr_lifetime);
      await renderCodex(target, "idle");
      const socket = FakeSocket.all[0]!;
      await act(async () => {
        socket.open();
        socket.receive({ type: "snapshot", snapshot, features: ["input-ready", "submit", "agent-only", "session-target"] });
        socket.receive({ type: "input-ready", pane_id: "p1" });
      });
      const box = page.one<HTMLTextAreaElement>("textarea.composer-text");
      await page.type(box, "check the tests");
      await act(async () => page.one<HTMLButtonElement>(".composer-send").click());
      const messages = () => socket.sent.filter(({ type }) => type === "submit" || type === "input" || type === "keys");
      expect(messages()).toMatchObject([{ type: "submit", text: "check the tests", agent_only: true, expected_target: target, command_key: expect.any(String) }]);
      await act(async () => socket.receive({ type: "submit-result", id: messages()[0]!.id, pane_id: "p1", ok: false, code: "pending_target_changed", message: "changed" }));
      expect(messages()).toHaveLength(1);
      expect(box.value).toBe("check the tests");
      const other = { ...item, agent_session: { ...item.agent_session, value: "other", selection: "second" } };
      const second = sessionBinding(other, snapshot.herdr_lifetime);
      observePaneSessions([{ id: "local", snapshot: { ...snapshot, panes: [other] } }]);
      await renderCodex(second, "idle");
      expect(page.one("textarea.composer-text")).toBe(box);
      const enter = () => act(async () => {
        box.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, keyCode: 13 }) as unknown as Event);
      });
      await enter();
      expect(messages()).toHaveLength(1);
      expect(box.value).toBe("check the tests");
      expect(page.one(".composer-note-text").textContent).toContain("edit");
      await page.type(box, "check the other tests");
      await enter();
      expect(messages()).toHaveLength(2);
      expect(messages()[1]).toMatchObject({ type: "submit", text: "check the other tests", expected_target: second });
      expect(messages()[1]!.command_key).not.toBe(messages()[0]!.command_key);
      await act(async () => socket.receive({ type: "submit-result", id: messages()[1]!.id, pane_id: "p1", ok: true }));
      expect(box.value).toBe("");
    } finally { observePaneSessions([{ id: "local", snapshot: { panes: [] } }]); }
  });

  it("withdraws the old recap and next step until the selected session has a fresh recap", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let frame = 0;
    page.setGlobals({
      requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++frame, callback); return frame; },
      cancelAnimationFrame: (id: number) => frames.delete(id),
    });
    readPrompt = async () => Response.json({ prompt: null });
    await renderCodex("first", "idle");
    const socket = FakeSocket.all[0]!;
    await act(async () => {
      socket.open();
      socket.receive({ type: "snapshot", snapshot: twoTabsSnapshot, features: ["input-ready", "conversation-watch"] });
      socket.receive({ type: "input-ready", pane_id: "p1" });
    });
    let offset = 0;
    const send = socket.send.bind(socket);
    const write = async (data: string) => {
      const parsed = Promise.withResolvers<void>();
      socket.send = (message) => {
        send(message);
        if (socket.sent.at(-1)?.type === "pty-ack") parsed.resolve();
      };
      await act(async () => {
        offset += new TextEncoder().encode(data).length;
        socket.receive({ type: "pty-data", pane_id: "p1", data, flow: { stream_id: "s", offset } });
        await parsed.promise;
      });
      await act(async () => {
        const due = [...frames.values()];
        frames.clear();
        for (const run of due) run(performance.now());
      });
    };
    const screen = (summary: string, next: string) =>
      `\x1b[2J\x1b[H  ↳ Recap: ${summary}\r\n           Next: ${next}\r\n\r\n› Ask Codex\r\n\r\n  GPT-6 · demo`;
    const recap = () => [...page.container.querySelectorAll(".chat-agent-recap dd")].map(node => node.textContent);
    await write(screen("First recap", "First task"));
    expect(recap()).toEqual(["First recap", "First task"]);
    expect([...page.container.querySelectorAll(".chat-agent-recap dt")].map(node => node.textContent)).toEqual(["Codex recap", "Next step"]);
    await renderCodex("first", "working");
    expect(recap()).toEqual([]);
    await renderCodex("first", "idle");
    expect(recap()).toEqual(["First recap", "First task"]);
    await renderCodex("second", "idle");
    expect(recap()).toEqual([]);
    await write("\x1b[6;1H\x1b[2K  esc cancel");
    await write("\x1b[6;1H\x1b[2K  GPT-6 · demo");
    expect(recap()).toEqual([]);
    await renderCodex("second", "idle", "terminal");
    await renderCodex("second", "idle");
    expect(recap()).toEqual([]);
    await write("\x1b[1;1H\x1b[2K  ↳ Recap: Second recap");
    expect(recap()).toEqual(["Second recap"]);
    await write("\x1b[2;1H\x1b[2K           Next: Second task");
    expect(recap()).toEqual(["Second recap", "Second task"]);

    await renderCodex("third", "idle");
    expect(recap()).toEqual([]);
    await write("\x1b[2J\x1b[H› Ask Codex");
    await write(screen("Second recap", "Third task"));
    expect(recap()).toEqual(["Second recap", "Third task"]);

    await renderCodex("third", "idle", "terminal");
    await write(screen("Terminal only", "Old task"));
    await renderCodex("fourth", "idle", "terminal");
    await renderCodex("fourth", "idle");
    expect(recap()).toEqual([]);
    await write("\x1b[2;1H\x1b[2K           Next: Fourth task");
    expect(recap()).toEqual([]);
    await write("\x1b[1;1H\x1b[2K  ↳ Recap: Fourth recap");
    expect(recap()).toEqual(["Fourth recap", "Fourth task"]);
  });

  it("withdraws the old Codex approval on a selection change without detaching the terminal", async () => {
    const first = {
      id: "approval", agent: "codex", kind: "approval", title: "Approve this request?", question: "Approve this request?", body: "request from first selection",
      options: [{ label: "Yes", description: null }, { label: "No", description: null }], multi_select: false, custom_option_index: null,
    };
    readPrompt = async () => Response.json({ prompt: first });
    const next = Promise.withResolvers<Response>();
    await renderCodex("first");
    const socket = FakeSocket.all[0]!;
    await act(async () => {
      socket.open();
      socket.receive({ type: "snapshot", snapshot: twoTabsSnapshot, features: ["input-ready", "conversation-watch"] });
      socket.receive({ type: "input-ready", pane_id: "p1" });
    });
    expect(page.one(".prompt-card").textContent).toContain("Approve this request?");
    const attachments = () => socket.sent.filter(({ type }) => type === "attach" || type === "detach");
    const attached = attachments();
    expect(attached).toContainEqual(expect.objectContaining({ type: "attach", pane_id: "p1" }));
    readPrompt = () => next.promise;
    await renderCodex("resumed");
    expect(page.container.querySelectorAll(".prompt-card")).toHaveLength(0);
    readPrompt = async () => Response.json({ prompt: null });
    await renderCodex(null);
    await act(async () => next.resolve(Response.json({ prompt: first })));
    expect(page.container.querySelectorAll(".prompt-card")).toHaveLength(0);
    expect(FakeSocket.all).toHaveLength(1);
    expect(attachments()).toEqual(attached);
  });

  it("refuses file drops after pending output finishes on an ended pane", async () => {
    await draw(twoTabsSnapshot, "p1");
    const socket = FakeSocket.all[0]!;
    await act(async () => {
      socket.open();
      socket.receive({ type: "snapshot", snapshot: twoTabsSnapshot, features: ["input-ready"] });
      socket.receive({ type: "input-ready", pane_id: "p1" });
    });
    const field = () => page.one<HTMLTextAreaElement>(".xterm-helper-textarea");
    const dropFile = () => {
      const drop = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(drop, "dataTransfer", { value: { files: [new File(["test"], "file.txt")] } });
      page.one(".pane-terminal").dispatchEvent(drop);
    };
    const parsed = Promise.withResolvers<void>();
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      send(data);
      if (socket.sent.at(-1)?.type === "pty-ack") parsed.resolve();
    };
    const upload = spyOn(api, "uploadPaneImage").mockResolvedValue("/tmp/file.txt");
    try {
      await act(async () => {
        socket.receive({ type: "pty-data", pane_id: "p1", data: "bye", flow: { stream_id: "s", offset: 3 } });
        socket.receive({ type: "pty-exit", pane_id: "p1", code: 0 });
        await parsed.promise;
        dropFile();
      });
      expect(upload).not.toHaveBeenCalled();
      expect(field().readOnly).toBe(true);

      const panes = twoTabsSnapshot.panes.map(pane => ({ ...pane, terminal_id: "replacement" }));
      await draw({ ...twoTabsSnapshot, panes }, "p1");
      await act(async () => {
        socket.receive({ type: "input-ready", pane_id: "p1" });
        dropFile();
      });
      expect(field().readOnly).toBe(false);
      expect(upload).toHaveBeenCalledTimes(1);
    } finally {
      upload.mockRestore();
    }
  });

  it("clears a failed screen only when the reattached pane is ready", async () => {
    await draw(twoTabsSnapshot, "p1");
    const first = FakeSocket.all[0]!;
    await act(async () => {
      first.open();
      first.receive({ type: "snapshot", snapshot: twoTabsSnapshot, features: ["input-ready"] });
      first.receive({ type: "input-ready", pane_id: "p1", ready: false });
      first.receive({ type: "error", pane_id: "p1", code: "terminal_screen_unavailable", message: "failed" });
    });
    expect(bannerPanes()).toEqual(["p1"]);

    await act(async () => {
      first.drop(1006);
      sessions.get("local").socket.wake();
    });
    const next = FakeSocket.all.at(-1)!;
    await act(async () => {
      next.open();
      next.receive({ type: "snapshot", snapshot: twoTabsSnapshot, features: ["input-ready"] });
      first.receive({ type: "input-ready", pane_id: "p1" });
      next.receive({ type: "input-ready", pane_id: "p2" });
      next.receive({ type: "input-ready", pane_id: "p1", ready: false });
      next.receive({ type: "pty-data", pane_id: "p1", data: "new screen", replay: true });
    });
    expect(next.sent).toContainEqual(expect.objectContaining({ type: "attach", pane_id: "p1" }));
    expect(bannerPanes()).toEqual(["p1"]);
    await act(async () => next.receive({ type: "input-ready", pane_id: "p1" }));
    expect(bannerPanes()).toEqual([]);
    expect(page.container.textContent).not.toContain("Terminal ended");
  });

  it("hides the overload banner on cached off-tab panes and shows it immediately when switching back", async () => {
    await draw(twoTabsSnapshot, "p1");
    expect(FakeSocket.all.length).toBe(1);
    const firstSocket = FakeSocket.all[0]!;
    await act(async () => {
      firstSocket.open();
      firstSocket.receive({ type: "snapshot", snapshot: twoTabsSnapshot });
    });

    // Switch to p2 so p1 stays mounted as a hidden cached tab.
    await draw(twoTabsSnapshot, "p2");
    expect(page.container.querySelectorAll(".pane-frame").length).toBe(2);
    expect(page.container.querySelector('.pane-frame[data-layout-pane="p1"]')?.classList.contains("is-hidden")).toBe(true);

    // Close the shared socket with 4008 (output stalled).
    await act(async () => { firstSocket.drop(OUTPUT_STALLED_CLOSE_CODE); });

    // Only the visible pane p2 draws the overload banner; cached p1 does not.
    expect(bannerPanes()).toEqual(["p2"]);
    expect(banners()[0]?.textContent).toContain("Terminal output stopped because this device could not keep up.");

    // Switching back to p1 hides p2's banner and immediately shows p1's banner while stalled.
    await draw(twoTabsSnapshot, "p1");
    expect(bannerPanes()).toEqual(["p1"]);

    // Once the reconnecting socket delivers a fresh snapshot, the overload banner clears everywhere.
    const nextSocket = FakeSocket.all.at(-1)!;
    expect(nextSocket).not.toBe(firstSocket);
    await act(async () => {
      nextSocket.open();
      nextSocket.receive({ type: "snapshot", snapshot: twoTabsSnapshot });
    });
    expect(bannerPanes()).toEqual([]);
  });

  it("hides the overload banner on a hidden zoomed split sibling and shows it when switched to", async () => {
    const zoomed = splitSnapshot(true);
    await draw(zoomed, "p1");
    const socket = FakeSocket.all[0]!;
    await act(async () => {
      socket.open();
      socket.receive({ type: "snapshot", snapshot: zoomed });
    });

    expect(page.container.querySelector('.pane-frame[data-layout-pane="p2"]')?.classList.contains("is-hidden")).toBe(true);

    await act(async () => { socket.drop(OUTPUT_STALLED_CLOSE_CODE); });
    expect(bannerPanes()).toEqual(["p1"]);

    await draw(splitSnapshot(true, "p2"), "p2");
    expect(bannerPanes()).toEqual(["p2"]);
  });

  it("keeps the overload banner visible on every visible pane in a side-by-side split", async () => {
    const split = splitSnapshot(false);
    await draw(split, "p1");
    const socket = FakeSocket.all[0]!;
    await act(async () => {
      socket.open();
      socket.receive({ type: "snapshot", snapshot: split });
    });

    await act(async () => { socket.drop(OUTPUT_STALLED_CLOSE_CODE); });
    expect(bannerPanes()).toEqual(["p1", "p2"]);
  });
});

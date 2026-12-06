import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";
import type { HerdrPane, SessionSnapshot } from "../../shared/protocol.ts";
import { OUTPUT_STALLED_CLOSE_CODE } from "../../shared/terminal-flow.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { MachineSessionRegistry } from "../lib/machineSession.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PaneCanvas } from "./PaneCanvas.tsx";
import { PaneTerminal } from "./PaneTerminal.tsx";

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  readonly sent: { type: string; [key: string]: unknown }[] = [];
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>();
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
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
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let page: Page;
  let sessions: MachineSessionRegistry;
  let fetchSpy: ReturnType<typeof spyOn> | null = null;

  beforeEach(() => {
    FakeSocket.all = [];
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
    for (const [key, value] of Object.entries({
      WebSocket: FakeSocket,
      requestAnimationFrame: raf,
      cancelAnimationFrame: caf,
      localStorage: page.window.localStorage,
      sessionStorage: page.window.sessionStorage,
      HTMLElement: page.window.HTMLElement,
      HTMLInputElement: page.window.HTMLInputElement,
      HTMLTextAreaElement: page.window.HTMLTextAreaElement,
      Element: page.window.Element,
      Node: page.window.Node,
      Event: page.window.Event,
      CustomEvent: page.window.CustomEvent,
      KeyboardEvent: page.window.KeyboardEvent,
      MouseEvent: page.window.MouseEvent,
      PointerEvent: page.window.PointerEvent,
      ResizeObserver: page.window.ResizeObserver,
    })) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
    const realFetch = globalThis.fetch;
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("file:")) return realFetch(input, init);
      return Promise.resolve(new Response(JSON.stringify({ commands: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    }) as typeof fetch);
  });

  afterEach(async () => {
    await page.render(null);
    sessions.closeAll();
    await page.close();
    fetchSpy?.mockRestore();
    fetchSpy = null;
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  });

  const draw = async (snapshot: SessionSnapshot, selectedPaneId: string) => {
    const selected = snapshot.panes.find((item) => item.pane_id === selectedPaneId) ?? null;
    await page.render(
      <SettingsProvider>
        <AppLayoutContext.Provider value={TUI}>
          <MachineSessionsProvider machineIds={["local"]} sessions={sessions}>
            <PaneCanvas
              snapshot={snapshot}
              pane={selected}
              selectedPaneId={selectedPaneId}
              onSelect={() => {}}
              onChanged={() => {}}
              onNewTab={() => {}}
              onNewTerminal={async () => {}}
              onMoveToWorkspace={async () => {}}
              renderPane={(item, active, split) => (
                <PaneTerminal
                  paneId={item?.pane_id ?? null}
                  terminalId={item?.terminal_id ?? null}
                  title={item?.label ?? null}
                  view="terminal"
                  active={active}
                  split={split}
                  terminalFontSize={13}
                  terminalWheelSpeed={1}
                  terminalFontFamily="monospace"
                  colors={COLORS}
                />
              )}
            />
          </MachineSessionsProvider>
        </AppLayoutContext.Provider>
      </SettingsProvider>,
    );
    await act(async () => { await Promise.resolve(); });
  };

  const banners = () => [...page.container.querySelectorAll(".terminal-banner-output-error")];
  const bannerPanes = () => banners().map((node) => node.closest<HTMLElement>(".pane-frame")?.dataset["layoutPane"]);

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

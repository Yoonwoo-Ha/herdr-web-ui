import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { Machine } from "../shared/machines.ts";
import type { SessionSnapshot } from "../shared/protocol.ts";
import { App } from "./App.tsx";
import { indexedAccountStore } from "./lib/account/store.ts";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { GhosttyTerminal } from "./lib/ghostty/terminal.ts";
import { openPage, type Page } from "./lib/page.fixture.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { storeSelection } from "./lib/useSplitView.ts";

const snapshotWithStatus = (agent_status: "blocked" | "idle"): SessionSnapshot => ({
  ...NOTICE_SNAPSHOT,
  workspaces: [{ workspace_id: "w1", label: "Test workspace", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status, worktree: null }],
  tabs: [{ tab_id: "t1", workspace_id: "w1", label: "Test tab", number: 1, pane_count: 1, focused: true, agent_status }],
  panes: [{ pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term", revision: 1, focused: true, agent_status, restore_error: "No test terminal" }],
});

let page: Page;
beforeEach(() => { page = openPage("http://localhost:4880/"); });
afterEach(async () => { await page.close(); });

async function withBadgeApp(
  check: (fixture: {
    readonly calls: string[];
    readonly deliverMachines: (machines: Machine[]) => Promise<void>;
    readonly pushMachines: (machines: Machine[]) => Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown): void => {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  const { window } = page;
  const calls: string[] = [];
  const matchMedia = () => Object.assign(new EventTarget(), { matches: false });
  const localWires: DeviceNoticeWire[] = [];
  class Wire extends DeviceNoticeWire {
    constructor(url: string) {
      super(url);
      const id = new URL(url, window.location.href).searchParams.get("machine_id") ?? "local";
      if (id === "local") localWires.push(this);
    }
  }
  Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
  window.happyDOM.setViewport({ width: 1440, height: 900 });
  Object.defineProperty(window.document, "hasFocus", { configurable: true, value: () => true });
  Object.defineProperty(window.navigator, "platform", { configurable: true, value: "Linux" });
  Object.defineProperty(window.navigator, "setAppBadge", { configurable: true, value: async (count: number) => { calls.push(`set ${count}`); } });
  Object.defineProperty(window.navigator, "clearAppBadge", { configurable: true, value: async () => { calls.push("clear"); } });
  install("localStorage", window.localStorage);
  install("sessionStorage", window.sessionStorage);
  install("location", window.location);
  install("history", window.history);
  install("matchMedia", matchMedia);
  install("HTMLElement", window.HTMLElement);
  install("Element", window.Element);
  install("Node", window.Node);
  install("requestAnimationFrame", window.requestAnimationFrame.bind(window));
  install("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
  install("MutationObserver", class { observe() {} disconnect() {} });
  install("ResizeObserver", class { observe() {} disconnect() {} });
  install("WebSocket", Wire);
  install("EventSource", class extends EventTarget { close() {} });
  install("__HERDR_TEST_HOOKS__", false);
  const terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
  const account = spyOn(indexedAccountStore, "get").mockResolvedValue(undefined);
  let pendingMachines = Promise.withResolvers<Response>();
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), window.location.href);
    if (pathname === "/api/health") return Response.json({ auth: { required: false, authenticated: true, role: "drive" }, herdr: { version: "0.9.5", protocol: 22 } });
    if (pathname === "/api/machines") return pendingMachines.promise;
    return new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
  try {
    storeSelection("local", "p1");
    await page.render(<SettingsProvider><App /></SettingsProvider>);
    const deliverMachines = async (machines: Machine[]): Promise<void> => {
      const current = pendingMachines;
      pendingMachines = Promise.withResolvers<Response>();
      await act(async () => {
        current.resolve(Response.json({ machines }));
        await current.promise;
      });
    };
    const pushMachines = async (machines: Machine[]): Promise<void> => {
      const wire = localWires.at(-1);
      if (wire === undefined) throw new Error("Local App socket not connected");
      await act(async () => {
        if (wire.readyState === 0) {
          wire.open();
          wire.snapshot(["machine-events"]);
        }
        wire.read({ type: "machine-event", event: { type: "machines", machines } });
      });
    };
    await check({ calls, deliverMachines, pushMachines });
  } finally {
    pendingMachines.resolve(Response.json({ machines: [] }));
    await page.render(null);
    terminal.mockRestore();
    account.mockRestore();
    fetch.mockRestore();
    for (const [key, previous] of originals) {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

it("does not clear another window's app badge before this window receives a connected roster snapshot", async () => {
  await withBadgeApp(async ({ calls, deliverMachines, pushMachines }) => {
    // Before /api/machines resolves: no snapshot yet, so the badge must stay untouched.
    expect(calls).toEqual([]);

    // A connecting machine without a snapshot still must not clear the badge.
    await deliverMachines([{ id: "local", name: "Test PC", kind: "local", enabled: true, state: "connecting", error: null, snapshot: null }]);
    expect(calls).toEqual([]);

    // First connected snapshot with 1 waiting agent writes set 1 without an earlier clear.
    await pushMachines([{ id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: snapshotWithStatus("blocked") }]);
    expect(calls).toEqual(["set 1"]);

    // Once that waiting agent clears, the badge clears too.
    await pushMachines([{ id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: snapshotWithStatus("idle") }]);
    expect(calls).toEqual(["set 1", "clear"]);
  });
});

it("clears the app badge, as the title, when the roster it counted goes away", async () => {
  await withBadgeApp(async ({ calls, deliverMachines, pushMachines }) => {
    await deliverMachines([{ id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: snapshotWithStatus("blocked") }]);
    expect(calls).toEqual(["set 1"]);

    await pushMachines([{ id: "local", name: "Test PC", kind: "local", enabled: true, state: "disconnected", error: null, snapshot: null }]);
    expect(calls).toEqual(["set 1", "clear"]);
  });
});

it("clears the app badge once the first connected roster snapshot confirms zero waiting agents", async () => {
  await withBadgeApp(async ({ calls, deliverMachines }) => {
    expect(calls).toEqual([]);

    await deliverMachines([{ id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: snapshotWithStatus("idle") }]);
    expect(calls).toEqual(["clear"]);
  });
});

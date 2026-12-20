import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { act } from "react";

import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { App } from "./App.tsx";
import { indexedAccountStore, type AccountStore } from "../../../packages/account/store.ts";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { TERMINAL_FAILED_EVENT, type TerminalFailure } from "./lib/ghostty/terminal.ts";
import { GhosttyVt } from "./lib/ghostty/vt.ts";
import { holdIntervals, openPage, type Page } from "./lib/page.fixture.ts";
import { CRAMPED_QUERY } from "./lib/paneCanvas.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { SHEET_QUERY } from "./lib/sheets.ts";
import { storeSelection } from "./lib/useSplitView.ts";

const snapshot: SessionSnapshot = {
  ...NOTICE_SNAPSHOT,
  workspaces: [{ workspace_id: "w1", label: "Test workspace", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null }],
  tabs: [{ tab_id: "t1", workspace_id: "w1", label: "Test tab", number: 1, pane_count: 1, focused: true, agent_status: "idle" }],
  panes: [{ pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term", revision: 1, focused: true, agent_status: "idle", restore_error: "No test terminal" }],
};

let page: Page;
beforeEach(() => {
  page = openPage("http://localhost:4880/");
  holdIntervals(page.window);
});
afterEach(async () => { await page.close(); });

async function withNarrowHeader(check: (page: Page, dismissKeyboard: () => Promise<void>) => Promise<void>, { accountStore, session = snapshot }: { accountStore?: AccountStore; session?: SessionSnapshot } = {}): Promise<void> {
  const desktop = accountStore !== undefined;
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown): void => {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  const { window } = page;
  const cramped = Object.assign(new EventTarget(), { matches: true });
  const matchMedia = (query: string) => query === CRAMPED_QUERY ? cramped : Object.assign(new EventTarget(), { matches: query === SHEET_QUERY });
  if (desktop) window.happyDOM.setViewport({ width: 390, height: 844 });
  else Object.defineProperties(window, {
    matchMedia: { configurable: true, value: matchMedia },
    innerWidth: { configurable: true, value: 390 },
    innerHeight: { configurable: true, value: 610 },
  });
  Object.defineProperty(window.document, "hasFocus", { configurable: true, value: () => true });
  Object.defineProperty(window.navigator, "platform", { configurable: true, value: "Linux" });
  if (desktop) Object.assign(window, { ovisAccount: { service: "https://account.example", start: () => {}, open: () => {} } });
  install("localStorage", window.localStorage);
  install("sessionStorage", window.sessionStorage);
  install("location", window.location);
  install("history", window.history);
  install("HTMLElement", window.HTMLElement);
  install("Element", window.Element);
  install("Node", window.Node);
  // the app dispatches its CustomEvents on the page's window and nodes (the pane's terminal tells its mount it gave up
  // on its host), which take the page's class only; Event stays Bun's, for what it dispatches on globalThis
  install("CustomEvent", window.CustomEvent);
  install("requestAnimationFrame", window.requestAnimationFrame.bind(window));
  install("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
  install("MutationObserver", class { observe() {} disconnect() {} });
  install("ResizeObserver", class { observe() {} disconnect() {} });
  install("WebSocket", DeviceNoticeWire);
  install("EventSource", class extends EventTarget { close() {} });
  install("__HERDR_TEST_HOOKS__", false);
  const account = spyOn(indexedAccountStore, "get").mockImplementation(accountStore?.get ?? (async () => undefined));
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), window.location.href);
    if (pathname === "/api/health") return Response.json({ auth: { required: false, authenticated: true, role: "drive", ...(desktop ? { via: "local" } : {}) }, herdr: { version: "0.9.5", protocol: 22 } });
    if (pathname === "/api/machines") return Response.json({ machines: [
      { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot: session },
      ...(desktop ? [{ id: "work", name: "Work", kind: "ssh", enabled: true, state: "connected", error: null, snapshot: session }] : []),
    ] });
    if (desktop && pathname === "/api/machines/relay/account/signs") return new Response(new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"ready":true,"retained":[]}\n')); },
    }));
    // The server accepts the open, but never adds its PC to the roster.
    if (desktop && pathname === "/api/machines/relay/account/open") return Response.json({ ok: true });
    if (desktop && pathname === "/api/machines/relay/account/close") return Response.json({ ok: true });
    return new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
  try {
    storeSelection("local", "p1");
    await page.render(<SettingsProvider><App /></SettingsProvider>);
    const dismissKeyboard = async (): Promise<void> => {
      await act(async () => { cramped.matches = false; cramped.dispatchEvent(new Event("change")); });
      // Let App read the action provider again after PaneCanvas has rendered at the new height.
      await page.render(<SettingsProvider><App /></SettingsProvider>);
    };
    await check(page, dismissKeyboard);
  } finally {
    await page.render(null);
    account.mockRestore();
    fetch.mockRestore();
    for (const [key, previous] of originals) {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

it.each([
  ["rename-tab", "group", "Rename tab · Test tab"],
  ["close-tab", "group", "Close tab Test tab?"],
  ["rename-tab", "more", "Rename tab · Test tab"],
] as const)("runs %s after the tab row comes back with %s open (#4392)", async (command, open, title) => {
  await withNarrowHeader(async (page, dismissKeyboard) => {
    await act(async () => { page.one<HTMLButtonElement>('button[class="icon-button header-more-button"]').click(); });
    const press = (id: string) => act(async () => {
      const items = page.window.document.body.querySelectorAll(`button[data-item="${id}"]`);
      const [item] = items;
      if (items.length !== 1 || !(item instanceof page.window.HTMLButtonElement)) throw new Error(`Expected one menu item ${id}, found ${items.length}`);
      item.click();
    });
    const tabRow = () => page.container.querySelectorAll('[role="tablist"][aria-label="Tabs of Test workspace"]');
    expect(tabRow()).toHaveLength(0);
    if (open === "group") await press("pane-group");
    await dismissKeyboard();
    expect(tabRow()).toHaveLength(1);
    if (open === "more") await press("pane-group");
    await press(command);
    expect([...page.window.document.body.querySelectorAll("h2")].map((heading) => heading.textContent)).toContain(title);
  });
});

it("the narrow window's pane says so once its terminal gives up", async () => {
  // every engine start is refused, whatever an earlier test in this process loaded: the terminal starts over a few times,
  // then gives up and tells its mount, which says so in the pane. Fake timers from before the first render step that chain
  // one timer at a time, and the test waits for the give-up itself.
  const refused = new Error("the engine refused to start");
  const create = spyOn(GhosttyVt, "create").mockRejectedValue(refused);
  // a pane herdr brought back, so the pane shows its terminal's word rather than herdr's restore error
  const session = { ...snapshot, panes: snapshot.panes.map((pane) => ({ ...pane, restore_error: null })) };
  jest.useFakeTimers();
  try {
    await withNarrowHeader(async page => {
      const told: TerminalFailure[] = [];
      page.window.document.addEventListener(TERMINAL_FAILED_EVENT, (event) => { told.push((event as unknown as CustomEvent<TerminalFailure>).detail); }, { capture: true });
      const gaveUp = () => told.some((detail) => !detail.restarting);
      for (let step = 0; step < 50 && !gaveUp(); step++) await act(async () => { jest.advanceTimersToNextTimer(); });
      expect(told.at(-1)?.restarting).toBe(false);
      expect(told.at(-1)?.error).toBe(refused);
      expect(page.container.textContent).toContain("This terminal could not be drawn. Reload the page to try again.");
    }, { session });
  } finally {
    jest.useRealTimers();
    create.mockRestore();
  }
});

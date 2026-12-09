import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { act } from "react";

import type { SessionSnapshot } from "../shared/protocol.ts";
import { App } from "./App.tsx";
import * as desktopPcs from "./lib/account/desktopPcs.ts";
import { desktopSignedIn } from "./lib/account/desktopSignedIn.test-helpers.ts";
import { indexedAccountStore, type AccountStore } from "./lib/account/store.ts";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { openPage, type Page } from "./lib/page.fixture.ts";
import { CRAMPED_QUERY } from "./lib/paneCanvas.ts";
import { NO_ROSTER_MS } from "./lib/relay/pcHub.ts";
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
beforeEach(() => { page = openPage("http://localhost:4880/"); });
afterEach(async () => { await page.close(); });

async function withNarrowHeader(check: (page: Page, dismissKeyboard: () => Promise<void>) => Promise<void>, accountStore?: AccountStore): Promise<void> {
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
      { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot },
      ...(desktop ? [{ id: "work", name: "Work", kind: "ssh", enabled: true, state: "connected", error: null, snapshot }] : []),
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

it("the narrow header PC switch shows the sidebar's failed word without opening the drawer", async () => {
  const pc = { server_id: "b".repeat(32), server_public_key: "test-key", name: "NoRoster", relay: "wss://relay.example" };
  const { deps, store } = await desktopSignedIn("narrow-window", "fresh");
  await desktopPcs.readKeyPcs(deps, "Desktop");
  let checks = 0;
  const load = async (): Promise<desktopPcs.KeyPcsDeps> => ({ ...deps, openable: () => [pc], check: async () => {
    checks++;
    return { kind: "answered", route: "relay", rttMs: 1 };
  } });
  const useDesktop = desktopPcs.useDesktopKeyPcs;
  const source = spyOn(desktopPcs, "useDesktopKeyPcs").mockImplementation((on, shown, _load, machines) => useDesktop(on, shown, load, machines));
  try {
    await withNarrowHeader(async page => {
      const drawer = page.one<HTMLButtonElement>("#drawer-toggle");
      expect(drawer.getAttribute("aria-expanded")).toBe("false");
      expect(checks).toBe(0);
      jest.useFakeTimers();
      try {
        await act(async () => page.one<HTMLButtonElement>("header .pc-switch").click());
        const item = () => document.querySelector(`[data-item="link:${pc.server_id}"]`);
        expect(item()?.querySelector(".row-sheet-label")?.textContent).toBe("NoRoster");
        await act(async () => { jest.advanceTimersByTime(NO_ROSTER_MS); });
        const word = item()?.querySelector(".row-sheet-hint")?.textContent;
        expect(word).toBe("Could not reach this machine");
        expect(item()?.parentElement?.querySelector('[aria-label="Check again"]')).not.toBeNull();
        expect(drawer.getAttribute("aria-expanded")).toBe("false");
        await act(async () => document.querySelector<HTMLButtonElement>(".row-sheet-cancel")!.click());
        await act(async () => drawer.click());
        expect(page.one(`a[href="/s/${pc.server_id}/"]`).closest("li")?.querySelector(".shell-pc-reason")?.textContent).toBe(word);
        expect(checks).toBe(1);
      } finally { jest.useRealTimers(); }
    }, store);
  } finally { source.mockRestore(); }
});

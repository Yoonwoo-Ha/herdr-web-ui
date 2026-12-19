import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";

import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { indexedAccountStore } from "../../../packages/account/store.ts";
import { SettingsDialog } from "./components/lazySurfaces.ts";
import { DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { GhosttyTerminal } from "./lib/ghostty/terminal.ts";
import * as targets from "./lib/notificationTarget.ts";
import { holdIntervals, openPage, type Page } from "./lib/page.fixture.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { storeSelection } from "./lib/useSplitView.ts";

// The page hears of a link from the desktop app's bridge and of a tapped alert from the service worker, both read
// when lib/notificationTarget.ts loads. Neither exists in a test, so the app listens to these two instead.
const worker = new EventTarget();
let openLink: (query: string) => void = () => {};
await mock.module("./lib/notificationTarget.ts", () => ({
  ...targets,
  onNotificationTarget: targets.notificationTargets(worker, { onOpen: (listener) => { openLink = listener; } }),
}));
const { App } = await import("./App.tsx");

const tapAlert = (paneId: string, workspaceId: string): void => {
  worker.dispatchEvent(new MessageEvent("message", { data: { type: "select-pane", pane_id: paneId, machine_id: "local", view: "chat", workspace_id: workspaceId } }));
};

const snapshot: SessionSnapshot = {
  ...NOTICE_SNAPSHOT,
  workspaces: [
    { workspace_id: "w1", label: "Alpha", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null },
    { workspace_id: "w2", label: "Beta", active_tab_id: "t2", number: 2, tab_count: 1, pane_count: 1, focused: false, agent_status: "idle", worktree: null },
  ],
  tabs: [
    { tab_id: "t1", workspace_id: "w1", label: "Alpha tab", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
    { tab_id: "t2", workspace_id: "w2", label: "Beta tab", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
  ],
  panes: [
    { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term1", revision: 1, focused: true, agent_status: "idle", restore_error: "No test terminal" },
    { pane_id: "p2", workspace_id: "w2", tab_id: "t2", terminal_id: "term2", revision: 1, focused: true, agent_status: "idle", restore_error: "No test terminal" },
  ],
};

let page: Page;
beforeEach(() => {
  page = openPage("http://localhost:4880/");
  holdIntervals(page.window);
});
afterEach(async () => { await page.close(); });

interface Desk {
  dialogs(): (string | null)[];
  tabsOf(): (string | null)[];
  field(label: string): HTMLInputElement;
  press(selector: string): Promise<void>;
}

async function withSettingsOpen(check: (desk: Desk) => Promise<void>): Promise<void> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown): void => {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  const { window } = page;
  const { body } = document;
  const matchMedia = () => Object.assign(new EventTarget(), { matches: false });
  Object.defineProperty(window, "matchMedia", { configurable: true, value: matchMedia });
  window.happyDOM.setViewport({ width: 1440, height: 900 });
  Object.defineProperty(window.document, "hasFocus", { configurable: true, value: () => true });
  Object.defineProperty(window.navigator, "platform", { configurable: true, value: "Linux" });
  install("localStorage", window.localStorage);
  install("sessionStorage", window.sessionStorage);
  install("location", window.location);
  install("history", window.history);
  // Settings steps back off its history entry as it closes, and its history module hears that step on the window it
  // loaded with, not this one (lib/useAddressBar.hook.test.ts): landed here, the step would be read as the user's Back.
  // It stays on its way, and scripts/deep-link-demo-regression.ts lands it in a real browser.
  Object.defineProperty(window.history, "go", { configurable: true, value: () => {} });
  install("matchMedia", matchMedia);
  install("HTMLElement", window.HTMLElement);
  install("HTMLInputElement", window.HTMLInputElement);
  install("HTMLTextAreaElement", window.HTMLTextAreaElement);
  install("Element", window.Element);
  install("Node", window.Node);
  install("requestAnimationFrame", window.requestAnimationFrame.bind(window));
  install("cancelAnimationFrame", window.cancelAnimationFrame.bind(window));
  install("MutationObserver", class { observe() {} disconnect() {} });
  install("ResizeObserver", class { observe() {} disconnect() {} });
  install("WebSocket", DeviceNoticeWire);
  install("EventSource", class extends EventTarget { close() {} });
  install("__HERDR_TEST_HOOKS__", false);
  install("__APP_VERSION__", "0.5.17");
  const terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
  const account = spyOn(indexedAccountStore, "get").mockResolvedValue(undefined);
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input), window.location.href);
    if (pathname === "/api/health") return Response.json({ auth: { required: false, authenticated: true, role: "drive" }, herdr: { version: "0.9.5", protocol: 22 } });
    if (pathname === "/api/machines") return Response.json({ machines: [
      { id: "local", name: "Test PC", kind: "local", enabled: true, state: "connected", error: null, snapshot },
    ] });
    return new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
  const named = (selector: string): (string | null)[] => [...body.querySelectorAll(selector)].map((node) => node.getAttribute("aria-label"));
  const one = <E extends Element>(selector: string): E => {
    const [found, ...more] = body.querySelectorAll<E>(selector);
    if (found === undefined || more.length > 0) throw new Error(`Expected 1 element matching ${selector}, found ${found === undefined ? 0 : more.length + 1}`);
    return found;
  };
  const desk: Desk = {
    dialogs: () => named('[role="dialog"]'),
    tabsOf: () => named('[role="tablist"][aria-label^="Tabs of "]'),
    field: (label) => one<HTMLInputElement>(`input[aria-label="${label}"]`),
    press: (selector) => act(async () => { one<HTMLButtonElement>(selector).click(); }),
  };
  try {
    storeSelection("local", "p1");
    await SettingsDialog.preload();
    await page.render(<SettingsProvider><App /></SettingsProvider>);
    await desk.press('button[aria-label="Settings"]');
    expect([desk.dialogs(), desk.tabsOf()]).toEqual([["Settings"], ["Tabs of Alpha"]]);
    await check(desk);
  } finally {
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

it.each([
  ["a desktop link", () => openLink("?ws=w2-beta&pane=p2&view=terminal"), "Tabs of Beta"],
  ["a tapped alert", () => tapAlert("p2", "w2"), "Tabs of Beta"],
  ["a tapped alert of the pane already selected", () => tapAlert("p1", "w1"), "Tabs of Alpha"],
] as const)("closes Settings to show the pane of %s (#3971)", async (_landing, land, shown) => {
  await withSettingsOpen(async (desk) => {
    await act(async () => { land(); });

    expect([desk.dialogs(), desk.tabsOf()]).toEqual([[], [shown]]);
  });
});

const SHORTCUTS = '[data-settings-page="shortcuts"]';

it.each([
  ["stays open over the pane while a field holds text typed into it", null, "Terminal font", ["Fira Code"], null, ["Settings"]],
  ["closes once the typed field is emptied again", null, "Terminal font", ["Fira Code", ""], null, []],
  ["closes once the typed field went with its page", null, "Terminal font", ["Fira Code"], SHORTCUTS, []],
  ["closes over a search typed into it: a search is no text to lose", null, "Search settings", ["palette"], null, []],
] as const)("when a link lands, Settings %s (#3971)", async (_case, first, label, typed, then, dialogs) => {
  await withSettingsOpen(async (desk) => {
    if (first !== null) await desk.press(first);
    for (const text of typed) await page.type(desk.field(label), text);
    if (then !== null) await desk.press(then);

    await act(async () => { openLink("?ws=w2-beta&pane=p2&view=terminal"); });

    expect([desk.dialogs(), desk.tabsOf()]).toEqual([[...dialogs], ["Tabs of Beta"]]);
  });
});

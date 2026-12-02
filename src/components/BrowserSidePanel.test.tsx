import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import { BrowserSidePanel, type BrowserSidePanelPane } from "./BrowserSidePanel.tsx";
import { useDesktopBrowser } from "../lib/desktopBrowser.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { getTransport, setTransport } from "../lib/transport.ts";
import { RelayResourceTooLargeError } from "../lib/relay/resources.ts";
import { SETTINGS_STORAGE_KEY } from "../lib/themeBoot.ts";

let page: Page;

interface Stub {
  current: () => Promise<unknown>;
  onChange: (listener: (view: unknown) => void) => () => void;
  close: ReturnType<typeof jest.fn>;
  reveal: ReturnType<typeof jest.fn>;
  thumbnail: () => Promise<unknown>;
  agentPanes?: () => Promise<unknown>;
  tell: (view: unknown) => void;
}

let pictures = 0;

function stub(current: () => Promise<unknown>): Stub {
  const listeners = new Set<(view: unknown) => void>();
  return {
    current,
    onChange: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    close: jest.fn(),
    reveal: jest.fn(),
    thumbnail: async () => { pictures += 1; return "data:image/jpeg;base64,AAAA"; },
    tell: (view) => { for (const listener of listeners) listener(view); },
  };
}

function install(bridge: Stub | undefined): void {
  Object.defineProperty(page.window, "ovisBrowser", { configurable: true, value: bridge });
}

const opened: number[] = [];

function Harness({ pane }: { pane: BrowserSidePanelPane | null }) {
  const browser = useDesktopBrowser();
  return browser === null ? null : createElement(BrowserSidePanel, { browser, pane, agentOf: (paneId: string) => paneId === "w1:p1" ? "claude" : null, onOpen: (tab: number) => opened.push(tab) });
}

const render = async (pane: BrowserSidePanelPane | null = null) => {
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { pane }) }));
};

const view = {
  tabs: [
    { id: 1, profile: "mine", address: "https://mine.example/", title: "Mine", loading: false, held: false },
    { id: 2, profile: "agent", address: "https://agent.example/", title: "Agent tab", loading: false, held: false, owner: "w1:p1" },
  ],
  results: [{ id: "r1", kind: "download", name: "report.pdf", at: 1_700_000_000_000, bytes: 10, done: true, tab: 2, profile: "agent" }],
};

beforeEach(() => {
  page = openPage();
  jest.useFakeTimers();
});

afterEach(async () => {
  jest.useRealTimers();
  await page.close();
  jest.restoreAllMocks();
});

test("shows nothing without the desktop app's bridge, or while main answers that the browser is off", async () => {
  install(undefined);
  await render();
  expect(page.container.childNodes).toHaveLength(0);
  await page.render(null);
  install(stub(async () => null));
  await render();
  expect(page.container.childNodes).toHaveLength(0);
});

test("follows main's changes, and keeps an off main sent over an older answer still on its way", async () => {
  let answer: (value: unknown) => void = () => {};
  const bridge = stub(() => new Promise((resolve) => { answer = resolve; }));
  install(bridge);
  await render();
  await act(async () => { bridge.tell(null); });
  await act(async () => { answer(view); });
  expect(page.container.childNodes).toHaveLength(0);
  await act(async () => { bridge.tell(view); });
  expect([...page.container.querySelectorAll('[class="browser-side-card"]')]).toHaveLength(1);
});

test("lists agent tabs only, opens one large from its card, closes one with x and shows a kept file in its folder", async () => {
  opened.length = 0;
  const bridge = stub(async () => view);
  install(bridge);
  await render();
  const cards = [...page.container.querySelectorAll('[class="browser-side-card"]')];
  expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual(["Agent tab"]);
  expect(page.one('[class="browser-side-card"] [class="browser-side-card-who"]').textContent).toContain("Claude Code");
  await act(async () => { page.one('[class="browser-side-card"] [class="browser-side-card-open"]').click(); });
  expect(opened).toEqual([2]);
  await act(async () => { page.one('[class="browser-side-card"] [aria-label="Close tab"]').click(); });
  expect(bridge.close).toHaveBeenCalledWith(2);
  await act(async () => { page.one('[class="browser-side-result"]').click(); });
  expect(bridge.reveal).toHaveBeenCalledWith("r1");
});

test("takes a card's picture again every few seconds while it is shown, and stops once it is gone", async () => {
  pictures = 0;
  install(stub(async () => view));
  await render();
  const first = pictures;
  await act(async () => { jest.advanceTimersByTime(8_000); });
  expect(pictures).toBe(first + 2);
  await page.render(null);
  await act(async () => { jest.advanceTimersByTime(8_000); });
  expect(pictures).toBe(first + 2);
});

test("drops a card's picture once three in a row do not come", async () => {
  const bridge = stub(async () => view);
  let answer: string | null = "data:image/jpeg;base64,AAAA";
  bridge.thumbnail = async () => answer;
  install(bridge);
  await render();
  const card = () => page.one('[class="browser-side-card-shot"]');
  expect(card().querySelectorAll("img")).toHaveLength(1);
  answer = null;
  await act(async () => { jest.advanceTimersByTime(8_000); });
  expect(card().querySelectorAll("img")).toHaveLength(1);
  await act(async () => { jest.advanceTimersByTime(4_000); });
  expect(card().querySelectorAll("img")).toHaveLength(0);
});

test("takes no card picture while the app is hidden", async () => {
  pictures = 0;
  install(stub(async () => view));
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "hidden" });
  await render();
  await act(async () => { jest.advanceTimersByTime(8_000); });
  expect(pictures).toBe(0);
});

test("takes a card's picture at once when the app shows again", async () => {
  pictures = 0;
  install(stub(async () => view));
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "hidden" });
  await render();
  expect(pictures).toBe(0);
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
  await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
  expect(pictures).toBe(1);
});

test("asks a Claude pane for its pages once per status, never again while the answer is empty", async () => {
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({ artifacts: [] }), globalThis.fetch));
  install(stub(async () => view));
  await render({ id: "w1:p1", agent: "claude", status: "working" });
  // the cards' picture timer runs on; the pages are still asked for once, however long the panel stays
  await act(async () => { jest.advanceTimersByTime(600_000); });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("asks no pages for a pane that does not run Claude Code", async () => {
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({ artifacts: [] }), globalThis.fetch));
  install(stub(async () => view));
  await render({ id: "w1:p2", agent: "codex", status: "working" });
  expect(fetch).not.toHaveBeenCalled();
});

const emptyTabsLine = () => page.one(".browser-side-section:last-of-type .browser-side-empty").textContent;

test("says where to choose this browser for an agent while no agent is told to use it", async () => {
  install(stub(async () => ({ tabs: [], results: [] })));
  await render();
  expect(emptyTabsLine()).toContain("Settings → Browser");
});

test("names the agents told to browse here while none has a tab", async () => {
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ agentBrowserTools: { claude: "ovis", codex: "playwright" } }));
  install(stub(async () => ({ tabs: [], results: [] })));
  await render();
  expect(emptyTabsLine()).toBe("Claude Code browses here from its next start. Ask it to open a page.");
});

test("shows another PC's server browser tabs under its name, each with a picture from that PC and no control", async () => {
  jest.useRealTimers();
  const asked: string[] = [];
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    asked.push(new URL(String(input), "http://localhost").pathname);
    return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } });
  }, { preconnect: globalThis.fetch.preconnect }));
  const tabs = [{ id: "T1", title: "Ovis test shop", address: "http://shop.localhost:47812/", owner: "w1:p1", agent: "claude" }];
  await page.render(createElement(SettingsProvider, { children: createElement(BrowserSidePanel, { browser: null, server: { machineId: "p620", name: "P620", tabs }, pane: null, agentOf: () => null, onOpen: () => {} }) }));
  // the picture is read from the answer (a FileReader) after it came: its <img> appears once that is done
  const shown = () => page.container.querySelector('article[aria-label="Ovis test shop"] img');
  await act(() => shown() !== null ? Promise.resolve() : new Promise<void>((done, failed) => {
    const timer = setTimeout(() => { watch.disconnect(); failed(new Error("no picture")); }, 5000);
    const watch = new page.window.MutationObserver(() => { if (shown() !== null) { clearTimeout(timer); watch.disconnect(); done(); } });
    watch.observe(page.container as unknown as Parameters<typeof watch.observe>[0], { childList: true, subtree: true });
  }));
  expect(page.one("#browser-side-tabs").textContent).toContain("P620");
  const card = page.one('article[aria-label="Ovis test shop"]');
  expect(card.textContent).toContain("Claude Code");
  expect(card.querySelector(".browser-side-card-close")).toBeNull();
  expect(card.querySelector("button")).toBeNull();
  expect(asked).toEqual(["/api/machines/p620/browser/tabs/T1/picture"]);
  expect(card.querySelector("img")?.getAttribute("src")).toStartWith("data:image/jpeg;base64,");
});

test("opens another PC's tab large from its card", async () => {
  jest.useRealTimers();
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response(null, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
  const asked: string[] = [];
  const tabs = [{ id: "T1", title: "Ovis test shop", address: "http://shop.localhost:47812/", owner: null, agent: "claude" }];
  await page.render(createElement(SettingsProvider, { children: createElement(BrowserSidePanel, { browser: null, server: { machineId: "p620", name: "P620", tabs }, pane: null, agentOf: () => null, onOpen: () => {}, onOpenServer: (id: string) => asked.push(id) }) }));
  await act(async () => { page.one<HTMLButtonElement>('article[aria-label="Ovis test shop"] .browser-side-card-open').click(); });
  expect(asked).toEqual(["T1"]);
  expect(page.container.querySelector('article[aria-label="Ovis test shop"] .browser-side-card-close')).toBeNull();
});

test("lists another PC's downloads under Results, a finished one saved to this device when pressed", async () => {
  jest.useRealTimers();
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response(null, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
  const saved: string[] = [];
  const click = spyOn(page.window.HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { saved.push(`${new URL(this.href).pathname} ${this.download}`); });
  const results = [
    { id: "G1", name: "report.txt", at: 1_700_000_000_000, bytes: 19, done: true, agent: "claude" },
    { id: "G2", name: "big.zip", at: 1_700_000_000_000, bytes: null, done: false, agent: "claude" },
  ];
  await page.render(createElement(SettingsProvider, { children: createElement(BrowserSidePanel, { browser: null, server: { machineId: "p620", name: "P620", tabs: [], results }, pane: null, agentOf: () => null, onOpen: () => {} }) }));
  const rows = [...page.container.querySelectorAll<HTMLButtonElement>(".browser-side-result")];
  expect(rows.map((row) => [row.textContent, row.disabled])).toEqual([["report.txt", false], ["big.zip", true]]);
  await act(async () => { rows[0]!.click(); });
  expect(saved).toEqual(["/api/machines/p620/browser/results/G1 report.txt"]);
  expect(page.container.querySelector('[role="alert"]')).toBeNull();
  // through a carrier that cannot bring the file, the row says it could not save it
  const before = getTransport();
  setTransport({ ...before, kind: "relay", resourceUrl: async () => { throw new TypeError("no route"); } });
  try {
    await act(async () => { rows[0]!.click(); await Promise.resolve(); });
    expect(page.one('[role="alert"]').textContent).toBe("Could not save it");
    // one the relay can hand this page only whole, past what it holds: the row says so, and where it can be saved
    setTransport({ ...before, kind: "relay", resourceUrl: async () => { throw new RelayResourceTooLargeError(); } });
    await act(async () => { rows[0]!.click(); await Promise.resolve(); });
    expect(page.one('[role="alert"]').textContent).toBe("Too large to save through the relay: save it on that PC");
  } finally {
    setTransport(before);
  }
  click.mockRestore();
});

const started = "This Claude Code was started without the Ovis browser, so it uses its own browser tools. Start a new Claude Code from Ovis to give it this one.";
const claudePane: BrowserSidePanelPane = { id: "w1:p1", agent: "claude", status: "idle" };

test("tells that the selected agent told to browse here was started without the Ovis browser", async () => {
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ agentBrowserTools: { claude: "ovis" } }));
  install({ ...stub(async () => ({ tabs: [], results: [] })), agentPanes: async () => [{ pane: "w2-p1", kind: "claude" }] });
  await render(claudePane);
  await act(async () => {});
  expect(page.one('[role="status"]').textContent).toBe(started);
});

test("says nothing of it for an agent started with the Ovis browser, or one not told to use it", async () => {
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ agentBrowserTools: { claude: "ovis" } }));
  install({ ...stub(async () => ({ tabs: [], results: [] })), agentPanes: async () => [{ pane: "w1:p1", kind: "claude" }] });
  await render(claudePane);
  await act(async () => {});
  expect(page.container.querySelector('[role="status"]')).toBeNull();
  await page.render(null);
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ agentBrowserTools: { claude: "playwright" } }));
  await render(claudePane);
  await act(async () => {});
  expect(page.container.querySelector('[role="status"]')).toBeNull();
});

test("does not use the previous pane's browser lookup while the selected pane's lookup is pending", async () => {
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ agentBrowserTools: { codex: "ovis" } }));
  const next = Promise.withResolvers<{ pane: string; kind: string }[]>();
  let reply = Promise.resolve<{ pane: string; kind: string }[]>([]);
  install({ ...stub(async () => ({ tabs: [], results: [] })), agentPanes: () => reply });
  const status = () => page.container.querySelector('[role="status"]')?.textContent ?? null;
  await render({ id: "p1", agent: "codex", status: "idle" });
  expect(status()).not.toBeNull();

  reply = next.promise;
  await render({ id: "p2", agent: "codex", status: "idle" });
  expect(status()).toBeNull();
  await act(async () => { next.resolve([{ pane: "p2", kind: "codex" }]); });
  expect(status()).toBeNull();
});

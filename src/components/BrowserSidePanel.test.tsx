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
  expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual(["Claude Code"]);
  expect(page.one('[class="browser-side-card"] [class="browser-side-card-title"]').textContent).toBe("Claude Code");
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
  // the cards' picture timer and the agents' steps run on; the pages are still asked for once, however long the panel stays
  await act(async () => { jest.advanceTimersByTime(600_000); });
  expect(fetch.mock.calls.filter(([input]) => !String(input).includes("/browser/steps"))).toHaveLength(1);
});

test("asks no pages for a pane that does not run Claude Code", async () => {
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({ artifacts: [] }), globalThis.fetch));
  install(stub(async () => view));
  await render({ id: "w1:p2", agent: "codex", status: "working" });
  expect(fetch.mock.calls.map(([input]) => String(input))).toEqual(["/api/browser/steps"]);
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

test.each([
  [{}, "Chrome", "No agent browses in your Chrome yet: choose “Your Chrome” as its browser tool in Settings → Browser."],
  [{ claude: "ovis" }, "Chrome", "Claude Code browses in your Chrome from its next start. Ask it to open a page."],
  // before the PC's server first held it, which is when it names it
  [{}, null, "No agent browses in your Chrome yet: choose “Your Chrome” as its browser tool in Settings → Browser."],
  // still holding the one chosen before
  [{}, "Edge", "No agent browses in your Chrome yet: choose “Your Chrome” as its browser tool in Settings → Browser."],
])("names the person's own browser, not the built-in one, while agents use it (tools %j, told %p)", async (agentBrowserTools, told, line) => {
  jest.useRealTimers();
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response(null, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
  page.window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ agentBrowser: "chrome", agentBrowserTools }));
  await page.render(createElement(SettingsProvider, { children: createElement(BrowserSidePanel, { browser: null, server: { machineId: "local", name: null, tabs: [], browser: told }, pane: null, agentOf: () => null, onOpen: () => {} }) }));
  expect(emptyTabsLine()).toBe(line);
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
  const shown = () => page.container.querySelector('article[aria-label="Claude Code"] img');
  await act(() => shown() !== null ? Promise.resolve() : new Promise<void>((done, failed) => {
    const timer = setTimeout(() => { watch.disconnect(); failed(new Error("no picture")); }, 5000);
    const watch = new page.window.MutationObserver(() => { if (shown() !== null) { clearTimeout(timer); watch.disconnect(); done(); } });
    watch.observe(page.container as unknown as Parameters<typeof watch.observe>[0], { childList: true, subtree: true });
  }));
  expect(page.one("#browser-side-tabs").textContent).toContain("P620");
  const card = page.one('article[aria-label="Claude Code"]');
  expect(card.textContent).toContain("Ovis test shop");
  expect(card.querySelector(".browser-side-card-close")).toBeNull();
  expect(card.querySelector("button")).toBeNull();
  // what its agents did is asked of that PC too
  expect([...asked].sort()).toEqual(["/api/machines/p620/browser/steps", "/api/machines/p620/browser/tabs/T1/picture"]);
  expect(card.querySelector("img")?.getAttribute("src")).toStartWith("data:image/jpeg;base64,");
});

test("opens another PC's tab large from its card", async () => {
  jest.useRealTimers();
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response(null, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
  const asked: string[] = [];
  const tabs = [{ id: "T1", title: "Ovis test shop", address: "http://shop.localhost:47812/", owner: null, agent: "claude" }];
  await page.render(createElement(SettingsProvider, { children: createElement(BrowserSidePanel, { browser: null, server: { machineId: "p620", name: "P620", tabs }, pane: null, agentOf: () => null, onOpen: () => {}, onOpenServer: (id: string) => asked.push(id) }) }));
  await act(async () => { page.one<HTMLButtonElement>('article[aria-label="Claude Code"] .browser-side-card-open').click(); });
  expect(asked).toEqual(["T1"]);
  expect(page.container.querySelector('article[aria-label="Claude Code"] .browser-side-card-close')).toBeNull();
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

/** the PC's steps answer (`panes`, or a status where it tells none) and no pages of a Claude pane */
const answerSteps = (panes: unknown[] | number) => spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) =>
  !String(input).includes("/browser/steps") ? Response.json({ artifacts: [] }) : typeof panes === "number" ? new Response(null, { status: panes }) : Response.json({ panes }), { preconnect: globalThis.fetch.preconnect }));

test("gives each agent one card: the page of its newest step pictured, one line of what it does, its earlier steps folded behind it", async () => {
  opened.length = 0;
  const now = Date.now();
  const news = { tabs: [
    { id: 2, profile: "agent", address: "https://news.example/item?id=1", title: "First post", loading: false, held: false, owner: "w1:p1" },
    { id: 3, profile: "agent", address: "https://news.example/", title: "News", loading: false, held: false, owner: "w1:p1" },
    { id: 4, profile: "agent", address: "http://localhost:3000/", title: "My app", loading: false, held: false, owner: "w1:p2" },
  ], results: [] };
  const asked = answerSteps([
    { pane: "w1:p1", agent: "claude", steps: [
      { at: now - 5_000, call: "snapshot", target: null, title: "First post", address: "https://news.example/item" },
      { at: now - 9_000, call: "click", target: "First post", title: "News", address: "https://news.example/item" },
      { at: now - 12_000, call: "open", target: null, title: "News", address: "https://news.example/" },
    ] },
    { pane: "w1:p2", agent: "codex", steps: [{ at: now - 600_000, call: "type", target: "Email", title: "My app", address: "http://localhost:3000/" }] },
  ]);
  install(stub(async () => news));
  await render();
  await act(async () => {});
  expect(asked.mock.calls.map(([input]) => String(input))).toEqual(["/api/browser/steps"]);
  const cards = [...page.container.querySelectorAll("article.browser-side-card")];
  expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual(["Claude Code", "Codex"]);
  const [claude, codex] = cards as [HTMLElement, HTMLElement];
  const lines = (card: Element) => [...card.querySelectorAll(".browser-side-card-line")].map((line) => line.textContent);
  expect(lines(claude)).toEqual(["Reading First post"]);
  expect(claude.querySelector(".browser-side-card-status")?.textContent).toBe("Using the browser");
  expect(claude.querySelector(".browser-side-card-tab")?.textContent).toBe("News");
  const fold = claude.querySelector<HTMLButtonElement>("button.browser-side-card-doing")!;
  expect(fold.getAttribute("aria-expanded")).toBe("false");
  await act(async () => { fold.click(); });
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  expect(lines(claude)).toEqual(["Reading First post", "Clicking “First post” on News", "Opening News"]);
  // the picture is of the tab of its newest step, and opens it large
  await act(async () => { claude.querySelector<HTMLButtonElement>(".browser-side-card-open")!.click(); });
  expect(opened).toEqual([2]);
  // one step is no fold, and one long ago is no longer using the browser
  expect(lines(codex)).toEqual(["Typing in “Email” on My app"]);
  expect(codex.querySelector("button.browser-side-card-doing")).toBeNull();
  expect(codex.querySelector(".browser-side-card-status")).toBeNull();
});

test("pictures the tab of the newest step by its id, two tabs at one address told apart, and no other tab's picture meanwhile", async () => {
  jest.useRealTimers();
  let newest = "T1";
  let letGo: () => void = () => {};
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path.endsWith("/browser/steps")) return Response.json({ panes: [{ pane: "w1:p1", agent: "claude", steps: [{ at: Date.now(), call: "tab_select", target: null, title: `Order ${newest}`, address: "https://shop.test/order", tab: newest }] }] });
    const tab = /tabs\/(T\d)\/picture$/.exec(path)?.[1];
    // the second tab's picture comes only once let go
    if (tab === "T2") await new Promise<void>((done) => { letGo = done; });
    return new Response(new Uint8Array([0xff, 0xd8, tab === "T1" ? 1 : 2, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } });
  }, { preconnect: globalThis.fetch.preconnect }));
  const opened: string[] = [];
  const tabs = ["T1", "T2"].map((id) => ({ id, title: `Order ${id}`, address: "https://shop.test/order", owner: "w1:p1", agent: "claude" }));
  await page.render(createElement(SettingsProvider, { children: createElement(BrowserSidePanel, { browser: null, server: { machineId: "p620", name: "P620", tabs }, pane: null, agentOf: () => null, onOpen: () => {}, onOpenServer: (id: string) => opened.push(id) }) }));
  const picture = () => page.container.querySelector<HTMLImageElement>("article.browser-side-card img")?.getAttribute("src") ?? null;
  // the pictures and the steps come on their own, outside any act: the card is watched until it shows what is awaited
  const shows = (check: () => boolean) => check() ? Promise.resolve() : new Promise<void>((done, failed) => {
    const timer = setTimeout(() => { watch.disconnect(); failed(new Error("never shown")); }, 5000);
    const watch = new page.window.MutationObserver(() => { if (check()) { clearTimeout(timer); watch.disconnect(); done(); } });
    watch.observe(page.container as unknown as Parameters<typeof watch.observe>[0], { childList: true, subtree: true, attributes: true, characterData: true });
  });
  await shows(() => picture() === "data:image/jpeg;base64,/9gB/9k=");
  // the agent moves to the other tab at the same address: the card follows it by its id, its picture not yet come
  newest = "T2";
  await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
  await shows(() => page.one(".browser-side-card-line").textContent === "Switching to Order T2");
  expect(picture()).toBeNull();
  await act(async () => { page.one<HTMLButtonElement>(".browser-side-card-open").click(); });
  expect(opened).toEqual(["T2"]);
  letGo();
  await shows(() => picture() === "data:image/jpeg;base64,/9gC/9k=");
});

test("in the desktop app, whose tab numbers are not the ids its agents see, pictures and opens the tab of the newest step by its address and title", async () => {
  opened.length = 0;
  const orders = { tabs: [11, 12].map((id) => ({ id, profile: "agent", address: `https://shop.test/orders?id=${id}`, title: `Order ${id}`, loading: false, held: false, owner: "w1:p1" })), results: [] };
  answerSteps([{ pane: "w1:p1", agent: "claude", steps: [{ at: Date.now(), call: "tab_select", target: null, title: "Order 12", address: "https://shop.test/orders", tab: "ovis-tab-12" }] }]);
  install(stub(async () => orders));
  await render();
  await act(async () => {});
  expect(page.one(".browser-side-card-line").textContent).toBe("Switching to Order 12");
  await act(async () => { page.one<HTMLButtonElement>(".browser-side-card-open").click(); });
  expect(opened).toEqual([12]);
  expect(page.one(".browser-side-card-tab").textContent).toBe("Order 11");
});

test("pictures the tab the agent is on after it closed another", async () => {
  opened.length = 0;
  const pages = { tabs: [1, 2, 3].map((id) => ({ id, profile: "agent", address: `https://p${id}.test/`, title: `P${id}`, loading: false, held: false, owner: "w1:p1" })), results: [] };
  answerSteps([{ pane: "w1:p1", agent: "claude", steps: [
    { at: Date.now(), call: "tab_close", target: null, title: "", address: "", tab: null },
    { at: Date.now() - 1000, call: "tab_select", target: null, title: "P1", address: "https://p1.test/", tab: "ovis-tab-1" },
  ] }]);
  install(stub(async () => pages));
  await render();
  await act(async () => {});
  expect(page.one(".browser-side-card-line").textContent).toBe("Closing a tab");
  await act(async () => { page.one<HTMLButtonElement>(".browser-side-card-open").click(); });
  expect(opened).toEqual([1]);
});

test("tells a card's page where its PC tells no steps, as an older one", async () => {
  answerSteps(404);
  install(stub(async () => view));
  await render();
  await act(async () => {});
  const card = page.one("article.browser-side-card");
  expect([...card.querySelectorAll(".browser-side-card-line")].map((line) => line.textContent)).toEqual(["Agent tab"]);
  expect(card.querySelector("time")).toBeNull();
});


test("names the person's own browser on a card's picture beside where its window is, and brings the window to the front from the card", async () => {
  jest.useRealTimers();
  const asked: string[] = [];
  let front = () => new Response(null, { status: 204 });
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (!path.endsWith("/front")) return new Response(null, { status: 404 });
    asked.push(`${init?.method ?? "GET"} ${path}`);
    return front();
  }, { preconnect: globalThis.fetch.preconnect }));
  const tabs = [{ id: "T1", title: "Ovis test shop", address: "https://shop.example/cart", owner: null, agent: "claude" }];
  const panel = (more: { browser?: string | null; watching?: boolean }) => createElement(SettingsProvider, { children: createElement(BrowserSidePanel, { browser: null, server: { machineId: "p620", name: "P620", tabs, ...more }, pane: null, agentOf: () => null, onOpen: () => {} }) });
  await page.render(panel({ browser: "ego lite" }));
  const show = () => page.container.querySelector<HTMLButtonElement>("article .browser-side-card-show");
  expect(page.one("article .browser-side-card-address").textContent).toBe("ego lite · shop.example");
  await act(async () => { show()!.click(); });
  expect(asked).toEqual(["POST /api/machines/p620/browser/tabs/T1/front"]);
  expect(page.container.querySelector('article [role="alert"]')).toBeNull();
  // a window that did not come (it was closed meanwhile) is said in the card, and the next press asks again
  front = () => new Response(null, { status: 404 });
  await act(async () => { show()!.click(); });
  expect(page.container.querySelectorAll('article [role="alert"]')).toHaveLength(1);
  front = () => new Response(null, { status: 204 });
  await act(async () => { show()!.click(); });
  expect(asked).toHaveLength(3);
  expect(page.container.querySelector('article [role="alert"]')).toBeNull();
  // a device that only watches is offered no action, and the Ovis browser's cards have none to offer
  await page.render(panel({ browser: "ego lite", watching: true }));
  expect(page.one("article .browser-side-card-address").textContent).toBe("ego lite · shop.example");
  expect(show()).toBeNull();
  await page.render(panel({ browser: null }));
  expect(page.one("article .browser-side-card-address").textContent).toBe("shop.example");
  expect(show()).toBeNull();
});

test("sends one request for a window still being brought to the front, however often its button is pressed", async () => {
  jest.useRealTimers();
  const held = Promise.withResolvers<Response>();
  let asked = 0;
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    if (!new URL(String(input), "http://localhost").pathname.endsWith("/front")) return new Response(null, { status: 404 });
    asked += 1;
    return held.promise;
  }, { preconnect: globalThis.fetch.preconnect }));
  const tabs = [{ id: "T1", title: "", address: "https://shop.example/", owner: null, agent: "claude" }];
  await page.render(createElement(SettingsProvider, { children: createElement(BrowserSidePanel, { browser: null, server: { machineId: "local", name: null, tabs, browser: "Chrome" }, pane: null, agentOf: () => null, onOpen: () => {} }) }));
  const show = page.one<HTMLButtonElement>("article .browser-side-card-show");
  await act(async () => { show.click(); });
  await act(async () => { show.click(); });
  expect(asked).toBe(1);
  expect(show.getAttribute("aria-disabled")).toBe("true");
  await act(async () => { held.resolve(new Response(null, { status: 204 })); });
  expect(show.getAttribute("aria-disabled")).toBeNull();
  await act(async () => { show.click(); });
  expect(asked).toBe(2);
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

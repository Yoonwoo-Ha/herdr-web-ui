import { afterEach, beforeEach, describe, expect, it, spyOn, type Mock } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { clearOptimisticRoster, optimisticRoster } from "../lib/optimisticRoster.ts";
import { PINNED_TABS_STORAGE_KEY, SettingsProvider } from "../lib/settings.ts";
import { tabPinKey } from "../lib/tabPins.ts";
import { TabStrip, type TabStripProps } from "./TabStrip.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const workspace: WorkspaceInfo = { workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null };
const pane = (tabId: string, terminal = `${tabId}:term`): PaneInfo =>
  ({ pane_id: `${tabId}:p`, workspace_id: "w1", tab_id: tabId, terminal_id: terminal, revision: 1, focused: false, agent_status: "idle" });
const roster = (tabs: string[], terminals: Record<string, string> = {}): SessionSnapshot => ({
  protocol: 22, version: "test", workspaces: [{ ...workspace, tab_count: tabs.length, pane_count: tabs.length }], layouts: [], agents: [],
  tabs: tabs.map((tabId, index) => ({ tab_id: tabId, workspace_id: "w1", label: "", number: index + 1, pane_count: 1, focused: false, agent_status: "idle" })),
  panes: tabs.map((tabId) => pane(tabId, terminals[tabId])),
});
const pinOf = (tabId: string): string => tabPinKey("local", { tab_id: tabId, terminal_id: `${tabId}:term` });

describe("pinned tabs in the tab strip", () => {
  let page: Page;
  const browserGlobals = ["HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "CSS", "ResizeObserver", "localStorage", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const saved = new Map(browserGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let fetch: Mock<typeof globalThis.fetch>;
  let closed: string[];
  let moves: Array<{ tab_id: string; insert_index: number }>;
  let movedOrder: string[];

  beforeEach(() => {
    clearOptimisticRoster();
    page = openPage();
    closed = [];
    moves = [];
    movedOrder = [];
    Object.defineProperties(page.window, {
      matchMedia: { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
      innerWidth: { configurable: true, value: 1280 },
      innerHeight: { configurable: true, value: 800 },
      requestAnimationFrame: { configurable: true, value: () => 1 },
      cancelAnimationFrame: { configurable: true, value: () => {} },
    });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    for (const key of browserGlobals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
    fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const sent = typeof init?.body === "string" ? init.body : "null";
      if (url.endsWith("/api/tab/close")) closed.push((JSON.parse(sent) as { tab_id: string }).tab_id);
      if (url.endsWith("/api/tab/move")) {
        moves.push(JSON.parse(sent) as { tab_id: string; insert_index: number });
        return Response.json({ ok: true, tabs: movedOrder.map((tab_id) => ({ tab_id })) });
      }
      return Response.json({});
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    // the strip goes first: a store emptied under a drawn strip would draw it once more, after the test looked
    await page.render(null);
    clearOptimisticRoster();
    fetch.mockRestore();
    await page.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const pin = (...tabIds: string[]): void => page.window.localStorage.setItem(PINNED_TABS_STORAGE_KEY, JSON.stringify(tabIds.map(pinOf)));
  const storedPins = (): unknown => JSON.parse(page.window.localStorage.getItem(PINNED_TABS_STORAGE_KEY) ?? "[]");
  const draw = (shown: SessionSnapshot, open: string, props: Partial<TabStripProps> = {}) => page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
    createElement(TabStrip, { snapshot: shown, workspace: shown.workspaces[0]!, selectedPane: shown.panes.find((entry) => entry.tab_id === open)!, onSelectPane: () => {}, onNewTab: () => {}, onNewTerminal: async () => {}, ...props }))));
  const menuButtons = () => [...page.window.document.querySelectorAll(".row-menu button[data-item], .row-sheet button[data-item]")] as unknown as HTMLButtonElement[];
  const menuIds = () => menuButtons().map((item) => item.getAttribute("data-item"));
  const menuOf = async (tabId: string) => {
    await act(async () => {
      page.one(`[data-tab-id="${tabId}"]`).dispatchEvent(new page.window.PointerEvent("contextmenu", { bubbles: true, cancelable: true }) as unknown as Event);
    });
    return menuIds();
  };
  const TURNS = 200;
  const until = (arrived: () => boolean, what: string): Promise<void> => new Promise((resolve, reject) => {
    let turns = 0;
    const turn = (): void => {
      if (arrived()) resolve();
      else if (++turns > TURNS) reject(new Error(`Timed out waiting until ${what}`));
      else setImmediate(turn);
    };
    turn();
  });
  // a close is drawn at once and committed at herdr's answer, each a step of the optimistic roster's version:
  // the press and the answers to the closes it starts are one act, so nothing is drawn after the test looked
  const pressMenu = (id: string, closes = 0) => act(async () => {
    const item = menuButtons().find((button) => button.getAttribute("data-item") === id);
    if (!item) throw new Error(`Missing menu item ${id}`);
    const before = optimisticRoster.version();
    item.click();
    await until(() => optimisticRoster.version() >= before + 2 * closes, `herdr's answers to ${closes} closes are taken`);
  });
  const dialogs = () => [...page.window.document.querySelectorAll('[role="alertdialog"]')];
  const answer = (yes: boolean, closes = 0) => act(async () => {
    const [cancel, confirm] = [...dialogs()[0]!.querySelectorAll("button")] as unknown as HTMLButtonElement[];
    const before = optimisticRoster.version();
    (yes ? confirm : cancel)!.click();
    await until(() => optimisticRoster.version() >= before + 2 * closes, `herdr's answers to ${closes} closes are taken`);
  });
  const middleClick = (tabId: string, closes = 0) => act(async () => {
    const before = optimisticRoster.version();
    page.one(`[data-tab-id="${tabId}"]`).dispatchEvent(new page.window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }) as unknown as Event);
    await until(() => optimisticRoster.version() >= before + 2 * closes, `herdr's answers to ${closes} closes are taken`);
  });
  const drawnTabs = () => [...page.container.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) => el.dataset["tabId"]);
  const pinnedDrawn = () => [...page.container.querySelectorAll<HTMLElement>('.tab-strip-item.is-pinned [role="tab"]')].map((el) => el.dataset["tabId"]);

  it("pins a tab from its menu, draws it first, and unpins it the same way", async () => {
    await draw(roster(["t1", "t2", "t3"]), "t1");
    const before = await menuOf("t3");
    expect(before).toContain("pin-tab");
    expect(before).not.toContain("unpin-tab");
    await pressMenu("pin-tab");
    expect(drawnTabs()).toEqual(["t3", "t1", "t2"]);
    expect(pinnedDrawn()).toEqual(["t3"]);
    expect(storedPins()).toEqual([pinOf("t3")]);
    const after = await menuOf("t3");
    expect(after).toContain("unpin-tab");
    expect(after).not.toContain("pin-tab");
    await pressMenu("unpin-tab");
    expect(drawnTabs()).toEqual(["t1", "t2", "t3"]);
    expect(pinnedDrawn()).toEqual([]);
    expect(storedPins()).toEqual([]);
  });

  it("draws the pinned tabs first in the order herdr keeps, whichever was pinned first", async () => {
    pin("t3", "t2");
    await draw(roster(["t1", "t2", "t3", "t4"]), "t1");
    expect(drawnTabs()).toEqual(["t2", "t3", "t1", "t4"]);
    expect(pinnedDrawn()).toEqual(["t2", "t3"]);
  });

  it("keeps a pinned tab's name as the name of its button", async () => {
    await draw(roster(["t1", "t2"]), "t1");
    const named = page.one(`[data-tab-id="t2"] .tab-strip-label`).textContent;
    await page.render(null);
    pin("t2");
    await draw(roster(["t1", "t2"]), "t1");
    expect(pinnedDrawn()).toEqual(["t2"]);
    expect(page.one(`[data-tab-id="t2"] .tab-strip-label`).textContent).toBe(named);
  });

  it("draws no close button on a pinned tab of the header's row", async () => {
    pin("t2");
    await draw(roster(["t1", "t2"]), "t2", { browserTabs: true });
    expect(page.container.querySelectorAll(".tab-strip-item.is-pinned .tab-strip-close").length).toBe(0);
    await page.render(null);
    await draw(roster(["t1", "t2"]), "t1", { browserTabs: true });
    expect(page.container.querySelectorAll(".tab-strip-item.is-active .tab-strip-close").length).toBe(1);
  });

  it("never closes a pinned tab by a bulk close, and offers none where only pinned tabs are left", async () => {
    pin("t2");
    await draw(roster(["t1", "t2", "t3"]), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    await answer(true, 1);
    expect(closed).toEqual(["t3"]);
    expect(drawnTabs()).toEqual(["t2", "t1"]);
    await page.render(null);
    clearOptimisticRoster();
    pin("t2");
    await draw(roster(["t1", "t2"]), "t1");
    const items = await menuOf("t1");
    expect(items).not.toContain("close-others");
    expect(items).not.toContain("close-right");
  });

  it("gives a new tab that takes a closed pinned tab's id no pin", async () => {
    pin("t3");
    await draw(roster(["t1", "t2", "t3"], { t3: "another terminal" }), "t1");
    expect(pinnedDrawn()).toEqual([]);
    expect(drawnTabs()).toEqual(["t1", "t2", "t3"]);
  });

  it("draws a pinned tab pinned under the new id a move gave it", async () => {
    pin("t2");
    await draw(roster(["t1", "t9", "t3"], { t9: "t2:term" }), "t1");
    expect(pinnedDrawn()).toEqual(["t9"]);
    expect(drawnTabs()).toEqual(["t9", "t1", "t3"]);
  });

  it("asks before a pinned tab's own Close, and its pin leaves with it on a yes", async () => {
    pin("t2", "t3");
    await draw(roster(["t1", "t2", "t3"]), "t1");
    expect(await menuOf("t2")).toContain("close-tab");
    await pressMenu("close-tab");
    expect(dialogs()).toHaveLength(1);
    expect(closed).toEqual([]);
    await answer(true, 1);
    expect(closed).toEqual(["t2"]);
    await act(() => until(() => JSON.stringify(storedPins()) === JSON.stringify([pinOf("t3")]), "the closed tab's pin left the stored pins"));
    expect(storedPins()).toEqual([pinOf("t3")]);
  });

  it("asks before a middle click closes a pinned tab, and closes one that is not pinned at once", async () => {
    pin("t2");
    await draw(roster(["t1", "t2", "t3"]), "t1");
    await middleClick("t2");
    expect(dialogs()).toHaveLength(1);
    expect(closed).toEqual([]);
    await answer(false);
    expect(closed).toEqual([]);
    await middleClick("t3", 1);
    expect(dialogs()).toHaveLength(0);
    expect(closed).toEqual(["t3"]);
  });

  it("draws no Close beside a pinned tab in the phone's tab list, as the header's row draws none on it", async () => {
    pin("t2");
    await draw(roster(["t1", "t2", "t3"]), "t1", { sheet: page.window.document.body as unknown as HTMLElement, onSheetClose: () => {} });
    const closeBeside = (tabId: string): boolean => page.window.document.querySelector(`[data-item="tab:${tabId}"]`)?.nextElementSibling?.classList.contains("row-menu-aside") === true;
    expect(["t1", "t2", "t3"].map(closeBeside)).toEqual([true, false, true]);
  });

  it("moves a pinned tab only among the pinned, and tells herdr the place in its own order", async () => {
    pin("t2", "t4");
    await draw(roster(["t1", "t2", "t3", "t4"]), "t1");
    expect(drawnTabs()).toEqual(["t2", "t4", "t1", "t3"]);
    const lastPinned = await menuOf("t4");
    expect(lastPinned).toContain("move-left");
    expect(lastPinned).not.toContain("move-right");
    const firstUnpinned = await menuOf("t1");
    expect(firstUnpinned).not.toContain("move-left");
    expect(firstUnpinned).toContain("move-right");
    movedOrder = ["t1", "t4", "t2", "t3"];
    await menuOf("t4");
    await pressMenu("move-left");
    await act(() => until(() => moves.length > 0, "the move was told to herdr"));
    expect(moves).toEqual([{ tab_id: "t4", insert_index: 1 }]);
    await draw(roster(movedOrder), "t1");
    expect(drawnTabs()).toEqual(["t4", "t2", "t1", "t3"]);
    await act(() => until(() => page.one('[role="tablist"]').getAttribute("aria-busy") === "false", "herdr's answer and the new order end the move"));
    expect(page.one('[role="tablist"]').getAttribute("aria-busy")).toBe("false");
    expect(page.container.querySelector(".tab-strip-error")).toBeNull();
  });

  it("shows a watching device the pin, and lets it change none", async () => {
    pin("t2");
    await draw(roster(["t1", "t2"]), "t1", { closable: false });
    expect(pinnedDrawn()).toEqual(["t2"]);
    await menuOf("t1");
    const item = menuButtons().find((button) => button.getAttribute("data-item") === "pin-tab");
    expect(item?.getAttribute("aria-disabled")).toBe("true");
    await pressMenu("pin-tab");
    expect(storedPins()).toEqual([pinOf("t2")]);
  });

  it("lists pinned tabs first in the phone's tab list, with the open tab's pin and bulk closes", async () => {
    pin("t2");
    const shown = roster(["t1", "t2", "t3"]);
    await draw(shown, "t1", { sheet: page.window.document.body as unknown as HTMLElement, onSheetClose: () => {} });
    const ids = menuIds();
    expect(ids.filter((id) => id?.startsWith("tab:"))).toEqual(["tab:t2", "tab:t1", "tab:t3"]);
    expect(ids).toContain("pin-tab");
    expect(ids).toContain("close-others");
    expect(ids).toContain("close-right");
  });
});

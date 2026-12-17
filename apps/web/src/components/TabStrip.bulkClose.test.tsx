import { afterEach, beforeEach, describe, expect, it, spyOn, type Mock } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { clearOptimisticRoster, optimisticRoster } from "../lib/optimisticRoster.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { setSidebarPins } from "../lib/sidebarPins.ts";
import type { RenameRequest } from "../lib/useRenameRequest.ts";
import { PaneCanvas } from "./PaneCanvas.tsx";
import { TabStrip, type TabStripProps } from "./TabStrip.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const workspace: WorkspaceInfo = { workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null };
/** what herdr tells of a tab's agent: a named agent with its status, or `unnamed`: a status at work before herdr names the agent */
type AgentState = "working" | "idle" | "unknown" | "unnamed";
const pane = (tabId: string, agent: AgentState | undefined, terminal = `${tabId}:term`): PaneInfo =>
  ({ pane_id: `${tabId}:p`, workspace_id: "w1", tab_id: tabId, terminal_id: terminal, revision: 1, focused: false,
    agent_status: agent === undefined ? "unknown" : agent === "unnamed" ? "working" : agent, ...(agent === undefined || agent === "unnamed" ? {} : { agent: "claude" }) });
/** `agents`: the tabs that hold an agent, each as herdr tells it; every other tab holds a shell, which herdr reads as unknown */
const roster = (tabs: string[], agents: Record<string, AgentState> = {}, terminals: Record<string, string> = {}): SessionSnapshot => ({
  protocol: 22, version: "test", workspaces: [{ ...workspace, tab_count: tabs.length, pane_count: tabs.length }], layouts: [], agents: [],
  tabs: tabs.map((tabId, index) => ({ tab_id: tabId, workspace_id: "w1", label: "", number: index + 1, pane_count: 1, focused: false, agent_status: "idle" })),
  panes: tabs.map((tabId) => pane(tabId, agents[tabId], terminals[tabId])),
});

describe("closing several tabs from one tab's menu", () => {
  let page: Page;
  const browserGlobals = ["HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "CSS", "localStorage", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const saved = new Map(browserGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let fetch: Mock<typeof globalThis.fetch>;
  let closed: string[];
  let otherRequests: string[];
  let picked: string[];

  beforeEach(() => {
    clearOptimisticRoster();
    page = openPage();
    closed = [];
    otherRequests = [];
    picked = [];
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
      if (url.endsWith("/api/tab/close")) {
        closed.push((JSON.parse(typeof init?.body === "string" ? init.body : "null") as { tab_id: string }).tab_id);
      } else otherRequests.push(url);
      return Response.json({});
    }, { preconnect: globalThis.fetch.preconnect }));
  });

  afterEach(async () => {
    // the strip goes first: a store emptied under a drawn strip would draw it once more, after the test looked
    await page.render(null);
    setSidebarPins([]);
    clearOptimisticRoster();
    fetch.mockRestore();
    await page.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const draw = (shown: SessionSnapshot, open: string, props: Partial<TabStripProps> = {}) => page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
    createElement(TabStrip, { snapshot: shown, workspace: shown.workspaces[0]!, selectedPane: shown.panes.find((entry) => entry.tab_id === open)!, onSelectPane: (paneId: string) => { picked.push(paneId); }, onNewTab: () => {}, onNewTerminal: async () => {}, ...props }))));
  const menuIds = () => [...page.window.document.querySelectorAll(".row-menu button[data-item], .row-sheet button[data-item]")].map((item) => item.getAttribute("data-item"));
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
  // `run` and the answers to the closes it starts are one act, so nothing is drawn after the test looked
  const withCloses = (closes: number, run: () => void | Promise<void>) => act(async () => {
    const before = optimisticRoster.version();
    await run();
    await until(() => optimisticRoster.version() >= before + 2 * closes, `herdr's answers to ${closes} closes are taken`);
  });
  const pressMenu = (id: string, closes = 0) => withCloses(closes, () => {
    const item = page.window.document.querySelector(`.row-menu button[data-item="${id}"], .row-sheet button[data-item="${id}"]`);
    if (!item) throw new Error(`Missing menu item ${id}`);
    (item as unknown as HTMLButtonElement).click();
  });
  const dialogs = () => [...page.window.document.querySelectorAll('[role="alertdialog"]')];
  const answer = (yes: boolean, closes = 0) => withCloses(closes, () => {
    const [cancel, confirm] = [...dialogs()[0]!.querySelectorAll("button")] as unknown as HTMLButtonElement[];
    (yes ? confirm : cancel)!.click();
  });
  const asked = () => ({ title: dialogs()[0]?.querySelector("h2")?.textContent ?? "", body: dialogs()[0]?.querySelector("p")?.textContent ?? "" });
  const drawnTabs = () => [...page.container.querySelectorAll<HTMLElement>('[role="tab"]')].map((el) => el.dataset["tabId"]);
  const lock = (paneId: string): void => {
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentLocks: true, lockedAgents: [`local:${paneId}`] }));
    setSidebarPins([`local:${paneId}`]);
  };

  it("offers each bulk close only where it has a tab to close", async () => {
    await draw(roster(["t1", "t2", "t3"]), "t1");
    const first = await menuOf("t1");
    expect(first).toContain("close-others");
    expect(first).toContain("close-right");
    const last = await menuOf("t3");
    expect(last).toContain("close-others");
    expect(last).not.toContain("close-right");
    await page.render(null);
    await draw(roster(["t1"]), "t1");
    const alone = await menuOf("t1");
    expect(alone).not.toContain("close-others");
    expect(alone).not.toContain("close-right");
    expect(alone).toContain("close-tab");
  });

  it("asks before it closes anything, then closes every other tab through the tab close route and keeps the menu's own tab", async () => {
    await draw(roster(["t1", "t2", "t3"]), "t1");
    await menuOf("t2");
    await pressMenu("close-others");
    expect(dialogs()).toHaveLength(1);
    expect(closed).toEqual([]);
    await answer(true, 2);
    expect(closed).toEqual(["t1", "t3"]);
    expect(otherRequests).toEqual([]);
    expect(drawnTabs()).toEqual(["t2"]);
    expect(dialogs()).toHaveLength(0);
  });

  it("opens the tab that stays when the open tab is one of the closed", async () => {
    await draw(roster(["t1", "t2", "t3"]), "t1");
    await menuOf("t2");
    await pressMenu("close-others");
    await answer(true, 2);
    expect([...new Set(picked)]).toEqual(["t2:p"]);
  });

  it("closes the tabs drawn after the menu's tab and none before it", async () => {
    await draw(roster(["t1", "t2", "t3", "t4"]), "t1");
    await menuOf("t2");
    await pressMenu("close-right");
    await answer(true, 2);
    expect(closed).toEqual(["t3", "t4"]);
    expect(drawnTabs()).toEqual(["t1", "t2"]);
    expect(picked).toEqual([]);
  });

  it("closes no tab that came while the menu was open", async () => {
    await draw(roster(["t1", "t2", "t3"]), "t1");
    await menuOf("t1");
    // another device, or an agent's own tool, opens a tab whose agent has not said a word yet
    await draw(roster(["t1", "t2", "t3", "t4"], { t4: "idle" }), "t1");
    await pressMenu("close-right");
    expect(closed).toEqual([]);
    await answer(true, 2);
    expect(closed).toEqual(["t2", "t3"]);
    expect(drawnTabs()).toEqual(["t1", "t4"]);
  });

  it("closes no tab that moved to the right of the menu's tab while the menu was open", async () => {
    await draw(roster(["t1", "t2", "t3"]), "t2");
    await menuOf("t2");
    // another device moves t1 after t2
    await draw(roster(["t2", "t1", "t3"]), "t2");
    await pressMenu("close-right");
    expect(closed).toEqual([]);
    await answer(true, 1);
    expect(closed).toEqual(["t3"]);
    expect(drawnTabs()).toEqual(["t2", "t1"]);
  });

  it("closes, from the phone's tab list, only the tabs that were there when the list opened", async () => {
    const list = { sheet: page.window.document.body as unknown as HTMLElement, onSheetClose: () => {} };
    await draw(roster(["t1", "t2", "t3"]), "t1", list);
    await draw(roster(["t1", "t2", "t3", "t4"]), "t1", list);
    await pressMenu("close-others");
    await answer(true, 2);
    expect(closed).toEqual(["t2", "t3"]);
  });

  it("never closes a tab holding a locked agent, and offers nothing when only such tabs are left", async () => {
    lock("t2:p");
    await draw(roster(["t1", "t2", "t3"]), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    await answer(true, 1);
    expect(closed).toEqual(["t3"]);
    expect(drawnTabs()).toEqual(["t1", "t2"]);
    await page.render(null);
    clearOptimisticRoster();
    await draw(roster(["t1", "t2"]), "t1");
    const items = await menuOf("t1");
    expect(items).not.toContain("close-others");
    expect(items).not.toContain("close-right");
  });

  it("asks once, with how many tabs close and how many of them hold an agent: at work, at rest, with no status yet, or not named yet", async () => {
    await draw(roster(["t1", "t2", "t3", "t4", "t5", "t6"], { t2: "working", t3: "idle", t4: "unknown", t5: "unnamed" }), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    expect(closed).toEqual([]);
    expect(dialogs()).toHaveLength(1);
    const closing = 5, withAnAgent = 4;
    expect(asked().title).toContain(String(closing));
    expect(asked().body).toContain(String(withAnAgent));
    await answer(true, 5);
    expect(closed).toEqual(["t2", "t3", "t4", "t5", "t6"]);
    expect(dialogs()).toHaveLength(0);
    expect(drawnTabs()).toEqual(["t1"]);
  });

  it("asks about shells alone with no word of an agent, and asks all the same", async () => {
    await draw(roster(["t1", "t2", "t3", "t4"], { t1: "working" }), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    expect(closed).toEqual([]);
    expect(dialogs()).toHaveLength(1);
    await draw(roster(["t1", "t2", "t3", "t4"], { t1: "working", t3: "unnamed" }), "t1");
    const withAnAgent = asked().body;
    await draw(roster(["t1", "t2", "t3", "t4"], { t1: "working" }), "t1");
    expect(asked().body).not.toBe(withAnAgent);
  });

  it("closes nothing on a no", async () => {
    await draw(roster(["t1", "t2", "t3"], { t3: "working" }), "t1");
    await menuOf("t1");
    await pressMenu("close-right");
    expect(dialogs()).toHaveLength(1);
    await answer(false);
    expect(closed).toEqual([]);
    expect(dialogs()).toHaveLength(0);
    expect(drawnTabs()).toEqual(["t1", "t2", "t3"]);
  });

  it("says, while the question is open, what a yes closes now: a tab that left and an agent that started change its counts", async () => {
    await draw(roster(["t1", "t2", "t3", "t4", "t5"], { t2: "idle" }), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    const first = asked();
    expect(first.title).toContain("4");
    expect(first.body).toContain("1");
    // t5 closes elsewhere, and an agent starts in t3
    await draw(roster(["t1", "t2", "t3", "t4"], { t2: "idle", t3: "working" }), "t1");
    expect(dialogs()).toHaveLength(1);
    const closing = 3, withAnAgent = 2;
    expect(asked().title).toContain(String(closing));
    expect(asked().body).toContain(String(withAnAgent));
    await answer(true, 3);
    expect(closed).toEqual(["t2", "t3", "t4"]);
  });

  it("leaves a tab alone that came while the question was open", async () => {
    await draw(roster(["t1", "t2", "t3"], { t3: "working" }), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    const first = asked();
    await draw(roster(["t1", "t2", "t3", "t4"], { t3: "working" }), "t1");
    expect(asked()).toEqual(first);
    await answer(true, 2);
    expect(closed).toEqual(["t2", "t3"]);
    expect(drawnTabs()).toEqual(["t1", "t4"]);
  });

  it("leaves a tab alone that took the id of a tab the question was asked about", async () => {
    await draw(roster(["t1", "t2", "t3"], { t3: "working" }), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    expect(dialogs()).toHaveLength(1);
    // t3 was closed elsewhere and herdr gave its id to a new tab, at work too: the row reads the same, and is not
    await draw(roster(["t1", "t2", "t3"], { t3: "working" }, { t3: "another terminal" }), "t1");
    expect(dialogs()).toHaveLength(1);
    await answer(true, 1);
    expect(closed).toEqual(["t2"]);
  });

  it("asks about one tab under the title its own Close asks under", async () => {
    await draw(roster(["t1", "t2"], { t2: "working" }), "t1");
    await menuOf("t2");
    await pressMenu("close-tab");
    const ownTitle = asked().title;
    await answer(false);
    await menuOf("t1");
    await pressMenu("close-others");
    expect(closed).toEqual([]);
    expect(dialogs()).toHaveLength(1);
    expect(asked().title).toBe(ownTitle);
    await answer(true, 1);
    expect(closed).toEqual(["t2"]);
  });

  it("drops the question, closing nothing, once no tab it was asked about is left to close", async () => {
    await draw(roster(["t1", "t2"], { t2: "idle" }), "t1");
    await menuOf("t1");
    await pressMenu("close-others");
    expect(dialogs()).toHaveLength(1);
    // t2 closes elsewhere, and a new tab comes
    await draw(roster(["t1", "t3"]), "t1");
    expect(dialogs()).toHaveLength(0);
    expect(closed).toEqual([]);
    expect(drawnTabs()).toEqual(["t1", "t3"]);
  });

  it("takes the palette's request for the open tab, asks, and tells it was handled", async () => {
    let handled = 0;
    const shown = roster(["t1", "t2", "t3", "t4"]);
    await draw(shown, "t2", { closeRequest: null, onCloseHandled: () => { handled += 1; } });
    await draw(shown, "t2", { closeRequest: { machineId: "local", paneId: "t2:p", scope: "right" }, onCloseHandled: () => { handled += 1; } });
    expect(handled).toBe(1);
    expect(closed).toEqual([]);
    expect(dialogs()).toHaveLength(1);
    await answer(true, 2);
    expect(closed).toEqual(["t3", "t4"]);
  });

  it("gives a watching device no bulk close, by menu or by request", async () => {
    const shown = roster(["t1", "t2", "t3"]);
    await draw(shown, "t1", { closable: false });
    const items = await menuOf("t1");
    expect(items).not.toContain("close-others");
    expect(items).not.toContain("close-right");
    await draw(shown, "t1", { closable: false, closeRequest: { machineId: "local", paneId: "t1:p", scope: "others" }, onCloseHandled: () => {} });
    expect(dialogs()).toHaveLength(0);
    expect(closed).toEqual([]);
  });

  it("asks a lone tab that draws no row nothing for a bulk close, though its own Close still asks", async () => {
    const lone = roster(["t1"]);
    page.window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof page.window.matchMedia;
    const drawCanvas = (request: RenameRequest | null) => page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
      createElement(PaneCanvas, { snapshot: lone, pane: lone.panes[0]!, selectedPaneId: "t1:p", onSelect: () => {}, onChanged: () => {}, closeTabRequest: request, renderPane: () => createElement("div") }))));
    await drawCanvas(null);
    await drawCanvas({ machineId: "local", paneId: "t1:p", scope: "others" });
    expect(dialogs()).toHaveLength(0);
    await drawCanvas({ machineId: "local", paneId: "t1:p" });
    expect(dialogs()).toHaveLength(1);
    expect(closed).toEqual([]);
  });
});

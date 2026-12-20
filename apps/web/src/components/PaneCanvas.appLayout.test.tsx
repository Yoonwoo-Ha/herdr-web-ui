import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { Activity, act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { AppLayoutContext, appLayoutOf, type LayoutOffer } from "../lib/machineContext.tsx";
import { isLayoutResizing } from "../lib/resizeHold.ts";
import { RosterContext, RosterStore } from "../lib/rosterStore.ts";
import { PINNED_TABS_STORAGE_KEY, SettingsProvider } from "../lib/settings.ts";
import { BACK_QUERY } from "../lib/sheetHistory.ts";
import { setSidebarPins } from "../lib/sidebarPins.ts";
import { tabPinKey } from "../lib/tabPins.ts";
import { usageCounters } from "../lib/usageCounters.ts";
import type { RowMenuItem } from "./RowMenu.tsx";

import { PaneCanvas } from "./PaneCanvas.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const APP_CORE = appLayoutOf({ version: "0.1.17", protocol: 22, runtime: "herdr-core" });
const OVIS_CORE = appLayoutOf({ version: "0.1.17", protocol: 22, runtime: "herdr-core", layout: { rename: true, split: true, move: true, arrange: true, worktrees: true } });

const pane = (id: string, label?: string): HerdrPane =>
  ({ pane_id: id, workspace_id: "w1", tab_id: "t1", terminal_id: `${id}:term`, revision: 1, focused: id === "p1", agent_status: "idle", label }) as HerdrPane;
const snapshot: SessionSnapshot = {
  protocol: 22, version: "test", agents: [],
  workspaces: [{ workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 2, focused: true, agent_status: "idle", worktree: null }],
  tabs: [{ tab_id: "t1", workspace_id: "w1", label: "", number: 1, pane_count: 2, focused: true, agent_status: "idle" }],
  panes: [pane("p1", "named"), pane("p2")],
  layouts: [{
    tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 100, height: 40 },
    panes: [{ pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 50, height: 40 } }, { pane_id: "p2", focused: false, rect: { x: 50, y: 0, width: 50, height: 40 } }],
    splits: [{ id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 40 } }],
  }],
};

describe("the pane canvas on a PC the Herdr app lays out", () => {
  let page: Page;
  let phone = false;
  let mediaListeners = new Set<() => void>();

  beforeEach(() => {
    page = openPage();
    phone = false;
    mediaListeners = new Set();
    // This fixture draws the phone layout without a browser history that can finish a sheet's Back.
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => {
      const mql = {
        get matches() { return phone && query !== BACK_QUERY; },
        media: query,
        addEventListener(_type: string, listener: (event: { matches: boolean; media: string }) => void) {
          const wrapped = () => listener({ matches: mql.matches, media: query });
          (listener as { _wrapped?: () => void })._wrapped = wrapped;
          mediaListeners.add(wrapped);
        },
        removeEventListener(_type: string, listener: (event: { matches: boolean; media: string }) => void) {
          const wrapped = (listener as { _wrapped?: () => void })._wrapped;
          if (wrapped) mediaListeners.delete(wrapped);
        },
      };
      return mql;
    } });
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
    Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: () => {} });
    Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    page.setGlobals({ localStorage: page.window.localStorage });
  });

  afterEach(async () => {
    await page.close();
  });

  let actions: (target: HerdrPane) => RowMenuItem[] = () => [];
  /** what the canvas's onChanged calls: a test that waits for a layout call to be answered sets it */
  let changed = () => {};
  /** a press on `button`, awaited until the canvas tells the layout changed */
  const pressUntilChanged = (button: HTMLButtonElement) => act(async () => {
    const told = Promise.withResolvers<void>();
    changed = () => told.resolve();
    button.click();
    await told.promise;
    changed = () => {};
  });
  let actionsRef: { current: ((target: HerdrPane, options?: { counted?: boolean }) => RowMenuItem[]) | null } = { current: null };
  async function draw(offer: LayoutOffer, drawn: SessionSnapshot = snapshot, watching = false, renderPane: Parameters<typeof PaneCanvas>[0]["renderPane"] = () => null): Promise<(target: HerdrPane) => string[]> {
    actionsRef = { current: null };
    actions = (target) => actionsRef.current!(target);
    await page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: offer },
        createElement(PaneCanvas, { snapshot: drawn, pane: drawn.panes[0] as HerdrPane, selectedPaneId: "p1", onSelect: () => {}, onChanged: () => changed(), renderPane, actionsRef,
          onNewTab: () => {}, onNewTerminal: async () => {}, onMoveToWorkspace: async () => {}, watching }))));
    return (target) => actionsRef.current!(target).map((item) => item.id);
  }
  const dividers = () => page.container.querySelectorAll('[role="separator"]').length;

  it("retains a rename draft across background panel coverage and discards it after the device loses drive", async () => {
    const pane = snapshot.panes[0]!;
    const target = { current: null } as typeof actionsRef;
    const show = (hidden: boolean, watching = false) => page.render(
      <SettingsProvider><AppLayoutContext.Provider value={TUI}>
        <Activity mode={hidden ? "hidden" : "visible"}>
          <PaneCanvas snapshot={snapshot} pane={pane} selectedPaneId={pane.pane_id} onSelect={() => {}} onChanged={() => {}}
            renderPane={() => null} actionsRef={target} watching={watching} />
        </Activity>
      </AppLayoutContext.Provider></SettingsProvider>,
    );
    const rename = async () => {
      await act(async () => { target.current!(pane).find(item => item.id === "rename")!.run(); });
      return document.querySelector<HTMLInputElement>(".pane-rename-form input")!;
    };
    await show(false);
    await page.type(await rename(), "Review draft");
    await show(true);
    await show(false);
    expect((await rename()).value).toBe("Review draft");
    await show(true);
    await show(false, true);
    expect(document.querySelector(".pane-rename-form")).toBeNull();
    await show(false);
    expect((await rename()).value).toBe("named");
  });

  it("offers a TUI PC's panes their name, swap, split and zoom items, and a divider to drag", async () => {
    const itemsOf = await draw(TUI);
    expect(itemsOf(snapshot.panes[0] as HerdrPane)).toEqual(["rename", "clear-name", "split-right", "split-down", "zoom", "close"]);
    expect(itemsOf(snapshot.panes[1] as HerdrPane)).toEqual(["rename", "swap-focused", "split-right", "split-down", "zoom", "close"]);
    expect(dividers()).toBe(1);
  });

  it("offers no split on a core whose layout Ovis keeps for a pane in a tab of its own terminal (#2806)", async () => {
    const own: SessionSnapshot = { ...snapshot, panes: [{ ...pane("p1", "named"), own_tab: true }, pane("p2")] };
    const itemsOf = await draw(OVIS_CORE, own);
    expect(itemsOf(own.panes[0] as HerdrPane)).toEqual(["rename", "clear-name", "zoom", "close"]);
    expect(itemsOf(own.panes[1] as HerdrPane)).toEqual(["rename", "swap-focused", "split-right", "split-down", "zoom", "close"]);
  });

  // p1 and p2 in w1's first tab, p4 and p5 in its tab "logs", p3 alone in workspace "api"
  const tabbed: SessionSnapshot = {
    ...snapshot,
    workspaces: [{ ...snapshot.workspaces[0]!, tab_count: 2, pane_count: 4 }, { ...snapshot.workspaces[0]!, workspace_id: "w2", label: "api", active_tab_id: "t2", number: 2, focused: false, tab_count: 1, pane_count: 1 }],
    tabs: [snapshot.tabs[0]!, { ...snapshot.tabs[0]!, tab_id: "t3", label: "logs", number: 2, focused: false }, { ...snapshot.tabs[0]!, tab_id: "t2", workspace_id: "w2", focused: false, pane_count: 1 }],
    panes: [pane("p1", "named"), pane("p2"), { ...pane("p3", "server"), workspace_id: "w2", tab_id: "t2" } as HerdrPane, { ...pane("p4", "tests"), tab_id: "t3" } as HerdrPane, { ...pane("p5", "watch"), tab_id: "t3" } as HerdrPane],
  };
  const moving = async (answer: object): Promise<{ bodies: unknown[]; restore: () => void }> => {
    const bodies: unknown[] = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/pane/move") && typeof init?.body === "string") bodies.push(JSON.parse(init.body));
      return Response.json(answer);
    }, { preconnect: globalThis.fetch.preconnect }));
    return { bodies, restore: () => fetch.mockRestore() };
  };
  const bringRows = () => [...document.querySelectorAll<HTMLButtonElement>('.row-menu button[data-item^="bring:"]')];
  const openBring = (target: HerdrPane) => act(async () => { actions(target).find((item) => item.id === "bring-pane")!.run(); });

  it("brings a pane of another tab right of a pane from its menu, its workspace's tabs listed first", async () => {
    const itemsOf = await draw(TUI, tabbed);
    expect(itemsOf(tabbed.panes[1] as HerdrPane)).toEqual(["rename", "swap-focused", "split-right", "split-down", "bring-pane", "zoom", "close"]);
    const { bodies, restore } = await moving({ ok: true, changed: true, reason: null });
    try {
      await openBring(tabbed.panes[1] as HerdrPane);
      expect(bringRows().map((row) => [row.dataset["item"], row.querySelector(".menu-item-main")?.textContent, row.querySelector(".menu-item-hint")?.textContent]))
        .toEqual([["bring:p4", "tests", "logs"], ["bring:p5", "watch", "logs"], ["bring:p3", "server", "api"]]);
      await pressUntilChanged(bringRows()[2]!);
    } finally {
      restore();
    }
    expect(bodies).toEqual([{ pane_id: "p3", target_pane_id: "p2", side: "right" }]);
    expect(page.container.querySelector(".pane-canvas-error")).toBeNull();
  });

  // a lone tab with no row leaves it out with the splits (the phone cases below)
  it("offers Bring pane here… only where the PC splits and moves panes, the pane splits, and there is another tab", async () => {
    expect((await draw(TUI))(snapshot.panes[0] as HerdrPane)).not.toContain("bring-pane");
    await page.render(null);
    expect((await draw(APP_CORE, tabbed))(tabbed.panes[0] as HerdrPane)).not.toContain("bring-pane");
    await page.render(null);
    const own: SessionSnapshot = { ...tabbed, panes: [{ ...tabbed.panes[0]!, own_tab: true }, ...tabbed.panes.slice(1)] };
    expect((await draw(OVIS_CORE, own))(own.panes[0] as HerdrPane)).not.toContain("bring-pane");
  });

  it("closes the picker when another client moves its pane to another tab, so it never lists or moves for a tab out of view", async () => {
    await draw(TUI, tabbed);
    await openBring(tabbed.panes[1] as HerdrPane);
    expect(bringRows()).toHaveLength(3);
    const moved: SessionSnapshot = { ...tabbed, panes: tabbed.panes.map((item) => item.pane_id === "p2" ? { ...item, tab_id: "t3" } as HerdrPane : item) };
    await draw(TUI, moved);
    expect(bringRows()).toHaveLength(0);
  });

  it("says a PC whose bridge moves no pane between tabs does not offer it yet", async () => {
    await draw(TUI, tabbed);
    const { restore } = await moving({ ok: true, changed: false, reason: "cross_tab" });
    try {
      await openBring(tabbed.panes[1] as HerdrPane);
      await pressUntilChanged(bringRows()[0]!);
    } finally {
      restore();
    }
    expect(page.container.querySelector(".pane-canvas-error")?.textContent).toContain("This PC's bridge does not offer this yet");
  });

  it("gives a lone tab with no row (a cramped phone) the row's menu, for the header's More menu, and no pane ellipsis", async () => {
    phone = true;
    const itemsOf = await draw(TUI);
    expect(itemsOf(snapshot.panes[0] as HerdrPane)).toEqual(["pane:p1", "pane:p2", "rename", "clear-name", "close", "new-terminal", "new-agent-tab", "rename-tab", "close-tab"]);
    const heads = [...page.container.querySelectorAll('[class="pane-frame-head"]')];
    expect(heads.map((head) => head.parentElement?.getAttribute("data-layout-pane"))).toEqual(["p2"]);
  });

  const movable: SessionSnapshot = {
    ...snapshot,
    workspaces: [{ ...snapshot.workspaces[0]!, pane_count: 1 }, { ...snapshot.workspaces[0]!, workspace_id: "w2", label: "w2", active_tab_id: "t2", number: 2, focused: false }],
    tabs: [{ ...snapshot.tabs[0]!, pane_count: 1 }, { ...snapshot.tabs[0]!, tab_id: "t2", workspace_id: "w2", focused: false }],
    panes: [pane("p1"), { ...pane("p3"), workspace_id: "w2", tab_id: "t2" } as HerdrPane],
    layouts: [],
  };

  it("gives a lone one-pane tab with no row Move to workspace and Close tab, as the row's menu does", async () => {
    phone = true;
    const itemsOf = await draw(TUI, movable);
    expect(itemsOf(movable.panes[0] as HerdrPane)).toEqual(["rename", "close", "new-terminal", "move-workspace", "new-agent-tab", "rename-tab", "close-tab"]);
  });

  it("names the tab in Move to workspace… and Close tab as the snapshot does now, so a rename that lands after they opened shows", async () => {
    phone = true;
    await draw(TUI, movable);
    const run = (id: string) => act(async () => { actions(movable.panes[0] as HerdrPane).find((item) => item.id === id)!.run(); });
    const renamed: SessionSnapshot = { ...movable, tabs: movable.tabs.map((tab) => tab.tab_id === "t1" ? { ...tab, label: "Duo tab" } : tab) };
    const menuTitle = () => document.querySelector(".row-sheet, .row-menu")?.getAttribute("aria-label");
    await run("move-workspace");
    expect(menuTitle()).toContain("Tab 1");
    await draw(TUI, renamed);
    expect(menuTitle()).toContain("Duo tab");
    expect(menuTitle()).not.toContain("Tab 1");
    await page.render(null);
    await draw(TUI, movable);
    const dialogTitle = () => document.querySelector('[role="alertdialog"]')?.textContent ?? "";
    await run("close-tab");
    expect(dialogTitle()).toContain("Tab 1");
    await draw(TUI, renamed);
    expect(dialogTitle()).toContain("Duo tab");
    expect(dialogTitle()).not.toContain("Tab 1");
  });

  it("keeps a lone tab with no row on a PC the Herdr app lays out to Close tab, with no move or rename", async () => {
    phone = true;
    const itemsOf = await draw(APP_CORE, movable);
    expect(itemsOf(movable.panes[0] as HerdrPane)).toEqual(["close", "new-terminal", "new-agent-tab", "close-tab"]);
  });

  it("gives a lone tab with no row on a core whose layout Ovis keeps the same menu as herdr's TUI", async () => {
    phone = true;
    const itemsOf = await draw(OVIS_CORE, movable);
    expect(itemsOf(movable.panes[0] as HerdrPane)).toEqual(["rename", "close", "new-terminal", "move-workspace", "new-agent-tab", "rename-tab", "close-tab"]);
  });

  it("leaves no actions behind for the header's menu once the canvas is gone", async () => {
    const actionsRef: { current: ((target: HerdrPane) => RowMenuItem[]) | null } = { current: null };
    await page.render(createElement(SettingsProvider, null, createElement(PaneCanvas, { snapshot, pane: snapshot.panes[0] as HerdrPane, selectedPaneId: "p1", onSelect: () => {}, onChanged: () => {}, renderPane: () => null, actionsRef })));
    expect(actionsRef.current).not.toBeNull();
    await page.render(null);
    expect(actionsRef.current).toBeNull();
  });

  it("keeps the row's own menu where a lone tab's row is drawn", async () => {
    const itemsOf = await draw(TUI);
    expect(itemsOf(snapshot.panes[0] as HerdrPane)).not.toContain("new-terminal");
    expect([...page.container.querySelectorAll('[class="pane-frame-head"]')]).toHaveLength(2);
  });

  const click = (button: HTMLButtonElement, detail: number) => act(async () => {
    button.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, cancelable: true, detail }) as unknown as MouseEvent);
  });
  const zoomButtons = () => [...page.container.querySelectorAll<HTMLButtonElement>('button[class="icon-button pane-frame-zoom"]')];
  const frameOf = (id: string) => page.one(`section[data-layout-pane="${id}"]`);
  const zoomed: SessionSnapshot = { ...snapshot, layouts: [{ ...snapshot.layouts[0]!, zoomed: true }] };

  it("draws a Zoom pane button on each split pane's title, which zooms that pane (#2037)", async () => {
    await draw(TUI);
    expect(zoomButtons().map((button) => button.getAttribute("aria-label"))).toEqual(["Zoom pane", "Zoom pane"]);
    const bodies: unknown[] = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (_input: string | URL | Request, init?: RequestInit) => {
      if (typeof init?.body === "string") bodies.push(JSON.parse(init.body));
      return Response.json({ zoomed: true });
    }, { preconnect: globalThis.fetch.preconnect }));
    try {
      await click(zoomButtons()[1]!, 0);
    } finally {
      fetch.mockRestore();
    }
    expect(bodies).toEqual([{ pane_id: "p2", mode: "on" }]);
  });

  it("moves the typing into the pane whose zoom a mouse clicked, never leaving it in another pane (#2037)", async () => {
    const focused: string[] = [];
    await draw(TUI, snapshot, false, (target) => target === null ? null : createElement("textarea", {
      className: "xterm-helper-textarea", onFocus: () => focused.push(`${target.pane_id} terminal`),
    }));
    const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => Response.json({ zoomed: true }), { preconnect: globalThis.fetch.preconnect }));
    try {
      await click(zoomButtons()[1]!, 1);
      await act(async () => { page.one('[data-layout-pane="p2"] textarea').blur(); });
      await click(zoomButtons()[1]!, 0);
    } finally {
      fetch.mockRestore();
    }
    expect(focused).toEqual(["p2 terminal"]);
  });

  it("keeps a zoomed pane's title row, with Unzoom pane, so the hidden panes are one click away (#2037)", async () => {
    await draw(TUI, zoomed);
    expect(frameOf("p1").className).not.toContain("is-single");
    expect(zoomButtons().filter((button) => button.getAttribute("aria-label") === "Unzoom pane")).toHaveLength(1);
  });

  it("draws no zoom button where panes are shown one at a time, or the Herdr app lays them out", async () => {
    phone = true;
    await draw(TUI);
    expect(zoomButtons()).toHaveLength(0);
    expect(closeButtons()).toHaveLength(0);
    phone = false;
    await page.render(null);
    await draw(APP_CORE);
    expect(zoomButtons()).toHaveLength(0);
    expect(closeButtons()).toHaveLength(0);
  });

  const closeButtons = () => [...page.container.querySelectorAll<HTMLButtonElement>('button[class="icon-button pane-frame-close"]')];
  const headButtons = (id: string) => [...frameOf(id).querySelectorAll("button")].map((button) => button.className);
  let pressedFocus = 0;
  async function pressClose(drawn: SessionSnapshot, id: string, detail = 1): Promise<unknown[]> {
    await draw(TUI, drawn);
    pressedFocus = 0;
    const bodies: unknown[] = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/pane/close") && typeof init?.body === "string") bodies.push(JSON.parse(init.body));
      return Response.json({});
    }, { preconnect: globalThis.fetch.preconnect }));
    try {
      const button = closeButtons()[drawn.panes.findIndex((item) => item.pane_id === id)]!;
      const focus = spyOn(button, "focus");
      try { await click(button, detail); } finally {
        pressedFocus = focus.mock.calls.length;
        focus.mockRestore();
      }
    } finally {
      fetch.mockRestore();
    }
    return bodies;
  }
  const asking = () => document.querySelectorAll(".modal.confirm-dialog");

  it("ends each split pane's title with Close pane, Zoom pane just left of it, zoomed or not", async () => {
    await draw(TUI);
    for (const id of ["p1", "p2"]) expect(headButtons(id)).toEqual(["icon-button pane-frame-menu", "icon-button pane-frame-zoom", "icon-button pane-frame-close"]);
    expect(closeButtons().map((button) => [button.getAttribute("aria-label"), button.title])).toEqual([["Close pane", "Close pane"], ["Close pane", "Close pane"]]);
    await page.render(null);
    await draw(TUI, zoomed);
    expect(headButtons("p1")).toEqual(["icon-button pane-frame-menu", "icon-button pane-frame-zoom", "icon-button pane-frame-close"]);
  });

  it("closes an idle pane from its title's Close at once, as the menu's Close does", async () => {
    expect(await pressClose(snapshot, "p2")).toEqual([{ pane_id: "p2" }]);
    expect(asking()).toHaveLength(0);
  });

  it("asks before the title's Close stops a working, blocked or background agent, as the menu's Close does", async () => {
    for (const state of [{ agent_status: "working" }, { agent_status: "blocked" }, { agent_status: "done", background_wait: true }] as const) {
      const busy: SessionSnapshot = { ...snapshot, panes: [snapshot.panes[0]!, { ...snapshot.panes[1]!, ...state }] };
      expect(await pressClose(busy, "p2")).toEqual([]);
      expect(asking()).toHaveLength(1);
      // the pressed Close holds the focus before the confirmation opens, so Cancel hands it back there (Safari focuses no clicked button)
      expect(pressedFocus).toBe(1);
      await page.render(null);
    }
  });

  it("asks before Close pane takes the last pane of a pinned tab, and closes the last pane of another tab at once", async () => {
    // two tabs of one pane each: a tab closes with its last pane
    const two: SessionSnapshot = {
      ...snapshot, layouts: [],
      tabs: ["t1", "t2"].map((tab_id, index) => ({ ...snapshot.tabs[0]!, tab_id, number: index + 1, pane_count: 1, focused: index === 0 })),
      panes: [pane("p1", "named"), { ...pane("p2"), tab_id: "t2" }],
    };
    page.window.localStorage.setItem(PINNED_TABS_STORAGE_KEY, JSON.stringify([tabPinKey("local", two.panes[0]!)]));
    const bodies: unknown[] = [];
    using _fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/pane/close") && typeof init?.body === "string") bodies.push(JSON.parse(init.body));
      return Response.json({});
    }, { preconnect: globalThis.fetch.preconnect }));
    await draw(TUI, two);
    const closeOf = (target: HerdrPane) => actionsRef.current!(target, { counted: false }).find((item) => item.id === "close")!;
    await act(async () => { closeOf(two.panes[0] as HerdrPane).run(); });
    expect(bodies).toEqual([]);
    expect(asking()).toHaveLength(1);
    const saidOfPinned = asking()[0]!.querySelector("p")?.textContent;
    await page.render(null);
    await draw(TUI, two);
    await act(async () => { closeOf(two.panes[1] as HerdrPane).run(); });
    expect(bodies).toEqual([{ pane_id: "p2" }]);
    expect(asking()).toHaveLength(0);
    // the question of a pane at work, in a tab that is not pinned, says another thing: it closes no pinned tab
    await page.render(null);
    const atWork: SessionSnapshot = { ...two, panes: [two.panes[0]!, { ...two.panes[1]!, agent_status: "working" }] };
    await draw(TUI, atWork);
    await act(async () => { closeOf(atWork.panes[1] as HerdrPane).run(); });
    expect(asking()).toHaveLength(1);
    expect(asking()[0]!.querySelector("p")?.textContent).not.toBe(saidOfPinned);
  });

  it("closes nothing on a double click's second press, which may land on the neighbour that took the corner", async () => {
    expect(await pressClose(snapshot, "p2", 2)).toEqual([]);
    expect(asking()).toHaveLength(0);
  });

  it("closes no second pane of a workspace until the roster has dropped the first, then asks for its last one (#3286)", async () => {
    await draw(TUI);
    const bodies: unknown[] = [];
    using _fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/pane/close") && typeof init?.body === "string") bodies.push(JSON.parse(init.body));
      return Response.json({});
    }, { preconnect: globalThis.fetch.preconnect }));
    const closeOf = (id: string) => actions(snapshot.panes.find((item) => item.pane_id === id)!).find((item) => item.id === "close")!;
    await act(async () => { closeOf("p2").run(); });
    await act(async () => { closeOf("p1").run(); });
    await act(async () => { closeOf("p2").run(); });
    expect(bodies).toEqual([{ pane_id: "p2" }]);
    expect(asking()).toHaveLength(0);
    const after: SessionSnapshot = { ...snapshot, panes: [snapshot.panes[0]!] };
    await page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
      createElement(PaneCanvas, { snapshot: after, pane: after.panes[0] as HerdrPane, selectedPaneId: "p1", onSelect: () => {}, onChanged: () => {}, renderPane: () => null, actionsRef }))));
    await act(async () => { actions(after.panes[0]!).find((item) => item.id === "close")!.run(); });
    expect(bodies).toEqual([{ pane_id: "p2" }]);
    expect(asking()).toHaveLength(1);
  });

  it("shows a watching device the title's Close, which it cannot use", async () => {
    await draw(TUI, snapshot, true);
    expect(closeButtons().map((button) => button.disabled)).toEqual([true, true]);
  });

  it("offers no Close for a locked pinned agent, nor Close tab for the tab it is in (#2432)", async () => {
    phone = true;
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentLocks: true, lockedAgents: ["local:p1"] }));
    setSidebarPins(["local:p1"]);
    try {
      const itemsOf = await draw(TUI);
      expect(itemsOf(snapshot.panes[0] as HerdrPane)).toEqual(["pane:p1", "pane:p2", "rename", "clear-name", "unlock", "new-terminal", "new-agent-tab", "rename-tab"]);
      expect(itemsOf(snapshot.panes[1] as HerdrPane)).toContain("close");
      expect(itemsOf(snapshot.panes[1] as HerdrPane)).not.toContain("close-tab");
      phone = false;
      await page.render(null);
      await draw(TUI);
      expect(headButtons("p1")).toEqual(["icon-button pane-frame-menu", "icon-button pane-frame-zoom"]);
      expect(headButtons("p2")).toContain("icon-button pane-frame-close");
    } finally {
      setSidebarPins([]);
    }
  });

  it("unlocks a locked pane from its own menu, which stays when its agent left the Agents list (#2977)", async () => {
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentLocks: true, lockedAgents: ["local:p1", "local:p9"] }));
    setSidebarPins(["local:p1", "local:p9"]);
    try {
      const itemsOf = await draw(TUI);
      const unlock = actions(snapshot.panes[0] as HerdrPane).find((item) => item.id === "unlock");
      expect(unlock?.disabled).toBeFalsy();
      await act(async () => unlock!.run());
      expect(itemsOf(snapshot.panes[0] as HerdrPane)).toContain("close");
      expect(JSON.parse(page.window.localStorage.getItem("ovis:settings") ?? "{}").lockedAgents).toEqual(["local:p9"]);
    } finally {
      setSidebarPins([]);
    }
  });

  it("shows a watching device the pane's Unlock, which it cannot use", async () => {
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ agentLocks: true, lockedAgents: ["local:p1"] }));
    setSidebarPins(["local:p1"]);
    try {
      await draw(TUI, snapshot, true);
      expect(actions(snapshot.panes[0] as HerdrPane).find((item) => item.id === "unlock")?.disabled).toBe(true);
    } finally {
      setSidebarPins([]);
    }
  });

  it("leaves a core PC's panes to the Herdr app: Close pane stays, no divider is drawn", async () => {
    const itemsOf = await draw(APP_CORE);
    expect(itemsOf(snapshot.panes[0] as HerdrPane)).toEqual(["close"]);
    expect(itemsOf(snapshot.panes[1] as HerdrPane)).toEqual(["close"]);
    expect(dividers()).toBe(0);
  });

  it("counts its Close pane as the menu's only when the menu was pressed, and closes even when the count fails", async () => {
    await draw(OVIS_CORE);
    const told: string[] = [];
    using counting = spyOn(usageCounters, "paneUse").mockImplementation((name) => { told.push(name); });
    const close = (options?: { counted?: boolean }) => actionsRef.current!(snapshot.panes[1] as HerdrPane, options).find((item) => item.id === "close")!;
    await act(async () => { close({ counted: false }).run(); });
    expect(told).toEqual([]);
    counting.mockImplementation(() => { throw new Error("storage full"); });
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try { await act(async () => { expect(() => close().run()).not.toThrow(); }); } finally { logged.mockRestore(); }
    counting.mockImplementation((name) => { told.push(name); });
    await act(async () => { close().run(); });
    expect(told).toEqual(["close_pane_by_menu"]);
  });

  const area = { x: 0, y: 0, width: 1000, height: 400 };
  const separators = () => [...page.container.querySelectorAll<HTMLDivElement>('[role="separator"]')];
  const values = () => separators().map(el => el.getAttribute("aria-valuenow"));

  function wireDividers() {
    for (const canvas of page.container.querySelectorAll<HTMLDivElement>(".pane-canvas")) {
      Object.defineProperty(canvas, "getBoundingClientRect", {
        configurable: true, value: () => ({ ...area, left: 0, top: 0, right: area.width, bottom: area.height, toJSON: () => ({}) }),
      });
    }
    for (const divider of separators()) {
      const captured = new Set<number>();
      divider.setPointerCapture = id => { captured.add(id); };
      divider.hasPointerCapture = id => captured.has(id);
      divider.releasePointerCapture = id => { captured.delete(id); };
    }
  }

  function pointer(index: number, type: string, pointerId: number, clientX: number, clientY = 200) {
    const event = new page.window.PointerEvent(type, { bubbles: true, button: 0, pointerId, clientX, clientY });
    separators()[index]!.dispatchEvent(event as unknown as Event);
  }

  function drag(id: number, fromX: number, toX: number, index = 0) {
    act(() => {
      pointer(index, "pointerdown", id, fromX);
      pointer(index, "pointerup", id, toX);
    });
  }

  const arrowRight = () => act(() => {
    separators()[0]!.dispatchEvent(new page.window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }) as unknown as Event);
  });

  /** Each ratio POST waits for its own reply. Other requests complete immediately. */
  function holdWrites() {
    type Write = { tab_id: string; path: boolean[]; ratio: number };
    const requests: (Write & { resolve: (response: Response) => void })[] = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith("/layout/ratio")) return Promise.resolve(Response.json({ ok: true }));
      if (typeof init?.body !== "string") throw new Error("Missing split ratio body");
      const { promise, resolve } = Promise.withResolvers<Response>();
      requests.push({ ...JSON.parse(init.body) as Write, resolve });
      return promise;
    }, { preconnect: globalThis.fetch.preconnect }));
    return {
      requests,
      sent: () => requests.map(r => Math.round(r.ratio * 100)),
      finish: (index: number, status = 200) => act(async () => {
        requests[index]!.resolve(Response.json({ ok: status === 200 }, { status }));
      }),
      [Symbol.dispose]() {
        for (const req of requests) req.resolve(Response.json({ ok: true }));
        fetch.mockRestore();
      },
    };
  }

  function split(ratio: number, child?: number): SessionSnapshot {
    const left = Math.round(area.width * ratio);
    const right = { ...area, x: left, width: area.width - left };
    const top = Math.round(area.height * (child ?? 1));
    const layout = snapshot.layouts[0]!;
    const result: SessionSnapshot = {
      ...snapshot, tabs: [...snapshot.tabs], panes: [...snapshot.panes],
      layouts: [{
        ...layout, area,
        panes: [
          { pane_id: "p1", focused: true, rect: { ...area, width: left } },
          { pane_id: "p2", focused: false, rect: { ...right, height: top } },
        ],
        splits: [{ ...layout.splits[0]!, ratio, rect: area }],
      }],
    };
    if (child !== undefined) {
      result.panes.push(pane("p3"));
      result.layouts[0]!.panes.push({ pane_id: "p3", focused: false, rect: { ...right, y: top, height: area.height - top } });
      result.layouts[0]!.splits.push({ id: "split_1_1", direction: "down", ratio: child, rect: right });
    }
    return result;
  }

  it("releases the global layout resize hold when a dragged divider unmounts across narrow mode or arrange changes", async () => {
    await draw(TUI);
    expect(isLayoutResizing()).toBe(false);
    wireDividers();
    act(() => pointer(0, "pointerdown", 1, 50, 20));
    expect(isLayoutResizing()).toBe(true);

    // Crossing the 768px breakpoint hides split dividers without changing layout topology.
    act(() => {
      phone = true;
      for (const listener of [...mediaListeners]) listener();
    });
    expect(dividers()).toBe(0);
    expect(isLayoutResizing()).toBe(false);

    // Restoring desktop width and losing arrange capability mid-drag also releases the hold.
    act(() => {
      phone = false;
      for (const listener of [...mediaListeners]) listener();
    });
    expect(dividers()).toBe(1);
    wireDividers();
    act(() => pointer(0, "pointerdown", 1, 50, 20));
    expect(isLayoutResizing()).toBe(true);

    await draw(APP_CORE);
    expect(dividers()).toBe(0);
    expect(isLayoutResizing()).toBe(false);
  });

  it("ignores secondary pointers and their capture loss while a split drag is active", async () => {
    using writes = holdWrites();
    await draw(TUI);
    wireDividers();
    act(() => pointer(0, "pointerdown", 1, 500));
    expect(isLayoutResizing()).toBe(true);
    for (const type of ["pointerdown", "lostpointercapture", "pointercancel"]) {
      act(() => pointer(0, type, 2, 600));
      expect(isLayoutResizing()).toBe(true);
    }
    act(() => pointer(0, "pointerup", 1, 300));
    expect(isLayoutResizing()).toBe(false);
    expect(writes.requests).toHaveLength(1);
    expect(writes.requests[0]!.ratio).toBeCloseTo(0.3, 4);
    await writes.finish(0);
  });

  it("keeps both split previews as a nested drag starts and each snapshot arrives", async () => {
    using writes = holdWrites();
    await draw(TUI, split(0.5, 0.5));
    wireDividers();
    drag(1, 500, 300);
    expect(values()).toEqual(["30", "50"]);
    act(() => pointer(1, "pointerdown", 2, 600));
    expect(values()[0]).toBe("30");
    act(() => pointer(1, "pointerup", 2, 600, 280));
    expect(values()).toEqual(["30", "70"]);
    expect(writes.requests.map(r => r.path)).toEqual([[], [true]]);
    expect(writes.sent()).toEqual([30, 70]);
    for (const [index, child] of [0.5, 0.7].entries()) {
      await writes.finish(index);
      await draw(TUI, split(0.3, child));
      expect(values()).toEqual(["30", "70"]);
    }
  });

  it.each(["failed", "settled", "superseded"])("reconciles a split write %s behind the background panel", async outcome => {
    using writes = holdWrites();
    const store = new RosterStore();
    let changes = 0;
    const show = (hidden: boolean, ratio = 0.5) => {
      const original = snapshot.layouts[0]!;
      const drawn = { ...snapshot, layouts: [{ ...original, splits: [{ ...original.splits[0]!, ratio }] }] };
      return page.render(
        <RosterContext.Provider value={store}><SettingsProvider><AppLayoutContext.Provider value={TUI}>
          <Activity mode={hidden ? "hidden" : "visible"}>
            <PaneCanvas snapshot={drawn} pane={drawn.panes[0]!} selectedPaneId="p1" onSelect={() => {}}
              onChanged={() => { changes++; }} renderPane={() => null} />
          </Activity>
        </AppLayoutContext.Provider></SettingsProvider></RosterContext.Provider>,
      );
    };
    await show(false);
    arrowRight();
    expect(values()[0]).toBe("55");
    if (outcome === "superseded") {
      // No matching tab in the store while covered. The queue must withdraw the second preview.
      arrowRight();
      expect(values()[0]).toBe("60");
    }
    await show(true);
    await writes.finish(0, outcome === "failed" ? 409 : 200);
    expect(writes.sent()).toEqual([55]);
    expect(changes).toBe(0);
    await show(false);
    expect(values()[0]).toBe(outcome === "settled" ? "55" : "50");
    // A later authoritative update supersedes a completed preview even if the ack came while hidden.
    await show(false, 0.4);
    expect(values()[0]).toBe("40");
  });

  it("serializes drags on one divider and ignores stale snapshots before and after the last reply", async () => {
    using writes = holdWrites();
    await draw(TUI, split(0.5));
    wireDividers();
    drag(1, 500, 300);
    expect(writes.sent()).toEqual([30]);
    expect(values()).toEqual(["30"]);
    drag(2, 300, 600);
    drag(3, 600, 700);
    expect(writes.sent()).toEqual([30]);
    expect(values()).toEqual(["70"]);
    await writes.finish(0);
    expect(writes.sent()).toEqual([30, 70]);
    await draw(TUI, split(0.3));
    expect(values()).toEqual(["70"]);
    await writes.finish(1);
    expect(values()).toEqual(["70"]);
    for (const ratio of [0.3, 0.7]) {
      await draw(TUI, split(ratio));
      expect(values()).toEqual(["70"]);
    }
  });

  const canvas = (snap: SessionSnapshot, active = snap.panes[0]!) =>
    <PaneCanvas snapshot={snap} pane={active} selectedPaneId={active.pane_id} onSelect={() => {}} onChanged={() => changed()}
      renderPane={() => null} onNewTab={() => {}} onNewTerminal={async () => {}} onMoveToWorkspace={async () => {}} />;

  it("coalesces a queued drag and ArrowRight on the original tab even after switching tabs", async () => {
    using writes = holdWrites();
    const pair = split(0.5);
    const p3 = { ...pane("p3", "other"), tab_id: "t2" };
    pair.tabs.push({ ...pair.tabs[0]!, tab_id: "t2", label: "second", number: 2, pane_count: 1, focused: false });
    pair.panes.push(p3);
    pair.layouts.push({
      ...pair.layouts[0]!, tab_id: "t2", focused_pane_id: "p3",
      panes: [{ pane_id: "p3", focused: true, rect: area }], splits: [],
    });
    const show = (active: HerdrPane) => page.render(
      <SettingsProvider><AppLayoutContext.Provider value={TUI}>{canvas(pair, active)}</AppLayoutContext.Provider></SettingsProvider>,
    );
    await show(pair.panes[0]!);
    wireDividers();
    drag(1, 500, 300);
    drag(2, 300, 700);
    arrowRight();
    expect(writes.sent()).toEqual([30]);
    expect(values()).toEqual(["75"]);
    await show(p3);
    await writes.finish(0);
    expect(writes.requests.map(r => [r.tab_id, Math.round(r.ratio * 100)])).toEqual([["t1", 30], ["t1", 75]]);
    await writes.finish(1);
  });

  it("steps from the latest resolved write when the previous snapshot arrives late", async () => {
    using writes = holdWrites();
    await draw(TUI, split(0.5));
    wireDividers();
    drag(1, 500, 300);
    await writes.finish(0);
    drag(2, 300, 700);
    await writes.finish(1);
    expect(values()).toEqual(["70"]);
    await draw(TUI, split(0.3));
    expect(values()).toEqual(["70"]);
    arrowRight();
    expect(writes.sent()).toEqual([30, 70, 75]);
    await writes.finish(2);
    await draw(TUI, split(0.75));
    expect(values()).toEqual(["75"]);
  });

  it("flushes a queued write after unmount only if the original split still exists", async () => {
    using writes = holdWrites();
    const store = new RosterStore();
    const publish = (snap: SessionSnapshot) => store.setMachines([{ id: "local", name: "local", kind: "local", online: true, snapshot: snap } as never]);
    const show = (snap: SessionSnapshot | null) => page.render(
      <RosterContext.Provider value={store}>
        {snap && <SettingsProvider><AppLayoutContext.Provider value={TUI}>{canvas(snap)}</AppLayoutContext.Provider></SettingsProvider>}
      </RosterContext.Provider>,
    );
    for (const replacedLayout of [false, true]) {
      const snap = split(0.5);
      publish(snap);
      await show(snap);
      wireDividers();
      const first = writes.requests.length;
      drag(1, 500, 400);
      drag(2, 400, 600);
      await show(null);
      if (replacedLayout) {
        const replaced = split(0.5);
        replaced.layouts[0]!.splits[0]!.direction = "down";
        publish(replaced);
      }
      await writes.finish(first);
      expect(writes.sent().slice(first)).toEqual(replacedLayout ? [40] : [40, 60]);
      if (!replacedLayout) await writes.finish(first + 1);
    }
  });

  it("retires the first canvas's preview when another canvas writes the same divider", async () => {
    using writes = holdWrites();
    const store = new RosterStore();
    const show = (snap: SessionSnapshot) => {
      store.setMachines([{ id: "local", name: "local", kind: "local", online: true, snapshot: snap } as never]);
      return page.render(
        <RosterContext.Provider value={store}><SettingsProvider><AppLayoutContext.Provider value={TUI}>
          <div>{canvas(snap)}{canvas(snap)}</div>
        </AppLayoutContext.Provider></SettingsProvider></RosterContext.Provider>,
      );
    };
    await show(split(0.5));
    wireDividers();
    drag(1, 500, 300);
    drag(2, 500, 700, 1);
    await writes.finish(0);
    expect(writes.sent()).toEqual([30, 70]);
    await writes.finish(1);
    await show(split(0.7));
    expect(values()).toEqual(["70", "70"]);
  });
});

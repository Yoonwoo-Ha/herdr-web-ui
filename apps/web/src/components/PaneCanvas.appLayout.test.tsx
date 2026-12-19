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
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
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
    for (const [key, value] of Object.entries({ localStorage: page.window.localStorage, HTMLElement: page.window.HTMLElement })) {
      descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      Object.defineProperty(globalThis, key, { configurable: true, value });
    }
  });

  afterEach(async () => {
    await page.close();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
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

  it("asks before the title's Close stops a working or blocked agent, as the menu's Close does", async () => {
    for (const agent_status of ["working", "blocked"] as const) {
      const busy: SessionSnapshot = { ...snapshot, panes: [snapshot.panes[0]!, { ...snapshot.panes[1]!, agent_status }] };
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
    const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/pane/close") && typeof init?.body === "string") bodies.push(JSON.parse(init.body));
      return Response.json({});
    }, { preconnect: globalThis.fetch.preconnect }));
    try {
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
    } finally {
      fetch.mockRestore();
    }
  });

  it("closes nothing on a double click's second press, which may land on the neighbour that took the corner", async () => {
    expect(await pressClose(snapshot, "p2", 2)).toEqual([]);
    expect(asking()).toHaveLength(0);
  });

  it("closes no second pane of a workspace until the roster has dropped the first, then asks for its last one (#3286)", async () => {
    await draw(TUI);
    const bodies: unknown[] = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/pane/close") && typeof init?.body === "string") bodies.push(JSON.parse(init.body));
      return Response.json({});
    }, { preconnect: globalThis.fetch.preconnect }));
    const closeOf = (id: string) => actions(snapshot.panes.find((item) => item.pane_id === id)!).find((item) => item.id === "close")!;
    try {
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
    } finally {
      fetch.mockRestore();
    }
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
    const counting = spyOn(usageCounters, "paneUse").mockImplementation((name) => { told.push(name); });
    const close = (options?: { counted?: boolean }) => actionsRef.current!(snapshot.panes[1] as HerdrPane, options).find((item) => item.id === "close")!;
    try {
      await act(async () => { close({ counted: false }).run(); });
      expect(told).toEqual([]);
      counting.mockImplementation(() => { throw new Error("storage full"); });
      const logged = spyOn(console, "error").mockImplementation(() => {});
      try { await act(async () => { expect(() => close().run()).not.toThrow(); }); } finally { logged.mockRestore(); }
      counting.mockImplementation((name) => { told.push(name); });
      await act(async () => { close().run(); });
      expect(told).toEqual(["close_pane_by_menu"]);
    } finally { counting.mockRestore(); }
  });

  it("releases the global layout resize hold when a dragged divider unmounts across narrow mode or arrange changes", async () => {
    const startDividerDrag = (): void => {
      const divider = page.container.querySelector<HTMLDivElement>('[role="separator"]');
      expect(divider).not.toBeNull();
      const captured = new Set<number>();
      divider!.setPointerCapture = (id: number) => { captured.add(id); };
      divider!.hasPointerCapture = (id: number) => captured.has(id);
      divider!.releasePointerCapture = (id: number) => { captured.delete(id); };
      act(() => {
        divider!.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 50, clientY: 20 }) as unknown as Event);
      });
    };

    await draw(TUI);
    expect(isLayoutResizing()).toBe(false);
    startDividerDrag();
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
    startDividerDrag();
    expect(isLayoutResizing()).toBe(true);

    await draw(APP_CORE);
    expect(dividers()).toBe(0);
    expect(isLayoutResizing()).toBe(false);
  });

  it("ignores secondary pointers and their capture loss while a split drag is active", async () => {
    const sent: Array<{ path: boolean[]; ratio: number }> = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/layout/ratio") && typeof init?.body === "string") {
        const body = JSON.parse(init.body) as { path: boolean[]; ratio: number };
        sent.push({ path: body.path, ratio: body.ratio });
      }
      return Response.json({ ok: true });
    }, { preconnect: globalThis.fetch.preconnect }));
    try {
      await draw(TUI);
      const canvas = page.container.querySelector<HTMLDivElement>(".pane-canvas")!;
      Object.defineProperty(canvas, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left: 0, top: 0, right: 1000, bottom: 400, width: 1000, height: 400, x: 0, y: 0, toJSON: () => ({}) }),
      });
      const divider = page.container.querySelector<HTMLDivElement>('[role="separator"]')!;
      const captured = new Set<number>();
      divider.setPointerCapture = (id: number) => { captured.add(id); };
      divider.hasPointerCapture = (id: number) => captured.has(id);
      divider.releasePointerCapture = (id: number) => { captured.delete(id); };
      const fire = (type: string, pointerId: number, clientX: number) => act(() => {
        divider.dispatchEvent(new page.window.PointerEvent(type, { bubbles: true, button: 0, pointerId, clientX, clientY: 200 }) as unknown as Event);
      });

      fire("pointerdown", 1, 500);
      expect(isLayoutResizing()).toBe(true);
      // Second pointer pressing, losing capture, or cancelling must not disturb pointer 1.
      fire("pointerdown", 2, 600);
      fire("lostpointercapture", 2, 600);
      fire("pointercancel", 2, 600);
      expect(isLayoutResizing()).toBe(true);

      fire("pointerup", 1, 300);
      expect(isLayoutResizing()).toBe(false);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.ratio).toBeCloseTo(0.3, 4);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("preserves an unacknowledged parent split drag while dragging and settling a nested child split", async () => {
    const makeNested = (parentRatio: number, childRatio: number): SessionSnapshot => {
      const leftW = Math.round(1000 * parentRatio);
      const rightW = 1000 - leftW;
      const topH = Math.round(400 * childRatio);
      const botH = 400 - topH;
      return {
        ...snapshot,
        panes: [pane("p1", "named"), pane("p2"), pane("p3")],
        layouts: [{
          tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 1000, height: 400 },
          panes: [
            { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: leftW, height: 400 } },
            { pane_id: "p2", focused: false, rect: { x: leftW, y: 0, width: rightW, height: topH } },
            { pane_id: "p3", focused: false, rect: { x: leftW, y: topH, width: rightW, height: botH } },
          ],
          splits: [
            { id: "split_0_root", direction: "right", ratio: parentRatio, rect: { x: 0, y: 0, width: 1000, height: 400 } },
            { id: "split_1_1", direction: "down", ratio: childRatio, rect: { x: leftW, y: 0, width: rightW, height: 400 } },
          ],
        }],
      };
    };

    const resolvers: Array<() => void> = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign((input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/layout/ratio")) {
        const { promise, resolve } = Promise.withResolvers<Response>();
        resolvers.push(() => resolve(Response.json({ ok: true })));
        return promise;
      }
      return Promise.resolve(Response.json({ ok: true }));
    }, { preconnect: globalThis.fetch.preconnect }));

    const wire = (el: HTMLDivElement): void => {
      const captured = new Set<number>();
      el.setPointerCapture = (id: number) => { captured.add(id); };
      el.hasPointerCapture = (id: number) => captured.has(id);
      el.releasePointerCapture = (id: number) => { captured.delete(id); };
    };

    try {
      await draw(TUI, makeNested(0.5, 0.5));
      const canvas = page.container.querySelector<HTMLDivElement>(".pane-canvas")!;
      Object.defineProperty(canvas, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left: 0, top: 0, right: 1000, bottom: 400, width: 1000, height: 400, x: 0, y: 0, toJSON: () => ({}) }),
      });

      const separators = () => [...page.container.querySelectorAll<HTMLDivElement>('[role="separator"]')];
      const [parentDiv] = separators();
      wire(parentDiv!);

      // 1) Drag parent split from 50% to 30% while host response is still pending.
      act(() => {
        parentDiv!.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 500, clientY: 200 }) as unknown as Event);
        parentDiv!.dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: 300, clientY: 200 }) as unknown as Event);
      });
      expect(separators()[0]!.getAttribute("aria-valuenow")).toBe("30");

      // 2) Before parent's host response arrives, drag nested child split from 50% to 70%.
      const childDiv = separators()[1]!;
      wire(childDiv);
      act(() => {
        childDiv.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 2, clientX: 600, clientY: 200 }) as unknown as Event);
      });
      // Parent must NOT snap back to 50% when child drag begins.
      expect(separators()[0]!.getAttribute("aria-valuenow")).toBe("30");
      act(() => {
        childDiv.dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 2, clientX: 600, clientY: 280 }) as unknown as Event);
      });
      expect(separators()[0]!.getAttribute("aria-valuenow")).toBe("30");
      expect(separators()[1]!.getAttribute("aria-valuenow")).toBe("70");

      // 3) Parent's snapshot arrives first (0.3, 0.5): child's optimistic 70% must stay intact.
      await act(async () => { resolvers[0]?.(); });
      await draw(TUI, makeNested(0.3, 0.5));
      expect(separators()[0]!.getAttribute("aria-valuenow")).toBe("30");
      expect(separators()[1]!.getAttribute("aria-valuenow")).toBe("70");

      // 4) Child's snapshot arrives (0.3, 0.7): both stay settled at (30%, 70%).
      await act(async () => { resolvers[1]?.(); });
      await draw(TUI, makeNested(0.3, 0.7));
      expect(separators()[0]!.getAttribute("aria-valuenow")).toBe("30");
      expect(separators()[1]!.getAttribute("aria-valuenow")).toBe("70");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it.each(["failed", "settled", "superseded"])("reconciles a split write %s behind the background panel", async outcome => {
    const pending = Promise.withResolvers<Response>();
    let posts = 0;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign((url: string | URL | Request) => {
      const path = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      if (!path.endsWith("/layout/ratio")) return Promise.resolve(Response.json({}));
      posts++;
      return pending.promise;
    }, { preconnect: globalThis.fetch.preconnect }));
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
    const divider = () => page.one<HTMLDivElement>('[role="separator"]');
    const adjust = () => act(() => {
      divider().dispatchEvent(new page.window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }) as unknown as Event);
    });
    try {
      await show(false);
      adjust();
      expect(divider().getAttribute("aria-valuenow")).toBe("55");
      if (outcome === "superseded") {
        // No matching tab in the store while covered. The queue must withdraw the second preview.
        adjust();
        expect(divider().getAttribute("aria-valuenow")).toBe("60");
      }
      await show(true);
      await act(async () => { pending.resolve(outcome === "failed" ? Response.json({}, { status: 409 }) : Response.json({ ok: true })); });
      expect(posts).toBe(1);
      expect(changes).toBe(0);
      await show(false);
      expect(divider().getAttribute("aria-valuenow")).toBe(outcome === "settled" ? "55" : "50");
      // A later authoritative update supersedes a completed preview even if the ack came while hidden.
      await show(false, 0.4);
      expect(divider().getAttribute("aria-valuenow")).toBe("40");
    } finally { fetchSpy.mockRestore(); }
  });

  it("serializes rapid commits to the same divider, coalesces intermediate drags, and ignores stale snapshots", async () => {
    const makePair = (ratio: number): SessionSnapshot => {
      const leftW = Math.round(1000 * ratio);
      return {
        ...snapshot,
        layouts: [{
          tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 1000, height: 400 },
          panes: [
            { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: leftW, height: 400 } },
            { pane_id: "p2", focused: false, rect: { x: leftW, y: 0, width: 1000 - leftW, height: 400 } },
          ],
          splits: [{ id: "split_0_root", direction: "right", ratio, rect: { x: 0, y: 0, width: 1000, height: 400 } }],
        }],
      };
    };

    const requests: Array<{ ratio: number; resolve: () => void }> = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/layout/ratio") && typeof init?.body === "string") {
        const body = JSON.parse(init.body) as { ratio: number };
        const { promise, resolve } = Promise.withResolvers<Response>();
        requests.push({ ratio: body.ratio, resolve: () => resolve(Response.json({ ok: true })) });
        return promise;
      }
      return Promise.resolve(Response.json({ ok: true }));
    }, { preconnect: globalThis.fetch.preconnect }));

    const wire = (el: HTMLDivElement): void => {
      const captured = new Set<number>();
      el.setPointerCapture = (id: number) => { captured.add(id); };
      el.hasPointerCapture = (id: number) => captured.has(id);
      el.releasePointerCapture = (id: number) => { captured.delete(id); };
    };

    try {
      await draw(TUI, makePair(0.5));
      const canvas = page.container.querySelector<HTMLDivElement>(".pane-canvas")!;
      Object.defineProperty(canvas, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left: 0, top: 0, right: 1000, bottom: 400, width: 1000, height: 400, x: 0, y: 0, toJSON: () => ({}) }),
      });
      const sep = () => page.container.querySelector<HTMLDivElement>('[role="separator"]')!;
      wire(sep());

      const dragTo = (pointerId: number, fromX: number, toX: number) => act(() => {
        sep().dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId, clientX: fromX, clientY: 200 }) as unknown as Event);
        sep().dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId, clientX: toX, clientY: 200 }) as unknown as Event);
      });

      const sentPercents = () => requests.map((r) => Math.round(r.ratio * 100));

      // Drag 1: 50% -> 30% (POST #1 in-flight).
      dragTo(1, 500, 300);
      expect(sentPercents()).toEqual([30]);
      expect(sep().getAttribute("aria-valuenow")).toBe("30");

      // Drag 2 (30% -> 60%) and Drag 3 (60% -> 70%) while POST #1 is still in-flight:
      // neither fires a concurrent POST, and 60% coalesces into 70%.
      dragTo(2, 300, 600);
      dragTo(3, 600, 700);
      expect(sentPercents()).toEqual([30]);
      expect(sep().getAttribute("aria-valuenow")).toBe("70");

      // POST #1 finishes -> POST #2 fires ONLY for the coalesced final 0.7 ratio.
      await act(async () => { requests[0]!.resolve(); });
      expect(sentPercents()).toEqual([30, 70]);

      // Intermediate snapshot for Drag 1 (0.3) arrives after POST #2 starts and even after POST #2 resolves:
      // the UI must stay at 70% rather than snapping back to 30%.
      await draw(TUI, makePair(0.3));
      expect(sep().getAttribute("aria-valuenow")).toBe("70");
      await act(async () => { requests[1]!.resolve(); });
      expect(sep().getAttribute("aria-valuenow")).toBe("70");
      await draw(TUI, makePair(0.3));
      expect(sep().getAttribute("aria-valuenow")).toBe("70");

      // Authoritative snapshot for Drag 3 (0.7) arrives -> settles cleanly at 70%.
      await draw(TUI, makePair(0.7));
      expect(sep().getAttribute("aria-valuenow")).toBe("70");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("preserves queued split commits across tab switches and serializes keyboard arrow adjustments", async () => {
    const p3 = { ...pane("p3", "other"), tab_id: "t2" } as HerdrPane;
    const makeTwoTabs = (ratio: number): SessionSnapshot => {
      const leftW = Math.round(1000 * ratio);
      return {
        ...snapshot,
        tabs: [snapshot.tabs[0]!, { ...snapshot.tabs[0]!, tab_id: "t2", label: "second", number: 2, pane_count: 1, focused: false }],
        panes: [pane("p1", "named"), pane("p2"), p3],
        layouts: [
          {
            tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 1000, height: 400 },
            panes: [
              { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: leftW, height: 400 } },
              { pane_id: "p2", focused: false, rect: { x: leftW, y: 0, width: 1000 - leftW, height: 400 } },
            ],
            splits: [{ id: "split_0_root", direction: "right", ratio, rect: { x: 0, y: 0, width: 1000, height: 400 } }],
          },
          {
            tab_id: "t2", workspace_id: "w1", focused_pane_id: "p3", zoomed: false, area: { x: 0, y: 0, width: 1000, height: 400 },
            panes: [{ pane_id: "p3", focused: true, rect: { x: 0, y: 0, width: 1000, height: 400 } }],
            splits: [],
          },
        ],
      };
    };

    const requests: Array<{ tabId: string; ratio: number; resolve: () => void }> = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/layout/ratio") && typeof init?.body === "string") {
        const body = JSON.parse(init.body) as { tab_id: string; ratio: number };
        const { promise, resolve } = Promise.withResolvers<Response>();
        requests.push({ tabId: body.tab_id, ratio: body.ratio, resolve: () => resolve(Response.json({ ok: true })) });
        return promise;
      }
      return Promise.resolve(Response.json({ ok: true }));
    }, { preconnect: globalThis.fetch.preconnect }));

    const renderTab = async (snap: SessionSnapshot, activePane: HerdrPane) => {
      await page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
        createElement(PaneCanvas, { snapshot: snap, pane: activePane, selectedPaneId: activePane.pane_id, onSelect: () => {}, onChanged: () => changed(),
          renderPane: () => null, actionsRef, onNewTab: () => {}, onNewTerminal: async () => {}, onMoveToWorkspace: async () => {} }))));
    };

    try {
      const initial = makeTwoTabs(0.5);
      await renderTab(initial, initial.panes[0]!);
      const canvas = page.container.querySelector<HTMLDivElement>(".pane-canvas")!;
      Object.defineProperty(canvas, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left: 0, top: 0, right: 1000, bottom: 400, width: 1000, height: 400, x: 0, y: 0, toJSON: () => ({}) }),
      });
      const sep = () => page.container.querySelector<HTMLDivElement>('[role="separator"]')!;
      const captured = new Set<number>();
      sep().setPointerCapture = (id: number) => { captured.add(id); };
      sep().hasPointerCapture = (id: number) => captured.has(id);
      sep().releasePointerCapture = (id: number) => { captured.delete(id); };

      // 1) Drag to 30% (POST #1 in-flight), drag to 70% (queued), then press ArrowRight -> coalesces to 75%.
      act(() => {
        sep().dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 500, clientY: 200 }) as unknown as Event);
        sep().dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: 300, clientY: 200 }) as unknown as Event);
      });
      act(() => {
        sep().dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 2, clientX: 300, clientY: 200 }) as unknown as Event);
        sep().dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 2, clientX: 700, clientY: 200 }) as unknown as Event);
      });
      act(() => {
        sep().dispatchEvent(new page.window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }) as unknown as Event);
      });
      expect(requests.map((r) => Math.round(r.ratio * 100))).toEqual([30]);
      expect(sep().getAttribute("aria-valuenow")).toBe("75");

      // 2) Switch to tab t2 before POST #1 resolves; the queued 75% commit for t1 must still dispatch!
      await renderTab(initial, p3);
      await act(async () => { requests[0]!.resolve(); });
      expect(requests.map((r) => [r.tabId, Math.round(r.ratio * 100)])).toEqual([["t1", 30], ["t1", 75]]);
      await act(async () => { requests[1]!.resolve(); });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("flushes queued split writes across canvas unmount and ignores delayed snapshots between consecutive resolved writes", async () => {
    const makePair = (ratio: number): SessionSnapshot => {
      const leftW = Math.round(1000 * ratio);
      return {
        ...snapshot,
        layouts: [{
          tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 1000, height: 400 },
          panes: [
            { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: leftW, height: 400 } },
            { pane_id: "p2", focused: false, rect: { x: leftW, y: 0, width: 1000 - leftW, height: 400 } },
          ],
          splits: [{ id: "split_0_root", direction: "right", ratio, rect: { x: 0, y: 0, width: 1000, height: 400 } }],
        }],
      };
    };

    const requests: Array<{ ratio: number; resolve: () => void }> = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(Object.assign((input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/layout/ratio") && typeof init?.body === "string") {
        const body = JSON.parse(init.body) as { ratio: number };
        const { promise, resolve } = Promise.withResolvers<Response>();
        requests.push({ ratio: body.ratio, resolve: () => resolve(Response.json({ ok: true })) });
        return promise;
      }
      return Promise.resolve(Response.json({ ok: true }));
    }, { preconnect: globalThis.fetch.preconnect }));

    const wire = (el: HTMLDivElement): void => {
      const captured = new Set<number>();
      el.setPointerCapture = (id: number) => { captured.add(id); };
      el.hasPointerCapture = (id: number) => captured.has(id);
      el.releasePointerCapture = (id: number) => { captured.delete(id); };
    };

    try {
      // Part A: consecutive resolved writes before either snapshot arrives.
      await draw(TUI, makePair(0.5));
      const canvas = page.container.querySelector<HTMLDivElement>(".pane-canvas")!;
      Object.defineProperty(canvas, "getBoundingClientRect", {
        configurable: true,
        value: () => ({ left: 0, top: 0, right: 1000, bottom: 400, width: 1000, height: 400, x: 0, y: 0, toJSON: () => ({}) }),
      });
      const sep = () => page.container.querySelector<HTMLDivElement>('[role="separator"]')!;
      wire(sep());

      // Commit 30% and resolve its POST before any snapshot arrives.
      act(() => {
        sep().dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1, clientX: 500, clientY: 200 }) as unknown as Event);
        sep().dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1, clientX: 300, clientY: 200 }) as unknown as Event);
      });
      await act(async () => { requests[0]!.resolve(); });

      // Commit 70% in a brand-new write queue and resolve its POST before either snapshot arrives.
      act(() => {
        sep().dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 2, clientX: 300, clientY: 200 }) as unknown as Event);
        sep().dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 2, clientX: 700, clientY: 200 }) as unknown as Event);
      });
      await act(async () => { requests[1]!.resolve(); });
      expect(sep().getAttribute("aria-valuenow")).toBe("70");

      // Delayed 30% snapshot arrives: 70% must stay intact, and ArrowRight must step from 70% -> 75%.
      await draw(TUI, makePair(0.3));
      expect(sep().getAttribute("aria-valuenow")).toBe("70");
      act(() => {
        sep().dispatchEvent(new page.window.KeyboardEvent("keydown", { bubbles: true, key: "ArrowRight" }) as unknown as Event);
      });
      expect(requests.map((r) => Math.round(r.ratio * 100))).toEqual([30, 70, 75]);
      await act(async () => { requests[2]!.resolve(); });
      await draw(TUI, makePair(0.75));

      // Part B: unmount PaneCanvas (machine switch) with a machine-scoped RosterStore:
      // 1) flushes queued write when the originating tab's topology in RosterStore is unchanged,
      // 2) discards queued write when the originating tab's topology changes after unmount.
      const store = new RosterStore();
      const publishLayout = (snap: SessionSnapshot) => {
        store.setMachines([{ id: "local", name: "local", kind: "local", online: true, snapshot: snap } as never]);
      };
      const renderWithStore = async (snap: SessionSnapshot | null) => {
        if (snap) publishLayout(snap);
        await page.render(createElement(RosterContext.Provider, { value: store },
          snap ? createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
            createElement(PaneCanvas, { snapshot: snap, pane: snap.panes[0]!, selectedPaneId: "p1", onSelect: () => {}, onChanged: () => changed(),
              renderPane: () => null, actionsRef, onNewTab: () => {}, onNewTerminal: async () => {}, onMoveToWorkspace: async () => {} }))) : null));
      };
      const setBox = () => {
        const el = page.container.querySelector<HTMLDivElement>(".pane-canvas")!;
        Object.defineProperty(el, "getBoundingClientRect", {
          configurable: true,
          value: () => ({ left: 0, top: 0, right: 1000, bottom: 400, width: 1000, height: 400, x: 0, y: 0, toJSON: () => ({}) }),
        });
      };

      await renderWithStore(makePair(0.75));
      setBox();
      wire(sep());
      act(() => {
        sep().dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 3, clientX: 750, clientY: 200 }) as unknown as Event);
        sep().dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 3, clientX: 400, clientY: 200 }) as unknown as Event);
      });
      act(() => {
        sep().dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 4, clientX: 400, clientY: 200 }) as unknown as Event);
        sep().dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 4, clientX: 600, clientY: 200 }) as unknown as Event);
      });
      await renderWithStore(null);
      await act(async () => { requests[3]!.resolve(); });
      expect(requests.map((r) => Math.round(r.ratio * 100))).toEqual([30, 70, 75, 40, 60]);
      await act(async () => { requests[4]!.resolve(); });

      // Topology replacement at the same path after unmount must discard the queued write.
      await renderWithStore(makePair(0.6));
      setBox();
      wire(sep());
      act(() => {
        sep().dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 5, clientX: 600, clientY: 200 }) as unknown as Event);
        sep().dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 5, clientX: 350, clientY: 200 }) as unknown as Event);
      });
      act(() => {
        sep().dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 6, clientX: 350, clientY: 200 }) as unknown as Event);
        sep().dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 6, clientX: 800, clientY: 200 }) as unknown as Event);
      });
      await renderWithStore(null);
      const replaced = makePair(0.6);
      replaced.layouts[0]!.splits[0]!.direction = "down";
      publishLayout(replaced);
      await act(async () => { requests[5]!.resolve(); });
      expect(requests.map((r) => Math.round(r.ratio * 100))).toEqual([30, 70, 75, 40, 60, 35]);

      // Part C: two mounted canvases sharing the same machine & tab — canvas B superseding canvas A
      // retires canvas A's optimistic entry so canvas A settles on B's final ratio rather than stranding 30%.
      const pair = makePair(0.5);
      const renderDual = async (snap: SessionSnapshot) => {
        publishLayout(snap);
        await page.render(createElement(RosterContext.Provider, { value: store },
          createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
            createElement("div", null,
              createElement(PaneCanvas, { snapshot: snap, pane: snap.panes[0]!, selectedPaneId: "p1", onSelect: () => {}, onChanged: () => changed(),
                renderPane: () => null, onNewTab: () => {}, onNewTerminal: async () => {}, onMoveToWorkspace: async () => {} }),
              createElement(PaneCanvas, { snapshot: snap, pane: snap.panes[0]!, selectedPaneId: "p1", onSelect: () => {}, onChanged: () => changed(),
                renderPane: () => null, onNewTab: () => {}, onNewTerminal: async () => {}, onMoveToWorkspace: async () => {} }))))));
      };
      await renderDual(pair);
      const canvases = [...page.container.querySelectorAll<HTMLDivElement>(".pane-canvas")];
      for (const el of canvases) {
        Object.defineProperty(el, "getBoundingClientRect", {
          configurable: true,
          value: () => ({ left: 0, top: 0, right: 1000, bottom: 400, width: 1000, height: 400, x: 0, y: 0, toJSON: () => ({}) }),
        });
      }
      const dualSeps = () => [...page.container.querySelectorAll<HTMLDivElement>('[role="separator"]')];
      for (const el of dualSeps()) wire(el);
      act(() => {
        dualSeps()[0]!.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 7, clientX: 500, clientY: 200 }) as unknown as Event);
        dualSeps()[0]!.dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 7, clientX: 300, clientY: 200 }) as unknown as Event);
      });
      act(() => {
        dualSeps()[1]!.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 8, clientX: 500, clientY: 200 }) as unknown as Event);
        dualSeps()[1]!.dispatchEvent(new page.window.PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 8, clientX: 700, clientY: 200 }) as unknown as Event);
      });
      await act(async () => { requests[6]!.resolve(); });
      await act(async () => { requests[7]!.resolve(); });
      await renderDual(makePair(0.7));
      expect(dualSeps().map((el) => el.getAttribute("aria-valuenow"))).toEqual(["70", "70"]);
    } finally {
      for (const req of requests) req.resolve();
      fetchSpy.mockRestore();
    }
  });
});

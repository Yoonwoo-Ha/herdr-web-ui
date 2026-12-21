import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import type { AppActions } from "../lib/actions.ts";
import { AppLayoutContext, appLayoutOf, type LayoutOffer } from "../lib/machineContext.tsx";
import { PINNED_TABS_STORAGE_KEY, SettingsProvider } from "../lib/settings.ts";
import { tabPinKey } from "../lib/tabPins.ts";
import { CommandPalette } from "./CommandPalette.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const APP_CORE = appLayoutOf({ version: "0.1.17", protocol: 22, runtime: "herdr-core" });
const OVIS_CORE = appLayoutOf({ version: "0.1.17", protocol: 22, runtime: "herdr-core", layout: { rename: true, split: true, move: true, arrange: true, worktrees: true } });
const workspace = (id: string, tabs: number): WorkspaceInfo =>
  ({ workspace_id: id, label: id, active_tab_id: `${id}:t1`, number: 1, tab_count: tabs, pane_count: tabs, focused: false, agent_status: "idle", worktree: null });
const pane = (id: string, workspaceId: string, tabId: string): PaneInfo =>
  ({ pane_id: id, workspace_id: workspaceId, tab_id: tabId, terminal_id: `${id}:term`, revision: 1, focused: false, agent_status: "idle" });
const snapshot: SessionSnapshot = {
  protocol: 22, version: "test", agents: [], workspaces: [workspace("w1", 1), workspace("w2", 1)],
  tabs: [
    { tab_id: "w1:t1", workspace_id: "w1", label: "", number: 1, pane_count: 2, focused: true, agent_status: "idle" },
    { tab_id: "w2:t1", workspace_id: "w2", label: "", number: 1, pane_count: 1, focused: false, agent_status: "idle" },
  ],
  panes: [pane("p1", "w1", "w1:t1"), pane("p2", "w1", "w1:t1"), pane("p3", "w2", "w2:t1")],
  layouts: [{
    tab_id: "w1:t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 100, height: 40 },
    panes: [{ pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 50, height: 40 } }, { pane_id: "p2", focused: false, rect: { x: 50, y: 0, width: 50, height: 40 } }],
    splits: [{ id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 40 } }],
  }],
};
const machines: Machine[] = [{ id: "local", name: "Host", kind: "local", enabled: true, state: "connected", error: null, snapshot }];
const actionsOf = (offer: LayoutOffer, own: Partial<AppActions> = {}) => new Proxy({ splitPane: offer.split ? () => {} : null, zoomPane: offer.arrange ? () => {} : null, enableNotifications: null, openFiles: null, reopenPanel: null, lock: null, openLocalPage: null, closeTab: null, ...own }, { get: (own, key) => key in own ? own[key as keyof typeof own] : () => {} }) as unknown as AppActions;
const LAYOUT_ROWS = ["Rename tab", "Split pane right", "Split pane down", "Split pane right and open it", "Split pane down and open it", "Zoom pane"];

describe("the command palette on a PC the Herdr app lays out", () => {
  let page: Page;
  let phone = false;

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    phone = false;
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => ({ get matches() { return phone && query.includes("max-height"); }, addEventListener() {}, removeEventListener() {} }) });
  });

  afterEach(async () => {
    await page.close();
  });

  const oneInDoc = <E extends Element = HTMLElement>(selector: string): E => {
    const found = document.querySelectorAll<E>(selector);
    if (found.length !== 1) throw new Error(`Expected 1 element matching ${selector}, found ${found.length}`);
    return found[0]!;
  };
  const listed = (): string[] => [...document.querySelectorAll('[class="menu-item-main"]')]
    .filter((node) => node.childNodes.length === 1 && node.firstChild?.nodeType === 3).map((node) => node.textContent ?? "");

  function addDialog(): void {
    const dialog = page.window.document.createElement("section");
    dialog.setAttribute("aria-modal", "true");
    page.window.document.body.append(dialog);
  }

  async function rows(offer: LayoutOffer, selectedPaneId: string, initialQuery: string, actions = actionsOf(offer), shown = snapshot, online = false, watching = false, listedMachines = machines): Promise<string[]> {
    await page.render(null);
    await page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: offer },
      createElement(CommandPalette, { open: true, initialQuery, onClose: () => {}, machines: listedMachines, onSelect: () => {}, snapshot: shown, online, selectedPaneId, view: "chat", actions, watching }))));
    return listed();
  }

  it("lists a TUI PC's rename, split, zoom and move rows", async () => {
    const listed = await rows(TUI, "p1", ">");
    for (const row of LAYOUT_ROWS) expect(listed).toContain(row);
    expect(await rows(TUI, "p3", ">move tab")).toEqual(["Move tab to w1"]);
  });

  it("empties the footer's path, and keeps its line, when a settings action replaces a pane under the pointer", async () => {
    const located = { ...snapshot, panes: snapshot.panes.map((entry) => ({ ...entry, cwd: "/work/w1" })) };
    const path = () => oneInDoc(".palette-footer-path").textContent;
    await rows(TUI, "p1", "w1", undefined, located, false, false, [{ ...machines[0]!, snapshot: located }]);
    expect(path()).toBe("/work/w1");
    await rows(TUI, "p1", "theme");
    const first = page.window.document.querySelector('[data-section="settings-pages"] [role="option"]');
    if (!first) throw new Error("No settings option");
    await act(async () => { first.dispatchEvent(new page.window.MouseEvent("mousemove", { bubbles: true })); });
    expect(path()).toBe("");
  });

  const busy: SessionSnapshot = { ...snapshot, panes: [{ ...pane("p1", "w1", "w1:t1"), agent: "claude", label: "Fix the retry", agent_status: "working" }, { ...pane("p2", "w1", "w1:t1"), agent: "codex", label: "Review" }, { ...pane("p3", "w2", "w2:t1"), agent: "claude", label: "Release" }] };
  const local = { ...machines[0]!, snapshot: busy };
  const texts = (selector: string) => [...document.querySelectorAll(selector)].map((node) => node.textContent);

  it("names the workspace in each pane's row, and draws a head only where the panes of another PC start", async () => {
    await rows(TUI, "p1", "", undefined, busy, false, false, [local]);
    expect(texts(".palette-pane .palette-row-title")).toEqual(["Fix the retry", "Fix the retry", "Release"]);
    expect(texts(".palette-pane .palette-row-detail")).toEqual(["w1", "w1 · Review", "w2"]);
    expect(texts(".palette-section-heading")).toEqual(["Actions"]);
    expect([...document.querySelectorAll(".palette-section[data-machine]")].map((group) => group.getAttribute("aria-label"))).toEqual(["w1", "w2"]);

    const build = { ...local, id: "build", name: "Build PC" };
    await rows(TUI, "p1", "", undefined, busy, false, false, [local, build]);
    expect(texts(".palette-section-heading")).toEqual(["Host", "Build PC", "HostActions"]);
    await rows(TUI, "p1", "release", undefined, busy, false, false, [local, build]);
    expect(texts(".palette-pane .palette-row-detail")).toEqual(["Host · w2", "Build PC · w2"]);
  });

  it("says a state in words only when there is something to tell, and names it for a screen reader either way", async () => {
    await rows(TUI, "p1", "", undefined, busy, false, false, [local]);
    const state = (paneId: string) => oneInDoc(`[data-pane="${paneId}"] [data-status]`);
    expect(state("p1").querySelector(".visually-hidden")).toBeNull();
    expect(state("p1").textContent).toBe("Working");
    expect(state("p3").querySelector(".visually-hidden")?.textContent).toBe("Ready");
    expect(state("p3").getAttribute("aria-label")).toBe("Agent Ready");
  });

  it("offers only the states some pane is in, keeps the picked one, and the arrows walk what is offered", async () => {
    await rows(TUI, "p1", "", undefined, busy, false, false, [local]);
    const offered = () => [...document.querySelectorAll(".palette-filter")].map((chip) => chip.getAttribute("data-status"));
    const press = (key: string) => act(async () => { document.activeElement!.dispatchEvent(new page.window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }) as unknown as Event); });
    expect(offered()).toEqual(["all", "working", "idle"]);
    await act(async () => { oneInDoc('.palette-filter[data-status="all"]').focus(); });
    await press("ArrowLeft");
    expect(document.activeElement?.getAttribute("data-status")).toBe("idle");
    await press("b");
    expect(offered()).toEqual(["all", "blocked", "working", "idle"]);
    expect(oneInDoc('.palette-filter[aria-checked="true"]').getAttribute("data-status")).toBe("blocked");
  });

  it("clears the search with one press, back in the field, and Tab skips that button", async () => {
    await rows(TUI, "p1", "release", undefined, busy, false, false, [local]);
    const input = oneInDoc<HTMLInputElement>('input[type="search"]');
    const clear = oneInDoc('[aria-label="Clear search"]');
    expect(clear.tabIndex).toBe(-1);
    await act(async () => { clear.click(); });
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(document.querySelector('[aria-label="Clear search"]')).toBeNull();
  });

  it("lists Close pane where App offers it, and not when opened over another dialog, where it would close the pane under it", async () => {
    let closes = 0;
    const closing = actionsOf(TUI, { closePane: () => { closes += 1; } });
    expect(await rows(TUI, "p1", ">close pane", closing)).toEqual(["Close pane"]);
    expect(await rows(TUI, "p1", ">close pane", actionsOf(TUI, { closePane: null }))).toEqual([]);
    addDialog();
    expect(await rows(TUI, "p1", ">close pane", closing)).toEqual([]);
    expect(closes).toBe(0);
  });

  it("lists Close tab where App offers it, and not when opened over another dialog (#3751)", async () => {
    const closing = actionsOf(TUI, { closeTab: () => {} });
    expect(await rows(TUI, "p1", ">close tab", closing)).toEqual(["Close tab"]);
    expect(await rows(TUI, "p1", ">close tab")).toEqual([]);
    addDialog();
    expect(await rows(TUI, "p1", ">close tab", closing)).toEqual([]);
  });

  const threeTabs: SessionSnapshot = {
    ...snapshot, workspaces: [workspace("w1", 3)], layouts: [],
    tabs: ["w1:t1", "w1:t2", "w1:t3"].map((tab_id, index) => ({ tab_id, workspace_id: "w1", label: "", number: index + 1, pane_count: 1, focused: index === 0, agent_status: "idle" })),
    panes: [pane("first", "w1", "w1:t1"), pane("middle", "w1", "w1:t2"), pane("last", "w1", "w1:t3")],
  };
  const pressOnlyRow = () => act(async () => { oneInDoc<HTMLElement>('[class="menu-item-main"]').closest("button")!.click(); });

  it("lists each bulk tab close where App offers it and it has a tab to close, and runs it", async () => {
    const ran: string[] = [];
    const closing = actionsOf(TUI, { closeOtherTabs: () => { ran.push("others"); }, closeTabsToRight: () => { ran.push("right"); } });
    expect(await rows(TUI, "middle", ">close other tabs", closing, threeTabs)).toHaveLength(1);
    await pressOnlyRow();
    expect(await rows(TUI, "middle", ">close tabs right", closing, threeTabs)).toHaveLength(1);
    await pressOnlyRow();
    expect(ran).toEqual(["others", "right"]);
    expect(await rows(TUI, "last", ">close tabs right", closing, threeTabs)).toEqual([]);
    expect(await rows(TUI, "p3", ">close other tabs", closing)).toEqual([]);
    const withheld = actionsOf(TUI, { closeOtherTabs: null, closeTabsToRight: null });
    expect(await rows(TUI, "middle", ">close other tabs", withheld, threeTabs)).toEqual([]);
    expect(await rows(TUI, "middle", ">close tabs right", withheld, threeTabs)).toEqual([]);
    addDialog();
    expect(await rows(TUI, "middle", ">close other tabs", closing, threeTabs)).toEqual([]);
  });

  it("lists no bulk tab close when every tab it would take is pinned", async () => {
    const closing = actionsOf(TUI, { closeOtherTabs: () => {}, closeTabsToRight: () => {} });
    page.window.localStorage.setItem(PINNED_TABS_STORAGE_KEY, JSON.stringify([threeTabs.panes[0]!, threeTabs.panes[2]!].map((pinned) => tabPinKey("local", pinned))));
    expect(await rows(TUI, "middle", ">close other tabs", closing, threeTabs)).toEqual([]);
    expect(await rows(TUI, "middle", ">close tabs right", closing, threeTabs)).toEqual([]);
  });

  it("lists no bulk tab close on a PC this device only watches, though App offers one", async () => {
    const closing = actionsOf(TUI, { closeOtherTabs: () => {}, closeTabsToRight: () => {} });
    expect(await rows(TUI, "middle", ">close other tabs", closing, threeTabs, false, true)).toEqual([]);
    expect(await rows(TUI, "middle", ">close tabs right", closing, threeTabs, false, true)).toEqual([]);
    expect(await rows(TUI, "middle", ">close other tabs", closing, threeTabs)).toHaveLength(1);
  });

  it("keeps Rename tab where a lone tab draws no row, whose dialog stands in for the row's field", async () => {
    phone = true;
    expect(await rows(TUI, "p3", ">rename tab")).toEqual(["Rename tab"]);
  });

  it("lists none of them on a core PC, and keeps New workspace and New tab", async () => {
    const listed = await rows(APP_CORE, "p1", ">");
    for (const row of LAYOUT_ROWS) expect(listed).not.toContain(row);
    expect(listed).toContain("New workspace");
    expect(listed).toContain("New tab");
    expect(await rows(APP_CORE, "p3", ">move tab")).toEqual([]);
  });

  it("lists Sort workspaces by name on a connected PC whose workspaces Ovis arranges, for a device that drives", async () => {
    const sorted: string[] = [];
    const sorting = (offer: LayoutOffer) => actionsOf(offer, { sortWorkspacesByName: (machineId: string) => { sorted.push(machineId); } });
    expect(await rows(TUI, "p1", ">sort workspaces", sorting(TUI), snapshot, true)).toEqual(["Sort workspaces by name"]);
    expect(await rows(OVIS_CORE, "p1", ">sort workspaces", sorting(OVIS_CORE), snapshot, true)).toEqual(["Sort workspaces by name"]);
    expect(await rows(APP_CORE, "p1", ">sort workspaces", sorting(APP_CORE), snapshot, true)).toEqual([]);
    expect(await rows(TUI, "p1", ">sort workspaces", sorting(TUI), snapshot, false)).toEqual([]);
    expect(await rows(TUI, "p1", ">sort workspaces", actionsOf(TUI, { sortWorkspacesByName: null }), snapshot, true)).toEqual([]);
    expect(await rows(TUI, "p1", ">sort workspaces", sorting(TUI), { ...snapshot, workspaces: snapshot.workspaces.slice(0, 1) }, true)).toEqual([]);
    await rows(TUI, "p1", ">sort workspaces", sorting(TUI), snapshot, true);
    await act(async () => { oneInDoc<HTMLElement>('[class="menu-item-main"]').closest("button")!.click(); });
    expect(sorted).toEqual(["local"]);
  });

  it("lists a core PC's rename, split, zoom and move rows where Ovis keeps its layout", async () => {
    const listed = await rows(OVIS_CORE, "p1", ">");
    for (const row of LAYOUT_ROWS) expect(listed).toContain(row);
    expect(await rows(OVIS_CORE, "p3", ">move tab")).toEqual(["Move tab to w1"]);
  });

  it("opens a page this PC serves from a typed address, only where pages open in the app", async () => {
    const opened: string[] = [];
    const pages = actionsOf(TUI, { openLocalPage: (url: string) => { opened.push(url); } });
    expect(await rows(TUI, "p1", ">", pages)).toContain("Open a page on this PC…");
    const listed = await rows(TUI, "p1", "localhost:8448/#/repository", pages);
    expect(listed[0]).toBe("Open localhost:8448/#/repository");
    await act(async () => oneInDoc("#palette-item-0").click());
    expect(opened).toEqual(["http://localhost:8448/#/repository"]);
    expect(await rows(TUI, "p1", "localhost:7317", pages)).not.toContain("Open localhost:7317");
    expect(await rows(TUI, "p1", "localhost:8448")).not.toContain("Open localhost:8448");
    expect(await rows(TUI, "p1", ">")).not.toContain("Open a page on this PC…");
  });

  const checkout = (linked: boolean): SessionSnapshot => ({ ...snapshot, workspaces: [{ ...workspace("w1", 1), worktree: { repo_key: "r", repo_name: "r", repo_root: "/r", checkout_path: linked ? "/r-wt" : "/r", is_linked_worktree: linked } }, workspace("w2", 1)] });
  const workspaceRows = ["New worktree", "Open worktree…", "Earlier sessions…"];
  const answering = () => spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => /worktree\/(list|inventory)/.test(String(input))
    ? Response.json({ error: { code: "not_a_repository", message: "not a repository" } }, { status: 400 })
    : Response.json({ plugins: [] }), globalThis.fetch));

  it("lists New worktree and Open worktree… for a repository's main checkout, where the PC offers worktrees", async () => {
    const fetched = answering();
    try {
      const worktreeRows = ["New worktree", "Open worktree…"];
      expect((await rows(TUI, "p1", ">", undefined, checkout(false), true)).filter((row) => worktreeRows.includes(row))).toEqual(worktreeRows);
      for (const listed of [await rows(TUI, "p1", ">", undefined, checkout(true), true), await rows(APP_CORE, "p1", ">", undefined, checkout(false), true), await rows(TUI, "p3", ">", undefined, checkout(false), true)]) {
        expect(listed.filter((row) => worktreeRows.includes(row))).toEqual([]);
      }
    } finally {
      fetched.mockRestore();
    }
  });

  it("offers no worktree or earlier-sessions row while the PC is disconnected", async () => {
    const fetched = answering();
    try {
      expect((await rows(TUI, "p1", ">", undefined, checkout(false), true)).filter((row) => workspaceRows.includes(row))).toEqual(workspaceRows);
      expect((await rows(TUI, "p1", ">", undefined, checkout(false), false)).filter((row) => workspaceRows.includes(row))).toEqual([]);
    } finally {
      fetched.mockRestore();
    }
  });

  it("lists them for a repository's folder herdr did not mark, as the sidebar's row menu does once git answers for it", async () => {
    const notRepository = { status: 400, code: "not_a_repository", message: "not a repository" };
    const fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => String(input).includes("worktree/inventory")
      ? Response.json({ entries: new URL(String(input), "http://pc").searchParams.getAll("workspace_id")
        .map((id) => id === "w1" ? { workspace_id: id, listing: { worktrees: [] } } : { workspace_id: id, error: notRepository }) })
      : String(input).includes("workspace_id=w1")
      ? Response.json({ worktrees: [] })
      : Response.json({ error: { code: "not_a_repository", message: "not a repository" } }, { status: 400 }), globalThis.fetch));
    try {
      const worktreeRows = ["New worktree", "Open worktree…"];
      await rows(TUI, "p1", ">", undefined, snapshot, true);
      await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
      expect(listed().filter((row) => worktreeRows.includes(row))).toEqual(worktreeRows);
      expect((await rows(TUI, "p3", ">", undefined, snapshot, true)).filter((row) => worktreeRows.includes(row))).toEqual([]);
    } finally {
      fetched.mockRestore();
    }
  });

  it("lists rename and move but no split or zoom on a core that keeps no documents", async () => {
    const named = appLayoutOf({ version: "0.1.17", protocol: 22, runtime: "herdr-core", layout: { rename: true, split: false, move: true, arrange: false, worktrees: true } });
    const listed = await rows(named, "p1", ">");
    expect(listed).toContain("Rename tab");
    for (const row of LAYOUT_ROWS.filter((row) => row !== "Rename tab")) expect(listed).not.toContain(row);
  });

  it("allows Escape dismissal while a plugin action is running and ignores its late result after closing", async () => {
    let finishRun!: (response: Response) => void;
    const runPromise = new Promise<Response>((resolve) => { finishRun = resolve; });
    const fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/api/plugins/actions")) {
        return Response.json({
          plugins: [{
            plugin_id: "demo",
            name: "Demo",
            enabled: true,
            actions: [{ action_id: "slow", title: "Slow plugin action", contexts: ["global"], description: null }],
          }],
        });
      }
      if (url.includes("/api/plugin/action")) return runPromise;
      return Response.json({ error: { code: "not_a_repository", message: "not a repository" } }, { status: 400 });
    }, globalThis.fetch));

    const selected: string[] = [];
    let closed = 0;
    const paletteActions = actionsOf(TUI, { selectPane: (paneId: string) => { selected.push(paneId); } });
    const renderPalette = (open: boolean) => page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
      createElement(CommandPalette, { open, initialQuery: ">slow plugin", onClose: () => { closed += 1; }, machines, onSelect: () => {}, snapshot, online: true, selectedPaneId: "p1", view: "chat", actions: paletteActions }))));

    try {
      await renderPalette(true);
      for (let i = 0; i < 6 && !document.querySelector(".palette-plugin-action"); i += 1) {
        await act(async () => { await Promise.resolve(); });
      }
      const pluginBtn = oneInDoc<HTMLButtonElement>(".palette-plugin-action");
      await act(async () => { pluginBtn.click(); });
      expect(pluginBtn.classList.contains("is-running")).toBe(true);

      // Escape must still dismiss while the plugin action is running
      await act(async () => {
        pluginBtn.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event);
      });
      expect(closed).toBe(1);

      // Close the palette, then resolve the in-flight plugin run with an opened pane: it must not navigate
      await renderPalette(false);
      await act(async () => {
        finishRun(Response.json({ status: "completed", exit_code: 0, output: null, opened_pane_id: "p2" }));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(selected).toEqual([]);
    } finally {
      fetched.mockRestore();
    }
  });
});

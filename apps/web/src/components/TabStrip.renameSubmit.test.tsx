import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { PaneInfo, SessionSnapshot, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { SettingsProvider } from "../lib/settings.ts";
import { TabStrip } from "./TabStrip.tsx";
import { paneDrag } from "../lib/paneDrag.ts";
import { host } from "../lib/host.ts";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });

const workspace = (id: string, tabs: number): WorkspaceInfo =>
  ({ workspace_id: id, label: id, active_tab_id: `${id}:t1`, number: 1, tab_count: tabs, pane_count: tabs, focused: false, agent_status: "idle", worktree: null });
const pane = (workspaceId: string, tabId: string): PaneInfo =>
  ({ pane_id: `${tabId}:p`, workspace_id: workspaceId, tab_id: tabId, terminal_id: `${tabId}:term`, revision: 1, focused: false, agent_status: "idle" });
const snapshot: SessionSnapshot = {
  protocol: 22, version: "test", workspaces: [workspace("w1", 2), workspace("w2", 1)], layouts: [], agents: [],
  tabs: [
    { tab_id: "w1:t1", workspace_id: "w1", label: "", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
    { tab_id: "w1:t2", workspace_id: "w1", label: "", number: 2, pane_count: 1, focused: false, agent_status: "idle" },
    { tab_id: "w2:t1", workspace_id: "w2", label: "", number: 1, pane_count: 1, focused: false, agent_status: "idle" },
  ],
  panes: [pane("w1", "w1:t1"), pane("w1", "w1:t2"), pane("w2", "w2:t1")],
};
describe("a tab's rename field and the keyboard's own action", () => {
  let page: Page;
  const browserGlobals = ["HTMLElement", "Element", "Node", "Event", "CustomEvent", "CSS", "localStorage", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const savedBrowserGlobals = new Map(browserGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  let media: { matches: boolean; addEventListener(): void; removeEventListener(): void };

  beforeEach(() => {
    page = openPage();
    media = { matches: false, addEventListener() {}, removeEventListener() {} };
    Object.defineProperties(page.window, {
      matchMedia: { configurable: true, writable: true, value: () => media },
      innerWidth: { configurable: true, value: 1280 },
      innerHeight: { configurable: true, value: 800 },
      requestAnimationFrame: { configurable: true, value: () => 1 },
      cancelAnimationFrame: { configurable: true, value: () => {} },
    });
    Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    for (const key of browserGlobals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
  });

  afterEach(async () => {
    paneDrag.cancel();
    await page.close();
    for (const [key, descriptor] of savedBrowserGlobals) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  // both workspaces' strips are shown, as in two split slots
  const draw = (shown: SessionSnapshot) => page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
    ...shown.workspaces.map((entry) => createElement(TabStrip, { key: entry.workspace_id, snapshot: shown, workspace: entry, selectedPane: shown.panes.find((candidate) => candidate.workspace_id === entry.workspace_id)!, onSelectPane: () => {}, onNewTab: () => {}, onNewTerminal: async () => {}, onMoveToWorkspace: async () => {} })))));

  const field = () => page.one<HTMLInputElement>(".tab-strip-rename");
  const rename = async (tabId: string) => { await act(async () => { page.one<HTMLButtonElement>(`[data-tab-id="${tabId}"]`).dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true, cancelable: true })); }); };
  const leave = async () => { await act(async () => { field().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true, cancelable: true })); }); };

  const sent: [string, string][] = [];
  beforeEach(() => {
    sent.length = 0;
    spyOn(host.workspaces, "renameTab").mockImplementation(async (tab: string, label: string) => { sent.push([tab, label]); });
  });

  it("saves the name when its form is submitted, as a phone keyboard's Done (or Enter) does, and asks for Done", async () => {
    await draw(snapshot);
    await rename("w1:t1");
    expect(field().getAttribute("enterkeyhint")).toBe("done");
    await page.type(field(), "build");
    const form = field().form;
    expect(form).not.toBeNull();
    const submit = new window.Event("submit", { bubbles: true, cancelable: true });
    await act(async () => { form!.dispatchEvent(submit); });
    // React's onSubmit ran: it stopped the page from navigating, and saved once
    expect(submit.defaultPrevented).toBe(true);
    expect(sent).toEqual([["w1:t1", "build"]]);
    expect(page.container.querySelectorAll(".tab-strip-rename")).toHaveLength(0);
  });

  it("sends nothing when the field loses the focus, and closes it, as before", async () => {
    await draw(snapshot);
    await rename("w1:t1");
    await page.type(field(), "build");
    await act(async () => { field().dispatchEvent(new window.FocusEvent("blur", { bubbles: false })); field().dispatchEvent(new window.FocusEvent("focusout", { bubbles: true })); });
    expect(sent).toEqual([]);
    expect(page.container.querySelectorAll(".tab-strip-rename")).toHaveLength(0);
  });

  it("saves once on a desktop Enter", async () => {
    await draw(snapshot);
    await rename("w1:t1");
    await page.type(field(), "build");
    await act(async () => { field().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true })); });
    expect(sent).toEqual([["w1:t1", "build"]]);
    expect(page.container.querySelectorAll(".tab-strip-rename")).toHaveLength(0);
  });

  it("sends nothing on Escape, and closes the field", async () => {
    await draw(snapshot);
    await rename("w1:t1");
    await page.type(field(), "build");
    await leave();
    expect(sent).toEqual([]);
    expect(page.container.querySelectorAll(".tab-strip-rename")).toHaveLength(0);
  });

  it("sends nothing for an Enter the IME is still composing, and keeps the field open", async () => {
    await draw(snapshot);
    await rename("w1:t1");
    await page.type(field(), "빌드");
    await act(async () => { field().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true, bubbles: true, cancelable: true })); });
    expect(sent).toEqual([]);
    expect(page.container.querySelectorAll(".tab-strip-rename")).toHaveLength(1);
    await leave();
  });
});

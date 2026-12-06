import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { HerdrPane, SessionSnapshot, WorkspaceInfo } from "../../shared/protocol.ts";
import { setCurrentLanguage } from "../lib/i18n.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { SettingsProvider } from "../lib/settings.ts";
import { PaneCanvas } from "./PaneCanvas.tsx";
import { TabStrip } from "./TabStrip.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });

const workspace = (tabs: number): WorkspaceInfo =>
  ({ workspace_id: "w1", label: "ovis", active_tab_id: "t1", number: 1, tab_count: tabs, pane_count: tabs, focused: true, agent_status: "idle", worktree: null });

const pane = (id: string, tabId: string, fields: Partial<HerdrPane> = {}): HerdrPane =>
  ({ pane_id: id, workspace_id: "w1", tab_id: tabId, terminal_id: `${id}:term`, revision: 1, focused: true, agent_status: "idle", label: "Fix the flaky retry test", ...fields });

describe("localized tab close-confirm sentence (#3447 item 5d)", () => {
  let page: Page;
  const browserGlobals = ["HTMLElement", "Element", "Node", "Event", "CustomEvent", "MouseEvent", "KeyboardEvent", "CSS", "localStorage", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  const saved = new Map(browserGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));

  beforeEach(() => {
    page = openPage("http://localhost:7317/");
    Object.defineProperties(page.window, {
      matchMedia: { configurable: true, writable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) },
      innerWidth: { configurable: true, value: 1280 },
      innerHeight: { configurable: true, value: 800 },
      requestAnimationFrame: { configurable: true, value: () => 1 },
      cancelAnimationFrame: { configurable: true, value: () => {} },
    });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    for (const key of browserGlobals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: page.window[key] });
  });

  afterEach(async () => {
    setCurrentLanguage("en");
    await page.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });

  const openStripCloseConfirm = async (language: "en" | "ko" | "ja" | "zh", snapshot: SessionSnapshot, tabId: string): Promise<string> => {
    setCurrentLanguage(language);
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language }));
    await page.render(createElement(SettingsProvider, null,
      createElement(AppLayoutContext.Provider, { value: TUI },
        createElement(TabStrip, {
          snapshot,
          workspace: snapshot.workspaces[0]!,
          selectedPane: snapshot.panes[0]!,
          onSelectPane: () => {},
          onNewTab: () => {},
          onNewTerminal: async () => {},
          onMoveToWorkspace: async () => {},
        }))));
    await act(async () => {
      page.one(`[data-tab-id="${tabId}"]`).dispatchEvent(new page.window.MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }) as unknown as Event);
    });
    const dialog = page.window.document.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    return dialog!.querySelector("p")?.textContent ?? "";
  };

  it("places the pane title inside the translated last-tab close confirmation across Korean, Japanese, Chinese and English", async () => {
    const lastTabSnapshot: SessionSnapshot = {
      protocol: 22, version: "test", workspaces: [workspace(1)], layouts: [], agents: [],
      tabs: [{ tab_id: "t1", workspace_id: "w1", label: "", number: 1, pane_count: 1, focused: true, agent_status: "idle" }],
      panes: [pane("p1", "t1")],
    };

    const ko = await openStripCloseConfirm("ko", lastTabSnapshot, "t1");
    expect(ko).toContain("Fix the flaky retry test");
    expect(ko).toEndWith("멈춥니다.");
    expect(ko).not.toMatch(/\((?:을|를|이|가)\)/);

    await page.render(null);
    const ja = await openStripCloseConfirm("ja", lastTabSnapshot, "t1");
    expect(ja).toContain("Fix the flaky retry test");
    expect(ja).toEndWith("停止します。");

    await page.render(null);
    const zh = await openStripCloseConfirm("zh", lastTabSnapshot, "t1");
    expect(zh).toContain("Fix the flaky retry test");
    expect(zh).toEndWith("停止。");

    await page.render(null);
    const en = await openStripCloseConfirm("en", lastTabSnapshot, "t1");
    expect(en).toContain("Fix the flaky retry test");
    expect(en).toEndWith("stop.");
  });

  it("places the pane title or pane count inside the translated busy-tab close confirmation", async () => {
    const busySingle: SessionSnapshot = {
      protocol: 22, version: "test", workspaces: [workspace(2)], layouts: [], agents: [],
      tabs: [
        { tab_id: "t1", workspace_id: "w1", label: "", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
        { tab_id: "t2", workspace_id: "w1", label: "", number: 2, pane_count: 1, focused: false, agent_status: "working" },
      ],
      panes: [pane("p1", "t1", { label: "Shell" }), pane("p2", "t2", { agent_status: "working", label: "Fix the flaky retry test" })],
    };

    const ko = await openStripCloseConfirm("ko", busySingle, "t2");
    expect(ko).toContain("Fix the flaky retry test");
    expect(ko).toEndWith("멈춥니다.");

    await page.render(null);
    const busyMulti: SessionSnapshot = {
      protocol: 22, version: "test", workspaces: [workspace(2)], layouts: [], agents: [],
      tabs: [
        { tab_id: "t1", workspace_id: "w1", label: "", number: 1, pane_count: 1, focused: true, agent_status: "idle" },
        { tab_id: "t2", workspace_id: "w1", label: "", number: 2, pane_count: 2, focused: false, agent_status: "working" },
      ],
      panes: [
        pane("p1", "t1", { label: "Shell" }),
        pane("p2", "t2", { agent_status: "working", label: "One" }),
        pane("p3", "t2", { agent_status: "idle", label: "Two" }),
      ],
    };

    const koMulti = await openStripCloseConfirm("ko", busyMulti, "t2");
    expect(koMulti).toContain("패널 2개");
    expect(koMulti).toEndWith("멈춥니다.");
  });

  it("also localizes PaneCanvas's last-tab close confirmation in Korean", async () => {
    const lastTabSnapshot: SessionSnapshot = {
      protocol: 22, version: "test", workspaces: [workspace(1)], layouts: [], agents: [],
      tabs: [{ tab_id: "t1", workspace_id: "w1", label: "", number: 1, pane_count: 1, focused: true, agent_status: "idle" }],
      panes: [pane("p1", "t1")],
    };
    setCurrentLanguage("ko");
    page.window.localStorage.setItem("ovis:settings", JSON.stringify({ language: "ko" }));
    page.window.matchMedia = ((query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof page.window.matchMedia;
    const renderCanvas = (request: { machineId: string; paneId: string } | null) => page.render(createElement(SettingsProvider, null,
      createElement(AppLayoutContext.Provider, { value: TUI },
        createElement(PaneCanvas, {
          snapshot: lastTabSnapshot,
          pane: lastTabSnapshot.panes[0]!,
          selectedPaneId: "p1",
          onSelect: () => {},
          onChanged: () => {},
          closeTabRequest: request,
          renderPane: () => createElement("div"),
        }))));
    await renderCanvas(null);
    await renderCanvas({ machineId: "local", paneId: "p1" });
    const dialog = page.window.document.querySelector('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    const body = dialog!.querySelector("p")?.textContent ?? "";
    expect(body).toContain("Fix the flaky retry test");
    expect(body).toEndWith("멈춥니다.");
  });
});

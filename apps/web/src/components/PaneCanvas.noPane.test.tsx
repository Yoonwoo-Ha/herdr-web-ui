import { afterEach, beforeEach, expect, it } from "bun:test";
import { createElement } from "react";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PaneCanvas } from "./PaneCanvas.tsx";

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });
const P1 = { pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "p1:term", revision: 1, focused: true, agent_status: "idle", label: "p1" } as HerdrPane;
const snapshot: SessionSnapshot = {
  protocol: 22, version: "test", agents: [],
  workspaces: [{ workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 1, focused: true, agent_status: "idle", worktree: null }],
  tabs: [{ tab_id: "t1", workspace_id: "w1", label: "", number: 1, pane_count: 1, focused: true, agent_status: "idle" }],
  panes: [P1],
  layouts: [{ tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 100, height: 40 }, panes: [{ pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 100, height: 40 } }], splits: [] }],
};

let page: Page;

beforeEach(() => {
  page = openPage();
  Object.defineProperty(page.window, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) });
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: () => {} });
  page.setGlobals({ localStorage: page.window.localStorage });
});

afterEach(async () => { await page.close(); });

const draw = (pane: HerdrPane | null, noPane: boolean) => page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
  createElement(PaneCanvas, { snapshot, pane, selectedPaneId: pane?.pane_id ?? null, noPane, onSelect: () => {}, onChanged: () => {},
    renderPane: (item: HerdrPane | null) => createElement("p", null, item?.pane_id ?? "placeholder") }))));
const drawn = () => ({
  frames: [...page.container.querySelectorAll<HTMLElement>(".pane-frame:not(.is-hidden)")].map((frame) => frame.dataset["layoutPane"]),
  placeholder: [...page.container.querySelectorAll("p")].some((node) => node.textContent === "placeholder"),
  waiting: page.container.querySelector(".pane-canvas")!.getAttribute("aria-busy"),
});

it("keeps the last pane up while the next one is on its way, and takes it down once no pane is selected", async () => {
  await draw(P1, false);
  await draw(null, false);
  expect(drawn()).toEqual({ frames: ["p1"], placeholder: false, waiting: "true" });
  await draw(null, true);
  expect(drawn()).toEqual({ frames: [], placeholder: true, waiting: null });
  await draw(P1, false);
  expect(drawn()).toEqual({ frames: ["p1"], placeholder: false, waiting: null });
});

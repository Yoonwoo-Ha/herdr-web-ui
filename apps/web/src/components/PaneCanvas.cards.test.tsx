import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { AppLayoutContext, appLayoutOf } from "../lib/machineContext.tsx";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { isLayoutResizing } from "../lib/resizeHold.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { BACK_QUERY } from "../lib/sheetHistory.ts";
import { PaneCanvas } from "./PaneCanvas.tsx";

const stylesCss = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
const paneCanvasCss = readFileSync(new URL("./PaneCanvas.css", import.meta.url), "utf8");
const paneTerminalCss = readFileSync(new URL("./PaneTerminal.css", import.meta.url), "utf8");

const TUI = appLayoutOf({ version: "0.9.5", protocol: 22 });

const makePane = (id: string, label?: string): HerdrPane =>
  ({ pane_id: id, workspace_id: "w1", tab_id: "t1", terminal_id: `${id}:term`, revision: 1, focused: id === "p1", agent_status: "idle", label }) as HerdrPane;

const splitSnapshot: SessionSnapshot = {
  protocol: 22, version: "test", agents: [],
  workspaces: [{ workspace_id: "w1", label: "w1", active_tab_id: "t1", number: 1, tab_count: 1, pane_count: 2, focused: true, agent_status: "idle", worktree: null }],
  tabs: [{ tab_id: "t1", workspace_id: "w1", label: "", number: 1, pane_count: 2, focused: true, agent_status: "idle" }],
  panes: [makePane("p1", "left"), makePane("p2", "right")],
  layouts: [{
    tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 100, height: 40 },
    panes: [
      { pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 50, height: 40 } },
      { pane_id: "p2", focused: false, rect: { x: 50, y: 0, width: 50, height: 40 } },
    ],
    splits: [{ id: "split_0_root", direction: "right", ratio: 0.5, rect: { x: 0, y: 0, width: 100, height: 40 } }],
  }],
};

const singleSnapshot: SessionSnapshot = {
  ...splitSnapshot,
  workspaces: [{ ...splitSnapshot.workspaces[0]!, pane_count: 1 }],
  tabs: [{ ...splitSnapshot.tabs[0]!, pane_count: 1 }],
  panes: [makePane("p1", "solo")],
  layouts: [{
    tab_id: "t1", workspace_id: "w1", focused_pane_id: "p1", zoomed: false, area: { x: 0, y: 0, width: 100, height: 40 },
    panes: [{ pane_id: "p1", focused: true, rect: { x: 0, y: 0, width: 100, height: 40 } }],
    splits: [],
  }],
};

describe("pane cards and 3-level surface hierarchy", () => {
  let page: Page;

  beforeEach(() => {
    page = openPage();
    Object.defineProperty(page.window, "matchMedia", { configurable: true, value: (query: string) => ({
      matches: query === BACK_QUERY ? false : false, addEventListener() {}, removeEventListener() {},
    }) });
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
    Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: () => {} });
    Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
    page.setGlobals({ localStorage: page.window.localStorage });
  });

  afterEach(async () => {
    await page.close();
  });

  it("retargets a split to the server's rounded cut and releases the grid when the canvas goes", async () => {
    const draw = (snapshot: SessionSnapshot) => page.render(createElement(SettingsProvider, null,
      createElement(AppLayoutContext.Provider, { value: TUI }, createElement(PaneCanvas, {
        snapshot, pane: snapshot.panes[0]!, selectedPaneId: "p1", onSelect() {}, onChanged() {}, renderPane: () => null,
      }))));
    await draw(singleSnapshot);
    expect(isLayoutResizing()).toBe(false);
    await draw(splitSnapshot);
    const canvas = page.one(".pane-canvas");
    expect(canvas.hasAttribute("data-pane-motion")).toBe(true);
    const rounded = structuredClone(splitSnapshot);
    const layout = rounded.layouts[0]!;
    layout.panes[0]!.rect.width = 51;
    layout.panes[1]!.rect.x = 51;
    layout.panes[1]!.rect.width = 49;
    layout.splits[0]!.ratio = 0.51;
    await draw(rounded);
    expect(canvas.hasAttribute("data-pane-motion")).toBe(true);
    expect(isLayoutResizing()).toBe(true);
    await page.render(null);
    expect(isLayoutResizing()).toBe(false);
  });

  it("insets single and split pane cards by the canvas gutter token", async () => {
    await page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
      createElement(PaneCanvas, { snapshot: singleSnapshot, pane: singleSnapshot.panes[0]!, selectedPaneId: "p1", onSelect: () => {}, onChanged: () => {}, renderPane: () => null }))));
    const solo = page.container.querySelector<HTMLElement>('.pane-frame[data-layout-pane="p1"]')!;
    expect(solo.style.left).toContain("var(--pane-gutter");
    expect(solo.style.top).toContain("var(--pane-gutter");
    expect(solo.style.width).toContain("var(--pane-gutter");
    expect(solo.style.height).toContain("var(--pane-gutter");

    await page.render(createElement(SettingsProvider, null, createElement(AppLayoutContext.Provider, { value: TUI },
      createElement(PaneCanvas, { snapshot: splitSnapshot, pane: splitSnapshot.panes[0]!, selectedPaneId: "p1", onSelect: () => {}, onChanged: () => {}, renderPane: () => null }))));
    const left = page.container.querySelector<HTMLElement>('.pane-frame[data-layout-pane="p1"]')!;
    const right = page.container.querySelector<HTMLElement>('.pane-frame[data-layout-pane="p2"]')!;
    expect(left.style.left).toContain("var(--pane-gutter");
    expect(left.style.width).toContain("var(--pane-gutter");
    expect(right.style.left).toContain("50%");
    expect(right.style.left).toContain("var(--pane-gutter");
    expect(right.style.width).toContain("var(--pane-gutter");
  });

  it("frames panes as rounded cards with low-alpha hairlines and drops the all-sides accent border", () => {
    expect(stylesCss).toContain("--surface-card:");
    expect(stylesCss).toContain("--pane-gutter: var(--hairline);");
    expect(stylesCss).toContain("--pane-card-radius:");
    expect(stylesCss).toContain("--border-hairline:");
    expect(stylesCss).toContain("--border-hairline-active:");

    expect(paneCanvasCss).toContain("background: var(--surface-canvas);");
    expect(paneCanvasCss).toContain("isolation: isolate;");
    expect(paneCanvasCss).toContain("border-radius: var(--pane-card-radius);");
    expect(paneCanvasCss).toContain("border: var(--hairline) solid var(--border-hairline);");
    expect(paneCanvasCss).not.toMatch(/\.pane-frame\.is-current\s*\{[^}]*border-color:\s*var\(--accent\)/);
    expect(paneCanvasCss).toMatch(/\.pane-frame\.is-current[^{]*\{[^}]*border-color:\s*var\(--border-hairline-active\)/);
    expect(paneCanvasCss).toMatch(/\.pane-frame\.is-current:not\(\.is-single\)\s*\{[^}]*border-color:\s*color-mix\(in srgb,\s*var\(--accent\)\s*42%,\s*var\(--border-hairline-active\)\)/);
    expect(paneCanvasCss).not.toMatch(/\.pane-frame\.is-current:not\(\.is-single\)\s*\{[^}]*box-shadow:/);
    expect(stylesCss).toMatch(/@media\s*\(max-width:\s*768px\),\s*\(max-height:\s*500px\)\s*\{[\s\S]*--pane-gutter:\s*0px;/);
    expect(stylesCss).toMatch(/\.terminal-host\s*\{[^}]*background:\s*var\(--term-bg\);/);
    expect(paneTerminalCss).toContain(".pane-canvas[data-backdrop] > .pane-frame[data-backdrop-pane]::before");
  });

  it("keeps the split divider hit area at least --pointer-target at desktop and <=768px widths", () => {
    const pointerTarget = Number(stylesCss.match(/--pointer-target:\s*(\d+)px;/)?.[1] ?? 0);
    expect(pointerTarget).toBeGreaterThanOrEqual(24);
    expect(paneCanvasCss).toMatch(/\.pane-divider\s*\{[^}]*z-index:\s*var\(--z-banner\);/);
    expect(paneCanvasCss).toContain(".pane-divider.is-vertical { width: var(--pointer-target); transform: translateX(calc(-1 * var(--pointer-target) / 2)); cursor: col-resize; }");
    expect(paneCanvasCss).toContain(".pane-divider.is-horizontal { height: var(--pointer-target); transform: translateY(calc(-1 * var(--pointer-target) / 2)); cursor: row-resize; }");
    expect(paneCanvasCss).toContain(".pane-divider.is-vertical::before { top: 0; bottom: 0; left: calc(50% - var(--split-hit-w) / 2); width: var(--split-hit-w); }");
    expect(paneCanvasCss).toContain(".pane-divider.is-horizontal::before { left: 0; right: 0; top: calc(50% - var(--split-hit-w) / 2); height: var(--split-hit-w); }");
    expect(paneCanvasCss).toMatch(/\.pane-divider::after\s*\{[^}]*inset:\s*0;[^}]*pointer-events:\s*auto;/);
    const wideFineBlocks = [...paneCanvasCss.matchAll(/@media\s*\(min-width:\s*769px\)\s*and\s*\(pointer:\s*fine\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1] ?? "");
    expect(wideFineBlocks.some((block) => /\.pane-divider\.is-horizontal::after\s*\{[^}]*top:\s*calc\(50%\s*-\s*var\(--space-2\)\);/.test(block))).toBe(true);
    const wideCoarseBlocks = [...paneCanvasCss.matchAll(/@media\s*\(min-width:\s*769px\)\s*and\s*\(pointer:\s*coarse\)\s*\{([\s\S]*?)\n\}/g)].map((m) => m[1] ?? "");
    expect(wideCoarseBlocks.some((block) => /\.pane-divider\.is-horizontal::after\s*\{[^}]*top:\s*calc\(50%\s*-\s*var\(--space-2\)\);[^}]*bottom:\s*calc\(-1\s*\*\s*var\(--space-1\)\);/.test(block))).toBe(true);
    // Phone/narrow media blocks must never shrink --pointer-target or .pane-divider below the pointer target.
    const narrowBlocks = [...stylesCss.matchAll(/@media\s*\(max-width:\s*768px\)[^{]*\{([\s\S]*?)\n\}/g)].map((m) => m[1] ?? "");
    const narrowCanvasBlocks = [...paneCanvasCss.matchAll(/@media\s*\(max-width:\s*768px\)[^{]*\{([\s\S]*?)\n\}/g)].map((m) => m[1] ?? "");
    for (const block of [...narrowBlocks, ...narrowCanvasBlocks]) {
      expect(block).not.toMatch(/--pointer-target\s*:/);
      expect(block).not.toMatch(/\.pane-divider\b/);
    }
  });
});

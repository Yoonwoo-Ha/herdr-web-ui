import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createElement, type RefObject } from "react";
import { openPage, type Page } from "./page.fixture.ts";
import type { GhosttyTerminal } from "./ghostty/terminal.ts";
import { SETTLE_FALLBACK_MS } from "./ghostty/settledCursor.ts";
import { usePanelLift } from "./usePanelLift.ts";

describe("usePanelLift", () => {
  let page: Page;
  beforeEach(() => { page = openPage(); });
  afterEach(async () => { await page.render(null); await page.close(); });

  it("keeps the grid's lift while a redraw's cursor sits at the top, and follows the settled row", async () => {
    const element = document.createElement("div");
    const host = document.createElement("div");
    const listeners: (() => void)[] = [];
    const state = { cursorY: 28, sync: false, shown: true };
    element.getBoundingClientRect = () => ({ top: 0, height: 300 }) as DOMRect;
    host.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    const term = {
      element, rows: 30,
      get synchronizedOutput() { return state.sync; },
      get cursorShown() { return state.shown; },
      get buffer() { return { active: { viewportY: 0, baseY: 0, get cursorY() { return state.cursorY; } } }; },
      onWriteParsed: (listener: () => void) => { listeners.push(listener); return { dispose() {} }; },
      onResize: () => ({ dispose() {} }),
    } as unknown as GhosttyTerminal;
    const write = (): void => { for (const listener of listeners) listener(); };
    const refs = { termRef: { current: term } as RefObject<GhosttyTerminal | null>, hostRef: { current: host } as RefObject<HTMLDivElement | null> };
    await page.render(createElement(() => { usePanelLift({ panelTop: 100, paneId: "p", ...refs }); return null; }));
    const lifted = element.style.transform;
    expect(lifted).toBe("translateY(-190px)");

    // a redraw: synchronized update open, cursor hidden and homed at row 0
    state.sync = true; state.shown = false; state.cursorY = 0;
    write();
    expect(element.style.transform).toBe(lifted);

    // it settles on the input row
    state.sync = false; state.shown = true; state.cursorY = 28;
    write();
    expect(element.style.transform).toBe(lifted);

    // a program that keeps its cursor hidden is followed after the wait
    state.shown = false; state.cursorY = 5;
    write();
    expect(element.style.transform).toBe(lifted);
    const deadline = Date.now() + SETTLE_FALLBACK_MS * 5;
    while (element.style.transform === lifted && Date.now() < deadline) await Bun.sleep(25);
    expect(element.style.transform).not.toBe(lifted);
  });

  it("preserves settled hidden-cursor lift across panelTop geometry changes without a 400ms drop", async () => {
    const element = document.createElement("div");
    const host = document.createElement("div");
    const state = { cursorY: 28, sync: false, shown: false };
    element.getBoundingClientRect = () => ({ top: 0, height: 300 }) as DOMRect;
    host.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    const term = {
      element, rows: 30,
      get synchronizedOutput() { return state.sync; },
      get cursorShown() { return state.shown; },
      get buffer() { return { active: { viewportY: 0, baseY: 0, get cursorY() { return state.cursorY; } } }; },
      onWriteParsed: () => ({ dispose() {} }),
      onResize: () => ({ dispose() {} }),
    } as unknown as GhosttyTerminal;
    const refs = { termRef: { current: term } as RefObject<GhosttyTerminal | null>, hostRef: { current: host } as RefObject<HTMLDivElement | null> };
    const Lift = ({ panelTop, paneId }: { panelTop: number | null; paneId: string | null }) => {
      usePanelLift({ panelTop, paneId, ...refs });
      return null;
    };

    await page.render(createElement(Lift, { panelTop: 100, paneId: "p" }));
    expect(element.style.transform).toBe("");
    const deadline = Date.now() + SETTLE_FALLBACK_MS * 5;
    while (element.style.transform === "" && Date.now() < deadline) await Bun.sleep(25);
    expect(element.style.transform).toBe("translateY(-190px)");

    // Geometry-only panelTop update keeps SettledCursor accepted and updates transform immediately
    await page.render(createElement(Lift, { panelTop: 140, paneId: "p" }));
    expect(element.style.transform).toBe("translateY(-150px)");

    // Mid-redraw panelTop change preserves the existing transform instead of blanking it
    state.sync = true;
    await page.render(createElement(Lift, { panelTop: 120, paneId: "p" }));
    expect(element.style.transform).toBe("translateY(-150px)");
    state.sync = false;

    // Switching paneId resets SettledCursor so the new pane waits before lifting a hidden cursor
    await page.render(createElement(Lift, { panelTop: 120, paneId: "p2" }));
    expect(element.style.transform).toBe("");

    // Closing the panel clears any transform
    await page.render(createElement(Lift, { panelTop: null, paneId: "p2" }));
    expect(element.style.transform).toBe("");
  });
});

import { afterEach, beforeEach, expect, it } from "bun:test";
import { useRef } from "react";

import { openPage, type Page } from "./page.fixture.ts";
import { SHEET_QUERY, useSheetSwipe } from "./sheets.ts";

const DOM_GLOBALS = ["Element", "HTMLElement"] as const;
let page: Page;
let realMatchMedia: typeof window.matchMedia;
let savedGlobals: Map<string, PropertyDescriptor | undefined>;

beforeEach(() => {
  page = openPage();
  savedGlobals = new Map(DOM_GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of DOM_GLOBALS) Object.defineProperty(globalThis, name, { configurable: true, value: page.window[name] });
  realMatchMedia = window.matchMedia;
  // a phone's width, where a dialog is a sheet
  window.matchMedia = ((query: string) => ({
    matches: query === SHEET_QUERY,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});

afterEach(async () => {
  window.matchMedia = realMatchMedia;
  await page.close();
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

/** A sheet holding a row of text and a drawing with one node that takes its own strokes. */
function Sheet({ onDismiss = () => {} }: { onDismiss?: () => void }) {
  const surface = useRef<HTMLDivElement>(null);
  useSheetSwipe(surface, onDismiss);
  return (
    <div className="scrim">
      <div ref={surface} data-testid="sheet">
        <p data-testid="row">A row</p>
        <svg>
          <g data-testid="background"><circle r={4} /></g>
          <g data-sheet-stroke="own"><circle data-testid="node" r={4} /></g>
        </svg>
      </div>
    </div>
  );
}

function touch(target: Element, type: string, ...ys: number[]): Event {
  const event = new page.window.Event(type, { bubbles: true, cancelable: true }) as unknown as Event;
  Object.defineProperty(event, "touches", { value: ys.map((clientY) => ({ clientX: 100, clientY })) });
  target.dispatchEvent(event);
  return event;
}

/** One finger put down on `target` and moved straight down by `dy`. */
function strokeDown(target: Element, dy: number): Event {
  touch(target, "touchstart", 100);
  return touch(target, "touchmove", 100 + dy);
}

const sheet = () => page.one('[data-testid="sheet"]');

it("follows a finger moving down from a row or from a drawing, and leaves a node of the drawing that takes its own strokes alone", async () => {
  await page.render(<Sheet />);

  strokeDown(page.one<SVGElement>('[data-testid="node"]'), 60);
  expect(sheet().style.transform).toBe("");

  for (const from of ["row", "background"]) {
    strokeDown(page.one<Element>(`[data-testid="${from}"]`), 60);
    expect([from, sheet().style.transform]).toEqual([from, "translateY(60px)"]);
    sheet().style.transform = "";
  }
});

it.each(["a second finger", "touchcancel"])("resets a long drag interrupted by %s and dismisses on the next swipe", async (interruption) => {
  let dismissals = 0;
  await page.render(<Sheet onDismiss={() => { dismissals++; }} />);
  const row = page.one('[data-testid="row"]');
  sheet().getBoundingClientRect = () => new DOMRect(0, 0, 320, 400);
  expect(strokeDown(row, 160).defaultPrevented).toBe(true);
  expect(sheet().style.transform).toBe("translateY(160px)");

  if (interruption === "a second finger") {
    touch(row, "touchstart", 260, 150);
    expect(sheet().style.transform).toBe("");
    expect(touch(row, "touchmove", 280, 130).defaultPrevented).toBe(false);
    touch(row, "touchend", 280);
    expect(touch(row, "touchmove", 300).defaultPrevented).toBe(false);
    touch(row, "touchend");
  } else {
    touch(row, "touchcancel");
  }
  expect(dismissals).toBe(0);
  expect(sheet().style.transform).toBe("");

  strokeDown(row, 160);
  touch(row, "touchend");
  expect(dismissals).toBe(1);
});

it("cancels only the scrim's own animations on drag and leaves child spinner animations running", async () => {
  await page.render(<Sheet />);
  const row = page.one('[data-testid="row"]');
  const surface = sheet();
  const scrim = surface.parentElement!;
  let scrimCancelled = 0;
  let childCancelled = 0;
  const scrimBeforeAnim = { effect: { target: scrim, pseudoElement: "::before" }, cancel: () => { scrimCancelled++; } };
  const childSpinnerAnim = { effect: { target: row, pseudoElement: null }, cancel: () => { childCancelled++; } };
  scrim.getAnimations = (() => [scrimBeforeAnim, childSpinnerAnim]) as unknown as typeof scrim.getAnimations;
  surface.getAnimations = (() => []) as unknown as typeof surface.getAnimations;

  strokeDown(row, 60);
  expect(scrimCancelled).toBe(1);
  expect(childCancelled).toBe(0);
});

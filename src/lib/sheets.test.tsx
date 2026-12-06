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
function Sheet() {
  const surface = useRef<HTMLDivElement>(null);
  useSheetSwipe(surface, () => {});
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

/** One finger put down on `target` and moved straight down by `dy`. */
function strokeDown(target: Element, dy: number): void {
  const touch = (type: string, y: number): Event => {
    const event = new page.window.Event(type, { bubbles: true, cancelable: true }) as unknown as Event;
    Object.defineProperty(event, "touches", { value: [{ clientX: 100, clientY: y }] });
    return event;
  };
  target.dispatchEvent(touch("touchstart", 100));
  target.dispatchEvent(touch("touchmove", 100 + dy));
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

import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";

import { watchKeyDrag, type LiftableKey } from "./keyBarDrag.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { HOLD_MS } from "./touchReorder.ts";

describe("a mouse on a key of the bar the editor draws", () => {
  let page: Page;
  let row: HTMLElement;
  let key: HTMLElement;
  let lifted: string[];
  let dropped: number;
  let clicks: number;
  let stop: () => void;
  // the drag reads the page's own Element and frames, which the test page keeps on its window
  const PAGE_GLOBALS = ["Element", "requestAnimationFrame", "cancelAnimationFrame"] as const;
  let kept: Map<string, PropertyDescriptor | undefined>;

  /** the row, `shown` wide over keys that take `keys` in all, and the drag watched on it */
  const watch = (shown: number, keys: number): void => {
    Object.defineProperties(row, { clientWidth: { configurable: true, value: shown }, scrollWidth: { configurable: true, value: keys } });
    stop = watchKeyDrag(page.container, {
      keyAt: (target): LiftableKey | null => target === key ? { id: "Tab", element: key, swipes: row } : null,
      onLift: ({ id }) => { lifted.push(id); },
      onMove: () => {},
      onDrop: () => { dropped++; },
      onCancel: () => {},
    });
  };
  /** the mouse's event at a point; `buttons` are those still down, the primary one unless the event is its release */
  const pointer = (type: string, x: number, y: number, buttons = type === "pointerup" ? 0 : 1): void => {
    key.dispatchEvent(new page.window.PointerEvent(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons, clientX: x, clientY: y, bubbles: true, cancelable: true }) as unknown as Event);
  };

  beforeEach(() => {
    jest.useFakeTimers();
    page = openPage();
    kept = new Map(PAGE_GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    Object.defineProperty(globalThis, "Element", { configurable: true, value: page.window.Element });
    Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: page.window.requestAnimationFrame.bind(page.window) });
    Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: page.window.cancelAnimationFrame.bind(page.window) });
    row = document.createElement("div");
    key = document.createElement("button");
    row.append(key);
    page.container.append(row);
    lifted = [];
    dropped = 0;
    clicks = 0;
    key.addEventListener("click", () => { clicks++; });
  });
  afterEach(async () => {
    stop();
    jest.useRealTimers();
    await page.close();
    for (const [name, descriptor] of kept) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });

  it("scrolls a row that runs past its end with a sideways drag, lifts no key, and its release is no click", () => {
    watch(300, 600);
    row.scrollLeft = 40;
    pointer("pointerdown", 200, 20);
    pointer("pointermove", 170, 21);
    expect(row.scrollLeft).toBe(70);
    pointer("pointermove", 120, 60);
    expect(row.scrollLeft).toBe(120);
    expect(lifted).toEqual([]);
    pointer("pointerup", 120, 60);
    key.click();
    expect(clicks).toBe(0);
  });

  it("lifts the key at once when it is pulled out of the row", () => {
    watch(300, 600);
    pointer("pointerdown", 200, 20);
    pointer("pointermove", 203, 2);
    expect(lifted).toEqual(["Tab"]);
    expect(row.scrollLeft).toBe(0);
  });

  it("lifts the key at once with any drag where the row has nothing to scroll", () => {
    watch(300, 300);
    pointer("pointerdown", 200, 20);
    pointer("pointermove", 170, 21);
    expect(lifted).toEqual(["Tab"]);
  });

  it("leaves a press that never moved a click, and lifts nothing after it", () => {
    watch(300, 600);
    pointer("pointerdown", 200, 20);
    pointer("pointerup", 200, 20);
    key.click();
    expect(clicks).toBe(1);
    jest.advanceTimersByTime(HOLD_MS);
    expect(lifted).toEqual([]);
  });

  it("lifts a key held still for the hold time, and not a moment sooner", () => {
    watch(300, 600);
    pointer("pointerdown", 200, 20);
    jest.advanceTimersByTime(HOLD_MS - 1);
    expect(lifted).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(lifted).toEqual(["Tab"]);
  });

  it("ends the press when the primary button is let go while another is still down", () => {
    watch(300, 600);
    pointer("pointerdown", 200, 20);
    pointer("pointermove", 200, 20, 2);
    jest.advanceTimersByTime(HOLD_MS);
    expect(lifted).toEqual([]);
  });

  it("drops a key that is up where the primary button is let go, another button still down", () => {
    watch(300, 600);
    pointer("pointerdown", 200, 20);
    pointer("pointermove", 203, 2);
    expect(lifted).toEqual(["Tab"]);
    pointer("pointermove", 203, -40, 2);
    expect(dropped).toBe(1);
    pointer("pointerup", 203, -40);
    expect(dropped).toBe(1);
  });
});

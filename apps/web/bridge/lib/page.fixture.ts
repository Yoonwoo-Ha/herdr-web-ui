/**
 * A DOM for terminal and relay tests. Timers and fetch stay Bun's, so fake
 * timers and fetch spies work as before. happy-dom's windows share their classes' prototypes, so what a
 * test stubs on `page.window.HTMLElement.prototype` and the like is put back when the page closes.
 */
import { BrowserErrorCaptureEnum, Window } from "happy-dom";
import { stubGlobals } from "./test-helpers.ts";

const GLOBALS = ["window", "document", "navigator", "getComputedStyle", "Node", "Element", "HTMLElement", "SVGElement", "DOMRect", "requestAnimationFrame", "cancelAnimationFrame"] as const;

type Snapshot = Map<object, Map<PropertyKey, PropertyDescriptor>>;

/** The own properties of every prototype and class the window's classes share with other windows. */
function snapshotClasses(window: Window): Snapshot {
  const snapshot: Snapshot = new Map();
  for (const name of Object.getOwnPropertyNames(window)) {
    const value: unknown = Object.getOwnPropertyDescriptor(window, name)?.value;
    if (typeof value !== "function" || typeof value.prototype !== "object" || value.prototype === null) continue;
    for (const target of [value, value.prototype as object]) {
      if (snapshot.has(target)) continue;
      snapshot.set(target, new Map(Reflect.ownKeys(target).map((key) => [key, Object.getOwnPropertyDescriptor(target, key)!])));
    }
  }
  return snapshot;
}

function restoreClasses(snapshot: Snapshot): void {
  for (const [target, descriptors] of snapshot) {
    for (const key of Reflect.ownKeys(target)) if (!descriptors.has(key)) Reflect.deleteProperty(target, key);
    for (const [key, descriptor] of descriptors) Object.defineProperty(target, key, descriptor);
  }
}

export interface Page {
  readonly window: Window;
  /** Restore the original descriptors on close, even for globals replaced several times by this page. */
  setGlobals(values: Record<string, unknown>): void;
  readonly container: HTMLElement;
  /** The one element in the container that `selector` matches; throws on none or several. */
  one<E extends Element = HTMLElement>(selector: string): E;
  /** Restores globals and shared prototypes. Close overlapping pages in reverse order. */
  close(): Promise<void>;
}

export function openPage(url = "http://localhost/"): Page {
  // by default happy-dom catches an error thrown in a listener and only reports it as the window's error event:
  // here it fails the dispatch, so the test that caused it fails
  const window = new Window({ url, settings: { errorCapture: BrowserErrorCaptureEnum.disabled } });
  // Route window timers through globalThis so Bun 1.5's jest.useFakeTimers() controls window.setTimeout/setInterval
  // calls too, while tracking per-page handles so page.close() cancels any pending timer before the next test opens.
  type TimerHandle = ReturnType<typeof setTimeout>;
  const timeouts = new Map<TimerHandle, typeof clearTimeout>();
  const intervals = new Map<TimerHandle, typeof clearInterval>();
  const pageSetTimeout = (callback: (...args: unknown[]) => void, delay?: number, ...rest: unknown[]): TimerHandle => {
    const clear = globalThis.clearTimeout;
    let id!: TimerHandle;
    id = globalThis.setTimeout((...args: unknown[]) => {
      timeouts.delete(id);
      callback(...args);
    }, delay, ...rest);
    timeouts.set(id, clear);
    return id;
  };
  const pageClearTimeout = (id?: TimerHandle): void => {
    if (id !== undefined) {
      const clear = timeouts.get(id);
      timeouts.delete(id);
      clear?.(id);
    }
    globalThis.clearTimeout(id);
  };
  const pageSetInterval = (callback: (...args: unknown[]) => void, delay?: number, ...rest: unknown[]): TimerHandle => {
    const clear = globalThis.clearInterval;
    const id = globalThis.setInterval(callback, delay, ...rest);
    intervals.set(id, clear);
    return id;
  };
  const pageClearInterval = (id?: TimerHandle): void => {
    if (id !== undefined) {
      const clear = intervals.get(id);
      intervals.delete(id);
      clear?.(id);
    }
    globalThis.clearInterval(id);
  };
  Object.defineProperties(window, {
    setTimeout: { configurable: true, writable: true, value: pageSetTimeout },
    clearTimeout: { configurable: true, writable: true, value: pageClearTimeout },
    setInterval: { configurable: true, writable: true, value: pageSetInterval },
    clearInterval: { configurable: true, writable: true, value: pageClearInterval },
  });
  const classes = snapshotClasses(window);
  const values: Record<(typeof GLOBALS)[number], unknown> = {
    window,
    document: window.document,
    navigator: window.navigator,
    getComputedStyle: window.getComputedStyle.bind(window),
    Node: window.Node,
    Element: window.Element,
    HTMLElement: window.HTMLElement,
    SVGElement: window.SVGElement,
    DOMRect: window.DOMRect,
    requestAnimationFrame: (cb: Parameters<Window["requestAnimationFrame"]>[0]) => window.requestAnimationFrame(cb),
    cancelAnimationFrame: (id: Parameters<Window["cancelAnimationFrame"]>[0]) => window.cancelAnimationFrame(id),
  };
  const restoreGlobals = [stubGlobals(values)];
  const container = window.document.createElement("div") as unknown as HTMLElement;
  window.document.body.appendChild(container as never);
  return {
    window,
    setGlobals(overrides) { restoreGlobals.push(stubGlobals(overrides)); },
    container,
    one<E extends Element>(selector: string): E {
      const found = container.querySelectorAll<E>(selector);
      if (found.length !== 1) throw new Error(`Expected 1 element matching ${selector}, found ${found.length}`);
      return found[0]!;
    },
    async close() {
      for (const [id, clear] of timeouts) { clear(id); globalThis.clearTimeout(id); }
      timeouts.clear();
      for (const [id, clear] of intervals) { clear(id); globalThis.clearInterval(id); }
      intervals.clear();
      try {
        await window.happyDOM.close();
      } finally {
        restoreClasses(classes);
        for (const restore of restoreGlobals.reverse()) restore();
      }
    },
  };
}

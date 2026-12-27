/**
 * A browser page for component and hook tests: happy-dom's window, document and navigator as globals,
 * and a react-dom root in its body, the way the app renders. Timers and fetch stay Bun's, so fake
 * timers and fetch spies work as before. happy-dom's windows share their classes' prototypes, so what a
 * test stubs on `page.window.HTMLElement.prototype` and the like is put back when the page closes.
 */
import { BrowserErrorCaptureEnum, Window } from "happy-dom";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { stubGlobals } from "./test-helpers.ts";
import { currentLanguage, setCurrentLanguage } from "../../../../next/bridge/lib/i18n/current.ts";

const GLOBALS = ["window", "document", "navigator", "getComputedStyle", "Node", "Element", "HTMLElement", "SVGElement", "DOMRect", "requestAnimationFrame", "cancelAnimationFrame", "IS_REACT_ACT_ENVIRONMENT"] as const;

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
  /** Where the root renders. */
  readonly container: HTMLElement;
  /** Renders `node` into the root, mounting it on the first call. */
  render(node: ReactNode): Promise<void>;
  /** The one element in the container that `selector` matches; throws on none or several. */
  one<E extends Element = HTMLElement>(selector: string): E;
  /** Types `value` into a text field the way a user does: React's onChange sees it. */
  type(field: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void>;
  /**
   * Unmounts the root and puts back the globals the page replaced and the UI language its settings chose as they
   * rendered (settings.ts), even when unmounting throws. What it puts back is what was there when the page opened, so
   * pages that are open together must close last opened first; and a language a test sets after `openPage()` is undone
   * here, so one meant to hold across pages is set before the first of them opens.
   */
  close(): Promise<void>;
}

/**
 * Holds the page window's repeating timers: `window.setInterval` registers a timer that never fires, and clearing it
 * forgets it. A test of the whole App outlives a one-second poll (the pane terminal's, a sidebar clock) on a slow
 * machine, and that tick's update renders outside act, where React's Scheduler can run it after the page closed and its
 * window went (CI run 48609309042). Held, a slow run sees what a fast one does: no tick within the test.
 */
export function holdIntervals(window: Window): void {
  const held = new Set<number>();
  const clearInterval = window.clearInterval.bind(window);
  let next = 0;
  Object.defineProperty(window, "setInterval", { configurable: true, writable: true, value: (): number => { held.add(--next); return next; } });
  Object.defineProperty(window, "clearInterval", {
    configurable: true,
    writable: true,
    value: (id?: Parameters<typeof clearInterval>[0] | number): void => {
      if (typeof id === "number" && held.delete(id)) return;
      // a handle this hold did not issue is the real timers' to clear, a numeric one included
      clearInterval(id as Parameters<typeof clearInterval>[0]);
    },
  });
}

/**
 * The props React last rendered on `element`. Only for a guard inside a handler that no event can reach:
 * React drops a click on a disabled button before its handler runs, so a test of the handler's own check
 * (a watch-only device may not answer) calls the handler from here, as a stale or scripted call would.
 */
export function reactProps(element: Element): Record<string, unknown> {
  const key = Object.keys(element).find((name) => name.startsWith("__reactProps$"));
  if (!key) throw new Error("React did not render this element");
  return (element as unknown as Record<string, Record<string, unknown>>)[key]!;
}

/** How long actUntil waits before it names what never came: far beyond a slow machine's module load. */
const ACT_UNTIL_MS = 10_000;

/**
 * Lets the page work until `holds`, for what no fixed number of turns covers: a module the page loads with import() is
 * read from the disk and compiled, and WebCrypto answers from another thread, each as slowly as the machine is busy (CI
 * job 157246466490). Every turn gives the event loop a pass by setImmediate, which fake timers leave alone. They do stop
 * every clock, so under them the test's own timeout is what ends a wait that never comes true.
 */
export async function actUntil(holds: () => boolean, what = holds.toString()): Promise<void> {
  const start = Bun.nanoseconds();
  while (!holds()) {
    if (Bun.nanoseconds() - start > ACT_UNTIL_MS * 1e6) throw new Error(`still not so after ${ACT_UNTIL_MS / 1000} s: ${what}`);
    await act(async () => { await new Promise<void>((resolve) => { setImmediate(resolve); }); });
  }
}

export function openPage(url = "http://localhost/"): Page {
  const language = currentLanguage();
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
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const restoreGlobals = [stubGlobals(values)];
  const container = window.document.createElement("div") as unknown as HTMLElement;
  window.document.body.appendChild(container as never);
  let root: Root | null = null;
  return {
    window,
    setGlobals(overrides) { restoreGlobals.push(stubGlobals(overrides)); },
    container,
    async render(node) {
      await act(async () => {
        root ??= createRoot(container);
        root.render(node);
      });
    },
    one<E extends Element>(selector: string): E {
      const found = container.querySelectorAll<E>(selector);
      if (found.length !== 1) throw new Error(`Expected 1 element matching ${selector}, found ${found.length}`);
      return found[0]!;
    },
    async type(field, value) {
      const prototype = field.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      await act(async () => {
        Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(field, value);
        field.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
      });
    },
    async close() {
      try {
        await act(async () => { root?.unmount(); });
      } finally {
        root = null;
        for (const [id, clear] of timeouts) { clear(id); globalThis.clearTimeout(id); }
        timeouts.clear();
        for (const [id, clear] of intervals) { clear(id); globalThis.clearInterval(id); }
        intervals.clear();
        try {
          await window.happyDOM.close();
        } finally {
          restoreClasses(classes);
          setCurrentLanguage(language);
          for (const restore of restoreGlobals.reverse()) restore();
        }
      }
    },
  };
}

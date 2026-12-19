import { sweepLocks } from "./pcSweepLocks.fixture.ts";
import { memoryAccountStore } from "../../../../../packages/account/store.ts";

export function createShellTestPage() {
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  let visibility: "visible" | "hidden" = "visible";
  const page = new EventTarget();
  // a tab past its launch: a front page stays on screen instead of opening the PC saved last (shell.tsx, launchPc)
  const sessionStore = new Map<string, string>();
  const accountStore = memoryAccountStore();
  for (const key of ["window", "document", "navigator", "localStorage", "sessionStorage", "matchMedia", "addEventListener", "removeEventListener", "dispatchEvent", "setTimeout", "clearTimeout", "setInterval", "clearInterval"]) descriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const timeouts = new Set<ReturnType<typeof setTimeout>>();
  const intervals = new Set<ReturnType<typeof setInterval>>();
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  const pageSetTimeout = Object.assign((...args: Parameters<typeof setTimeout>): ReturnType<typeof setTimeout> => {
    const [handler, timeout, ...rest] = args;
    let id!: ReturnType<typeof setTimeout>;
    const wrapped = typeof handler === "function" ? (...called: unknown[]) => { timeouts.delete(id); return (handler as (...a: unknown[]) => unknown)(...called); } : handler;
    id = realSetTimeout(wrapped as Parameters<typeof setTimeout>[0], timeout, ...rest);
    timeouts.add(id);
    return id;
  }, realSetTimeout) as unknown as typeof setTimeout;
  const pageClearTimeout = ((id: Parameters<typeof clearTimeout>[0]) => {
    if (id !== undefined) timeouts.delete(id as ReturnType<typeof setTimeout>);
    realClearTimeout(id);
  }) as typeof clearTimeout;
  const pageSetInterval = ((...args: Parameters<typeof setInterval>): ReturnType<typeof setInterval> => {
    const id = realSetInterval(...args);
    intervals.add(id);
    return id;
  }) as typeof setInterval;
  const pageClearInterval = ((id: Parameters<typeof clearInterval>[0]) => {
    if (id !== undefined) intervals.delete(id as ReturnType<typeof setInterval>);
    realClearInterval(id);
  }) as typeof clearInterval;
  // real timers armed by this simulated tab (waitForRead, armRefresh, pcSweep) go with the page at dispose,
  // just as global listeners do, so they never fire into a later test's page or fake clock
  Object.defineProperty(globalThis, "setTimeout", { configurable: true, writable: true, value: pageSetTimeout });
  Object.defineProperty(globalThis, "clearTimeout", { configurable: true, writable: true, value: pageClearTimeout });
  Object.defineProperty(globalThis, "setInterval", { configurable: true, writable: true, value: pageSetInterval });
  Object.defineProperty(globalThis, "clearInterval", { configurable: true, writable: true, value: pageClearInterval });
  const storage = (store: Map<string, string>) => ({ getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); }, removeItem: (key: string) => { store.delete(key); }, key: (i: number) => [...store.keys()][i] ?? null, get length() { return store.size; }, clear: () => store.clear() });
  const matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { locks: sweepLocks(), languages: ["en"], userAgent: "Mozilla/5.0 (X11; Linux x86_64)", maxTouchPoints: 0 } });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage(new Map()) });
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: storage(sessionStore) });
  Object.defineProperty(globalThis, "matchMedia", { configurable: true, value: matchMedia });
  // the page's window is its global, as in a browser: what the app listens for on globalThis (a sweep's pagehide, a
  // transport's online) goes with the page at dispose, instead of hearing a later test file's events
  const events = new EventTarget();
  for (const key of ["addEventListener", "removeEventListener", "dispatchEvent"] as const) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: events[key].bind(events) });
  Object.defineProperty(globalThis, "window", { configurable: true, value: {
    location: { href: "https://app.ovis.sh/", search: "", hash: "", origin: "https://app.ovis.sh", pathname: "/" },
    history: { state: { ovisRoute: { visited: true } }, replaceState(state: unknown) { Object.assign(this, { state }); } },
    matchMedia, innerWidth: 1440,
    // a browser window's own timers, delegated through globalThis so both dispose tracking and jest.useFakeTimers() apply
    get setTimeout() { return globalThis.setTimeout; },
    get clearTimeout() { return globalThis.clearTimeout; },
    addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events), dispatchEvent: events.dispatchEvent.bind(events),
  } });
  Object.defineProperty(globalThis, "document", { configurable: true, value: {
    cookie: "",
    get visibilityState() { return visibility; },
    documentElement: { dataset: {}, style: { setProperty() {}, removeProperty() {} } },
    querySelector: () => null,
    addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), dispatchEvent: page.dispatchEvent.bind(page),
  } });
  return { page, accountStore, sessionStore, setVisibility: (next: typeof visibility) => { visibility = next; }, dispose: () => {
    for (const id of timeouts) realClearTimeout(id);
    timeouts.clear();
    for (const id of intervals) realClearInterval(id);
    intervals.clear();
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    descriptors.clear();
  } };
}

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest, mock } from "bun:test";
import { act, createElement, useReducer } from "react";
import { FILE_PREVIEW_KEY, sheetStep } from "./historyKeys.ts";
import { backUnderCurrentEntry } from "./historyNavigation.ts";
import { stubGlobals } from "./test-helpers.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { addressBarRefs, useAddressBarOf, type ShownPlace, type Snapshot } from "./useAddressBar.fixture.ts";

/**
 * The module on a browser whose Back skips the entries of a page that added one with no tap since
 * the last Back or Forward (Chromium): it is told by `navigator.userActivation` and a Chrome user
 * agent, read once when the module loads, so this file has a browser of its own.
 */
let restoreBrowser: () => void;

/** A history with the browser's key for each entry (kept by a replace, new with a push), the Navigation API's way onto one, and taps. */
function fakeBrowser() {
  let keys = 0;
  const entries: Array<{ state: unknown; href: string; key: string }> = [{ state: null, href: "/?pane=a", key: "k0" }];
  let index = 0;
  const activation = { isActive: false };
  /** the browser drops the next traversal asked for by key, as when another one overtakes it */
  let dropping = false;
  /** the next way asked for by key stays on its way until the test drops it */
  let stalled: "next" | (() => void) | null = null;
  /** the next way asked for by key stays on its way until the test lands it */
  let late: "next" | (() => void) | null = null;
  let silentBack = false;
  type Pop = { state: unknown; stopImmediatePropagation: () => void };
  const listeners = new Map<string, Array<(event: Pop) => void>>();
  const observers = new Set<(event: Pop) => void>();
  type Way = { committed: Promise<void>; finished: Promise<void> };
  /**
   * Traversals asked for by key that are still on their way, by the key they go to. As Chromium does, the first traversal
   * to reach that entry, a Back of the user's too, takes the request and its info; and a second traverseTo there is the
   * same request, its info ignored.
   */
  const requests = new Map<string, { info: unknown; way: Way; took: () => void }>();
  /** a traversal's navigate event, with the info of the request it took and whether the user asked for it, comes just before its popstate */
  const land = (next: number, info?: unknown, userInitiated = false): void => {
    if (next === index || next < 0 || next >= entries.length) return;
    index = next;
    const request = requests.get(entries[next]!.key);
    if (request !== undefined) { requests.delete(entries[next]!.key); info = request.info; request.took(); }
    queueMicrotask(() => {
      for (const listener of listeners.get("navigate") ?? []) listener({ info, userInitiated } as unknown as Pop);
      // one event for every listener in the order they were added, until one stops it
      let stopped = false;
      const event: Pop = { state: entries[index]!.state, stopImmediatePropagation: () => { stopped = true; } };
      for (const listener of listeners.get("popstate") ?? []) { if (stopped) break; listener(event); }
    });
  };
  const history = {
    get state() { return entries[index]!.state; },
    pushState(state: unknown, _title: string, url?: string | null) { entries.splice(index + 1); keys += 1; entries.push({ state, href: url ?? entries[index]!.href, key: `k${keys}` }); index += 1; },
    replaceState(state: unknown, _title: string, url?: string | null) { entries[index] = { state, href: url ?? entries[index]!.href, key: entries[index]!.key }; },
    back() {
      if (silentBack) { silentBack = false; index -= 1; return; }
      land(index - 1, undefined, true);
    },
    forward() { land(index + 1, undefined, true); },
    // a step by count is what the browser drops with a way by key: `back` and `forward` are the user's own here
    go(by: number) { if (!dropping) land(index + by); },
  };
  const window = {
    history,
    get location() {
      const { href } = entries[index]!;
      const { pathname, search, hash } = new URL(href, "http://localhost");
      return { href, pathname, search, hash };
    },
    navigation: {
      get currentEntry() { return { key: entries[index]!.key, index }; },
      entries() { return entries.map((entry, at) => ({ key: entry.key, index: at })); },
      addEventListener(type: string, listener: (event: Pop) => void) { listeners.set(type, [...(listeners.get(type) ?? []), listener]); },
      traverseTo(key: string, options?: { info?: unknown }): Way {
        const pending = requests.get(key);
        if (pending !== undefined) return pending.way;
        if (dropping) return { committed: Promise.reject(new Error("dropped")), finished: Promise.reject(new Error("dropped")) };
        if (stalled === "next" || late === "next") {
          const { promise, resolve, reject } = Promise.withResolvers<void>();
          const request = { info: options?.info, way: { committed: promise, finished: promise }, took: () => resolve() };
          requests.set(key, request);
          const mine = (): boolean => requests.get(key) === request;
          if (stalled === "next") stalled = () => { if (mine()) { requests.delete(key); reject(new Error("dropped")); } };
          else late = () => { if (mine()) land(entries.findIndex((entry) => entry.key === key)); };
          return request.way;
        }
        land(entries.findIndex((entry) => entry.key === key), options?.info);
        return { committed: Promise.resolve(), finished: Promise.resolve() };
      },
    },
    addEventListener(type: string, listener: (event: Pop) => void) { listeners.set(type, [...(listeners.get(type) ?? []), listener]); },
    removeEventListener(type: string, listener: (event: Pop) => void) { listeners.set(type, (listeners.get(type) ?? []).filter((kept) => kept !== listener)); },
  };
  return {
    window, entries, activation,
    at: () => index,
    key: () => entries[index]!.key,
    drop: (on: boolean) => { dropping = on; },
    stall: (): (() => void) => { stalled = "next"; return () => { if (typeof stalled === "function") stalled(); stalled = null; }; },
    /** holds the next way asked for by key: the returned call lands it, or only stops holding when none was asked for */
    delay: (): (() => void) => { late = "next"; return () => { if (typeof late === "function") late(); late = null; }; },
    muteNextBack: () => { silentBack = true; },
    /** an entry the browser makes by itself, as for a #fragment: none of the page's writers sees it */
    fragment: (href: string) => { entries.splice(index + 1); keys += 1; entries.push({ state: null, href, key: `k${keys}` }); index += 1; },
    observe(listener: (event: Pop) => void, order: "first" | "last" = "last") {
      observers.add(listener);
      if (order === "first") listeners.set("popstate", [listener, ...(listeners.get("popstate") ?? [])]);
      else window.addEventListener("popstate", listener);
      return () => window.removeEventListener("popstate", listener);
    },
    clearObservers() {
      for (const listener of observers) window.removeEventListener("popstate", listener);
      observers.clear();
    },
    tap: () => { activation.isActive = true; for (const listener of listeners.get("pointerup") ?? []) listener({ state: null, stopImmediatePropagation: () => {} }); },
  };
}
const fake = fakeBrowser();
const h = fake.window.history;
const settled = async () => {
  jest.advanceTimersByTime(1);
  // land() queues popstate, which can in turn queue the return to a sheet that refused Back.
  await new Promise<void>((resolve) => queueMicrotask(resolve));
};
let sheetHistory: typeof import("./sheetHistory.ts");
const enter = (onBack: () => boolean | void, returns = false): (() => void) => { const id = sheetHistory.enterSheet(onBack, null, false, returns); return () => sheetHistory.leaveSheet(id); };

const stay = (onBack: () => boolean | void): (() => void) => { const id = sheetHistory.enterSheet(onBack, null, true); return () => sheetHistory.leaveSheet(id); };

async function backToB() {
  const start = fake.at();
  fake.tap();
  h.pushState({ pane: "b" }, "", "/?pane=b");
  h.pushState({ pane: "c" }, "", "/?pane=c");
  h.back(); await settled();
  return start;
}

beforeAll(async () => {
  restoreBrowser = stubGlobals({ window: fake.window, navigator: { userAgent: "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Mobile Safari/537.36", userActivation: fake.activation } });
  const modulePath = "./sheetHistory.ts?sheet-history-skips-test";
  sheetHistory = await import(modulePath);
});
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { fake.clearObservers(); jest.useRealTimers(); });
afterAll(() => restoreBrowser());

async function refuseBothDirections(keyed: boolean) {
  const start = await backToB();
  if (!keyed) {
    h.replaceState({ pane: "b", shown: true }, "", "/?pane=b");
    expect((h.state as Record<string, unknown>)["shown"]).toBe(true);
  }
  const entry = fake.key();
  const steps: Array<[boolean, boolean, unknown]> = [];
  const stopListening = fake.observe((event) => {
    steps.push([sheetStep.holds(event as unknown as Event), sheetHistory.sheetSteppedOff(), (event.state as Record<string, unknown> | null)?.["pane"] ?? null]);
  });
  let asked = 0;
  const entries = fake.entries.length;
  const leave = enter(() => { asked += 1; return false; });
  expect(fake.entries.length).toBe(entries);
  expect(fake.key()).toBe(entry);
  for (const [index, direction] of (["back", "forward"] as const).entries()) {
    h[direction](); await settled();
    expect(asked).toBe(index + 1);
    expect(fake.key()).toBe(entry);
    expect(fake.at()).toBe(start + 1);
    expect(fake.entries.length).toBe(entries);
    expect(steps.splice(0)).toEqual([[true, true, direction === "back" ? null : "c"], [true, true, "b"]]);
  }
  if (keyed) {
    fake.tap();
    expect(fake.at()).toBe(start + 2);
    h.back(); await settled();
    expect(asked).toBe(3); expect(fake.at()).toBe(start + 2);
    expect(steps.map(([held]) => held)).toEqual([false, false]);
  }
  stopListening();
  leave(); await settled();
  expect(fake.at()).toBe(start + 1);
  h.back(); await settled();
  expect(fake.at()).toBe(start);
  expect(sheetHistory.sheetSteppedOff()).toBe(false);
}

describe("a phone's sheet where Back skips an entry made with no tap", () => {
  it("waits for a tap to make the entry of a sheet that opened with none, and makes it then", async () => {
    const start = fake.at();
    let closed = 0;
    const leave = enter(() => { closed += 1; });
    expect(fake.entries.length).toBe(start + 1);
    fake.tap();
    expect(fake.entries.length).toBe(start + 2); expect(fake.at()).toBe(start + 1);
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leave(); await settled();
  });

  it("makes no entry for a sheet that opens after a Back with no new tap, until one comes", async () => {
    const start = fake.at();
    fake.tap();
    const leaveFirst = enter(() => {});
    h.back(); await settled();
    leaveFirst(); await settled();
    expect(fake.at()).toBe(start);
    const entries = fake.entries.length;
    const leaveSecond = enter(() => {});
    await settled();
    expect(fake.entries.length).toBe(entries); expect(fake.at()).toBe(start);
    fake.tap();
    expect(fake.at()).toBe(start + 1);
    leaveSecond(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("steps off a later sheet after Chromium committed a Back without firing any events", async () => {
    const start = fake.at();
    fake.tap();
    const leaveFirst = enter(() => {});
    fake.muteNextBack();
    leaveFirst(); await settled();
    expect(fake.at()).toBe(start);
    fake.tap();
    const leaveNext = enter(() => {});
    expect(fake.at()).toBe(start + 1);
    leaveNext(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("does not strand the entry of an automatic approval that opens after a silent Back", async () => {
    const start = fake.at();
    fake.tap();
    fake.muteNextBack();
    enter(() => {})(); await settled();
    fake.activation.isActive = false;
    const leaveApproval = enter(() => false);
    fake.tap();
    leaveApproval(); await settled();
    enter(() => {})(); await settled();
    expect(fake.at()).toBe(start);
  });

  it.each(["/?", "/#"])("steps off the confirmation after widening restores the sidebar preference in its %s URL", async (base) => {
    const start = fake.at();
    const history = fake.window.history;
    const before = fake.window.location.href;
    const document = Object.getOwnPropertyDescriptor(globalThis, "document");
    if (base === "/#") Object.defineProperty(globalThis, "document", { configurable: true, value: { querySelector: () => ({ getAttribute: () => "relay" }) } });
    try {
      history.replaceState(history.state, "", `${base}pane=a&settings=devices`);
      fake.tap();
      const leave = enter(() => {});
      history.replaceState(history.state, "", `${fake.window.location.href}&sidebar=hidden`);
      leave(); await settled();
      expect(fake.at()).toBe(start);
    } finally {
      history.replaceState(history.state, "", before);
      if (document) Object.defineProperty(globalThis, "document", document); else Reflect.deleteProperty(globalThis, "document");
    }
  });

  it("rebuilds Settings levels when dismissing a confirmation lands without a popstate", async () => {
    const settingsPath = "./settingsHistory.ts?sheet-history-skips-test";
    const settings: typeof import("./settingsHistory.ts") = await import(settingsPath);
    const start = fake.at();
    fake.tap();
    settings.recordSettings(settings.settingsLevels(true, "devices", false));
    const leave = enter(() => {});
    settings.recordSettings(settings.settingsLevels(false, "devices", false));
    fake.muteNextBack();
    leave(); await settled();
    jest.advanceTimersByTime(1000);
    await settled();
    expect(settings.settingsEntry(h.state)).toEqual({ page: "devices", keyBar: false, depth: 1 });
    settings.recordSettings([]);
    await settled();
    expect(fake.at()).toBe(start);
  });

  it("goes again onto the entry of a sheet that refuses Back, and tells the app both steps were the sheet's own", async () => {
    const start = fake.at();
    let busy = true;
    let asked = 0;
    const own: boolean[] = [];
    fake.observe(() => { own.push(sheetHistory.sheetSteppedOff()); });
    fake.tap();
    const leave = enter(() => { asked += 1; if (busy) return false; });
    const entry = fake.key();
    const entries = fake.entries.length;
    h.back(); await settled();
    expect(asked).toBe(1); expect(fake.key()).toBe(entry); expect(fake.entries.length).toBe(entries);
    expect(own).toEqual([true, true]);
    busy = false;
    h.back(); await settled();
    expect(asked).toBe(2); expect(fake.at()).toBe(start);
    expect(own).toEqual([true, true, false]);
    leave(); await settled();
  });

  it("makes the entry of a sheet that refused Back at the next tap, when the way back onto its old one is dropped", async () => {
    const start = fake.at();
    let busy = true;
    fake.tap();
    const leave = enter(() => { if (busy) return false; });
    const entries = fake.entries.length;
    fake.drop(true);
    h.back(); await settled();
    fake.drop(false);
    expect(fake.at()).toBe(start); expect(fake.entries.length).toBe(entries);
    fake.tap();
    expect(fake.at()).toBe(start + 1);
    busy = false;
    h.back(); await settled();
    expect(fake.at()).toBe(start);
    leave(); await settled();
  });

  it("goes again onto the entry the sheet on top took from the one under it, which Back leaves up", async () => {
    const start = fake.at();
    let drawerClosed = 0;
    let menuClosed = 0;
    fake.tap();
    const leaveDrawer = enter(() => { drawerClosed += 1; });
    const entry = fake.key();
    fake.tap();
    const leaveMenu = enter(() => { menuClosed += 1; });
    const entries = fake.entries.length;
    expect(fake.key()).toBe(entry);
    h.back(); await settled();
    expect(menuClosed).toBe(1); expect(drawerClosed).toBe(0);
    expect(fake.key()).toBe(entry); expect(fake.entries.length).toBe(entries);
    leaveMenu(); await settled();
    expect(fake.key()).toBe(entry);
    h.back(); await settled();
    expect(drawerClosed).toBe(1); expect(fake.at()).toBe(start);
    leaveDrawer(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("tells the app its way back onto the entry Back left is on its way until it lands, so no address is written on the entry under it", async () => {
    const start = fake.at();
    fake.tap();
    const leaveDrawer = enter(() => {});
    fake.tap();
    const leaveMenu = enter(() => {});
    const entry = fake.key();
    const pending: Array<["sheet's entry" | "entry under it", boolean]> = [];
    const stopListening = fake.observe((event) => {
      pending.push([(event.state as Record<string, unknown> | null)?.["ovis:sheet"] === undefined ? "entry under it" : "sheet's entry", sheetHistory.sheetTraversalPending()]);
    });
    h.back(); await settled();
    expect(pending).toEqual([["entry under it", true], ["sheet's entry", false]]);
    expect(fake.key()).toBe(entry);
    stopListening();
    leaveMenu(); await settled();
    h.back(); await settled();
    leaveDrawer(); await settled();
    expect(fake.at()).toBe(start);
    expect(sheetHistory.sheetTraversalPending()).toBe(false);
  });

  it("keeps the address off the entry under a sheet whose way back the browser dropped until a tap makes its entry, and says so then", async () => {
    const start = fake.at();
    fake.tap();
    const leaveDrawer = enter(() => {});
    fake.tap();
    const leaveMenu = enter(() => {});
    let over = 0;
    const stop = sheetHistory.onSheetTraversalOver(() => { over += 1; });
    fake.drop(true);
    h.back(); await settled(); await settled();
    fake.drop(false);
    expect(fake.at()).toBe(start);
    expect(sheetHistory.sheetTraversalPending()).toBe(true);
    leaveMenu(); await settled();
    expect(sheetHistory.sheetTraversalPending()).toBe(true); expect(over).toBe(0);
    fake.tap();
    expect(fake.at()).toBe(start + 1);
    expect(sheetHistory.sheetTraversalPending()).toBe(false); expect(over).toBe(1);
    stop();
    h.back(); await settled();
    leaveDrawer(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("tells nothing when the way back for a sheet with no entry that refused Back is dropped: the history is still on another pane's entry", async () => {
    const start = await backToB();
    const leave = enter(() => false);
    let over = 0;
    const stop = sheetHistory.onSheetTraversalOver(() => { over += 1; });
    fake.drop(true);
    h.back(); await settled(); await settled();
    fake.drop(false);
    expect(fake.at()).toBe(start);
    expect(over).toBe(0);
    stop();
    leave(); await settled();
    jest.advanceTimersByTime(1000);
    h.forward(); await settled();
    h.back(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("steps off the entry again when the sheet it came back for closed before the way back landed", async () => {
    const start = fake.at();
    let drawerClosed = 0;
    fake.tap();
    const leaveDrawer = enter(() => { drawerClosed += 1; });
    fake.tap();
    const leaveMenu = enter(() => {});
    // the drawer closes by itself while the history is on its way back onto the entry for it: an
    // app's listener, after the module's, closes it as the Back that closed the menu is heard, and
    // its own leave runs before that way back lands (a browser lands a traversal later than a timer)
    let closing = true;
    fake.observe(() => { if (closing) { closing = false; leaveDrawer(); jest.advanceTimersByTime(1); } });
    h.back(); await settled(); await settled();
    leaveMenu(); await settled();
    expect(fake.at()).toBe(start);
    expect(drawerClosed).toBe(0);
    expect(sheetHistory.sheetSteppedOff()).toBe(true);
  });

  it("makes the entry of a sheet that opens with no new tap after a closed sheet's own step: the tap before it still counts", async () => {
    const start = fake.at();
    fake.tap();
    const leaveFirst = enter(() => {});
    expect(fake.at()).toBe(start + 1);
    leaveFirst(); await settled();
    expect(fake.at()).toBe(start);
    let closed = 0;
    const leaveSecond = enter(() => { closed += 1; });
    expect(fake.at()).toBe(start + 1);
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leaveSecond(); await settled();
  });

  it("takes the entry the user's Back left for the file list that comes back in front with it, and tells the file's viewer the way onto it is not its own", async () => {
    const start = fake.at();
    const address = fake.window.location.href;
    const shown: unknown[] = [];
    fake.observe((event) => { shown.push(sheetStep.taking(event as unknown as Event) ? "taken" : (event.state as Record<string, unknown> | null)?.["file"] ?? null); });
    fake.tap();
    h.pushState({ file: "notes.txt" }, "", "/?pane=a&file=notes.txt");
    const fileEntry = fake.key();
    h.back(); await settled();
    expect(shown).toEqual([null]);
    let closed = 0;
    const entries = fake.entries.length;
    const leave = enter(() => { closed += 1; }, true);
    await settled();
    expect(fake.key()).toBe(fileEntry); expect(fake.entries.length).toBe(entries);
    expect((h.state as Record<string, unknown>)["file"]).toBeUndefined();
    expect(typeof (h.state as Record<string, unknown>)["ovis:sheet"]).toBe("string");
    expect(fake.window.location.href).toBe(address);
    expect(sheetHistory.sheetSteppedOff()).toBe(true);
    expect(shown).toEqual([null, "taken"]);
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    expect(shown).toEqual([null, "taken", null]);
    leave(); await settled();
  });

  it("goes back off that entry when the list closed before the way onto it landed, and the file is not shown again", async () => {
    const start = fake.at();
    const shown: unknown[] = [];
    fake.observe((event) => { shown.push(sheetStep.taking(event as unknown as Event) ? "taken" : (event.state as Record<string, unknown> | null)?.["file"] ?? null); });
    fake.tap();
    h.pushState({ file: "notes.txt" }, "");
    h.back(); await settled();
    const leave = enter(() => {}, true);
    expect(fake.at()).toBe(start + 1);
    leave();
    await settled(); await settled();
    expect(fake.at()).toBe(start);
    expect(shown).toEqual([null, "taken", null]);
    expect(sheetHistory.sheetSteppedOff()).toBe(true);
  });

  it("waits for a tap after all when the browser drops the way onto the entry the Back left", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ file: "notes.txt" }, "");
    h.back(); await settled();
    fake.drop(true);
    let closed = 0;
    const leave = enter(() => { closed += 1; }, true);
    await settled();
    fake.drop(false);
    expect(fake.at()).toBe(start);
    fake.tap();
    expect(fake.at()).toBe(start + 1);
    expect(typeof (h.state as Record<string, unknown>)["ovis:sheet"]).toBe("string");
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leave(); await settled();
  });

  it("takes the app's own step as its own when it lands after the wait for it ended: no way back onto the entry it left, which would close the next sheet", async () => {
    const start = fake.at();
    fake.tap();
    const leaveFiles = enter(() => {}, true);
    // a diff opened from the list takes the list's entry, and the list goes under it
    h.pushState({ diff: true }, "");
    leaveFiles(); await settled();
    expect(fake.at()).toBe(start + 1);
    const landClose = fake.delay();
    void backUnderCurrentEntry(1);
    jest.advanceTimersByTime(1000);
    landClose(); await settled();
    expect(fake.at()).toBe(start);
    // the list comes back from under the diff, and closes before any way onto an entry it asked for lands
    const landReturn = fake.delay();
    const leaveAgain = enter(() => {}, true);
    leaveAgain(); await settled();
    let closed = 0;
    const leaveNext = enter(() => { closed += 1; });
    landReturn(); await settled(); await settled();
    expect(closed).toBe(0);
    leaveNext(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("takes a Back of the user's that reaches the entry the app's own step goes to first for the user's, though it carries the step's info: the sheet up closes, and the step is over", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ diff: true }, "");
    const landStep = fake.delay();
    void backUnderCurrentEntry(1);
    let closed = 0;
    const leave = enter(() => { closed += 1; });
    // the user's Back takes the step's request: its navigate event carries the step's info, and says the user asked for it
    h.back(); await settled();
    expect(fake.at()).toBe(start);
    expect(closed).toBe(1);
    // nothing is on its way any more: a sheet opened now makes its entry at the next tap
    const leaveNext = enter(() => {});
    fake.tap();
    expect(fake.at()).toBe(start + 1);
    landStep(); await settled();
    expect(fake.at()).toBe(start + 1);
    leaveNext(); await settled();
    leave(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("ends only its own step when the browser drops it: a step asked after it, to another entry, still lands as the app's own", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ diff: 1 }, "");
    h.pushState({ diff: 2 }, "");
    const dropFirst = fake.stall();
    void backUnderCurrentEntry(2);
    const landSecond = fake.delay();
    void backUnderCurrentEntry(1);
    let closed = 0;
    const leave = enter(() => { closed += 1; });
    // the first step's drop is told after the second was asked: the sheet still waits for the second
    dropFirst(); await settled();
    expect(fake.at()).toBe(start + 2); expect(fake.entries.length).toBe(start + 3);
    landSecond(); await settled();
    expect(closed).toBe(0);
    expect(fake.at()).toBe(start + 2); expect(typeof (h.state as Record<string, unknown>)["ovis:sheet"]).toBe("string");
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start + 1);
    leave(); await settled();
  });

  it("takes the landing of two steps to the same entry, which the browser makes one request under the first step's info, as the app's own", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ diff: 1 }, "");
    h.pushState({ diff: 2 }, "");
    const landFirst = fake.delay();
    void backUnderCurrentEntry(1);
    void backUnderCurrentEntry(1);
    let closed = 0;
    const leave = enter(() => { closed += 1; });
    jest.advanceTimersByTime(1000);
    landFirst(); await settled();
    expect(closed).toBe(0);
    expect(fake.at()).toBe(start + 2); expect(typeof (h.state as Record<string, unknown>)["ovis:sheet"]).toBe("string");
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start + 1);
    // both steps are over: a sheet opened now makes its entry at the next tap
    const leaveNext = enter(() => {});
    fake.tap();
    expect(fake.at()).toBe(start + 2);
    leaveNext(); await settled();
    leave(); await settled();
    expect(fake.at()).toBe(start + 1);
  });

  it("keeps the app's own step the app's when what asked for it closes another way meanwhile: its late landing closes no sheet", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ diff: true }, "");
    const landStep = fake.delay();
    void backUnderCurrentEntry(1);
    // the viewer is released while its step is on its way: the traversal goes on, and its entry names it no more
    h.replaceState({}, "");
    let closed = 0;
    const leave = enter(() => { closed += 1; });
    jest.advanceTimersByTime(1000);
    landStep(); await settled();
    expect(closed).toBe(0);
    expect(fake.at()).toBe(start + 1); expect(typeof (h.state as Record<string, unknown>)["ovis:sheet"]).toBe("string");
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leave(); await settled();
  });

  it("takes a Back of the user's that lands short of the entry the app's own step goes onto, with no request on its navigate event, for the user's: the sheet up closes, the step's own landing after it ends the step, and the next sheet makes its entry at a tap", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ diff: 1 }, "");
    h.pushState({ diff: 2 }, "");
    const landStep = fake.delay();
    void backUnderCurrentEntry(2);
    let closed = 0;
    const leave = enter(() => { closed += 1; });
    h.back(); await settled();
    expect(fake.at()).toBe(start + 1);
    expect(closed).toBe(1);
    leave(); await settled();
    landStep(); await settled();
    expect(fake.at()).toBe(start);
    expect(closed).toBe(1);
    const leaveNext = enter(() => {});
    fake.tap();
    expect(fake.at()).toBe(start + 1); expect(typeof (h.state as Record<string, unknown>)["ovis:sheet"]).toBe("string");
    leaveNext(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("leaves the entry ahead alone once a tap came: the sheet makes its own", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ file: "notes.txt" }, "");
    const fileEntry = fake.key();
    h.back(); await settled();
    fake.tap();
    const leave = enter(() => {}, true);
    await settled();
    expect(fake.at()).toBe(start + 1); expect(fake.key()).not.toBe(fileEntry);
    leave(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("makes the entry of a dialog that comes back from under a file closed by its own control, with no new tap", async () => {
    const start = fake.at();
    fake.tap();
    const leaveFiles = enter(() => {});
    h.pushState({ file: true }, "");
    leaveFiles(); await settled();
    expect(fake.at()).toBe(start + 1);
    expect(sheetStep.goingBack(h.state)).toBe(false);
    h.go(-1); await settled();
    expect(fake.at()).toBe(start);
    let closed = 0;
    const leaveAgain = enter(() => { closed += 1; });
    expect(fake.at()).toBe(start + 1);
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leaveAgain(); await settled();
  });

  it("makes the entry of a sheet left up by a step the app took by itself at once, where the step landed", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ dialog: true }, "");
    let closed = 0;
    const leave = enter(() => { closed += 1; });
    expect(fake.at()).toBe(start + 2);
    expect(sheetStep.goingBack(h.state)).toBe(true);
    h.go(-2); await settled();
    expect(closed).toBe(0);
    expect(fake.at()).toBe(start + 1); expect(fake.entries.length).toBe(start + 2);
    expect((h.state as Record<string, unknown>)["dialog"]).toBeUndefined();
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leave(); await settled();
  });

  it("holds both steps when an entryless sheet refuses Back or Forward until the next tap", () => refuseBothDirections(true));

  it("answers a listener that hears the event before its own does: the sheets are asked then, and once", async () => {
    const start = await backToB();
    const entry = fake.key();
    const held: boolean[] = [];
    const stopListening = fake.observe((event) => { held.push(sheetStep.holds(event as unknown as Event)); }, "first");
    let asked = 0;
    const leave = enter(() => { asked += 1; return false; });
    h.back(); await settled();
    expect(held).toEqual([true, true]);
    expect(asked).toBe(1); expect(fake.key()).toBe(entry);
    stopListening();
    leave(); await settled();
    h.back(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("asks the sheet opened last first, and one that refuses keeps Back from the sheets under it", async () => {
    const start = await backToB();
    const entry = fake.key();
    let closed = 0;
    const leaveUnder = enter(() => { closed += 1; });
    const leaveOver = enter(() => false);
    h.back(); await settled();
    expect(closed).toBe(0); expect(fake.key()).toBe(entry);
    leaveOver(); await settled();
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leaveUnder(); await settled();
  });

  it("takes the way back again when another Back overtakes it: the history still ends on the entry it stood on", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ pane: "b" }, "", "/?pane=b");
    h.pushState({ pane: "c" }, "", "/?pane=c");
    h.pushState({ pane: "d" }, "", "/?pane=d");
    h.back(); await settled();
    const entry = fake.key();
    const leave = enter(() => false);
    // the browser drops the way back onto C, as when the user's second Back overtakes it
    fake.drop(true);
    h.back(); await settled();
    fake.drop(false);
    expect(fake.at()).toBe(start + 1);
    h.back(); await settled();
    expect(fake.key()).toBe(entry);
    leave(); await settled();
    h.back(); await settled();
    expect(fake.at()).toBe(start + 1); expect(sheetHistory.sheetSteppedOff()).toBe(false);
    h.back(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("follows the user's Forward onto the entry a refused Back left, once the request that refused is gone and the way back never landed", async () => {
    const start = await backToB();
    const entry = fake.key();
    const held: boolean[] = [];
    const stopListening = fake.observe((event) => { held.push(sheetStep.holds(event as unknown as Event)); });
    const leave = enter(() => false);
    fake.drop(true);
    h.back(); await settled();
    fake.drop(false);
    expect(fake.at()).toBe(start); expect(held).toEqual([true]);
    leave(); await settled();
    h.forward(); await settled();
    expect(fake.key()).toBe(entry);
    expect(held).toEqual([true, false]); expect(sheetHistory.sheetSteppedOff()).toBe(false);
    stopListening();
    h.back(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("holds the landing of a way back still on its way when the request that refused it closed meanwhile: a sheet that opened since is not asked", async () => {
    const start = await backToB();
    const entry = fake.key();
    const leave = enter(() => false);
    const held: boolean[] = [];
    const next: { asked: number; leave?: () => void } = { asked: 0 };
    const stopListening = fake.observe((event) => {
      held.push(sheetStep.holds(event as unknown as Event));
      if (next.leave === undefined) { leave(); next.leave = enter(() => { next.asked += 1; }); }
    });
    h.back(); await settled();
    expect(fake.key()).toBe(entry); expect(held).toEqual([true, true]); expect(next.asked).toBe(0);
    stopListening();
    next.leave?.(); await settled();
    h.back(); await settled();
    expect(fake.at()).toBe(start);
  });
});

describe("a sheet that stays up under a navigation which took its entry", () => {

  it("takes its entry back when the user's Back closes the navigation, and the next Back closes the sheet alone", async () => {
    const start = fake.at();
    const address = fake.window.location.href;
    const shown: unknown[] = [];
    const stopListening = fake.observe((event) => { shown.push(sheetStep.taking(event as unknown as Event) ? "taken" : (event.state as Record<string, unknown> | null)?.["settings"] ?? null); });
    let closed = 0;
    fake.tap();
    const leave = stay(() => { closed += 1; });
    const entry = fake.key();
    fake.tap();
    h.pushState({ ...(h.state as object), settings: 1 }, "", "/?pane=a&settings=list");
    expect(fake.key()).toBe(entry); expect((h.state as Record<string, unknown>)["ovis:sheet"]).toBeUndefined();
    const entries = fake.entries.length;
    h.back(); await settled();
    expect(closed).toBe(0);
    expect(fake.key()).toBe(entry); expect(fake.entries.length).toBe(entries);
    expect(typeof (h.state as Record<string, unknown>)["ovis:sheet"]).toBe("string");
    expect((h.state as Record<string, unknown>)["settings"]).toBeUndefined();
    expect(fake.window.location.href).toBe(address);
    expect(shown).toEqual([null, "taken"]);
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    stopListening();
    leave(); await settled();
  });

  it("stays under the navigation while Back moves between the navigation's own entries", async () => {
    const start = fake.at();
    let closed = 0;
    fake.tap();
    const leave = stay(() => { closed += 1; });
    const entry = fake.key();
    fake.tap();
    h.pushState({ ...(h.state as object), settings: 1 }, "", "/?pane=a&settings=list");
    fake.tap();
    h.pushState({ ...(h.state as object), settings: 2 }, "", "/?pane=a&settings=page");
    expect(fake.at()).toBe(start + 2);
    h.back(); await settled();
    expect(closed).toBe(0); expect(fake.key()).toBe(entry);
    expect((h.state as Record<string, unknown>)["settings"]).toBe(1);
    h.back(); await settled();
    expect(closed).toBe(0); expect(fake.key()).toBe(entry);
    expect(typeof (h.state as Record<string, unknown>)["ovis:sheet"]).toBe("string");
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leave(); await settled();
  });

  it("stays under a navigation that took the entry from a menu opened over it", async () => {
    const start = fake.at();
    let closed = 0;
    fake.tap();
    const leave = stay(() => { closed += 1; });
    const entry = fake.key();
    fake.tap();
    const leaveMenu = enter(() => {});
    fake.tap();
    h.pushState({ ...(h.state as object), settings: 1 }, "", "/?pane=a&settings=list");
    leaveMenu(); await settled();
    expect(fake.key()).toBe(entry);
    fake.tap();
    h.pushState({ ...(h.state as object), settings: 2 }, "", "/?pane=a&settings=page");
    h.back(); await settled();
    fake.tap();
    expect(closed).toBe(0); expect(fake.key()).toBe(entry); expect(fake.at()).toBe(start + 1);
    h.back(); await settled();
    expect(closed).toBe(0); expect(fake.key()).toBe(entry);
    expect(typeof (h.state as Record<string, unknown>)["ovis:sheet"]).toBe("string");
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leave(); await settled();
  });

  it("is not kept from a traversal while it is under a sheet alone, also once a navigation has been over it: Forward off the menu over it closes the menu, and the entry is the sheet's own again", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ pane: "b" }, "", "/?pane=b");
    h.pushState({ pane: "c" }, "", "/?pane=c");
    h.pushState({ pane: "d" }, "", "/?pane=d");
    h.back(); await settled();
    h.back(); await settled();
    let listClosed = 0;
    const list = sheetHistory.enterSheet(() => { listClosed += 1; }, null, true, true);
    await settled();
    expect(fake.at()).toBe(start + 2);
    const entry = fake.key();
    fake.tap();
    h.pushState({ ...(h.state as object), file: 1 }, "", "/?pane=b&file=1");
    h.back(); await settled();
    expect(listClosed).toBe(0); expect(fake.key()).toBe(entry);
    let menuClosed = 0;
    fake.tap();
    const leaveMenu = enter(() => { menuClosed += 1; });
    expect(fake.key()).toBe(entry);
    h.forward(); await settled();
    leaveMenu(); await settled();
    expect(menuClosed).toBe(1); expect(listClosed).toBe(0);
    expect(fake.key()).toBe(entry); expect((h.state as Record<string, unknown>)["ovis:sheet"]).toBe(list);
    h.back(); await settled();
    expect(listClosed).toBe(1); expect(fake.at()).toBe(start + 1);
    sheetHistory.leaveSheet(list); await settled();
    h.back(); await settled();
    expect(fake.at()).toBe(start);
  });
});

describe("a phone's sheet where Back skips an entry made with no tap, in a browser with no Navigation API: each entry's place is kept in its state", () => {
  const api = fake.window.navigation;
  beforeEach(() => { (fake.window as { navigation?: unknown }).navigation = undefined; });
  afterEach(() => { fake.window.navigation = api; });
  const sheetOn = (): unknown => (h.state as Record<string, unknown> | null)?.["ovis:sheet"];

  it("goes onto the drawer's entry again when Back closes the menu over it, and the next Back closes the drawer alone", async () => {
    const start = fake.at();
    const own: boolean[] = [];
    const stopListening = fake.observe(() => { own.push(sheetHistory.sheetSteppedOff()); });
    let drawerClosed = 0;
    let menuClosed = 0;
    fake.tap();
    const leaveDrawer = enter(() => { drawerClosed += 1; });
    fake.tap();
    const leaveMenu = enter(() => { menuClosed += 1; });
    const entries = fake.entries.length;
    expect(fake.at()).toBe(start + 1);
    h.back(); await settled();
    expect(menuClosed).toBe(1); expect(drawerClosed).toBe(0);
    expect(fake.at()).toBe(start + 1); expect(fake.entries.length).toBe(entries);
    expect(typeof sheetOn()).toBe("string");
    expect(own).toEqual([true, true]);
    leaveMenu(); await settled();
    h.back(); await settled();
    expect(drawerClosed).toBe(1); expect(fake.at()).toBe(start);
    expect(own).toEqual([true, true, false]);
    stopListening();
    leaveDrawer(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("goes again onto the entry of a sheet that refuses Back", async () => {
    const start = fake.at();
    let busy = true;
    let asked = 0;
    fake.tap();
    const leave = enter(() => { asked += 1; if (busy) return false; });
    const entries = fake.entries.length;
    h.back(); await settled();
    expect(asked).toBe(1); expect(fake.at()).toBe(start + 1); expect(fake.entries.length).toBe(entries);
    busy = false;
    h.back(); await settled();
    expect(asked).toBe(2); expect(fake.at()).toBe(start);
    leave(); await settled();
  });

  it("goes onto the drawer's entry again after a jump back past more than one entry, as it does by the browser's own keys", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ pane: "b" }, "", "/?pane=b");
    let drawerClosed = 0;
    let menuClosed = 0;
    fake.tap();
    const leaveDrawer = enter(() => { drawerClosed += 1; });
    fake.tap();
    const leaveMenu = enter(() => { menuClosed += 1; });
    expect(fake.at()).toBe(start + 2);
    h.go(-2); await settled();
    expect(menuClosed).toBe(1); expect(drawerClosed).toBe(0);
    expect(fake.at()).toBe(start + 2); expect(typeof sheetOn()).toBe("string");
    leaveMenu(); await settled();
    h.back(); await settled();
    expect(drawerClosed).toBe(1); expect(fake.at()).toBe(start + 1);
    expect(sheetHistory.sheetSteppedOff()).toBe(false);
    leaveDrawer(); await settled();
    h.back(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("holds both steps when an entryless sheet refuses Back or Forward after a replace", () => refuseBothDirections(false));

  it("waits no longer than a step takes for a way back that landed nowhere: with the request gone, the user's Forward onto the entry is the app's to follow", async () => {
    const start = await backToB();
    const held: boolean[] = [];
    const stopListening = fake.observe((event) => { held.push(sheetStep.holds(event as unknown as Event)); });
    const leave = enter(() => false);
    // the request refuses Back, and the step back onto B lands nowhere: a browser with no Navigation API tells nothing of it
    fake.drop(true);
    h.back(); await settled();
    fake.drop(false);
    expect(fake.at()).toBe(start); expect(held).toEqual([true]);
    leave(); await settled();
    jest.advanceTimersByTime(1000);
    h.forward(); await settled();
    expect(fake.at()).toBe(start + 1);
    expect(held).toEqual([true, false]); expect(sheetHistory.sheetSteppedOff()).toBe(false);
    stopListening();
    h.back(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("leaves a staying sheet under a navigation while Back moves between the navigation's own entries, and gives it its entry back after", async () => {
    const start = fake.at();
    let closed = 0;
    fake.tap();
    const leave = stay(() => { closed += 1; });
    fake.tap();
    h.pushState({ ...(h.state as object), settings: 1 }, "", "/?pane=a&settings=list");
    expect(fake.at()).toBe(start + 1); expect(sheetOn()).toBeUndefined();
    fake.tap();
    h.pushState({ ...(h.state as object), settings: 2 }, "", "/?pane=a&settings=page");
    h.back(); await settled();
    expect(closed).toBe(0); expect(fake.at()).toBe(start + 1);
    expect((h.state as Record<string, unknown>)["settings"]).toBe(1);
    const entries = fake.entries.length;
    h.back(); await settled();
    expect(closed).toBe(0); expect(fake.at()).toBe(start + 1); expect(fake.entries.length).toBe(entries);
    expect(typeof sheetOn()).toBe("string");
    expect((h.state as Record<string, unknown>)["settings"]).toBeUndefined();
    h.back(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leave(); await settled();
  });

  it("lets go of a way onto an entry that another traversal overtook: the next sheet that comes back in front finds its own", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ pane: "b" }, "", "/?pane=b");
    h.pushState({ pane: "b", file: "a.txt" }, "");
    h.back(); await settled();
    let closed = 0;
    fake.drop(true);
    const leaveFirst = enter(() => { closed += 1; }, true);
    fake.drop(false);
    h.back(); await settled(); await settled();
    expect(closed).toBe(1); expect(fake.at()).toBe(start);
    leaveFirst(); await settled();
    fake.tap();
    h.pushState({ pane: "a", file: "b.txt" }, "");
    h.back(); await settled();
    const leaveSecond = enter(() => {}, true);
    await settled();
    expect(fake.at()).toBe(start + 1); expect(typeof sheetOn()).toBe("string");
    h.back(); await settled();
    expect(fake.at()).toBe(start);
    leaveSecond(); await settled();
  });

  it("tells nothing when the sheet a way back past more than one entry was for closes before it lands: the history is on another pane's entry", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ pane: "b" }, "", "/?pane=b");
    fake.tap();
    const leaveDrawer = enter(() => {});
    fake.tap();
    const leaveMenu = enter(() => {});
    let over = 0;
    const stop = sheetHistory.onSheetTraversalOver(() => { over += 1; });
    // the user's jump lands on pane a; the way back onto b's drawer, a step by count, is dropped with no word
    let jumped = false;
    fake.observe(() => { if (!jumped) { jumped = true; fake.drop(true); } }, "first");
    h.go(-2); await settled();
    fake.drop(false);
    expect(fake.at()).toBe(start);
    expect(sheetHistory.sheetTraversalPending()).toBe(true);
    leaveMenu(); await settled();
    leaveDrawer(); await settled();
    expect(sheetHistory.sheetTraversalPending()).toBe(false); expect(over).toBe(0);
    stop();
    h.forward(); await settled(); await settled();
    expect(fake.at()).toBe(start + 1);
    h.back(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("holds no address once every sheet is closed, when the way back onto the entry Back left lands nowhere", async () => {
    const start = fake.at();
    fake.tap();
    const leaveDrawer = enter(() => {});
    fake.tap();
    const leaveMenu = enter(() => {});
    let over = 0;
    const stop = sheetHistory.onSheetTraversalOver(() => { over += 1; });
    // the way back is a step by count here, which the browser drops with no word
    fake.drop(true);
    h.back(); await settled();
    fake.drop(false);
    expect(fake.at()).toBe(start);
    expect(sheetHistory.sheetTraversalPending()).toBe(true);
    leaveMenu(); await settled();
    leaveDrawer(); await settled();
    expect(sheetHistory.sheetTraversalPending()).toBe(false); expect(over).toBe(0);
    // a sheet opened afresh, with no traversal since, is no sheet that way back was for
    fake.tap();
    const leaveFresh = enter(() => {});
    expect(typeof sheetOn()).toBe("string");
    expect(sheetHistory.sheetTraversalPending()).toBe(false); expect(over).toBe(1);
    stop();
    leaveFresh(); await settled();
    expect(fake.at()).toBe(start);
    // the next traversal lets go of the way that landed nowhere
    h.forward(); await settled(); await settled();
    expect(fake.at()).toBe(start + 1);
    h.back(); await settled();
    expect(fake.at()).toBe(start);
  });

  it("tells nothing on an entry the browser made by itself, and counts anew from it at the next push", async () => {
    const start = fake.at();
    fake.tap();
    h.pushState({ pane: "b" }, "", "/?pane=b");
    fake.fragment("/?pane=b#notes");
    h.back(); await settled();
    const held: boolean[] = [];
    const stopListening = fake.observe((event) => { held.push(sheetStep.holds(event as unknown as Event)); });
    let asked = 0;
    let busy = true;
    const leave = enter(() => { asked += 1; if (busy) return false; });
    h.forward(); await settled();
    expect(asked).toBe(1); expect(fake.at()).toBe(start + 2);
    expect(held).toEqual([false]);
    stopListening();
    fake.tap();
    expect(fake.at()).toBe(start + 3);
    h.back(); await settled();
    expect(asked).toBe(2); expect(fake.at()).toBe(start + 3);
    busy = false;
    h.back(); await settled();
    expect(asked).toBe(3); expect(fake.at()).toBe(start + 2);
    leave(); await settled();
    h.go(-2); await settled();
    expect(fake.at()).toBe(start);
  });
});

describe("the address bar over a phone's sheets: a pane's address goes onto that pane's own entry, never onto another pane's", () => {
  const panes = (): Snapshot => ({
    workspaces: [{ workspace_id: "w", label: "api" }],
    panes: ["a", "b", "c"].map((pane_id) => ({ pane_id, workspace_id: "w", focused: pane_id === "a" })),
    layouts: [],
  }) as unknown as Snapshot;
  const address = (pane: string, rest = ""): string => `/?ws=w-api&pane=${pane}&view=chat${rest}`;
  const refs = addressBarRefs();
  let place: ShownPlace;
  let redraw: (() => void) | undefined;
  let page: Page;
  let settings: typeof import("./settingsHistory.ts");
  let unmock = async (): Promise<void> => {};

  function Probe() {
    const [, refresh] = useReducer((version: number) => version + 1, 0);
    redraw = refresh;
    useAddressBarOf(place, refs, { leaveFile: () => false, setNewSessionOpen: () => {} });
    return null;
  }

  // the hook answers from the history modules that run on this file's browser, not from the ones another file loaded
  beforeAll(async () => {
    const loaded = { sheet: { ...(await import("./sheetHistory.ts")) }, settings: { ...(await import("./settingsHistory.ts")) } };
    const settingsPath = "./settingsHistory.ts?sheet-history-skips-test";
    settings = await import(settingsPath);
    await mock.module("./sheetHistory.ts", () => sheetHistory);
    await mock.module("./settingsHistory.ts", () => settings);
    unmock = async () => { await mock.module("./sheetHistory.ts", () => loaded.sheet); await mock.module("./settingsHistory.ts", () => loaded.settings); };
  });
  afterAll(async () => { await unmock(); });
  const up: Array<() => void> = [];
  /** A sheet that goes with its test: one a failed test left up would answer the next test's Back. */
  const sheet = (onBack: () => boolean | void): (() => void) => { const leave = enter(onBack); up.push(leave); return leave; };
  // the page's document closes on real timers
  afterEach(async () => {
    for (const leave of up.splice(0)) leave();
    settings.recordSettings([]);
    jest.advanceTimersByTime(1);
    jest.useRealTimers();
    await page.close();
  });

  /**
   * The app opened on pane a's address, on an entry of its own: returns where that entry is. One `unkeyed` is an entry
   * no writer of the page made, as the one a page loads on: with no Navigation API it has no key until the page's first push.
   */
  async function open(unkeyed = false): Promise<number> {
    if (unkeyed) fake.fragment("/?pane=a");
    else h.pushState(null, "", "/?pane=a");
    place = { machineId: "local", paneId: "a", newSessionOpen: false, newFields: null, sidebarCollapsed: false, snapshot: panes(), viewing: null, linkLanded: true };
    refs.selectTarget.current = (_machineId, paneId) => { if (paneId !== null) { place.paneId = paneId; redraw?.(); } };
    const browser = { window: Object.getOwnPropertyDescriptor(globalThis, "window")!, navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator")! };
    // React draws in a page's document, while the window and its history stay this file's browser
    page = openPage();
    Object.defineProperty(globalThis, "window", browser.window);
    Object.defineProperty(globalThis, "navigator", browser.navigator);
    await page.render(createElement(Probe));
    return fake.at();
  }
  const show = (change: Partial<ShownPlace>): Promise<void> => act(async () => { Object.assign(place, change); redraw?.(); });
  /** A roster the server sends again: the same panes in a new snapshot, which runs the address bar's effect. */
  const rosterAgain = (): Promise<void> => show({ snapshot: panes() });
  const lands = (step: () => void): Promise<void> => act(async () => { step(); await settled(); await settled(); });
  const addresses = (from: number): string[] => fake.entries.slice(from).map((entry) => entry.href);
  /** The browser of the group before: a Chromium with no Navigation API, whose entries this module counts in their state. */
  async function withoutNavigationApi(run: () => Promise<void>): Promise<void> {
    const api = fake.window.navigation;
    (fake.window as { navigation?: unknown }).navigation = undefined;
    try { await run(); } finally { fake.window.navigation = api; }
  }

  /** Panes a, b and c on an entry each, Back onto b's, then a request with no entry of its own that refuses the next Back: the history lands on a's entry with b still shown. */
  async function backRefusedOntoA(way: "dropped" | "stalled"): Promise<{ start: number; leave: () => void; drop: () => void }> {
    const start = await open();
    await show({ paneId: "b" });
    await show({ paneId: "c" });
    await lands(() => h.back());
    const leave = sheet(() => false);
    const drop = way === "stalled" ? fake.stall() : () => {};
    fake.drop(way === "dropped");
    await lands(() => h.back());
    fake.drop(false);
    expect(fake.at()).toBe(start); expect(place.paneId).toBe("b");
    return { start, leave, drop };
  }

  it("keeps pane a's entry when the way back onto b's, on its way while a roster was drawn, is dropped and the request that refused closes (#4400)", async () => {
    const { start, leave, drop } = await backRefusedOntoA("stalled");
    await rosterAgain();
    expect(fake.entries[start]!.href).toBe(address("a"));
    await lands(drop);
    expect(fake.entries[start]!.href).toBe(address("a"));
    await lands(leave);
    await rosterAgain();
    expect(addresses(start)).toEqual([address("a"), address("b"), address("c")]);
  });

  it("keeps pane a's entry through a roster drawn after the way back onto b's was dropped, and writes b on the entry a tap then makes for the request (#4400)", async () => {
    const { start, leave } = await backRefusedOntoA("dropped");
    await rosterAgain();
    expect(fake.entries[start]!.href).toBe(address("a"));
    await lands(() => fake.tap());
    expect(fake.at()).toBe(start + 1);
    expect(addresses(start)).toEqual([address("a"), address("b")]);
    await lands(leave);
    await rosterAgain();
    expect(addresses(start)).toEqual([address("a"), address("b")]);
  });

  it("keeps pane a's entry when a drawer on b closes while its way back from a jump onto a's entry is on its way, and writes on b's entry again once the user is back on it (#4400)", async () => {
    const start = await open();
    await show({ paneId: "b" });
    // a's entry was the place's once more on the way here: Back onto it, and Forward again
    await lands(() => h.back());
    await lands(() => h.forward());
    await lands(() => fake.tap());
    const leaveDrawer = sheet(() => {});
    const leaveMenu = sheet(() => {});
    const drop = fake.stall();
    await lands(() => h.go(-2));
    expect(fake.at()).toBe(start); expect(place.paneId).toBe("b");
    leaveMenu();
    await rosterAgain();
    expect(fake.entries[start]!.href).toBe(address("a"));
    await lands(leaveDrawer);
    await rosterAgain();
    expect(fake.entries[start]!.href).toBe(address("a"));
    await lands(drop);
    await rosterAgain();
    expect(fake.entries[start]!.href).toBe(address("a"));
    await lands(() => h.forward());
    await show({ sidebarCollapsed: true });
    expect(addresses(start).slice(0, 2)).toEqual([address("a"), address("b", "&sidebar=hidden")]);
  });

  it("keeps pane b's address on the drawer's entry once the way back from a jump onto a's entry lands there (#4907)", async () => {
    const start = await open();
    await show({ paneId: "b" });
    await lands(() => fake.tap());
    sheet(() => {});
    sheet(() => {});
    await lands(() => h.go(-2));
    expect(place.paneId).toBe("b");
    expect(fake.at()).toBe(start + 2);
    expect(addresses(start)).toEqual([address("a"), address("b"), address("b")]);
    await rosterAgain();
    expect(addresses(start)).toEqual([address("a"), address("b"), address("b")]);
  });

  it("keeps pane a's entry when a jump lands on it from a drawer over pane b, which took the place over on the entry of a dialog opened over a's", async () => {
    const start = await open();
    await lands(() => fake.tap());
    const leaveDialog = sheet(() => {});
    await show({ newSessionOpen: true, newFields: { cwd: "/api", name: null, agent: null } });
    await show({ paneId: "b" });
    await show({ newSessionOpen: false, newFields: null });
    await lands(leaveDialog);
    expect(addresses(start)).toEqual([address("a"), address("b")]);
    const leaveDrawer = sheet(() => {});
    const leaveMenu = sheet(() => {});
    const drop = fake.stall();
    await lands(() => h.go(-2));
    expect(fake.at()).toBe(start); expect(place.paneId).toBe("b");
    leaveMenu();
    await lands(leaveDrawer);
    await lands(drop);
    await rosterAgain();
    expect(addresses(start).slice(0, 2)).toEqual([address("a"), address("b")]);
  });

  it("writes the pane that took the place over under Settings on the entry Settings was opened over, once Settings steps back onto it, also after a sheet closed over that entry", async () => {
    const start = await open();
    await lands(() => fake.tap());
    await lands(sheet(() => {}));
    expect(fake.at()).toBe(start);
    settings.recordSettings(settings.settingsLevels(false, "devices", false));
    await show({ settings: "devices" });
    expect(addresses(start)).toEqual([address("a"), address("a", "&settings=devices")]);
    await show({ paneId: "b" });
    await show({ settings: null });
    await lands(() => settings.recordSettings([]));
    expect(fake.at()).toBe(start);
    expect(fake.entries[start]!.href).toBe(address("b"));
  });

  for (const [keys, browser] of [["the Navigation API's", (run: () => Promise<void>) => run()], ["those kept in each entry's state", withoutNavigationApi]] as const) {
    it(`follows the user's Back onto pane a's entry right after a closed sheet's own Back landed unheard, and keeps both panes' entries, by entry keys that are ${keys} (#4393)`, () => browser(async () => {
      const start = await open();
      await show({ paneId: "b" });
      await lands(() => fake.tap());
      const leave = sheet(() => {});
      fake.muteNextBack();
      await lands(leave);
      expect(fake.at()).toBe(start + 1);
      await lands(() => h.back());
      expect(fake.at()).toBe(start);
      expect(place.paneId).toBe("a");
      await rosterAgain();
      expect(addresses(start).slice(0, 2)).toEqual([address("a"), address("b")]);
    }));
  }

  it("writes an address held while a closed sheet's own Back was on its way, once that Back is found to have landed unheard (#4393)", async () => {
    const start = await open();
    await show({ paneId: "b" });
    await lands(() => fake.tap());
    const leave = sheet(() => {});
    fake.muteNextBack();
    await lands(leave);
    await show({ sidebarCollapsed: true });
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(addresses(start).slice(0, 2)).toEqual([address("a"), address("b", "&sidebar=hidden")]);
  });

  it("writes pane b's file on the file's new entry and keeps pane a's, with no Navigation API and the drawer's way back from a's entry dropped (#4400)", () => withoutNavigationApi(async () => {
    const start = await open();
    await show({ paneId: "b" });
    await lands(() => fake.tap());
    const leaveDrawer = sheet(() => {});
    const leaveMenu = sheet(() => {});
    // the user's jump lands on a's entry; the way back onto b's drawer, a step by count, is dropped with no word
    let jumped = false;
    fake.observe(() => { if (!jumped) { jumped = true; fake.drop(true); } }, "first");
    await lands(() => h.go(-2));
    fake.drop(false);
    expect(fake.at()).toBe(start); expect(place.paneId).toBe("b");
    leaveMenu();
    await lands(leaveDrawer);
    await rosterAgain();
    expect(fake.entries[start]!.href).toBe(address("a"));
    const file = { path: "README.md", paneId: "b", machineId: "local" };
    await act(async () => { h.pushState({ [FILE_PREVIEW_KEY]: file }, ""); place.viewing = file; redraw?.(); });
    expect(addresses(start)).toEqual([address("a"), address("b", "&file=README.md")]);
  }));

  it("keeps pane a's entry when Settings, opened over it after the way back onto b's was dropped, steps back onto it (#4400)", async () => {
    const { start, leave } = await backRefusedOntoA("dropped");
    await lands(leave);
    settings.recordSettings(settings.settingsLevels(false, "devices", false));
    await show({ settings: "devices" });
    expect(addresses(start)).toEqual([address("a"), address("b", "&settings=devices")]);
    await show({ settings: null });
    await lands(() => settings.recordSettings([]));
    await rosterAgain();
    expect(fake.at()).toBe(start);
    expect(addresses(start)).toEqual([address("a"), address("b")]);
  });

  it("keeps pane a's entry when a request refuses Back onto it from Settings, which was opened over it and under which pane b took the place over (#4400)", async () => {
    const start = await open();
    await show({ paneId: "c" });
    // back on a's entry with no tap since, so the request below gets no entry of its own
    await lands(() => h.back());
    settings.recordSettings(settings.settingsLevels(false, "devices", false));
    await show({ settings: "devices" });
    await show({ paneId: "b" });
    const leave = sheet(() => false);
    fake.drop(true);
    await lands(() => h.back());
    fake.drop(false);
    expect(fake.at()).toBe(start); expect(place.paneId).toBe("b");
    await lands(leave);
    await rosterAgain();
    expect(addresses(start)).toEqual([address("a"), address("b", "&settings=devices")]);
  });

  it("keeps pane a's entry under a file's, which Settings was opened over and stepped back onto with pane b, when a jump from a drawer lands on it (#4400)", async () => {
    const start = await open();
    await lands(() => fake.tap());
    const file = { path: "README.md", paneId: "a", machineId: "local" };
    await act(async () => { h.pushState({ [FILE_PREVIEW_KEY]: file }, ""); place.viewing = file; redraw?.(); });
    settings.recordSettings(settings.settingsLevels(false, "devices", false));
    await show({ settings: "devices" });
    await show({ paneId: "b", viewing: null });
    await show({ settings: null });
    await lands(() => settings.recordSettings([]));
    expect(addresses(start).slice(0, 2)).toEqual([address("a"), address("b")]);
    const leaveDrawer = sheet(() => {});
    const leaveMenu = sheet(() => {});
    const drop = fake.stall();
    await lands(() => h.go(-2));
    expect(fake.at()).toBe(start);
    leaveMenu();
    await lands(leaveDrawer);
    await lands(drop);
    await rosterAgain();
    expect(addresses(start).slice(0, 2)).toEqual([address("a"), address("b")]);
  });

  it("writes the pane that took the place over under Settings on the entry Settings was opened over, which had no key until Settings made the page's first entry, with no Navigation API", () => withoutNavigationApi(async () => {
    const start = await open(true);
    settings.recordSettings(settings.settingsLevels(false, "devices", false));
    await show({ settings: "devices" });
    await show({ paneId: "b" });
    await show({ settings: null });
    await lands(() => settings.recordSettings([]));
    await rosterAgain();
    expect(fake.at()).toBe(start);
    expect(fake.entries[start]!.href).toBe(address("b"));
  }));
});

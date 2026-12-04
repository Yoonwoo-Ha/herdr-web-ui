import { afterAll, afterEach, beforeAll, beforeEach, expect, it, jest, mock } from "bun:test";
import { act, createElement, Fragment, useLayoutEffect, useReducer } from "react";
import { flushSync } from "react-dom";
import { openPage, type Page } from "./page.fixture.ts";
import { readLink } from "./deepLink.ts";
import { FILE_PREVIEW_KEY, sheetStep as sheetTraversal } from "./historyKeys.ts";
import * as settingsHistory from "./settingsHistory.ts";
import * as sheetHistory from "./sheetHistory.ts";
import { addressBarRefs, useAddressBarOf, type Preview, type ShownPlace, type Snapshot } from "./useAddressBar.fixture.ts";
import { popUnread } from "./useAddressBar.ts";

// The two history modules answer the handler from what their own popstate listeners last saw, on the
// window they loaded with. That is not this file's window (another test file may have loaded them,
// and left its last answer): here no pop is Settings closing, and a sheet's step only where a test says so.
const loaded = { settings: { ...settingsHistory }, sheet: { ...sheetHistory } };
let sheetStep = false;
beforeAll(() => {
  mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => false }));
  mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
});
afterAll(() => {
  mock.module("./settingsHistory.ts", () => loaded.settings);
  mock.module("./sheetHistory.ts", () => loaded.sheet);
});

const P1 = "?ws=w1-api&pane=p1&view=chat";
const P2 = "?ws=w2-docs&pane=p2&view=chat";
const roster = (): Snapshot => ({
  workspaces: [{ workspace_id: "w1", label: "api" }, { workspace_id: "w2", label: "docs" }],
  panes: [{ pane_id: "p1", workspace_id: "w1", focused: true }, { pane_id: "p2", workspace_id: "w2", focused: false }],
  layouts: [],
}) as unknown as Snapshot;

let place: ShownPlace;
let reopenFiles: boolean;
let asked: Array<string | null>;
let writes: string[];
let entries: Array<{ state: object | null; url: URL }>;
let index: number;
/** an update still waiting when Back lands: React draws it between two popstate listeners */
let waiting: (() => void) | null;
let page: Page;
let redraw: (() => void) | undefined;
const refs = addressBarRefs();

function Probe() {
  const [, refresh] = useReducer((version: number) => version + 1, 0);
  redraw = refresh;
  useAddressBarOf(place, refs, {
    leaveFile: () => { place.viewing = null; draw(); return reopenFiles; },
    setNewSessionOpen: (open) => { place.newSessionOpen = open; draw(); },
  });
  return null;
}

const draw = (): void => { redraw?.(); };
/** Draws at once, effects included, as React does in the microtask after a popstate listener that set state. */
const drawNow = (): void => { flushSync(draw); };

beforeEach(() => {
  page = openPage("http://localhost:7317/");
  redraw = undefined;
  place = { machineId: "local", paneId: "p2", newSessionOpen: false, newFields: null, sidebarCollapsed: false, snapshot: roster(), viewing: null, linkLanded: true };
  reopenFiles = true;
  sheetStep = false;
  asked = [];
  writes = [];
  entries = [];
  waiting = null;
  refs.selectTarget.current = (_machineId, paneId) => { asked.push(paneId); if (paneId !== null) { place.paneId = paneId; draw(); } };
  refs.pendingCreate.current = null;
  const write = (method: "pushState" | "replaceState") => (state: object | null, _unused: string, url?: string): void => {
    const entry = { state, url: url === undefined ? entries[index]!.url : new URL(url, entries[index]!.url) };
    if (method === "pushState") { entries.splice(index + 1); entries.push(entry); index += 1; } else entries[index] = entry;
    writes.push(`${method} ${index} ${entry.url.search}`);
  };
  const { window: browser } = page;
  const location = browser.location;
  Object.defineProperty(browser, "location", { configurable: true, get: () => entries[index]?.url ?? location });
  Object.defineProperties(browser.history, {
    state: { configurable: true, get: () => entries[index]?.state ?? null },
    pushState: { configurable: true, writable: true, value: write("pushState") },
    replaceState: { configurable: true, writable: true, value: write("replaceState") },
    go: { configurable: true, writable: true, value: (steps: number) => {
      index += steps;
      const event = new browser.PopStateEvent("popstate", { state: entries[index]!.state });
      // The browser exposes the in-flight event while a popstate listener draws.
      Object.defineProperty(browser, "event", { configurable: true, writable: true, value: event });
      try { browser.dispatchEvent(event); }
      finally { Reflect.deleteProperty(browser, "event"); }
    } },
  });
  window.addEventListener("popstate", () => {
    if (waiting === null) return;
    waiting();
    waiting = null;
    drawNow();
  });
});

afterEach(async () => { await page.close(); });

async function mount(addresses: string[], beforeDraw?: () => Promise<void>): Promise<void> {
  entries = addresses.map((search) => ({ state: null, url: new URL(`http://localhost:7317/${search}`) }));
  index = entries.length - 1;
  await beforeDraw?.();
  await page.render(createElement(Probe));
  writes = [];
}
const addresses = (): string[] => entries.map((entry) => entry.url.search);
const back = (): Promise<void> => act(async () => { window.history.go(-1); });
const forward = (): Promise<void> => act(async () => { window.history.go(1); });

it("says a popstate is unread only while it is being dispatched and the handler has not read it", () => {
  const pop = new Event("popstate");
  expect(popUnread(undefined, null)).toBe(false);
  expect(popUnread(undefined, pop)).toBe(false);
  expect(popUnread(pop, null)).toBe(true);
  expect(popUnread(pop, new Event("popstate"))).toBe(true);
  expect(popUnread(pop, pop)).toBe(false);
  expect(popUnread(new Event("click"), null)).toBe(false);
});

it("Back with nothing waiting selects the entry's pane and writes nothing", async () => {
  await mount([P1, P2]);

  await back();

  expect(asked).toEqual(["p1"]);
  expect(writes).toEqual([]);
  expect(addresses()).toEqual([P1, P2]);
});

it("keeps a parameter it does not own through a move between panes, a lens change and Back", async () => {
  place = { ...place, paneId: "p1" };
  await mount([`?foo=bar&${P1.slice(1)}`]);

  await act(async () => { place.paneId = "p2"; draw(); });

  expect(writes).toEqual([`pushState 1 ?foo=bar&${P2.slice(1)}`]);

  await back();

  expect(asked).toEqual(["p1"]);
  expect(addresses()).toEqual([`?foo=bar&${P1.slice(1)}`, `?foo=bar&${P2.slice(1)}`]);
});

it("Back selects the entry's pane while a roster is waiting to be drawn", async () => {
  await mount([P1, P2]);
  waiting = () => { place.snapshot = roster(); };

  await back();

  expect(asked).toEqual(["p1"]);
  expect(place.paneId).toBe("p1");
  expect(writes).toEqual([]);
  expect(addresses()).toEqual([P1, P2]);
});

it("Back off the New workspace dialog's entry closes it while its fields are on their way to the address", async () => {
  const held = `${P1}&new=workspace&name=Held`;
  place = { ...place, paneId: "p1", newSessionOpen: true, newFields: { cwd: null, name: "Held", agent: null } };
  await mount([P1, held]);
  waiting = () => { place.newFields = { cwd: "/home/demo/api", name: "Held", agent: "codex" }; };

  await back();

  expect(place.newSessionOpen).toBe(false);
  expect(addresses()).toEqual([P1, held]);
});

it("writes New workspace's fields onto the dialog's entry once the sheets' way back is over, never onto the entry under it", async () => {
  let pending = false;
  let over: (() => void) | null = null;
  mock.module("./sheetHistory.ts", () => ({
    ...loaded.sheet, sheetSteppedOff: () => sheetStep, sheetTraversalPending: () => pending,
    onSheetTraversalOver: (listener: () => void) => { over = listener; return () => { over = null; }; },
  }));
  try {
    place = { ...place, paneId: "p1" };
    await mount([P1]);
    pending = true;
    await act(async () => { place.newSessionOpen = true; place.newFields = { cwd: "/updated", name: null, agent: null }; draw(); });
    expect(addresses()).toEqual([P1]);
    // the dialog's entry made again by a tap, after its way back was dropped
    window.history.pushState({ "ovis:sheet": "sheet-1" }, "");
    pending = false;
    await act(async () => { over?.(); });
    expect(addresses()[0]).toBe(P1);
    expect(readLink(addresses()[1]!).create).toMatchObject({ kind: "workspace", cwd: "/updated" });
  } finally {
    mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
  }
});

it("writes the place held back over the entry landed on, once, when that entry leads nowhere else", async () => {
  place = { ...place, paneId: "p1" };
  await mount([P1, P1]);
  waiting = () => { place.sidebarCollapsed = true; };

  await back();

  expect(asked).toEqual([]);
  expect(writes).toEqual([`replaceState 0 ${P1}&sidebar=hidden`]);
  expect(addresses()).toEqual([`${P1}&sidebar=hidden`, P1]);
});

it("replaces the entry landed on, and pushes nothing over it, when a waiting move to that entry's own pane is drawn first", async () => {
  await mount([P1, P2]);
  waiting = () => { place.paneId = "p1"; place.sidebarCollapsed = true; };

  await back();

  expect(asked).toEqual([]);
  expect(writes).toEqual([`replaceState 0 ${P1}&sidebar=hidden`]);
  expect(addresses()).toEqual([`${P1}&sidebar=hidden`, P2]);
});

it("takes no file off a later entry after a move that kept a file was drawn while Back was landing", async () => {
  const file: Preview = { path: "README.md", paneId: "p1", machineId: "local" };
  place = { ...place, paneId: "p1", viewing: file };
  await mount([P2, `${P1}&file=README.md`]);
  entries[1]!.state = { [FILE_PREVIEW_KEY]: file };
  waiting = () => { place.paneId = "p2"; };

  await back();

  expect(place.viewing).toBeNull();
  expect(writes).toEqual([]);

  const opened = { [FILE_PREVIEW_KEY]: { path: "notes.md", paneId: "p2", machineId: "local" } };
  await act(async () => { window.history.pushState(opened, ""); place.viewing = opened[FILE_PREVIEW_KEY]; draw(); });

  expect(addresses()).toEqual([P2, `${P2}&file=notes.md`]);
  expect(entries[index]!.state).toEqual(opened);
});

it("writes at once what a listener after the handler changes: the entry is read by then", async () => {
  place = { ...place, paneId: "p1" };
  await mount([P1, P1]);
  let during: string[] = [];
  window.addEventListener("popstate", () => { place.sidebarCollapsed = true; drawNow(); during = [...writes]; });

  await back();

  expect(during).toEqual([`replaceState 0 ${P1}&sidebar=hidden`]);
  expect(writes).toEqual(during);
});

it("where the browser tells no entry's key, keeps the other pane's entry after a sheet's refused Back, and writes on the entry a sheet then makes", async () => {
  let over: (() => void) | null = null;
  mock.module("./sheetHistory.ts", () => ({
    ...loaded.sheet, sheetSteppedOff: () => sheetStep,
    onSheetTraversalOver: (listener: () => void) => { over = listener; return () => { over = null; }; },
  }));
  try {
    await mount([P1, P2]);
    sheetStep = true;
    await back();
    sheetStep = false;
    await act(async () => { place.snapshot = roster(); draw(); });
    expect(writes).toEqual([]);

    window.history.pushState({ "ovis:sheet": "sheet-1" }, "");
    await act(async () => { over?.(); });

    expect(addresses()).toEqual([P1, P2]);
    expect(writes).toEqual([`pushState 1 ${P1}`, `replaceState 1 ${P2}`]);
  } finally {
    mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
  }
});

it("writes the pane shown on the entry Settings steps back onto after a reload on Settings' own entry, an entry that named another pane and was never the place's", async () => {
  Object.defineProperty(window, "navigation", { value: { get currentEntry() { return { key: String(index) }; } } });
  mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => true }));
  try {
    place.linkLanded = false;
    await mount([P1, `${P2}&settings=devices`]);
    await back();
    await act(async () => { place.linkLanded = true; draw(); });

    expect(writes).toEqual([`replaceState 0 ${P2}`]);
  } finally {
    mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => false }));
  }
});

it("writes the pane shown on the entry Settings steps back onto after a reload when that step lands after the first draw, before the address bar listens", async () => {
  Object.defineProperty(window, "navigation", { value: { get currentEntry() { return { key: String(index) }; } } });
  mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => true }));
  function StepOutOnFirstDraw() {
    useLayoutEffect(() => { window.history.go(-1); }, []);
    return null;
  }
  try {
    place.linkLanded = false;
    entries = [P1, `${P2}&settings=devices`].map((search) => ({ state: null, url: new URL(`http://localhost:7317/${search}`) }));
    index = 1;
    await page.render(createElement(Fragment, null, createElement(Probe), createElement(StepOutOnFirstDraw)));
    writes = [];
    expect(index).toBe(0);
    await act(async () => { place.linkLanded = true; draw(); });

    expect(writes).toEqual([`replaceState 0 ${P2}`]);
  } finally {
    mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => false }));
  }
});

it("where the browser tells no entry's key, writes pane p2's file on the file's new entry after a sheet that refused a jump back onto p1's entry closed (#4400)", async () => {
  place.paneId = "p1";
  const traversal = { ...sheetTraversal };
  const history = window.history;
  history.back = () => history.go(-1);
  try {
    let sheets = loaded.sheet;
    await mount([P1], async () => {
      const modulePath = "./sheetHistory.ts?address-bar-keyless-file";
      sheets = await import(modulePath);
      mock.module("./sheetHistory.ts", () => sheets);
    });
    await act(async () => { place.paneId = "p2"; draw(); });
    const sheet = sheets.enterSheet(() => false, null);
    await act(async () => { history.go(-2); });
    expect(addresses()).toEqual([P1, P1]);
    jest.useFakeTimers();
    try { await act(async () => { sheets.leaveSheet(sheet); jest.advanceTimersByTime(0); }); }
    finally { jest.useRealTimers(); }
    expect(index).toBe(0);

    const preview = { path: "README.md", paneId: "p2", machineId: "local" };
    await act(async () => { history.pushState({ [FILE_PREVIEW_KEY]: preview }, ""); place.viewing = preview; draw(); });

    expect(addresses()).toEqual([P1, `${P2}&file=README.md`]);
  } finally {
    mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
    Object.assign(sheetTraversal, traversal);
  }
});

it("keeps the other pane's entry intact when a sheet's refused Back does not return", async () => {
  Object.defineProperty(window, "navigation", { value: { get currentEntry() { return { key: String(index) }; } } });
  await mount([P1, P2]);
  sheetStep = true;
  await back();
  sheetStep = false;
  expect(asked).toEqual([]);
  expect(window.location.search).toBe(P1);

  await act(async () => { place.snapshot = roster(); draw(); });

  expect(writes).toEqual([]);
  expect(addresses()).toEqual([P1, P2]);
  await forward();
  expect(addresses()).toEqual([P1, P2]);
});

it("writes the file URL on a new entry after a sheet's refused Back does not return", async () => {
  Object.defineProperty(window, "navigation", { value: { get currentEntry() { return { key: String(index) }; } } });
  await mount([P1, P2]);
  sheetStep = true;
  await back();
  sheetStep = false;
  expect(window.location.search).toBe(P1);
  const preview = { path: "README.md", paneId: "p2", machineId: "local" };
  await act(async () => {
    window.history.pushState({ [FILE_PREVIEW_KEY]: preview }, "");
    place.viewing = preview;
    draw();
  });
  expect(addresses()).toEqual([P1, `${P2}&file=README.md`]);
});

for (const [when, earlier] of [["made in this run", false], ["made before this run", true]] as const) it(`writes the new file entry after a refused Back onto an entry ${when}, without the Navigation API`, async () => {
  const traversal = { ...sheetTraversal };
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  place.paneId = earlier ? "p2" : "p1";
  try {
    await mount(earlier ? [P1, P2] : [P1], async () => {
      Object.defineProperty(window, "navigation", { configurable: true, value: undefined });
      Object.defineProperty(globalThis, "navigator", {
        ...originalNavigator,
        value: { userAgent: "Chrome/145.0.0.0", userActivation: { isActive: false } },
      });
      // a fresh copy each time, so it counts on this window's history
      const modulePath = `./sheetHistory.ts?address-bar-counted-file=${crypto.randomUUID()}`;
      const sheets: typeof sheetHistory = await import(modulePath);
      mock.module("./sheetHistory.ts", () => ({ ...sheets, sheetSteppedOff: () => sheetStep }));
    });
    if (!earlier) await act(async () => { place.paneId = "p2"; draw(); });

    sheetStep = true;
    await back();
    sheetStep = false;
    expect(window.location.search).toBe(P1);
    expect(asked).toEqual([]);
    await act(async () => { place.snapshot = roster(); draw(); });
    expect(addresses()).toEqual([P1, P2]);

    const preview = { path: "README.md", paneId: "p2", machineId: "local" };
    await act(async () => {
      window.history.pushState({ [FILE_PREVIEW_KEY]: preview }, "");
      place.viewing = preview;
      draw();
    });

    expect(addresses()).toEqual([P1, `${P2}&file=README.md`]);
    expect(entries[1]!.state).toHaveProperty(FILE_PREVIEW_KEY, preview);
  } finally {
    mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
    Object.assign(sheetTraversal, traversal);
    Object.defineProperty(globalThis, "navigator", originalNavigator);
  }
});

it("holds nothing once the dispatch is over, though the handler never heard the pop", async () => {
  await mount([P1, P2], async () => {
    window.addEventListener("popstate", (event) => { event.stopImmediatePropagation(); });
  });
  waiting = () => { place.snapshot = roster(); };

  await back();

  expect(asked).toEqual([]);
  expect(writes).toEqual([]);

  await act(async () => { place.sidebarCollapsed = true; draw(); });

  expect(writes).toEqual([`replaceState 0 ${P2}&sidebar=hidden`]);
});

it("Back onto a place with no pane shows nothing", async () => {
  place = { ...place, paneId: "p1" };
  await mount(["", P1]);

  await back();

  expect(asked).toEqual([]);
  expect(writes).toEqual([]);
});

it("keeps the newly listed pane's address when a closed sheet's Back is still landing", async () => {
  place.paneId = "p1";
  const listed = roster();
  place.snapshot = { ...listed, panes: listed.panes.slice(0, 1) };
  const traversal = { ...sheetTraversal };
  const pending: { land?: () => void } = {};
  const history = window.history;
  history.back = () => {
    const target = index - 1;
    pending.land = () => history.go(target - index);
  };
  try {
    let sheets = loaded.sheet;
    await mount([P1], async () => {
      const modulePath = "./sheetHistory.ts?address-bar-sheet-back";
      sheets = await import(modulePath);
      mock.module("./sheetHistory.ts", () => sheets);
    });
    const sheet = sheets.enterSheet(() => {}, null);
    await act(async () => { place.paneId = "p2"; draw(); });

    jest.useFakeTimers();
    try { sheets.leaveSheet(sheet); jest.advanceTimersByTime(0); }
    finally { jest.useRealTimers(); }
    expect(pending.land).toBeDefined();
    await act(async () => { place.snapshot = roster(); draw(); });
    await act(async () => { pending.land?.(); });

    expect(window.location.search).toBe(P2);
    expect(addresses()).toEqual([P1, P2]);
    expect(asked).toEqual([]);
  } finally {
    mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
    Object.assign(sheetTraversal, traversal);
  }
});

it("leaves the New workspace dialog's entry as it was once it closes before the pane it made is listed", async () => {
  place = { ...place, machineId: "remote", paneId: null, newSessionOpen: true, newFields: { cwd: null, name: "New", agent: null } };
  await mount([""]);
  await act(async () => { draw(); });
  const dialog = addresses()[0]!;
  expect(dialog).toContain("machine=remote");
  expect(dialog).toContain("new=workspace");
  writes = [];

  await act(async () => { place.newSessionOpen = false; place.newFields = null; place.paneId = "p3"; draw(); });

  expect(writes).toEqual([]);
  expect(addresses()).toEqual([dialog]);
});

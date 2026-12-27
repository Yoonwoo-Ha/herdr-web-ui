import { afterAll, afterEach, beforeAll, beforeEach, expect, it, jest, mock } from "bun:test";
import { act, createElement, Fragment, useLayoutEffect, useReducer } from "react";
import { flushSync } from "react-dom";
import { openPage, type Page } from "./page.fixture.ts";
import { readLink } from "../../../../next/bridge/lib/deepLink.ts";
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
beforeAll(async () => {
  await mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => false }));
  await mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
});
afterAll(async () => {
  await mock.module("./settingsHistory.ts", () => loaded.settings);
  await mock.module("./sheetHistory.ts", () => loaded.sheet);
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
  await mock.module("./sheetHistory.ts", () => ({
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
    await mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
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
  await mock.module("./sheetHistory.ts", () => ({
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
    await mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
  }
});

it("writes the pane shown on the entry Settings steps back onto after a reload on Settings' own entry, an entry that named another pane and was never the place's", async () => {
  Object.defineProperty(window, "navigation", { value: { get currentEntry() { return { key: String(index) }; } } });
  await mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => true }));
  try {
    place.linkLanded = false;
    await mount([P1, `${P2}&settings=devices`]);
    await back();
    await act(async () => { place.linkLanded = true; draw(); });

    expect(writes).toEqual([`replaceState 0 ${P2}`]);
  } finally {
    await mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => false }));
  }
});

it("writes the pane shown on the entry Settings steps back onto after a reload when that step lands after the first draw, before the address bar listens", async () => {
  Object.defineProperty(window, "navigation", { value: { get currentEntry() { return { key: String(index) }; } } });
  await mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => true }));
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
    await mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => false }));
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
      await mock.module("./sheetHistory.ts", () => sheets);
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
    await mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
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
      await mock.module("./sheetHistory.ts", () => ({ ...sheets, sheetSteppedOff: () => sheetStep }));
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
    await mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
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

it("leaves a file opened over another pane than its own up while that pane is shown, and names it in no address", async () => {
  await mount([P2]);
  const preview: Preview = { path: "/r/a.md", paneId: "p3", machineId: "local", over: { machineId: "local", paneId: "p2" } };
  place.viewing = preview;
  await act(async () => { draw(); });
  expect(place.viewing).toBe(preview);
  expect(addresses()).toEqual([P2]);
  await act(async () => { place.paneId = "p1"; draw(); });
  expect(place.viewing).toBeNull();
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
      await mock.module("./sheetHistory.ts", () => sheets);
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
    await mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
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

for (const [name, settle] of [
  ["picked before that step lands", async (land: () => Promise<void>, pick: () => Promise<void>) => { await pick(); await land(); }],
  ["picked before a step that lands after its second", async (land: () => Promise<void>, pick: () => Promise<void>) => { await pick(); await act(async () => { jest.advanceTimersByTime(1500); }); await land(); }],
] as const) it(`keeps the pane shown as Settings steps back over a place left with no pane yet, ${name}`, async () => {
  await withSettings(async ({ settings, land }) => {
    place.paneId = "p1";
    await mount([P2, P1]);
    await act(async () => { settings.recordSettings([{ page: null, keyBar: false }, { page: "environments", keyBar: false }]); place.settings = "environments"; draw(); });
    // the PC shown is hidden and Settings closed at once: another place, its pane still to be picked
    await act(async () => { settings.recordSettings([]); place.settings = null; place.paneId = null; draw(); });
    await settle(land, () => act(async () => { place.paneId = "p2"; draw(); }));

    expect(asked).toEqual([]);
    expect(addresses().slice(0, index + 1)).toEqual([P2, P2]);
  });
});

it("follows the person's Back made while Settings steps back, and moves with an entry of their own once a step that never lands is given up", async () => {
  await withSettings(async ({ settings, land }) => {
    place.paneId = "p2";
    await mount([P1, P2]);
    await act(async () => { settings.recordSettings([{ page: "chat", keyBar: false }]); place.settings = "chat"; draw(); });
    await act(async () => { settings.recordSettings([]); place.settings = null; draw(); });
    await land();
    expect([asked, index]).toEqual([[], 1]);
    await act(async () => { window.history.go(-1); });
    await land();
    expect([asked, index]).toEqual([["p1"], 0]);
  });
  await withSettings(async ({ settings }) => {
    place.paneId = "p1";
    await mount([P1]);
    await act(async () => { settings.recordSettings([{ page: "chat", keyBar: false }]); place.settings = "chat"; draw(); });
    await act(async () => { settings.recordSettings([]); place.settings = null; draw(); });
    await act(async () => { jest.advanceTimersByTime(1000); });
    writes = [];
    await act(async () => { place.paneId = "p2"; draw(); });
    expect(writes).toEqual([`pushState 2 ${P2}`]);
  });
});

it("steps back again when Settings is opened anew after a step that never landed", async () => {
  await withSettings(async ({ settings, land }) => {
    place.paneId = "p1";
    await mount([P1]);
    await closeOntoP2(settings, 1);
    await act(async () => { jest.advanceTimersByTime(1000); });
    await closeOntoP2(settings, 1);
    expect(settings.settingsStepPending()).toBe(true);
    await land();
    expect([index, addresses().slice(0, 2), settings.settingsEntry(window.history.state), asked]).toEqual([1, [P1, P2], null, []]);
  });
});

it("steps back again as Settings, opened again before the wait for a step that never landed was over, closes", async () => {
  await withSettings(async ({ settings, land, drop }) => {
    place.paneId = "p1";
    await mount([P1]);
    await closeOntoP2(settings, 1);
    drop();
    await act(async () => { settings.recordSettings([{ page: "chat", keyBar: false }]); place.settings = "chat"; draw(); });
    await act(async () => { jest.advanceTimersByTime(1000); });
    await act(async () => { settings.recordSettings([]); place.settings = null; draw(); });
    expect(settings.settingsStepPending()).toBe(true);
    await land();
    expect([index, addresses()[0], settings.settingsEntry(window.history.state), asked]).toEqual([0, P2, null, []]);
  });
});

for (const waited of [0, 1000]) it(`follows a jump past the entry Settings was opened over, ${waited} ms into its step back, and leaves the entry it lands on alone`, async () => {
  const P0 = "?ws=w1-api&pane=p0&view=chat", listed = roster();
  await withSettings(async ({ settings, jump }) => {
    place.snapshot = { ...listed, panes: [...listed.panes, { ...listed.panes[0]!, pane_id: "p0" }] };
    place.paneId = "p1";
    await mount([P0, P1]);
    await closeOntoP2(settings, 1);
    await act(async () => { jest.advanceTimersByTime(waited); });
    await act(async () => { jump(0); });
    expect([index, place.paneId, addresses()[0]]).toEqual([0, "p0", P0]);
  });
});

/** Settings opened over the place shown (its list too where `levels` is 2, as on a phone) and closed as p2 is picked. */
async function closeOntoP2(settings: typeof settingsHistory, levels: number): Promise<void> {
  await act(async () => { settings.recordSettings([{ page: null, keyBar: false }, { page: "chat", keyBar: false }].slice(2 - levels)); place.settings = "chat"; draw(); });
  await act(async () => { settings.recordSettings([]); place.settings = null; place.paneId = "p2"; draw(); });
}

for (const levels of [1, 2]) it(`leaves an entry of the place shown alone where a step over ${levels} of Settings' entries never lands: Back returns to it, and past Settings to the one before`, async () => {
  await withSettings(async ({ settings, land }) => {
    place.paneId = "p1";
    await mount([P1]);
    await closeOntoP2(settings, levels);
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect([index, addresses()[index], settings.settingsEntry(window.history.state)]).toEqual([levels, P2, null]);

    const opened: unknown[] = [];
    settings.onSettingsHistory((entry) => { if (entry !== null) opened.push(entry); });
    await act(async () => { place.paneId = "p1"; draw(); });
    await act(async () => { window.history.go(-1); });
    await land();
    expect([asked, place.paneId, addresses()[index]]).toEqual([["p2"], "p2", P2]);
    await act(async () => { window.history.go(-1); });
    await land();
    if (levels === 2) await land();
    expect([asked, index, opened]).toEqual([["p2", "p1"], 0, []]);
  });
});

for (const keyed of [true, false]) for (const [name, end, at] of [
  ["another write takes Settings off its entry and it never lands", (settings: typeof settingsHistory) => { window.history.replaceState(settings.outsideSettings(window.history.state), ""); }, 1],
  ["another write takes Settings off its entry and it lands", (settings: typeof settingsHistory, landing: () => void) => { window.history.replaceState(settings.outsideSettings(window.history.state), ""); landing(); }, 0],
  ["it lands with no popstate", () => { index = 0; }, 0],
  ["it lands with no popstate and Settings reads the history again", (settings: typeof settingsHistory) => { index = 0; settings.recordSettings([]); }, 0],
] as const) it(`says the place shown once the wait for Settings' step ends because ${name}, ${keyed ? "with" : "without"} the entries' keys`, async () => {
  if (keyed) Object.defineProperty(window, "navigation", { configurable: true, value: { get currentEntry() { return { key: String(index), index }; }, entries: () => [] } });
  await withSettings(async ({ settings, landing }) => {
    place.paneId = "p1";
    await mount([P1]);
    await closeOntoP2(settings, 1);
    await act(async () => { end(settings, landing); });
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect([index, addresses()[index], settings.settingsStepPending(), asked]).toEqual([at, P2, false, []]);
  });
});

it("holds the place until the last of two steps in a row lands", async () => {
  await withSettings(async ({ settings, landing }) => {
    place.paneId = "p1";
    await mount([P1]);
    await act(async () => { settings.recordSettings([{ page: null, keyBar: false }, { page: "chat", keyBar: false }]); place.settings = "chat"; draw(); });
    await act(async () => { settings.recordSettings([{ page: null, keyBar: false }]); });
    await act(async () => { settings.recordSettings([]); place.settings = null; place.paneId = "p2"; draw(); });
    await act(async () => { landing(); landing(); });
    expect([index, addresses().slice(0, index + 1), asked]).toEqual([0, [P2], []]);
  });
});

it("makes no second entry of the pane whose entry the history had strayed onto, when Settings closes onto that pane", async () => {
  Object.defineProperty(window, "navigation", { configurable: true, value: { get currentEntry() { return { key: String(index), index }; }, entries: () => [] } });
  let made: ((over: string | undefined) => void) | undefined;
  await mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep, onHistoryEntryMade: (listener: typeof made) => { made = listener; return () => {}; } }));
  try {
    await withSettings(async ({ settings, land }) => {
      await mount([P1, P2]);
      sheetStep = true;
      await act(async () => { window.history.go(-1); });
      await land();
      sheetStep = false;
      await act(async () => { settings.recordSettings([{ page: "chat", keyBar: false }]); made?.("0"); place.settings = "chat"; draw(); });
      await act(async () => { settings.recordSettings([]); place.settings = null; place.paneId = "p1"; place.sidebarCollapsed = true; draw(); });
      await land();
      expect([index, addresses()[0]]).toEqual([0, `${P1}&sidebar=hidden`]);
    });
  } finally {
    await mock.module("./sheetHistory.ts", () => ({ ...loaded.sheet, sheetSteppedOff: () => sheetStep }));
  }
});

/** Settings' history on this test's own window, a step landing only when `land` says so: on the entry it named as it was asked, as the browser does. */
async function withSettings(run: (at: { settings: typeof settingsHistory; land: () => Promise<void>; landing: () => void; drop: () => void; jump: (to: number) => void }) => Promise<void>): Promise<void> {
  const history = window.history, land = history.go.bind(history);
  let target: number | null = null;
  history.go = (steps = 0) => { target = index + steps; };
  const modulePath = `./settingsHistory.ts?address-bar-step=${crypto.randomUUID()}`;
  entries = [{ state: null, url: new URL("http://localhost:7317/") }];
  index = 0;
  const settings: typeof settingsHistory = await import(modulePath);
  await mock.module("./settingsHistory.ts", () => settings);
  jest.useFakeTimers();
  const landing = (): void => { const to = target; target = null; if (to !== null) land(to - index); };
  try { await run({ settings, landing, drop: () => { target = null; }, jump: (to) => { target = null; land(to - index); }, land: () => act(async () => { landing(); }) }); }
  finally {
    jest.useRealTimers();
    history.go = land;
    await mock.module("./settingsHistory.ts", () => ({ ...loaded.settings, settingsSteppedOff: () => false }));
  }
}

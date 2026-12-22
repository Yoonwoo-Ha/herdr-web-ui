import { afterEach, beforeEach, expect, it, mock } from "bun:test";
import { act, createElement } from "react";
import { docPanels } from "./docPanels.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { stubGlobals } from "./test-helpers.ts";
import { DEFAULT_SETTINGS } from "./settings-model.ts";
import { useFilePanels } from "./useFilePanels.ts";

let page: Page;
let restoreGlobals: () => void;
let panels: ReturnType<typeof useFilePanels>;

beforeEach(() => {
  page = openPage("http://localhost:7317/");
  restoreGlobals = stubGlobals({ CSS: page.window.CSS });
});
afterEach(async () => {
  await page.close();
  restoreGlobals();
});

it("closes a file that took over an entry holding a count past that count, not onto the entry under it (#3095)", async () => {
  const entries: Array<{ key: string; state: unknown }> = [
    { key: "pane", state: null },
    { key: "a", state: { "ovis:file-preview": { path: "/r/a.md", machineId: "local", paneId: "p1" } } },
    { key: "copy", state: { "ovis:file-preview": { path: "/r/a.md", machineId: "local", paneId: "p1" }, "ovis:web-panel-below": 1 } },
  ];
  const traverseTo = mock((_key: string, _options?: { info?: unknown }) => ({ committed: Promise.resolve(undefined) }));
  Object.defineProperties(page.window.history, Object.getOwnPropertyDescriptors({
      get state() { return entries[2]!.state; },
      replaceState: (next: unknown) => { entries[2] = { ...entries[2]!, state: next }; },
      pushState: () => {},
    }));
  Object.defineProperty(page.window, "navigation", { configurable: true, value: { currentEntry: { index: 2 }, entries: () => entries, traverseTo } });
  function Probe() {
    panels = useFilePanels({ settings: DEFAULT_SETTINGS, filePanelAvailable: false, selectedPaneId: "p1", selectedMachineId: "local" });
    return null;
  }
  await page.render(createElement(Probe));

  await act(async () => { panels.openFile({ path: "/r/b.md", paneId: "p1", machineId: "local" }); });
  expect(panels.viewing).toMatchObject({ path: "/r/b.md" });
  await act(async () => { panels.closeFile(); });

  expect(traverseTo).toHaveBeenCalledWith("pane", { info: expect.any(Object) });
});

it("closes a diff over a copy of its entry (a sheet's, after a reload) back past both (#3101)", async () => {
  const diff = {
    machineId: "local", paneId: "p1", directory: "/r", path: "b.md", oldPath: null,
    scope: "workspace" as const, base: null, head: null, comparison: null,
  };
  const entries: Array<{ key: string; state: unknown }> = [
    { key: "pane", state: null },
    { key: "diff", state: { "ovis:repo-diff": diff } },
    { key: "copy", state: { "ovis:repo-diff": diff, "ovis:web-panel-below": 1 } },
  ];
  const traverseTo = mock((_key: string, _options?: { info?: unknown }) => ({ committed: Promise.resolve(undefined) }));
  Object.defineProperties(page.window.history, Object.getOwnPropertyDescriptors({ get state() { return entries[2]!.state; }, replaceState: () => {}, pushState: () => {}, back: () => { traverseTo(entries[1]!.key); } }));
  Object.defineProperty(page.window, "navigation", { configurable: true, value: { currentEntry: { index: 2 }, entries: () => entries, traverseTo } });
  function Probe() {
    panels = useFilePanels({ settings: DEFAULT_SETTINGS, filePanelAvailable: false, selectedPaneId: "p1", selectedMachineId: "local" });
    return null;
  }
  await page.render(createElement(Probe));

  await act(async () => { panels.closeDiff(); });

  expect(traverseTo).toHaveBeenCalledWith("pane", { info: expect.any(Object) });
});

it("closes the diff a file was opened from with its popup when the file moves beside the pane, and is free to try again where the browser refuses that step", async () => {
  const PANE = { pane_id: "p1", tab_id: "t1", terminal_id: "p1:term" };
  let state: unknown = null;
  let index = 0;
  const traversals = [Promise.withResolvers<unknown>(), Promise.withResolvers<unknown>()];
  const traverseTo = mock((_key: string, _options?: { info?: unknown }) => ({ committed: traversals[traverseTo.mock.calls.length - 1]!.promise }));
  Object.defineProperties(page.window.history, Object.getOwnPropertyDescriptors({ get state() { return state; }, replaceState: (next: unknown) => { state = next; }, pushState: (next: unknown) => { state = next; index += 1; } }));
  Object.defineProperty(page.window, "navigation", { configurable: true, value: {
      get currentEntry() { return { index }; },
      entries: () => [{ key: "pane" }, { key: "diff" }, { key: "file" }],
      traverseTo,
    } });
  function Probe() {
    panels = useFilePanels({
      settings: { ...DEFAULT_SETTINGS, fileOpen: "popup" },
      filePanelAvailable: true, selectedPaneId: "p1", selectedMachineId: "local", findPane: () => PANE,
    });
    return null;
  }
  await page.render(createElement(Probe));
  const diff = {
    machineId: "local", paneId: "p1", directory: "/repo", path: "file.ts", oldPath: null,
    scope: "workspace" as const, base: null, head: null, comparison: null,
  };
  try {
    await act(async () => { panels.setFilesOpen(true); panels.openDiff(diff); });
    await act(async () => { panels.openFilePopup({ path: "file.ts", paneId: "p1", machineId: "local" }); });
    await act(async () => { panels.reportFileKind("text", "file.ts"); });
    expect([panels.filesOpen, panels.diffViewing, panels.viewing?.path]).toEqual([true, diff, "file.ts"]);

    await act(async () => { panels.showFileBeside!(); panels.showFileBeside!(); });
    expect(docPanels.of("local", PANE)?.tabs.map((tab) => tab.doc)).toEqual([{ kind: "file", path: "file.ts" }]);
    expect(panels.filesOpen).toBe(false);
    expect(traverseTo.mock.calls.map(([key]) => key)).toEqual(["pane"]);
    await act(async () => { traversals[0]!.reject(new DOMException("Traversal cancelled", "AbortError")); });
    expect([panels.diffViewing, panels.viewing?.path]).toEqual([diff, "file.ts"]);

    await act(async () => { panels.showFileBeside!(); });
    expect(traverseTo.mock.calls.map(([key]) => key)).toEqual(["pane", "pane"]);
    await act(async () => { page.window.dispatchEvent(new page.window.PopStateEvent("popstate", { state: null })); });
    expect([panels.diffViewing, panels.viewing]).toEqual([null, null]);
  } finally {
    docPanels.close("local", PANE);
  }
});

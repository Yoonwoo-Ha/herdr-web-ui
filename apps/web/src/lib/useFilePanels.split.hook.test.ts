import { afterEach, beforeEach, expect, it } from "bun:test";
import { act, createElement } from "react";
import { docPanels } from "./docPanels.ts";
import { FILE_PREVIEW_KEY } from "./historyKeys.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { DEFAULT_SETTINGS, type Settings } from "./settings-model.ts";
import { useFilePanels, type FilePanelsParams } from "./useFilePanels.ts";

const PANE = { pane_id: "p1", tab_id: "t1", terminal_id: "p1:term" };
const DIFF = { machineId: "local", paneId: "p1", directory: "/r", path: "src/app.ts", oldPath: null, scope: "workspace" as const, base: null, head: null, comparison: null };

let page: Page;
let savedHTMLElement: PropertyDescriptor | undefined;
let panels: ReturnType<typeof useFilePanels>;
let entries: (object | null)[];
let index: number;

beforeEach(() => {
  page = openPage("http://localhost:7317/");
  savedHTMLElement = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: page.window.HTMLElement });
  entries = [{ "ovis:nav": true }];
  index = 0;
  Object.defineProperties(page.window.history, Object.getOwnPropertyDescriptors({
    get state() { return entries[index]; },
    replaceState: (next: object | null) => { entries[index] = next; },
    pushState: (next: object | null) => { entries.splice(index + 1); entries.push(next); index += 1; },
    go: (steps: number) => {
      index += steps;
      const state = entries[index];
      page.window.dispatchEvent(new page.window.PopStateEvent("popstate", state === undefined ? {} : { state }));
    },
  }));
});

afterEach(async () => {
  docPanels.close("local", PANE);
  await page.close();
  if (savedHTMLElement) Object.defineProperty(globalThis, "HTMLElement", savedHTMLElement);
  else Reflect.deleteProperty(globalThis, "HTMLElement");
});

let params: Partial<FilePanelsParams>;
let chosen: Partial<Settings>;
const findPane: NonNullable<FilePanelsParams["findPane"]> = (machineId, paneId) => machineId === "local" && paneId === "p1" ? PANE : undefined;
function Probe() {
  panels = useFilePanels({ settings: { ...DEFAULT_SETTINGS, fileOpen: "split", ...chosen }, filePanelAvailable: true, selectedPaneId: "p1", selectedMachineId: "local", findPane, ...params });
  return null;
}

/** Drawn again with other parameters, it is the same hook going on: what a window that widens, or a setting that changes, does to it. */
async function mount(over: Partial<FilePanelsParams> = {}, settings: Partial<Settings> = {}): Promise<void> {
  params = over;
  chosen = settings;
  await page.render(createElement(Probe));
}

const tabs = (): string[] => (docPanels.of("local", PANE)?.tabs ?? []).map((tab) => `${tab.doc.kind} ${tab.doc.path}${tab.reused ? " (reused)" : ""}`);
const fileEntries = (): number => entries.filter((entry) => (entry as Record<string, unknown> | null)?.[FILE_PREVIEW_KEY] !== undefined).length;

it("puts a file opened from the pane beside it, with no viewer over the app and no history entry", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  expect(tabs()).toEqual(["file docs/guide.md (reused)"]);
  expect(panels.viewing).toBeNull();
  expect(fileEntries()).toBe(0);
});

it("reuses that tab for the pane's next file, and gives a file from Files and a change tabs of their own", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.openPaneFile({ path: "src/app.ts:7", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.viewFile("notes.txt"); });
  await act(async () => { panels.openDiff(DIFF); });
  expect(tabs()).toEqual(["file src/app.ts:7 (reused)", "file notes.txt", "diff src/app.ts"]);
  expect(panels.viewing).toBeNull();
  expect(panels.diffViewing).toBeNull();
});

it.each([
  ["a picture", {}, {}, "shots/a.png"],
  ["a window too narrow for a panel", { filePanelAvailable: false }, {}, "docs/guide.md"],
  ["a pane no roster holds", { findPane: () => undefined }, {}, "docs/guide.md"],
  ["a caller that names no roster", { findPane: undefined }, {}, "docs/guide.md"],
  ["Open files > In a popup", {}, { fileOpen: "popup" as const }, "docs/guide.md"],
  ["Open files > Beside the pane", {}, { fileOpen: "panel" as const }, "docs/guide.md"],
])("opens %s in the viewer as before", async (_what, over, settings, path) => {
  await mount(over, settings);
  await act(async () => { panels.openPaneFile({ path, paneId: "p1", machineId: "local" }); });
  expect(tabs()).toEqual([]);
  expect(panels.viewing).toMatchObject({ path, paneId: "p1" });
  expect(fileEntries()).toBe(1);
});

it("keeps a change in its dialog where the split cannot take it", async () => {
  await mount({ filePanelAvailable: false });
  await act(async () => { panels.openDiff(DIFF); });
  expect(tabs()).toEqual([]);
  expect(panels.diffViewing).toEqual(DIFF);
});

it("moves a popup into the split once its file says it is text, and gives its entry back", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "README", paneId: "p1", machineId: "local" }); });
  expect(panels.viewing).toMatchObject({ path: "README" });
  await act(async () => { panels.reportFileKind("panel"); });
  expect(tabs()).toEqual(["file README (reused)"]);
  expect(panels.viewing).toBeNull();
  expect(index).toBe(0);
});

it("leaves a popup whose file is no text where it is", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "README", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind("popup"); });
  expect(tabs()).toEqual([]);
  expect(panels.viewing).toMatchObject({ path: "README" });
});

it("gives a file from Files that says it is text only once read a tab of its own, and closes a Files dialog that stood over the app", async () => {
  await mount({}, { filesPanel: false });
  await act(async () => { panels.openPaneFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.setFilesOpen(true); });
  await act(async () => { panels.viewFile("README"); });
  expect(panels.viewing).toMatchObject({ path: "README" });
  expect(panels.filesOpen).toBe(true);
  await act(async () => { panels.reportFileKind("panel"); });
  expect(tabs()).toEqual(["file docs/guide.md (reused)", "file README"]);
  expect(panels.viewing).toBeNull();
  expect(panels.filesOpen).toBe(false);
});

it("leaves Files open where it stands beside the panes", async () => {
  await mount({}, { filesPanel: true });
  await act(async () => { panels.setFilesOpen(true); });
  await act(async () => { panels.viewFile("README"); });
  await act(async () => { panels.reportFileKind("panel"); });
  expect(tabs()).toEqual(["file README"]);
  expect(panels.filesOpen).toBe(true);
});

it("offers the popup's header button only for a file that said it is text, and moves that file into the split", async () => {
  await mount({ filePanelAvailable: false });
  await act(async () => { panels.openPaneFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind("panel"); });
  expect(panels.viewing).toMatchObject({ path: "docs/guide.md" });
  expect(panels.toggleFilePresentation).toBeUndefined();

  await mount();
  expect(panels.viewing).toMatchObject({ path: "docs/guide.md" });
  await act(async () => { panels.toggleFilePresentation!(); });
  expect(tabs()).toEqual(["file docs/guide.md (reused)"]);
  expect(panels.viewing).toBeNull();
});

it("offers no header button for a picture, which stays a popup", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "shots/a.png", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind("popup"); });
  expect(panels.toggleFilePresentation).toBeUndefined();
  expect(tabs()).toEqual([]);
  expect(panels.viewing).toMatchObject({ path: "shots/a.png" });
});

it("shows a file its tab found to be no text as a popup, whatever its name says, and does not send it back", async () => {
  await mount();
  await act(async () => { panels.openPaneFile({ path: "notes.md", paneId: "p1", machineId: "local", presentation: "popup" }); });
  expect(tabs()).toEqual([]);
  expect(panels.viewing).toMatchObject({ path: "notes.md", presentation: "popup" });
  await act(async () => { panels.reportFileKind("popup"); });
  expect(tabs()).toEqual([]);
  expect(panels.toggleFilePresentation).toBeUndefined();
});

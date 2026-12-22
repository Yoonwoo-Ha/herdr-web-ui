import { afterEach, beforeEach, expect, it } from "bun:test";
import { act, createElement } from "react";
import { browserPanels } from "./browserPanels.ts";
import { docPanels } from "./docPanels.ts";
import type { BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import { FILE_PREVIEW_KEY, WEB_PANEL_KEY } from "./historyKeys.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { stubGlobals } from "./test-helpers.ts";
import { DEFAULT_SETTINGS, type Settings } from "./settings-model.ts";
import { useFilePanels, type FilePanelsParams } from "./useFilePanels.ts";

const PANE = { pane_id: "p1", tab_id: "t1", terminal_id: "p1:term" };
const DIFF = { machineId: "local", paneId: "p1", directory: "/r", path: "src/app.ts", oldPath: null, scope: "workspace" as const, base: null, head: null, comparison: null };

let page: Page;
let restoreGlobals: () => void;
let panels: ReturnType<typeof useFilePanels>;
let entries: (object | null)[];
let index: number;

beforeEach(() => {
  page = openPage("http://localhost:7317/");
  restoreGlobals = stubGlobals({ CSS: page.window.CSS });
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
  restoreGlobals();
});

let params: Partial<FilePanelsParams>;
let chosen: Partial<Settings>;
const findPane: NonNullable<FilePanelsParams["findPane"]> = (machineId, paneId) => machineId === "local" && paneId === "p1" ? PANE : undefined;
const P2 = { pane_id: "p2", tab_id: "t2", terminal_id: "p2:term" };
const others: NonNullable<FilePanelsParams["findPane"]> = (machineId, paneId) => findPane(machineId, paneId) ?? (paneId === "p2" ? P2 : undefined);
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

const tabs = (): string[] => (docPanels.of("local", PANE)?.tabs ?? []).map((tab) => `${tab.doc.kind} ${tab.doc.kind === "web" ? tab.doc.url : tab.doc.path}`);
const fileEntries = (): number => entries.filter((entry) => (entry as Record<string, unknown> | null)?.[FILE_PREVIEW_KEY] !== undefined).length;
const pageEntries = (): number => entries.filter((entry) => (entry as Record<string, unknown> | null)?.[WEB_PANEL_KEY] !== undefined).length;
const frontTab = (): string | undefined => {
  const panel = docPanels.of("local", PANE);
  const tab = panel?.tabs.find((candidate) => candidate.id === panel.active);
  return tab === undefined ? undefined : tab.doc.kind === "web" ? tab.doc.url : tab.doc.path;
};
/** the panel of the server's each page beside the pane is known as */
const knownAs = (): (string | undefined)[] => (docPanels.of("local", PANE)?.tabs ?? []).flatMap((tab) => tab.doc.kind === "web" ? [tab.doc.panelId] : []);
const PAGES = { webLinks: "panel" as const };
const kept = (over: Partial<BrowserPanel> = {}): BrowserPanel => ({
  id: "bp_page", machine_id: "local", url: "http://localhost:5173/app", runs_in: "viewer", profile: "viewer", opened_at: 1,
  owners: [{ tab_id: "t1", pane_id: "p1", terminal_id: "p1:term" }], ...over,
});

it("gives every file, from the pane or from Files, and every change a tab of its own beside the pane", async () => {
  await mount();
  await act(async () => { panels.openFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  expect(tabs()).toEqual(["file docs/guide.md"]);
  expect(panels.viewing).toBeNull();
  expect(fileEntries()).toBe(0);

  await act(async () => { panels.openFile({ path: "src/app.ts:7", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.viewFile("notes.txt"); });
  await act(async () => { panels.openDiff(DIFF); });
  expect(tabs()).toEqual(["file docs/guide.md", "file src/app.ts:7", "file notes.txt", "diff src/app.ts"]);
  expect(panels.viewing).toBeNull();
  expect(panels.diffViewing).toBeNull();
});

it.each([
  ["a name that does not say it is a file", {}, {}, "src/tools"],
  ["a window too narrow for a panel", { filePanelAvailable: false }, {}, "docs/guide.md"],
  ["a pane no roster holds", { findPane: () => undefined }, {}, "docs/guide.md"],
  ["a caller that names no roster", { findPane: undefined }, {}, "docs/guide.md"],
  ["a tab herdr shows one pane of", { paneZoomed: () => true }, {}, "docs/guide.md"],
  ["Open files > In a popup", {}, { fileOpen: "popup" as const }, "docs/guide.md"],
])("opens %s in a popup", async (_what, over, settings, path) => {
  await mount(over, settings);
  await act(async () => { panels.openFile({ path, paneId: "p1", machineId: "local" }); });
  expect(tabs()).toEqual([]);
  expect(panels.viewing).toMatchObject({ path, paneId: "p1" });
  expect(fileEntries()).toBe(1);
});

it("puts a file of any kind beside the pane, from the pane or from Files, when its name says what it is", async () => {
  await mount();
  await act(async () => { panels.openFile({ path: "shots/a.png", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.viewFile("/r/paper.PDF"); });
  await act(async () => { panels.openFile({ path: "demo.mp4", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.openFile({ path: "Makefile:12", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.openFile({ path: "dist/app.zip", paneId: "p1", machineId: "local" }); });
  expect(tabs()).toEqual(["file shots/a.png", "file /r/paper.PDF", "file demo.mp4", "file Makefile:12", "file dist/app.zip"]);
  expect(panels.viewing).toBeNull();
  expect(fileEntries()).toBe(0);
});

it("keeps a change in its dialog where the split cannot take it", async () => {
  await mount({ filePanelAvailable: false });
  await act(async () => { panels.openDiff(DIFF); });
  expect(tabs()).toEqual([]);
  expect(panels.diffViewing).toEqual(DIFF);
});

it.each(["text", "file"] as const)("moves a popup into the split once a file (%s) was found there, and gives its entry back", async (kind) => {
  await mount();
  await act(async () => { panels.openFile({ path: "VERSION", paneId: "p1", machineId: "local" }); });
  expect(panels.viewing).toMatchObject({ path: "VERSION" });
  await act(async () => { panels.reportFileKind(kind, "VERSION"); });
  expect(tabs()).toEqual(["file VERSION"]);
  expect(panels.viewing).toBeNull();
  expect(index).toBe(0);
});

it("moves the file chosen among several of the same name, not the name", async () => {
  await mount();
  await act(async () => { panels.openFile({ path: "VERSION:3", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind("text", "/r/lib/VERSION:3"); });
  expect(tabs()).toEqual(["file /r/lib/VERSION:3"]);
});

it("opens a file the PC listed as one beside the pane at once, whatever its name says", async () => {
  await mount();
  await act(async () => { panels.openFile({ path: "/r/VERSION", paneId: "p1", machineId: "local", presentation: "split" }); });
  expect(tabs()).toEqual(["file /r/VERSION"]);
  expect(panels.viewing).toBeNull();
  await mount({}, { fileOpen: "popup" });
  await act(async () => { panels.openFile({ path: "/r/VERSION", paneId: "p1", machineId: "local", presentation: "split" }); });
  expect(panels.viewing).toEqual({ path: "/r/VERSION", paneId: "p1", machineId: "local" });
});

it("offers lists beside the pane only where files open beside it, and opens Files on the tab asked for", async () => {
  await mount();
  expect(panels.listsOn).toBe(true);
  await act(async () => { panels.revealFiles("changes"); });
  expect([panels.filesOpen, panels.filesTab]).toEqual([true, "changes"]);
  const asked = panels.filesAsked;
  await act(async () => { panels.revealFiles("changes"); });
  expect(panels.filesAsked).toBe(asked + 1);
  await act(async () => { panels.revealFiles(); });
  expect(panels.filesTab).toBe("browse");
  for (const [over, settings] of [[{ filePanelAvailable: false }, {}], [{}, { fileOpen: "popup" as const }]] as const) {
    await mount(over, settings);
    expect(panels.listsOn).toBe(false);
  }
});

it("leaves a folder in its popup, and offers no header button for it", async () => {
  await mount();
  await act(async () => { panels.openFile({ path: "src/tools", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind("folder", "src/tools"); });
  expect(tabs()).toEqual([]);
  expect(panels.viewing).toMatchObject({ path: "src/tools" });
  expect(panels.showFileBeside).toBeUndefined();
});

it("gives a file from Files that says it is one only once read a tab of its own, and closes a Files dialog that stood over the app", async () => {
  await mount();
  await act(async () => { panels.openFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.setFilesOpen(true); });
  await act(async () => { panels.viewFile("VERSION"); });
  expect(panels.viewing).toMatchObject({ path: "VERSION" });
  expect(panels.filesOpen).toBe(true);
  await act(async () => { panels.reportFileKind("text", "VERSION"); });
  expect(tabs()).toEqual(["file docs/guide.md", "file VERSION"]);
  expect(panels.viewing).toBeNull();
  expect(panels.filesOpen).toBe(false);
});

it.each([["docs/guide.md", "text"], ["shots/a.png", "file"]] as const)("offers the popup's header button for a file found (%s), and moves that file into the split", async (path, kind) => {
  await mount({ filePanelAvailable: false });
  await act(async () => { panels.openFile({ path, paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind(kind, path); });
  expect(panels.viewing).toMatchObject({ path });
  expect(panels.showFileBeside).toBeUndefined();

  // also with Open files set to a popup, which moves nothing by itself
  await mount({}, { fileOpen: "popup" });
  await act(async () => { panels.reportFileKind(kind, path); });
  expect(panels.viewing).toMatchObject({ path });
  await mount({ paneZoomed: () => true }, { fileOpen: "popup" });
  expect(panels.showFileBeside).toBeUndefined();
  await mount({}, { fileOpen: "popup" });
  await act(async () => { panels.showFileBeside!(); });
  expect(tabs()).toEqual([`file ${path}`]);
  expect(panels.viewing).toBeNull();
});

it("shows a folder its tab found under a file's name as a popup, and does not send it back", async () => {
  await mount();
  await act(async () => { panels.openFile({ path: "notes.md", paneId: "p1", machineId: "local", presentation: "popup" }); });
  expect(tabs()).toEqual([]);
  expect(panels.viewing).toEqual({ path: "notes.md", paneId: "p1", machineId: "local" });
  await act(async () => { panels.reportFileKind("folder", "notes.md"); });
  expect(tabs()).toEqual([]);
  expect(panels.showFileBeside).toBeUndefined();
});

it("puts a page opened beside the pane in that pane's own tab, as a tab of its own, with no page in the window's place and no history entry", async () => {
  await mount({}, PAGES);
  await act(async () => { panels.openFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { expect(panels.openWebPage("http://127.0.0.1:5173/app", false, "local")).toBe(true); });
  await act(async () => { panels.openFile({ path: "src/app.ts", paneId: "p1", machineId: "local" }); });
  expect(tabs()).toEqual(["file docs/guide.md", "web http://localhost:5173/app", "file src/app.ts"]);
  expect(panels.webPage).toBeNull();
  expect(pageEntries()).toBe(0);

  await act(async () => { expect(panels.openWebPage("http://localhost:5173/app", false, "local")).toBe(true); });
  expect(tabs()).toEqual(["file docs/guide.md", "web http://localhost:5173/app", "file src/app.ts"]);
  expect(frontTab()).toBe("http://localhost:5173/app");
});

it("opens a page the other way on Shift, into the split too", async () => {
  await mount({}, { webLinks: "tab" });
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/", false, "local")).toBe(false); });
  expect(tabs()).toEqual([]);
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/", true, "local")).toBe(true); });
  expect(tabs()).toEqual(["web http://localhost:5173/"]);

  await mount({}, PAGES);
  await act(async () => { expect(panels.openWebPage("http://localhost:3000/", true, "local")).toBe(false); });
  expect(tabs()).toEqual(["web http://localhost:5173/"]);
  expect(panels.webPage).toBeNull();
});

it.each([
  ["a window too narrow for a panel", { filePanelAvailable: false }, {}],
  ["a pane no roster holds", { findPane: () => undefined }, {}],
  ["no pane in front", { selectedPaneId: null }, {}],
  ["a pane of another PC in front", { selectedMachineId: "desk" }, {}],
  ["a tab herdr shows one pane of", { paneZoomed: () => true }, {}],
])("shows a page in a popup with %s", async (_what, over, settings) => {
  await mount(over, { ...PAGES, ...settings });
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/app", false, "local")).toBe(true); });
  expect(tabs()).toEqual([]);
  expect(panels.webPage).toBe("http://localhost:5173/app");
  expect(pageEntries()).toBe(1);
  await act(async () => { panels.closeWebPage(); });
  expect(panels.webPage).toBeNull();
  expect(index).toBe(0);
});

it("puts a page beside the pane whatever Open files says: Web links is the page's own setting", async () => {
  await mount({}, { ...PAGES, fileOpen: "popup" });
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/app", false, "local")).toBe(true); });
  await act(async () => { panels.placeBrowserPanel(kept({ url: "http://localhost:3000/" }), "t1"); });
  expect(tabs()).toEqual(["web http://localhost:5173/app", "web http://localhost:3000/"]);
  expect(panels.webPage).toBeNull();
});

it("opens no page of an address this window cannot frame, in the split as elsewhere", async () => {
  await mount({}, PAGES);
  await act(async () => {
    expect(panels.openWebPage("https://example.com/", false, "local")).toBe(false);
    expect(panels.openWebPage("http://localhost:7317/", false, "local")).toBe(false);
  });
  expect(tabs()).toEqual([]);
  expect(panels.webPage).toBeNull();
});

it("places the panel the server keeps for a tab beside the pane it names, once: asked again, it leaves what is in front there in front", async () => {
  await mount({}, PAGES);
  await act(async () => { panels.openFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.placeBrowserPanel(kept(), "t1"); });
  expect(tabs()).toEqual(["file docs/guide.md", "web http://localhost:5173/app"]);
  await act(async () => { panels.openFile({ path: "src/app.ts", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.placeBrowserPanel(kept(), "t1"); });
  expect(tabs()).toEqual(["file docs/guide.md", "web http://localhost:5173/app", "file src/app.ts"]);
  expect(frontTab()).toBe("src/app.ts");
  expect(panels.webPage).toBeNull();
});

it("places a panel under the address this browser keeps its page by, whichever name of the PC the server was given", async () => {
  await mount({}, PAGES);
  await act(async () => { panels.placeBrowserPanel(kept({ url: "http://127.0.0.1:5173/app" }), "t1"); });
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/app", false, "local")).toBe(true); });
  expect(tabs()).toEqual(["web http://localhost:5173/app"]);
});

it.each([
  ["a tab the panel is not held by", {}, {}, kept(), "t2"],
  ["an owner no roster holds", {}, {}, kept({ owners: [{ tab_id: "t1", pane_id: "p7" }] }), "t1"],
  ["an owner the roster shows in another tab", { findPane: () => ({ ...PANE, tab_id: "t5" }) }, {}, kept(), "t1"],
  ["an address this window cannot frame", {}, {}, kept({ url: "http://localhost:7317/" }), "t1"],
  ["a window too narrow for a panel", { filePanelAvailable: false }, {}, kept(), "t1"],
])("places no panel for %s", async (_what, over, settings, panel, tabId) => {
  await mount(over, { ...PAGES, ...settings });
  await act(async () => { panels.placeBrowserPanel(panel, tabId); });
  expect(tabs()).toEqual([]);
});

it("knows a placed page as the panel the server keeps: one that stood there with none takes it, and one known as a panel stays that panel", async () => {
  await mount({}, PAGES);
  await act(async () => { panels.openWebPage("http://localhost:5173/app", false, "local"); });
  expect(knownAs()).toEqual([undefined]);
  await act(async () => { panels.placeBrowserPanel(kept(), "t1"); });
  expect(knownAs()).toEqual(["bp_page"]);
  await act(async () => { panels.placeBrowserPanel(kept({ id: "bp_other" }), "t1"); });
  expect(knownAs()).toEqual(["bp_page"]);
});

it("shows a page whose address the layout would not read back in a popup: beside the pane a reload would lose it", async () => {
  await mount({}, PAGES);
  const long = `http://localhost:5173/?q=${"a".repeat(2048)}`;
  await act(async () => { expect(panels.openWebPage(long, false, "local")).toBe(true); });
  expect(tabs()).toEqual([]);
  expect(panels.webPage).toBe(long);
});

it("puts a file pressed in a popup beside the pane, closing that popup, and shows a folder or a name it cannot tell in the popup's place", async () => {
  await mount();
  await act(async () => { panels.openFile({ path: "src/tools", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind("folder", "src/tools"); });
  await act(async () => { panels.openFromPopup("src/tools/lib"); });
  expect(panels.viewing).toMatchObject({ path: "src/tools/lib", paneId: "p1", machineId: "local" });
  expect(fileEntries()).toBe(1);
  await act(async () => { panels.openFromPopup("src/tools/lib/a.ts"); });
  expect(tabs()).toEqual(["file src/tools/lib/a.ts"]);
  expect(panels.viewing).toBeNull();
  expect(index).toBe(0);

  await mount({}, { fileOpen: "popup" });
  await act(async () => { panels.openFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.openFromPopup("docs/next.md"); });
  expect(panels.viewing).toMatchObject({ path: "docs/next.md" });
  expect(tabs()).toEqual(["file src/tools/lib/a.ts"]);
});

it("reopens what was closed beside the pane there, the last closed first", async () => {
  await mount({}, PAGES);
  await act(async () => { panels.openFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.openDiff(DIFF); });
  await act(async () => { panels.placeBrowserPanel(kept(), "t1"); });
  expect(panels.canReopenPanel).toBe(false);
  await act(async () => { for (const tab of docPanels.of("local", PANE)!.tabs) docPanels.closeTab("local", PANE, tab.id); });
  expect(tabs()).toEqual([]);
  await act(async () => { panels.setFilesOpen(true); });
  await act(async () => { panels.reopenClosedPanel(); });
  // its tab let go of the panel the server kept it as: the page is asked for anew
  expect(knownAs()).toEqual([undefined]);
  expect(docPanels.asked("local", "p1", "http://localhost:5173/app")).toBe(true);
  expect(panels.filesOpen).toBe(false);
  await act(async () => { panels.reopenClosedPanel(); });
  await act(async () => { panels.reopenClosedPanel(); });
  expect(tabs()).toEqual(["web http://localhost:5173/app", "diff src/app.ts", "file docs/guide.md"]);
  expect(panels.canReopenPanel).toBe(false);
});

it("reopens in a popup what was closed beside a pane of a tab that is not in front, or that can hold it no longer", async () => {
  await mount({ findPane: others }, PAGES);
  const closeAll = async (): Promise<void> => { await act(async () => { for (const tab of docPanels.of("local", PANE)?.tabs ?? []) docPanels.closeTab("local", PANE, tab.id); }); };
  await act(async () => { panels.openFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.openDiff(DIFF); });
  await act(async () => { panels.openWebPage("http://localhost:5173/app", false, "local"); });
  await closeAll();
  await mount({ findPane: others, selectedPaneId: "p2" }, PAGES);
  await act(async () => { panels.reopenClosedPanel(); });
  expect(panels.webPage).toBe("http://localhost:5173/app");
  expect(docPanels.of("local", P2)).toBeNull();
  await act(async () => { page.window.history.go(-1); });
  await act(async () => { panels.reopenClosedPanel(); });
  expect(panels.diffViewing).toEqual(DIFF);

  // a file opened from that diff stands over it, and over the pane shown: beside its own nobody would see it
  await act(async () => { panels.openFilePopup({ path: "src/app.ts", paneId: "p1", machineId: "local" }); });
  await act(async () => { panels.reportFileKind("text", "src/app.ts"); });
  expect(panels.viewing).toEqual({ path: "src/app.ts", paneId: "p1", machineId: "local", over: { machineId: "local", paneId: "p2" } });
  expect(panels.diffViewing).toEqual(DIFF);
  expect(panels.showFileBeside).toBeUndefined();
  await act(async () => { panels.openFromPopup("src/next.ts"); });
  expect(panels.viewing).toMatchObject({ path: "src/next.ts", over: { paneId: "p2" } });
  // nothing is put over a popup that is up
  expect(panels.canReopenPanel).toBe(false);
  await act(async () => { panels.reopenClosedPanel(); });
  expect(panels.viewing).toMatchObject({ path: "src/next.ts" });
  await act(async () => { page.window.history.go(-1); });
  await act(async () => { page.window.history.go(-1); });

  await mount({ findPane: others, filePanelAvailable: false }, PAGES);
  await act(async () => { panels.reopenClosedPanel(); });
  expect(panels.viewing).toEqual({ path: "docs/guide.md", paneId: "p1", machineId: "local" });
  expect(tabs()).toEqual([]);
});

it("passes over a page that nothing can show now, and reopens it once its PC is in front", async () => {
  const both: NonNullable<FilePanelsParams["findPane"]> = (_machineId, paneId) => paneId === "p1" ? PANE : undefined;
  await mount({ findPane: both }, PAGES);
  await act(async () => { panels.openFile({ path: "docs/guide.md", paneId: "p1", machineId: "local" }); });
  await act(async () => { docPanels.close("local", PANE); });
  await mount({ findPane: both, selectedMachineId: "desk" }, PAGES);
  await act(async () => { expect(panels.openWebPage("http://localhost:3000/", false, "desk")).toBe(true); });
  await act(async () => { docPanels.close("desk", PANE); });

  await mount({ findPane: both }, PAGES);
  await act(async () => { panels.reopenClosedPanel(); });
  expect(tabs()).toEqual(["file docs/guide.md"]);
  expect(panels.canReopenPanel).toBe(true);
  await mount({ findPane: both, selectedMachineId: "desk" }, PAGES);
  await act(async () => { panels.reopenClosedPanel(); });
  expect(docPanels.of("desk", PANE)?.tabs.map((tab) => tab.doc.kind)).toEqual(["web"]);
  expect(panels.canReopenPanel).toBe(false);
  await act(async () => { docPanels.close("desk", PANE); });
});

it.each([["Forward", async () => { await act(async () => { page.window.history.go(-1); }); await act(async () => { page.window.history.go(1); }); }], ["a reload", async () => { await page.render(null); }]])("leaves a popup of a narrow window a popup after it widened and %s", async (_what, again) => {
  await mount({ filePanelAvailable: false });
  await act(async () => { panels.openFile({ path: "VERSION", paneId: "p1", machineId: "local" }); });
  await mount();
  await again();
  await mount();
  expect(panels.viewing).toMatchObject({ path: "VERSION" });
  await act(async () => { panels.reportFileKind("text", "VERSION"); });
  expect(panels.viewing).toMatchObject({ path: "VERSION" });
  expect(tabs()).toEqual([]);
  expect(panels.showFileBeside).toBeDefined();
});

it("closes the page's popup for a page that opens beside the pane: it would stand behind it", async () => {
  await mount({ filePanelAvailable: false }, PAGES);
  await act(async () => { panels.openWebPage("http://localhost:5173/first", false, "local"); });
  await mount({}, PAGES);
  expect(panels.webPage).toBe("http://localhost:5173/first");
  await act(async () => { panels.openWebPage("http://localhost:5173/second", false, "local"); });
  expect(panels.webPage).toBeNull();
  expect(index).toBe(0);
  expect(tabs()).toEqual(["web http://localhost:5173/second"]);
});

it("gives the keyboard to the pane when the popup's file went beside it and closed the list it was opened from", async () => {
  await mount({}, { fileOpen: "popup" });
  const frame = page.window.document.createElement("div");
  frame.className = "pane-frame";
  frame.setAttribute("data-layout-pane", "p1");
  frame.innerHTML = '<textarea class="xterm-helper-textarea"></textarea>';
  page.window.document.body.append(frame);
  Object.defineProperty(page.window, "matchMedia", { configurable: true, value: () => ({ matches: false }) });
  await act(async () => { panels.setFilesOpen(true); });
  await act(async () => { panels.viewFile("docs/guide.md"); });
  await act(async () => { panels.reportFileKind("text", "docs/guide.md"); });
  await act(async () => { panels.showFileBeside!(); });
  await act(async () => { await new Promise((done) => { requestAnimationFrame(done); }); });
  expect(tabs()).toEqual(["file docs/guide.md"]);
  expect(page.window.document.activeElement?.className).toBe("xterm-helper-textarea");
});

it("remembers no page a paired PC's own Ovis keeps: this window never asks that PC to open one", async () => {
  const desk: NonNullable<FilePanelsParams["findPane"]> = () => PANE;
  browserPanels.trackPcs(["desk"]);
  try {
    await mount({ findPane: desk, selectedMachineId: "desk" }, PAGES);
    await act(async () => { panels.placeBrowserPanel(kept({ machine_id: "desk" }), "t1"); });
    await act(async () => { docPanels.close("desk", PANE); });
    expect(panels.canReopenPanel).toBe(false);
  } finally {
    browserPanels.trackPcs([], ["desk"]);
  }
});

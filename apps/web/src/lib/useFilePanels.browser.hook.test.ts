import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";
import { browserPanels } from "./browserPanels.ts";
import { host } from "./host.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { DEFAULT_SETTINGS } from "./settings-model.ts";
import { useFilePanels } from "./useFilePanels.ts";
import { pcPage } from "./webPanel.ts";

let page: Page;
let panels: ReturnType<typeof useFilePanels>;
let closes: ReturnType<typeof spyOn<typeof host.browser, "close">>;
let lists: ReturnType<typeof spyOn<typeof host.browser, "list">>;

beforeEach(async () => {
  page = openPage("http://127.0.0.1:7317/");
  const entries: (object | null)[] = [{ "ovis:nav": true }];
  let index = 0;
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
  closes = spyOn(host.browser, "close").mockResolvedValue(null);
  // the app's own store, as after its first read of a server that keeps panels and has none
  lists = spyOn(host.browser, "list").mockResolvedValue([]);
  await browserPanels.refresh();
});

afterEach(async () => {
  await act(async () => { browserPanels.forget(); });
  closes.mockRestore();
  lists.mockRestore();
  await page.close();
});

async function mount(selectedMachineId: string, selectedPaneId: string | null = "p1"): Promise<void> {
  function Probe() {
    panels = useFilePanels({ settings: { ...DEFAULT_SETTINGS, webLinks: "panel" }, filePanelAvailable: true, selectedPaneId, selectedMachineId });
    return null;
  }
  await page.render(createElement(Probe));
}

/** The server keeps the page shown as the panel `panelId` of tab t1, as it does once it was asked (lib/useBrowserPanel.ts). */
const kept = (panelId: string, machineId = "local"): Promise<void> =>
  act(async () => { browserPanels.show({ page: panels.webPage!, machineId, panelId, tabId: "t1" }); });

it("opens a page of another PC only from a pane of that PC, and only that PC's own localhost", async () => {
  await mount("desk");
  await act(async () => {
    expect(panels.openWebPage("http://localhost:5173/app", false, "phone")).toBe(false);
    expect(panels.openWebPage("http://192.168.1.5:3000/", false, "desk")).toBe(false);
    expect(panels.openWebPage("https://example.com/", false, "desk")).toBe(false);
    expect(panels.openWebPage("http://localhost:5173/app", true, "desk")).toBe(false);
  });
  expect(panels.webPage).toBeNull();
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/app", false, "desk")).toBe(true); });
  expect(panels.webPage).toBe(pcPage("desk", "http://localhost:5173/app"));
});

it("leaves another PC's page to a tab while no pane of that PC is selected", async () => {
  await mount("local");
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/", false, "desk")).toBe(false); });
  await mount("desk", null);
  await act(async () => { expect(panels.openWebPage("http://localhost:5173/", false, "desk")).toBe(false); });
  expect(panels.webPage).toBeNull();
});

it("lets the tab go of the server's panel when its page is closed", async () => {
  await mount("local");
  await act(async () => { panels.openWebPage("http://localhost:5173/", false, "local"); });
  expect(panels.webPage).toBe("http://127.0.0.1:5173/");
  await kept("bp_page");
  await act(async () => { panels.closeWebPage(); });
  expect(panels.webPage).toBeNull();
  expect(closes.mock.calls).toEqual([["bp_page", "t1"]]);
  expect(browserPanels.shown()).toBeNull();
});

it("tells the server nothing when the page only leaves this window, or was never the server's panel", async () => {
  await mount("local");
  await act(async () => { panels.openWebPage("http://localhost:5173/", false, "local"); });
  await act(async () => { panels.closeWebPage(); });
  await act(async () => { panels.openWebPage("http://localhost:5173/", false, "local"); });
  await kept("bp_page");
  await act(async () => { browserPanels.forget(); panels.closeWebPage(true); });
  expect(panels.webPage).toBeNull();
  expect(closes).not.toHaveBeenCalled();
});

it("lets the tab go of a page another one takes the place of, and not of the same page opened again", async () => {
  await mount("local");
  await act(async () => { panels.openWebPage("http://localhost:5173/", false, "local"); });
  await kept("bp_first");
  await act(async () => { panels.openWebPage("http://127.0.0.1:5173/", false, "local"); });
  expect(closes).not.toHaveBeenCalled();
  await act(async () => { panels.openWebPage("http://localhost:3000/", false, "local"); });
  expect(panels.webPage).toBe("http://127.0.0.1:3000/");
  expect(closes.mock.calls).toEqual([["bp_first", "t1"]]);
});

it("lets the tab go of a page a docked file takes the place of, as when another page does", async () => {
  await mount("local");
  await act(async () => { panels.openWebPage("http://localhost:5173/", false, "local"); });
  await kept("bp_page");
  await act(async () => { panels.openFile({ path: "/r/a.md", paneId: "p1", machineId: "local", presentation: "panel" }); });
  expect(panels.webPage).toBeNull();
  expect(closes.mock.calls).toEqual([["bp_page", "t1"]]);
});

it("reopens a closed page of another PC as that PC's page, never as an address of this window's own", async () => {
  await mount("desk");
  await act(async () => { panels.openWebPage("http://localhost:5173/app", false, "desk"); });
  const shown = panels.webPage;
  await act(async () => { panels.closeWebPage(); });
  expect(panels.webPage).toBeNull();
  await act(async () => { panels.reopenClosedPanel(); });
  expect(panels.webPage).toBe(shown);
  expect(shown).toBe(pcPage("desk", "http://localhost:5173/app"));
});

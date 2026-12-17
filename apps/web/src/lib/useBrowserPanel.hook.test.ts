import { afterEach, expect, it } from "bun:test";
import { ApiError } from "@ovis/sdk/host";
import { act, createElement, useState } from "react";
import type { BrowserPanel, OpenBrowserPanelRequest } from "../../../../packages/protocol/browser-panel.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { BrowserPanelStore } from "./browserPanels.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { useBrowserPanel, type BrowserPanelOptions, type BrowserPanelState } from "./useBrowserPanel.ts";
import { pcPage, webPage } from "./webPanel.ts";

const refusal = (code: string, status = 400) => new ApiError("/api/browser-panels", status, "no", code);
const tabOf = (paneId: string): string => paneId.split(":")[0]!;
const panes = (...ids: string[]): SessionSnapshot => ({ panes: ids.map((pane_id) => ({ pane_id, tab_id: tabOf(pane_id) })) }) as unknown as SessionSnapshot;
const pcs = (local: string[], desk: string[] = ["t1:p1"]): BrowserPanelOptions["machines"] => [
  { id: "local", state: "connected", snapshot: panes(...local) }, { id: "desk", state: "connected", snapshot: panes(...desk) },
];

function server(kept: BrowserPanel[] = []) {
  const calls: string[] = [];
  const pending = new Set<Promise<unknown>>();
  const refuses: { list?: unknown; open?: unknown; display?: unknown } = {};
  let forwards = 40_000;
  const asked = <T,>(call: string, answer: () => T): Promise<T> => {
    calls.push(call);
    const request = Promise.resolve().then(answer);
    pending.add(request);
    void request.then(() => undefined, () => undefined).finally(() => pending.delete(request));
    return request;
  };
  const store = new BrowserPanelStore({
    list: () => asked("list", () => { if (refuses.list) throw refuses.list; return structuredClone(kept); }),
    open: ({ machine_id = "local", pane_id, url }: OpenBrowserPanelRequest) => asked(`open ${machine_id} ${pane_id} ${url}`, () => {
      if (refuses.open) throw refuses.open;
      let panel = kept.find((candidate) => candidate.machine_id === machine_id && candidate.url === url);
      if (panel === undefined) kept.push(panel = { id: `panel-${kept.length + 1}`, machine_id, url, runs_in: "viewer", profile: "viewer", owners: [], opened_at: kept.length + 1 });
      panel.owners = [...panel.owners.filter((owner) => owner.tab_id !== tabOf(pane_id)), { tab_id: tabOf(pane_id), pane_id }];
      return structuredClone(panel);
    }),
    display: (id: string) => asked(`display ${id}`, () => { if (refuses.display) throw refuses.display; return { url: `http://127.0.0.1:${++forwards}/` }; }),
    close: (id: string, tabId?: string) => asked(`close ${id} ${tabId}`, () => {
      const panel = kept.find((candidate) => candidate.id === id);
      if (panel === undefined) throw refusal("browser_panel_closed", 404);
      panel.owners = panel.owners.filter((owner) => owner.tab_id !== tabId);
      if (panel.owners.length === 0) kept.splice(kept.indexOf(panel), 1);
      return panel.owners.length === 0 ? null : structuredClone(panel);
    }),
  });
  return { store, calls, kept, refuses, busy: () => pending.size > 0, idle: async () => { while (pending.size > 0) await Promise.allSettled([...pending]); } };
}

let page: Page | undefined;
afterEach(async () => { await page?.close(); page = undefined; });

interface Mounted {
  readonly panel: BrowserPanelState | null;
  readonly shown: string | null;
  readonly opened: string[];
  readonly closed: boolean[];
  set(change: Partial<BrowserPanelOptions>): Promise<void>;
  /** the page leaves the panel the way Back takes it, with no close asked of the panel */
  leave(): Promise<void>;
  settle(): Promise<void>;
}

async function mount(backend: ReturnType<typeof server>, start: Partial<BrowserPanelOptions> = {}, origin = "http://127.0.0.1:7317/"): Promise<Mounted> {
  page = openPage(origin);
  let options: BrowserPanelOptions = {
    page: null, hidden: false, drawn: true, docked: true, watching: false, live: true, machines: pcs(["t1:p1", "t2:p2"]), machineId: "local", pane: { pane_id: "t1:p1", tab_id: "t1" },
    open: () => false, close: () => {}, panels: backend.store, ...start,
  };
  let panel: BrowserPanelState | null = null;
  let shown: string | null = options.page;
  let show: (next: string | null) => void = () => {};
  let apply: (next: BrowserPanelOptions) => void = () => {};
  const opened: string[] = [];
  const closed: boolean[] = [];
  function Probe() {
    const [current, setCurrent] = useState(options);
    const [at, setAt] = useState(options.page);
    apply = setCurrent;
    show = setAt;
    shown = at;
    panel = useBrowserPanel({
      ...current, page: at,
      open: (uri, _shiftKey, machineId) => {
        const key = webPage(uri, machineId, window.location, true);
        if (key === null) return false;
        opened.push(key);
        setAt(key);
        return true;
      },
      close: (replace) => { closed.push(replace === true); setAt(null); },
    });
    return null;
  }
  const settle = async (): Promise<void> => {
    for (let round = 0; round < 50; round++) {
      await act(async () => { await backend.idle(); });
      if (!backend.busy()) return;
    }
    throw new Error("the panel never stopped asking the server");
  };
  await page.render(createElement(Probe));
  await settle();
  return {
    get panel() { return panel; }, get shown() { return shown; }, opened, closed, settle,
    async set(change) { options = { ...options, ...change }; await act(async () => { apply(options); }); await settle(); },
    async leave() { await act(async () => { show(null); }); await settle(); },
  };
}

const own = (id: string, tab: string, url = "http://localhost:5173/"): BrowserPanel => ({ id, machine_id: "local", url, runs_in: "viewer", profile: "viewer", owners: [{ tab_id: tab, pane_id: `${tab}:p1` }], opened_at: 1 });

it("has the server keep a page opened from a pane as the panel of that pane's tab, under the address the PC knows it by", async () => {
  const backend = server();
  const mounted = await mount(backend, { page: "http://127.0.0.1:5173/app" });
  expect(backend.calls).toEqual(["list", "open local t1:p1 http://localhost:5173/app"]);
  expect(mounted.panel).toMatchObject({ servedBy: "local", address: "http://localhost:5173/app", held: { panelId: "panel-1", tabId: "t1" }, remote: null });
  expect(mounted.shown).toBe("http://127.0.0.1:5173/app");
});

it("draws a page of this PC first and tells the server once it has loaded; another PC's page is asked for at once", async () => {
  const backend = server();
  const mounted = await mount(backend, { page: "http://127.0.0.1:5173/app", drawn: false });
  expect(backend.calls).toEqual(["list"]);
  expect(mounted.panel).toMatchObject({ servedBy: "local", held: null, remote: null });
  await mounted.set({ drawn: true });
  expect(backend.calls).toEqual(["list", "open local t1:p1 http://localhost:5173/app"]);
  expect(mounted.panel?.held).toMatchObject({ panelId: "panel-1", tabId: "t1" });
  await page!.close();

  const other = server();
  await mount(other, { page: pcPage("desk", "http://localhost:5173/"), machineId: "desk", drawn: false });
  expect(other.calls).toEqual(["list", "open desk t1:p1 http://localhost:5173/", "display panel-1"]);
});

it("keeps a page for the tab it was opened from, though another tab is in front by the time it has loaded", async () => {
  const backend = server();
  const mounted = await mount(backend, { page: "http://127.0.0.1:5173/", drawn: false });
  await mounted.set({ pane: { pane_id: "t2:p2", tab_id: "t2" } });
  expect(mounted.shown).toBe("http://127.0.0.1:5173/");
  await mounted.set({ drawn: true });
  expect(backend.calls).toEqual(["list", "open local t1:p1 http://localhost:5173/"]);
  expect(backend.kept.map((panel) => panel.owners.map((owner) => owner.tab_id))).toEqual([["t1"]]);
  // it is the first tab's, so it leaves the window with the second in front, and is back with the first
  expect(mounted.shown).toBeNull();
  await mounted.set({ pane: { pane_id: "t1:p1", tab_id: "t1" } });
  expect(mounted.shown).toBe("http://127.0.0.1:5173/");
});

it("shows a window that opens anew the panel its tab already has, and asks for nothing more", async () => {
  const backend = server([own("kept", "t1")]);
  const mounted = await mount(backend);
  expect(mounted.opened).toEqual(["http://127.0.0.1:5173/"]);
  expect(mounted.panel?.held).toEqual({ page: "http://127.0.0.1:5173/", machineId: "local", panelId: "kept", tabId: "t1" });
  expect(backend.calls).toEqual(["list"]);
});

it("follows its tab on a wide window: gone when another comes in front, back with its own, and still the tab's all along", async () => {
  const backend = server([own("first", "t1"), own("second", "t2", "http://localhost:3000/")]);
  const mounted = await mount(backend);
  await mounted.set({ pane: { pane_id: "t2:p2", tab_id: "t2" } });
  expect(mounted.closed).toEqual([true]);
  expect(mounted.shown).toBe("http://127.0.0.1:3000/");
  expect(mounted.panel?.held?.panelId).toBe("second");

  await mounted.set({ pane: { pane_id: "t3:p3", tab_id: "t3" }, machines: pcs(["t1:p1", "t2:p2", "t3:p3"]) });
  expect(mounted.shown).toBeNull();
  await mounted.set({ pane: { pane_id: "t1:p1", tab_id: "t1" } });
  expect(mounted.shown).toBe("http://127.0.0.1:5173/");
  expect(backend.calls).toEqual(["list"]);
  expect(backend.kept.map((panel) => panel.owners.map((owner) => owner.tab_id))).toEqual([["t1"], ["t2"]]);
});

it("keeps showing its panel while no tab is in front, as while a roster is read again", async () => {
  const backend = server([own("kept", "t1")]);
  const mounted = await mount(backend);
  await mounted.set({ pane: null });
  expect(mounted.shown).toBe("http://127.0.0.1:5173/");
  expect(mounted.closed).toEqual([]);
});

it("leaves a docked file its place, and shows the tab's panel once the file is gone", async () => {
  const backend = server([own("kept", "t1")]);
  const mounted = await mount(backend, { hidden: true });
  expect(mounted.opened).toEqual([]);
  await mounted.set({ hidden: false });
  expect(mounted.opened).toEqual(["http://127.0.0.1:5173/"]);
});

it("lets the tab go when Back closes its page, in a popup and on a wide window, and does not show it again", async () => {
  const popup = server();
  const narrow = await mount(popup, { page: "http://127.0.0.1:5173/", docked: false });
  await narrow.leave();
  expect(popup.calls).toEqual(["list", "open local t1:p1 http://localhost:5173/", "close panel-1 t1"]);
  expect(popup.kept).toEqual([]);
  await page!.close();

  const wide = server([own("kept", "t1")]);
  const docked = await mount(wide);
  await docked.leave();
  expect(wide.calls).toEqual(["list", "close kept t1"]);
  expect(wide.kept).toEqual([]);
  expect(docked.opened).toEqual(["http://127.0.0.1:5173/"]);
  expect(docked.shown).toBeNull();
});

it("reads the server's panels again when the connection comes back, and when a roster no longer shows a panel's tab", async () => {
  const backend = server([own("kept", "t1"), own("other", "t2", "http://localhost:3000/")]);
  const mounted = await mount(backend);
  await mounted.set({ live: false });
  await mounted.set({ live: true });
  expect(backend.calls).toEqual(["list", "list"]);

  backend.kept.splice(1, 1);
  await mounted.set({ machines: pcs(["t1:p1"]) });
  expect(backend.calls).toEqual(["list", "list", "list"]);
  expect(backend.store.forTab("local", "t2")).toBeUndefined();
  await mounted.set({ machines: pcs(["t1:p1"]) });
  expect(backend.calls).toEqual(["list", "list", "list"]);
});

it("leaves the window once its tab let go of it in another one, and is not opened again from here", async () => {
  const wide = server([own("kept", "t1")]);
  const docked = await mount(wide);
  expect(docked.shown).toBe("http://127.0.0.1:5173/");
  wide.kept.length = 0;
  await docked.set({ live: false });
  await docked.set({ live: true });
  expect(docked.shown).toBeNull();
  expect(docked.closed).toEqual([true]);
  expect(wide.calls).toEqual(["list", "list"]);
  await page!.close();

  const popup = server();
  const narrow = await mount(popup, { page: "http://127.0.0.1:5173/", docked: false });
  popup.kept.length = 0;
  await narrow.set({ live: false });
  await narrow.set({ live: true });
  expect(narrow.shown).toBeNull();
  expect(popup.calls).toEqual(["list", "open local t1:p1 http://localhost:5173/", "list"]);
});

it("keeps the page as this window's own when an older Ovis, which keeps no panels, took the server's place", async () => {
  const backend = server([own("kept", "t1")]);
  const mounted = await mount(backend);
  backend.refuses.list = backend.refuses.open = refusal("not_found", 404);
  await mounted.set({ live: false });
  await mounted.set({ live: true });
  expect(mounted.shown).toBe("http://127.0.0.1:5173/");
  expect(mounted.panel).toMatchObject({ held: null, remote: null });
  expect(mounted.closed).toEqual([]);
  expect(backend.calls).toEqual(["list", "list"]);
});

it("has the server keep nothing for a device that only watches", async () => {
  const backend = server([own("kept", "t1")]);
  const mounted = await mount(backend, { page: "http://127.0.0.1:3000/", watching: true });
  expect(backend.calls).toEqual([]);
  expect(mounted.panel).toMatchObject({ servedBy: "local", held: null, remote: null });
  await mounted.leave();
  expect(mounted.opened).toEqual([]);
  expect(backend.calls).toEqual([]);
  await page!.close();

  const remote = await mount(server(), { page: pcPage("desk", "http://localhost:5173/"), watching: true, machineId: "desk" });
  expect(remote.panel?.remote).toEqual({ frame: null, failure: "read_only" });
});

it("frames another PC's page where the server forwards it, once the server keeps it and says where", async () => {
  const backend = server();
  const mounted = await mount(backend, { page: pcPage("desk", "http://localhost:5173/app"), machineId: "desk" });
  expect(backend.calls).toEqual(["list", "open desk t1:p1 http://localhost:5173/app", "display panel-1"]);
  expect(mounted.panel).toMatchObject({ servedBy: "desk", address: "http://localhost:5173/app", held: { panelId: "panel-1", tabId: "t1" }, remote: { frame: "http://127.0.0.1:40001/", failure: null } });

  await act(async () => { mounted.panel!.reload(); });
  await mounted.settle();
  expect(backend.calls.at(-1)).toBe("display panel-1");
  expect(mounted.panel?.remote).toEqual({ frame: "http://127.0.0.1:40002/", failure: null });
});

it("says why another PC's page is not shown, and asks again on a new try", async () => {
  const backend = server();
  backend.refuses.open = refusal("browser_pc_unsupported", 501);
  const mounted = await mount(backend, { page: pcPage("desk", "http://localhost:5173/"), machineId: "desk" });
  expect(mounted.panel?.remote).toEqual({ frame: null, failure: "browser_pc_unsupported" });
  expect(mounted.panel?.held).toBeNull();

  backend.refuses.open = undefined;
  backend.refuses.display = refusal("browser_forward_failed", 502);
  await act(async () => { mounted.panel!.reload(); });
  await mounted.settle();
  expect(mounted.panel?.remote).toEqual({ frame: null, failure: "browser_forward_failed" });

  backend.refuses.display = undefined;
  await act(async () => { mounted.panel!.reload(); });
  await mounted.settle();
  expect(mounted.panel?.remote).toEqual({ frame: "http://127.0.0.1:40001/", failure: null });
});

it("asks where a page is framed again when its PC comes back", async () => {
  const backend = server();
  const mounted = await mount(backend, { page: pcPage("desk", "http://localhost:5173/"), machineId: "desk" });
  const offline: BrowserPanelOptions["machines"] = [{ id: "local", state: "connected", snapshot: null }, { id: "desk", state: "reconnecting", snapshot: null }];
  backend.refuses.display = refusal("machine_offline", 503);
  await mounted.set({ machines: offline });
  expect(mounted.panel?.remote).toEqual({ frame: null, failure: "machine_offline" });
  backend.refuses.display = undefined;
  await mounted.set({ machines: pcs(["t1:p1"]) });
  expect(mounted.panel?.remote?.failure).toBeNull();
  expect(mounted.panel?.remote?.frame).toBe("http://127.0.0.1:40002/");
});

it("asks where a page is framed again when this window's own connection comes back", async () => {
  const backend = server();
  const mounted = await mount(backend, { page: pcPage("desk", "http://localhost:5173/"), machineId: "desk" });
  backend.refuses.display = new TypeError("Failed to fetch");
  await act(async () => { mounted.panel!.reload(); });
  await mounted.settle();
  expect(mounted.panel?.remote).toEqual({ frame: null, failure: "unanswered" });
  await mounted.set({ live: false });
  const asked = backend.calls.length;
  backend.refuses.display = undefined;
  await mounted.set({ live: true });
  expect(backend.calls.slice(asked)).toEqual(["list", "display panel-1"]);
  expect(mounted.panel?.remote).toEqual({ frame: "http://127.0.0.1:40002/", failure: null });
});

it("never frames a forwarded port from a window that is not on the server's own PC, whatever was answered", async () => {
  const mounted = await mount(server(), { page: pcPage("desk", "http://localhost:5173/"), machineId: "desk" }, "http://home.lan:7317/");
  expect(mounted.panel?.remote).toEqual({ frame: null, failure: "browser_viewer_elsewhere" });
});

it("says so when no pane of the page's PC is in front, or the server keeps no panels", async () => {
  const elsewhere = await mount(server(), { page: pcPage("desk", "http://localhost:5173/") });
  expect(elsewhere.panel?.remote).toEqual({ frame: null, failure: "pane_not_found" });
  await page!.close();

  const old = server();
  old.refuses.list = old.refuses.open = refusal("not_found", 404);
  const mounted = await mount(old, { page: pcPage("desk", "http://localhost:5173/"), machineId: "desk" });
  expect(mounted.panel?.remote).toEqual({ frame: null, failure: "unoffered" });
  await page!.close();

  // once it is known to keep none, a page of this PC is shown as before and nothing more is asked
  old.calls.length = 0;
  const local = await mount(old, { page: "http://127.0.0.1:5173/", live: false });
  expect(local.panel).toMatchObject({ held: null, remote: null });
  expect(old.calls).toEqual([]);
});

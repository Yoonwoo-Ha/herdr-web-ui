import { afterEach, expect, it } from "bun:test";
import { ApiError } from "@ovis/sdk/host";
import { act, createElement, useState, useSyncExternalStore } from "react";
import type { BrowserPanel, OpenBrowserPanelRequest } from "../../../../packages/protocol/browser-panel.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { BrowserPanelStore } from "./browserPanels.ts";
import { DocPanels } from "./docPanels.ts";
import { openPage, type Page } from "./page.fixture.ts";
import { useBrowserPanel, type BrowserPanelOptions, type BrowserPanelState } from "./useBrowserPanel.ts";
import { keptPage, pageAddress, pcPage, webPage } from "./webPanel.ts";

const refusal = (code: string, status = 400) => new ApiError("/api/browser-panels", status, "no", code);
const tabOf = (paneId: string): string => paneId.split(":")[0]!;
const panes = (...ids: string[]): SessionSnapshot => ({ panes: ids.map((pane_id) => ({ pane_id, tab_id: tabOf(pane_id) })) }) as unknown as SessionSnapshot;
const pcs = (local: string[], desk: string[] = ["t1:p1"]): BrowserPanelOptions["machines"] => [
  { id: "local", state: "connected", snapshot: panes(...local) }, { id: "desk", state: "connected", snapshot: panes(...desk) },
];

/** `pcs`: the lists paired PCs' own Ovis keep, in their own words (lib/browserPanels.ts) */
function server(kept: BrowserPanel[] = [], pcs: Record<string, BrowserPanel[]> = {}) {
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
  }, (machineId) => ({
    list: () => asked(`${machineId} list`, () => structuredClone(pcs[machineId] ?? [])),
    close: (id: string, tabId?: string) => asked(`${machineId} close ${id} ${tabId}`, () => null),
    controlState: (id: string) => asked(`${machineId} control ${id}`, () => ({ seq: 0, control: null, frame: null })),
    input: () => asked(`${machineId} input`, () => { throw refusal("browser_control_ended", 404); }),
    handBack: () => asked(`${machineId} hand-back`, () => { throw refusal("browser_control_ended", 404); }),
  }));
  /** something other than this window (an agent) changed what the server keeps, and the server says so (lib/useMachineRoster.ts) */
  const change = (): void => store.changedOnServer();
  return { store, calls, kept, refuses, change, busy: () => pending.size > 0, idle: async () => { while (pending.size > 0) await Promise.allSettled([...pending]); } };
}

const unchanging = (): (() => void) => () => {};
const still = (): number => 0;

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
    // a placed page is drawn by its pane's own panel, which hands it the panel the layout knows it as (components/DocPanel.tsx)
    const stands = current.placed === true && current.layout instanceof DocPanels ? current.layout : null;
    useSyncExternalStore(stands?.subscribe ?? unchanging, stands?.snapshot ?? still, stands?.snapshot ?? still);
    const doc = stands === null || at === null || current.pane === null ? undefined
      : stands.of(current.machineId, { pane_id: current.pane.pane_id, terminal_id: "" })?.tabs.map((tab) => tab.doc).find((held) => held.kind === "web" && held.url === pageAddress(at));
    panel = useBrowserPanel({
      ...current, page: at, ...(doc?.kind === "web" ? { panelId: doc.panelId } : {}),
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

it("shows a site an agent opened for the tab in front once the server says its list changed, with no reload", async () => {
  const backend = server();
  const mounted = await mount(backend);
  expect(backend.calls).toEqual(["list"]);
  backend.kept.push(own("bp_agent", "t1", "https://example.com/"));
  await act(async () => { backend.change(); });
  await mounted.settle();
  expect(backend.calls).toEqual(["list", "list"]);
  expect(mounted.opened).toEqual(["site:https://example.com/"]);
  expect(mounted.panel).toMatchObject({ servedBy: "local", address: "https://example.com/", held: { panelId: "bp_agent", tabId: "t1" }, remote: null });
});

it("has the server keep a site shown again in the window's own place at once, with no frame to load first", async () => {
  const backend = server();
  const mounted = await mount(backend, { page: "site:https://example.com/", drawn: false });
  expect(backend.calls).toEqual(["list", "open local t1:p1 https://example.com/"]);
  expect(mounted.panel?.held).toMatchObject({ panelId: "panel-1", tabId: "t1" });
});

it("places each page its tab holds where the layout puts pages, while the window's own place shows another page", async () => {
  const backend = server([{ ...own("bp_agent", "t1", "https://example.com/"), owners: [{ tab_id: "t1", pane_id: "t1:p1", placement: "pane" }] }]);
  const placed: string[] = [];
  await mount(backend, { page: "http://127.0.0.1:5173/app", place: (panel) => { placed.push(panel.id); return true; } });
  expect(placed).toContain("bp_agent");
});

it("waits for the pane an agent placed a page beside, rather than showing it in the window's own place, and places it once the roster shows that pane", async () => {
  const backend = server([{ ...own("bp_split", "t1", "https://example.com/"), owners: [{ tab_id: "t1", pane_id: "t1:p9", placement: "pane" }] }]);
  const placed: string[] = [];
  let roster = ["t1:p1"];
  const mounted = await mount(backend, { machines: pcs(roster), place: (panel) => {
    const pane = panel.owners[0]!.pane_id;
    if (!roster.includes(pane)) return false;
    placed.push(pane);
    return true;
  } });
  expect(mounted.opened).toEqual([]);
  expect(placed).toEqual([]);
  roster = ["t1:p1", "t1:p9"];
  await mounted.set({ machines: pcs(roster) });
  expect(placed).toContain("t1:p9");
  expect(mounted.opened).toEqual([]);
});

/** a site an agent on the paired PC `desk` opened beside its pane, as that PC's own Ovis names it */
const deskSite: BrowserPanel = { id: "bp_desk", machine_id: "local", url: "https://example.com/", runs_in: "pc", profile: "agent", owners: [{ tab_id: "t1", pane_id: "t1:p1", placement: "pane" }], opened_at: 1 };
const paired = (): BrowserPanelOptions["machines"] => [
  { id: "local", state: "connected", snapshot: panes("t1:p1") }, { id: "desk", kind: "relay", state: "connected", snapshot: panes("t1:p1") },
];

it("reads a paired PC's own panels from that PC, places them beside their panes as that PC's, and shows none in the window's own place", async () => {
  const unplaced: BrowserPanel = { ...deskSite, id: "bp_desk_own", url: "http://localhost:3000/", runs_in: "viewer", profile: "viewer", owners: [{ tab_id: "t1", pane_id: "t1:p1" }] };
  const backend = server([], { desk: [deskSite, unplaced] });
  const placed: string[] = [];
  const mounted = await mount(backend, { machines: paired(), machineId: "desk", place: (panel) => {
    if (!panel.owners.some((owner) => owner.placement === "pane")) return false;
    placed.push(`${panel.machine_id} ${panel.id}`);
    return true;
  } });
  expect(backend.calls).toEqual(["list", "desk list"]);
  expect(placed).toContain("desk bp_desk");
  expect(placed).not.toContain("local bp_desk");
  expect(mounted.opened).toEqual([]);
  // that PC says its panels changed: its own list is read again, never the server's for it
  await act(async () => { backend.store.changedOnPc("desk"); });
  await mounted.settle();
  expect(backend.calls).toEqual(["list", "desk list", "desk list"]);
});

it("shows a placed page a paired PC's own Ovis keeps as that PC's alone: the server neither keeps nor frames it", async () => {
  const backend = server([], { desk: [deskSite] });
  backend.store.trackPcs(["desk"]);
  const page = keptPage(deskSite.url, "desk", { protocol: "http:", hostname: "127.0.0.1", origin: "http://127.0.0.1:7317" })!;
  const mounted = await mount(backend, { placed: true, panelId: "bp_desk", page, machines: paired(), machineId: "desk" });
  expect(mounted.panel).toMatchObject({ servedBy: "desk", address: "https://example.com/", keeper: "desk", remote: null, held: { panelId: "bp_desk", tabId: "t1" } });
  expect(backend.calls.filter((call) => !call.startsWith("desk "))).toEqual([]);
});

/** a page an agent on the paired PC `desk` opened on that PC's own localhost, as that PC's own Ovis names it */
const deskLocal: BrowserPanel = { ...deskSite, url: "http://localhost:5500/", runs_in: "viewer", profile: "viewer" };

it("keeps a paired PC's panel that PC's own when the same link is opened in its pane again: the server is asked nothing", async () => {
  const layout = layoutInMemory();
  const backend = server([], { desk: [deskLocal] });
  backend.store.trackPcs(["desk"]);
  layout.add("desk", beside("t1:p1"), { kind: "web", url: deskLocal.url, panelId: "bp_desk" });
  layout.open("desk", beside("t1:p1"), { kind: "web", url: deskLocal.url }, false);
  const mounted = await mount(backend, { layout, placed: true, page: pcPage("desk", deskLocal.url), machines: paired(), machineId: "desk" });
  expect(mounted.panel).toMatchObject({ servedBy: "desk", keeper: "desk", remote: null, held: { panelId: "bp_desk", tabId: "t1" } });
  expect(backend.calls.filter((call) => !call.startsWith("desk "))).toEqual([]);
  expect(layout.asked("desk", "t1:p1", deskLocal.url)).toBe(false);
});

it("asks the server nothing of a placed page of a paired PC before this window has taken up that PC's own list", async () => {
  const backend = server([], { desk: [deskLocal] });
  const mounted = await mount(backend, { placed: true, panelId: "bp_desk", page: pcPage("desk", deskLocal.url), machines: paired(), machineId: "desk" });
  expect(mounted.panel?.keeper).toBe("desk");
  expect(backend.calls.filter((call) => !call.startsWith("desk "))).toEqual([]);
});

it("takes a page of a removed SSH PC out of the layout once the server's list shows its panel gone", async () => {
  const layout = layoutInMemory();
  const backend = server([{ ...own("bp_ssh", "t1"), machine_id: "desk" }]);
  layout.add("desk", beside("t1:p1"), { kind: "web", url: "http://localhost:5173/", panelId: "bp_ssh" });
  const mounted = await mount(backend, { layout, place: () => true });
  expect(pages(layout, "t1:p1", "desk")).toHaveLength(1);
  backend.kept.splice(0);
  await mounted.set({ machines: [{ id: "local", state: "connected", snapshot: panes("t1:p1", "t2:p2") }] });
  for (let read = 0; read < 2; read++) {
    await act(async () => { backend.change(); });
    await mounted.settle();
  }
  expect(pages(layout, "t1:p1", "desk")).toEqual([]);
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
  expect(backend.store.forTab("local", "t2")).toEqual([]);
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

function layoutInMemory(): DocPanels & { otherWindowCloses: (paneId: string) => void } {
  const kept = new Map<string, string>();
  let made = 0;
  const layout = new DocPanels({
    storage: { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => { kept.set(key, value); }, removeItem: (key) => { kept.delete(key); } },
    generation: () => "L1", storedKeys: () => [...kept.keys()], newId: () => `tab${++made}`,
  });
  const otherWindowCloses = (paneId: string): void => {
    const key = `ovis:pane-docs:${paneId}`;
    const before = kept.get(key) ?? null;
    kept.delete(key);
    layout.outside({ key, before, after: null });
  };
  return Object.assign(layout, { otherWindowCloses });
}

const PAGE = "http://127.0.0.1:5173/app";
const ADDRESS = "http://localhost:5173/app";
const beside = (pane_id: string) => ({ pane_id, tab_id: tabOf(pane_id), terminal_id: "" });
/** the pages that stand beside a pane, as the layout knows them */
const pages = (layout: DocPanels, paneId: string, machineId = "local") => (layout.of(machineId, beside(paneId))?.tabs ?? []).map((tab) => tab.doc).filter((doc) => doc.kind === "web");

it("has the server keep a page opened in a pane's own panel for that pane's tab, once it has loaded, and the layout then knows it as that panel", async () => {
  const layout = layoutInMemory();
  const backend = server();
  layout.open("local", beside("t2:p2"), { kind: "web", url: ADDRESS }, false);
  const mounted = await mount(backend, { layout, placed: true, page: PAGE, pane: beside("t2:p2"), drawn: false });
  expect(backend.calls).toEqual([]);
  await mounted.set({ drawn: true });
  expect(backend.calls).toEqual(["open local t2:p2 http://localhost:5173/app"]);
  expect(pages(layout, "t2:p2")).toEqual([{ kind: "web", url: ADDRESS, panelId: "panel-1" }]);
  expect(layout.asked("local", "t2:p2", ADDRESS)).toBe(false);
  expect(mounted.panel).toMatchObject({ servedBy: "local", address: ADDRESS, held: { panelId: "panel-1", tabId: "t2" }, remote: null });
  expect(backend.store.shown()).toBeNull();
  expect(mounted.closed).toEqual([]);
});

it("asks the server for nothing of a page the layout brought, from this browser's storage or from another window: it is kept already, or not at all", async () => {
  const layout = layoutInMemory();
  const backend = server();
  layout.add("local", beside("t1:p1"), { kind: "web", url: ADDRESS, panelId: "bp_kept" });
  const kept = await mount(backend, { layout, placed: true, page: PAGE });
  expect(kept.panel).toMatchObject({ held: { panelId: "bp_kept", tabId: "t1" }, remote: null });
  await page!.close();

  layout.add("local", beside("t2:p2"), { kind: "web", url: ADDRESS });
  const unkept = await mount(backend, { layout, placed: true, page: PAGE, pane: beside("t2:p2") });
  expect(unkept.panel).toMatchObject({ held: null, remote: null });
  expect(backend.calls).toEqual([]);
});

it("frames a placed page of another PC where the server forwards it, once it was asked for and the server keeps it", async () => {
  const layout = layoutInMemory();
  const backend = server();
  layout.open("desk", beside("t1:p1"), { kind: "web", url: "http://localhost:5173/" }, false);
  const mounted = await mount(backend, { layout, placed: true, page: pcPage("desk", "http://localhost:5173/"), machineId: "desk" });
  expect(backend.calls).toEqual(["open desk t1:p1 http://localhost:5173/", "display panel-1"]);
  expect(mounted.panel).toMatchObject({ servedBy: "desk", held: { panelId: "panel-1", tabId: "t1" }, remote: { frame: "http://127.0.0.1:40001/", failure: null } });
});

it("says a placed page of another PC that no panel is known of, and that nobody here asked for, was closed", async () => {
  const layout = layoutInMemory();
  const backend = server();
  layout.add("desk", beside("t1:p1"), { kind: "web", url: "http://localhost:5173/" });
  const mounted = await mount(backend, { layout, placed: true, page: pcPage("desk", "http://localhost:5173/"), machineId: "desk" });
  expect(mounted.panel?.remote).toEqual({ frame: null, failure: "browser_panel_closed" });
  expect(backend.calls).toEqual([]);
});

it("takes a page out of the layout once a list read after it was found missing shows the server keeps it no longer, and asks the server to keep nothing", async () => {
  const layout = layoutInMemory();
  const backend = server([own("bp_other", "t1", "http://localhost:3000/")]);
  layout.add("local", beside("t1:p1"), { kind: "web", url: ADDRESS, panelId: "bp_gone" });
  layout.add("local", beside("t1:p1"), { kind: "web", url: "http://localhost:3000/", panelId: "bp_other" });
  const left: string[] = [];
  layout.onLeft((_machineId, _from, doc) => { left.push(doc.kind); });
  const mounted = await mount(backend, { layout, place: () => true });
  expect(backend.calls).toEqual(["list", "list"]);
  expect(pages(layout, "t1:p1")).toEqual([{ kind: "web", url: "http://localhost:3000/", panelId: "bp_other" }]);
  expect(left).toEqual([]);
  expect(mounted.closed).toEqual([]);
});

it("takes a page its tab let go of on another device out of the layout when the connection comes back", async () => {
  const layout = layoutInMemory();
  const backend = server([own("bp_page", "t1", ADDRESS)]);
  layout.add("local", beside("t1:p1"), { kind: "web", url: ADDRESS, panelId: "bp_page" });
  const mounted = await mount(backend, { layout, place: () => true });
  expect(backend.calls).toEqual(["list"]);
  expect(pages(layout, "t1:p1")).toHaveLength(1);

  backend.kept.length = 0;
  await mounted.set({ live: false });
  await mounted.set({ live: true });
  expect(backend.calls).toEqual(["list", "list", "list"]);
  expect(layout.of("local", beside("t1:p1"))).toBeNull();
});

it("leaves a page another window of this browser had kept a moment ago where it stands, though this window's list is older: the list is read again and has it", async () => {
  const layout = layoutInMemory();
  const backend = server();
  const mounted = await mount(backend, { layout, place: () => true });
  expect(backend.calls).toEqual(["list"]);
  // the other window had it kept after this one read its list, and the layout tells of it first
  backend.kept.push(own("bp_new", "t1", ADDRESS));
  await act(async () => { layout.add("local", beside("t1:p1"), { kind: "web", url: ADDRESS, panelId: "bp_new" }); });
  await mounted.set({ machines: pcs(["t1:p1", "t2:p2"]) });
  expect(backend.calls).toEqual(["list", "list"]);
  expect(pages(layout, "t1:p1")).toEqual([{ kind: "web", url: ADDRESS, panelId: "bp_new" }]);
});

it("leaves where they stand a page still asked of the server and one no panel is known of, and reads nothing again for them", async () => {
  const layout = layoutInMemory();
  const backend = server();
  layout.open("local", beside("t1:p1"), { kind: "web", url: ADDRESS }, false);
  layout.kept("local", "t1:p1", "t1", ADDRESS, "bp_gone");
  // asked for again: the server is to answer for it
  layout.open("local", beside("t1:p1"), { kind: "web", url: ADDRESS }, false);
  layout.add("local", beside("t2:p2"), { kind: "web", url: "http://localhost:3000/" });
  await mount(backend, { layout, place: () => true });
  expect(backend.calls).toEqual(["list"]);
  expect(pages(layout, "t1:p1")).toHaveLength(1);
  expect(pages(layout, "t2:p2")).toHaveLength(1);
});

it("lets a page go with its pane to another tab: the panel is still held for that pane, whichever of the roster and the server's list says so first", async () => {
  const layout = layoutInMemory();
  const backend = server([{ ...own("bp_page", "t9", ADDRESS), owners: [{ tab_id: "t9", pane_id: "t1:p1" }] }]);
  layout.add("local", beside("t1:p1"), { kind: "web", url: ADDRESS, panelId: "bp_page" });
  await mount(backend, { layout, place: () => true, machines: pcs(["t1:p1", "t9:p9"]) });
  expect(backend.calls).toEqual(["list"]);
  expect(pages(layout, "t1:p1")).toHaveLength(1);
  await page!.close();

  const placed = await mount(backend, { layout, placed: true, page: PAGE, pane: { pane_id: "t1:p1", tab_id: "t9" } });
  expect(placed.panel?.held).toMatchObject({ panelId: "bp_page", tabId: "t9" });
  expect(backend.calls).toEqual(["list"]);
});

it("leaves a placed page where it stands, and asks nothing of it, when an older Ovis, which keeps no panels, took the server's place", async () => {
  const layout = layoutInMemory();
  const old = server();
  old.refuses.list = old.refuses.open = refusal("not_found", 404);
  layout.add("local", beside("t1:p1"), { kind: "web", url: ADDRESS, panelId: "bp_page" });
  await mount(old, { layout, place: () => true });
  expect(old.calls).toEqual(["list"]);
  expect(pages(layout, "t1:p1")).toHaveLength(1);
  await page!.close();

  layout.open("local", beside("t2:p2"), { kind: "web", url: ADDRESS }, false);
  const placed = await mount(old, { layout, placed: true, page: PAGE, pane: beside("t2:p2") });
  expect(old.calls).toEqual(["list"]);
  expect(placed.panel).toMatchObject({ held: null, remote: null });
});

it("has the server keep nothing of a placed page for a device that only watches", async () => {
  const layout = layoutInMemory();
  const backend = server();
  layout.open("local", beside("t1:p1"), { kind: "web", url: ADDRESS }, false);
  const mounted = await mount(backend, { layout, placed: true, page: PAGE, watching: true });
  expect(backend.calls).toEqual([]);
  expect(mounted.panel).toMatchObject({ held: null, remote: null });
});

it("places every page the tab in front holds where the layout takes it, and shows in the window's own place the one opened last of those it takes nowhere", async () => {
  const held = (): BrowserPanel[] => [own("first", "t1", "http://localhost:3000/"), { ...own("second", "t1"), opened_at: 2 }, { ...own("third", "t1", "http://localhost:4000/"), opened_at: 3 }];
  const backend = server(held());
  const asked: string[] = [];
  const placedIn = await mount(backend, { place: (panel, tabId) => { if (!asked.includes(`${panel.id} ${tabId}`)) asked.push(`${panel.id} ${tabId}`); return true; } });
  expect(asked).toEqual(["first t1", "second t1", "third t1"]);
  expect(placedIn.opened).toEqual([]);
  expect(placedIn.shown).toBeNull();
  expect(backend.store.shown()).toBeNull();
  expect(backend.calls).toEqual(["list"]);
  await page!.close();

  const elsewhere = await mount(server(held()), { place: (panel) => panel.id === "third" });
  expect(elsewhere.opened).toEqual(["http://127.0.0.1:5173/"]);
  expect(elsewhere.panel?.held?.panelId).toBe("second");
});

it("tells the server when an edit made here takes a page the server keeps out of the layout, and nothing when a file or a page it never kept goes", async () => {
  const layout = layoutInMemory();
  const backend = server([own("kept", "t1", ADDRESS)]);
  const mounted = await mount(backend, { layout, place: () => true });
  const pane = beside("t1:p1");
  await act(async () => {
    layout.add("local", pane, { kind: "web", url: ADDRESS, panelId: "kept" });
    layout.add("local", pane, { kind: "web", url: "http://localhost:3000/" });
    layout.open("local", pane, { kind: "file", path: "a.md" }, false);
  });
  await act(async () => { for (const tab of layout.of("local", pane)!.tabs.slice(1)) layout.closeTab("local", pane, tab.id); });
  await mounted.settle();
  expect(backend.calls).toEqual(["list"]);

  await act(async () => { layout.close("local", pane); });
  await mounted.settle();
  expect(backend.calls).toEqual(["list", "close kept t1"]);
  expect(backend.kept).toEqual([]);
});

it("tells the server only when the last view of a page leaves its tab: one beside another pane of that tab holds it for both", async () => {
  const layout = layoutInMemory();
  const backend = server([own("kept", "t1", ADDRESS)]);
  const mounted = await mount(backend, { layout, place: () => true });
  const doc = { kind: "web" as const, url: ADDRESS, panelId: "kept" };
  await act(async () => {
    layout.add("local", beside("t1:p1"), doc);
    layout.add("local", beside("t1:p2"), doc);
  });
  await act(async () => { layout.close("local", beside("t1:p1")); });
  await mounted.settle();
  expect(backend.calls).toEqual(["list"]);
  await act(async () => { layout.close("local", beside("t1:p2")); });
  await mounted.settle();
  expect(backend.calls).toEqual(["list", "close kept t1"]);
});

it("lets go of a page closed in every panel of its tab while the server was still asked to keep it", async () => {
  const layout = layoutInMemory();
  const calls: string[] = [];
  const opened = Promise.withResolvers<BrowserPanel>();
  const store = new BrowserPanelStore({
    list: async () => [],
    open: ({ pane_id }: OpenBrowserPanelRequest) => { calls.push(`open ${pane_id}`); return opened.promise; },
    display: async () => ({ url: "http://127.0.0.1:40001/" }),
    close: async (id: string, tabId?: string) => { calls.push(`close ${id} ${tabId}`); return null; },
  });
  layout.open("local", beside("t1:p1"), { kind: "web", url: ADDRESS }, false);
  layout.open("local", beside("t1:p2"), { kind: "web", url: ADDRESS }, false);
  await mount({ ...server(), store }, { layout, placed: true, page: PAGE });
  expect(calls).toEqual(["open t1:p1"]);
  await act(async () => {
    layout.close("local", beside("t1:p1"));
    layout.close("local", beside("t1:p2"));
  });
  await act(async () => {
    opened.resolve(own("bp_late", "t1", ADDRESS));
    await opened.promise;
  });
  expect(calls).toEqual(["open t1:p1", "close bp_late t1"]);
});

it("does not place again a page another window of this browser closed, though the server answers a list before it has heard of the close", async () => {
  const layout = layoutInMemory();
  const backend = server([own("kept", "t1")]);
  const pane = beside("t1:p1");
  const places = (panel: BrowserPanel): boolean => layout.add("local", pane, { kind: "web", url: panel.url, panelId: panel.id });
  const mounted = await mount(backend, { layout, place: places });
  expect(pages(layout, "t1:p1")).toEqual([{ kind: "web", url: "http://localhost:5173/", panelId: "kept" }]);
  expect(backend.calls).toEqual(["list"]);

  await act(async () => { layout.otherWindowCloses("t1:p1"); });
  await mounted.settle();
  expect(backend.calls).toEqual(["list", "list"]);
  expect(backend.store.list().map((panel) => panel.id)).toEqual([]);
  expect(layout.of("local", pane)).toBeNull();
  expect(mounted.opened).toEqual([]);

  backend.kept.length = 0;
  await act(async () => { await backend.store.refresh(); });
  backend.kept.push(own("again", "t1"));
  await act(async () => { await backend.store.refresh(); });
  await mounted.settle();
  expect(pages(layout, "t1:p1")).toEqual([{ kind: "web", url: "http://localhost:5173/", panelId: "again" }]);
});

it("closes a popup of the page another window of this browser closed, at once", async () => {
  const layout = layoutInMemory();
  const backend = server();
  const narrow = await mount(backend, { layout, page: "http://127.0.0.1:5173/", docked: false });
  // a wide window of this browser shows the same panel in its layout
  await act(async () => { layout.add("local", beside("t1:p1"), { kind: "web", url: "http://localhost:5173/", panelId: narrow.panel!.held!.panelId }); });
  expect(narrow.shown).toBe("http://127.0.0.1:5173/");
  await act(async () => { layout.otherWindowCloses("t1:p1"); });
  await narrow.settle();
  expect(narrow.shown).toBeNull();
  expect(narrow.closed).toEqual([true]);
});

it("reads nothing again for a file another window closed, nor for a page while it only watches or its connection is down", async () => {
  const layout = layoutInMemory();
  const pane = beside("t1:p1");
  const kept = { kind: "web" as const, url: "http://localhost:5173/", panelId: "kept" };
  const live = server([own("kept", "t1")]);
  const mounted = await mount(live, { layout, place: () => true });
  await act(async () => { layout.open("local", pane, { kind: "file", path: "a.md" }, false); });
  await act(async () => { layout.otherWindowCloses("t1:p1"); });
  await mounted.settle();
  expect(live.calls).toEqual(["list"]);
  await page!.close();

  const watching = server([own("kept", "t1")]);
  await mount(watching, { layout, watching: true });
  await act(async () => { layout.add("local", pane, kept); });
  await act(async () => { layout.otherWindowCloses("t1:p1"); });
  expect(watching.calls).toEqual([]);
  await page!.close();

  const away = server([own("kept", "t1")]);
  const offline = await mount(away, { layout, live: false });
  await act(async () => { layout.add("local", pane, kept); });
  await act(async () => { layout.otherWindowCloses("t1:p1"); });
  await offline.settle();
  expect(away.calls).toEqual([]);
});

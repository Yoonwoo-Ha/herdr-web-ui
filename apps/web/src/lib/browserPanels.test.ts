import { describe, expect, it } from "bun:test";
import { ApiError } from "@ovis/sdk/host";
import type { BrowserPanel, OpenBrowserPanelRequest } from "../../../../packages/protocol/browser-panel.ts";
import { BrowserPanelStore, panelFailure } from "./browserPanels.ts";

const panel = (id: string, tabs: string[], extra: Partial<BrowserPanel> = {}): BrowserPanel => ({
  id, machine_id: "local", url: "http://localhost:5173/", runs_in: "viewer", profile: "viewer",
  owners: tabs.map((tab_id) => ({ tab_id, pane_id: `${tab_id}:pane`, terminal_id: `${tab_id}:term` })), opened_at: 1, ...extra,
});
const refusal = (code: string, status = 400) => new ApiError("/api/browser-panels", status, "no", code);
const noRoute = () => refusal("not_found", 404);
/** the panel a tab holds that was opened last */
const front = (store: BrowserPanelStore, machineId: string, tabId: string): BrowserPanel | undefined => store.forTab(machineId, tabId).at(-1);

function server() {
  const calls: string[] = [];

  /** resolved by the next read of the list */
  let listed = Promise.withResolvers<void>();
  const lists: PromiseWithResolvers<unknown>[] = [];
  const opens: PromiseWithResolvers<BrowserPanel>[] = [];
  const closes: PromiseWithResolvers<BrowserPanel | null>[] = [];
  const store = new BrowserPanelStore({
    list: () => {
      calls.push("list");
      const asked = Promise.withResolvers<unknown>();
      lists.push(asked);
      listed.resolve();
      listed = Promise.withResolvers<void>();
      return asked.promise as Promise<BrowserPanel[]>;
    },
    open: (request: OpenBrowserPanelRequest) => { calls.push(`open ${request.machine_id} ${request.pane_id} ${request.url}`); const asked = Promise.withResolvers<BrowserPanel>(); opens.push(asked); return asked.promise; },
    display: async (id: string) => { calls.push(`display ${id}`); return { url: "http://127.0.0.1:40001/" }; },
    close: (id: string, tabId?: string) => { calls.push(`close ${id} ${tabId}`); const asked = Promise.withResolvers<BrowserPanel | null>(); closes.push(asked); return asked.promise; },
  });
  let changes = 0;
  store.subscribe(() => { changes += 1; });
  return { store, calls, lists, opens, closes, changes: () => changes, nextList: () => listed.promise };
}

describe("the server's list", () => {
  it("is read again when the server says it changed while its first read is on its way: that read may predate the change", async () => {
    const { store, calls, lists, nextList } = server();
    const read = store.refresh();
    store.changedOnServer();
    const second = nextList();
    lists[0]!.resolve([]);
    await second;
    expect(calls).toEqual(["list", "list"]);
    lists[1]!.resolve([panel("p1", ["t1"])]);
    await read;
    expect(store.list().map(({ id }) => id)).toEqual(["p1"]);
  });

  it("is read again when the server says it changed, by a window that reads it, and by none that never did", async () => {
    const { store, calls, lists } = server();
    store.changedOnServer();
    expect(calls).toEqual([]);
    let read = store.refresh();
    lists[0]!.resolve([]);
    await read;
    store.changedOnServer();
    expect(calls).toEqual(["list", "list"]);
    lists[1]!.resolve([panel("p1", ["t1"])]);
    read = store.refresh();
    await read;
    expect(store.list().map(({ id }) => id)).toEqual(["p1"]);
  });

  it("says whether the server keeps panels at all, and keeps the last list through a read that fails", async () => {
    const { store, lists } = server();
    expect(store.offered()).toBeNull();
    let read = store.refresh();
    lists[0]!.resolve([panel("p1", ["t1"])]);
    await read;
    expect(store.offered()).toBe(true);
    expect(store.list().map(({ id }) => id)).toEqual(["p1"]);

    read = store.refresh();
    lists[1]!.reject(new TypeError("Failed to fetch"));
    await read;
    expect(store.offered()).toBe(true);
    expect(store.list().map(({ id }) => id)).toEqual(["p1"]);

    read = store.refresh();
    lists[2]!.reject(noRoute());
    await read;
    expect(store.offered()).toBe(false);
    expect(store.list()).toEqual([]);
  });

  it("takes an answer that is no list for a server that keeps none", async () => {
    const { store, lists } = server();
    const read = store.refresh();
    lists[0]!.resolve(undefined);
    await read;
    expect(store.offered()).toBe(false);
    expect(store.list()).toEqual([]);
  });

  it("reads once at a time, and again rather than apply a list read before this window's own change", async () => {
    const { store, calls, lists, opens } = server();
    const read = store.refresh();
    expect(store.refresh()).toBe(read);
    const kept = store.keep("http://localhost:5173/", "local", "t1:pane", "http://localhost:5173/", () => true);
    opens[0]!.resolve(panel("p1", ["t1"]));
    await kept;
    lists[0]!.resolve([]);
    await lists[0]!.promise;
    expect(store.list().map(({ id }) => id)).toEqual(["p1"]);
    lists[1]!.resolve([panel("p1", ["t1"]), panel("p2", ["t2"])]);
    await read;
    expect(calls.filter((call) => call === "list")).toHaveLength(2);
    expect(store.list().map(({ id }) => id)).toEqual(["p1", "p2"]);
  });

  it("reads only once a close it sent was answered: a list from before the close took effect would bring the panel back", async () => {
    const { store, calls, lists, closes, nextList } = server();
    let read = store.refresh();
    lists[0]!.resolve([panel("p1", ["t1"])]);
    await read;
    store.letGo("p1", "t1");
    const asked = nextList();
    read = store.refresh();
    expect(calls).toEqual(["list", "close p1 t1"]);
    closes[0]!.resolve(null);
    await asked;
    lists[1]!.resolve([]);
    await read;
    expect(calls).toEqual(["list", "close p1 t1", "list"]);
    expect(store.forTab("local", "t1")).toEqual([]);
  });

  it("reads anew for a change another window made, and applies no read that was on its way before it", async () => {
    const { store, calls, lists, nextList } = server();
    let read = store.refresh();
    lists[0]!.resolve([panel("p1", ["t1"])]);
    await read;

    read = store.refresh();
    expect(store.readAgain()).toBe(read);
    const asked = nextList();
    lists[1]!.resolve([]);
    await asked;
    expect(store.list().map(({ id }) => id)).toEqual(["p1"]);
    lists[2]!.resolve([panel("p2", ["t1"])]);
    await read;
    expect(calls).toEqual(["list", "list", "list"]);
    expect(front(store, "local", "t1")?.id).toBe("p2");
  });

  it("finds the panels a tab holds on its own PC, the one opened last at the end", async () => {
    const { store, lists } = server();
    const read = store.refresh();
    lists[0]!.resolve([panel("new", ["t1", "t2"], { opened_at: 5, url: "http://localhost:3000/" }), panel("old", ["t1"], { opened_at: 1 }), panel("desk", ["t1"], { machine_id: "desk", opened_at: 9 })]);
    await read;
    const held = (machineId: string, tabId: string): string[] => store.forTab(machineId, tabId).map(({ id }) => id);
    expect(held("local", "t1")).toEqual(["old", "new"]);
    expect(held("local", "t2")).toEqual(["new"]);
    expect(held("desk", "t1")).toEqual(["desk"]);
    expect(held("local", "t9")).toEqual([]);
  });

  it("starts a new read for whoever hears of a list and asks for one read after it", async () => {
    const { store, calls, lists, nextList } = server();
    // as a component does that is drawn again on the store's change: a moment after the change, not within it
    let again: Promise<void> | undefined;
    const stop = store.subscribe(() => { queueMicrotask(() => { again ??= store.readAgain(); }); });
    const read = store.refresh();
    const asked = nextList();
    lists[0]!.resolve([panel("p1", ["t1"])]);
    await read;
    await asked;
    stop();
    expect(calls).toEqual(["list", "list"]);
    lists[1]!.resolve([]);
    await again;
    expect(store.list()).toEqual([]);
  });

  it("counts the lists it took: not one read while this window changed something, nor one that failed", async () => {
    const { store, lists, nextList } = server();
    expect(store.reads()).toBe(0);
    let read = store.refresh();
    lists[0]!.resolve([panel("p1", ["t1"])]);
    await read;
    expect(store.reads()).toBe(1);

    read = store.refresh();
    void store.readAgain();
    const again = nextList();
    lists[1]!.resolve([panel("p1", ["t1"])]);
    await again;
    expect(store.reads()).toBe(1);
    lists[2]!.reject(new TypeError("Failed to fetch"));
    await read;
    expect(store.reads()).toBe(1);
  });
});

describe("keeping the shown page as its tab's panel", () => {
  it("asks once for a page and a pane, and shows the panel under the tab the server put it in", async () => {
    const { store, calls, opens } = server();
    const page = "http://127.0.0.1:5173/";
    const first = store.keep(page, "local", "t1:pane", "http://localhost:5173/", () => true);
    expect(store.keep(page, "local", "t1:pane", "http://localhost:5173/", () => true)).toBe(first);
    opens[0]!.resolve(panel("p1", ["t0", "t1"]));
    await first;
    expect(calls).toEqual(["open local t1:pane http://localhost:5173/"]);
    expect(store.shownAs(page)).toEqual({ page, machineId: "local", panelId: "p1", tabId: "t1" });
    expect(store.shownAs("http://127.0.0.1:3000/")).toBeNull();
    expect(store.offered()).toBe(true);
    expect(front(store, "local", "t1")?.id).toBe("p1");
  });

  it("lets the tab go again when the page was closed while the server was asked", async () => {
    const { store, calls, opens, closes } = server();
    const kept = store.keep("http://127.0.0.1:5173/", "local", "t1:pane", "http://localhost:5173/", () => false);
    opens[0]!.resolve(panel("p1", ["t1"]));
    await kept;
    expect(store.shown()).toBeNull();
    expect(store.list()).toEqual([]);
    expect(calls).toEqual(["open local t1:pane http://localhost:5173/", "close p1 t1"]);
    closes[0]!.resolve(null);
  });

  it("rejects with the server's refusal, and learns from a missing route that the server keeps no panels", async () => {
    const { store, opens } = server();
    const refused = store.keep("pc:desk:http://localhost:5173/", "desk", "t1:pane", "http://localhost:5173/", () => true);
    opens[0]!.reject(refusal("browser_pc_unsupported", 501));
    expect(panelFailure(await refused.catch((error: unknown) => error))).toBe("browser_pc_unsupported");
    expect(store.offered()).toBeNull();

    const missing = store.keep("pc:desk:http://localhost:5173/", "desk", "t1:pane", "http://localhost:5173/", () => true);
    opens[1]!.reject(noRoute());
    expect(panelFailure(await missing.catch((error: unknown) => error))).toBe("unoffered");
    expect(store.offered()).toBe(false);
    expect(store.shown()).toBeNull();
  });
});

describe("letting go", () => {
  async function shown() {
    const made = server();
    const page = "http://127.0.0.1:5173/";
    const kept = made.store.keep(page, "local", "t1:pane", "http://localhost:5173/", () => true);
    made.opens[0]!.resolve(panel("p1", ["t1", "t2"]));
    await kept;
    made.calls.length = 0;
    return { ...made, page };
  }

  it("takes the tab off the panel at once, before the server answered", async () => {
    const { store, calls, closes, page } = await shown();
    store.letGoShown("http://127.0.0.1:9999/");
    expect(calls).toEqual([]);
    store.letGoShown(page);
    expect(store.shown()).toBeNull();
    expect(store.forTab("local", "t1")).toEqual([]);
    expect(front(store, "local", "t2")?.owners.map((owner) => owner.tab_id)).toEqual(["t2"]);
    expect(calls).toEqual(["close p1 t1"]);
    closes[0]!.resolve(panel("p1", ["t2"]));
  });

  it("reads the list again when the server could not be told, and not when the panel was closed already", async () => {
    const { store, calls, closes, lists } = await shown();
    // the store heard each refusal first: its handler was there before this one
    store.letGo("p1", "t1");
    closes[0]!.reject(refusal("browser_panel_closed", 404));
    await closes[0]!.promise.catch(() => undefined);
    expect(calls).toEqual(["close p1 t1"]);

    store.letGo("p1", "t2");
    closes[1]!.reject(new TypeError("Failed to fetch"));
    await closes[1]!.promise.catch(() => undefined);
    expect(calls).toEqual(["close p1 t1", "close p1 t2", "list"]);
    lists[0]!.resolve([panel("p1", ["t2"])]);
    await store.refresh();
    expect(front(store, "local", "t2")?.id).toBe("p1");
  });

  it("forgets what the window shows without telling the server", async () => {
    const { store, calls, changes } = await shown();
    const before = changes();
    store.forget();
    store.forget();
    expect(store.shown()).toBeNull();
    expect(front(store, "local", "t1")?.id).toBe("p1");
    expect(calls).toEqual([]);
    expect(changes()).toBe(before + 1);
  });
});

describe("a page placed in a pane's own panel", () => {
  const PAGE = "http://127.0.0.1:5173/";
  const ADDRESS = "http://localhost:5173/";

  it("is kept for its pane's tab and answered with, and is not what the window shows", async () => {
    const { store, calls, opens, changes } = server();
    const kept = store.keep(PAGE, "local", "t1:pane", ADDRESS, () => true, true);
    const before = changes();
    opens[0]!.resolve(panel("p1", ["t1"]));
    const held = await kept;
    expect(held).toEqual({ page: PAGE, machineId: "local", panelId: "p1", tabId: "t1" });
    expect(store.shown()).toBeNull();
    expect(store.keeps(held!)).toBe(true);
    expect(changes()).toBe(before + 1);
    expect(calls).toEqual(["open local t1:pane http://localhost:5173/"]);
  });

  it("is let go of again once the server answers, where it is no longer wanted for the tab the server kept it for", async () => {
    const { store, calls, opens, closes } = server();
    const asked: string[] = [];
    const kept = store.keep(PAGE, "local", "t1:pane", ADDRESS, (tabId) => { asked.push(tabId); return false; }, true);
    opens[0]!.resolve(panel("p1", ["t0", "t1"]));
    expect(await kept).toBeNull();
    expect(asked).toEqual(["t1"]);
    expect(calls).toEqual(["open local t1:pane http://localhost:5173/", "close p1 t1"]);
    expect(store.forTab("local", "t1")).toEqual([]);
    expect(front(store, "local", "t0")?.id).toBe("p1");
    closes[0]!.resolve(panel("p1", ["t0"]));

    const again = store.keep(PAGE, "local", "t1:pane", ADDRESS, () => true, true);
    opens[1]!.resolve(panel("p2", ["t1"]));
    expect(await again).toMatchObject({ panelId: "p2", tabId: "t1" });
  });
});

describe("a page another window of this browser closed", () => {
  const PAGE = "http://127.0.0.1:5173/";
  const ADDRESS = "http://localhost:5173/";
  async function listed(...panels: BrowserPanel[]) {
    const made = server();
    const read = made.store.refresh();
    made.lists[0]!.resolve(panels);
    await read;
    made.calls.length = 0;
    return made;
  }
  const closedElsewhere = (store: BrowserPanelStore): void => store.endedElsewhere("p1", "t1");

  it("is its tab's no longer at once, and stays so through a list the server answers before it heard of the close", async () => {
    const { store, calls, lists } = await listed(panel("p1", ["t1", "t2"]));
    closedElsewhere(store);
    expect(store.forTab("local", "t1")).toEqual([]);
    expect(front(store, "local", "t2")?.id).toBe("p1");
    expect(store.keeps({ panelId: "p1", tabId: "t1" })).toBe(false);
    expect(calls).toEqual([]);

    const read = store.readAgain();
    lists[1]!.resolve([panel("p1", ["t1", "t2"])]);
    await read;
    expect(store.forTab("local", "t1")).toEqual([]);
    expect(front(store, "local", "t2")?.id).toBe("p1");
  });

  it("is its tab's again where a later list shows the tab holding it anew: the close was heard, and the page was opened again", async () => {
    const { store, lists } = await listed(panel("p1", ["t1"]));
    closedElsewhere(store);
    let read = store.readAgain();
    lists[1]!.resolve([]);
    await read;
    read = store.refresh();
    lists[2]!.resolve([panel("p1", ["t1"])]);
    await read;
    expect(front(store, "local", "t1")?.id).toBe("p1");
  });

  it("does not hide another panel of that page the tab has come to hold meanwhile", async () => {
    const { store, lists } = await listed(panel("p1", ["t1"]));
    closedElsewhere(store);
    const read = store.readAgain();
    lists[1]!.resolve([panel("p9", ["t1"])]);
    await read;
    expect(front(store, "local", "t1")?.id).toBe("p9");
  });

  it("stays closed through an open answered meanwhile: only a list the server answers says the close was heard", async () => {
    const { store, lists, opens } = await listed(panel("p1", ["t1"]));
    closedElsewhere(store);
    const other = store.keep("http://127.0.0.1:3000/", "local", "t1:pane", "http://localhost:3000/", () => true, true);
    opens[0]!.resolve(panel("p2", ["t1"], { url: "http://localhost:3000/" }));
    await other;
    const read = store.refresh();
    lists[1]!.resolve([panel("p1", ["t1"]), panel("p2", ["t1"], { url: "http://localhost:3000/" })]);
    await read;
    expect(store.forTab("local", "t1").map(({ id }) => id)).toEqual(["p2"]);
  });

  it("is kept again by this window's own asking, from which on a list that shows it is believed", async () => {
    const { store, lists, opens } = await listed(panel("p1", ["t1"]));
    closedElsewhere(store);
    const kept = store.keep(PAGE, "local", "t1:pane", ADDRESS, () => true, true);
    opens[0]!.resolve(panel("p1", ["t1"]));
    const held = await kept;
    expect(store.keeps(held!)).toBe(true);
    const read = store.refresh();
    lists[1]!.resolve([panel("p1", ["t1"])]);
    await read;
    expect(store.keeps(held!)).toBe(true);
  });

  it("is its tab's again once the layout shows the page anew: the list is then taken as the server answers it", async () => {
    const { store, lists } = await listed(panel("p1", ["t1"]));
    closedElsewhere(store);
    store.reopened("p1", "t1");
    const read = store.readAgain();
    lists[1]!.resolve([panel("p1", ["t1"])]);
    await read;
    expect(store.keeps({ panelId: "p1", tabId: "t1" })).toBe(true);
  });

  it("stays out of what the server answers another tab's keep of the same page with", async () => {
    const { store, opens } = await listed(panel("p1", ["t1"]));
    closedElsewhere(store);
    const kept = store.keep(PAGE, "local", "t2:pane", ADDRESS, () => true, true);
    opens[0]!.resolve(panel("p1", ["t1", "t2"]));
    await kept;
    expect(store.forTab("local", "t1")).toEqual([]);
    expect(front(store, "local", "t2")?.id).toBe("p1");
  });
});

describe("panelFailure", () => {
  it("is the server's code where the panel has words for it, and says which request went unanswered or unoffered", () => {
    for (const code of ["browser_wrong_pc", "browser_panel_closed", "browser_pc_unsupported", "browser_relay_unsupported", "browser_viewer_elsewhere", "browser_forward_failed",
      "browser_panels_full", "browser_profile_not_shared", "pane_not_found", "machine_not_found", "machine_offline", "owner_only", "read_only"]) {
      expect(panelFailure(refusal(code))).toBe(code as ReturnType<typeof panelFailure>);
    }
    expect(panelFailure(noRoute())).toBe("unoffered");
    expect(panelFailure(refusal("internal_error", 500))).toBe("unanswered");
    expect(panelFailure(new ApiError("/api/browser-panels", 502, "Bad Gateway", null))).toBe("unanswered");
    expect(panelFailure(new TypeError("Failed to fetch"))).toBe("unanswered");
  });
});

import { afterEach, describe, expect, it, jest, spyOn } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_PANELS_PER_PC, type BrowserPanel } from "../../../../packages/protocol/browser-panel.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { BROWSER_PANELS_FILE, BrowserPanels, PLACE_MS, ROSTER_LAG_MS, type PanelRefusal } from "./browser-panels.ts";
import { pane, roster } from "./roster.test-helpers.ts";

const pc = (id: string, kind: Machine["kind"], snapshot: SessionSnapshot | null, state: Machine["state"] = "connected"): Machine =>
  ({ id, name: id, kind, enabled: true, state, error: null, snapshot });

function registry(stateDir: string, machines: Machine[], now = () => 1_000): BrowserPanels {
  let ids = 0;
  return new BrowserPanels({ stateDir, machines: () => machines, now, newId: () => `panel-${String(++ids).padStart(4, "0")}` });
}

async function refused(run: Promise<unknown> | (() => unknown), code: PanelRefusal): Promise<void> {
  const failure = await Promise.resolve().then(typeof run === "function" ? run : () => run).then(() => null, (error: unknown) => error);
  expect(failure).toMatchObject({ code });
}

const here = () => [pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a"), pane("w1:p2", "w1:t2", "term-b")]))];

let silenced: { mockRestore(): void } | undefined;
afterEach(() => { silenced?.mockRestore(); silenced = undefined; });

describe("opening a panel", () => {
  it("states the PC, the profile and the tab that holds it", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/app" });
    expect(panel).toEqual({
      id: "panel-0001", machine_id: "local", url: "http://localhost:5173/app", runs_in: "viewer", profile: "viewer",
      owners: [{ tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a" }], opened_at: 1_000,
    });
    expect(panels.list()).toEqual([panel]);
    expect(panels.get(panel.id)).toEqual(panel);
  }));

  it("is one panel for one page, held by each tab that opened it", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    const first = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    const second = await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:5173" });
    const again = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    expect(second.id).toBe(first.id);
    expect(again.owners.map((owner) => owner.tab_id).sort()).toEqual(["w1:t1", "w1:t2"]);
    expect(panels.list()).toHaveLength(1);
    expect((await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/other" })).id).not.toBe(first.id);
  }));

  it("opens any site on this PC, drawn by the agent's browser in its own profile", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    for (const url of ["https://example.com/", "http://192.168.1.20:3000/", "http://desk:3000/"]) {
      expect(await panels.open({ machineId: "local", paneId: "w1:p1", url })).toMatchObject({ machine_id: "local", url, runs_in: "pc", profile: "agent" });
    }
    await refused(panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/", profile: "viewer" }), "browser_profile_not_shared");
    await refused(panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/", profile: "agent" }), "browser_profile_not_shared");
    expect(panels.list()).toHaveLength(3);
  }));

  it("knows the page an agent opened last, as long as the tab it was put into holds it and that agent is there", () => withTempDir("ovis-panels-", async (dir) => {
    let now = 1_000, machines = here();
    const panels = new BrowserPanels({ stateDir: dir, machines: () => machines, now: () => now++ });
    const open = (paneId: string, url: string, agentPane?: string) => panels.open({ machineId: "local", paneId, url, agentPane });
    await open("w1:p1", "http://localhost:3000/");
    expect(panels.openedByAgent("w1:p1")).toBeUndefined();
    await open("w1:p1", "http://localhost:5173/", "w1:p1");
    const opened = panels.openedByAgent("w1:p1");
    expect(opened?.url).toBe("http://localhost:5173/");
    await open("w1:p1", "http://localhost:3000/");
    expect(panels.openedByAgent("w1:p1")).toEqual(opened);
    // the same page once more is news again
    await open("w1:p1", "http://localhost:5173/", "w1:p1");
    expect(panels.openedByAgent("w1:p1")!.at).toBeGreaterThan(opened!.at);
    // put beside another pane, it is still that of who asked
    const site = await open("w1:p2", "https://example.com/", "w1:p1");
    expect(panels.openedByAgent("w1:p1")?.url).toBe("https://example.com/");
    expect(panels.openedByAgent("w1:p2")).toBeUndefined();
    // another tab that has the same page does not keep the line
    await open("w1:p1", "https://example.com/");
    panels.close(site.id, "w1:t2");
    expect(panels.get(site.id).owners).toHaveLength(1);
    expect(panels.openedByAgent("w1:p1")).toBeUndefined();
    await open("w1:p1", "https://example.com/", "w1:p1");
    expect(panels.openedByAgent("w1:p1")?.url).toBe("https://example.com/");
    // another agent in that pane, or another terminal by its id, did not open it
    machines = [pc("local", "local", roster([{ ...pane("w1:p1", "w1:t1", "term-a"), agent: "codex" }]))];
    expect(panels.openedByAgent("w1:p1")).toBeUndefined();
    machines = [pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-c")]))];
    expect(panels.openedByAgent("w1:p1")).toBeUndefined();
  }));

  it("opens another one for whom a second agent has the page of that address, and finds that one again", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here()), open = async (paneId: string) => (await panels.open({ machineId: "local", paneId, url: "https://example.com/", agentPane: paneId })).id, first = await open("w1:p1");
    let drives: string | undefined = "term-a";
    panels.pages = { drivenFrom: (id) => id === first ? drives : undefined, unusedFor: () => 0 };
    const second = await open("w1:p2");
    expect(second).not.toBe(first);
    expect([await open("w1:p1"), await open("w1:p2")]).toEqual([first, second]);
    // also once nobody has the first any more
    drives = undefined;
    expect([await open("w1:p2"), panels.list()]).toEqual([second, [panels.get(first), panels.get(second)]]);
  }));

  it("refuses an address that is no web page", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    for (const url of ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "data:text/html,x", "http://user:pw@example.com/"]) {
      await refused(panels.open({ machineId: "local", paneId: "w1:p1", url }), "browser_not_web");
    }
    expect(panels.list()).toEqual([]);
  }));

  it("keeps where an agent placed the page beside its pane, over a restart", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    const placed = await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:5173/", placement: "pane" });
    expect(placed.owners).toEqual([
      { tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a" },
      { tab_id: "w1:t2", pane_id: "w1:p2", terminal_id: "term-b", placement: "pane" },
    ]);
    expect(registry(dir, here()).list()).toEqual([placed]);
  }));

  it("tells its listeners each time a page is opened or closed, and not for an open that changes nothing", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    let told = 0;
    const stop = panels.subscribe(() => { told += 1; });
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/" });
    expect(told).toBe(1);
    await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/" });
    expect(told).toBe(1);
    panels.close(panel.id);
    expect(told).toBe(2);
    stop();
    await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/" });
    expect(told).toBe(2);
  }));

  it("refuses a PC it cannot show a page of, a pane that is closed and a profile that is not shared", () => withTempDir("ovis-panels-", async (dir) => {
    const machines = [...here(), pc("phone-relay", "relay", roster([pane("w1:p1", "w1:t1", "r")])), pc("other", "address", roster([pane("w1:p1", "w1:t1", "o")])),
      pc("core", "hc", roster([pane("w1:p1", "w1:t1", "h")]))];
    const panels = registry(dir, machines);
    const page = "http://localhost:5173/";
    await refused(panels.open({ machineId: "gone", paneId: "w1:p1", url: page }), "machine_not_found");
    for (const machineId of ["phone-relay", "other", "core"]) await refused(panels.open({ machineId, paneId: "w1:p1", url: page }), "browser_pc_unsupported");
    await refused(panels.open({ machineId: "local", paneId: "w9:p9", url: page }), "pane_not_found");
    await refused(panels.open({ machineId: "local", paneId: "w1:p1", url: page, profile: "default" }), "browser_profile_not_shared");
    expect(panels.list()).toEqual([]);
    expect(existsSync(join(dir, BROWSER_PANELS_FILE))).toBe(false);
  }));

  it("finds a pane this PC's kept roster does not show yet by reading the roster again", () => withTempDir("ovis-panels-", async (dir) => {
    const stale = [pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a")]))];
    const panels = new BrowserPanels({
      stateDir: dir, machines: () => stale,
      localSnapshot: async () => roster([pane("w1:p1", "w1:t1", "term-a"), pane("w1:p7", "w1:t4", "term-new")]),
    });
    try {
      expect((await panels.open({ machineId: "local", paneId: "w1:p7", url: "http://localhost:5173/" })).owners).toEqual([{ tab_id: "w1:t4", pane_id: "w1:p7", terminal_id: "term-new" }]);
    } finally { panels.stop(); }
  }));

  it("keeps no more panels for one PC than its limit, whichever tabs hold them", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    const past = 3000 + MAX_PANELS_PER_PC;
    for (let port = 3000; port < past; port++) await panels.open({ machineId: "local", paneId: "w1:p1", url: `http://localhost:${port}/` });
    await refused(panels.open({ machineId: "local", paneId: "w1:p1", url: `http://localhost:${past}/` }), "browser_panels_full");
    expect((await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:3000/" })).owners).toHaveLength(2);
  }));

  it("lets one more have the place of the one that nobody has used for the longest time, ten minutes after it was asked for at the earliest", () => withTempDir("ovis-panels-", async (dir) => {
    let now = 0;
    const panels = registry(dir, here(), () => now);
    const open = async (n: number, agentPane = "w1:p1") => (await panels.open({ machineId: "local", paneId: "w1:p1", url: `https://example.com/${n}`, agentPane })).id;
    const unused = new Map<string, number>();
    panels.pages = { drivenFrom: () => undefined, unusedFor: (id) => unused.get(id) ?? Infinity };
    for (let n = 1; n <= MAX_PANELS_PER_PC; n++, now += 1_000) await open(n);
    await refused(open(9), "browser_panels_full");
    // the first is asked for once more, and then another one by the same agent; the second is in use, and the third was used after the fourth was asked for
    now = PLACE_MS - 1;
    await open(1, "w1:p2");
    await open(5, "w1:p2");
    unused.set("panel-0002", 0).set("panel-0003", PLACE_MS);
    now = PLACE_MS + 60_000;
    await open(9);
    await open(10);
    expect(panels.list().map(({ url }) => url.at(-1))).toEqual(["1", "2", "3", "5", "7", "8", "9", "0"]);
    // a restart finds them as they are
    expect(registry(dir, here()).list()).toEqual(panels.list());
  }));

  it("counts a page that no list names yet among them, until it is given up; its panel comes in its place", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    const open = (port: number, id?: string) => panels.open({ machineId: "local", paneId: "w1:p1", url: `http://localhost:${port}/`, id });
    const [first, second] = [panels.reserve(), panels.reserve()];
    expect(panels.list()).toEqual([]);
    for (let n = 2; n < MAX_PANELS_PER_PC; n++) await open(3000 + n);
    await refused(open(4000), "browser_panels_full");
    await refused(() => panels.reserve(), "browser_panels_full");
    expect((await open(4000, first)).id).toBe(first);
    await refused(open(4001), "browser_panels_full");
    panels.release(second);
    await open(4001);
    expect(panels.list()).toHaveLength(MAX_PANELS_PER_PC);
  }));
});

describe("where a window frames the page", () => {
  it("is the page's own address on this PC", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/app?x=1" });
    expect(panels.display(panel.id, { relay: false })).toEqual({ url: "http://localhost:5173/app?x=1" });
  }));

  it("refuses a window on the relay, which cannot reach it", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    await refused(() => panels.display(panel.id, { relay: true }), "browser_relay_unsupported");
  }));
});

describe("closing a panel", () => {
  it("lets go for one tab, and is gone once the last tab lets go", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:5173/" });

    expect(panels.close(panel.id, "w1:t9")?.owners).toHaveLength(2);
    expect(panels.close(panel.id, "w1:t1")?.owners).toEqual([{ tab_id: "w1:t2", pane_id: "w1:p2", terminal_id: "term-b" }]);
    expect(panels.close(panel.id, "w1:t2")).toBeNull();
    expect(panels.list()).toEqual([]);
  }));

  it("refuses a panel that is closed", () => withTempDir("ovis-panels-", async (dir) => {
    const panels = registry(dir, here());
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    panels.close(panel.id);
    await refused(() => panels.get(panel.id), "browser_panel_closed");
    await refused(() => panels.display(panel.id, { relay: false }), "browser_panel_closed");
    await refused(() => panels.close(panel.id), "browser_panel_closed");
    await refused(() => panels.get("never-opened"), "browser_panel_closed");
  }));
});

describe("a panel and its tab", () => {
  it("inherits an agent-opened panel when the split tab that showed it goes", () => withTempDir("ovis-panels-", async (dir) => {
    const machines = here();
    machines[0] = pc("local", "local", roster([{ ...pane("w1:p1", "w1:t1", "term-a"), agent: "claude" }, pane("w1:p2", "w1:t2", "term-b")]));
    const panels = registry(dir, machines);
    const panel = await panels.open({ machineId: "local", paneId: "w1:p2", url: "https://example.com/", placement: "pane", agentPane: "w1:p1" });
    expect(panel.owners).toEqual([{ tab_id: "w1:t2", pane_id: "w1:p2", terminal_id: "term-b", placement: "pane" }]);
    machines[0] = pc("local", "local", roster([{ ...pane("w1:p1", "w1:t1", "term-a"), agent: "claude" }]));
    panels.observe(machines);
    expect(panels.get(panel.id).owners).toEqual([{ tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a", placement: "pane" }]);
    expect(panels.openedByAgent("w1:p1")?.url).toBe("https://example.com/");
  }));

  it("keeps an opener record for each placement while one agent opens another page", () => withTempDir("ovis-panels-", async (dir) => {
    const machines = [pc("local", "local", roster([
      { ...pane("w1:p1", "w1:t1", "term-a"), agent: "claude" },
      pane("w1:p2", "w1:t2", "term-b"), pane("w1:p3", "w1:t3", "term-c"),
    ]))];
    const panels = registry(dir, machines);
    const first = await panels.open({ machineId: "local", paneId: "w1:p2", url: "https://example.com/", placement: "pane", agentPane: "w1:p1" });
    const second = await panels.open({ machineId: "local", paneId: "w1:p3", url: "https://example.com/", placement: "pane", agentPane: "w1:p1" });
    expect(first.id).toBe(second.id);
    machines[0] = pc("local", "local", roster([{ ...pane("w1:p1", "w1:t1", "term-a"), agent: "claude" }]));
    panels.observe(machines);
    expect(panels.get(first.id).owners).toEqual([{ tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a", placement: "pane" }]);
  }));

  it("records an opener that only the current roster shows", () => withTempDir("ovis-panels-", async (dir) => {
    const opener = { ...pane("w1:p1", "w1:t1", "term-a"), agent: "claude" };
    const placement = pane("w1:p2", "w1:t2", "term-b");
    const machines = [pc("local", "local", roster([placement]))];
    const current = roster([opener, placement]);
    const panels = new BrowserPanels({ stateDir: dir, machines: () => machines, localSnapshot: async () => current });
    const panel = await panels.open({ machineId: "local", paneId: "w1:p2", url: "https://example.com/", placement: "pane", agentPane: "w1:p1" });
    machines[0] = pc("local", "local", current);
    machines[0] = pc("local", "local", roster([opener]));
    panels.observe(machines);
    expect(panels.get(panel.id).owners).toEqual([{ tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a", placement: "pane" }]);
  }));

  it("inherits a no-terminal opener only within the same herdr lifetime", () => withTempDir("ovis-panels-", async (dir) => {
    const bare = (id: string, tab: string, agent?: string): HerdrPane => {
      const { terminal_id: _terminal, ...rest } = pane(id, tab, "synthetic");
      return { ...rest, ...(agent === undefined ? {} : { agent }) } as unknown as HerdrPane;
    };
    const machines = [pc("local", "local", roster([bare("w1:p1", "w1:t1", "claude"), bare("w1:p2", "w1:t2")], "life-1"))];
    const panels = registry(dir, machines);
    const panel = await panels.open({ machineId: "local", paneId: "w1:p2", url: "https://example.com/", placement: "pane", agentPane: "w1:p1" });
    machines[0] = pc("local", "local", roster([bare("w1:p1", "w1:t1", "claude")], "life-1"));
    panels.observe(machines);
    expect(panels.get(panel.id).owners[0]?.pane_id).toBe("w1:p1");
    machines[0] = pc("local", "local", roster([bare("w1:p1", "w1:t1", "codex")], "life-2"));
    panels.observe(machines);
    await refused(() => panels.get(panel.id), "browser_panel_closed");
  }));

  it("goes with the tab, follows a pane herdr moved, and stays while its PC proves nothing", () => withTempDir("ovis-panels-", async (dir) => {
    const machines = here();
    const panels = registry(dir, machines);
    const kept = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    const moved = await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:3000/" });

    machines[0] = pc("local", "local", null, "error");
    panels.observe(machines);
    expect(panels.list()).toEqual([kept, moved]);

    machines[0] = pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a"), pane("w2:p5", "w2:t3", "term-b")]));
    panels.observe(machines);
    expect(panels.get(kept.id).owners).toEqual(kept.owners);
    expect(panels.get(moved.id).owners).toEqual([{ tab_id: "w2:t3", pane_id: "w2:p5", terminal_id: "term-b" }]);

    machines[0] = pc("local", "local", roster([pane("w2:p5", "w2:t3", "term-b")]));
    panels.observe(machines);
    await refused(() => panels.get(kept.id), "browser_panel_closed");
    expect(panels.list().map((panel) => panel.id)).toEqual([moved.id]);
  }));

  it("saved for another PC, stays while no list has shown that PC yet, and goes once a list drops it", () => withTempDir("ovis-panels-", async (dir) => {
    const kept: BrowserPanel = { id: "panel-0001", machine_id: "desk", url: "http://localhost:5173/", runs_in: "viewer", profile: "viewer", owners: [{ tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "desk-a" }], opened_at: 1_000 };
    writeFileSync(join(dir, BROWSER_PANELS_FILE), JSON.stringify({ v: 1, panels: [kept] }));
    const machines = here();
    const panels = registry(dir, machines);
    panels.observe(machines);
    expect(panels.list()).toEqual([kept]);
    machines.push(pc("desk", "address", roster([pane("w1:p1", "w1:t1", "desk-a")])));
    panels.observe(machines);
    expect(panels.list()).toEqual([kept]);
    machines.pop();
    panels.observe(machines);
    expect(panels.list()).toEqual([]);
  }));

  it("is gone once herdr was replaced and gave its IDs out again", () => withTempDir("ovis-panels-", async (dir) => {
    const machines = here();
    const panels = registry(dir, machines);
    await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    machines[0] = pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a")], "life-2"));
    panels.observe(machines);
    expect(panels.list()).toEqual([]);
  }));

  it("is not taken from a tab just made by a roster read before the tab was there", () => withTempDir("ovis-panels-", async (dir) => {
    const before = [pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a")]))];
    const made = roster([pane("w1:p1", "w1:t1", "term-a"), pane("w1:p7", "w1:t4", "term-new")]);
    const panels = new BrowserPanels({ stateDir: dir, machines: () => before, localSnapshot: async () => made });
    try {
      const panel = await panels.open({ machineId: "local", paneId: "w1:p7", url: "http://localhost:5173/" });
      panels.observe(before);
      expect(panels.list()).toEqual([panel]);
      // once a roster has shown the tab, the next one without it says it is gone
      panels.observe([pc("local", "local", made)]);
      panels.observe(before);
      expect(panels.list()).toEqual([]);
    } finally { panels.stop(); }
  }));

  it("lets a tab no roster ever showed go once the kept roster has had its time, though no roster changes", () => withTempDir("ovis-panels-", async (dir) => {
    jest.useFakeTimers();
    try {
      const before = [pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a")]))];
      let now = 1_000;
      const panels = new BrowserPanels({
        stateDir: dir, machines: () => before, now: () => now,
        localSnapshot: async () => roster([pane("w1:p1", "w1:t1", "term-a"), pane("w1:p7", "w1:t4", "term-new")]),
      });
      const panel = await panels.open({ machineId: "local", paneId: "w1:p7", url: "http://localhost:5173/" });
      now += ROSTER_LAG_MS - 1;
      jest.advanceTimersByTime(ROSTER_LAG_MS - 1);
      expect(panels.list()).toEqual([panel]);
      now += 1;
      jest.advanceTimersByTime(1);
      expect(panels.list()).toEqual([]);
    } finally { jest.useRealTimers(); }
  }));
});

describe("browser-panels.json", () => {
  it("brings the panels back after a restart", () => withTempDir("ovis-panels-", async (dir) => {
    const before = registry(dir, here());
    const first = await before.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    const second = await before.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:3000/" });
    const closed = await before.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:9999/" });
    before.close(closed.id);

    const after = registry(dir, here());
    expect(after.list()).toEqual([first, second]);
    // what it was opened under is kept too: the same panes under another herdr are not its owners
    after.observe([pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a"), pane("w1:p2", "w1:t2", "term-b")], "life-2"))]);
    expect(after.list()).toEqual([]);
  }));

  it("is version 2 only while it holds a site or a placement, which a reader of version 1 would drop, and reads both", () => withTempDir("ovis-panels-", async (dir) => {
    const path = join(dir, BROWSER_PANELS_FILE);
    const panels = registry(dir, here());
    const page = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    expect(JSON.parse(readFileSync(path, "utf8")).v).toBe(1);
    const site = await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/" });
    expect(JSON.parse(readFileSync(path, "utf8")).v).toBe(2);
    expect(registry(dir, here()).list()).toEqual([page, site]);
    panels.close(site.id);
    expect(JSON.parse(readFileSync(path, "utf8")).v).toBe(1);
    await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:5173/", placement: "pane" });
    expect(JSON.parse(readFileSync(path, "utf8")).v).toBe(2);
    expect(registry(dir, here()).list()[0]!.owners.map((owner) => owner.placement)).toEqual([undefined, "pane"]);
  }));

  it("starts empty over a damaged file and keeps it beside the next one written", () => withTempDir("ovis-panels-", async (dir) => {
    silenced = spyOn(console, "error").mockImplementation(() => {});
    const path = join(dir, BROWSER_PANELS_FILE);
    for (const damaged of ["{", JSON.stringify({ panels: [] }), JSON.stringify({ v: 1, panels: [{ id: "x" }] })]) {
      writeFileSync(path, damaged);
      const panels = registry(dir, here());
      expect(panels.list()).toEqual([]);
      expect(readFileSync(path, "utf8")).toBe(damaged);
      await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
      expect(readFileSync(`${path}.bad`, "utf8")).toBe(damaged);
      expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({ v: 1, panels: [{ url: "http://localhost:5173/" }] });
    }
  }));

  it("writes what a failed save left unwritten when the same page is opened again", () => withTempDir("ovis-panels-", async (dir) => {
    silenced = spyOn(console, "warn").mockImplementation(() => {});
    const path = join(dir, BROWSER_PANELS_FILE);
    const panels = registry(dir, here());
    // a folder where the file goes: nothing can be written over it
    mkdirSync(path);
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    rmdirSync(path);
    expect(existsSync(path)).toBe(false);
    expect(await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" })).toEqual(panel);
    expect(registry(dir, here()).list()).toEqual([panel]);
  }));

  it("never writes over a file a newer Ovis wrote", () => withTempDir("ovis-panels-", async (dir) => {
    silenced = spyOn(console, "error").mockImplementation(() => {});
    const path = join(dir, BROWSER_PANELS_FILE);
    const newer = JSON.stringify({ v: 3, panels: [{ id: "panel-9999", runs_in: "pc" }] });
    writeFileSync(path, newer);
    const panels = registry(dir, here());
    expect(panels.list()).toEqual([]);
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    expect(panels.list()).toEqual([panel]);
    panels.close(panel.id);
    expect(readFileSync(path, "utf8")).toBe(newer);
    expect(existsSync(`${path}.bad`)).toBe(false);
  }));
});

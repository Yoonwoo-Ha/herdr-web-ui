import { afterEach, describe, expect, it, jest, spyOn } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MAX_PANELS_PER_PC } from "../../../../packages/protocol/browser-panel.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { MachineForwardError } from "../machines/port-forward.ts";
import { BROWSER_PANELS_FILE, BrowserPanels, ROSTER_LAG_MS, type PanelRefusal, type PanelViewer } from "./browser-panels.ts";
import { pane, roster, sshPc } from "./ssh-pc.test-helpers.ts";

const pc = (id: string, kind: Machine["kind"], snapshot: SessionSnapshot | null, state: Machine["state"] = "connected"): Machine =>
  ({ id, name: id, kind, enabled: true, state, error: null, snapshot });

const HERE: PanelViewer = { here: true, relay: false, owner: true };
const never = new AbortController().signal;

function registry(stateDir: string, machines: Machine[]) {
  const forwards = new Map<string, number>();
  const opened: string[] = [];
  const ended: string[] = [];
  let next = 40_000;
  let ids = 0;
  const panels = new BrowserPanels({
    stateDir, machines: () => machines, now: () => 1_000, newId: () => `panel-${String(++ids).padStart(4, "0")}`,
    forward: async (id, port) => {
      const key = `${id}:${port}`;
      if (!forwards.has(key)) { forwards.set(key, ++next); opened.push(key); }
      return forwards.get(key)!;
    },
    release: async (id, port) => { if (forwards.delete(`${id}:${port}`)) ended.push(`${id}:${port}`); },
  });
  return { panels, forwards, opened, ended };
}

async function refused(run: Promise<unknown> | (() => unknown), code: PanelRefusal): Promise<void> {
  const failure = await Promise.resolve().then(typeof run === "function" ? run : () => run).then(() => null, (error: unknown) => error);
  expect(failure).toMatchObject({ code });
}

const here = () => [pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a"), pane("w1:p2", "w1:t2", "term-b")]))];
const withDesk = () => [...here(), pc("desk", "ssh", roster([pane("w1:p1", "w1:t1", "desk-a"), pane("w1:p2", "w1:t2", "desk-b")], "desk-life"))];

let silenced: { mockRestore(): void } | undefined;
afterEach(() => { silenced?.mockRestore(); silenced = undefined; });

describe("opening a panel", () => {
  it("states the PC, the profile and the tab that holds it", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels } = registry(dir, here());
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/app" });
    expect(panel).toEqual({
      id: "panel-0001", machine_id: "local", url: "http://localhost:5173/app", runs_in: "viewer", profile: "viewer",
      owners: [{ tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a" }], opened_at: 1_000,
    });
    expect(panels.list()).toEqual([panel]);
    expect(panels.get(panel.id)).toEqual(panel);
  }));

  it("is one panel for one page, held by each tab that opened it", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels } = registry(dir, here());
    const first = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    const second = await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:5173" });
    const again = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    expect(second.id).toBe(first.id);
    expect(again.owners.map((owner) => owner.tab_id).sort()).toEqual(["w1:t1", "w1:t2"]);
    expect(panels.list()).toHaveLength(1);
    expect((await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/other" })).id).not.toBe(first.id);
  }));

  it("opens any site on this PC, drawn by the agent's browser in its own profile", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels } = registry(dir, here());
    for (const url of ["https://example.com/", "http://192.168.1.20:3000/", "http://desk:3000/"]) {
      expect(await panels.open({ machineId: "local", paneId: "w1:p1", url })).toMatchObject({ machine_id: "local", url, runs_in: "pc", profile: "agent" });
    }
    await refused(panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/", profile: "viewer" }), "browser_profile_not_shared");
    await refused(panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/", profile: "agent" }), "browser_profile_not_shared");
    expect(panels.list()).toHaveLength(3);
  }));

  it("refuses an address that is no web page, and a site for an SSH PC, which has no agent browser", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels } = registry(dir, withDesk());
    for (const machineId of ["local", "desk"]) {
      for (const url of ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "data:text/html,x", "http://user:pw@example.com/"]) {
        await refused(panels.open({ machineId, paneId: "w1:p1", url }), "browser_not_web");
      }
    }
    for (const url of ["http://192.168.1.20:3000/", "https://example.com/", "http://desk:3000/"]) {
      await refused(panels.open({ machineId: "desk", paneId: "w1:p1", url }), "browser_wrong_pc");
    }
    expect(panels.list()).toEqual([]);
  }));

  it("keeps where an agent placed the page beside its pane, over a restart", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels } = registry(dir, here());
    await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    const placed = await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:5173/", placement: "pane" });
    expect(placed.owners).toEqual([
      { tab_id: "w1:t1", pane_id: "w1:p1", terminal_id: "term-a" },
      { tab_id: "w1:t2", pane_id: "w1:p2", terminal_id: "term-b", placement: "pane" },
    ]);
    expect(registry(dir, here()).panels.list()).toEqual([placed]);
  }));

  it("tells its listeners each time a page is opened or closed, and not for an open that changes nothing", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels } = registry(dir, here());
    let told = 0;
    const stop = panels.subscribe(() => { told += 1; });
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/" });
    expect(told).toBe(1);
    await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/" });
    expect(told).toBe(1);
    await panels.close(panel.id);
    expect(told).toBe(2);
    stop();
    await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/" });
    expect(told).toBe(2);
  }));

  it("refuses a PC it cannot show a page of, a pane that is closed and a profile that is not shared", () => withTempDir("ovis-panels-", async (dir) => {
    const machines = [...withDesk(), pc("phone-relay", "relay", roster([pane("w1:p1", "w1:t1", "r")])), pc("other", "address", roster([pane("w1:p1", "w1:t1", "o")])),
      pc("core", "hc", roster([pane("w1:p1", "w1:t1", "h")])), pc("off", "ssh", roster([pane("w1:p1", "w1:t1", "x")]), "reconnecting")];
    const { panels } = registry(dir, machines);
    const page = "http://localhost:5173/";
    await refused(panels.open({ machineId: "gone", paneId: "w1:p1", url: page }), "machine_not_found");
    for (const machineId of ["phone-relay", "other", "core"]) await refused(panels.open({ machineId, paneId: "w1:p1", url: page }), "browser_pc_unsupported");
    await refused(panels.open({ machineId: "off", paneId: "w1:p1", url: page }), "machine_offline");
    await refused(panels.open({ machineId: "local", paneId: "w9:p9", url: page }), "pane_not_found");
    await refused(panels.open({ machineId: "desk", paneId: "w9:p9", url: page }), "pane_not_found");
    await refused(panels.open({ machineId: "local", paneId: "w1:p1", url: page, profile: "default" }), "browser_profile_not_shared");
    expect(panels.list()).toEqual([]);
    expect(existsSync(join(dir, BROWSER_PANELS_FILE))).toBe(false);
  }));

  it("finds a pane this PC's kept roster does not show yet by reading the roster again", () => withTempDir("ovis-panels-", async (dir) => {
    const stale = [pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a")]))];
    const panels = new BrowserPanels({
      stateDir: dir, machines: () => stale, forward: async () => 0, release: async () => {},
      localSnapshot: async () => roster([pane("w1:p1", "w1:t1", "term-a"), pane("w1:p7", "w1:t4", "term-new")]),
    });
    try {
      expect((await panels.open({ machineId: "local", paneId: "w1:p7", url: "http://localhost:5173/" })).owners).toEqual([{ tab_id: "w1:t4", pane_id: "w1:p7", terminal_id: "term-new" }]);
    } finally { panels.stop(); }
  }));

  it("keeps no more panels for one PC than its limit, whichever tabs hold them", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels } = registry(dir, withDesk());
    const past = 3000 + MAX_PANELS_PER_PC;
    for (let port = 3000; port < past; port++) await panels.open({ machineId: "local", paneId: "w1:p1", url: `http://localhost:${port}/` });
    await refused(panels.open({ machineId: "local", paneId: "w1:p1", url: `http://localhost:${past}/` }), "browser_panels_full");
    expect((await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:3000/" })).owners).toHaveLength(2);
    expect((await panels.open({ machineId: "desk", paneId: "w1:p1", url: `http://localhost:${past}/` })).machine_id).toBe("desk");
  }));
});

describe("where a window frames the page", () => {
  it("is the page's own address on this PC, and needs no forward", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels, opened } = registry(dir, here());
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/app?x=1" });
    expect(await panels.display(panel.id, { here: false, relay: false, owner: false }, never)).toEqual({ url: "http://localhost:5173/app?x=1" });
    expect(opened).toEqual([]);
  }));

  it("is a port forwarded to the SSH PC, opened once for every panel on that port", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels, opened } = registry(dir, withDesk());
    const app = await panels.open({ machineId: "desk", paneId: "w1:p1", url: "https://localhost:8443/app/?tab=2#log" });
    const docs = await panels.open({ machineId: "desk", paneId: "w1:p2", url: "https://localhost:8443/docs" });
    expect(await panels.display(app.id, HERE, never)).toEqual({ url: "https://127.0.0.1:40001/app/?tab=2#log" });
    expect(await panels.display(docs.id, HERE, never)).toEqual({ url: "https://127.0.0.1:40001/docs" });
    expect(opened).toEqual(["desk:8443"]);
  }));

  it("refuses a window that cannot reach it, before any port is opened", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels, opened } = registry(dir, withDesk());
    const local = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    const remote = await panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    await refused(panels.display(local.id, { here: false, relay: true, owner: true }, never), "browser_relay_unsupported");
    await refused(panels.display(remote.id, { here: false, relay: true, owner: true }, never), "browser_relay_unsupported");
    await refused(panels.display(remote.id, { here: false, relay: false, owner: true }, never), "browser_viewer_elsewhere");
    await refused(panels.display(remote.id, { here: true, relay: false, owner: false }, never), "owner_only");
    expect(opened).toEqual([]);
  }));

  it("says why a forward did not open", () => withTempDir("ovis-panels-", async (dir) => {
    let failure: MachineForwardError["code"] = "forward_failed";
    const panels = new BrowserPanels({ stateDir: dir, machines: withDesk, forward: async () => { throw new MachineForwardError(failure, "x"); }, release: async () => {} });
    const panel = await panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    for (const [code, answered] of [["forward_failed", "browser_forward_failed"], ["forward_busy", "browser_forward_failed"], ["machine_offline", "machine_offline"],
      ["machine_not_found", "machine_not_found"], ["forward_not_ssh", "browser_pc_unsupported"], ["forward_full", "browser_panels_full"]] as const) {
      failure = code;
      await refused(panels.display(panel.id, HERE, never), answered);
    }
    failure = "forward_cancelled";
    expect(await panels.display(panel.id, HERE, never).catch((error: unknown) => error)).toBeInstanceOf(MachineForwardError);
  }));

  it("ends the port again when the panel was closed while it was being opened", () => withTempDir("ovis-panels-", async (dir) => {
    const opening = Promise.withResolvers<number>();
    const released: number[] = [];
    const panels = new BrowserPanels({ stateDir: dir, machines: withDesk, forward: () => opening.promise, release: async (_id, port) => { released.push(port); } });
    const panel = await panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    const asked = panels.display(panel.id, HERE, never);
    expect(await panels.close(panel.id)).toBeNull();
    opening.resolve(40_001);
    await refused(asked, "browser_panel_closed");
    expect(released).toEqual([5173, 5173]);
  }));
});

describe("closing a panel", () => {
  it("lets go for one tab, and is gone with its forward once the last tab lets go", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels, forwards, ended } = registry(dir, withDesk());
    const panel = await panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    await panels.open({ machineId: "desk", paneId: "w1:p2", url: "http://localhost:5173/" });
    await panels.display(panel.id, HERE, never);

    expect((await panels.close(panel.id, "w1:t9"))?.owners).toHaveLength(2);
    expect((await panels.close(panel.id, "w1:t1"))?.owners).toEqual([{ tab_id: "w1:t2", pane_id: "w1:p2", terminal_id: "desk-b" }]);
    expect(ended).toEqual([]);
    expect(forwards.size).toBe(1);

    expect(await panels.close(panel.id, "w1:t2")).toBeNull();
    expect(ended).toEqual(["desk:5173"]);
    expect(forwards.size).toBe(0);
    expect(panels.list()).toEqual([]);
  }));

  it("keeps the forward another panel still shows", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels, ended } = registry(dir, withDesk());
    const app = await panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/app" });
    const docs = await panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/docs" });
    await panels.display(app.id, HERE, never);
    expect(await panels.close(app.id)).toBeNull();
    expect(ended).toEqual([]);
    expect(await panels.close(docs.id)).toBeNull();
    expect(ended).toEqual(["desk:5173"]);
  }));

  it("refuses a panel that is closed", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels } = registry(dir, here());
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    await panels.close(panel.id);
    await refused(() => panels.get(panel.id), "browser_panel_closed");
    await refused(panels.display(panel.id, HERE, never), "browser_panel_closed");
    await refused(panels.close(panel.id), "browser_panel_closed");
    await refused(() => panels.get("never-opened"), "browser_panel_closed");
  }));

  it("leaves no forward after ten opens and closes", () => withTempDir("ovis-panels-", async (dir) => {
    const { panels, forwards, opened, ended } = registry(dir, withDesk());
    for (let round = 0; round < 10; round++) {
      const panel = await panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
      await panels.display(panel.id, HERE, never);
      expect(await panels.close(panel.id, "w1:t1")).toBeNull();
    }
    expect(opened).toHaveLength(10);
    expect(ended).toHaveLength(10);
    expect(forwards.size).toBe(0);
    expect(panels.list()).toEqual([]);
  }));
});

describe("a panel and its tab", () => {
  it("goes with the tab, follows a pane herdr moved, and stays while its PC proves nothing", () => withTempDir("ovis-panels-", async (dir) => {
    const machines = withDesk();
    const { panels, ended } = registry(dir, machines);
    const kept = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    const moved = await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:3000/" });
    const remote = await panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    await panels.display(remote.id, HERE, never);

    machines[0] = pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a"), pane("w2:p5", "w2:t3", "term-b")]));
    machines[1] = pc("desk", "ssh", null, "reconnecting");
    panels.observe(machines);
    expect(panels.get(kept.id).owners).toEqual(kept.owners);
    expect(panels.get(moved.id).owners).toEqual([{ tab_id: "w2:t3", pane_id: "w2:p5", terminal_id: "term-b" }]);
    expect(panels.get(remote.id).owners).toEqual(remote.owners);

    machines[0] = pc("local", "local", roster([pane("w2:p5", "w2:t3", "term-b")]));
    panels.observe(machines);
    await refused(() => panels.get(kept.id), "browser_panel_closed");
    expect(panels.list().map((panel) => panel.id)).toEqual([moved.id, remote.id]);
    expect(ended).toEqual([]);
  }));

  it("is gone, with its forward, once its tab or its PC is", () => withTempDir("ovis-panels-", async (dir) => {
    const machines = withDesk();
    const ending = Promise.withResolvers<void>();
    const ended: string[] = [];
    const panels = new BrowserPanels({
      stateDir: dir, machines: () => machines, forward: async () => 40_001,
      release: async (id, port) => { ended.push(`${id}:${port}`); if (ended.length === 2) ending.resolve(); },
    });
    const first = await panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    const second = await panels.open({ machineId: "desk", paneId: "w1:p2", url: "http://localhost:3000/" });

    machines[1] = pc("desk", "ssh", roster([pane("w1:p2", "w1:t2", "desk-b")], "desk-life"));
    panels.observe(machines);
    await refused(() => panels.get(first.id), "browser_panel_closed");
    expect(panels.get(second.id).owners).toHaveLength(1);

    machines.splice(1, 1);
    panels.observe(machines);
    await ending.promise;
    expect(panels.list()).toEqual([]);
    expect(ended).toEqual(["desk:5173", "desk:3000"]);
  }));

  it("stays while no list has shown its PC yet, as after a restart that finds that PC later, and goes once a list drops it", () => withTempDir("ovis-panels-", async (dir) => {
    const kept = await registry(dir, withDesk()).panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    const machines = here();
    const { panels } = registry(dir, machines);
    panels.observe(machines);
    expect(panels.list()).toEqual([kept]);
    machines.push(withDesk()[1]!);
    panels.observe(machines);
    expect(panels.list()).toEqual([kept]);
    machines.pop();
    panels.observe(machines);
    expect(panels.list()).toEqual([]);
  }));

  it("is gone once herdr was replaced and gave its IDs out again", () => withTempDir("ovis-panels-", async (dir) => {
    const machines = here();
    const { panels } = registry(dir, machines);
    await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    machines[0] = pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a")], "life-2"));
    panels.observe(machines);
    expect(panels.list()).toEqual([]);
  }));

  it("is not taken from a tab just made by a roster read before the tab was there", () => withTempDir("ovis-panels-", async (dir) => {
    const before = [pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a")]))];
    const made = roster([pane("w1:p1", "w1:t1", "term-a"), pane("w1:p7", "w1:t4", "term-new")]);
    const panels = new BrowserPanels({ stateDir: dir, machines: () => before, forward: async () => 0, release: async () => {}, localSnapshot: async () => made });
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
        stateDir: dir, machines: () => before, forward: async () => 0, release: async () => {}, now: () => now,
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
    const before = registry(dir, withDesk()).panels;
    const local = await before.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    const remote = await before.open({ machineId: "desk", paneId: "w1:p2", url: "http://localhost:3000/" });
    const closed = await before.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:9999/" });
    await before.close(closed.id);

    const after = registry(dir, withDesk());
    expect(after.panels.list()).toEqual([local, remote]);
    // what it was opened under is kept too: the same panes under another herdr are not its owners
    after.panels.observe([pc("local", "local", roster([pane("w1:p1", "w1:t1", "term-a")], "life-2")), withDesk()[1]!]);
    expect(after.panels.list()).toEqual([remote]);
  }));

  it("is version 2 only while it holds a site or a placement, which a reader of version 1 would drop, and reads both", () => withTempDir("ovis-panels-", async (dir) => {
    const path = join(dir, BROWSER_PANELS_FILE);
    const { panels } = registry(dir, here());
    const page = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    expect(JSON.parse(readFileSync(path, "utf8")).v).toBe(1);
    const site = await panels.open({ machineId: "local", paneId: "w1:p1", url: "https://example.com/" });
    expect(JSON.parse(readFileSync(path, "utf8")).v).toBe(2);
    expect(registry(dir, here()).panels.list()).toEqual([page, site]);
    await panels.close(site.id);
    expect(JSON.parse(readFileSync(path, "utf8")).v).toBe(1);
    await panels.open({ machineId: "local", paneId: "w1:p2", url: "http://localhost:5173/", placement: "pane" });
    expect(JSON.parse(readFileSync(path, "utf8")).v).toBe(2);
    expect(registry(dir, here()).panels.list()[0]!.owners.map((owner) => owner.placement)).toEqual([undefined, "pane"]);
  }));

  it("starts empty over a damaged file and keeps it beside the next one written", () => withTempDir("ovis-panels-", async (dir) => {
    silenced = spyOn(console, "error").mockImplementation(() => {});
    const path = join(dir, BROWSER_PANELS_FILE);
    for (const damaged of ["{", JSON.stringify({ panels: [] }), JSON.stringify({ v: 1, panels: [{ id: "x" }] })]) {
      writeFileSync(path, damaged);
      const { panels } = registry(dir, here());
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
    const { panels } = registry(dir, here());
    // a folder where the file goes: nothing can be written over it
    mkdirSync(path);
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    rmdirSync(path);
    expect(existsSync(path)).toBe(false);
    expect(await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" })).toEqual(panel);
    expect(registry(dir, here()).panels.list()).toEqual([panel]);
  }));

  it("never writes over a file a newer Ovis wrote", () => withTempDir("ovis-panels-", async (dir) => {
    silenced = spyOn(console, "error").mockImplementation(() => {});
    const path = join(dir, BROWSER_PANELS_FILE);
    const newer = JSON.stringify({ v: 3, panels: [{ id: "panel-9999", runs_in: "pc" }] });
    writeFileSync(path, newer);
    const { panels } = registry(dir, here());
    expect(panels.list()).toEqual([]);
    const panel = await panels.open({ machineId: "local", paneId: "w1:p1", url: "http://localhost:5173/" });
    expect(panels.list()).toEqual([panel]);
    await panels.close(panel.id);
    expect(readFileSync(path, "utf8")).toBe(newer);
    expect(existsSync(`${path}.bad`)).toBe(false);
  }));
});

describe("an SSH PC's forward, through the machine manager", () => {
  it("opens the forward for the page and has ended it when the last owner's close answers", () => withTempDir("ovis-panels-", async (dir) => {
    await using f = sshPc(dir);
    const panel = await f.panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/app" });
    expect(await f.panels.display(panel.id, HERE, never)).toEqual({ url: "http://127.0.0.1:30001/app" });
    expect(await f.panels.display(panel.id, HERE, never)).toEqual({ url: "http://127.0.0.1:30001/app" });
    expect(f.opened).toEqual([5173]);
    expect(await f.panels.close(panel.id, "w1:t1")).toBeNull();
    expect(f.closed).toEqual([5173]);
    expect(f.listening.size).toBe(0);
  }));

  it("has no forward listening after ten opens and closes, each on a forward of its own", () => withTempDir("ovis-panels-", async (dir) => {
    await using f = sshPc(dir);
    const shown: string[] = [];
    for (let round = 0; round < 10; round++) {
      const panel = await f.panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
      shown.push((await f.panels.display(panel.id, HERE, never)).url);
      expect(f.listening.size).toBe(1);
      expect(await f.panels.close(panel.id)).toBeNull();
      expect(f.listening.size).toBe(0);
    }
    expect(new Set(shown).size).toBe(10);
    expect(f.opened).toHaveLength(10);
    expect(f.closed).toHaveLength(10);
  }));

  it("gives a page opened again right after a close a new forward, never the one being ended", () => withTempDir("ovis-panels-", async (dir) => {
    await using f = sshPc(dir);
    const first = await f.panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    const before = await f.panels.display(first.id, HERE, never);
    const closing = f.panels.close(first.id);
    const second = await f.panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    const after = await f.panels.display(second.id, HERE, never);
    await closing;
    expect(after.url).not.toBe(before.url);
    expect(f.listening).toEqual(new Set([Number(new URL(after.url).port)]));
  }));

  it("leaves a forward a request asked for too: that one is not the panel's own", () => withTempDir("ovis-panels-", async (dir) => {
    await using f = sshPc(dir);
    const panel = await f.panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    const shown = await f.panels.display(panel.id, HERE, never);
    const asked = await f.manager.forwardWebPort("desk", 5173, "127.0.0.1", 7317, never);
    expect(asked).toBe(Number(new URL(shown.url).port));
    expect(await f.panels.close(panel.id)).toBeNull();
    expect(f.closed).toEqual([]);
    expect(f.listening).toEqual(new Set([asked]));
  }));

  it("refuses a panel past the PC's limit, and every page shown keeps its port", () => withTempDir("ovis-panels-", async (dir) => {
    await using f = sshPc(dir);
    const shown: number[] = [];
    for (let port = 3000; port < 3000 + MAX_PANELS_PER_PC; port++) {
      const panel = await f.panels.open({ machineId: "desk", paneId: "w1:p1", url: `http://localhost:${port}/` });
      shown.push(Number(new URL((await f.panels.display(panel.id, HERE, never)).url).port));
    }
    await refused(f.panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:4000/" }), "browser_panels_full");
    expect(f.closed).toEqual([]);
    expect(f.listening).toEqual(new Set(shown));
  }));

  it("makes room by ending the oldest forward a request alone asked for, and refuses a request rather than end one a panel shows", () => withTempDir("ovis-panels-", async (dir) => {
    await using f = sshPc(dir);
    const show = async (port: number): Promise<number> => {
      const panel = await f.panels.open({ machineId: "desk", paneId: "w1:p1", url: `http://localhost:${port}/` });
      return Number(new URL((await f.panels.display(panel.id, HERE, never)).url).port);
    };
    // a panel's forward is the oldest, a request's the next: the PC's forwards are then filled up by panels
    const oldest = await show(3000);
    await f.manager.forwardWebPort("desk", 9000, "127.0.0.1", 7317, never);
    for (let port = 3001; port < 3000 + MAX_PANELS_PER_PC - 1; port++) await show(port);
    expect(f.listening.size).toBe(MAX_PANELS_PER_PC);

    await show(3999);
    expect(f.closed).toEqual([9000]);
    expect(f.listening.has(oldest)).toBe(true);
    await expect(f.manager.forwardWebPort("desk", 9001, "127.0.0.1", 7317, never)).rejects.toMatchObject({ code: "forward_full" });
    expect(f.closed).toEqual([9000]);
    expect(f.listening.size).toBe(MAX_PANELS_PER_PC);
  }));

  it("forgets that a request asked for a port once that forward is gone: the next one there is the panel's own to end", () => withTempDir("ovis-panels-", async (dir) => {
    await using f = sshPc(dir);
    await f.manager.forwardWebPort("desk", 5173, "127.0.0.1", 7317, never);
    // as many more ports as the PC keeps forwarded: the first one's forward makes room for the last and is gone
    for (let port = 9000; port < 9000 + MAX_PANELS_PER_PC; port++) await f.manager.forwardWebPort("desk", port, "127.0.0.1", 7317, never);
    expect(f.closed).toEqual([5173]);

    const panel = await f.panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    const shown = Number(new URL((await f.panels.display(panel.id, HERE, never)).url).port);
    expect(await f.panels.close(panel.id)).toBeNull();
    expect(f.closed).toEqual([5173, 9000, 5173]);
    expect(f.listening.has(shown)).toBe(false);
  }));

  it("has opened and ended a forward that was still being opened when its last owner closed, by the time the close answers", () => withTempDir("ovis-panels-", async (dir) => {
    await using f = sshPc(dir);
    const opening = Promise.withResolvers<void>();
    f.holdNext(opening.promise);
    const panel = await f.panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    const asked = f.panels.display(panel.id, HERE, never);
    const answered: string[] = [];
    const closing = f.panels.close(panel.id).then((left) => { answered.push(`${f.opened.length} opened, ${f.listening.size} listening`); return left; });
    opening.resolve();
    expect(await closing).toBeNull();
    await refused(asked, "browser_panel_closed");
    expect(answered).toEqual(["1 opened, 0 listening"]);
    expect(f.closed).toEqual([5173]);
  }));

  it("counts a request that left before the port opened for nothing: the forward is the panel's own to end", () => withTempDir("ovis-panels-", async (dir) => {
    await using f = sshPc(dir);
    const opening = Promise.withResolvers<void>();
    f.holdNext(opening.promise);
    const panel = await f.panels.open({ machineId: "desk", paneId: "w1:p1", url: "http://localhost:5173/" });
    const shown = f.panels.display(panel.id, HERE, never);
    const leaving = new AbortController();
    const asked = f.manager.forwardWebPort("desk", 5173, "127.0.0.1", 7317, leaving.signal);
    leaving.abort();
    await expect(asked).rejects.toMatchObject({ code: "forward_cancelled" });
    opening.resolve();
    expect(await shown).toEqual({ url: "http://127.0.0.1:30001/" });
    expect(await f.panels.close(panel.id)).toBeNull();
    expect(f.closed).toEqual([5173]);
    expect(f.listening.size).toBe(0);
  }));
});

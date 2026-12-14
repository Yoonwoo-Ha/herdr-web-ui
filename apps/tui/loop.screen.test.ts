import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HcConnection } from "../../packages/hc/connection.ts";
import { FakeHcCore } from "../../packages/hc/core.fake.ts";
import { OVIS_LAYOUT_DOC, OVIS_LAYOUT_SCHEMA } from "../../packages/hc/layout-doc.ts";
import { WORKSPACE_NAME_LABEL } from "../../packages/hc/snapshot.ts";

import { FIRST_CLAIM_MS, NOTICE_SHOW_MS, PASTE_ABANDON_MS, PASTE_LIMIT_BYTES, RECONNECT_MOST_MS, RESIZE_SETTLE_MS } from "./model/deadlines.ts";
import { focused } from "./model/focus.ts";
import { demo } from "./testing/fixtures/demo.ts";
import { place } from "./testing/fixtures/fixture.ts";

import { Run } from "./testing/run.ts";
import { ViewStore } from "./view-store.ts";
import { megabyte, OFFLINE_CODE, oneTab, OWN_HEAP_GROWTH_BYTES, received, resetRuns, runs, settled, SOAK_MS, start, TEST_MS } from "./testing/loop.fixture.ts";

afterEach(resetRuns);

/** A screen brought to a state it can rest in: the run, and what arrives each simulated second while it rests. */
interface Resting { run: Run; each?: () => void }

/** One terminal a viewer of its own already sized past what an emulator takes (1000 columns): the screen's pane fails with `size`. */
async function failedPane(): Promise<Resting> {
  const core = oneTab(1);
  const rival = new HcConnection(() => core.transport());
  await rival.open("terminal.attach", { terminal: "t1", cols: 1200, rows: 50 }, { onData: () => {}, onClose: () => {} });
  const run = await start({ core });
  await run.advance(1_000);
  expect(run.loop.panes.view("t1")?.state).toMatchObject({ kind: "Failed", code: "size" });
  // it never showed a picture: its grid is its rectangle, never the refused size
  expect(run.loop.report().grids.filter((grid) => grid.cols > 1_000)).toEqual([]);
  return { run };
}

/** Every state the screen can rest in, each brought about through the screen's own inputs or the core. */
const RESTING: [state: string, enter: () => Promise<Resting>][] = [
  ["a plain tab", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    return { run };
  }],
  ["a zoomed tab with bytes owed behind its zoom", async () => {
    const run = await start({ core: oneTab(2, true) });
    await run.live();
    run.core.program("t2").output(megabyte("covered!\r\n"));
    await run.advance(1_000);
    expect(run.loop.panes.view("t2")?.owed).toBeGreaterThan(0);
    return { run };
  }],
  ["a hidden tab's panes with output arriving", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    return { run, each: () => { for (const terminal of ["t3", "t4"]) run.core.program(terminal).output("hidden\r\n"); } };
  }],
  ["an overlay open", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    run.loop.dispatch({ type: "action", action: "help", at: run.clock.current });
    expect(run.loop.model().overlays.map((overlay) => overlay.kind)).toEqual(["help"]);
    return { run };
  }],
  ["the lock on", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    run.loop.dispatch({ type: "action", action: "lock", at: run.clock.current });
    expect(run.loop.model().locked).toBe(true);
    return { run };
  }],
  ["a pane waiting for its lost terminal's new shell", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    run.core.lose("t1");
    await run.advance(1_000);
    expect(run.loop.panes.view("t1")?.state).toEqual({ kind: "Waiting", why: "lost" });
    return { run };
  }],
  ["a pane failed", failedPane],
  ["a refused paste abandoned", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    run.type(`\x1b[200~${"a".repeat(PASTE_LIMIT_BYTES + 10)}`);
    await run.advance(PASTE_ABANDON_MS + 1);
    expect(run.loop.report().actions).toContain("paste_reset");
    return { run };
  }],
  ["after a notice expired", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    run.loop.dispatch({ type: "notice", code: "test_notice", at: run.clock.current });
    await run.advance(NOTICE_SHOW_MS + 1);
    expect(run.loop.model().notices).toEqual([]);
    return { run };
  }],
  ["an armed prefix", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.keys("ctrl+b");
    expect(run.loop.model().armed).toBe(true);
    return { run };
  }],
  ["navigate mode", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.keys("ctrl+b,w");
    expect(run.loop.model().mode.name).toBe("navigate");
    return { run };
  }],
  ["navigate mode in a zoomed tab, the zoom moved after the focus", async () => {
    const run = await start({ core: oneTab(3, true) });
    await run.live();
    await run.keys("ctrl+b,w,l");
    await run.live();
    expect([run.loop.model().mode.name, run.loop.model().world.workspaces[0]?.tabs[0]?.zoomed]).toEqual(["navigate", "t2"]);
    return { run };
  }],
  ["navigate mode after refusing the second of two zoom moves", async () => {
    const run = await start({ core: oneTab(3, true) });
    await run.live();
    await run.keys("ctrl+b,w");
    run.type("ll");
    await run.settle();
    await run.live();
    expect([run.loop.model().mode.name, run.loop.model().focus.panes["t"], run.loop.model().world.workspaces[0]?.tabs[0]?.zoomed])
      .toEqual(["navigate", "t2", "t2"]);
    return { run };
  }],
  ["navigate mode after a zoom conflict notice expires", async () => {
    const run = await start({ core: oneTab(3, true) });
    await run.live();
    await run.keys("ctrl+b,w");
    run.core.conflictNext(2);
    await run.keys("l");
    expect(run.loop.model().notices.map(({ code }) => code)).toEqual(["layout_conflict"]);
    await run.advance(NOTICE_SHOW_MS + 1);
    expect([run.loop.model().mode.name, run.loop.model().focus.panes["t"], run.loop.model().notices])
      .toEqual(["navigate", "t1", []]);
    return { run };
  }],
  ["the picker open with a query typed", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.keys("ctrl+b,g,o");
    expect(run.loop.model().overlays.map((overlay) => overlay.kind)).toEqual(["goto"]);
    return { run };
  }],
  ["resize mode", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.keys("ctrl+b,r");
    expect(run.loop.model().mode.name).toBe("resize");
    return { run };
  }],
  ["copy mode", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.keys("ctrl+b,[");
    expect(run.loop.model().mode.name).toBe("copy");
    return { run };
  }],
  ...([
    ["copy character selection", "v,l"],
    ["copy line selection", "V"],
    ["copy search prompt", "/,echo"],
    ["copy search result", "/,echo,enter"],
    ["copy search without a match", "/,not-in-the-fixture,enter"],
    ["copy hints choosing a label", "f"],
  ] as const).map(([name, keys]): [string, () => Promise<Resting>] => [name, async () => {
    const run = await start({ fixture: demo });
    await run.live();
    run.core.program("t1").output("\r\nhttps://example.org/a\r");
    await run.advance(16);
    await run.keys(`ctrl+b,[,${keys}`);
    expect(run.loop.model().mode.name).toBe("copy");
    return { run };
  }]),
  ["the sidebar collapsed", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.keys("ctrl+b,b");
    expect(run.loop.model().sidebarCollapsed).toBe(true);
    return { run };
  }],
  ["a selection dropped by its copy", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    await run.keys("press@29:2,drag@32:2,release@32:2");
    expect(run.host.output()).toContain(`\x1b]52;c;${Buffer.from("echo").toString("base64")}\x1b\\`);
    return { run };
  }],
  ["a pane scrolled back with the wheel", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    run.core.program("t1").output(Array.from({ length: 60 }, (_, n) => `row-${n}`).join("\r\n"));
    await run.advance(20);
    await run.keys("wheelup@40:20");
    // t1's grid has 37 rows: its screen shows the rows three above its newest
    const history = run.loop.panes.view("t1")?.emulator?.history();
    expect(history?.ok && history.value.total - 37 - history.value.viewportTop).toBe(3);
    return { run };
  }],
  ["a divider drag ended", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    await run.keys("press@72:10,drag@61:10,release@61:10");
    await run.advance(20);
    expect(run.loop.report().actions).toContain("divider:done");
    return { run };
  }],
  ["the close-workspace dialog open", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    await run.keys("ctrl+b,D");
    expect(run.loop.report().mode.overlays).toEqual(["confirm"]);
    return { run };
  }],
  ["a rename field open", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    await run.keys("ctrl+b,T,x");
    expect(run.loop.report().mode.overlays).toEqual(["text"]);
    return { run };
  }],
  ["after a split, the new pane focused", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    await run.keys("ctrl+b,v");
    await run.live();
    const state = run.loop.model();
    expect([run.loop.panes.views().map((view) => view.terminal).sort(), state.focus.panes[state.focus.tabs[state.focus.workspace!]!]]).toEqual([["t1", "t2", "t5"], "t5"]);
    return { run };
  }],
  ["after a layout write that changed nothing", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    await run.keys("ctrl+b,H");
    await run.advance(20);
    expect(run.loop.model().notices.map((notice) => [notice.code, notice.calm])).toEqual([["layout_unchanged", true]]);
    return { run };
  }],
  ["the narrow layout, the other pane of the tab focused", async () => {
    const run = await start({ fixture: demo, cols: 45, rows: 30 });
    await run.live();
    await run.advance(1);
    run.loop.dispatch({ type: "select", target: { kind: "pane", id: "t2" }, at: run.clock.current });
    await run.live();
    expect(run.loop.panes.views().map((view) => view.terminal).sort()).toEqual(["t1", "t2"]);
    return { run };
  }],
  ["the switcher open on a narrow screen", async () => {
    const run = await start({ fixture: demo, cols: 45, rows: 30 });
    await run.live();
    await run.advance(1);
    await run.keys("ctrl+b,enter,down,down");
    expect(run.loop.report().mode.overlays).toEqual(["switcher"]);
    return { run };
  }],


  ["a pane looked at, its finished turn marked seen", async () => {
    const run = await start({ core: oneTab(2) });
    await run.live();
    await run.advance(1);
    run.type("\x1b[I");
    run.core.reportStatus("t1", { state: "working", app: "claude" });
    run.core.reportStatus("t1", { state: "idle", app: "claude" });
    await run.advance(20);
    // the look began at turn 0, which had no label yet, then turn 1 ended in front of the person: each write marks its own turn
    expect(run.core.calls().filter((call) => call.method === "terminal.label").map((call) => call.params["labels"])).toEqual([{ "herdr.seen": "0" }, { "herdr.seen": "1" }]);
    return { run };
  }],
  ["a view kept by an earlier run restored", async () => {
    const folder = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "loop-view-"));
    const core = new FakeHcCore();
    demo.build(core);
    const first = await start({ core, views: new ViewStore(folder) });
    await first.live();
    await first.advance(1);
    await first.keys("ctrl+b,n");
    await first.close();
    runs.splice(runs.indexOf(first), 1);
    const run = await start({ core, views: new ViewStore(folder) });
    await run.live();
    rmSync(folder, { recursive: true, force: true });
    expect(run.loop.panes.views().map((view) => view.terminal)).toEqual(["t3"]);
    return { run };
  }],
];

describe("nothing in, nothing out, in every state the screen rests in", () => {
  for (const [state, enter] of RESTING) {
    it(`nothing in, nothing out: ${state}`, async () => {
      const { run, each } = await enter();
      // past the last deadline any of these states names: the notice (5 s), the paste (3 s), a reattach, a paint's quiet
      await run.advance(NOTICE_SHOW_MS + 1_000);
      const passes = run.loop.report().passes;
      const written = run.host.bytes().length;
      for (let second = 0; second < 10; second++) {
        each?.();
        await run.advance(1_000);
      }
      expect([state, run.loop.report().passes - passes, run.host.bytes().length - written, run.loop.report().due, run.clock.maxArmed])
        .toEqual([state, 0, 0, ["link:silence"], 1]);
    }, TEST_MS);
  }

  it("nothing in, nothing out: with the core's line gone, only the link's retry wakes the screen, and nothing is written", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.cutLine();
    await run.advance(30_000);
    expect(run.loop.panes.views().map((view) => view.state)).toEqual([{ kind: "Waiting", why: "offline" }, { kind: "Waiting", why: "offline" }]);
    const passes = run.loop.report().passes;
    const written = run.host.bytes().length;
    await run.advance(10 * RECONNECT_MOST_MS);
    expect(run.host.bytes().length - written).toBe(0);
    expect(run.loop.report().due).toEqual(["link:reconnect"]);
    // a retry changes the link's state twice (Connecting, then Offline again): at most a pass each, writing nothing
    expect(run.loop.report().passes - passes).toBeLessThanOrEqual(2 * 10);
  }, TEST_MS);
});

describe("the sidebar's branch row", () => {
  it("a branch switched in a pane shows at the next key into it, or at a focus change, with no change in the core", async () => {
    const root = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "branch-row-"));
    try {
      const repo = join(root, "repo");
      mkdirSync(join(repo, ".git"), { recursive: true });
      const checkout = (branch: string) => writeFileSync(join(repo, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
      checkout("main");
      const core = new FakeHcCore();
      place(core, { space: "w-code", spaceName: "code", tab: "t-code", tabName: "code", pane: "CODE", cwd: repo }, "CODE-READY\r\n");
      place(core, { space: "w-docs", spaceName: "docs", tab: "t-docs", tabName: "docs", pane: "DOCS" }, "DOCS-READY\r\n");
      const run = await start({ core, cols: 120, rows: 40 });
      await run.live();
      const branchRow = () => run.grid()[3]!.slice(0, 25).trim();
      expect(branchRow()).toBe("main");
      // a first key: the screen marks the pane seen (a label, which the core echoes): that change is over before the checkout
      run.type("a");
      await run.advance(20);
      // a checkout typed in the pane: the core hears nothing of it; the next key into the pane reads git's files again
      checkout("other");
      const before = core.calls().length;
      run.type("x");
      await run.advance(20);
      expect(core.calls().slice(before).filter((call) => call.method.startsWith("terminal.")).map((call) => call.method)).toEqual([]);
      expect(branchRow()).toBe("other");
      // the same from a focus change: the other workspace comes to the front
      checkout("third");
      run.type("\x02w\x1b[B\r");
      await run.advance(20);
      expect(run.loop.model().focus.workspace).toBe("w-docs");
      expect(branchRow()).toBe("third");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, TEST_MS);
});

describe("the screen's own layout, as herdr's", () => {
  it("an empty core gets a first workspace in the folder the screen was started from, named after it, once a line, as herdr's server opens one", async () => {
    const run = await start({ core: new FakeHcCore(), cwd: "/work/project", home: "/home/user" });
    await run.advance(50);
    const made = run.core.calls().filter((call) => call.method === "terminal.run");
    expect(made.length).toBe(1);
    expect(made[0]!.params["cwd"]).toBe("/work/project");
    // no name of its own: the workspace is named after its folder, as any new workspace is
    expect((made[0]!.params["labels"] as Record<string, string>)[WORKSPACE_NAME_LABEL]).toBeUndefined();
    await run.advance(200);
    expect(run.loop.model().world.workspaces.map((workspace) => workspace.name)).toEqual(["project"]);
    expect(run.core.calls().filter((call) => call.method === "terminal.run").length).toBe(1);
  }, TEST_MS);

  it("started from the home, or from no folder, the first workspace is named ~, as herdr's server names the one it opens in its home", async () => {
    for (const where of [{ cwd: "/home/user", home: "/home/user" }, {}]) {
      const run = await start({ core: new FakeHcCore(), ...where });
      await run.advance(50);
      const made = run.core.calls().filter((call) => call.method === "terminal.run");
      expect({ where, made: made.map((call) => [call.params["cwd"], (call.params["labels"] as Record<string, string>)[WORKSPACE_NAME_LABEL]]) })
        .toEqual({ where, made: [["cwd" in where ? where.cwd : undefined, "~"]] });
      await run.advance(200);
      expect(run.loop.model().world.workspaces.map((workspace) => workspace.name)).toEqual(["~"]);
    }
  }, TEST_MS);

  it("a folder the core refuses gives the first workspace to the core's own folder, named ~, once, with a calm notice naming it", async () => {
    const core = new FakeHcCore();
    core.refuseFolder("/work/gone");
    const run = await start({ core, cwd: "/work/gone", home: "/home/user" });
    await run.advance(250);
    const made = core.calls().filter((call) => call.method === "terminal.run").map((call) => [call.params["cwd"], (call.params["labels"] as Record<string, string>)[WORKSPACE_NAME_LABEL]]);
    expect(made).toEqual([["/work/gone", undefined], [undefined, "~"]]);
    expect(run.loop.model().world.workspaces.map((workspace) => workspace.name)).toEqual(["~"]);
    expect(run.loop.model().notices.map(({ code, data, calm }) => [code, data, calm])).toEqual([["first_folder_unusable", { folder: "/work/gone" }, true]]);
    const claims = core.calls().filter((call) => call.method === "doc.set").map((call) => Object.keys((call.params["value"] ?? {}) as object).includes("first_workspace"));
    expect([claims.includes(true), claims.at(-1)]).toEqual([true, false]);
  }, TEST_MS);

  it("on a new line to a core emptied meanwhile, a folder removed since gives way to the core's own folder the same way", async () => {
    const core = new FakeHcCore();
    const run = await start({ core, cwd: "/work/p", home: "/home/user" });
    await run.advance(250);
    expect(run.loop.model().world.workspaces.map((workspace) => workspace.name)).toEqual(["p"]);
    core.remove("t1");
    core.refuseFolder("/work/p");
    core.restart();
    for (let turn = 0; turn < 20 && run.loop.model().world.workspaces.map((workspace) => workspace.name).join() !== "~"; turn++) await run.advance(250);
    const made = core.calls().filter((call) => call.method === "terminal.run").map((call) => [call.params["cwd"], (call.params["labels"] as Record<string, string>)[WORKSPACE_NAME_LABEL]]);
    expect(made).toEqual([["/work/p", undefined], ["/work/p", undefined], [undefined, "~"]]);
    expect(run.loop.model().world.workspaces.map((workspace) => workspace.name)).toEqual(["~"]);
    expect(run.loop.model().notices.map(({ code, data }) => [code, data])).toContainEqual(["first_folder_unusable", { folder: "/work/p" }]);
  }, TEST_MS);

  it("two screens from a folder the core refuses still open one first workspace between them", async () => {
    const core = new FakeHcCore();
    core.refuseFolder("/work/gone");
    const [a, b] = await Promise.all([start({ core, cwd: "/work/gone" }), start({ core, cwd: "/work/gone" })]);
    for (let turn = 0; turn < 10; turn++) {
      await a.advance(50);
      await b.advance(50);
    }
    const made = core.calls().filter((call) => call.method === "terminal.run").map((call) => call.params["cwd"]);
    expect(made).toEqual(["/work/gone", undefined]);
    for (const run of [a, b]) expect(run.loop.model().world.workspaces.map((workspace) => workspace.name)).toEqual(["~"]);
  }, TEST_MS);

  it("two screens that find the core empty at once open one first workspace between them: the layout document's claim decides which", async () => {
    const core = new FakeHcCore();
    const [a, b] = await Promise.all([start({ core, cwd: "/work/a" }), start({ core, cwd: "/work/b" })]);
    for (let turn = 0; turn < 10; turn++) {
      await a.advance(50);
      await b.advance(50);
    }
    const made = core.calls().filter((call) => call.method === "terminal.run");
    expect(made.length).toBe(1);
    // the one that won the claim opened it in its own folder; both show that one workspace
    const name = String(made[0]!.params["cwd"]).slice("/work/".length);
    expect(["a", "b"]).toContain(name);
    for (const run of [a, b]) expect(run.loop.model().world.workspaces.map((workspace) => workspace.name)).toEqual([name]);
    // the claim that decided it is gone again: the document holds what every reader knows
    const claims = core.calls().filter((call) => call.method === "doc.set").map((call) => Object.keys((call.params["value"] ?? {}) as object).includes("first_workspace"));
    expect([claims.includes(true), claims.at(-1)]).toEqual([true, false]);
  }, TEST_MS);

  const names = (run: Run) => run.loop.model().world.workspaces.map((workspace) => workspace.name);
  /** the folder of each shell started, null for one started in no folder (toEqual takes an undefined item at the end for none) */
  const started = (core: FakeHcCore) => core.calls().filter((call) => call.method === "terminal.run").map((call) => call.params["cwd"] ?? null);
  const claimIn = (core: FakeHcCore) => (core.docs.get(OVIS_LAYOUT_DOC)?.value as Record<string, unknown> | undefined)?.["first_workspace"];
  type LinkCall = Run["loop"]["link"]["call"];
  /**
   * A screen whose core was emptied after its first workspace and whose line was restarted: the new line opens a first
   * workspace again. `gate` is given each call of that line with the way to make it. Answers once `reached` says so.
   */
  async function emptiedAgain(cwd: string, gate: (method: string, params: Record<string, unknown>, forward: () => ReturnType<LinkCall>) => ReturnType<LinkCall>, reached: () => boolean): Promise<Run> {
    const run = await start({ core: new FakeHcCore(), cwd, home: "/home/user" });
    await run.advance(250);
    expect(names(run)).toEqual([cwd.slice(cwd.lastIndexOf("/") + 1)]);
    const call = run.loop.link.call.bind(run.loop.link);
    run.loop.link.call = ((method, params, timeout) => gate(method, { ...params }, () => call(method, params, timeout))) as LinkCall;
    run.core.remove("t1");
    run.core.restart();
    for (let turn = 0; turn < 40 && !reached(); turn++) await run.advance(250);
    expect(reached()).toBe(true);
    return run;
  }

  it("the first workspace's opening is a layout write: an overlay's key read meanwhile is refused once, and text read meanwhile is for the pane it makes", async () => {
    const answer = Promise.withResolvers<void>();
    let pending = false;
    const run = await emptiedAgain("/work/place", async (method, _params, forward) => {
      if (method === "terminal.run" && !pending) {
        pending = true;
        await answer.promise;
      }
      return forward();
    }, () => pending);
    try {
      expect(run.loop.model().world.workspaces).toEqual([]);
      run.type("abc\x02g");
      await run.settle();
      const told = () => run.loop.model().notices.map(({ code, data }) => [code, data["action"] ?? data["reason"]]);
      expect([run.loop.report().mode.overlays, told(), received(run)]).toEqual([[], [["layout_busy", "goto"]], {}]);
      // asked again, it says no more
      run.type("\x02g");
      await run.settle();
      expect([run.loop.report().mode.overlays, told()]).toEqual([[], [["layout_busy", "goto"]]]);
      answer.resolve();
      await settled(run);
      // what was typed went to the new pane and nowhere else: the pane, still painting its first picture at the frame that
      // ends the hold, refuses it, and that is said (main's rule for input read before a pane's picture)
      expect([run.loop.report().mode.overlays, names(run), focused(run.loop.model().world, run.loop.model().focus).pane?.id]).toEqual([[], ["place"], "t2"]);
      expect([told(), received(run)]).toEqual([[["layout_busy", "goto"], ["input_refused", "painting"]], {}]);
      await run.live();
      run.type("z\x02g");
      await settled(run);
      expect([run.loop.report().mode.overlays, received(run)]).toEqual([["goto"], { t2: "7a" }]);
    } finally {
      answer.resolve();
    }
  }, TEST_MS);

  it("text read while the first workspace is being opened goes to no pane another client opened meanwhile: it is dropped, and that is said", async () => {
    const release = Promise.withResolvers<void>();
    let waiting = false;
    // the opening's first read of the terminals, held: another client's terminal is there by the time it answers
    const run = await emptiedAgain("/work/place", async (method, params, forward) => {
      if (method === "terminal.list" && params["all"] !== true && !waiting) {
        waiting = true;
        await release.promise;
      }
      return forward();
    }, () => waiting);
    try {
      run.type("abc");
      const rival = place(run.core, { space: "rival", spaceName: "rival", tab: "rival-tab", tabName: "rival" }, "$ ");
      await run.live();
      await settled(run);
      expect([run.loop.model().focus.panes["rival-tab"], received(run)]).toEqual([rival, {}]);
      release.resolve();
      await settled(run);
      expect([started(run.core), received(run), run.loop.model().notices.map(({ code, data }) => [code, data["reason"]])]).toEqual([["/work/place"], {}, [["input_dropped", "not_shown"]]]);
      run.type("z");
      await settled(run);
      expect(received(run)).toEqual({ [rival]: "7a" });
    } finally {
      release.resolve();
    }
  }, TEST_MS);

  it("a screen that detaches while it holds the first workspace's claim lets it go: the next screen opens one at once", async () => {
    const release = Promise.withResolvers<void>();
    let claimed = false;
    let waiting = false;
    const run = await emptiedAgain("/work/place", async (method, params, forward) => {
      if (method === "doc.set" && Object.hasOwn((params["value"] ?? {}) as object, "first_workspace")) {
        const result = await forward();
        claimed = true;
        return result;
      }
      // the claim's own read of the terminals, which never answers while this screen is there
      if (claimed && method === "terminal.list" && params["all"] !== true) {
        waiting = true;
        await release.promise;
      }
      return forward();
    }, () => waiting);
    try {
      expect(claimIn(run.core)).toMatchObject({ opening: true });
      run.type("\x02q");
      expect(await run.loop.done).toMatchObject({ kind: "quit" });
      release.resolve();
      expect([claimIn(run.core), started(run.core)]).toEqual([undefined, ["/work/place"]]);
      const next = await start({ core: run.core, cwd: "/work/next", home: "/home/user" });
      await next.advance(250);
      expect([names(next), started(run.core), claimIn(run.core)]).toEqual([["next"], ["/work/place", "/work/next"], undefined]);
    } finally {
      release.resolve();
    }
  }, TEST_MS);

  it("a claim whose screen died holding it holds no longer than its time: a screen waiting on it opens the first workspace then, and one that finds it past its time at once", async () => {
    let wall = 1_700_000_000_000;
    const claimed = (claim: Record<string, unknown>): FakeHcCore => {
      const core = new FakeHcCore();
      core.docs.set(OVIS_LAYOUT_DOC, { value: { schema: OVIS_LAYOUT_SCHEMA, workspaces: [], first_workspace: claim }, version: 1 });
      return core;
    };
    const held = claimed({ opening: true, until: wall + FIRST_CLAIM_MS });
    const waiting = await start({ core: held, cwd: "/work/late", home: "/home/user", wall: () => wall });
    await waiting.advance(FIRST_CLAIM_MS - 1);
    expect([names(waiting), started(held)]).toEqual([[], []]);
    // its time passes and nothing took it out: the screen that waited takes it over and opens the workspace
    wall += FIRST_CLAIM_MS;
    await waiting.advance(250);
    expect([names(waiting), started(held), claimIn(held)]).toEqual([["late"], ["/work/late"], undefined]);
    // a core that got its workspace and empties later gets no other, however a look-again stood
    const watching = await start({ core: claimed({ opening: true, until: wall + FIRST_CLAIM_MS }), cwd: "/work/watch", home: "/home/user", wall: () => wall });
    const other = place(watching.core, { space: "o", spaceName: "other", tab: "ot", tabName: "ot" }, "$ ");
    await watching.advance(250);
    expect(names(watching)).toEqual(["other"]);
    watching.core.remove(other);
    wall += FIRST_CLAIM_MS;
    await watching.advance(FIRST_CLAIM_MS + 250);
    expect([names(watching), started(watching.core)]).toEqual([[], []]);
    // found already past its time, or written with no time at all (as a screen before this rule left it): taken at once
    for (const claim of [{ opening: true, until: wall - 1 }, { opening: true }]) {
      const stale = claimed(claim);
      const fresh = await start({ core: stale, cwd: "/work/fresh", home: "/home/user", wall: () => wall });
      await fresh.advance(250);
      expect([names(fresh), started(stale), claimIn(stale)]).toEqual([["fresh"], ["/work/fresh"], undefined]);
    }
  }, TEST_MS);

  it("a screen held up past its claim starts nothing once another screen took the claim over", async () => {
    const release = Promise.withResolvers<void>();
    let claimed = false;
    let waiting = false;
    const run = await emptiedAgain("/work/slow", async (method, params, forward) => {
      if (method === "doc.set" && Object.hasOwn((params["value"] ?? {}) as object, "first_workspace")) {
        const result = await forward();
        claimed = true;
        return result;
      }
      if (claimed && method === "terminal.list" && params["all"] !== true && !waiting) {
        waiting = true;
        await release.promise;
      }
      return forward();
    }, () => waiting);
    try {
      // another screen, finding the claim past its time, writes its own over it
      const doc = run.core.docs.get(OVIS_LAYOUT_DOC)!;
      const other = { opening: true, until: 2 * FIRST_CLAIM_MS };
      run.core.docs.set(OVIS_LAYOUT_DOC, { value: { ...(doc.value as object), first_workspace: other }, version: doc.version + 1 });
      release.resolve();
      await run.advance(250);
      expect([started(run.core), claimIn(run.core), names(run)]).toEqual([["/work/slow"], other, []]);
    } finally {
      release.resolve();
    }
  }, TEST_MS);

  it("a core with workspaces gets none", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    expect(run.core.calls().filter((call) => call.method === "terminal.run")).toEqual([]);
  }, TEST_MS);

  it("a program on the alternate screen gets its pane's scrollbar column, and gives it back when it leaves", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    expect(run.loop.panes.view("t1")?.wanted.cols).toBe(44);
    run.core.program("t1").output("\x1b[?1049h");
    // read inside the pane's resize wait, as before its attach again (on the fake core that attach's replay is not on the alternate screen)
    await run.advance(RESIZE_SETTLE_MS - 10);
    expect(run.loop.panes.view("t1")?.wanted.cols).toBe(45);
    run.core.program("t1").output("\x1b[?1049l");
    await run.advance(50);
    expect(run.loop.panes.view("t1")?.wanted.cols).toBe(44);
  }, TEST_MS);
});

describe("the whole screen", () => {
  it("shows the demo's panes with their Korean text, and typed keys reach the focused pane once and in order while another floods", async () => {
    const run = await start({ fixture: demo, cols: 120, rows: 40 });
    await run.live();
    const grid = run.grid();
    expect(grid.some((row) => row.includes("안녕하세요, 헤르더 세계"))).toBe(true);
    expect(grid.some((row) => row.includes("README.md  한글.txt"))).toBe(true);
    run.loop.dispatch({ type: "select", target: { kind: "pane", id: "t2" }, at: run.clock.current });
    await run.advance(1);
    const typed = "echo 한글 ok\r";
    for (const char of typed) {
      run.core.program("t1").output(`flood ${char}\r\n`.repeat(200));
      await run.keys(char);
    }
    await run.advance(50);
    expect(Buffer.from(run.core.program("t2").receivedHex(), "hex").toString("utf8")).toBe(typed);
    expect(run.core.program("t1").receivedHex()).toBe("");
  }, TEST_MS);

  it("after the core's line is cut: offline, nothing typed is sent, and it recovers by itself with nothing replayed", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.keys("a");
    await run.advance(20);
    const before = run.core.program("t1").receivedHex();
    await run.cutLine();
    await run.advance(1_000);
    expect(run.loop.link.state.kind).toBe("Offline");
    // the offline state as data and drawn on the screen
    expect(run.loop.report().link).toEqual({ kind: "Offline", code: OFFLINE_CODE });
    expect(run.grid().join("\n")).toContain("herdr-core is not answering");
    expect(run.grid().join("\n")).toContain("hc server start");
    expect(run.loop.panes.views().map((view) => view.state.kind)).toEqual(["Waiting", "Waiting"]);
    await run.keys("l,o,s,t,enter");
    const lines = run.core.viewers().length;
    expect(lines).toBe(0);
    await run.listen();
    await run.advance(10_000);
    expect(run.loop.link.state).toMatchObject({ kind: "Online", epoch: 2 });
    await run.live();
    expect(run.core.program("t1").receivedHex()).toBe(before);
    const viewers = run.core.viewers();
    expect(viewers.map((viewer) => viewer.terminal).sort()).toEqual(["t1", "t2"]);
    expect(new Set(viewers.map((viewer) => viewer.line)).size).toBe(1);
    expect(run.clock.armed()).toBeLessThanOrEqual(1);
    expect(run.clock.maxArmed).toBe(1);
  }, TEST_MS);

  it("soak: 10 simulated minutes of output, input, resizes, tab switches and two reconnects", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    /** the heap after GC with the test tooling's kept lists emptied: what the screen itself holds */
    const ownHeap = () => {
      run.forget();
      Bun.gc(true);
      return process.memoryUsage().heapUsed;
    };
    /** what the loop itself keeps, as it exposes it: these counts must not grow with time */
    const kept = () => ({ actions: run.loop.report().actions.length, notices: run.loop.model().notices.length, deadlines: run.loop.model().deadlines.size });
    let keptMiddle = kept();
    const memory = { start: process.memoryUsage().rss, middle: 0, end: 0, heapMiddle: 0, heapEnd: 0 };
    const sizes = [[120, 40], [100, 30], [80, 24], [140, 45]] as const;
    for (let second = 0; second < 600; second++) {
      for (const terminal of ["t1", "t2", "t3", "t4"]) run.core.program(terminal).output(`s${second} ${terminal} 안녕 ${"x".repeat(second % 50)}\r\n`);
      if (second % 7 === 0) await run.keys(`k${second % 10}`);
      if (second % 50 === 25) {
        const [cols, rows] = sizes[(second / 50 | 0) % sizes.length]!;
        run.host.resize(cols, rows);
      }
      if (second % 30 === 15) run.loop.dispatch({ type: "action", action: "next_tab", at: run.clock.current });
      if (second % 90 === 45) run.loop.dispatch({ type: "action", action: "next_workspace", at: run.clock.current });
      if (second === 200 || second === 400) {
        await run.cutLine();
        await run.advance(2_000);
        await run.listen();
      }
      await run.advance(1_000);
      if (second === 120) {
        keptMiddle = kept();
        memory.heapMiddle = ownHeap();
        memory.middle = process.memoryUsage().rss;
      }
    }
    const keptEnd = kept();
    memory.heapEnd = ownHeap();
    memory.end = process.memoryUsage().rss;
    // the same place a fresh screen opens: the first workspace's first tab, at the first size
    run.loop.dispatch({ type: "select", target: { kind: "tab", id: "t-main" }, at: run.clock.current });
    run.host.resize(120, 40);
    await run.advance(5_000);
    await run.live();
    await run.advance(60_000);
    process.stderr.write(`soak memory: ${JSON.stringify(memory)} passes=${run.loop.report().passes} maxArmed=${run.clock.maxArmed}\n`);
    expect(run.clock.maxArmed).toBe(1);
    expect(run.clock.armed()).toBe(1);
    expect(run.loop.report().due).toEqual(["link:silence"]);
    expect(run.loop.report().actions.some((code) => code.startsWith("end:") || code === "crash")).toBe(false);
    // what the loop keeps at second 600 is what it kept at second 120, and its panes are the shown tab's at most
    expect(keptEnd).toEqual(keptMiddle);
    expect(run.loop.panes.views().length).toBeLessThanOrEqual(2);
    // the screen's own heap over the last 480 simulated seconds of output, input, resizes and a reconnect
    expect(memory.heapEnd - memory.heapMiddle).toBeLessThan(OWN_HEAP_GROWTH_BYTES);
    const fresh = await start({ core: run.core, cols: 120, rows: 40 });
    await fresh.live();
    expect(run.grid()).toEqual(fresh.grid());
  }, SOAK_MS);
});

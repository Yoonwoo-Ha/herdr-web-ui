import { afterEach, describe, expect, it } from "bun:test";
import { FRAME_RESIZE, HcConnection } from "../../packages/hc/connection.ts";

import { OVIS_LAYOUT_DOC } from "../../packages/hc/layout-doc.ts";

import { FRAME_PASS_MS, LAYOUT_SHOWN_WAIT_MS } from "./model/deadlines.ts";

import { demo } from "./testing/fixtures/demo.ts";

import { SCALE_LARGEST_TAB, SCALE_TERMINALS, SCALE_WORKSPACES, scale } from "./testing/fixtures/scale.ts";

import { Run } from "./testing/run.ts";

import { channelOf, framesOf, oneTab, received, resetRuns, settled, start, TEST_MS } from "./testing/loop.fixture.ts";

afterEach(resetRuns);

describe("the loop (zoom & scale)", () => {
  it("zoom: a program that asked for focus reports hears the focus leave when a zoom covers its pane and come back when it ends, and keeps its size", async () => {
    const run = await start({ core: oneTab(2) });
    await run.live();
    for (const terminal of ["t1", "t2"]) run.core.program(terminal).output("\x1b[?1004h");
    await run.advance(50);
    const heard = { t1: run.core.program("t1").receivedHex().length, t2: run.core.program("t2").receivedHex().length };
    const since = (terminal: "t1" | "t2") => run.core.program(terminal).receivedHex().slice(heard[terminal]);
    const channel = channelOf(run, "t1");
    const size = run.core.size("t1");
    const sent = run.sent.length;
    const root = { split: "right", ratio: 0.5, first: { leaf: "t1" }, second: { leaf: "t2" } };
    const zoom = async (zoomed: string | null, version: number) => {
      await run.loop.link.call("doc.set", { name: OVIS_LAYOUT_DOC, value: { schema: 1, workspaces: [{ id: "w", tabs: [{ id: "t", root, zoomed }] }] }, version });
      await run.advance(1_000);
      await run.live();
    };
    await zoom("t2", 0);
    expect([since("t1"), since("t2")]).toEqual(["1b5b4f", "1b5b49"]);
    // t2 attached again at the zoom's rectangle, and the fake's first paint does not replay its mode 1004: only t1 is followed
    await zoom(null, 1);
    expect(since("t1")).toBe("1b5b4f1b5b49");
    expect([channelOf(run, "t1"), run.core.size("t1"), framesOf(run, FRAME_RESIZE, sent).filter((frame) => frame.channel === channel)]).toEqual([channel, size, []]);
  }, TEST_MS);

  it("zoom and unzoom route held bytes against the confirmed document, whichever comes first: doc event or write reply", async () => {
    for (const unzoom of [false, true]) for (const eventFirst of [false, true]) {
      const run = await start({ core: oneTab(2) });
      await run.live();
      await run.advance(1);
      if (unzoom) {
        // Remember t1, but show t2. Both terminals already have live attachments.
        const root = { split: "right", ratio: 0.5, first: { leaf: "t1" }, second: { leaf: "t2" } };
        await run.loop.link.call("doc.set", { name: OVIS_LAYOUT_DOC, value: { schema: 1, workspaces: [{ id: "w", tabs: [{ id: "t", root, zoomed: "t2" }] }] }, version: 0 });
        await run.settle();
        expect(run.loop.panes.view("t1")?.covered).toBe(true);
      } else await run.keys("ctrl+b,l"); // zoom t2
      const answer = Promise.withResolvers<void>();
      const call = run.loop.link.call.bind(run.loop.link);
      run.loop.link.call = async (method, params, timeout) => {
        const result = await call(method, params, timeout);
        if (method === "doc.set") await answer.promise;
        return result;
      };
      run.core.holdingEvents = !eventFirst;
      run.type("\x02zabc");
      await run.settle();
      expect(run.loop.panes.view("t1")?.covered).toBe(eventFirst ? !unzoom : unzoom);
      expect(received(run)).toEqual({});
      answer.resolve();
      await run.settle();
      expect(run.loop.panes.view("t1")?.covered).toBe(!unzoom);
      expect(received(run)).toEqual({});
      await run.advance(FRAME_PASS_MS);
      expect(received(run)).toEqual({ [unzoom ? "t1" : "t2"]: "616263" });
      run.core.releaseEvents();
      await settled(run);
      expect(received(run)).toEqual({ [unzoom ? "t1" : "t2"]: "616263" });
      await run.close();
    }
  }, TEST_MS);

  it("a late zoom confirmation cannot replay expired bytes or release the next zoom's input", async () => {
    const run = await start({ core: oneTab(2) });
    await run.live();
    await run.advance(1);
    const first = Promise.withResolvers<boolean>();
    const second = Promise.withResolvers<boolean>();
    const refresh = run.loop.link.refreshLayout.bind(run.loop.link);
    run.loop.link.refreshLayout = () => first.promise;
    run.type("\x02za");
    await settled(run);
    await run.advance(LAYOUT_SHOWN_WAIT_MS);
    expect(run.loop.model().notices.map(({ code, data }) => [code, data["reason"]])).toContainEqual(["input_dropped", "not_shown"]);
    run.loop.link.refreshLayout = () => second.promise;
    run.type("\x02zb");
    await run.settle();
    first.resolve(true);
    await run.settle();
    expect(received(run)).toEqual({});
    second.resolve(await refresh());
    await settled(run);
    expect(received(run)).toEqual({ t1: "62" });
  }, TEST_MS);

  it("a size no emulator takes fails that pane alone: drawn as failed, no grid at the refused size, the other pane still typed into", async () => {
    const run = await start({ core: oneTab(2) });
    await run.live();
    const drawn = run.loop.report().grids.find((grid) => grid.pane === "t1");
    expect(drawn).toBeDefined();
    // another viewer sizes t1 past what an emulator takes (1000 columns)
    const rival = new HcConnection(() => run.core.transport());
    await rival.open("terminal.attach", { terminal: "t1", cols: 1200, rows: 50 }, { onData: () => {}, onClose: () => {} });
    await run.advance(1_000);
    expect(run.loop.panes.view("t1")?.state).toMatchObject({ kind: "Failed", code: "size" });
    expect(run.loop.report().grids.find((grid) => grid.pane === "t1")).toEqual(drawn);
    expect(run.grid().join("\n")).toContain("failed: size");
    run.loop.dispatch({ type: "select", target: { kind: "pane", id: "t2" }, at: run.clock.current });
    await run.advance(1);
    await run.keys("k");
    await run.advance(20);
    expect([run.core.program("t1").receivedHex(), run.core.program("t2").receivedHex()]).toEqual(["", Buffer.from("k").toString("hex")]);
    rival.close();
  }, TEST_MS);

  it("one read routes as the same bytes split across reads: an action and the text after it in one read", async () => {
    /** the focus, the mode and what every program received after `reads`, each read followed by a turn */
    const outcome = async (reads: string[]) => {
      const run = await Run.start({ fixture: demo });
      try {
        await run.live();
        // a read after the panes went live: what was read at the instant they did is refused as early, by design
        await run.advance(1);
        for (const read of reads) {
          run.type(read);
          await run.advance(20);
        }
        const model = run.loop.model();
        return { focus: model.focus, mode: model.mode.name, received: received(run) };
      } finally {
        await run.close();
      }
    };
    // a directional focus, two of them, the workspace picker and a key of its mode, resize mode, a zoom and a close,
    // each followed by text in the same read
    // the help's close key with a combining mark after it: read apart, q closes the help and the mark goes on to the pane,
    // so one read must give the overlay code points too (a text field joins a mark to its letter itself)
    // each with where its text lands: the pane moved to, the zoomed one, the one a close focuses, none in a mode
    const hex = (text: string) => Buffer.from(text).toString("hex");
    const lands: [string, Record<string, string>][] = [
      ["\x02lzy\r", { t2: hex("zy\r") }], ["\x02l\x02hab", { t1: hex("ab") }], ["\x02wlab", {}], ["\x02rhab", {}], ["\x02zab", { t1: hex("ab") }],
      ["\x02xab", { t2: hex("ab") }], ["\x02?\rab", { t1: hex("ab") }], ["\x02?\r\u0301ab", { t1: hex("\u0301ab") }],
    ];
    for (const [bytes, destination] of lands) {
      const joined = await outcome([bytes]);
      expect({ bytes, received: joined.received }).toEqual({ bytes, received: destination });
      expect({ bytes, outcome: await outcome(Array.from(bytes)) }).toEqual({ bytes, outcome: joined });
      for (let cut = 1; cut < bytes.length; cut++) {
        expect({ bytes, cut, outcome: await outcome([bytes.slice(0, cut), bytes.slice(cut)]) }).toEqual({ bytes, cut, outcome: joined });
      }
    }
    // the gate's case: the text after the move reaches the pane moved to, and nothing reaches the one left
    const moved = await outcome(["\x02lzy\r"]);
    expect([moved.focus.panes["t-main"], moved.received]).toEqual(["t2", { t2: hex("zy\r") }]);
  }, TEST_MS);

  it("bounded memory: tabs visited at one host size leave no grid behind, only the shown tab's panes have one", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    const visits: [tab: string, panes: string[]][] = [["t-logs", ["t3"]], ["t-notes", ["t4"]], ["t-main", ["t1", "t2"]], ["t-notes", ["t4"]]];
    for (const [tab, panes] of visits) {
      run.loop.dispatch({ type: "select", target: { kind: "tab", id: tab }, at: run.clock.current });
      await run.advance(100);
      await run.live();
      await run.advance(FRAME_PASS_MS);
      expect([tab, run.loop.report().grids.map((grid) => grid.pane).sort()]).toEqual([tab, panes]);
    }
    expect(run.loop.report().actions).not.toContain("painter_rebuilt");
  }, TEST_MS);

  it("scale: 200 terminals in 50 workspaces draw a frame, and only the shown tab's 16 panes are attached", async () => {
    const run = await start({ fixture: scale });
    await run.live(20_000);
    expect(run.loop.model().world.workspaces.length).toBe(SCALE_WORKSPACES);
    expect(run.loop.model().world.workspaces.flatMap((workspace) => workspace.tabs.flatMap((tab) => tab.panes)).length).toBe(SCALE_TERMINALS);
    const viewers = run.core.viewers();
    expect(viewers.length).toBe(SCALE_LARGEST_TAB);
    expect(new Set(viewers.map((viewer) => viewer.terminal)).size).toBe(SCALE_LARGEST_TAB);
    expect(run.loop.report().writes).toBeGreaterThan(0);
    expect(run.grid().join("\n")).toContain("│pane 0 ");
  }, TEST_MS);
});

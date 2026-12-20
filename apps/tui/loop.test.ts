import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FRAME_CLOSE, FRAME_CREDIT, HcError, HcReplyError } from "../../packages/hc/connection.ts";
import { CREDIT_WINDOW, FakeHcCore } from "../../packages/hc/core.fake.ts";
import { OVIS_LAYOUT_DOC, OVIS_LAYOUT_SCHEMA } from "../../packages/hc/layout-doc.ts";

import { startLoop } from "./loop.ts";
import { FIRST_CLAIM_MS, FRAME_PASS_MS, HOLD_RELEASE_MS, LAYOUT_SHOWN_WAIT_MS, PASS_CREDIT_BYTES, PASTE_ABANDON_MS, PASTE_LIMIT_BYTES, QUIT_BOUND_MS } from "./model/deadlines.ts";
import { focused } from "./model/focus.ts";
import { demo } from "./testing/fixtures/demo.ts";
import { place } from "./testing/fixtures/fixture.ts";

import { HeadlessHost } from "./testing/headless-host.ts";
import { ManualClock, Run } from "./testing/run.ts";

import { channelOf, framesOf, megabyte, oneTab, received, resetRuns, sentTo, settled, start, TEST_MS, zoomedElsewhere } from "./testing/loop.fixture.ts";

afterEach(resetRuns);

// events.subscribe returns its own credit on a wall timer. Only terminal channels spend the frame budget.
function paneCredits(run: Run, from = 0) {
  const channels = new Set(run.core.viewers().map((viewer) => viewer.channel));
  return framesOf(run, FRAME_CREDIT, from).filter((frame) => channels.has(frame.channel));
}

it("a refused picker jump under another tab's zoom does not become the last pane", async () => {
  const run = await start({ core: zoomedElsewhere() });
  await run.live();
  run.loop.dispatch({ type: "keys", keys: { last_pane: "prefix+y" }, at: run.clock.current });
  await run.advance(1);
  run.core.conflictNext(2);
  run.type("\x02g/claude\r\r");
  await run.settle();
  const refused = run.loop.model();
  expect(refused.notices.map(({ code }) => code)).toContain("layout_conflict");
  expect(focused(refused.world, refused.focus).pane?.id).toBe("t2");
  expect(refused.focus.previous).toBeNull();
  await run.advance(1);
  await run.keys("ctrl+b,y");
  const after = run.loop.model();
  expect(focused(after.world, after.focus).pane?.id).toBe("t2");
}, TEST_MS);

it("a refused picker jump preserves the previous pane even when the destination zoom shows it", async () => {
  const run = await start({ core: zoomedElsewhere() });
  await run.live();
  for (const id of ["t2", "t1"]) {
    run.loop.dispatch({ type: "select", target: { kind: "pane", id }, at: run.clock.current });
    await run.settle();
  }
  expect(run.loop.model().focus.previous).toBe("t2");
  run.core.conflictNext(2);
  run.type("\x02g/claude\r\r");
  await run.settle();
  const refused = run.loop.model();
  expect(refused.notices.map(({ code }) => code)).toContain("layout_conflict");
  expect(focused(refused.world, refused.focus).pane?.id).toBe("t2");
  expect(refused.focus.previous).toBe("t2");
}, TEST_MS);

describe("the loop", () => {
  it("nothing in, nothing out: an idle screen writes nothing and keeps only the line's silence watch", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1_000);
    const written = run.host.bytes().length;
    // the event stream credits hc's heartbeats back (the link's flow control): the panes' channels carry nothing
    const panes = new Set(run.core.viewers().map((viewer) => viewer.channel));
    const frames = run.sent.filter((frame) => panes.has(frame.channel)).length;
    await run.advance(10 * 60_000);
    expect(run.host.bytes().length).toBe(written);
    expect(run.sent.filter((frame) => panes.has(frame.channel)).length).toBe(frames);
    expect(run.clock.armed()).toBe(1);
    expect(run.loop.report().due).toEqual(["link:silence"]);
    expect(run.clock.maxArmed).toBe(1);
  }, TEST_MS);

  it("nothing in, nothing out: with no core it ends at once, with no timer and nothing written", async () => {
    const folder = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "loop-"));
    try {
      const host = new HeadlessHost();
      const clock = new ManualClock();
      const loop = startLoop({ host, clock, socket: join(folder, "none.sock"), keys: undefined });
      const end = await loop.done;
      expect(end).toMatchObject({ kind: "no_core", code: "no_core" });
      expect(clock.armed()).toBe(0);
      expect(clock.maxArmed).toBe(0);
      expect(host.log()).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, TEST_MS);

  it("rate: a pane that never stops writing gets a frame pass at most every 8 ms", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    const from = run.writeTimes.length;
    const passes = run.loop.report().passes;
    for (let n = 0; n < 200; n++) {
      run.core.program("t1").output(`line ${n}\r\n`);
      await run.advance(1);
    }
    const times = run.writeTimes.slice(from);
    expect(times.length).toBeGreaterThan(10);
    for (let at = 1; at < times.length; at++) expect(times[at]! - times[at - 1]!).toBeGreaterThanOrEqual(FRAME_PASS_MS);
    expect(run.loop.report().passes - passes).toBeLessThanOrEqual(Math.ceil(200 / FRAME_PASS_MS) + 1);
    expect(run.clock.maxArmed).toBe(1);
    // the row's numbers: a pass at most every 8 ms, 512 KiB of credit a pass, quit within 2 s
    expect([FRAME_PASS_MS, PASS_CREDIT_BYTES, QUIT_BOUND_MS]).toEqual([8, 512 * 1024, 2_000]);
  }, TEST_MS);

  it("credit follows passes: none between passes, none past the window, then at most 512 KiB a pass", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    const credited = run.core.credited("t1");
    const received = run.core.dataTo("t1").join("").length;
    run.core.program("t1").output(megabyte("abcdefgh\r\n"));
    await run.settle();
    expect(run.core.credited("t1")).toBe(credited);
    expect(run.core.dataTo("t1").join("").length - received).toBeLessThanOrEqual(CREDIT_WINDOW);
    for (let pass = 0; pass < 8; pass++) {
      const before = run.core.credited("t1");
      const sent = run.sent.length;
      await run.advance(FRAME_PASS_MS);
      expect(paneCredits(run, sent).length).toBeLessThanOrEqual(1);
      expect(run.core.credited("t1") - before).toBeLessThanOrEqual(PASS_CREDIT_BYTES);
    }
    expect(run.core.credited("t1")).toBeGreaterThan(credited);
  }, TEST_MS);

  it("credit follows passes: the focused pane first, and no pass hands out more than 512 KiB", async () => {
    const run = await start({ core: oneTab(3) });
    await run.live();
    // the LAST pane in tree order has focus, so tree order alone would credit another first
    run.loop.dispatch({ type: "select", target: { kind: "pane", id: "t3" }, at: run.clock.current });
    await run.advance(1);
    for (const terminal of ["t1", "t2", "t3"]) run.core.program(terminal).output(megabyte("0123456789abcde\n"));
    await run.settle();
    const focused = channelOf(run, "t3");
    const sent = run.sent.length;
    const passes = run.loop.report().passes;
    await run.advance(FRAME_PASS_MS);
    expect(run.loop.report().passes - passes).toBe(1);
    const credits = paneCredits(run, sent);
    expect(credits[0]?.channel).toBe(focused);
    expect(credits.reduce((sum, frame) => sum + Buffer.from(frame.payload).readUInt32LE(0), 0)).toBeLessThanOrEqual(PASS_CREDIT_BYTES);
    expect(credits.length).toBeLessThan(3);
  }, TEST_MS);

  it("credit follows passes: a pane covered by a zoom gets none, and none leaves while the frame's write is in progress", async () => {
    const run = await start({ core: oneTab(2, true) });
    await run.live();
    expect(run.loop.panes.view("t2")?.covered).toBe(true);
    run.core.program("t2").output(megabyte("covered!\r\n"));
    run.core.program("t1").output("shown\r\n");
    await run.advance(100);
    expect(run.core.credited("t2")).toBe(0);
    let during = -1;
    const before = run.core.credited("t1");
    run.host.duringNextWrite(() => { during = paneCredits(run).length; });
    const credits = paneCredits(run).length;
    run.core.program("t1").output("more\r\n");
    await run.advance(FRAME_PASS_MS * 2);
    expect(during).toBe(credits);
    expect(run.core.credited("t1")).toBeGreaterThan(before);
  }, TEST_MS);

  it("hold: a pane inside its program's synchronized update keeps its picture until the hold ends or 1 s passed; others draw; credit flows", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    const credited = run.core.credited("t1");
    run.core.program("t1").output("\x1b[?2026hHELD-A");
    run.core.program("t2").output("FREE-B");
    await run.advance(50);
    expect(run.grid().join("\n")).toContain("FREE-B");
    expect(run.grid().join("\n")).not.toContain("HELD-A");
    expect(run.core.credited("t1")).toBeGreaterThan(credited);
    await run.advance(HOLD_RELEASE_MS);
    expect(run.grid().join("\n")).toContain("HELD-A");
    run.core.program("t2").output("\x1b[?2026hHELD-B");
    await run.advance(50);
    expect(run.grid().join("\n")).not.toContain("HELD-B");
    run.core.program("t2").output("\x1b[?2026l");
    await run.advance(50);
    expect(run.grid().join("\n")).toContain("HELD-B");
  }, TEST_MS);

  it("a paste over the limit is refused; the input layer is reset only once no read brought an event for the named wait", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    run.type(`\x1b[200~${"a".repeat(PASTE_LIMIT_BYTES + 10)}`);
    await run.settle();
    expect(run.loop.model().notices.map((notice) => notice.code)).toContain("paste_refused");
    // a slow paste keeps arriving, each piece within the wait: none of it is typed as keys
    for (let piece = 0; piece < 3; piece++) {
      await run.advance(PASTE_ABANDON_MS - 500);
      run.type("bbbb");
      await run.settle();
    }
    await run.advance(PASTE_ABANDON_MS - 1);
    expect(run.loop.report().actions).not.toContain("paste_reset");
    expect(run.core.program("t1").receivedHex()).toBe("");
    await run.advance(1);
    expect(run.loop.report().actions).toContain("paste_reset");
    await run.keys("k");
    await run.advance(20);
    expect(run.core.program("t1").receivedHex()).toBe(Buffer.from("k").toString("hex"));
  }, TEST_MS);

  it("a paste begun in the read that ends a refused paste is framed whole, however long it pauses", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    run.type(`\x1b[200~${"a".repeat(PASTE_LIMIT_BYTES + 10)}`);
    await run.settle();
    expect(run.loop.model().notices.map((notice) => notice.code)).toContain("paste_refused");
    // one read: the refused paste's last bytes and end mark, then a new paste that pauses past the wait
    run.type("aaa\x1b[201~\x1b[200~first ");
    await run.advance(PASTE_ABANDON_MS * 2);
    run.type("second\x1b[201~");
    await run.advance(20);
    expect([run.loop.report().actions.includes("paste_reset"), Buffer.from(run.core.program("t1").receivedHex(), "hex").toString()]).toEqual([false, "first second"]);
  }, TEST_MS);

  it("the loop draws for the host's colour depth: an RGB cell leaves as RGB on a truecolour host, as a palette colour on a 256-colour one", async () => {
    for (const [colorTerm, written, never] of [["truecolor", "38;2;95;135;175", "38;5;67"], ["", "38;5;67", "38;2;"]] as const) {
      const run = await start({ fixture: demo, colorTerm });
      await run.live();
      const from = run.host.output().length;
      run.core.program("t1").output("\x1b[38;2;95;135;175mRGB-CELL\x1b[0m\r\n");
      await run.advance(50);
      const frame = run.host.output().slice(from);
      expect([colorTerm, frame.includes("RGB-CELL"), frame.includes(written), frame.includes(never)]).toEqual([colorTerm, true, true, false]);
      // a host resize makes the painter anew: it still draws for the host's depth
      run.host.resize(100, 30);
      await run.advance(1_000);
      await run.live();
      const resized = run.host.output().length;
      run.core.program("t1").output("\x1b[38;2;95;135;175mRGB-AGAIN\x1b[0m\r\n");
      await run.advance(50);
      const after = run.host.output().slice(resized);
      expect([colorTerm, "after a resize", after.includes("RGB-AGAIN"), after.includes(written), after.includes(never)]).toEqual([colorTerm, "after a resize", true, true, false]);
    }
  }, TEST_MS);

  it("quit detaches: CLOSE on every channel, no terminal killed or removed, the terminal given back", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.keys("ctrl+b,q");
    await run.advance(100);
    expect(await run.loop.done).toEqual({ kind: "quit" });
    const closes = run.core.log.filter((entry) => entry.what === "frame" && entry.from === "viewer" && entry.kind === FRAME_CLOSE);
    // both panes of the shown tab and the event stream
    expect(closes.length).toBe(3);
    expect(run.core.calls().filter(({ method }) => method === "terminal.kill" || method === "terminal.rm")).toEqual([]);
    for (const terminal of ["t1", "t2", "t3", "t4"]) expect(run.core.terminal(terminal).state).toBe("live");
    expect(run.host.log().at(-1)).toBe("raw off");
  }, TEST_MS);

  it("a refused clipboard write ends the screen as gone without recording or drawing a copied notice", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.keys("press@27:2,drag@30:2");
    await run.advance(FRAME_PASS_MS);
    const writes = run.host.writeAttempts();
    const drawn = run.host.output();
    run.host.failWrites("EIO");
    await run.keys("release@30:2");
    await run.advance(QUIT_BOUND_MS);

    expect(await run.loop.done).toEqual({ kind: "gone", why: "write-failed" });
    expect(run.host.writeAttempts()).toBe(writes + 1);
    expect(run.host.output()).toBe(drawn);
    expect(run.loop.model().notices.map(({ code }) => code)).not.toContain("copied");
  }, TEST_MS);

  it("quit detaches when giving the terminal back fails: done settles within the bound, a quit with the write's code", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    const ended: { how: Awaited<typeof run.loop.done> | null } = { how: null };
    void run.loop.done.then((how) => { ended.how = how; });
    run.host.failWrites("EBADF");
    // the prefix and the detach key in one read: the quit starts before any frame could be written
    run.type("\x02q");
    await run.advance(QUIT_BOUND_MS);
    expect(ended.how).toEqual({ kind: "quit", leaveError: "EBADF" });
    expect(run.loop.report().leaveError).toBe("EBADF");
    expect(run.sent.filter((frame) => frame.kind === FRAME_CLOSE).length).toBe(3);
    expect(run.core.calls().filter(({ method }) => method === "terminal.kill" || method === "terminal.rm")).toEqual([]);
    for (const terminal of ["t1", "t2", "t3", "t4"]) expect(run.core.terminal(terminal).state).toBe("live");
  }, TEST_MS);

  it("a detach behind a layout write leaves within the quit bound: with the core silent mid-close, the prefix and q", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    run.muted = true;
    let ended = false;
    void run.loop.done.then(() => { ended = true; });
    // a close: its write waits on a core that answers nothing, and typing waits behind it
    run.type("\x02x");
    await run.advance(20);
    run.type("\x02q");
    await run.advance(QUIT_BOUND_MS + 100);
    expect(ended).toBe(true);
    expect(await run.loop.done).toEqual({ kind: "quit" });
    expect(run.core.calls().filter(({ method }) => method === "terminal.kill" || method === "terminal.rm")).toEqual([]);
  }, TEST_MS);

  it("a detach behind an action in the same read leaves within the quit bound behind a layout write too", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    // a printable prefix: a zoom and the detach after it are one text run, so the detach is the rest of that run
    run.loop.dispatch({ type: "keys", keys: { prefix: "-" }, at: run.clock.current });
    await run.advance(1);
    run.muted = true;
    let ended = false;
    void run.loop.done.then(() => { ended = true; });
    run.type("-x");
    await run.advance(20);
    run.type("-z-q");
    await run.advance(QUIT_BOUND_MS + 100);
    expect(ended).toBe(true);
    expect(await run.loop.done).toEqual({ kind: "quit" });
  }, TEST_MS);

  it("a menu choice passes the rest of its read on: an entry chosen by Enter, then text and Enter, alike read whole, split and a byte at a time", async () => {
    const outcome = async (reads: string[]) => {
      const run = await Run.start({ fixture: demo });
      try {
        await run.live();
        await run.advance(1);
        for (const read of reads) {
          run.type(read);
          await run.advance(200);
          await run.settle();
          await run.advance(FRAME_PASS_MS);
          await run.settle();
          await run.advance(1);
        }
        const model = run.loop.model();
        return { focus: model.focus, overlays: model.overlays.map((overlay) => overlay.kind), received: ["t1", "t2", "t3", "t4"].map((terminal) => run.core.program(terminal).receivedHex()) };
      } finally {
        await run.close();
      }
    };
    // the prefix and Enter open herdr's menu; Enter chooses its first entry (settings) and closes it; z and Enter go to
    // the focused pane after it
    const bytes = "\x02\r\rz\r";
    const joined = await outcome([bytes]);
    expect(joined.received).toEqual([Buffer.from("z\r").toString("hex"), "", "", ""]);
    expect({ outcome: await outcome(Array.from(bytes)) }).toEqual({ outcome: joined });
    for (let cut = 1; cut < bytes.length; cut++) expect({ cut, outcome: await outcome([bytes.slice(0, cut), bytes.slice(cut)]) }).toEqual({ cut, outcome: joined });
  }, TEST_MS);

  it("a second layout action read while one is under way is refused as busy: a close pressed twice ends only the pane it was pressed on", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    // two reads before the first close's write could be answered: the second meets the layout the user saw too
    run.type("\x02x");
    run.type("\x02x");
    await settled(run);
    expect(run.core.calls().filter(({ method }) => method === "terminal.kill").map(({ params }) => params["terminal"])).toEqual(["t1"]);
    expect(run.core.terminal("t2").state).toBe("live");
    expect(run.loop.model().notices.map(({ code, data }) => [code, data["action"]])).toEqual([["layout_busy", "close_pane"]]);
  }, TEST_MS);

  it("a refused layout action's keys are taken, not replayed: with two panes, close twice, then Enter reaches the survivor", async () => {
    // the second press in the same read as the first, and in a read of its own; the core telling of the close before
    // it answers, or answering first
    for (const [reads, answerFirst] of [[["\x02x\x02x"], false], [["\x02x", "\x02x"], false], [["\x02x\x02x"], true], [["\x02x", "\x02x"], true]] as const) {
      const run = await start({ core: oneTab(2) });
      await run.live();
      await run.advance(1);
      run.core.holdingEvents = answerFirst;
      for (const read of reads) run.type(read);
      await settled(run);
      run.core.releaseEvents();
      await settled(run);
      // once t1 is gone, the same keys replayed would open the close-workspace dialog, and Enter would end t2
      run.type("\r");
      await settled(run);
      expect([reads, run.core.calls().filter(({ method }) => method === "terminal.kill").map(({ params }) => params["terminal"]), run.loop.report().mode.overlays, sentTo(run, "t2")])
        .toEqual([reads, ["t1"], [], Buffer.from("\r").toString("hex")]);
      expect(run.loop.model().notices.map(({ code }) => code)).toContain("layout_busy");
    }
  }, TEST_MS);

  it("refusing a dialog or mode opener leaves its plain tail for the survivor", async () => {
    // No dialog, navigate mode or copy mode opens during the hold, so y and m remain plain pane input (in copy mode y
    // would copy); each opener is refused with the one notice.
    for (const [keys, tail, refused] of [[["\x02Dy"], "y", "close_workspace"], [["\x02D", "y"], "y", "close_workspace"], [["\x02wm"], "m", "workspace_picker"], [["\x02w", "m"], "m", "workspace_picker"],
      [["\x02[y"], "y", "copy_mode"], [["\x02[", "y"], "y", "copy_mode"]] as const) {
      for (const answerFirst of [false, true]) {
        const label = { keys, answerFirst };
        const run = await start({ core: oneTab(2) });
        await run.live();
        await run.advance(1);
        run.core.holdingEvents = answerFirst;
        run.type("\x02x");
        for (const key of keys) run.type(key);
        await settled(run);
        run.core.releaseEvents();
        await settled(run);
        expect([label, run.loop.report().mode.overlays, run.loop.model().mode.name, run.loop.model().notices.filter(({ code }) => code === "layout_busy").map(({ data }) => data["action"])])
          .toEqual([label, [], "terminal", [refused]]);
        run.type("\r");
        await settled(run);
        expect([label, run.core.calls().filter(({ method }) => method === "terminal.kill").map(({ params }) => params["terminal"]), sentTo(run, "t2")])
          .toEqual([label, ["t1"], Buffer.from(tail + "\r").toString("hex")]);
        await run.close();
      }
    }
  }, TEST_MS);

  it("input behind a close goes to the pane focus moves to once the closed pane left the world, whichever came first", async () => {
    // two and three panes; the core tells of the close before it answers, or answers first; the text in the close's
    // own read or in a read of its own
    for (const panes of [2, 3]) {
      for (const answerFirst of [false, true]) {
        for (const reads of [["\x02xabc"], ["\x02x", "abc"]]) {
          const run = await start({ core: oneTab(panes) });
          await run.live();
          await run.advance(1);
          const label = { panes, answerFirst, reads };
          run.core.holdingEvents = answerFirst;
          for (const read of reads) run.type(read);
          await settled(run);
          expect([label, run.core.calls().filter(({ method }) => method === "terminal.rm").length, sentTo(run, "t1")]).toEqual([label, 1, ""]);
          run.core.releaseEvents();
          await settled(run);
          const state = run.loop.model();
          expect([label, state.focus.panes["t"], sentTo(run, "t1"), sentTo(run, "t2"), state.notices.map(({ code }) => code)])
            .toEqual([label, "t2", "", Buffer.from("abc").toString("hex"), []]);
          await run.close();
        }
      }
    }
  }, TEST_MS);

  it("input behind a close whose pane never leaves the world is refused once the wait ends, and reaches no pane", async () => {
    const run = await start({ core: oneTab(2) });
    await run.live();
    await run.advance(1);
    run.core.holdingEvents = true;
    run.type("\x02xabc");
    await settled(run);
    await run.advance(LAYOUT_SHOWN_WAIT_MS);
    expect([sentTo(run, "t1"), sentTo(run, "t2"), run.loop.model().notices.map(({ code, data }) => [code, data["reason"]])]).toEqual(["", "", [["input_dropped", "not_closed"]]]);
    run.core.releaseEvents();
    await settled(run);
    // the screen catches up, and what comes after goes to the survivor as usual
    run.type("d");
    await settled(run);
    expect([sentTo(run, "t1"), sentTo(run, "t2")]).toEqual(["", Buffer.from("d").toString("hex")]);
  }, TEST_MS);

  it("a close preflight timeout releases held text to the original pane without ending any terminal", async () => {
    for (const reads of [["\x02xabc"], ["\x02x", "abc"]]) {
      const run = await start({ core: oneTab(2) });
      await run.live();
      await run.advance(1);
      const call = run.loop.link.call.bind(run.loop.link);
      run.loop.link.call = async (method, params, timeout) => {
        if (method === "terminal.list") {
          run.loop.link.call = call;
          throw new HcError("timeout", "no answer to the preflight read");
        }
        return call(method, params, timeout);
      };
      for (const read of reads) run.type(read);
      await settled(run);
      expect(run.core.calls().filter(({ method }) => method === "terminal.kill" || method === "terminal.rm")).toEqual([]);
      expect(received(run)).toEqual({ t1: Buffer.from("abc").toString("hex") });
      expect(run.loop.link.state.kind).toBe("Online");
      expect(run.loop.model().notices.map(({ code, data }) => [code, data["reason"]])).toEqual([["layout_refused", "timeout"]]);
      await run.close();
    }
  }, TEST_MS);

  it.each(["removed", "already gone", "rm refused", "answer lost", "remote timeout"] as const)("a partial close with a sibling %s routes held input independently of event order", async (third) => {
    for (const answerFirst of [false, true]) {
      const run = await start({ core: oneTab(3) });
      await run.live();
      await run.advance(1);
      run.core.holdingEvents = answerFirst;
      const call = run.loop.link.call.bind(run.loop.link);
      run.loop.link.call = async (method, params, timeout) => {
        if ("terminal" in params) {
          if (method === "terminal.kill" && params.terminal === "t2") throw new HcReplyError("blocked", "kill refused");
          if (method === "terminal.kill" && params.terminal === "t3" && third === "remote timeout") throw new HcReplyError("timeout", "machine did not answer");
          if (method === "terminal.rm" && params.terminal === "t3") {
            if (third === "rm refused") throw new HcReplyError("blocked", "remove refused");
            if (third === "already gone") await call(method, params, timeout); // the record is gone when our call arrives
            if (third === "answer lost") {
              await call(method, params, timeout); // it ran, but this client cannot know that
              throw new HcError("timeout", "no answer");
            }
          }
        }
        return call(method, params, timeout);
      };
      run.type("\x02Dyabc");
      await settled(run);
      if (answerFirst) expect(received(run)).toEqual({});
      run.core.releaseEvents();
      await settled(run);
      const reason = third === "answer lost" || third === "remote timeout" ? "layout_unknown" : third === "rm refused" ? "not_closed" : null;
      expect(received(run)).toEqual(reason ? {} : { t2: Buffer.from("abc").toString("hex") });
      expect(run.loop.model().notices.map(({ code, data }) => [code, data["reason"]])).toEqual([
        reason === "layout_unknown" ? ["layout_unknown", undefined] : ["layout_refused", "blocked"],
        ...(reason ? [["input_dropped", reason]] : []),
      ]);
      await run.close();
    }
  }, TEST_MS);

  it("input behind a write that makes a pane waits until the screen shows that pane, and never reaches the pane before", async () => {
    const focusOf = (run: Run) => { const state = run.loop.model(); return state.focus.panes[state.focus.tabs[state.focus.workspace!]!]; };
    const notices = (run: Run) => run.loop.model().notices.map(({ code, data }) => [code, data["reason"]]);
    for (const shown of [true, false]) {
      const run = await start({ fixture: demo });
      await run.live();
      await run.advance(1);
      run.type("\x02c");
      await settled(run);
      // the core answers the new tab's write before it tells of the new pane
      run.core.holdingEvents = true;
      // the name, Enter and text in one read: the text waits behind the new tab's write
      run.type("logs\rabc");
      await settled(run);
      expect([shown, "answered", run.core.calls().some(({ method }) => method === "terminal.run"), focusOf(run), sentTo(run, "t1")]).toEqual([shown, "answered", true, "t1", ""]);
      // never shown in time: the text is refused; shown in time: it goes to the new pane (which refuses it while it opens)
      if (!shown) await run.advance(LAYOUT_SHOWN_WAIT_MS);
      run.core.releaseEvents();
      await settled(run);
      expect([shown, focusOf(run), sentTo(run, "t1"), sentTo(run, "t5"), notices(run)])
        .toEqual([shown, "t5", "", "", [shown ? ["input_refused", "opening"] : ["input_dropped", "not_shown"]]]);
    }
  }, TEST_MS);

  /** herdr's new workspace key after the prefix (prefix+shift+n). */
  const NEW_WORKSPACE = "\x02N";
  /**
   * An empty core this screen leaves empty: its layout document holds another screen's claim to open the first workspace
   * (apps/tui/core/layout.ts `claimFirst`), so the user's own new workspace is the first pane there.
   */
  const claimedEmpty = (): FakeHcCore => {
    const core = new FakeHcCore();
    core.docs.set(OVIS_LAYOUT_DOC, { value: { schema: OVIS_LAYOUT_SCHEMA, workspaces: [], first_workspace: { opening: true, until: FIRST_CLAIM_MS } }, version: 1 });
    return core;
  };

  it.each([[true, "joined"], [true, "split"], [false, "joined"], [false, "split"]] as const)(
    "empty-core creation classifies pane input before any pane exists: shown=%s, %s", async (shown, ordering) => {
      const run = await start({ core: claimedEmpty() });
      // the screen's own look at the empty core is a layout write: the frame after it ends its hold
      await run.advance(FRAME_PASS_MS);
      expect(run.loop.model().world.workspaces).toEqual([]);
      run.core.holdingEvents = true;
      if (ordering === "joined") run.type(NEW_WORKSPACE + "abc");
      else { run.type(NEW_WORKSPACE); run.type("abc"); }
      await settled(run);
      expect(run.core.calls().some((call) => call.method === "terminal.run")).toBe(true);
      expect(run.loop.model().focus.workspace).toBeNull();
      expect(received(run)).toEqual({});
      if (!shown) await run.advance(LAYOUT_SHOWN_WAIT_MS);
      run.core.releaseEvents();
      await settled(run);
      expect(received(run)).toEqual({});
      expect(run.loop.model().notices.map(({ code, data }) => [code, data["reason"]]))
        .toEqual([[shown ? "input_refused" : "input_dropped", shown ? "opening" : "not_shown"]]);
      await run.live();
      run.type("z");
      await settled(run);
      expect(received(run)).toEqual({ t1: "7a" });
    }, TEST_MS);

  it.each([
    ["refused", "joined"], ["refused", "split"], ["unknown", "joined"], ["unknown", "split"],
    ["success", "joined"], ["success", "split"],
  ] as const)("empty-core input belongs to its creation when another client arrives first: %s, %s", async (outcome, ordering) => {
    const run = await start({ core: claimedEmpty() });
    await run.advance(FRAME_PASS_MS);
    const entered = Promise.withResolvers<void>();
    const answer = Promise.withResolvers<void>();
    const call = run.loop.link.call.bind(run.loop.link);
    let requests = 0;
    let created: string | null = null;
    // Observe the real pane-input boundary without bypassing its opening/attachment checks.
    const focusPane = run.loop.panes.focus.bind(run.loop.panes);
    const inputPane = run.loop.panes.input.bind(run.loop.panes);
    let destination: string | null = null;
    const attempts: (string | null)[] = [];
    run.loop.panes.focus = (pane) => { destination = pane; focusPane(pane); };
    run.loop.panes.input = (input) => {
      if (input.type === "text" && input.text === "abc") attempts.push(destination);
      return inputPane(input);
    };
    run.loop.link.call = async (method, params, timeout) => {
      if (method === "terminal.run") {
        run.loop.link.call = call;
        requests++;
        entered.resolve();
        await answer.promise;
        if (outcome === "refused") throw new HcReplyError("blocked", "create refused");
        if (outcome === "unknown") throw new HcError("timeout", "create answer lost");
        const result = await call(method, params, timeout);
        if (!("address" in result) || typeof result.address !== "string") throw new Error("creation returned no address");
        created = result.address;
        return result;
      }
      return call(method, params, timeout);
    };
    try {
      if (ordering === "joined") run.type(NEW_WORKSPACE + "abc");
      else { run.type(NEW_WORKSPACE); run.type("abc"); }
      await entered.promise;
      expect(run.loop.model().focus.workspace).toBeNull();
      const rival = place(run.core, { space: "rival", spaceName: "rival", tab: "rival-tab", tabName: "rival" }, "$ ");
      await run.live();
      await settled(run);
      expect(run.loop.model().focus.panes["rival-tab"]).toBe(rival);
      expect(run.core.program(rival).receivedHex()).toBe("");
      answer.resolve();
      await settled(run);
      expect(requests).toBe(1);
      expect(run.core.program(rival).receivedHex()).toBe("");
      expect(attempts).toEqual(outcome === "success" ? [created] : []);
      const notices = run.loop.model().notices.map(({ code, data }) => [code, data["reason"]]);
      if (outcome === "success") {
        expect(created).not.toBeNull();
        expect(created).not.toBe(rival);
        expect(notices).toEqual([["input_refused", "opening"]]);
      } else {
        expect(notices).toEqual(outcome === "unknown"
          ? [["layout_unknown", undefined], ["input_dropped", "layout_unknown"]]
          : [["layout_refused", "blocked"], ["input_dropped", "not_shown"]]);
      }
      await run.live();
      run.type("z");
      await settled(run);
      expect(received(run)).toEqual({ [outcome === "success" ? created! : rival]: "7a" });
    } finally {
      answer.resolve();
    }
  }, TEST_MS);

  it("panes become live and accept input on focused terminals that emit CSI I on DECSET 1004h", async () => {
    const run = await start({ fixture: demo, reportFocusOnEnable: true });
    await run.live(500);
    expect(run.loop.panes.views().filter((view) => !view.covered).every((view) => view.state.kind === "Live")).toBe(true);
    await run.advance(1);
    run.type("x");
    await settled(run);
    expect(run.loop.model().notices.map(({ code }) => code)).not.toContain("input_refused");
    expect(received(run)["t1"]).toContain("78");
    const writtenBeforeIdle = run.host.bytes().length;
    await run.advance(500);
    expect(run.host.bytes().length).toBe(writtenBeforeIdle);
  }, TEST_MS);
});

// a colour-scheme notice makes the screen ask the host's colours again (host.refreshDisplay): the OSC 11 answer comes after the start probe
it("follows the host's background colour after the start probe: light chrome on a light background, dark again on a dark one", async () => {
  const run = await start({ fixture: demo, answerFirst: "\x1b]11;rgb:0000/0000/0000\x1b\\" });
  await run.live();
  expect(run.loop.report().theme).toBe("dark");
  const dark = run.host.bytes().length;
  run.type("\x1b]11;rgb:ffff/ffff/ffff\x1b\\");
  await run.advance(FRAME_PASS_MS);
  await run.settle();
  expect(run.loop.report().theme).toBe("light");
  expect(run.host.bytes().length).toBeGreaterThan(dark);
  const light = run.host.bytes().length;
  run.type("\x1b]11;rgb:f0f0/f0f0/f0f0\x07");
  await run.advance(FRAME_PASS_MS);
  await run.settle();
  expect(run.loop.report().theme).toBe("light");
  expect(run.host.bytes().length).toBe(light);
  run.type("\x1b]11;#101010\x07");
  await run.advance(FRAME_PASS_MS);
  await run.settle();
  expect(run.loop.report().theme).toBe("dark");
  expect(run.host.bytes().length).toBeGreaterThan(light);
}, TEST_MS);

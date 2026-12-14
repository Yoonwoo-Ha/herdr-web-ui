import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FRAME_CLOSE, FRAME_DATA } from "../../packages/hc/connection.ts";

import { OVIS_LAYOUT_DOC } from "../../packages/hc/layout-doc.ts";

import { type LoopEnd, startLoop } from "./loop.ts";
import { ending, EXIT_FAILED } from "./start.ts";
import { BEHIND_WRITE_BYTES, BEHIND_WRITE_EVENTS, QUIT_BOUND_MS } from "./model/deadlines.ts";
import { demo } from "./testing/fixtures/demo.ts";
import { place } from "./testing/fixtures/fixture.ts";

import { HeadlessHost } from "./testing/headless-host.ts";
import { ManualClock, Run } from "./testing/run.ts";

import { channelOf, clipsOf, framesOf, megabyte, oneTab, resetRuns, sentTo, SETTLE_TURNS, settled, start, TEST_MS } from "./testing/loop.fixture.ts";

afterEach(resetRuns);

describe("the loop (input & queues)", () => {
  it("what waits behind a layout write is bounded: past its bytes or events nothing more waits, no paste is cut, and a detach still leaves", async () => {
    const hex = (text: string) => Buffer.from(text).toString("hex");
    const dropped = (run: Run) => run.loop.model().notices.filter(({ code }) => code === "input_dropped").map(({ data }) => data["reason"]);
    // bytes: a paste that would pass the bound is refused whole, and what follows it waits no more
    const bytes = await start({ fixture: demo });
    await bytes.live();
    await bytes.advance(1);
    // every read before the close's write could be answered
    bytes.type("\x02x");
    bytes.type("xyz");
    bytes.type(`\x1b[200~${"a".repeat(BEHIND_WRITE_BYTES - 2)}\x1b[201~`);
    bytes.type("b");
    await settled(bytes);
    expect([sentTo(bytes, "t1"), sentTo(bytes, "t2"), dropped(bytes)]).toEqual(["", hex("xyz"), ["full"]]);
    // events: the one past the bound and all after it go nowhere
    const events = await start({ fixture: demo });
    await events.live();
    await events.advance(1);
    events.type("\x02x");
    for (let n = 0; n < BEHIND_WRITE_EVENTS; n++) events.type("a");
    events.type("c");
    await settled(events);
    expect([sentTo(events, "t1"), sentTo(events, "t2") === hex("a".repeat(BEHIND_WRITE_EVENTS)), dropped(events)]).toEqual(["", true, ["full"]]);
    // full, with a core that never answers: the prefix and q still leave at once
    for (const overflow of ["events", "first text"]) {
      const full = await start({ fixture: demo });
      await full.live();
      await full.advance(1);
      full.muted = true;
      let ended = false;
      void full.loop.done.then(() => { ended = true; });
      full.type("\x02x");
      if (overflow === "events") for (let n = 0; n <= BEHIND_WRITE_EVENTS; n++) full.type("a");
      else full.type("a".repeat(BEHIND_WRITE_BYTES + 1));
      full.type("\x02");
      full.type("q");
      await full.advance(QUIT_BOUND_MS + 100);
      expect([overflow, dropped(full), ended]).toEqual([overflow, ["full"], true]);
    }
  }, TEST_MS);

  it("a key's own text counts against the bytes that wait: a paste at the bound fits, a kitty key with text after it does not", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.advance(1);
    // every read before the close's write could be answered; the kitty key reports the text it typed (CSI code;mods;text u)
    run.type("\x02x");
    run.type(`\x1b[200~${"a".repeat(BEHIND_WRITE_BYTES)}\x1b[201~`);
    run.type("\x1b[98;1;98u");
    await settled(run);
    const sent = sentTo(run, "t2");
    expect([sent.length / 2, sent.endsWith(Buffer.from("b").toString("hex")), run.loop.model().notices.filter(({ code }) => code === "input_dropped").map(({ data }) => data["reason"])])
      .toEqual([BEHIND_WRITE_BYTES, false, ["full"]]);
  }, TEST_MS);

  it("a prefix read once the queue is full leaves no prefix armed: alone, before a focus loss or before a refused key, and q after the release is typed", async () => {
    // the prefix takes no place in what waits; what waits is past its bound, so the key it waited for may be gone
    for (const after of ["", "\x1b[O", "z"]) {
      const run = await start({ core: oneTab(2) });
      await run.live();
      await run.advance(1);
      let ended = false;
      void run.loop.done.then(() => { ended = true; });
      // every read before the close's write could be answered: the last a goes past the bound
      run.type("\x02x");
      for (let n = 0; n <= BEHIND_WRITE_EVENTS; n++) run.type("a");
      run.type("\x02");
      if (after !== "") run.type(after);
      await settled(run);
      expect([after, run.loop.model().armed, run.loop.model().notices.filter(({ code }) => code === "input_dropped").map(({ data }) => data["reason"])]).toEqual([after, false, ["full"]]);
      // after the release: q is typed into the survivor, not a detach
      run.type("q");
      await settled(run);
      expect([after, ended, sentTo(run, "t2") === Buffer.from(`${"a".repeat(BEHIND_WRITE_EVENTS)}q`).toString("hex")]).toEqual([after, false, true]);
    }
  }, TEST_MS);

  it("a focus loss behind a layout write disarms the prefix in order: q after it is typed, not a detach; without it, q detaches", async () => {
    for (const focus of [true, false]) {
      const run = await start({ fixture: demo });
      await run.live();
      await run.advance(1);
      let ended = false;
      void run.loop.done.then(() => { ended = true; });
      // every read before the close's write could be answered
      run.type("\x02x");
      run.type("\x02");
      if (focus) {
        run.type("\x1b[O");
        run.type("\x1b[I");
      }
      run.type("q");
      await settled(run);
      expect([focus, ended]).toEqual([focus, !focus]);
      if (focus) expect([sentTo(run, "t1"), sentTo(run, "t2")]).toEqual(["", Buffer.from("q").toString("hex")]);
    }
  }, TEST_MS);

  it("copy mode's search box takes text alike read whole, split at every byte, and a byte at a time, and text after its choice goes on", async () => {
    const search = async (reads: Uint8Array[]) => {
      const run = await Run.start({ fixture: demo });
      try {
        await run.live();
        await run.advance(1);
        for (const [at, read] of reads.entries()) {
          run.host.feed(read);
          if ((reads[at + 1]?.[0] ?? 0) >> 6 === 0b10) await run.advance(1);
          else await settled(run);
        }
        const model = run.loop.model();
        const mode = model.mode;
        return { mode: mode.name === "copy" ? `copy:${mode.phase}:${"field" in mode ? mode.field.graphemes.join("|") : ""}` : mode.name, received: ["t1", "t2"].map((terminal) => sentTo(run, terminal)) };
      } finally {
        await run.close();
      }
    };
    // copy mode, the search box, text with a mark, a ZWJ emoji and CJK; then the search chosen by Enter, and text after it
    for (const text of ["\x02[/e\u0301\u{1F469}\u200D\u{1F4BB}中", "\x02[/ab\rq"]) {
      const bytes = new TextEncoder().encode(text);
      const joined = await search([bytes]);
      expect({ text, outcome: await search([...bytes].map((byte) => Uint8Array.of(byte))) }).toEqual({ text, outcome: joined });
      for (let cut = 1; cut < bytes.length; cut++) expect({ text, cut, outcome: await search([bytes.slice(0, cut), bytes.slice(cut)]) }).toEqual({ text, cut, outcome: joined });
    }
  }, TEST_MS);

  it("a hint label read with hint mode copies its target as when read apart: f then 1, and after scrolling back", async () => {
    const urls = Array.from({ length: 30 }, (_, n) => `https://example.org/${n} 한글 e\u0301\r\n`).join("");
    const hint = async (reads: Uint8Array[]) => {
      const run = await Run.start({ cols: 60, rows: 14, fixture: { build: (core) => place(core, { space: "w", spaceName: "w", tab: "t", tabName: "t" }, urls) } });
      try {
        await run.live();
        await run.advance(1);
        for (const read of reads) {
          run.host.feed(read);
          await settled(run);
        }
        return { mode: run.loop.model().mode, clips: clipsOf(run), received: sentTo(run, "t1") };
      } finally {
        await run.close();
      }
    };
    // hint mode and its label; then the same after moving the copy cursor up past the top (the history scrolls back), and
    // text after the copy closed copy mode
    for (const text of ["\x02[f1", `\x02[${"k".repeat(16)}f2Z`]) {
      const bytes = new TextEncoder().encode(text);
      const joined = await hint([bytes]);
      expect(joined.clips).toHaveLength(1);
      expect(joined.mode).toEqual({ name: "terminal" });
      expect({ text, outcome: await hint([...bytes].map((byte) => Uint8Array.of(byte))) }).toEqual({ text, outcome: joined });
      for (let cut = 1; cut < bytes.length; cut++) expect({ text, cut, outcome: await hint([bytes.slice(0, cut), bytes.slice(cut)]) }).toEqual({ text, cut, outcome: joined });
    }
  }, TEST_MS);

  it("a text field keeps whole graphemes however the reads split them: 129 decomposed letters, a mark read apart, a ZWJ emoji", async () => {
    const field = async (reads: (string | Uint8Array)[]) => {
      const run = await Run.start({ fixture: demo });
      try {
        await run.live();
        await run.advance(1);
        // rename the focused pane: a one-line field that opens with the pane's name, as herdr's; what the reads add is compared
        run.type("\x02P");
        await settled(run);
        const fieldOf = () => {
          const top = run.loop.model().overlays.at(-1);
          return top && "field" in top ? top.field.graphemes : null;
        };
        const opened = fieldOf()?.length ?? 0;
        for (const read of reads) {
          run.host.feed(read);
          await settled(run);
        }
        return fieldOf()?.slice(opened) ?? null;
      } finally {
        await run.close();
      }
    };
    const accented = "e\u0301".repeat(129);
    expect((await field([accented]))?.length).toBe(129);
    expect((await field(Array.from(accented)))?.length).toBe(129);
    // the mark in a read of its own joins its letter, and one Backspace takes both
    expect(await field(["e", "\u0301"])).toEqual(["e\u0301"]);
    expect(await field(["e", "\u0301", "\x7f"])).toEqual([]);
    const emoji = new TextEncoder().encode("\u{1F469}\u200D\u{1F4BB}");
    expect(await field([...emoji].map((byte) => Uint8Array.of(byte)))).toEqual(["\u{1F469}\u200D\u{1F4BB}"]);
  }, TEST_MS);

  it("quit detaches within its bound when the core never answers", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    run.muted = true;
    let ended = false;
    void run.loop.done.then(() => { ended = true; });
    await run.keys("ctrl+b,q");
    await run.advance(QUIT_BOUND_MS - 100);
    expect(ended).toBe(false);
    await run.advance(200);
    expect(ended).toBe(true);
    expect(await run.loop.done).toEqual({ kind: "quit" });
    expect(run.sent.filter((frame) => frame.kind === FRAME_CLOSE).length).toBeGreaterThanOrEqual(3);
  }, TEST_MS);

  it("hang-up exits: CLOSE on every channel, the process ends within its bound, nothing is written after", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    // a frame pass is owed at the hang-up, and the core answers no CLOSE: the end comes by the bound, still drawing nothing
    run.core.program("t1").output("drawn\r\n");
    await run.settle();
    run.core.program("t1").output("owed\r\n");
    await run.settle();
    run.muted = true;
    run.host.hangUp();
    const attempts = run.host.writeAttempts();
    const writes = run.loop.report().writes;
    await run.advance(3_000);
    expect(await run.loop.done).toEqual({ kind: "gone", why: "hangup" });
    expect(run.host.exitCode).toBe(129);
    expect(run.host.writeAttempts()).toBe(attempts);
    expect(run.loop.report().writes).toBe(writes);
    expect(run.sent.filter((frame) => frame.kind === FRAME_CLOSE).length).toBe(3);
  }, TEST_MS);

  it("a terminal gone at the entry's first write: the screen goes no further, ends as gone, and the entry gives the terminal back", async () => {
    const folder = mkdtempSync(join(process.env["TMPDIR"] || tmpdir(), "loop-"));
    const socket = join(folder, "hc.sock");
    const listener = await oneTab(1).listen(socket);
    try {
      const host = new HeadlessHost();
      host.failWrites("EIO");
      const clock = new ManualClock();
      const loop = startLoop({ host, clock, socket, keys: undefined });
      const ended: { how: LoopEnd | null } = { how: null };
      void loop.done.then((how) => { ended.how = how; });
      /** turns of the event loop (the socket's own) until `done` holds, at most SETTLE_TURNS */
      const turns = async (done: () => boolean) => {
        for (let turn = 0; turn < SETTLE_TURNS && !done(); turn++) await new Promise<void>((resolve) => setImmediate(resolve));
      };
      await turns(() => host.writeAttempts() > 0);
      expect(host.log()).toEqual(["raw on"]);
      // the closing is bounded on the loop's clock
      clock.current = QUIT_BOUND_MS;
      clock.fireDue();
      await turns(() => ended.how !== null);
      const how = ended.how;
      expect(how).toEqual({ kind: "gone", why: "write-failed" });
      if (how?.kind !== "gone") return;
      const said = ending(how, { path: socket, session: "test" });
      expect([said.leave, said.exit]).toEqual([true, EXIT_FAILED]);
      host.leave();
      expect([host.log(), host.writeAttempts(), loop.report().passes, clock.armed()]).toEqual([["raw on", "raw off"], 1, 0, 0]);
    } finally {
      await listener.close();
      rmSync(folder, { recursive: true, force: true });
    }
  }, TEST_MS);

  it("another pane's first paint delays nothing typed: a key read while that pane drains reaches the focused live pane at once, and stays there", async () => {
    const core = oneTab(2);
    const run = await start({ core });
    await run.live();
    await run.advance(1);
    // a third pane joins the shown tab: once its first paint is drawn, the loop reads stdin before that pane goes live
    place(core, { space: "w", spaceName: "w", tab: "t", tabName: "t" }, "pane 2\r\n");
    for (let waited = 0; run.host.timers() === 0 && waited < 1_000; waited++) await run.advance(1);
    expect(run.host.timers()).toBe(1);
    run.type("k");
    await run.settle();
    expect(run.core.program("t1").receivedHex()).toBe("6b");
    run.loop.dispatch({ type: "select", target: { kind: "pane", id: "t2" }, at: run.clock.current });
    await run.advance(100);
    await run.live();
    expect(["t1", "t2", "t3"].map((terminal) => run.core.program(terminal).receivedHex())).toEqual(["6b", "", ""]);
  }, TEST_MS);

  it("flood does not delay input: a key typed into one pane leaves in its read's turn while another pane floods", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    run.loop.dispatch({ type: "select", target: { kind: "pane", id: "t2" }, at: run.clock.current });
    await run.advance(1);
    run.core.program("t1").output(megabyte("flooding\r\n"));
    await run.advance(1);
    const passes = run.loop.report().passes;
    const sent = run.sent.length;
    run.type("k");
    const data = framesOf(run, FRAME_DATA, sent);
    expect(data.map((frame) => [frame.channel, Buffer.from(frame.payload).toString()])).toEqual([[channelOf(run, "t2"), "k"]]);
    expect(run.loop.report().passes).toBe(passes);
  }, TEST_MS);

  it("directional focus: the prefix and l move to the pane on that side of the drawn tree, and the next key goes there", async () => {
    const run = await start({ fixture: demo });
    await run.live();
    await run.keys("ctrl+b,l");
    expect(run.loop.model().focus.panes["t-main"]).toBe("t2");
    await run.keys("ctrl+b,l");
    expect(run.loop.model().focus.panes["t-main"]).toBe("t2");
    await run.keys("z");
    await run.advance(20);
    expect([run.core.program("t1").receivedHex(), run.core.program("t2").receivedHex()]).toEqual(["", Buffer.from("z").toString("hex")]);
    await run.keys("ctrl+b,h");
    expect(run.loop.model().focus.panes["t-main"]).toBe("t1");
  }, TEST_MS);

  it("zoom: a zoom of a pane without the focus moves the focus to it, and what is typed reaches only that pane", async () => {
    const run = await start({ core: oneTab(2) });
    await run.live();
    expect(run.loop.model().focus.panes["t"] ?? "t1").toBe("t1");
    const root = { split: "right", ratio: 0.5, first: { leaf: "t1" }, second: { leaf: "t2" } };
    await run.loop.link.call("doc.set", { name: OVIS_LAYOUT_DOC, value: { schema: 1, workspaces: [{ id: "w", tabs: [{ id: "t", root, zoomed: "t2" }] }] }, version: 0 });
    await run.advance(1_000);
    expect([run.loop.panes.view("t1")?.covered, run.loop.panes.view("t2")?.covered]).toEqual([true, false]);
    await run.live();
    await run.advance(1);
    await run.keys("k");
    await run.advance(20);
    expect([run.core.program("t1").receivedHex(), run.core.program("t2").receivedHex()]).toEqual(["", Buffer.from("k").toString("hex")]);
    expect(run.loop.model().notices.map((notice) => notice.code)).not.toContain("input_refused");
  }, TEST_MS);

  it("zoom: text after a focus move under a zoom reaches the newly zoomed live pane, in one read as in two", async () => {
    /** what each program received after `reads`, with t2 zoomed and cycle_pane_next on prefix+y */
    const outcome = async (reads: string[]) => {
      const core = oneTab(2);
      const root = { split: "right", ratio: 0.5, first: { leaf: "t1" }, second: { leaf: "t2" } };

      const run = await Run.start({ core });
      try {
        await run.live();
        await run.loop.link.call("doc.set", { name: OVIS_LAYOUT_DOC, value: { schema: 1, workspaces: [{ id: "w", tabs: [{ id: "t", root, zoomed: "t2" }] }] }, version: 0 });
        await settled(run);
        run.loop.dispatch({ type: "keys", keys: { cycle_pane_next: "prefix+y" }, at: run.clock.current });
        await run.advance(1);
        for (const read of reads) {
          run.type(read);
          await run.advance(20);
        }
        return { reads, received: [run.core.program("t1").receivedHex(), run.core.program("t2").receivedHex()] };
      } finally {
        await run.close();
      }
    };
    const received = [Buffer.from("k").toString("hex"), ""];
    expect(await outcome(["\x02yk"])).toEqual({ reads: ["\x02yk"], received });
    expect(await outcome(["\x02y", "k"])).toEqual({ reads: ["\x02y", "k"], received });
  }, TEST_MS);
});

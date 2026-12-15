import { expect, it, jest, spyOn } from "bun:test";
import * as herdr from "../herdr/client.ts";
import { useStatusFixtures, handlers } from "./status.fake.ts";

const { hub, root } = useStatusFixtures();

const rule = "─".repeat(60);
// Agy 1.5.31 back at its prompt while a background command it started runs, and at work on a turn, as drawn
const atRest = ["● Started the evaluation in the background.", rule, ">", rule, "  ● [15:32:48] python3 -u evaluate.py running", rule, "? for shortcuts            auto · Gemini 4 Neon · high · 1 task(s) · /tasks", ""].join("\n");
const atWork = ["⠋ Thinking", rule, ">", rule, "esc to cancel              auto · Gemini 4 Neon · high · 1 task(s) · /tasks", ""].join("\n");
const pane = (status: string) => ({ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", agent: "agy", agent_status: status, cwd: root });

it("shows an Agy back at its prompt done with its turn while herdr-core reads it working, and at work while its screen is", async () => {
  const h = hub();
  let screen = atRest;
  const reads = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen }) as never);
  const shown = async () => (await h.snapshot()).panes[0]!.agent_status;
  try {
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    await h.status.agyLooks();
    // its turn over, as a turn herdr reads at rest is
    expect(await shown()).toBe("done");
    // herdr-core reads it done: the looks end, and a new turn read working looks again, at a screen at work now
    h.herdrSays(pane("done"));
    handlers.onStatus("w1:p1", "done", "agy");
    screen = atWork;
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    await h.status.agyLooks();
    expect(await shown()).toBe("working");
    // a dialog's keys or a screen that tells neither leaves herdr's word
    screen = ["Run this command?", "> 1. Yes", "  ↑/↓ Navigate · tab Amend"].join("\n");
    handlers.onStatus("w1:p1", "done", "agy");
    handlers.onStatus("w1:p1", "working", "agy");
    await h.status.agyLooks();
    expect(await shown()).toBe("working");
  } finally { reads.mockRestore(); }
});

it("reads no other agent's screen, and a screen that cannot be read leaves herdr's word", async () => {
  const h = hub();
  const reads = spyOn(herdr, "paneRead").mockImplementation(async () => { throw new Error("pane gone"); });
  try {
    h.herdrSays({ ...pane("working"), agent: "codex" });
    handlers.onStatus("w1:p1", "working", "codex");
    await h.status.agyLooks();
    expect(reads).not.toHaveBeenCalled();
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    await h.status.agyLooks();
    expect(reads).toHaveBeenCalled();
    expect((await h.snapshot()).panes[0]!.agent_status).toBe("working");
  } finally { reads.mockRestore(); }
});

/** paneRead held open: each read waits until the case answers it, in any order */
function heldReads() {
  const waiting: { answer: (text: string) => void; fail: () => void }[] = [];
  const reads = spyOn(herdr, "paneRead").mockImplementation(() => new Promise((resolve, reject) => {
    waiting.push({ answer: (text) => resolve({ text } as never), fail: () => reject(new Error("pane gone")) });
  }) as never);
  return { waiting, reads };
}

it("drops the rest once a later read fails or tells neither, and follows herdr's working", async () => {
  jest.useFakeTimers();
  const h = hub();
  const { waiting, reads } = heldReads();
  const shown = async () => (await h.snapshot()).panes[0]!.agent_status;
  try {
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    waiting[0]!.answer(atRest);
    await h.status.agyLooks();
    expect(await shown()).toBe("done");
    // the next look's read fails: herdr's word again
    jest.advanceTimersByTime(2_000);
    waiting[1]!.fail();
    await h.status.agyLooks();
    expect(await shown()).toBe("working");
    // at rest again, then a screen that tells neither (a dialog's keys)
    jest.advanceTimersByTime(2_000);
    waiting[2]!.answer(atRest);
    await h.status.agyLooks();
    expect(await shown()).toBe("done");
    jest.advanceTimersByTime(2_000);
    waiting[3]!.answer(["Run this command?", "> 1. Yes", "  ↑/↓ Navigate · tab Amend"].join("\n"));
    await h.status.agyLooks();
    expect(await shown()).toBe("working");
  } finally { reads.mockRestore(); jest.useRealTimers(); }
});

it("takes only the newest read of a turn: one an earlier turn began, or an older one of this turn, answering late changes nothing", async () => {
  jest.useFakeTimers();
  const h = hub();
  const { waiting, reads } = heldReads();
  const shown = async () => (await h.snapshot()).panes[0]!.agent_status;
  try {
    // a turn's read still out when the turn ends and the next begins at work
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    handlers.onStatus("w1:p1", "done", "agy");
    handlers.onStatus("w1:p1", "working", "agy");
    waiting[1]!.answer(atWork);
    waiting[0]!.answer(atRest);
    await h.status.agyLooks();
    expect(await shown()).toBe("working");
    // two reads of this turn out at once, the newer answering first
    jest.advanceTimersByTime(2_000);
    waiting[2]!.answer(atRest);
    await h.status.agyLooks();
    expect(await shown()).toBe("done");
    jest.advanceTimersByTime(2_000);
    jest.advanceTimersByTime(2_000);
    waiting[4]!.answer(atWork);
    waiting[3]!.answer(atRest);
    await h.status.agyLooks();
    expect(await shown()).toBe("working");
  } finally { reads.mockRestore(); jest.useRealTimers(); }
});

it("ends the looks of a pane that closed, moved or runs another agent: their timers stop and a read still out changes nothing", async () => {
  jest.useFakeTimers();
  const h = hub();
  const { waiting, reads } = heldReads();
  const shown = async () => (await h.snapshot()).panes[0]!.agent_status;
  try {
    // closed with a read out, then an Agy at work in a pane of that id again
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    handlers.onPaneClosed("w1:p1");
    jest.advanceTimersByTime(10_000);
    expect(waiting).toHaveLength(1);
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    waiting[0]!.answer(atRest);
    waiting[1]!.answer(atWork);
    await h.status.agyLooks();
    expect(await shown()).toBe("working");
    // moved to another id with a read out: the old id's looks end; the new one is looked at once read working
    jest.advanceTimersByTime(2_000);
    handlers.onPaneMoved("w1:p1", "w1:p2", "working");
    waiting[2]!.answer(atRest);
    await h.status.agyLooks();
    jest.advanceTimersByTime(10_000);
    expect(waiting).toHaveLength(3);
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    waiting[3]!.answer(atWork);
    await h.status.agyLooks();
    expect(await shown()).toBe("working");
    // another agent in the pane with an Agy read out: no rest, and no more looks
    jest.advanceTimersByTime(2_000);
    h.herdrSays({ ...pane("working"), agent: "codex" });
    handlers.onStatus("w1:p1", "working", "codex");
    waiting[4]!.answer(atRest);
    await h.status.agyLooks();
    jest.advanceTimersByTime(10_000);
    expect(waiting).toHaveLength(5);
    expect(await shown()).toBe("working");
  } finally { reads.mockRestore(); jest.useRealTimers(); }
});

it("ends the looks of an Agy pane a fresh snapshot no longer has, its close never heard, but not on an older snapshot answering late", async () => {
  jest.useFakeTimers();
  const h = hub();
  const { waiting, reads } = heldReads();
  try {
    // closed while lifecycle delivery was down: the next snapshot has no such pane, and no close comes
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    h.herdrSays();
    await h.snapshot();
    jest.advanceTimersByTime(10_000);
    expect(waiting).toHaveLength(1);
    waiting[0]!.answer(atRest);
    await h.status.agyLooks();
    // a snapshot read before an Agy began at work there, answering after: the newer looks go on
    const land = await h.heldSnapshot();
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    await land();
    jest.advanceTimersByTime(2_000);
    expect(waiting).toHaveLength(3);
  } finally { reads.mockRestore(); jest.useRealTimers(); }
});

it("stops the last herdr's looks when herdr is replaced, again and again, so a pane of the same id is looked at once", async () => {
  jest.useFakeTimers();
  let identity = "first";
  const h = hub(undefined, undefined, undefined, () => identity);
  const { waiting, reads } = heldReads();
  const shown = async () => (await h.snapshot()).panes[0]!.agent_status;
  try {
    h.herdrSays(pane("working"));
    await h.snapshot();
    expect(waiting).toHaveLength(1);
    // each round: the last herdr's read still out when a new herdr names a pane of that id at work
    for (const next of ["second", "third", "fourth"]) {
      const before = waiting.length;
      identity = next;
      await h.snapshot();
      expect(waiting).toHaveLength(before + 1);
      jest.advanceTimersByTime(10_000);
      // one look every 2 s, the new herdr's alone
      expect(waiting).toHaveLength(before + 6);
      // the new herdr's reads at work; the last herdr's read, still out, answering at rest after them changes nothing
      for (const read of waiting.slice(before)) read.answer(atWork);
      await h.status.agyLooks();
      waiting[before - 1]!.answer(atRest);
      for (let turn = 0; turn < 10; turn++) await Promise.resolve();
      expect(await shown()).toBe("working");
      // a read of this herdr left out for the next replacement
      jest.advanceTimersByTime(2_000);
    }
  } finally { reads.mockRestore(); jest.useRealTimers(); }
});

it("stops every look when the status hub stops, and a read still out changes nothing", async () => {
  jest.useFakeTimers();
  const h = hub();
  const { waiting, reads } = heldReads();
  try {
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    expect(waiting).toHaveLength(1);
    const frames = h.last();
    h.status.collector.stop();
    jest.advanceTimersByTime(10_000);
    expect(waiting).toHaveLength(1);
    waiting[0]!.answer(atRest);
    await h.status.agyLooks();
    expect(h.last()).toEqual(frames);
  } finally { reads.mockRestore(); jest.useRealTimers(); }
});

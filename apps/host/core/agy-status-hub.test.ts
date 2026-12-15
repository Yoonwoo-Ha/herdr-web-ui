import { describe, expect, it, jest, setSystemTime, spyOn } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as taskSession from "../panes/agent-task-session.ts";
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

describe("the done alert of an Agy back at its prompt, apart from what its sidebar shows", () => {
  let ledgers = 0;
  /** an Agy session ledger, its task lines written as Agy writes them: created_at to the second */
  function ledger() {
    const path = join(root, `agy-ledger-${++ledgers}.jsonl`);
    let step = 0;
    const line = (type: string, status: string, content: string) =>
      appendFileSync(path, `${JSON.stringify({ step_index: ++step, type, status, created_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), content })}\n`);
    writeFileSync(path, "");
    return {
      path,
      prompt: () => line("USER_INPUT", "DONE", "<USER_REQUEST>\nrun it in the background\n</USER_REQUEST>"),
      started: (id: string) => line("GENERIC", "RUNNING", `Tool is running as a background task with task id: ${id}\nTask Description: python3 -u evaluate.py`),
      finished: (id: string) => line("SYSTEM_MESSAGE", "DONE", `<SYSTEM_MESSAGE>\n[Message] timestamp=${new Date().toISOString()} sender=${id} priority=MESSAGE_PRIORITY_HIGH content=Task id "${id}" finished with result:\nCommand exited with code 0.\n</SYSTEM_MESSAGE>`),
    };
  }
  /** the lookup of the pane's session, held until the case lets it answer */
  function heldLookup(path: string | null) {
    const answer = Promise.withResolvers<void>();
    const spy = spyOn(taskSession, "resolveAgentTasks").mockImplementation(async () => { await answer.promise; return path === null ? null : { path, started: null, owner: null }; });
    return { spy, answer: () => answer.resolve() };
  }
  const settle = async (h: ReturnType<typeof hub>) => { await h.status.agyLooks(); for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };

  it("holds the alert while the task count is not read yet, though the sidebar shows the rest, and alerts done once when the task ends", async () => {
    jest.useFakeTimers();
    const agy = ledger();
    agy.prompt();
    agy.started("s1/task-1");
    // the hub takes the lookup when it is made
    const lookup = heldLookup(agy.path);
    const h = hub();
    const reads = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: atRest }) as never);
    try {
      h.herdrSays(pane("working"));
      handlers.onStatus("w1:p1", "working", "agy");
      await settle(h);
      // the sidebar shows the rest at once; the alert waits on the count
      expect(h.last().status).toBe("done");
      expect(h.alerts.filter((told) => told === "done")).toEqual([]);
      expect(lookup.spy).toHaveBeenCalled();
      lookup.answer();
      await settle(h);
      // counted at work: the wait holds the alert, never a done before
      expect(h.alerts.filter((told) => told === "done")).toEqual([]);
      expect(h.last().bg).toBe(true);
      // the task ends: its wait's grace over, done is alerted once
      agy.finished("s1/task-1");
      h.status.taskAgents.poll("w1:p1");
      setSystemTime(new Date(Date.now() + 61_000));
      jest.advanceTimersByTime(1_000);
      await settle(h);
      expect(h.alerts.filter((told) => told === "done")).toEqual(["done"]);
    } finally { reads.mockRestore(); lookup.spy.mockRestore(); setSystemTime(); jest.useRealTimers(); }
  });

  /** an Agy at work, then back at its prompt, its session's lookup held */
  async function restedWithLookup(path: string | null, identity?: () => string | null) {
    jest.useFakeTimers();
    const lookup = heldLookup(path);
    const h = hub(undefined, undefined, undefined, identity);
    let screen = atRest;
    const reads = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: screen }) as never);
    h.herdrSays(pane("working"));
    handlers.onStatus("w1:p1", "working", "agy");
    await settle(h);
    expect(lookup.spy).toHaveBeenCalled();
    expect(h.alerts.filter((told) => told === "done")).toEqual([]);
    return { h, lookup, setScreen: (text: string) => { screen = text; },
      restore: () => { reads.mockRestore(); lookup.spy.mockRestore(); setSystemTime(); jest.useRealTimers(); } };
  }
  const dones = (h: ReturnType<typeof hub>) => h.alerts.filter((told) => told === "done").length;
  const later = async (h: ReturnType<typeof hub>, ms: number) => { setSystemTime(new Date(Date.now() + ms)); jest.advanceTimersByTime(1_000); await settle(h); };

  it("alerts a turn that started no task done once its count is read as none", async () => {
    const agy = ledger();
    agy.prompt();
    const { h, lookup, restore } = await restedWithLookup(agy.path);
    try {
      lookup.answer();
      await settle(h);
      expect(dones(h)).toBe(1);
      // nothing more later
      await later(h, 61_000);
      expect(dones(h)).toBe(1);
    } finally { restore(); }
  });

  it("lets a held alert go when its count stays unread a minute, a lookup that failed or one that never answers, so it is never lost", async () => {
    const failed = await restedWithLookup(null);
    try {
      failed.lookup.answer();
      await settle(failed.h);
      await later(failed.h, 30_000);
      expect(dones(failed.h)).toBe(0);
      await later(failed.h, 31_000);
      expect(dones(failed.h)).toBe(1);
    } finally { failed.restore(); }
    const slow = await restedWithLookup(ledger().path);
    try {
      await later(slow.h, 30_000);
      expect(dones(slow.h)).toBe(0);
      await later(slow.h, 31_000);
      expect(dones(slow.h)).toBe(1);
      // the count read after that changes nothing more
      slow.lookup.answer();
      await settle(slow.h);
      expect(dones(slow.h)).toBe(1);
    } finally { slow.restore(); }
  });

  it("alerts no rest of a turn a new one took over, of a closed pane, or of a replaced herdr", async () => {
    // a new turn at work before the count is read: its rest held, nothing alerted done
    const agy = ledger();
    agy.prompt();
    const turn = await restedWithLookup(agy.path);
    try {
      turn.setScreen(atWork);
      jest.advanceTimersByTime(2_000);
      await settle(turn.h);
      expect(turn.h.last().status).toBe("working");
      turn.lookup.answer();
      await later(turn.h, 61_000);
      expect(dones(turn.h)).toBe(0);
    } finally { turn.restore(); }
    const closed = await restedWithLookup(ledger().path);
    try {
      handlers.onPaneClosed("w1:p1");
      closed.lookup.answer();
      await later(closed.h, 61_000);
      expect(dones(closed.h)).toBe(0);
    } finally { closed.restore(); }
    let identity = "first";
    const replaced = await restedWithLookup(ledger().path, () => identity);
    try {
      identity = "second";
      replaced.h.herdrSays();
      await replaced.h.snapshot();
      replaced.lookup.answer();
      await later(replaced.h, 61_000);
      expect(dones(replaced.h)).toBe(0);
    } finally { replaced.restore(); }
  });

  it("holds the alert a minute after a lookup the snapshot refresh saw fail, as it does one not read yet", async () => {
    jest.useFakeTimers();
    const lookup = spyOn(taskSession, "resolveAgentTasks").mockResolvedValue(null);
    const h = hub();
    const reads = spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: atRest }) as never);
    try {
      h.herdrSays(pane("working"));
      handlers.onStatus("w1:p1", "working", "agy");
      await settle(h);
      await h.status.taskAgents.refresh([pane("working") as never]);
      expect(h.status.taskAgents.countRead("w1:p1", "agy")).toBeNull();
      await later(h, 1_000);
      expect(dones(h)).toBe(0);
      await later(h, 60_000);
      expect(dones(h)).toBe(1);
    } finally { reads.mockRestore(); lookup.mockRestore(); setSystemTime(); jest.useRealTimers(); }
  });

  it("alerts a turn done once though its count, read after the minute, finds a task: its wait, its end and Agy going on alert nothing more, until the person's next prompt", async () => {
    const agy = ledger();
    agy.prompt();
    agy.started("s1/task-1");
    const rest = await restedWithLookup(agy.path);
    const { h } = rest;
    try {
      await later(h, 61_000);
      expect(dones(h)).toBe(1);
      const alerted = h.alerts.length;
      // the count read late finds the task running, then it ends: no working, no second done
      rest.lookup.answer();
      await settle(h);
      expect(h.last().bg).toBe(true);
      agy.finished("s1/task-1");
      h.status.taskAgents.poll("w1:p1");
      await later(h, 61_000);
      // Agy goes on with the task's notice and comes back to its prompt: the same turn of the person's
      rest.setScreen(atWork);
      jest.advanceTimersByTime(2_000);
      await settle(h);
      rest.setScreen(atRest);
      jest.advanceTimersByTime(2_000);
      await settle(h);
      expect(h.alerts.slice(alerted)).toEqual([]);
      // the person's next prompt is a turn of its own: alerted at work, and done once at rest
      await later(h, 1_000);
      agy.prompt();
      rest.setScreen(atWork);
      jest.advanceTimersByTime(2_000);
      await settle(h);
      rest.setScreen(atRest);
      jest.advanceTimersByTime(2_000);
      await settle(h);
      expect(h.alerts.slice(alerted)).toEqual(["working", "done"]);
    } finally { rest.restore(); }
  });

  it("alerts a question Agy asks after a turn alerted early", async () => {
    const agy = ledger();
    agy.prompt();
    agy.started("s1/task-1");
    const rest = await restedWithLookup(agy.path);
    const { h } = rest;
    try {
      await later(h, 61_000);
      rest.lookup.answer();
      await settle(h);
      const alerted = h.alerts.length;
      handlers.onStatus("w1:p1", "blocked", "agy");
      await settle(h);
      expect(h.alerts.slice(alerted)).toContain("blocked");
    } finally { rest.restore(); }
  });

  /** after an early done its count is read, finding the task of that turn, which then ends and holds nothing more */
  async function earlyDoneRead() {
    const agy = ledger();
    agy.prompt();
    agy.started("s1/task-1");
    const rest = await restedWithLookup(agy.path);
    await later(rest.h, 61_000);
    expect(dones(rest.h)).toBe(1);
    rest.lookup.answer();
    await settle(rest.h);
    agy.finished("s1/task-1");
    rest.h.status.taskAgents.poll("w1:p1");
    await settle(rest.h);
    return { agy, ...rest, alerted: rest.h.alerts.length };
  }
  /** the person's prompt, then Agy at work and back at its prompt, each look 2 s apart */
  async function promptedTurn(rest: Awaited<ReturnType<typeof earlyDoneRead>>, write = true) {
    if (write) rest.agy.prompt();
    rest.setScreen(atWork);
    jest.advanceTimersByTime(2_000);
    await settle(rest.h);
    rest.setScreen(atRest);
    jest.advanceTimersByTime(2_000);
    await settle(rest.h);
  }

  it("alerts the person's next prompt typed in the second the early done went out, as Agy records it, to the second", async () => {
    const rest = await earlyDoneRead();
    try {
      // 100 ms on, in the same second (Agy's USER_INPUT carries no milliseconds)
      const now = Date.now();
      setSystemTime(new Date(now + Math.min(100, 999 - (now % 1000))));
      expect(Math.floor(Date.now() / 1000)).toBe(Math.floor(now / 1000));
      await promptedTurn(rest);
      expect(rest.h.alerts.slice(rest.alerted)).toEqual(["working", "done"]);
    } finally { rest.restore(); }
  });

  it("keeps the turn alerted early quiet on a late read of its own prompt and on Agy going on alone, and alerts each prompt after it", async () => {
    const rest = await earlyDoneRead();
    try {
      // the turn's own prompt read again late, and Agy going on with the task's notice: nothing
      rest.h.status.taskAgents.poll("w1:p1");
      await promptedTurn(rest, false);
      expect(rest.h.alerts.slice(rest.alerted)).toEqual([]);
      // two prompts in a row, each a turn of its own
      await promptedTurn(rest);
      expect(rest.h.alerts.slice(rest.alerted)).toEqual(["working", "done"]);
      await later(rest.h, 1_000);
      await promptedTurn(rest);
      expect(rest.h.alerts.slice(rest.alerted)).toEqual(["working", "done", "working", "done"]);
    } finally { rest.restore(); }
  });
});

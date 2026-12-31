import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry, Pane } from "../wire/v1.ts";
import type { Chats } from "./chats.ts";
import { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";

const pane: Pane = { kind: "pane", id: "p", agent: { id: "claude", name: "Claude Code" }, status: "working", title: "Fix", folder: "/shop" };
const suggesting = await Bun.file(join(import.meta.dir, "../agents/claude/recordings/2.1.311-suggestion-119.ansi")).text();
afterEach(() => { setSystemTime(); });

/** What the list tells of the pane once it was looked at. */
async function told(entries: Entry[], status: Pane["status"], since?: number): Promise<Pane> {
  const rests = new Rests({ screen: async () => suggesting } as unknown as Runtime, { last: async () => ({ entries }) } as unknown as Chats);
  return (await rests.of([{ ...pane, status, ...since ? { since } : {} }], new Map([["p", "1"]])))[0]!;
}
const asked: Entry = { type: "user", id: "1", at: 1_000, text: "Fix it", files: [] };
const said: Entry = { type: "text", id: "2", at: 2_000, text: "I looked.\n\n- **Done**: see [the test](a.ts)\n\n```sh\nrm x\n```\n" };

it("tells since when an agent rests, its last words and what it proposes", async () => {
  expect(await told([asked, said], "idle")).toEqual({ ...pane, status: "idle", since: 2_000, said: "Done: see the test", suggestion: expect.stringMatching(/\w/) });
  expect(await told([asked, said], "idle", 3_000)).toMatchObject({ since: 3_000 });
  expect(await told([asked, { ...said, text: "Here:\n\n![report \\[1\\].png](</tmp/report (1).png>)" }], "idle")).toMatchObject({ said: "report [1].png" });
});

it("tells of an agent at work only since when: its words are not the last ones yet", async () => {
  expect(await told([asked, said], "working")).toEqual({ ...pane, since: 1_000 });
});

it("tells of an agent at work since when by a person's last word before the end of its record that was read, where that end has none", async () => {
  const since = async (entries: Entry[]): Promise<number | undefined> => {
    const rests = new Rests({ screen: async () => suggesting } as unknown as Runtime, { last: async () => ({ entries, wrote: 500 }) } as unknown as Chats);
    return (await rests.of([{ ...pane, status: "working" }], new Map([["p", "1"]])))[0]!.since;
  };
  expect([await since([said]), await since([asked, said])]).toEqual([500, 1_000]);
});

it("says that an error ended the turn, and with which words", async () => {
  expect(await told([asked, said, { type: "note", id: "3", at: 4_000, text: "API Error: 529 overloaded", failed: true }], "idle")).toMatchObject({ since: 4_000, failed: true, said: "API Error: 529 overloaded" });
  expect(await told([asked, said, { type: "note", id: "3", at: 4_000, text: "Compacted" }], "idle")).not.toHaveProperty("failed");
});

it("tells that a turn is over by the record alone where the runtime knows nothing of the agent, and nothing of the end of an earlier conversation that is opened there", async () => {
  let record: { entries: Entry[]; over?: true } = { entries: [asked] };
  const rests = new Rests({ screen: async () => "" } as unknown as Runtime, { last: async () => record } as unknown as Chats), failed: Entry = { type: "note", id: "3", at: Date.now() + 5_000, text: "The stream broke off", failed: true };
  const told = async (status: Pane["status"], mark: string): Promise<Pane> => (await rests.of([{ ...pane, agent: { id: "codex", name: "Codex" }, status }], new Map([["p", mark]])))[0]!;
  await told("working", "1");
  record = { entries: [asked, failed], over: true };
  expect(await told("unknown", "2")).toMatchObject({ status: "done", failed: true, said: "The stream broke off" });
  record = { entries: [asked, { ...failed, at: 4_000 }], over: true };
  // also once a record would have the turn that came last
  setSystemTime(Date.now() + 60_000);
  expect(await told("unknown", "3")).toEqual({ ...pane, agent: { id: "codex", name: "Codex" }, status: "unknown" });
});

it("tells the new last words of an agent that worked while nobody was there, and keeps those of one that was read", async () => {
  let words = "", looks = 0;
  const rests = new Rests({ screen: async () => "" } as unknown as Runtime, { last: async () => { looks++; return { entries: words ? [asked, { ...said, text: words }] : [asked] }; } } as unknown as Chats);
  const now = async (status: Pane["status"], mark: string): Promise<string | undefined> => (await rests.of([{ ...pane, status }], new Map([["p", mark]])))[0]!.said;
  // its record does not have them yet
  expect(await now("done", "1")).toBeUndefined();
  words = "One";
  await now("done", "1");
  // only a first look is waited for
  await Bun.sleep(0);
  expect(await now("done", "1")).toBe("One");
  words = "Two";
  // it rested before anybody asked, so it is not looked at again
  expect([await now("idle", "1"), looks]).toEqual(["One", 2]);
  expect(await now("idle", "2")).toBe("Two");
});

it("does not tell of a turn that it began with the one before, while its record has no more", async () => {
  let entries: Entry[] = [asked, said];
  const rests = new Rests({ screen: async () => "" } as unknown as Runtime, { last: async () => ({ entries }) } as unknown as Chats);
  const since = async (status: Pane["status"]): Promise<number | undefined> => { const of = () => rests.of([{ ...pane, status }], new Map([["p", status]])); await of(); await Bun.sleep(1); return (await of())[0]!.since; };
  try {
    setSystemTime(5_100);
    expect(await since("idle")).toBe(2_000);
    // that it works was seen before the message was, or nobody said one
    expect(await since("working")).toBe(5_100);
    // it asks something in between, and somebody says more on the way: that begins none
    setSystemTime(9_000);
    await since("blocked");
    expect(await since("working")).toBe(5_100);
    await since("idle");
    // the message was there before anybody saw that it works
    entries = [asked, said, { ...asked, id: "3", at: 12_000 }];
    setSystemTime(12_500);
    await since("idle");
    expect(await since("working")).toBe(12_000);
    entries = [...entries, { ...asked, id: "4", at: 16_000 }];
    expect(await since("working")).toBe(12_000);
  } finally { setSystemTime(); }
});

it("tells an agent whose turn is over as at rest while its runtime says that it works, as long as its helpers do", async () => {
  for (const tellsBackground of [undefined, true] as const) {
    const start = Date.now();
    let record: { entries: Entry[]; background?: boolean | "unknown"; over?: true } = { entries: [asked] };
    const rests = new Rests({ screen: async () => "", tellsBackground } as unknown as Runtime, { last: async (_: string, work: boolean) => work ? record : { entries: record.entries } } as unknown as Chats);
    const at = async (second: number): Promise<Pane> => {
      setSystemTime(start + second * 1_000);
      await rests.of([pane], new Map([["p", "1"]]));
      await Bun.sleep(1);
      const now = (await rests.of([pane], new Map([["p", "1"]])))[0]!;
      // that looked again, and is through before the record changes
      await Bun.sleep(1);
      expect(now.status).toBe("working");
      return now;
    };
    expect(await at(0)).toEqual({ ...pane, since: 1_000 });
    // said on the way, and somebody said something too: its turn began when it did
    record = { entries: [asked, said, { ...asked, id: "3", at: 5_000 }, said], background: true };
    expect(await at(6)).toEqual({ ...pane, since: 1_000 });
    record = { entries: [asked, said], background: true, over: true };
    for (const second of [12, 100]) expect((await at(second)).background).toBe(true);
    // what a helper came to begins its next turn, under the same word of the runtime
    record = { entries: [asked, said], background: true };
    expect((await at(103)).background).toBeUndefined();
    // nobody is at it: its runtime tells its end in a moment
    for (const background of [undefined, "unknown"] as const) {
      record = { entries: [asked, said], over: true, ...background && { background } };
      expect((await at(background ? 120 : 110)).background).toBeUndefined();
    }
  }
});

describe("an agent that ends its turn while a command it started goes on", () => {
  const start = Date.now(), running = "2.1.357-background-119.ansi", over = "2.1.311-suggestion-119.ansi", dialog = "2.1.354-model.ansi", typing = "2.1.354-input-bash.ansi";
  /** What the list tells `seconds` after the turn's end, with this on the screen; the record is as it says. */
  function follow(record: { background?: boolean | "unknown"; wakes?: number; entries?: Entry[] }, broken = () => false, agent = pane.agent): (seconds: number, recording: string, status?: Pane["status"], mark?: string) => Promise<Pane> {
    let screen = "";
    const entries = [{ ...asked, at: start }, { ...said, at: start }];
    const rests = new Rests({ screen: async () => { if (broken()) throw new Error("Not now"); return screen; } } as unknown as Runtime, { last: async () => ({ entries, ...record }) } as unknown as Chats);
    return async (seconds, recording, status = "done", mark = "2") => {
      setSystemTime(start + seconds * 1_000);
      screen = await Bun.file(join(import.meta.dir, "../agents/claude/recordings", recording)).text();
      const [told] = await rests.of([{ ...pane, agent, status }], new Map([["p", mark]]));
      // only a first look is waited for
      await Bun.sleep(1);
      return told!;
    };
  }

  it("has not finished before the command has, nor before the turn that its end sets off", async () => {
    const after = follow({ background: true });
    await after(-5, over, "working", "1");
    expect(await after(0, running)).toEqual({ ...pane, status: "working", background: true });
    // also while a dialog or something typed covers what tells it, and where nobody asked for a minute, in which the command ended
    for (const [second, screen] of [[5, running], [20, dialog], [40, typing], [100, over], [109, over]] as const) expect((await after(second, screen)).background).toBe(true);
    expect((await after(110, over, "working", "3")).background).toBeUndefined();

    const covered = follow({ background: true });
    await covered(-5, over, "working", "1");
    for (let second = 0; second < 30; second++) expect((await covered(second, dialog)).background).toBe(true);
  });

  it("has not finished as long as its screen says so, where the turn is too long to read what it started", async () => {
    const after = follow({ background: "unknown" });
    for (const [second, screen] of [[0, running], [5, running], [20, dialog], [40, over], [49, over]] as const) expect((await after(second, screen)).background).toBe(true);
    await after(50, over);
    expect((await after(51, over)).status).toBe("done");
  });

  it("has not finished by its record alone, where neither its screen nor its runtime tells it", async () => {
    const record: Parameters<typeof follow>[0] = { background: true }, after = follow(record, undefined, { id: "opencode", name: "OpenCode" });
    for (const second of [0, 5, 100]) expect((await after(second, over)).background).toBe(true);
    record.background = false;
    await after(105, over);
    expect((await after(116, over)).status).toBe("done");
  });

  it("has not finished while it is to go on by itself at a time it set", async () => {
    const record: Parameters<typeof follow>[0] = { wakes: start + 1_200_000 }, after = follow(record);
    await after(-5, over, "working", "1");
    for (const second of [0, 5]) expect((await after(second, over)).background).toBe(true);
    // its record is not found for a while
    Object.assign(record, { wakes: undefined, entries: [], background: "unknown" });
    for (const second of [10, 100, 1_200, 1_209]) expect((await after(second, dialog)).background).toBe(true);
    expect((await after(1_210, over)).status).toBe("done");

    // somebody took that back, and it is told once, also where the record does not tell what a turn long ago has started
    for (const background of [undefined, "unknown"] as const) {
      const taken: Parameters<typeof follow>[0] = { wakes: start + 1_200_000, ...background && { background } }, then = follow(taken);
      await then(-5, over, "working", "1");
      expect((await then(0, over)).background).toBe(true);
      Object.assign(taken, { wakes: 0 });
      const told: Pane["status"][] = [];
      for (let second = 5; second < 60; second += 1) told.push((await then(second, over)).status);
      expect(told.lastIndexOf("working")).toBeLessThan(15);
      expect(new Set(told)).toEqual(new Set(["working", "done"]));
    }
  });

  it("has finished when nothing follows the command's end, and when half an hour has brought none", async () => {
    let after = follow({ background: true });
    for (const [second, screen] of [[0, running], [1, running], [2, over], [11, over]] as const) expect((await after(second, screen)).background).toBe(true);
    await after(12, over);
    expect(await after(13, over)).toMatchObject({ status: "done", said: "Done: see the test" });

    after = follow({ background: true });
    await after(0, running);
    for (let second = 5; second < 1_800; second += 5) expect((await after(second, running)).background).toBe(true);
    expect((await after(1_800, running)).status).toBe("done");

    let broken = false;
    after = follow({ background: true }, () => broken);
    for (let second = 0; second < 20; second++) await after(second, running);
    broken = true;
    expect((await after(1_799, running)).background).toBe(true);
    expect((await after(1_800, running)).status).toBe("done");
  });

  it("has finished where only what an earlier turn started goes on", async () => {
    const record = { background: true }, after = follow(record);
    await after(0, running);
    expect((await after(1, running)).background).toBe(true);
    record.background = false;
    await after(2, running, "working", "3");
    expect(await after(3, running, "done", "4")).toMatchObject({ status: "done", said: "Done: see the test" });

    // also where the command of this one ended meanwhile
    const both = { background: true }, later = follow(both);
    for (let second = 0; second < 60; second++) expect((await later(second, running)).background).toBe(true);
    both.background = false;
    for (let second = 60; second < 70; second++) expect((await later(second, running)).background).toBe(true);
    await later(75, running);
    expect(await later(76, running)).toMatchObject({ status: "done", said: "Done: see the test" });
  });
});

it("tells the last words of all with the first list, and waits not long for one that does not answer", async () => {
  const panes = Array.from({ length: 30 }, (_, at): Pane => ({ ...pane, id: `p${at}`, status: "idle" }));
  const rests = new Rests({ screen: async () => "" } as unknown as Runtime, { last: async (id: string) => { await (id === "p3" ? new Promise(() => {}) : Bun.sleep(5)); return { entries: [said] }; } } as unknown as Chats);
  const list = await rests.of(panes, new Map(panes.map(({ id }) => [id, "1"])));
  expect(list.filter(({ said: words }) => !words).map(({ id }) => id)).toEqual(["p3"]);
});

it("keeps what somebody looked at, also after a restart, until the agent worked again", async () => {
  const folder = mkdtempSync(join(tmpdir(), "seen-"));
  const runtime = { screen: async () => "", seen: async () => false } as unknown as Runtime;
  let entries = [asked, said], mark = 0, was: Pane["status"] | undefined;
  const start = (): Rests => new Rests(runtime, { last: async () => ({ entries }) } as unknown as Chats, join(folder, "seen.json"));
  let rests = start();
  const status = async (now: Pane["status"]): Promise<Pane["status"]> => {
    if (now !== was) mark++;
    was = now;
    return (await rests.of([{ ...pane, status: now }], new Map([["p", `${mark}`]])))[0]!.status;
  };
  try {
    expect(await status("done")).toBe("done");
    await rests.seen("p", 1_000);
    expect(await status("done")).toBe("done");
    await rests.seen("p", 2_000);
    expect(await status("done")).toBe("idle");
    rests = start();
    expect(await status("done")).toBe("idle");
    // somebody opened a page of its own and closed it, and it did nothing
    for (const now of ["blocked", "working"] as const) expect(await status(now)).toBe(now);
    expect(await status("done")).toBe("idle");
    expect(await status("working")).toBe("working");
    entries = [...entries, { ...said, id: "3", at: 5_000 }];
    expect(await status("done")).toBe("done");
    // of one whose record is not found nobody knows when it ended
    expect(await status("working")).toBe("working");
    entries = [];
    expect(await status("done")).toBe("done");
    await rests.seen("p", null);
    expect(await status("done")).toBe("idle");
    rests = start();
    expect(await status("done")).toBe("idle");
  } finally { rmSync(folder, { recursive: true }); }
});

it("tells of a question that OmO goes on without also once its turn is over, as it stands there still, and looks no more once it is gone", async () => {
  const [pending, plain] = await Promise.all(["pending-56", "working-56"].map((name) => Bun.file(join(import.meta.dir, `../agents/omo/recordings/5.1.188-${name}.ansi`)).text())), start = Date.now();
  let screen = plain!, reads = 0, status: Pane["status"] = "working";
  const rests = new Rests({ kind: "herdr", screen: async () => { reads++; return screen; } } as unknown as Runtime, { sent: new Map(), activity: async () => ({ conversation: "c", state: { working: status === "working", at: start, prompt: start } }) } as unknown as Chats);
  const at = async (seconds: number, now: Pane["status"]): Promise<[Pane["status"], number | undefined]> => {
    setSystemTime(start + seconds * 1_000);
    status = now;
    const told = async (): Promise<Pane> => (await rests.of([{ ...pane, agent: { id: "omo", name: "OmO" }, status }], new Map([["p", status]])))[0]!;
    await told();
    await Bun.sleep(1);
    const given = await told();
    return [given.status, given.asks];
  };
  expect(await at(0, "working")).toEqual(["working", undefined]);
  screen = pending!;
  expect([await at(3, "working"), await at(6, "done"), await at(60, "done")]).toEqual([["working", 1], ["done", 1], ["done", 1]]);
  screen = plain!;
  expect(await at(63, "done")).toEqual(["done", undefined]);
  reads = 0;
  for (const later of [70, 80, 90]) await at(later, "done");
  expect(reads).toBe(0);
});

it("tells how many questions an agent asks and goes on without, for as long as its screen shows them", async () => {
  const [asking, open, none] = await Promise.all(["aside", "aside-open", "input-idle"].map((name) => Bun.file(join(import.meta.dir, `../agents/codex/recordings/0.179.0-${name}.ansi`)).text()));
  const start = Date.now(), codex = { ...pane, agent: { id: "codex", name: "Codex" }, since: 5 };
  let screen = none!, reads = 0, records = 0;
  const rests = new Rests({ screen: async () => { reads++; return screen; } } as unknown as Runtime, { last: async () => { records++; return { entries: [asked] }; } } as unknown as Chats);
  const at = async (seconds: number, status: Pane["status"] = "working", mark = "1"): Promise<number | undefined> => {
    setSystemTime(start + seconds * 1_000);
    const now = async (): Promise<Pane[]> => await rests.of([{ ...codex, status }], new Map([["p", mark]]));
    await now();
    await Bun.sleep(1);
    const [given] = await now();
    await Bun.sleep(1);
    return given!.asks;
  };
  expect(await at(0)).toBeUndefined();
  screen = asking!;
  // it is looked at every few seconds and no more, and its record not at all
  expect([await at(2), await at(6), reads, records]).toEqual([undefined, 1, 2, 0]);
  // whoever has it open at the PC covers the count: it still waits
  screen = open!;
  expect(await at(12)).toBe(1);
  screen = asking!.replace("1 question", "2 questions");
  expect(await at(18)).toBe(2);
  // another turn is there before its screen could be read, or while somebody has them open there
  screen = open!;
  expect(await at(24, "working", "2")).toBe(2);
  screen = none!;
  expect(await at(30, "working", "2")).toBeUndefined();
  // they are over with its turn
  screen = asking!;
  expect([await at(36, "working", "2"), await at(42, "idle", "3")]).toEqual([1, undefined]);
  // nobody asks a screen for them where the program has none
  expect((await told([asked], "working")).asks).toBeUndefined();
});

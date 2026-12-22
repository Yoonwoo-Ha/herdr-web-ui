/**
 * A question is told once to each device that wants it, also when nobody listened as it was asked: Ovis restarted, a
 * remote PC's link was lost, herdr's events had a gap. Delivery itself is push.test.ts's, the book's rules are
 * formal/question-book.tla.ts's, and the hub's part is apps/host/core/status-questions.test.ts's.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentStatus, HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { handClock, watchPushes } from "./alert-clock.fake.ts";
import type { PushServiceOptions, SeedOptions } from "./push-payload.ts";
import { createPushService } from "./push.ts";
import { startFakePushService, type FakePushService } from "./push.fake.ts";
import type { QuestionMark } from "./question-book.ts";

function pane(paneId: string, status: AgentStatus, terminal = `term_${paneId}`): HerdrPane {
  return { pane_id: paneId, agent_status: status, terminal_title: "claude", focused: false, revision: 0, tab_id: "t1", terminal_id: terminal, workspace_id: "w1" };
}

let stateDir: string;
let fake: FakePushService;
beforeEach(async () => { stateDir = mkdtempSync(join(tmpdir(), "ovis-questions-")); fake = await startFakePushService(); });
afterEach(async () => { await fake.stop(); rmSync(stateDir, { recursive: true, force: true }); });

/** One run of the server: the next one starts from the state folder this one leaves. */
const start = (options: Partial<PushServiceOptions> = {}) => createPushService({ loopbackHttp: true, stateDir, timing: { short: 0, long: 0, longTurn: 0, retries: [] }, ...options });
const asked = () => fake.received.map(({ payload }) => payload).filter(({ kind }) => kind === "input").map(({ pane_id }) => pane_id);
const kinds = (): unknown[] => fake.received.map(({ payload }) => payload.kind);
const kept = () => JSON.parse(readFileSync(join(stateDir, "push-questions.json"), "utf8")) as { pane: string; owed: string[] }[];

type Push = ReturnType<typeof createPushService>;
type Marks = ReadonlyMap<string, QuestionMark>;
const marks = (paneId: string, at: number, run = "run"): Marks => new Map([[paneId, { run, at }]]);
/** What core/status-collector.ts tells of a roster of this PC. `lost`: herdr's events were, for a time nobody knows. */
function roster(push: Push, panes: HerdrPane[], known?: Marks, lost = false): void {
  push.seed(panes, undefined, undefined, undefined, { unheard: true, marks: known });
  push.gone(panes, new Set());
  if (lost) push.resync(panes, new Set(), "local", undefined, known);
}
/** What services/machines/machines.ts tells of a remote PC's roster that no status frame raced. */
const remoteRoster = (push: Push, panes: HerdrPane[], options: SeedOptions = {}): void => push.seed(panes, "srv", "Server", undefined, { reconcileDeferrals: true, ...options });

describe("a remote PC", () => {
  it("tells a question it asked while its link was down, once the link is back", async () => {
    const push = start();
    push.subscribe(fake.subscription);
    remoteRoster(push, [pane("w1:p1", "working")]);
    remoteRoster(push, [pane("w1:p1", "blocked")], { unheard: true });
    await push.settled();
    remoteRoster(push, [pane("w1:p1", "blocked")]);
    await push.settled();
    expect(asked()).toEqual(["w1:p1"]);
    await push.onStatus("w1:p1", "working", "srv");
    await push.onStatus("w1:p1", "blocked", "srv");
    await push.settled();
    expect(asked()).toEqual(["w1:p1", "w1:p1"]);
  });

  it("tells a question of a pane this server had not listed yet", async () => {
    const push = start();
    push.subscribe(fake.subscription);
    remoteRoster(push, []);
    await push.onStatus("w1:p9", "blocked", "srv");
    remoteRoster(push, [pane("w1:p9", "blocked")]);
    await push.settled();
    expect(asked()).toEqual(["w1:p9"]);
  });

  it("tells nothing of a roster that may be older than a frame, until one that is not", async () => {
    const push = start();
    push.subscribe(fake.subscription);
    push.seed([pane("w1:p1", "blocked")], "srv", "Server", undefined, { newer: new Set(["w1:p1"]) });
    await push.settled();
    expect(asked()).toEqual([]);
    remoteRoster(push, [pane("w1:p1", "blocked")]);
    await push.settled();
    expect(asked()).toEqual(["w1:p1"]);
  });

  const raced = (push: Push, status: AgentStatus): void => push.seed([pane("w1:p1", status)], "srv", "Server", undefined, { newer: new Set(["w1:p1"]) });
  it.each([
    ["a roster that raced it showed the pane waiting", (push: Push) => { raced(push, "blocked"); }, ["done"]],
    ["a roster that raced it showed the pane at rest", (push: Push) => { raced(push, "done"); }, []],
    ["the pane closed, and another took its ID", (push: Push) => { raced(push, "blocked"); push.closed("w1:p1", "srv"); }, []],
    ["the pane went, and another took its ID", (push: Push) => { raced(push, "blocked"); remoteRoster(push, []); }, []],
  ])("tells a finish against what was last seen of the pane: %s", async (_name, before, told) => {
    const push = start();
    push.subscribe(fake.subscription);
    before(push);
    await push.onStatus("w1:p1", "done", "srv");
    remoteRoster(push, [pane("w1:p1", "done")]);
    await push.settled();
    expect(kinds()).toEqual(told);
  });

  it("tells the finish of a pane that moved between a roster that raced it and the finish", async () => {
    const push = start();
    push.subscribe(fake.subscription);
    raced(push, "blocked");
    push.moved("w1:p1", "w2:p1", "unknown", "srv");
    await push.onStatus("w2:p1", "done", "srv");
    await push.settled();
    expect(fake.received.map(({ payload }) => [payload.kind, payload.pane_id])).toEqual([["done", "w2:p1"]]);
  });

  it.each([[4, 2], [2, 1]])("tells the next question asked while its link was down (count 2, then %i: %i told)", async (at, told) => {
    const push = start();
    push.subscribe(fake.subscription);
    remoteRoster(push, [pane("w1:p1", "working")]);
    await push.onStatus("w1:p1", "blocked", "srv");
    remoteRoster(push, [pane("w1:p1", "blocked")], { marks: marks("w1:p1", 2) });
    await push.settled();
    remoteRoster(push, [pane("w1:p1", "blocked")], { unheard: true, marks: marks("w1:p1", at) });
    await push.settled();
    expect(asked()).toHaveLength(told);
  });

  it("calls off the alert of a pane that closed, or was answered, inside its wait", async () => {
    const push = start({ timing: { short: 50 } });
    push.subscribe(fake.subscription);
    remoteRoster(push, [pane("w1:p1", "working"), pane("w1:p2", "working")]);
    await push.onStatus("w1:p1", "blocked", "srv");
    await push.onStatus("w1:p2", "blocked", "srv");
    remoteRoster(push, [pane("w1:p2", "working")]);
    await push.settled();
    expect(asked()).toEqual([]);
    expect(kept()).toEqual([]);
  });

  it("tells a question once under the ID its pane moved to, heard or not", async () => {
    const push = start({ timing: { short: 50 } });
    push.subscribe(fake.subscription);
    remoteRoster(push, [pane("w1:p1", "working", "one"), pane("w1:p2", "working", "two")]);
    await push.onStatus("w1:p1", "blocked", "srv");
    await push.onStatus("w1:p2", "blocked", "srv");
    push.moved("w1:p1", "w2:p1", "unknown", "srv");
    remoteRoster(push, [pane("w2:p1", "blocked", "one"), pane("w2:p2", "blocked", "two")]);
    await push.settled();
    remoteRoster(push, [pane("w3:p1", "blocked", "one"), pane("w2:p2", "blocked", "two")], { unheard: true });
    await push.settled();
    expect(asked()).toHaveLength(2);
    expect(new Set(asked())).toEqual(new Set(["w2:p1", "w2:p2"]));
  });
});

it.each([["still listed", [pane("w1:p1", "unknown")]], ["gone", []]] as [string, HerdrPane[]][])("tries the end of a terminal again that ended while it asked, whatever the next roster says (%s)", async (_name, next) => {
  const pushes = watchPushes();
  try {
    const clock = handClock(() => pushes.over());
    const push = start({ timing: { short: 0, retries: [100] }, clock });
    push.subscribe(fake.subscription);
    remoteRoster(push, [pane("w1:p1", "working")]);
    await push.onStatus("w1:p1", "blocked", "srv");
    await clock.to(0);
    expect(kinds()).toEqual(["input"]);
    fake.answerWith(503);
    await push.onEnded("w1:p1", "srv");
    remoteRoster(push, next);
    fake.answerWith(201);
    await clock.to(100);
    expect(kinds()).toEqual(["input", "ended"]);
  } finally { pushes.stop(); }
});

describe("a restart", () => {
  it("tells a question whose alert still waited, and only to the devices that had not heard of it", async () => {
    const second = await startFakePushService();
    try {
      const before = start({ timing: { short: 0 } });
      before.subscribe(fake.subscription);
      before.subscribe(second.subscription);
      second.answerWith(500);
      roster(before, [pane("w1:p1", "working")]);
      await before.onStatus("w1:p1", "blocked");
      await before.settled();
      expect(asked()).toEqual(["w1:p1"]);
      expect(kept()).toMatchObject([{ pane: "w1:p1", owed: [expect.any(String)] }]);
      second.received.length = 0;
      second.answerWith(201);
      const after = start();
      roster(after, [pane("w1:p1", "blocked")]);
      await after.settled();
      expect(asked()).toEqual(["w1:p1"]);
      expect(second.received).toHaveLength(1);
      expect(kept()).toMatchObject([{ pane: "w1:p1", owed: [] }]);
    } finally { await second.stop(); }
  });

  it.each([
    ["the same question", { run: "a", at: 2 }, { run: "a", at: 2 }, 1],
    ["another question", { run: "a", at: 2 }, { run: "a", at: 4 }, 2],
    ["the same question, dated by herdr-core", { at: 1_000 }, { at: 1_000 }, 1],
    ["another question, dated by herdr-core", { at: 1_000 }, { at: 2_000 }, 2],
    ["a herdr that was replaced and kept the terminal", { run: "a", at: 7 }, { run: "b", at: 1 }, 1],
  ] as const)("knows what a pane waits on: %s", async (_name, first, second, told) => {
    const before = start();
    before.subscribe(fake.subscription);
    roster(before, [pane("w1:p1", "working")]);
    await before.onStatus("w1:p1", "blocked");
    roster(before, [pane("w1:p1", "blocked")], new Map([["w1:p1", first]]));
    await before.settled();
    const after = start();
    roster(after, [pane("w1:p1", "blocked")], new Map([["w1:p1", second]]));
    await after.settled();
    expect(asked()).toHaveLength(told);
  });

  it("tells a question asked meanwhile, and nothing of one that was answered, moved or closed", async () => {
    const before = start();
    before.subscribe(fake.subscription);
    roster(before, [pane("w1:p1", "working"), pane("w1:p2", "working"), pane("w1:p3", "working"), pane("w1:p4", "working")]);
    for (const id of ["w1:p2", "w1:p3", "w1:p4"]) await before.onStatus(id, "blocked");
    await before.settled();
    expect(new Set(asked())).toEqual(new Set(["w1:p2", "w1:p3", "w1:p4"]));
    fake.received.length = 0;
    const after = start();
    roster(after, [pane("w1:p1", "blocked"), pane("w1:p2", "done"), pane("w2:p3", "blocked", "term_w1:p3")]);
    await after.settled();
    expect(asked()).toEqual(["w1:p1"]);
    expect(fake.received).toHaveLength(1);
    expect(new Set(kept().map((question) => question.pane))).toEqual(new Set(["w1:p1", "w2:p3"]));
  });

  it("leaves the first event of a pane it knew waiting to the roster, which tells whether it is the same question", async () => {
    const before = start();
    before.subscribe(fake.subscription);
    roster(before, [pane("w1:p1", "working")]);
    await before.onStatus("w1:p1", "blocked");
    roster(before, [pane("w1:p1", "blocked")], marks("w1:p1", 2));
    await before.settled();
    const after = start();
    await after.onStatus("w1:p1", "blocked");
    await after.settled();
    expect(asked()).toHaveLength(1);
    roster(after, [pane("w1:p1", "blocked")], marks("w1:p1", 4));
    await after.settled();
    expect(asked()).toHaveLength(2);
  });

  it.each([
    ["a roster that raced it showed the pane working", async (push: Push) => { push.seed([pane("w1:p1", "working")], undefined, undefined, undefined, { newer: new Set(["w1:p1"]) }); }],
    ["the pane was heard waiting, and no roster came yet", (push: Push) => push.onStatus("w1:p1", "blocked")],
  ])("tells a finish of a pane it knew waiting: %s", async (_name, first) => {
    const before = start();
    before.subscribe(fake.subscription);
    roster(before, [pane("w1:p1", "working")]);
    await before.onStatus("w1:p1", "blocked");
    await before.settled();
    fake.received.length = 0;
    const after = start();
    await first(after);
    await after.onStatus("w1:p1", "done");
    await after.settled();
    expect(kinds()).toEqual(["done"]);
    expect(kept()).toEqual([]);
  });

  it.each([["local", "w1:p1"], ["srv", "remote:srv:w1%3Ap1"]])("does not tell a question that did not arrive, once its pane was muted and unmuted (%s)", async (machineId, key) => {
    let muted = false;
    const hear = (push: Push, status: AgentStatus): void => machineId === "local" ? roster(push, [pane("w1:p1", status)]) : remoteRoster(push, [pane("w1:p1", status)]);
    const push = start({ muted: (machine, id) => muted && machine === machineId && id === "w1:p1" });
    push.subscribe(fake.subscription);
    fake.answerWith(500);
    hear(push, "working");
    await push.onStatus("w1:p1", "blocked", machineId);
    await push.settled();
    expect(kept()).toMatchObject([{ pane: key, owed: [expect.any(String)] }]);
    for (muted of [true, false]) push.mutesChanged();
    fake.answerWith(201);
    const after = start();
    hear(after, "blocked");
    await after.settled();
    expect(asked()).toEqual([]);
    expect(kept()).toMatchObject([{ pane: key, owed: [] }]);
  });

  it("does not tell a question that a further try had brought", async () => {
    const pushes = watchPushes();
    try {
      const clock = handClock(() => pushes.over());
      const before = start({ timing: { short: 0, retries: [100] }, clock });
      before.subscribe(fake.subscription);
      roster(before, [pane("w1:p1", "working")]);
      fake.answerWith(503);
      await before.onStatus("w1:p1", "blocked");
      await clock.to(99);
      expect(kept()).toMatchObject([{ owed: [expect.any(String)] }]);
      fake.answerWith(201);
      await clock.to(100);
      expect(asked()).toEqual(["w1:p1"]);
      const after = start();
      roster(after, [pane("w1:p1", "blocked")]);
      await after.settled();
      expect(asked()).toEqual(["w1:p1"]);
    } finally { pushes.stop(); }
  });

  it.each([["told", 201, 1], ["not reached", 503, 1]])("takes a phone app that came by another address since for the phone it is (%s before)", async (_name, answer, told) => {
    const phone = (id: string) => ({ ...fake.subscription, endpoint: `${new URL(fake.subscription.endpoint).origin}/v1/push/${id.repeat(22)}` });
    const before = start();
    before.subscribe(phone("a"));
    roster(before, [pane("w1:p1", "working")]);
    fake.answerWith(answer);
    await before.onStatus("w1:p1", "blocked");
    await before.settled();
    before.subscribe(phone("b"));
    fake.answerWith(201);
    for (let run = 0; run < 2; run++) {
      const after = start();
      roster(after, [pane("w1:p1", "blocked")]);
      await after.settled();
    }
    expect(asked()).toHaveLength(told);
    expect(kept()).toMatchObject([{ owed: [] }]);
  });

  it("starts from a state file it cannot read as from none", async () => {
    writeFileSync(join(stateDir, "push-questions.json"), "{");
    const push = start();
    push.subscribe(fake.subscription);
    roster(push, [pane("w1:p1", "blocked")]);
    await push.settled();
    expect(asked()).toEqual(["w1:p1"]);
    expect(kept()).toHaveLength(1);
  });

  it("does not tell a muted question once its pane is unmuted, nor a device that was unsubscribed", async () => {
    const muted = new Set(["w1:p1"]);
    const push = start({ muted: (_machine, id) => muted.has(id), timing: { short: 50 } });
    push.subscribe(fake.subscription);
    roster(push, [pane("w1:p1", "working"), pane("w1:p2", "working")]);
    await push.onStatus("w1:p1", "blocked");
    await push.onStatus("w1:p2", "blocked");
    expect(kept().map(({ owed }) => owed.length)).toEqual([0, 1]);
    push.unsubscribe(fake.subscription.endpoint);
    expect(kept().map(({ owed }) => owed.length)).toEqual([0, 0]);
    muted.clear();
    const after = start();
    after.subscribe(fake.subscription);
    roster(after, [pane("w1:p1", "blocked"), pane("w1:p2", "blocked")]);
    await after.settled();
    expect(asked()).toEqual([]);
  });
});

describe("a gap in herdr's events", () => {
  it("tells a question asked in it, and leaves a finish alone", async () => {
    const push = start();
    push.subscribe(fake.subscription);
    roster(push, [pane("w1:p1", "working"), pane("w1:p2", "working")]);
    roster(push, [pane("w1:p1", "blocked"), pane("w1:p2", "done")], undefined, true);
    await push.settled();
    expect(fake.received.map(({ payload }) => payload.pane_id)).toEqual(["w1:p1"]);
  });

  it("tells the next question where an answer and it both went by in one short gap", async () => {
    const push = start();
    push.subscribe(fake.subscription);
    roster(push, [pane("w1:p1", "working")]);
    await push.onStatus("w1:p1", "blocked");
    roster(push, [pane("w1:p1", "blocked")], marks("w1:p1", 2));
    await push.settled();
    for (const at of [2, 4, 4]) {
      roster(push, [pane("w1:p1", "blocked")], marks("w1:p1", at));
      await push.settled();
    }
    expect(asked()).toEqual(["w1:p1", "w1:p1"]);
  });
});

/**
 * Random but possible histories of three panes, told to the real service as a hub (local) or a link (srv) tells them:
 * statuses, moves, closes, mutes, a window in use, alerts that do not arrive, and times nobody listens, in some of which
 * the server is another one.
 */
function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const nextTurn = setImmediate;
const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => { nextTurn(resolve); }); };
interface Truth { status: AgentStatus; terminal: string; changes: number; told: number; mutedSince: boolean; failed: boolean; finish: "none" | "heard" | "unheard" | "told" }

async function history(seed: number, machineId: "local" | "srv", dir: string): Promise<{ fault: string | null; askings: number }> {
  const r = random(seed);
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(r() * list.length)]!;
  const panes = new Map<string, Truth>(["p1", "p2", "p3"].map((id) => [id, { status: "idle", terminal: id, changes: 0, told: 0, mutedSince: false, failed: false, finish: "none" }]));
  const muted = new Set<string>();
  const log: string[] = [];
  const faults = new Set<string>();
  let clock = 0, inUse = false, ids = 3, askings = 0, run = 0, listening = true;
  const serve = (): Push => {
    const mine = ++run;
    return createPushService({
      stateDir: dir, now: () => clock, inUse: () => inUse,
      // a server that ended tells nothing more
      muted: (_machine, id) => mine !== run || muted.has(id),
      webhook: {
        prefs: () => ({ input: true, done: "always" }), wants: (kind) => kind !== "error", generation: () => 0, destination: () => "hook",
        send: ({ pane_id: id, kind, delivered }) => {
          log.push(`${clock / 1000}s ALERT ${id} ${kind}`);
          const p = panes.get(id!);
          if (!p) { if (listening) faults.add(`${kind} for a pane that is gone`); return; }
          if (kind === "input") {
            if (p.status !== "blocked" && listening) faults.add("told after its answer");
            if (r() < 0.2) { log.push("  which does not arrive"); p.failed = true; return; }
            p.told++;
            delivered?.();
            if (p.told > 1) faults.add("asked once, told twice");
          } else if (kind === "done") {
            if (p.finish !== "heard") faults.add(`a finish told that was ${p.finish}`);
            p.finish = "told";
          }
        },
      },
    });
  };
  const rows = (): HerdrPane[] => [...panes].map(([id, { status, terminal }]) => pane(id, status, terminal));
  const known = (): Marks => new Map([...panes].filter(([, { status }]) => status === "blocked").map(([id, { changes }]) => [id, { run: "run", at: changes }]));
  const hear = (push: Push, lost: boolean): void => {
    if (machineId === "local") roster(push, rows(), known(), lost);
    else remoteRoster(push, rows(), { unheard: lost, marks: known() });
  };
  const advance = async (seconds: number): Promise<void> => { for (let i = 0; i < seconds; i += 5) { jest.advanceTimersByTime(5_000); clock += 5_000; await settle(); } };
  const change = async (id: string, p: Truth): Promise<void> => {
    const next = pick<AgentStatus>(p.status === "working" ? ["blocked", "blocked", "done", "idle"] : ["working"]);
    log.push(`${clock / 1000}s ${id} ${p.status}->${next}${listening ? "" : " unheard"}`);
    p.changes++;
    if (next === "blocked") { askings++; p.told = 0; p.mutedSince = muted.has(id); p.failed = false; }
    // a finish heard before may still be told while nobody listens; one that went unheard never is
    if (listening) p.finish = next === "done" ? "heard" : "none";
    else if (p.finish !== "heard") p.finish = next === "done" ? "unheard" : "none";
    p.status = next;
    if (listening) await push.onStatus(id, next, machineId);
  };
  let push = serve();
  hear(push, true);
  jest.useFakeTimers();
  try {
    for (let step = 0; step < 18; step++) {
      const id = pick([...panes.keys()]), p = panes.get(id)!, op = r();
      if (op < 0.55) {
        await change(id, p);
      } else if (op < 0.63) {
        const to = `q${++ids}`;
        log.push(`${clock / 1000}s ${id} moves to ${to}${listening ? "" : " unheard"}`);
        if (muted.delete(id)) muted.add(to);
        panes.delete(id); panes.set(to, p);
        if (listening) push.moved(id, to, machineId === "local" ? p.status : "unknown", machineId);
      } else if (op < 0.68) {
        inUse = !inUse; log.push(`${clock / 1000}s in use: ${inUse}`);
      } else if (op < 0.74) {
        if (!muted.delete(id)) { muted.add(id); p.mutedSince = true; }
        log.push(`${clock / 1000}s ${id} muted: ${muted.has(id)}`); push.mutesChanged();
      } else if (op < 0.79 && panes.size > 1) {
        log.push(`${clock / 1000}s ${id} closes${listening ? "" : " unheard"}`); panes.delete(id);
        if (listening) push.closed(id, machineId);
      } else if (op < 0.9 && listening) {
        listening = false; log.push(`${clock / 1000}s nobody listens`);
        if (r() < 0.5) { run++; for (const each of panes.values()) { if (each.finish === "heard") each.finish = "unheard"; each.failed = false; } log.push("  and the server ends"); push = serve(); }
      } else if (!listening) {
        listening = true; log.push(`${clock / 1000}s heard again`);
        if (machineId === "srv" && r() < 0.5) {
          log.push("  by a roster that a frame races");
          push.seed(rows(), "srv", "Server", undefined, { newer: new Set(panes.keys()) });
          await change(id, p);
        }
        hear(push, true);
      }
      await settle();
      if (listening) hear(push, false);
      await advance(pick([0, 5, 5, 15, 60]));
    }
    if (!listening) { listening = true; log.push(`${clock / 1000}s heard again`); hear(push, true); }
    log.push(`${clock / 1000}s end`);
    await advance(330);
    for (const p of panes.values()) if (p.status === "blocked" && p.told === 0 && !p.mutedSince && !p.failed) faults.add("asks and was never told");
  } finally { jest.useRealTimers(); }
  return { fault: faults.size ? `seed ${seed} (${machineId}): ${[...faults].join("; ")}\n  ${log.join("\n  ")}` : null, askings };
}

it.each(["local", "srv"] as const)("tells each question once in any history, whoever listened (%s)", async (machineId) => {
  let askings = 0;
  for (let seed = 1; seed <= 500; seed++) {
    const dir = join(stateDir, String(seed));
    const run = await history(seed, machineId, dir);
    askings += run.askings;
    expect(run.fault).toBeNull();
    if (existsSync(dir)) rmSync(dir, { recursive: true });
  }
  expect(askings).toBeGreaterThan(500);
}, 60_000);

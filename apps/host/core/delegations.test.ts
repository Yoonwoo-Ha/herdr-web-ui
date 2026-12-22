import { describe, expect, it } from "bun:test";
import { DELEGATION_ENDED, DELEGATION_KEY_KEEP_MS, type DelegationsFrame } from "../../../packages/protocol/delegation.ts";
import type { TaskReceipt } from "../../../packages/protocol/session-turn.ts";
import {
  DELEGATION_IDLE_MS, DELEGATION_KEEP_MS, DELEGATION_LIMIT, DELEGATION_REQUESTS, DELEGATION_WAITERS, DelegationBook, DelegationRefused,
  type DelegationPin, type DelegationPorts, type DelegationSource, type SendResult,
} from "./delegations.ts";
import { TaskReceipts } from "./task-receipts.ts";

interface FakeSend {
  readonly order: { id: string; paneId: string; text: string; binding: string };
  aborted: boolean;
  end(result: SendResult): void;
}

function harness() {
  const sends: FakeSend[] = [];
  const frames: DelegationsFrame[] = [];
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const env = { now: 1_000, waiting: new Set<string>() };
  let ids = 0;
  const ports: DelegationPorts = {
    waiting: (pane) => env.waiting.has(pane),
    send: (order) => {
      const done = Promise.withResolvers<SendResult>();
      const send: FakeSend = { order, aborted: false, end: done.resolve };
      sends.push(send);
      // a receipt under this scope is the send's own (TaskReceipts' key); the tests' receipts use the task id
      return { abort: () => { send.aborted = true; }, done: done.promise, scope: order.id };
    },
    publish: (frame) => { frames.push(frame); },
    now: () => env.now,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, "0")}`,
    schedule: (at, run) => { const timer = { at, run, live: true }; timers.push(timer); return () => { timer.live = false; }; },
  };
  const book = new DelegationBook(ports);
  const pin = (to: string, agent = "codex"): DelegationPin => ({ binding: `binding-${to}`, terminal: `term-${to}`, agent, pid: 42 });
  /** the delegating pane `from`, whose terminal is `term-<from>` unless named */
  const source = (from: string, terminal = `term-${from}`): DelegationSource => ({ pane: from, terminal });
  const make = (from: string | DelegationSource, to: string, key: string, agent = to.startsWith("claude") ? "claude" : "codex", status = "idle", target = pin(to, agent)) =>
    book.delegate(typeof from === "string" ? source(from) : from, to, `task ${key}`, key, ["to", to, null, `task ${key}`], { from: "claude", to: agent, status }, target);
  const receipt = (id: string, pane: string, state: TaskReceipt["state"], extra: Partial<TaskReceipt> = {}, scope = id) =>
    book.receipt({ type: "task-receipt", pane_id: pane, request_id: id, state, ...extra }, scope);
  /** the pane runs a task delegated to it that is not over */
  const runs = (pane: string) => book.list().some((task) => task.to === pane && !DELEGATION_ENDED.has(task.state));
  const status = (pane: string, agent_status: "working" | "blocked" | "idle" | "done") => book.observe({ type: "pane-status", pane_id: pane, agent_status });
  const end = async (id: string, result: SendResult) => {
    sends.find((send) => send.order.id === id)!.end(result);
    await Promise.resolve(); await Promise.resolve();
  };
  /** the send of task `id` reached its target as a typed message (Claude) or a turn the agent names (Codex) */
  const deliver = async (id: string, pane: string, turn?: string) => {
    receipt(id, pane, "accepted", { accepted_at: 1 });
    if (turn) receipt(id, pane, "started", { turn_id: turn });
    else receipt(id, pane, "outcome_unknown");
    await end(id, { sent: true });
  };
  const advance = (ms: number) => {
    env.now += ms;
    for (const timer of [...timers]) if (timer.live && timer.at <= env.now) { timer.live = false; timer.run(); }
  };
  return { book, sends, frames, timers, env, source, pin, make, receipt, status, end, deliver, advance, runs };
}

const refusal = (run: () => unknown): string | undefined => {
  try { run(); } catch (error) { if (error instanceof DelegationRefused) return error.code; throw error; }
  return undefined;
};

describe("delegation book", () => {
  it("refuses a task back to its delegator, directly or through another pane, and to the pane itself", () => {
    const { make } = harness();
    make("claude-a", "codex-b", "k1");
    expect(refusal(() => make("codex-b", "claude-a", "k2"))).toBe("loop");
    make("codex-b", "codex-c", "k3");
    expect(refusal(() => make("codex-c", "claude-a", "k4"))).toBe("loop");
    expect(refusal(() => make("claude-a", "claude-a", "k5"))).toBe("self");
    expect(refusal(() => make("claude-a", "codex-c", "k6"))).toBeUndefined();
  });

  it("sends a task once, to the pinned conversation, and answers its key again with that task, never sending or retargeting", () => {
    const { book, make, sends, source } = harness();
    const first = make("claude-a", "codex-b", "k1");
    const again = make("claude-a", "codex-b", "k1");
    expect(again.replayed).toBe(true);
    expect(again.delegation.id).toBe(first.delegation.id);
    expect(refusal(() => book.delegate(source("claude-a"), "codex-b", "other", "k1", ["to", "codex-b", null, "other"], { from: null, to: "codex" },
      { binding: "x", terminal: "t", agent: "codex", pid: null }))).toBe("key_reused");
    expect(sends.map((send) => [send.order.paneId, send.order.binding])).toEqual([["codex-b", "binding-codex-b"]]);
  });

  it("knows a key by its delegating terminal, so a delegator herdr moved retries into the same task", () => {
    const { book, make, sends, source } = harness();
    const first = make(source("claude-a", "term-a"), "codex-b", "k1");
    book.observe({ type: "pane-moved", from: "claude-a", to: "claude-a2" });
    expect(book.get(first.delegation.id)?.from).toBe("claude-a2");
    const again = make(source("claude-a2", "term-a"), "codex-b", "k1");
    expect(again).toMatchObject({ replayed: true, delegation: { id: first.delegation.id } });
    expect(sends).toHaveLength(1);
  });

  it("remembers a key for a day after its task ended, past the task's listing, then forgets it", async () => {
    const { book, make, sends, deliver, receipt, advance } = harness();
    const first = make("claude-a", "codex-b", "k1");
    await deliver(first.delegation.id, "codex-b", "turn-1");
    receipt(first.delegation.id, "codex-b", "finished");
    advance(DELEGATION_KEEP_MS + 1_000);
    expect(book.list()).toEqual([]);
    expect(make("claude-a", "codex-b", "k1")).toMatchObject({ replayed: true, delegation: { id: first.delegation.id, state: "done" } });
    expect(sends).toHaveLength(1);
    advance(DELEGATION_KEY_KEEP_MS);
    expect(make("claude-a", "codex-b", "k1").replayed).toBe(false);
    expect(sends).toHaveLength(2);
  });

  it("forgets a moved delegator's key by the slot it was made under, leaving none behind", async () => {
    const { book, make, end, advance } = harness();
    for (let at = 0; at < 20; at++) {
      const task = make("claude-a", "codex-b", `k${at}`);
      await end(task.delegation.id, { unknown: true });
      book.observe({ type: "pane-moved", from: "claude-a", to: "claude-a2" });
      book.observe({ type: "pane-moved", from: "claude-a2", to: "claude-a" });
    }
    advance(DELEGATION_KEEP_MS + DELEGATION_KEY_KEEP_MS + 2_000);
    // the next read prunes what is past its day
    book.replay({ pane: "claude-a", terminal: "term-claude-a" }, "k0", null);
    expect((book as unknown as { keys: Map<string, unknown> }).keys.size).toBe(0);
  });

  it("refuses a loop by the panes' terminals, also when herdr moved them and the book has not heard of it yet", () => {
    const { make, sends, source, pin } = harness();
    make(source("claude-a", "term-a"), "codex-b", "k1", "codex", "idle", pin("codex-b"));
    // both panes moved: new pane IDs, the same terminals, and no move told to the book yet
    expect(refusal(() => make(source("codex-b2", "term-codex-b"), "claude-a2", "k2", "claude", "idle", { ...pin("claude-a2", "claude"), terminal: "term-a" }))).toBe("loop");
    expect(refusal(() => make(source("claude-a3", "term-a"), "codex-b3", "k3", "codex", "idle", { ...pin("codex-b3"), terminal: "term-a" }))).toBe("self");
    expect(sends).toHaveLength(1);
  });

  it("admits a bounded number of requests making or replaying a task at once, and lets each go", () => {
    const { book } = harness();
    const leaves = Array.from({ length: DELEGATION_REQUESTS }, () => book.admit());
    expect(refusal(() => book.admit())).toBe("limit");
    leaves[0]!();
    leaves[0]!();
    expect(refusal(() => book.admit())).toBeUndefined();
    expect(refusal(() => book.admit())).toBe("limit");
  });

  it("refuses a target that waits for its person, and marks a running task waiting, waking its readers and cards", async () => {
    const { book, make, env, deliver, status, frames } = harness();
    env.waiting.add("codex-b");
    expect(refusal(() => make("claude-a", "codex-b", "k1"))).toBe("waiting");
    env.waiting.delete("codex-b");
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    status("codex-b", "working");
    const since = book.get(delegation.id)!.updated_at;
    const told = frames.length;
    const changed = book.changed(new AbortController().signal);
    status("codex-b", "blocked");
    await changed;
    expect(book.get(delegation.id)).toMatchObject({ waiting: true });
    expect(book.get(delegation.id)!.updated_at).toBeGreaterThan(since);
    expect(frames.length).toBeGreaterThan(told);
  });

  it("moves every change past the last one of any task, so a pane-wide reader sees two in the same millisecond", () => {
    const { book, make } = harness();
    const first = make("claude-a", "codex-b", "k1").delegation;
    const second = make("claude-c", "codex-b", "k2").delegation;
    expect(second.updated_at).toBeGreaterThan(first.updated_at);
    expect(book.list("codex-b").filter((each) => each.updated_at > first.updated_at)).toHaveLength(1);
  });

  it("follows its own send's receipt only, and ends once", async () => {
    const { book, make, receipt, deliver, runs } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    receipt(delegation.id, "codex-b", "finished", {}, "another sender's scope");
    receipt("00000000-0000-4000-8000-999999999999", "codex-b", "finished");
    expect(book.get(delegation.id)?.state).toBe("sent");
    await deliver(delegation.id, "codex-b", "turn-1");
    expect(book.get(delegation.id)).toMatchObject({ state: "working", turn_id: "turn-1" });
    receipt(delegation.id, "codex-b", "finished");
    receipt(delegation.id, "codex-b", "failed");
    expect(book.get(delegation.id)?.state).toBe("done");
    expect(runs("codex-b")).toBe(false);
  });

  it("takes only its own send's receipts: another sender's receipt under the task's id changes nothing, a pane move nothing either", async () => {
    const { book, make, deliver, receipt, runs } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    // another device sent a draft under the task's visible id as its command key, and it was refused
    receipt(delegation.id, "codex-b", "failed", {}, "another device's scope");
    book.receipt({ type: "task-receipt", pane_id: "codex-b", request_id: delegation.id, state: "finished" }, undefined);
    expect(book.get(delegation.id)?.state).toBe("working");
    book.observe({ type: "pane-moved", from: "codex-b", to: "codex-b2" });
    expect(runs("codex-b2")).toBe(true);
    receipt(delegation.id, "codex-b", "finished");
    expect(book.get(delegation.id)).toMatchObject({ state: "done", to: "codex-b2" });
    expect(runs("codex-b2")).toBe(false);
  });

  it("keeps only a task's current pane IDs, and a move leaves its retention as it was", async () => {
    const { book, make, deliver, receipt, advance } = harness();
    const { delegation } = make("claude-a", "codex-b0", "k1");
    await deliver(delegation.id, "codex-b0", "turn-1");
    receipt(delegation.id, "codex-b0", "finished");
    const ended = book.get(delegation.id)!.updated_at;
    for (let at = 0; at < 3; at++) {
      advance(DELEGATION_KEEP_MS / 4);
      book.observe({ type: "pane-moved", from: `codex-b${at}`, to: `codex-b${at + 1}` });
    }
    expect(book.get(delegation.id)).toMatchObject({ to: "codex-b3", updated_at: ended });
    advance(DELEGATION_KEEP_MS / 4 + 1_000);
    expect(book.list()).toEqual([]);
  });

  it("cancels a send on its way when its delegator closes before anything was typed, and leaves a typed task running", async () => {
    const { book, make, sends, deliver } = harness();
    const early = make("claude-a", "codex-b", "k1").delegation;
    book.paneGone("claude-a");
    expect(sends[0]!.aborted).toBe(true);
    sends[0]!.end({ refused: { code: "read_only", message: "aborted" } });
    await Promise.resolve(); await Promise.resolve();
    expect(book.get(early.id)?.state).toBe("cancelled");
    const typed = make("claude-c", "codex-d", "k2").delegation;
    await deliver(typed.id, "codex-d", "turn-1");
    book.paneGone("claude-c");
    expect(book.get(typed.id)?.state).toBe("working");
  });

  it("calls a send refused before anything was typed failed with its reason, even when its receipt came first", async () => {
    const { book, make, end, receipt, runs } = harness();
    const refused = make("claude-a", "codex-b", "k1").delegation;
    // a refusal's receipt arrives before the send's own answer (pending-frames.ts)
    receipt(refused.id, "codex-b", "failed");
    await end(refused.id, { refused: { code: "pending_target_changed", message: "changed" } });
    expect(book.get(refused.id)).toMatchObject({ state: "failed", refused: { code: "pending_target_changed" } });
    const lost = make("claude-a", "codex-b", "k2").delegation;
    await end(lost.id, { unknown: true });
    expect(book.get(lost.id)?.state).toBe("unknown");
    expect(runs("codex-b")).toBe(false);
    expect(refusal(() => make("codex-b", "claude-a", "k3"))).toBeUndefined();
  });

  it("cancels a send still on its way, and lifts its loop edge only once nothing was typed for certain", async () => {
    const { book, make, sends } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    const cancel = book.cancel(delegation.id, "claude-a", true);
    expect(sends[0]!.aborted).toBe(true);
    expect(refusal(() => make("codex-b", "claude-a", "k2"))).toBe("loop");
    sends[0]!.end({ refused: { code: "read_only", message: "aborted" } });
    expect(await cancel).toMatchObject({ state: "cancelled", taken_back: true });
    expect(refusal(() => make("codex-b", "claude-a", "k2"))).toBeUndefined();
  });

  it("cancels a task queued behind the target's turn, whose queued receipt came before the cancel", async () => {
    const { book, make, receipt, sends, runs } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1", "codex", "working");
    // a queued row is told accepted at once, before its submit's answer (task-receipts.ts accepted)
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    const cancel = book.cancel(delegation.id, "claude-a", true);
    // the cancel held the row: nothing was typed
    sends[0]!.end({ refused: { code: "cancelled", message: "held" } });
    expect(await cancel).toMatchObject({ state: "cancelled", taken_back: true });
    expect(runs("codex-b")).toBe(false);
    expect(refusal(() => make("codex-b", "claude-a", "k2"))).toBeUndefined();
  });

  it("releases a task typing started for, touching nothing: the delegator stops waiting and the blocks lift", async () => {
    const { book, make, deliver, sends, status, runs } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    await deliver(delegation.id, "codex-b", "turn-1");
    status("codex-b", "working");
    expect(await book.cancel(delegation.id, "claude-a", false)).toMatchObject({ state: "released" });
    expect(sends.every((send) => !send.aborted)).toBe(true);
    expect(runs("codex-b")).toBe(false);
    expect(refusal(() => make("codex-b", "claude-a", "k2"))).toBeUndefined();
  });

  it("releases a task whose typing started while its cancel was on its way", async () => {
    const { book, make, sends, receipt } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    const cancel = book.cancel(delegation.id, "claude-a", false);
    receipt(delegation.id, "codex-b", "accepted", { accepted_at: 1 });
    receipt(delegation.id, "codex-b", "started", { turn_id: "turn-1" });
    sends[0]!.end({ sent: true });
    expect(await cancel).toMatchObject({ state: "released" });
  });

  it("calls a task its cancel caught between the paste and Enter unknown: its text may wait in the target's box", async () => {
    const { book, make, sends } = harness();
    const { delegation } = make("claude-a", "claude-b", "k1");
    const cancel = book.cancel(delegation.id, "claude-a", false);
    sends[0]!.end({ unknown: true });
    expect(await cancel).toMatchObject({ state: "unknown" });
  });

  it("answers a second cancel on its way with what the first does", async () => {
    const { book, make, sends } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    const first = book.cancel(delegation.id, "claude-a", false);
    const second = book.cancel(delegation.id, undefined, true);
    sends[0]!.end({ refused: { code: "read_only", message: "aborted" } });
    expect(await first).toMatchObject({ state: "cancelled" });
    expect(await second).toMatchObject({ state: "cancelled", taken_back: true });
  });

  it("refuses a cancel by a pane that did not delegate the task, and changes nothing", async () => {
    const { book, make, sends } = harness();
    const { delegation } = make("claude-a", "codex-b", "k1");
    await expect(book.cancel(delegation.id, "claude-other", false)).rejects.toMatchObject({ code: "not_delegator" });
    await expect(book.cancel(delegation.id, "codex-b", false)).rejects.toMatchObject({ code: "not_delegator" });
    await expect(book.cancel("00000000-0000-4000-8000-000000000404", "claude-a", false)).rejects.toMatchObject({ code: "not_found" });
    expect(sends[0]!.aborted).toBe(false);
    expect(book.get(delegation.id)?.state).toBe("sent");
  });

  it("keeps a task typed with no turn named open, following the target's status", async () => {
    const { book, make, deliver, status } = harness();
    const { delegation } = make("claude-a", "claude-c", "k1");
    status("claude-c", "working");
    await deliver(delegation.id, "claude-c");
    expect(book.get(delegation.id)?.state).toBe("working");
    status("claude-c", "done");
    expect(book.get(delegation.id)?.state).toBe("unknown");
  });

  it("says how a task ended unknown: its turn over, its turn lost sight of, or its delivery never confirmed", async () => {
    const { book, make, deliver, status, end } = harness();
    const finished = make("claude-a", "claude-b", "k1").delegation;
    await deliver(finished.id, "claude-b");
    status("claude-b", "working");
    expect(book.ending(finished.id)).toBeUndefined();
    status("claude-b", "idle");
    expect([book.get(finished.id)?.state, book.ending(finished.id)]).toEqual(["unknown", "finished"]);
    const lost = make("claude-a", "claude-c", "k2").delegation;
    await deliver(lost.id, "claude-c");
    status("claude-c", "working");
    book.paneGone("claude-c");
    expect([book.get(lost.id)?.state, book.ending(lost.id)]).toEqual(["unknown", "lost"]);
    const unsent = make("claude-a", "claude-d", "k3").delegation;
    await end(unsent.id, { unknown: true });
    expect([book.get(unsent.id)?.state, book.ending(unsent.id)]).toEqual(["unknown", "undelivered"]);
  });

  it("calls a task lost, not undelivered, once its worker went from rest to work, though no receipt said so yet", async () => {
    for (const [typed, last] of [[true, "gone"], [false, "gone"], [true, "deadline"], [false, "unsure"]] as const) {
      const { book, make, status, end, advance } = harness();
      const { id } = make("claude-a", "claude-c", "k1").delegation;
      if (typed) await end(id, { sent: true });
      status("claude-c", "working");
      if (last === "gone") book.paneGone("claude-c");
      else if (last === "unsure") await end(id, { unknown: true });
      else {
        status("claude-c", "idle");
        advance(DELEGATION_IDLE_MS + 100);
      }
      expect([book.get(id)?.state, book.ending(id)]).toEqual(["unknown", "lost"]);
    }
    // an agent whose status was unknown may have been at work before: that shows no start of this task
    const { book, make, status } = harness();
    const { id } = make("claude-a", "claude-c", "k1", "claude", "unknown").delegation;
    status("claude-c", "working");
    book.paneGone("claude-c");
    expect(book.ending(id)).toBe("undelivered");
  });

  it("keeps a turn that rests on its own background work running until that work ends", async () => {
    const { book, make, deliver, status } = harness();
    const { delegation } = make("claude-a", "claude-c", "k1");
    await deliver(delegation.id, "claude-c");
    status("claude-c", "working");
    book.observe({ type: "pane-status", pane_id: "claude-c", agent_status: "idle", background_wait: true });
    expect(book.get(delegation.id)?.state).toBe("working");
    status("claude-c", "idle");
    expect([book.get(delegation.id)?.state, book.ending(delegation.id)]).toEqual(["unknown", "finished"]);
  });

  it("sees a turn that ended before its delivery was confirmed, but not one that ran before the task was made", async () => {
    const { book, make, deliver, status } = harness();
    const quick = make("claude-a", "agy-b", "k1", "agy").delegation;
    status("agy-b", "working");
    status("agy-b", "done");
    await deliver(quick.id, "agy-b");
    expect([book.get(quick.id)?.state, book.ending(quick.id)]).toEqual(["unknown", "finished"]);
    const queued = make("claude-a", "agy-c", "k2", "agy", "working").delegation;
    status("agy-c", "done");
    await deliver(queued.id, "agy-c");
    expect(book.get(queued.id)?.state).toBe("accepted");
  });

  it("gives a lone task whose receipts came during its send a deadline that ends it for real", async () => {
    for (const kind of ["claude", "codex"] as const) {
      const { book, make, sends, advance, timers, runs } = harness();
      const receipts = new TaskReceipts(new Set(), () => undefined, () => 0, 600_000, 1024, () => {}, () => {});
      receipts.watch((receipt, key) => book.receipt(receipt, key));
      const { delegation, sent } = make("claude-a", `${kind}-b`, "k1", kind);
      receipts.begin(delegation.id, `${kind}-b`, delegation.id);
      if (kind === "claude") receipts.typed(delegation.id);
      else receipts.started(delegation.id, { id: "turn", outcome: new Promise(() => {}) });
      sends[0]!.end({ sent: true });
      await sent;
      expect(timers.some((timer) => timer.live)).toBe(true);
      advance(2 * 60 * 60_000 + 5_000);
      expect(runs(`${kind}-b`)).toBe(false);
    }
  });

  it("ends the tasks of a pane that closed or exited, and every open task when the runtime is replaced", () => {
    const { book, make, sends } = harness();
    const closed = make("claude-a", "codex-b", "k1").delegation;
    book.paneGone("codex-b");
    expect(book.get(closed.id)?.state).toBe("unknown");
    expect(sends[0]!.aborted).toBe(true);
    const open = make("claude-a", "codex-c", "k2").delegation;
    book.runtimeReplaced();
    expect(book.get(open.id)?.state).toBe("unknown");
    expect(book.open()).toBe(false);
  });

  it("ends a task left without a change past its deadline for real: it frees the pane, the way back and its slot", async () => {
    const { book, make, deliver, advance, runs } = harness();
    const ids: string[] = [];
    for (let at = 0; at < DELEGATION_LIMIT; at++) {
      const { delegation } = make(`claude-${at}`, "claude-b", `k${at}`);
      await deliver(delegation.id, "claude-b");
      ids.push(delegation.id);
    }
    expect(refusal(() => make("x", "claude-z", "next"))).toBe("limit");
    // each change moves the book's clock at least a millisecond, so its deadlines run a little past the wall's
    advance(DELEGATION_IDLE_MS + 1_000);
    expect(runs("claude-b")).toBe(false);
    expect(book.get(ids[0]!)?.state).toBe("unknown");
    advance(DELEGATION_KEEP_MS + 1_000);
    expect(book.list()).toEqual([]);
    expect(refusal(() => make("claude-b", "claude-0", "back"))).toBeUndefined();
  });

  it("answers at once a reader past the cap of waiting readers, and lets every waiting reader go", async () => {
    const { book } = harness();
    const stop = new AbortController();
    const readers = Array.from({ length: DELEGATION_WAITERS }, () => book.changed(stop.signal)).filter((each): each is Promise<void> => each !== false);
    expect(readers).toHaveLength(DELEGATION_WAITERS);
    expect(book.changed(stop.signal)).toBe(false);
    stop.abort();
    await Promise.all(readers);
    expect(book.changed(new AbortController().signal)).not.toBe(false);
  });

  it("does nothing at all while no task is delegated: no sends, no frames, no timer", () => {
    const { book, sends, frames, timers, receipt, status } = harness();
    expect(book.list()).toEqual([]);
    expect(book.open()).toBe(false);
    receipt("00000000-0000-4000-8000-000000000001", "codex-b", "accepted", { accepted_at: 1 });
    status("codex-b", "working");
    expect(sends).toEqual([]);
    expect(frames).toEqual([]);
    expect(timers).toEqual([]);
  });
});

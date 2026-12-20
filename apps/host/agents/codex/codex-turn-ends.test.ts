import { describe, expect, it } from "bun:test";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import type { CodexTurnEnd } from "./codex-turn-end.ts";
import { CodexTurnEnds, type CodexTurnEndsDeps } from "./codex-turn-ends.ts";

const pane = (id: string, session?: string): HerdrPane => ({
  pane_id: id, workspace_id: "w1", tab_id: "w1:t1", focused: false, cwd: "/p", foreground_cwd: "/p", agent: "codex", agent_status: "done",
  ...(session === undefined ? {} : { agent_session: { agent: "codex", value: session } }),
} as HerdrPane);
const snapshot = (...panes: HerdrPane[]): SessionSnapshot => ({ panes } as SessionSnapshot);

function ends(over: Partial<CodexTurnEndsDeps> & { rollout?: string } = {}) {
  const told: string[] = [];
  const reads: string[] = [];
  const turnEnds = new CodexTurnEnds({
    served: () => null,
    snapshot: async () => snapshot(pane("p")),
    transcript: async () => ({ source: "codex-transcript", path: over.rollout ?? "/none" }) as Awaited<ReturnType<CodexTurnEndsDeps["transcript"]>>,
    lastTurnEnd: async (path) => { reads.push(path); return "answered"; },
    ended: (paneId, end) => { told.push(`${paneId} ${end}`); },
    ...over,
  });
  return { turnEnds, told, reads };
}

describe("how a Codex pane's turn ended", () => {
  it("reads nothing for a pane herdr never read at work as a Codex", async () => {
    const { turnEnds, told, reads } = ends();
    await turnEnds.rest("p");
    expect([told, reads]).toEqual([[], []]);
  });

  it("takes the app server's word where it has one, and reads no rollout", async () => {
    const { turnEnds, told, reads } = ends({ served: () => "failed" });
    turnEnds.working("p", true);
    await turnEnds.rest("p");
    expect([told, reads]).toEqual([["p failed"], []]);
  });

  it("does not look up a previous rollout while the app server is still running a turn", async () => {
    let lookup = 0;
    let served: "running" | "answered" = "running";
    const { turnEnds, told } = ends({
      served: () => served,
      transcript: async () => { lookup++; throw new Error("previous turn"); },
    });
    turnEnds.working("p", true);
    await turnEnds.rest("p");
    expect([lookup, told]).toEqual([0, []]);
    served = "answered";
    await turnEnds.rest("p");
    expect(told).toEqual(["p answered"]);
  });

  it("tells the end the pane's rollout holds, and does not read a rollout that did not grow again", async () => withTempDir("codex-turn-ends-", async (dir) => {
    const rollout = join(dir, "rollout.jsonl");
    writeFileSync(rollout, "{}\n");
    let end: CodexTurnEnd = "running";
    const { turnEnds, told, reads } = ends({ rollout, lastTurnEnd: async (path) => { reads.push(path); return end; } });
    turnEnds.working("p", true);
    await turnEnds.rest("p");
    expect([told, reads.length, turnEnds.unsettled("p")]).toEqual([[], 1, true]);
    await turnEnds.rest("p");
    expect(reads.length).toBe(1);
    appendFileSync(rollout, "{}\n");
    end = "failed";
    await turnEnds.rest("p");
    expect([told, reads.length, turnEnds.unsettled("p")]).toEqual([["p failed"], 2, false]);
  }));

  it("tells nothing of a look begun for a turn that is no longer the pane's", async () => withTempDir("codex-turn-ends-", async (dir) => {
    const rollout = join(dir, "rollout.jsonl");
    writeFileSync(rollout, "{}\n");
    const read = Promise.withResolvers<CodexTurnEnd>();
    const reading = Promise.withResolvers<void>();
    const { turnEnds, told } = ends({ rollout, lastTurnEnd: () => { reading.resolve(); return read.promise; } });
    turnEnds.working("p", true);
    const look = turnEnds.rest("p");
    // the next turn begins while the rollout is being read: what that read finds is the earlier turn's
    await reading.promise;
    turnEnds.working("p", true);
    read.resolve("failed");
    await look;
    expect([told, turnEnds.unsettled("p")]).toEqual([[], false]);
  }));

  it("gives a pane with no Codex rollout no second look", async () => {
    const sources: string[] = [];
    const { turnEnds, reads } = ends({ transcript: async () => { sources.push("asked"); return { source: "claude-transcript", path: "/claude.jsonl" } as Awaited<ReturnType<CodexTurnEndsDeps["transcript"]>>; } });
    turnEnds.working("p", true);
    await turnEnds.rest("p");
    await turnEnds.rest("p");
    expect([sources, reads]).toEqual([["asked"], []]);
  });

  it("forgets the turn when another Codex session is in the pane than it began in", () => {
    const { turnEnds } = ends();
    turnEnds.working("p", true);
    turnEnds.noteSession(pane("p", "one"));
    expect(turnEnds.turnOf("p")).toBe(1);
    turnEnds.noteSession(pane("p", "two"));
    expect(turnEnds.turnOf("p")).toBeUndefined();
  });

  it("keeps a failure until the turn answers or the pane works again, dated by the snapshot read under way, and carries it to the pane's new ID", () => {
    const { turnEnds } = ends();
    const before = turnEnds.beginRead();
    turnEnds.working("p", true);
    turnEnds.fail("p");
    expect([turnEnds.failed("p"), turnEnds.anyFailed, turnEnds.failedBefore("p", before), turnEnds.failedBefore("p", turnEnds.beginRead())]).toEqual([true, true, false, true]);
    turnEnds.moved("p", "q");
    expect([turnEnds.failed("p"), turnEnds.failed("q"), turnEnds.turnOf("q")]).toEqual([false, true, 1]);
    expect([turnEnds.answer("q"), turnEnds.answer("q"), turnEnds.anyFailed]).toEqual([true, false, false]);
    turnEnds.fail("q");
    turnEnds.working("q", true);
    expect([turnEnds.failed("q"), turnEnds.turnOf("q")]).toEqual([false, 2]);
  });
});

it("distinguishes a new selection of the same Codex ID from the first confirmation of that ID", () => {
  const { turnEnds } = ends();
  const current = pane("p", "same");
  const selected = (selection: string) => ({ ...current, agent_session: { ...current.agent_session!, source: "ovis:codex", selection } });
  turnEnds.working("p", true);
  turnEnds.noteSession(current);
  turnEnds.noteSession(selected("one"));
  turnEnds.noteSession(current);
  expect(turnEnds.turnOf("p")).toBeDefined();
  turnEnds.noteSession(selected("two"));
  expect(turnEnds.turnOf("p")).toBeUndefined();
});

it("does not read a rollout when a fresh pane lookup finds the previous agent has left", async () => {
  let reads = 0;
  const { turnEnds, told } = ends({
    snapshot: async () => snapshot({ ...pane("p"), agent: "claude" }),
    transcript: async () => { reads++; throw new Error("not a Codex turn"); },
  });
  turnEnds.working("p", true);
  await turnEnds.rest("p");
  expect([turnEnds.turnOf("p"), reads, told]).toEqual([undefined, 0, []]);
});

it.each(["stopped", "running", "answered", "failed"] as const)("drops an in-flight rollout when the tracker sees %s", async outcome =>
  withTempDir("codex-late-rollout-", async dir => {
    const rollout = join(dir, "rollout.jsonl");
    writeFileSync(rollout, "{}\n");
    const reading = Promise.withResolvers<void>();
    const result = Promise.withResolvers<CodexTurnEnd>();
    let served: "running" | "answered" | "failed" | null = null;
    const { turnEnds, told } = ends({ rollout, served: () => served, lastTurnEnd: () => { reading.resolve(); return result.promise; } });
    turnEnds.working("p", true);
    const look = turnEnds.rest("p");
    await reading.promise;
    if (outcome === "stopped") turnEnds.stop();
    else if (outcome === "running") served = outcome;
    else {
      served = outcome;
      await turnEnds.rest("p");
    }
    result.resolve(outcome === "failed" ? "answered" : "failed");
    await look;
    expect(told).toEqual(outcome === "stopped" || outcome === "running" ? [] : [`p ${outcome}`]);
  }));

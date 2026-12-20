import { describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { appendFileSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as served from "../approvals/codex.ts";
import * as transcriptPaths from "../panes/transcript-paths.ts";
import * as herdr from "../herdr/client.ts";
import { useStatusFixtures, handlers } from "./status.fake.ts";
import { HERDR_CORE, serveRuntime } from "../runtime/capabilities.ts";
import * as turnEnd from "../agents/codex/codex-turn-end.ts";

const { hub, root } = useStatusFixtures();

// codex-cli 0.167.0 at its usage limit, as recorded: the turn's end carries the error, and no answer
const failed = readFileSync(join(import.meta.dir, "..", "fixtures", "codex-usage-limit-0.167.0-rollout.jsonl"), "utf8");
const running = `${failed.trimEnd().split("\n").slice(0, -1).join("\n")}\n`;
// codex-cli 0.174.0 once its stream retries ran out (a response it could not parse), as recorded: the turn's end carries the error
const streamFailed = readFileSync(join(import.meta.dir, "..", "fixtures", "codex-stream-error-0.174.0-rollout.jsonl"), "utf8");
const answered = `${JSON.stringify({ type: "event_msg", timestamp: "2026-11-12T05:56:00.000Z", payload: { type: "task_complete", last_agent_message: "Done", error: null } })}\n`;
const retry = `${failed}${JSON.stringify({ type: "event_msg", timestamp: "2026-11-12T05:56:00.000Z", payload: { type: "task_started", turn_id: "retry" } })}\n`;
const pane = (status: string) => ({ pane_id: "w1:p1", workspace_id: "w1", tab_id: "w1:t1", agent: "codex", agent_status: status, cwd: root });

// the reader itself, taken before any test puts a spy in its place
const readTurnEnd = turnEnd.codexLastTurnEnd;

let rollouts = 0;
function codexHub(text: string) {
  const path = join(root, `rollout-${++rollouts}.jsonl`);
  writeFileSync(path, text);
  const h = hub();
  const lookups = spyOn(transcriptPaths, "paneTranscript").mockResolvedValue({ source: "codex-transcript", path } as never);
  const original = turnEnd.codexLastTurnEnd;
  let reads = Promise.withResolvers<void>();
  const read = spyOn(turnEnd, "codexLastTurnEnd").mockImplementation(async (file, tail) => {
    try { return await original(file, tail); } finally { reads.resolve(); }
  });
  const failures: string[] = [];
  spyOn(h.status.push, "onFailed").mockImplementation(async (paneId: string) => { failures.push(paneId); });
  const looked = async () => {
    // fail before the test's own timeout, so disposal still restores the spies
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("no rollout read finished")), 1_500); });
    try { await Promise.race([reads.promise, late]); } finally { clearTimeout(timer); }
    reads = Promise.withResolvers<void>();
    await h.status.codexLooks();
  };
  // Deliver a matching roster row and event together. Races below also exercise each half separately.
  const report = (status: Parameters<typeof handlers.onStatus>[1]) => {
    h.herdrSays(pane(status));
    handlers.onStatus("w1:p1", status, "codex");
  };
  // every look begun has ended: a read that must not happen has had its chance, however slow the disk
  const settled = () => h.status.codexLooks();
  return { ...h, path, lookups, read, failures, looked, settled, report, [Symbol.dispose]() { lookups.mockRestore(); read.mockRestore(); } };
}

describe("a Codex pane whose turn ended in an error", () => {
  it("keeps herdr's done alert when the app server never ends the announced turn", async () => {
    using h = codexHub(answered);
    h.report("working");
    h.status.hookTurn("w1:p1", "codex", { turn: "began", prompt: "u1" });
    h.status.hookTurn("w1:p1", "codex", { turn: "ended", prompt: "other", failed: true });
    h.report("idle");
    await h.looked();
    expect(h.last().status).toBe("done");
    expect(h.alerts).toEqual(["working", "done"]);
    expect(h.failures).toEqual([]);
  });

  it("keeps a rollout-detected failure ready for delivery at codex/unknown", async () => {
    using h = codexHub(failed);
    h.report("working");
    h.report("unknown");
    await h.looked();
    expect(h.failures).toEqual(["w1:p1"]);
    handlers.onStatus("w1:p1", "unknown", "codex");
    expect(h.pending.current("w1:p1")).toBe("idle");
    expect((await h.status.deliverySnapshot()).panes[0]?.agent_status).toBe("idle");
  });

  // herdr-core passes on only what a program reports, and reads a Codex whose turn failed `unknown`, not DONE (#5419)
  it("reads the failure of a turn herdr-core leaves at codex/unknown, and lets the queue go", async () => {
    using h = codexHub(streamFailed);
    serveRuntime(HERDR_CORE);
    try {
      h.report("working");
      h.report("unknown");
      await h.looked();
      expect(h.last().status).toBe("idle");
      expect(h.lastFailed()).toBe(true);
      expect(h.failures).toEqual(["w1:p1"]);
      expect(h.pending.current("w1:p1")).toBe("idle");
      expect((await h.status.deliverySnapshot()).panes[0]?.agent_status).toBe("idle");
    } finally { serveRuntime(null); }
  });

  it("does not re-alert the same served turn after an in-flight working read outlasts herdr's done event", async () => {
    using h = codexHub(failed);
    using _told = spyOn(served, "servedTurnEnd").mockReturnValue("failed");
    h.report("working");
    h.status.hookTurn("w1:p1", "codex", { turn: "began", prompt: "u1" });
    h.status.hookTurn("w1:p1", "codex", { turn: "ended", prompt: "u1", failed: true });
    const release = await h.heldSnapshot();
    h.report("done");
    await release();
    expect((await h.snapshot()).panes[0]?.agent_status).toBe("idle");
    expect(h.failures).toEqual(["w1:p1"]);
  });

  it("shows a served failure immediately without changing the delivery snapshot", async () => {
    using h = codexHub(failed);
    h.report("working");
    const event = { turn: "ended", prompt: "u1", failed: true } as const;
    h.status.hookTurn("w1:p1", "codex", event);
    expect(h.last().status).toBe("idle");
    expect(h.failures).toEqual(["w1:p1"]);
    expect((await h.snapshot()).panes[0]?.agent_status).toBe("idle");
    expect(h.pending.current("w1:p1")).toBe("working");
    expect((await h.status.deliverySnapshot()).panes[0]?.agent_status).toBe("working");
    h.herdrSays(pane("done"));
    expect((await h.snapshot()).panes[0]?.agent_status).toBe("idle");
    handlers.onStatus("w1:p1", "done", "codex");
    h.status.hookTurn("w1:p1", "codex", event);
    await h.looked();
    expect(h.failures).toEqual(["w1:p1"]);
  });

  it("takes the turn's end its own app server told, and reads no rollout for it", async () => {
    // the rollout says answered: only the server's word can make this turn a failure
    using h = codexHub(answered);
    using _told = spyOn(served, "servedTurnEnd").mockReturnValue("failed");
    h.report("working");
    h.report("idle");
    await h.settled();
    expect(h.last().status).toBe("idle");
    expect(h.failures).toEqual(["w1:p1"]);
    expect(h.read).not.toHaveBeenCalled();
  });

  it("keeps a failure its app server told when a rollout read begun before it says answered", async () => {
    using h = codexHub(answered);
    using told = spyOn(served, "servedTurnEnd").mockReturnValue(null);
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const read = Promise.withResolvers<void>();
    h.read.mockImplementation(async (file, tail) => {
      reading.resolve();
      await release.promise;
      try { return await readTurnEnd(file, tail); } finally { read.resolve(); }
    });
    try {
      h.report("working");
      h.report("done");
      await reading.promise;
      told.mockReturnValue("failed");
      await h.snapshot();
      expect(h.failures).toEqual(["w1:p1"]);
      release.resolve();
      await read.promise;
      await h.settled();
      await h.snapshot();
      expect(h.failures).toEqual(["w1:p1"]);
      expect((await h.snapshot()).panes[0]!.agent_status).toBe("idle");
    } finally { release.resolve(); }
  });

  it("reads at rest and tells the failure once, never DONE first, for a turn this server saw run", async () => {
    using h = codexHub(failed);
    h.report("working");
    h.report("idle");
    expect(h.last().status).toBe("working");
    await h.looked();
    expect(h.last().status).toBe("idle");
    expect(h.alerts).toEqual(["working", "idle"]);
    expect(h.failures).toEqual(["w1:p1"]);
    h.herdrSays(pane("done"));
    expect((await h.snapshot()).panes[0]!.agent_status).toBe("idle");
    handlers.onStatus("w1:p1", "done", "codex");
    expect(h.last().status).toBe("idle");
    expect(h.failures).toEqual(["w1:p1"]);
    handlers.onStatus("w1:p1", "working", "codex");
    expect(h.last().status).toBe("working");
  });

  it("says a failed turn's rest is one, in the frame and the snapshot, until the agent works again", async () => {
    using h = codexHub(failed);
    h.report("working");
    expect(h.lastFailed()).toBe(false);
    h.report("idle");
    await h.looked();
    expect(h.last().status).toBe("idle");
    expect(h.lastFailed()).toBe(true);
    expect((await h.snapshot()).panes[0]).toMatchObject({ agent_status: "idle", turn_failed: true });
    h.report("working");
    expect(h.last().status).toBe("working");
    expect(h.lastFailed()).toBe(false);
    expect((await h.snapshot()).panes[0]!.turn_failed).toBeUndefined();
  });

  it.each([false, true])("forgets the failure through a program switch and back (unknown in between: %s)", async (gap) => {
    using h = codexHub(failed);
    h.report("working");
    h.report("idle");
    await h.looked();
    expect(h.lastFailed()).toBe(true);
    if (gap) handlers.onStatus("w1:p1", "unknown", null);
    handlers.onStatus("w1:p1", "idle", "claude");
    expect(h.last().status).toBe("idle");
    expect(h.lastFailed()).toBe(false);
    handlers.onStatus("w1:p1", "idle", "codex");
    await h.settled();
    expect(h.lastFailed()).toBe(false);
    expect((await h.snapshot()).panes[0]!.turn_failed).toBeUndefined();
  });

  it("drops a told failure once the agent asks again, so the rest after its question is not a failed one", async () => {
    using h = codexHub(running);
    h.report("working");
    h.status.hookTurn("w1:p1", "codex", { turn: "ended", prompt: "u1", failed: true });
    h.report("idle");
    await h.looked();
    expect(h.lastFailed()).toBe(true);
    h.report("blocked");
    expect(h.last().status).toBe("blocked");
    h.report("idle");
    await h.settled();
    expect(h.lastFailed()).toBe(false);
    expect((await h.snapshot()).panes[0]!.turn_failed).toBeUndefined();
  });

  it("reports no failure when the rollout is still missing its final event", async () => {
    using h = codexHub(running);
    h.report("working");
    h.report("idle");
    await h.looked();
    expect(h.lastFailed()).toBe(false);
    expect((await h.snapshot()).panes[0]!.turn_failed).toBeUndefined();
  });

  it.each(["idle", "unknown"])("finds a late failure when the next snapshot still says %s (#3760)", async (rest) => {
    using h = codexHub(running);
    h.report("working");
    h.report(rest === "idle" ? "idle" : "unknown");
    await h.looked();
    expect(h.last().status).toBe("done");
    expect(h.lastFailed()).toBe(false);
    writeFileSync(h.path, failed);
    await h.snapshot();
    await h.looked();
    expect(h.last().status).toBe("idle");
    expect(h.failures).toEqual(["w1:p1"]);
  }, 2_000);

  it.each([
    { text: failed, status: "idle", failures: ["w1:p1"] },
    { text: `${running}${answered}`, status: "done", failures: [] },
  ])("reads a second turn ending $status while the first read is pending (#3760)", async ({ text, status, failures }) => {
    using h = codexHub(failed);
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<void>();
    h.read.mockImplementationOnce(async (file, tail) => {
      const end = await readTurnEnd(file, tail);
      reading.resolve();
      await release.promise;
      return end;
    });
    h.read.mockImplementation(async (file, tail) => {
      try { return await readTurnEnd(file, tail); } finally { finished.resolve(); }
    });
    try {
      handlers.onStatus("w1:p1", "working", "codex");
      handlers.onStatus("w1:p1", "idle", "codex");
      await reading.promise;
      handlers.onStatus("w1:p1", "working", "codex");
      writeFileSync(h.path, text);
      handlers.onStatus("w1:p1", "idle", "codex");
      release.resolve();
      h.herdrSays(pane("idle"));
      await h.snapshot();
      expect(h.lookups).toHaveBeenCalledTimes(2);
      await finished.promise;
      await h.settled();
      expect(h.last().status).toBe(status);
      expect(h.failures).toEqual([...failures]);
    } finally { release.resolve(); }
  });

  it("does not read the previous session's unfinished rollout for its replacement (#3760)", async () => {
    using h = codexHub(running);
    const session = (value: string) => ({ agent_session: { agent: "codex", source: "herdr:codex", kind: "id", value } });
    h.herdrSays({ ...pane("idle"), ...session("first") });
    handlers.onStatus("w1:p1", "working", "codex");
    handlers.onStatus("w1:p1", "idle", "codex");
    await h.looked();
    writeFileSync(h.path, failed);
    h.herdrSays({ ...pane("idle"), ...session("second") });
    await h.snapshot();
    await h.settled();
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.failures).toEqual([]);
  });

  it("stops resolving a vanished rollout for the same resting turn (#3760)", async () => {
    using h = codexHub(running);
    try {
      handlers.onStatus("w1:p1", "working", "codex");
      handlers.onStatus("w1:p1", "done", "codex");
      await h.looked();
      unlinkSync(h.path);
      h.lookups.mockRejectedValue(new Error("rollout not found"));
      h.herdrSays(pane("done"));
      for (let i = 0; i < 3; i++) {
        await h.snapshot();
        await h.settled();
        setSystemTime(new Date(Date.now() + 2_001));
      }
      expect(h.lookups).toHaveBeenCalledTimes(1);
      expect(h.last().status).toBe("done");
    } finally { setSystemTime(); }
  });

  it("still finds a late failure after the rollout tail contains no turn markers (#3760)", async () => {
    using h = codexHub(running);
    handlers.onStatus("w1:p1", "working", "codex");
    handlers.onStatus("w1:p1", "idle", "codex");
    await h.looked();
    appendFileSync(h.path, `${JSON.stringify({ type: "response_item", payload: { type: "function_call_output", output: "x".repeat(256 * 1024) } })}\n`);
    h.herdrSays(pane("idle"));
    await h.snapshot();
    await h.looked();
    appendFileSync(h.path, `${failed.trimEnd().split("\n").at(-1)}\n`);
    await h.snapshot();
    // the snapshot's read begins only once the rollout's stat returns
    await h.looked();
    expect(h.read).toHaveBeenCalledTimes(3);
    expect(h.failures).toEqual(["w1:p1"]);
  }, 2_000);

  it("does not attribute a pending rollout read to a successor agent (#3760)", async () => {
    using h = codexHub(failed);
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    h.read.mockImplementation(async () => {
      reading.resolve();
      await release.promise;
      return "failed";
    });
    try {
      handlers.onStatus("w1:p1", "working", "codex");
      handlers.onStatus("w1:p1", "idle", "codex");
      await reading.promise;
      handlers.onStatus("w1:p1", "idle", "claude");
      release.resolve();
      await h.settled();
      expect(h.failures).toEqual([]);
    } finally { release.resolve(); }
  });

  it("lets no read begun while herdr still said working undo the failed rest, or tell it twice", async () => {
    using h = codexHub(failed);
    h.report("working");
    const release = await h.heldSnapshot();
    h.report("done");
    await h.looked();
    expect(h.last().status).toBe("idle");
    await release();
    expect((await h.snapshot()).panes[0]!.agent_status).toBe("idle");
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.failures).toEqual(["w1:p1"]);
  });

  it("keeps a failed rest when herdr gives the pane a new ID", async () => {
    using h = codexHub(failed);
    handlers.onStatus("w1:p1", "working", "codex");
    handlers.onStatus("w1:p1", "done", "codex");
    await h.looked();
    handlers.onPaneMoved("w1:p1", "w2:p1");
    h.herdrSays({ ...pane("done"), pane_id: "w2:p1", workspace_id: "w2", tab_id: "w2:t1" });
    expect((await h.snapshot()).panes[0]!.agent_status).toBe("idle");
    expect(h.failures).toEqual(["w1:p1"]);
  });

  it("takes no failure from the turn before while a retry's end is not written yet", async () => {
    using h = codexHub(retry);
    handlers.onStatus("w1:p1", "working", "codex");
    handlers.onStatus("w1:p1", "done", "codex");
    await h.looked();
    expect(h.last().status).toBe("done");
    expect(h.failures).toEqual([]);
  });

  it("looks again at a rollout a look could not find, a while later", async () => {
    using h = codexHub(failed);
    try {
      h.lookups.mockRejectedValueOnce(new Error("herdr did not answer"));
      handlers.onStatus("w1:p1", "working", "codex");
      handlers.onStatus("w1:p1", "done", "codex");
      await h.settled();
      expect(h.read).not.toHaveBeenCalled();
      h.herdrSays(pane("done"));
      await h.snapshot();
      expect(h.lookups).toHaveBeenCalledTimes(1);
      setSystemTime(new Date(Date.now() + 2_001));
      await h.snapshot();
      await h.looked();
      expect(h.lookups).toHaveBeenCalledTimes(2);
      expect(h.last().status).toBe("idle");
      expect(h.failures).toEqual(["w1:p1"]);
    } finally { setSystemTime(); }
  });

  it("finishes the turn after a failure once its rollout says it answered", async () => {
    using h = codexHub(failed);
    handlers.onStatus("w1:p1", "working", "codex");
    handlers.onStatus("w1:p1", "done", "codex");
    await h.looked();
    expect(h.last().status).toBe("idle");
    writeFileSync(h.path, `${retry}${JSON.stringify({ type: "event_msg", timestamp: "2026-11-12T05:56:01.000Z", payload: { type: "task_complete", turn_id: "retry", last_agent_message: "Done", error: null } })}\n`);
    h.herdrSays(pane("done"));
    await h.snapshot();
    await h.looked();
    expect(h.last().status).toBe("done");
    expect(h.alerts.at(-1)).toBe("done");
  });

  it("tells nothing of a retry still under way, read before herdr says it works, and still fails or finishes it after", async () => {
    using h = codexHub(failed);
    handlers.onStatus("w1:p1", "working", "codex");
    handlers.onStatus("w1:p1", "done", "codex");
    await h.looked();
    expect(h.last().status).toBe("idle");
    writeFileSync(h.path, retry);
    h.herdrSays(pane("idle"));
    await h.snapshot();
    await h.looked();
    expect(h.last().status).toBe("idle");
    expect(h.alerts).toEqual(["working", "idle"]);
    h.herdrSays(pane("unknown"));
    expect((await h.snapshot()).panes[0]!.agent_status).toBe("idle");
  });

  it("finishes a turn that answered", async () => {
    using h = codexHub(`${failed}${answered}`);
    handlers.onStatus("w1:p1", "working", "codex");
    handlers.onStatus("w1:p1", "idle", "codex");
    await h.looked();
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.last().status).toBe("done");
    expect(h.failures).toEqual([]);
  });

  it("tells nothing of a failure it never saw run: a pane found already at DONE, after a restart", async () => {
    using h = codexHub(failed);
    h.herdrSays(pane("done"));
    handlers.onBaseline([pane("done")]);
    expect((await h.snapshot()).panes[0]!.agent_status).toBe("done");
    handlers.onStatus("w1:p1", "done", "codex");
    expect(h.lookups).not.toHaveBeenCalled();
    expect(h.failures).toEqual([]);
  });
});

describe("the status hubs these tests build", () => {
  // no snapshot waits for its plan read: one that asked the herdr this run talks to waited on that herdr's answer, and
  // took its process lookups during whatever test ran when the answer came
  it("ask no herdr of a Codex pane's agent when a snapshot's plan read runs to its end", async () => {
    const h = hub();
    const read = Promise.withResolvers<void>();
    const ensure = h.status.plans.ensure.bind(h.status.plans);
    spyOn(h.status.plans, "ensure").mockImplementation((shown, asked) => {
      const done = ensure(shown, asked);
      if (shown.agent === "codex") void done.finally(read.resolve);
      return done;
    });
    h.herdrSays(pane("idle"));
    herdr.herdrRpcCountingForTests(true);
    try {
      await h.status.clientSnapshot();
      await read.promise;
      expect(herdr.herdrRpcCounts()["agent.get"]).toBeUndefined();
      expect(herdr.agentGet).toHaveBeenCalledWith("w1:p1");
    } finally { herdr.herdrRpcCountingForTests(false); }
  });
});

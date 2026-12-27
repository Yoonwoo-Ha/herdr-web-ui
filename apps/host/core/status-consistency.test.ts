import { describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrPane, ServerMessage } from "../../../packages/protocol/protocol.ts";
import { at, claude as planTranscript } from "../panes/session-plan.fixture.ts";
import { collectorSnapshot, handlers, useStatusFixtures } from "./status.fake.ts";

const { hub, root } = useStatusFixtures();
const pane = (agent_status: string, selection = "first", agent = "codex"): HerdrPane => ({
  pane_id: "p", workspace_id: "w", tab_id: "t", terminal_id: "term", revision: 1, focused: true,
  agent, agent_status, agent_session: { agent, kind: "id", value: "thread", source: "hook", selection },
});

describe("a status belongs to the selected conversation", () => {
  it.each(["selection", "terminal", "agent", "close", "move", "absence"] as const)(
    "clears a live pane's plan and context once and stays silent on retired IDs (%s)", async change => {
      const file = planTranscript();
      file.create("First session");
      file.add({ type: "assistant", timestamp: at(3), message: {
        role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 100 },
      } });
      const h = hub(file.path);
      const first = pane("idle", "first", "claude");
      h.herdrSays(first);
      await h.snapshot();
      await h.status.plans.refresh([first]);
      h.status.plans.poll();
      expect(h.status.plans.summaryOf("p")?.total).toBe(1);
      expect(h.status.plans.contextOf("p")?.used).toBe(100);

      const frames: ServerMessage[] = [];
      const send = spyOn(h.client, "send").mockImplementation((raw: string) => { frames.push(JSON.parse(raw)); return 1; });
      try {
        if (change === "agent") handlers.onStatus("p", "working", "aider");
        else if (change === "move") handlers.onPaneMoved("p", "q");
        else if (change === "close") handlers.onPaneClosed("p");
        else {
          if (change === "absence") h.herdrSays();
          if (change === "terminal") h.herdrSays({ ...first, terminal_id: "new" });
          if (change === "selection") h.herdrSays(pane("idle", "second", "claude"));
          await h.snapshot();
        }
        const deltas = frames.filter(frame => frame.type === "pane-status").filter(frame => frame.pane_id === "p");
        if (change === "close" || change === "move" || change === "absence") expect(deltas).toHaveLength(0);
        else {
          expect(deltas.filter(frame => frame.plan === null)).toHaveLength(1);
          expect(deltas.filter(frame => frame.context === null)).toHaveLength(1);
        }
      } finally { send.mockRestore(); }
    });

  it("says how full the context of the agent in a pane is and how far its plan, and nothing once another program is there", async () => {
    const file = planTranscript(), h = hub(file.path), first = pane("idle", "first", "claude");
    file.create("First session");
    file.add({ type: "assistant", timestamp: at(3), message: { role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "ok" }], usage: { input_tokens: 100 } } });
    expect(h.status.contextOf("p")).toBeNull();
    h.herdrSays(first);
    await h.snapshot();
    await h.status.plans.refresh([first]);
    h.status.plans.poll();
    expect(h.status.contextOf("p")?.used).toBe(100);
    expect(h.status.planOf("p")?.total).toBe(1);
    expect(h.status.contextOf("gone")).toBeNull();
    expect(h.status.planOf("gone")).toBeNull();
    handlers.onStatus("p", "working", "aider");
    expect(h.status.contextOf("p")).toBeNull();
    expect(h.status.planOf("p")).toBeNull();
  });

  it.each(["selection", "terminal"])("drops events from the previous %s while preserving other panes in an overlapping read", async change => {
    const h = hub();
    const first = pane("idle", "first", "aider");
    const peer = { ...first, pane_id: "peer", terminal_id: "other" };
    h.herdrSays(first, peer);
    await h.snapshot();
    const next = change === "selection" ? pane("idle", "second", "aider") : { ...first, terminal_id: "new" };
    h.herdrSays(next, peer);
    h.herdrAgents(next, peer);
    const release = await h.heldSnapshot();
    handlers.onStatus("p", "blocked", "aider");
    handlers.onStatus("peer", "working", "aider");
    const answer = await release();
    for (const rows of [answer.panes, answer.agents]) {
      expect(rows[0]).toMatchObject(next);
      expect(rows[1]?.agent_status).toBe("working");
    }
    expect((await h.snapshot()).panes[0]?.agent_status).toBe("idle");
  });

  it.each(["same", "terminal", "thread", "omitted"] as const)(
    "rechecks an unread finish after a bridge restart (report: %s)", async change => {
      const stateDir = mkdtempSync(join(root, "restart-"));
      const open = () => hub(undefined, undefined, undefined, () => "same-herdr", undefined, { stateDir });
      const previous = open();
      const worker = pane("working", "original-token", "aider");
      worker.agent_session!.value = "/private/logs/my-thread";
      previous.herdrSays(worker);
      await previous.snapshot();
      previous.herdrSays({ ...worker, agent_status: "idle" });
      expect((await previous.snapshot()).panes[0]?.agent_status).toBe("done");
      previous.status.collector.stop();
      const disk = readFileSync(join(stateDir, "completions.json"), "utf8");
      expect(disk).not.toContain(worker.agent_session!.value);
      expect(disk).not.toContain("original-token");

      const current = open();
      const next: HerdrPane = {
        ...worker, agent_status: "idle", terminal_id: change === "terminal" ? "replacement" : worker.terminal_id,
        agent_session: { ...worker.agent_session!, selection: "new-bridge-token",
          value: change === "thread" ? "/private/logs/other-thread" : worker.agent_session!.value },
      };
      current.herdrSays(change === "omitted" ? { ...next, agent_session: null } : next);
      const shown = await current.snapshot();
      expect(shown.panes[0]?.agent_status).toBe(change === "same" || change === "omitted" ? "done" : "idle");
      if (change === "omitted") {
        current.herdrSays({ ...next, agent_session: { ...next.agent_session!, value: "another" } });
        expect((await current.snapshot()).panes[0]?.agent_status).toBe("idle");
      }
    });

  it.each(["claude", "codex"])("a repeated %s start cannot clear a failed turn", async agent => {
    const h = hub();
    h.herdrSays(pane("working", "first", agent));
    await h.snapshot();
    h.status.hookTurn("p", agent, { turn: "began", prompt: "same" });
    h.status.hookTurn("p", agent, { turn: "ended", prompt: "same", failed: true });
    expect(h.lastFailed()).toBe(true);
    h.status.hookTurn("p", agent, { turn: "began", prompt: "same" });
    expect((await h.snapshot()).panes[0]?.turn_failed).toBe(true);
    h.status.hookTurn("p", agent, { turn: "began", prompt: "next" });
    expect(h.lastFailed()).toBe(false);
    expect(h.last().status).toBe("working");
    expect((await h.snapshot()).panes[0]?.turn_failed).toBeUndefined();
  });

  it("keeps the finish epoch and counter on display-only failure and recovery frames", async () => {
    const h = hub();
    h.herdrSays(pane("working"));
    const before = await h.snapshot();
    const frames: ServerMessage[] = [];
    const send = spyOn(h.client, "send").mockImplementation((raw: string) => { frames.push(JSON.parse(raw)); return 1; });
    try {
      h.status.hookTurn("p", "codex", { turn: "ended", prompt: "one", failed: true });
      h.status.hookTurn("p", "codex", { turn: "began", prompt: "two" });
      expect(frames.filter(frame => frame.type === "pane-status")).toMatchObject([
        { agent_status: "idle", turn_failed: true, finish_epoch: before.finish_epoch, finish_id: 0 },
        { agent_status: "working", finish_epoch: before.finish_epoch, finish_id: 0 },
      ]);
      expect((await h.status.deliverySnapshot()).panes[0]?.agent_status).toBe("working");
    } finally { send.mockRestore(); }
  });

  it("does not lend a hook failure or completed turn to a reopened conversation", async () => {
    const h = hub();
    h.herdrSays(pane("working"));
    await h.snapshot();
    h.status.hookTurn("p", "codex", { turn: "ended", prompt: "one", failed: true });
    expect((await h.snapshot()).panes[0]?.turn_failed).toBe(true);
    h.herdrSays(pane("idle", "second"));
    const next = (await h.snapshot()).panes[0]!;
    expect(next.turn_failed).toBeUndefined();
    expect(next.agent_status).toBe("idle");
    expect((await h.status.deliverySnapshot()).panes[0]?.agent_status).toBe("idle");
  });

  it("keeps a known selection through an omitted report, and starts the next selection fresh", async () => {
    const h = hub();
    h.herdrSays(pane("working"));
    await h.snapshot();
    h.herdrSays({ ...pane("idle"), agent_session: null });
    expect((await h.snapshot()).panes[0]?.agent_status).toBe("done");
    h.herdrSays(pane("idle", "second"));
    expect((await h.snapshot()).panes[0]?.agent_status).toBe("idle");
  });

  it("does not show the previous occupant's ready state in a passive read of a different agent", async () => {
    const h = hub();
    h.herdrSays(pane("idle"));
    await h.snapshot();
    h.herdrSays(pane("working", "other", "pi"));
    h.herdrAgents(pane("working", "other", "pi"));
    const view = await h.status.passiveSnapshot();
    expect([view.panes[0]?.agent_status, view.agents[0]?.agent_status]).toEqual(["working", "working"]);
    expect(h.pending.current("p")).toBeUndefined();
    h.herdrSays(pane("idle"));
    expect((await h.snapshot()).panes[0]?.agent_status).toBe("idle");
  });

  it("does not revive a forgotten agent when an older read arrives after an empty roster", async () => {
    const h = hub();
    h.herdrSays(pane("working", "old"));
    await h.snapshot();
    const release = await h.heldSnapshot();
    h.herdrSays();
    await h.snapshot();
    await release();
    h.status.hookTurn("p", "codex", { turn: "ended", prompt: null, failed: true });
    expect(h.last().status).toBeUndefined();
  });

  it("does not reuse an earlier ready reading when the runtime now asks or gives no proof of rest", () => {
    const h = hub();
    for (const status of ["blocked", "unknown", "new-state"]) {
      handlers.onStatus("p", "idle", "aider");
      handlers.onBaseline([pane(status, "first", "aider")], new Set(), Date.now() + 10);
      expect(h.pending.current("p")).toBe(status);
    }
  });
});

it("keeps a fresh native working report ahead of cached readiness on a passive read", async () => {
  const h = hub();
  h.herdrSays(pane("idle"));
  await h.snapshot();
  h.herdrSays(pane("working"));
  expect((await h.status.passiveSnapshot()).panes[0]?.agent_status).toBe("working");
  expect(h.pending.current("p")).toBeUndefined();
  h.herdrSays(pane("idle"));
  expect((await h.snapshot()).panes[0]?.agent_status).toBe("idle");
});

it("never calls an unnamed shell's rest a failed turn", async () => {
  const h = hub();
  const { agent: _agent, agent_session: _session, ...shell } = pane("idle");
  h.herdrSays(shell);
  for (const read of [h.status.clientSnapshot, h.status.passiveSnapshot, h.status.deliverySnapshot]) {
    expect((await read()).panes[0]?.turn_failed).toBeUndefined();
  }
});

it("retires a hook failure and work when a pane ID starts naming a different terminal", async () => {
  const h = hub();
  h.herdrSays(pane("working"));
  await h.snapshot();
  h.status.hookTurn("p", "codex", { turn: "ended", prompt: "one", failed: true });
  const replacement = { ...pane("idle"), terminal_id: "new" };
  h.herdrSays(replacement);
  h.herdrAgents(replacement);
  for (const read of [h.status.passiveSnapshot, h.status.clientSnapshot]) {
    const current = await read();
    expect(current.panes[0]?.turn_failed).toBeUndefined();
    expect(current.panes[0]?.agent_status).toBe("idle");
    expect(current.agents[0]?.agent_status).toBe("idle");
  }
});

it("preserves the finish and its identity across a pane move", async () => {
  const h = hub();
  h.herdrSays(pane("working"));
  await h.snapshot();
  h.herdrSays(pane("idle"));
  const before = await h.snapshot();
  expect(before.panes[0]?.agent_status).toBe("done");
  handlers.onPaneMoved("p", "next", "idle");
  h.herdrSays({ ...pane("idle"), pane_id: "next", workspace_id: "another" });
  const after = await h.snapshot();
  expect(after.panes[0]).toMatchObject({ pane_id: "next", agent_status: "done", finish_id: before.panes[0]!.finish_id });
  expect(after.finish_epoch).toBe(before.finish_epoch);
});

it("keeps a new turn that reported at the destination before the move arrived", async () => {
  const h = hub();
  h.herdrSays(pane("working"));
  await h.snapshot();
  h.status.hookTurn("p", "codex", { turn: "ended", prompt: "earlier", failed: true });
  handlers.onStatus("next", "working", "codex");
  h.status.hookTurn("next", "codex", { turn: "began", prompt: "current" });
  handlers.onPaneMoved("p", "next", "working");
  h.herdrSays({ ...pane("working", "second"), pane_id: "next" });
  const next = (await h.snapshot()).panes[0]!;
  expect(next.agent_status).toBe("working");
  expect(next.turn_failed).toBeUndefined();
  h.status.hookTurn("next", "codex", { turn: "ended", prompt: "earlier", failed: true });
  expect((await h.snapshot()).panes[0]?.turn_failed).toBeUndefined();
});

it("discards a moved turn if the first destination roster identifies another terminal", async () => {
  const h = hub();
  h.herdrSays(pane("working"));
  await h.snapshot();
  h.status.hookTurn("p", "codex", { turn: "ended", prompt: "old", failed: true });
  handlers.onPaneMoved("p", "next", "working");
  h.herdrSays({ ...pane("idle"), pane_id: "next", terminal_id: "new-terminal" });
  const shown = (await h.snapshot()).panes[0]!;
  expect(shown.agent_status).toBe("idle");
  expect(shown.turn_failed).toBeUndefined();
});

it("clears a hook failure after a snapshot-only rest and new work, without changing a passive read's evidence", async () => {
  const h = hub();
  h.herdrSays(pane("working"));
  await h.snapshot();
  h.status.hookTurn("p", "codex", { turn: "ended", prompt: "one", failed: true });
  h.herdrSays(pane("idle"));
  expect((await h.status.passiveSnapshot()).panes[0]?.turn_failed).toBe(true);
  h.herdrSays(pane("working"));
  expect((await h.snapshot()).panes[0]?.turn_failed).toBe(true);
  h.herdrSays(pane("idle"));
  expect((await h.snapshot()).panes[0]?.turn_failed).toBe(true);
  h.herdrSays(pane("working"));
  const next = await h.snapshot();
  expect(next.panes[0]?.agent_status).toBe("working");
  expect(next.panes[0]?.turn_failed).toBeUndefined();
});

it("keeps a question visible when the runtime reports it during a failure", async () => {
  const h = hub();
  h.herdrSays(pane("working"));
  await h.snapshot();
  h.status.hookTurn("p", "codex", { turn: "ended", prompt: "one", failed: true });
  h.herdrSays(pane("blocked"));
  for (const read of [h.status.passiveSnapshot, h.status.clientSnapshot]) {
    const shown = (await read()).panes[0];
    expect(shown?.agent_status).toBe("blocked");
    expect(shown?.turn_failed).toBeUndefined();
  }
});

it("keeps the full roster of a collector read that overtook a client request", async () => {
  const h = hub();
  h.herdrSays(pane("working", "first"));
  await h.snapshot();
  const release = await h.heldSnapshot();
  h.herdrSays(pane("idle", "next"));
  await collectorSnapshot();
  const old = await release();
  expect(old.panes[0]?.agent_session?.selection).toBe("next");
  expect(old.panes[0]?.agent_status).toBe("idle");
  expect((await h.snapshot()).panes[0]?.agent_status).toBe("idle");
});

it("never pairs a replacement agent's event with a previous conversation binding", async () => {
  const h = hub();
  h.herdrSays(pane("working"));
  h.herdrAgents(pane("working"));
  await h.snapshot();
  const release = await h.heldSnapshot();
  handlers.onStatus("p", "blocked", "aider");
  const answer = await release();
  for (const item of [answer.panes[0], answer.agents[0]]) {
    expect(item?.agent_session).toBeNull();
    expect(item?.agent_status).toBe("blocked");
    expect(item?.agent).toBe("aider");
  }
});

it("retires a question's text and clock when the same agent resumes during a read", async () => {
  const h = hub();
  const question = {
    ...pane("blocked"), agent_kind: "permission", agent_message: "Allow?",
    core_status_time: { state: "blocked", status_ms: 100 },
  };
  h.herdrSays(question);
  h.herdrAgents(question);
  await h.snapshot();
  const release = await h.heldSnapshot();
  const time = { state: "working", status_ms: 200 };
  handlers.onStatus("p", "working", "codex", undefined, time);
  const next = await release();
  expect(next.panes[0]).toMatchObject({ agent_status: "working", core_status_time: time });
  expect(next.panes[0]).not.toHaveProperty("agent_message");
  expect(next.panes[0]).not.toHaveProperty("agent_kind");
  expect(next.agents[0]?.agent_status).toBe("working");
});

it("does not revive an unanswered question after work and another question overtake a read", async () => {
  const h = hub();
  h.herdrSays({ ...pane("blocked"), agent_message: "First?", agent_kind: "question" });
  await h.snapshot();
  const release = await h.heldSnapshot();
  handlers.onStatus("p", "working", "codex");
  handlers.onStatus("p", "blocked", "codex");
  const next = await release();
  expect(next.panes[0]?.agent_status).toBe("blocked");
  expect(next.panes[0]).not.toHaveProperty("agent_message");
  expect(next.panes[0]).not.toHaveProperty("agent_kind");
});

it("keeps a later agent change ahead of every overlapping client read", async () => {
  const h = hub();
  h.herdrSays({
    ...pane("working"), agent_kind: "permission", agent_message: "Old question", agent_progress: 60,
    core_status_time: { state: "working", status_ms: 100 }, context: { used: 25, window: 100 },
  });
  h.herdrAgents(pane("working"));
  const release = await h.heldSnapshot();
  await h.snapshot();
  handlers.onStatus("p", "blocked", "aider");
  const late = await release();
  for (const row of [late.panes[0], late.agents[0]]) {
    expect(row).toMatchObject({ agent: "aider", agent_status: "blocked", agent_session: null });
  }
  for (const key of ["agent_kind", "agent_message", "agent_progress", "core_status_time", "context"]) {
    expect(late.panes[0]).not.toHaveProperty(key);
  }
});

it("uses the most recent selection even if both a client and the collector passed a slow read", async () => {
  const h = hub();
  h.herdrSays(pane("working"));
  const release = await h.heldSnapshot();
  await h.snapshot();
  h.herdrSays(pane("idle", "next"));
  await collectorSnapshot();
  const late = await release();
  expect(late.panes[0]?.agent_session?.selection).toBe("next");
  expect(late.panes[0]?.agent_status).toBe("idle");
});

it.each(["unknown", "paused"])("does not lend stale readiness to %s in a passive read", async status => {
  const h = hub();
  h.herdrSays(pane("idle"));
  await h.snapshot();
  h.herdrSays(pane(status));
  expect((await h.status.passiveSnapshot()).panes[0]?.agent_status).toBe(status);
});

it("stops once and accepts no late hook or read as proof of a finish after shutdown", async () => {
  const h = hub();
  h.herdrSays(pane("working", "a"));
  await h.snapshot();
  h.herdrSays(pane("idle", "a"));
  const release = await h.heldSnapshot();
  h.status.collector.stop();
  h.status.collector.stop();
  h.status.hookTurn("p", "codex", { turn: "ended", prompt: null, failed: true });
  const answer = await release();
  expect(answer.panes[0]?.agent_status).toBe("idle");
  expect(answer.panes[0]?.finish_id).toBeUndefined();
  expect(h.last().status).toBeUndefined();
});

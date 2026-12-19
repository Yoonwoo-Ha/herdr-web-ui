import { expect, it } from "bun:test";
import type { ConversationPart } from "../packages/protocol/conversation.ts";
import { withTempDir } from "../packages/protocol/fs-test-helpers.ts";
import { remotePlan, runRemoteReviews } from "./remote-reviews.ts";

const args = ["codex", "one", "host-w", "two", "web-w"];
const run = "136843b8-dd06-49cf-aa49-649c50ec9957";
const relay = "http://127.0.0.1:7317";
const launch = () => remotePlan([...args, "--live", run]);
const inspect = () => remotePlan([...args, "--read", run]);

function machines(answer?: ConversationPart[]) {
  const calls: string[] = [];
  const changes = { loseReply: false, stale: false, switched: false, wrongPrompt: false, missing: false, paused: false };
  const bothStarted = Promise.withResolvers<void>();
  const lookup: Parameters<typeof runRemoteReviews>[1] = id => {
    const target = launch().targets[id === "one" ? 0 : 1]!;
    const { agent, workspaceId, prompt } = target;
    const paneId = "same-pane-id";
    const selected = { machineId: id, paneId, binding: id + "-binding" };
    let changed = false;
    return {
      id,
      workspaces: { async list() {
        return changes.missing && id === "two" ? [] : [{
          workspace_id: workspaceId, active_tab_id: "tab", agent_status: "idle", focused: true,
          label: id, number: 1, pane_count: 1, tab_count: 1,
        }];
      } },
      sessions: {
        async spawn(input) {
          calls.push(id + "/" + input.workspaceId);
          if (calls.length === 2 || changes.missing) bothStarted.resolve();
          await bothStarted.promise;
          if (id === "one" && changes.loseReply) throw new Error("lost");
          return { machineId: id, paneId, workspaceId, terminalId: "terminal", agent, target: selected, receipt: { ok: true } };
        },
        async list() {
          return [{
            paneId, workspaceId, agent, tabId: "tab", terminalId: "terminal", targetRefusal: null, label: null, session: null,
            target: changes.stale || changed ? { ...selected, binding: "changed" } : selected,
            status: changes.paused ? "blocked" : "done",
          }];
        },
        get() {
          return { async read() {
            calls.push("read/" + id);
            changed = changes.switched;
            return { source: "codex-transcript", turns: [
              { role: "user", ts: null, parts: [{ kind: "text", text: changes.wrongPrompt ? "different" : prompt }] },
              { role: "assistant", ts: null, parts: answer ?? [{ kind: "text", text: "answer on " + id }] },
            ] };
          } };
        },
      },
    };
  };
  return { calls, changes, lookup };
}

it("requires exactly two distinct named remote destinations and never executes a preview", () =>
  withTempDir("remote-preview-", async dir => {
    for (const bad of [[], ["agy", "local", "a", "two", "b"], ["codex", "one", "a", "one", "b"], [...args, "--live"], [...args, "--live", "../elsewhere"]]) {
      expect(() => remotePlan(bad)).toThrow();
    }
    const { lookup, calls } = machines();
    await expect(runRemoteReviews(remotePlan(args), lookup, relay, dir)).rejects.toThrow();
    expect(calls).toEqual([]);
  }));

it("starts both PCs concurrently and reads only the original recipients when pane IDs coincide", () =>
  withTempDir("remote-two-", async dir => {
    const { lookup, calls } = machines();
    const started = await runRemoteReviews(launch(), lookup, relay, dir);
    expect(calls).toEqual(["one/host-w", "two/web-w"]);
    expect(started.map(row => row.state)).toEqual(["submitted", "submitted"]);
    expect(JSON.stringify(started)).not.toContain("-binding");
    const results = await runRemoteReviews(inspect(), lookup, relay, dir);
    expect(results).toMatchObject([{ machineId: "one", text: "answer on one" }, { machineId: "two", text: "answer on two" }]);
    await expect(runRemoteReviews(inspect(), lookup, "http://127.0.0.1:7777", dir)).rejects.toThrow();
    await expect(runRemoteReviews(launch(), lookup, relay, dir)).rejects.toThrow();
    expect(calls).toHaveLength(4);
  }));

it("preserves final answer blocks in order and holds an unfinished or failed reply", () =>
  withTempDir("remote-answer-", async dir => {
    const answer: ConversationPart[] = [
      { kind: "text", text: "working" },
      { kind: "text", phase: "commentary", text: "checking" },
      { kind: "text", phase: "final_answer", text: "first finding" },
      { kind: "text", phase: "final_answer", text: "second finding" },
    ];
    const { lookup } = machines(answer);
    await runRemoteReviews(launch(), lookup, relay, dir);
    const results = await runRemoteReviews(inspect(), lookup, relay, dir);
    expect(results[0]).toMatchObject({ state: "reply", text: "first finding\nsecond finding" });
    for (const tail of [{ kind: "text", text: "failed", failed: true }, { kind: "text", text: "checking", phase: "commentary" }] as const) {
      answer.push(tail);
      const held = await runRemoteReviews(inspect(), lookup, relay, dir);
      expect(held[0]?.state).toBe("needs_terminal");
      answer.pop();
    }
  }));

it("holds when a conversation switches before or during a read, blocks, or no longer shows this request", () =>
  withTempDir("remote-stale-", async dir => {
    const { lookup, calls, changes } = machines();
    await runRemoteReviews(launch(), lookup, relay, dir);
    for (const key of ["stale", "paused", "switched", "wrongPrompt"] as const) {
      changes[key] = true;
      const results = await runRemoteReviews(inspect(), lookup, relay, dir);
      expect(results.every(row => row.state === (key === "paused" ? "blocked" : "needs_terminal"))).toBe(true);
      expect(JSON.stringify(results)).not.toContain("answer on");
      if (key === "stale" || key === "paused") expect(calls).toHaveLength(2);
      changes[key] = false;
    }
  }));

it("never relaunches an unconfirmed worker or falls back to a local workspace", () =>
  withTempDir("remote-unconfirmed-", async dir => {
    const { lookup, calls, changes } = machines();
    changes.loseReply = changes.missing = true;
    const results = await runRemoteReviews(launch(), lookup, relay, dir);
    expect(results.map(row => row.state)).toEqual(["unconfirmed", "workspace_unconfirmed"]);
    await expect(runRemoteReviews(launch(), lookup, relay, dir)).rejects.toThrow();
    expect((await runRemoteReviews(inspect(), lookup, relay, dir)).every(row => row.state === "unconfirmed")).toBe(true);
    expect(calls).toEqual(["one/host-w"]);
  }));

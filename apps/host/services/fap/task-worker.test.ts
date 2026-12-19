import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Hello, Json, JsonObject, Link, Result } from "../../../../packages/fap-link/link.ts";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { TASK_REPORT_MAX } from "../../../../packages/protocol/native-task.ts";
import { AuditLog } from "../access/audit-log.ts";
import { cancelFapTask, readFapTask, startFapTask, type FapTaskStart } from "./task-worker.ts";

const input = {
  id: "5640ba77-ab2c-4247-8ac1-53d3ff364907", agent: "agy-acp", surface: "acp-v1", permission: "read-only",
  cwd: resolve("workspace"), label: "Review", prompt: "private task", model: "test-model",
} as const satisfies FapTaskStart;
const ref = { hostId: "host-a", threadId: "019abcde-7446-7fe1-81d3-3e42574c9376", turnId: "t0001" };
const hello: Hello = {
  link: 1, host_id: ref.hostId, access: "operate", preset_ceiling: "auto",
  ops: ["harnesses", "thread_create", "thread_read", "thread_interrupt", "thread_retract"],
};
const capabilities = { placement: "local", presets: ["read-only", "full-access"] };
const surface = { id: input.surface, available: true, capabilities };
const harness = { id: input.agent, available: true, route: "local", surfaces: [surface] };
const directory = { kind: "ok", device: "local", harnesses: [harness] } as const;
const view = { thread: ref.threadId, harness: input.agent, surface: input.surface, permission_preset: input.permission, requests: "wait", cwd: input.cwd };
const receipt = { thread: ref.threadId, turn_id: ref.turnId, delivery: "new_turn" };
const created = { kind: "ok", thread: view, prompt: receipt } as const;
const turn = (status: string, fields: JsonObject = {}) => ({
  kind: "ok", thread: view, turn: { turn_id: ref.turnId, status, ...fields }, requests: [],
} as const);

function rig(...replies: Result[]) {
  const calls: { op: string; params: Json }[] = [];
  const link: Link = {
    hello: async () => hello,
    async call(op, params) {
      calls.push({ op, params });
      const reply = replies.shift();
      if (!reply) throw new Error("unexpected call");
      return reply;
    },
    subscribe() { throw new Error("no live stream"); },
    async close() { throw new Error("a task never closes the shared link"); },
  };
  return { link, calls };
}

describe("a task on this PC's agent link", () => {
  it("creates only the requested local surface under a stable key and audits the action without its prompt", () =>
    withTempDir("task-link-", async dir => {
      const { link, calls } = rig(directory, created);
      const log = new AuditLog(dir);
      let dispatched = 0;
      try {
        const started = await startFapTask(input, {
          link, audit: { log, actor: { who: { via: "local" }, client: "ovis-sdk" } },
          beforeCreate: async () => calls.length === 1, onDispatch: () => { dispatched++; },
        });
        expect(started).toEqual(ref);
        expect(dispatched).toBe(1);
        expect(calls).toEqual([
          { op: "harnesses", params: { harness: input.agent } },
          { op: "thread_create", params: {
            harness: input.agent, surface: input.surface, cwd: input.cwd, model: input.model, prompt: input.prompt,
            name: "Review-53d3ff364907", permission_preset: "read-only", requests: "wait",
            parent: "none", handover: "none", idempotency_key: input.id,
          } },
        ]);
      } finally { log.close(); }
      const audit = readFileSync(log.path, "utf8");
      expect(audit).toContain("fap thread_create");
      expect(audit).not.toContain(input.prompt);
    }));

  it("holds an unknown, offline, ambiguous, remote or permission-incompatible surface without falling back", async () => {
    for (const rows of [[], [harness, harness], [{ ...harness, available: false }], [{ ...harness, route: "reach" }],
      [{ ...harness, surfaces: [] }], [{ ...harness, surfaces: [{ ...surface, available: false }] }],
      [{ ...harness, surfaces: [{ ...surface, capabilities: { ...capabilities, placement: "relay" } }] }],
      [{ ...harness, surfaces: [{ ...surface, capabilities: { ...capabilities, presets: ["auto"] } }] }],
      [{ ...harness, surfaces: [{ ...surface, id: "terminal" }] }]]) {
      const { link, calls } = rig({ ...directory, harnesses: rows });
      await expect(startFapTask(input, { link })).rejects.toMatchObject({ code: "fap_unsupported", uncertain: false });
      expect(calls.map(call => call.op)).toEqual(["harnesses"]);
    }
  });

  it("uses the preset to resolve tool requests for an explicitly selected full-access background worker", async () => {
    const ask = { ...input, permission: "full-access" } as const;
    const { requests: _requests, ...base } = view;
    for (const policy of [{ requests: "preset" }, {}]) {
      const { link, calls } = rig(directory, { ...created, thread: { ...base, permission_preset: ask.permission, ...policy } });
      link.hello = async () => ({ ...hello, preset_ceiling: "full-access" });
      expect(await startFapTask(ask, { link })).toEqual(ref);
      expect(calls[1]?.params).toMatchObject({ permission_preset: "full-access", requests: "preset" });
    }
  });

  it("requires an advertised interactive terminal, explicit ceiling and no model override", async () => {
    const ask = { ...input, surface: "terminal-interactive", permission: "full-access" as const, model: undefined };
    const launch = { ...surface, id: ask.surface, capabilities: { ...capabilities, interactive_terminal: true } };
    for (const terminal of [launch, { ...launch, capabilities }]) {
      const { link, calls } = rig({ ...directory, harnesses: [{ ...harness, surfaces: [terminal] }] },
        { ...created, thread: { ...view, surface: ask.surface, permission_preset: ask.permission } });
      link.hello = async () => ({ ...hello, preset_ceiling: "full-access" });
      for (const change of [{ surface: "terminal" }, { permission: "read-only" as const }, { model: "other" }]) {
        await expect(startFapTask({ ...ask, ...change }, { link })).rejects.toMatchObject({ code: "fap_unsupported" });
      }
      expect(calls).toHaveLength(0);
      if (terminal === launch) {
        expect(await startFapTask(ask, { link })).toEqual(ref);
        expect(calls[1]?.params).toMatchObject({ requests: "wait" });
      } else await expect(startFapTask(ask, { link })).rejects.toMatchObject({ code: "fap_unsupported" });
    }
  });

  it("rejects a different plan host before probing or starting any worker", async () => {
    const { link, calls } = rig();
    const expected = { hostId: "other", terminalId: "t1", cwd: input.cwd, workspaceId: "w" };
    await expect(startFapTask({ ...input, expected }, { link })).rejects.toMatchObject({ code: "fap_host_changed" });
    expect(calls).toHaveLength(0);
  });

  it("never probes when permission exceeds the host ceiling or the caller cannot operate", async () => {
    const { link, calls } = rig();
    await expect(startFapTask({ ...input, permission: "full-access" }, { link })).rejects.toMatchObject({ code: "fap_access" });
    link.hello = async () => ({ ...hello, access: "read" });
    await expect(startFapTask(input, { link })).rejects.toMatchObject({ code: "fap_access" });
    link.hello = async () => ({ legacy: true });
    await expect(startFapTask(input, { link })).rejects.toMatchObject({ code: "fap_host_unverified" });
    expect(calls).toEqual([]);
  });

  it("rechecks the source and grant after discovery and before dispatch", async () => {
    for (const reason of ["moved", "revoked", "changed-host"]) {
      const { link, calls } = rig(directory);
      let allowed = true;
      let dispatched = false;
      await expect(startFapTask(input, {
        link, allowed: () => allowed, onDispatch: () => { dispatched = true; },
        async beforeCreate() {
          if (reason === "revoked") allowed = false;
          if (reason === "changed-host") link.hello = async () => ({ ...hello, host_id: "other" });
          return reason !== "moved";
        },
      })).rejects.toMatchObject({ uncertain: false });
      expect(dispatched).toBe(false);
      expect(calls.map(call => call.op)).toEqual(["harnesses"]);
    }
  });

  it("keeps losing a create reply or getting an inconsistent receipt uncertain, with no second create", async () => {
    for (const response of [
      { ...created, prompt: { ...receipt, thread: "another" } },
      { ...created, thread: { ...view, surface: "terminal" } },
      { ...created, thread: { ...view, permission_preset: "full-access" } },
      { ...created, thread: { ...view, requests: "preset" } },
      { ...created, thread: { ...view, thread: "alias" }, prompt: { ...receipt, thread: "alias" } },
      { kind: "error", error: { code: "device_unavailable", message: "private text", details: { prior_effect: true } } },
    ] as const) {
      const { link, calls } = rig(directory, response);
      await expect(startFapTask(input, { link })).rejects.toMatchObject({ uncertain: true });
      expect(calls).toHaveLength(2);
    }
  });

  it("returns a bounded report only for the exact turn, and wakes for that turn's pending question", async () => {
    const { link, calls } = rig(
      { ...turn("running"), requests: [{ request_id: "q", turn_id: ref.turnId, blocking: true }] },
      { ...turn("running"), requests: [{ request_id: "other", turn_id: "t0002" }] },
      turn("success", { response: "a".repeat(5000), result_path: "/private" }),
    );
    expect(await readFapTask(ref, 60_000, { link })).toEqual({ state: "working", waiting: true });
    expect(calls[0]).toEqual({ op: "thread_read", params: { thread: ref.threadId, limit: 1, wait_ms: expect.any(Number) } });
    expect((calls[0]!.params as JsonObject)["wait_ms"]).toBeLessThanOrEqual(1000);
    expect(await readFapTask(ref, 0, { link })).toEqual({ state: "working", waiting: false });
    const done = await readFapTask(ref, 0, { link });
    expect(done).toMatchObject({ state: "done", report: { outcome: "completed", artifacts: [] } });
    expect(done.report?.summary).toHaveLength(TASK_REPORT_MAX);
    expect(JSON.stringify(done)).not.toContain("/private");
  });

  it("never follows a different host, a prefix or another turn through read or cancellation", async () => {
    const { link, calls } = rig(turn("success", { turn_id: "t0002", response: "other" }), turn("running", { turn_id: "t0002" }));
    expect(await readFapTask(ref, 0, { link })).toEqual({ state: "unknown", waiting: false, reason: "fap_target_changed" });
    expect((await cancelFapTask(ref, { link })).state).toBe("unknown");
    expect((await cancelFapTask({ ...ref, threadId: "alias" }, { link })).state).toBe("unknown");
    expect((await cancelFapTask({ ...ref, hostId: "another" }, { link })).state).toBe("unknown");
    expect(calls.map(call => call.op)).toEqual(["thread_read", "thread_read"]);
  });

  it("uses a turn-scoped interrupt or withdrawal and confirms the outcome by reading again", async () => {
    for (const status of ["queued", "running"]) {
      const end = status === "queued" ? "canceled" : "interrupted";
      const { link, calls } = rig(turn(status), { kind: "ok", thread: ref.threadId, turn_id: ref.turnId }, turn(end));
      expect(await cancelFapTask(ref, { link })).toEqual({ state: "cancelled", waiting: false });
      expect(calls.map(call => call.op)).toEqual(["thread_read", status === "queued" ? "thread_retract" : "thread_interrupt", "thread_read"]);
      expect(calls[1]?.params).toEqual({ thread: ref.threadId, turn_id: ref.turnId });
    }
  });

  it("does not mistake a completed turn or an unconfirmed stop for a cancellation", async () => {
    const { link } = rig(turn("running"), { kind: "ok", thread: ref.threadId, interrupted: false }, turn("success", { response: "done" }),
      turn("running"), { kind: "ok", thread: "another", interrupted: true }, turn("lost"), turn("error"));
    expect((await cancelFapTask(ref, { link })).state).toBe("done");
    expect((await cancelFapTask(ref, { link })).state).toBe("unknown");
    expect((await readFapTask(ref, 0, { link })).state).toBe("unknown");
    expect((await readFapTask(ref, 0, { link })).state).toBe("failed");
  });

  it("rechecks the exact turn if a runner starts while a queued turn is being withdrawn", async () => {
    const lostRace = { kind: "ok", thread: ref.threadId, turn_id: ref.turnId, retracted: false, reason: "too_late" } as const;
    const { link, calls } = rig(turn("queued"), lostRace, turn("running"),
      { kind: "ok", thread: ref.threadId, turn_id: ref.turnId, interrupted: true }, turn("interrupted"),
      turn("queued"), lostRace, turn("running", { turn_id: "t0002" }));
    expect((await cancelFapTask(ref, { link })).state).toBe("cancelled");
    expect((await cancelFapTask(ref, { link })).state).toBe("unknown");
    expect(calls.filter(call => call.op === "thread_interrupt")).toEqual([{
      op: "thread_interrupt", params: { thread: ref.threadId, turn_id: ref.turnId },
    }]);
  });

  it("holds cancellation when access changes while the turn is being read", async () => {
    const { link, calls } = rig(turn("running"));
    await expect(cancelFapTask(ref, { link, allowed: () => calls.length === 0 })).rejects.toMatchObject({ code: "fap_access" });
    expect(calls.map(call => call.op)).toEqual(["thread_read"]);
  });

  it("releases an aborted waiter during hello and sends nothing", async () => {
    const { link, calls } = rig();
    const controller = new AbortController();
    link.hello = () => new Promise(() => {});
    const read = readFapTask(ref, 1000, { link, signal: controller.signal });
    controller.abort();
    await expect(read).rejects.toMatchObject({ code: "fap_access" });
    expect(calls).toEqual([]);
  });
});

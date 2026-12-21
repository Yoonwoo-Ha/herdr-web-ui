import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import type { NativeTask } from "../../../packages/protocol/native-task.ts";
import { createOvisClient } from "../../../packages/sdk/index.ts";
import { invokeSurface } from "../../../packages/sdk/surface.ts";
import * as herdr from "../herdr/client.ts";
import * as claude from "../agents/claude/claude-selection.ts";
import * as agy from "../panes/agy-selection.ts";
import { NativeTasks } from "../core/native-tasks.ts";
import { DelegationBook } from "../core/delegations.ts";
import { nativeTaskRoutes } from "./native-task-routes.ts";

afterEach(() => mock.restore());

const input = { from: "A", key: "review-1", agent: "codex", prompt: "Private request text", label: "Review" } as const;
const assignment = {
  from: "A", to: "B", key: input.key, agent: "agy", prompt: input.prompt,
  target: { machineId: "local", paneId: "B", binding: agy.agyBinding({ agent: "agy", pane_id: "B", terminal_id: "terminal-B" }, "first", "r1")! },
} as const;

const harnesses = ["claude", "codex", "agy"] as const;
type Harness = typeof harnesses[number];
function host(dir?: string, caller: Harness = "codex", worker: Harness = "codex") {
  const nativeTasks = new NativeTasks(dir);
  const state = { drive: true, readOnly: false, agentStarted: true, replaceWorker: false, session: "first", runtime: "r1", creates: 0, launches: 0, bridge: false,
    workspace: "w", status: "idle", background: false, failed: false, waiting: false, owner: true, cwd: process.cwd() };
  const orders: string[] = [];
  const agents = { launch: async (pane: string, launch: { kind: string }) => {
    expect([pane, launch.kind]).toEqual(["B", worker]);
    state.launches++;
    return state.agentStarted ? { agent_started: true } : { agent_started: false, error: { code: "agent_start_failed" } };
  } };
  const created = Promise.withResolvers<void>();
  const sessions = {
    captureLifetime: () => { const lifetime = state.runtime; return () => state.runtime === lifetime; },
    create: async (options: unknown) => {
      expect(options).toEqual({ workspaceId: "w", label: "Review" });
      state.creates++;
      await created.promise;
      return { workspace_id: "w", pane_id: "B", terminal_id: "terminal-B" };
    },
  };
  const accepted = Promise.withResolvers<void>();
  const acceptedAgain = Promise.withResolvers<void>();
  const delegations = new DelegationBook({
    waiting: () => state.waiting,
    send(order) {
      orders.push(order.text);
      return { abort() {}, done: Promise.resolve({ sent: true }), scope: "scope" };
    },
    publish: frame => {
      nativeTasks.observe(frame.delegations);
      if (frame.delegations.some(item => item.state === "accepted")) accepted.resolve();
      if (frame.delegations.some(item => item.id === "delegation-2" && item.state === "accepted")) acceptedAgain.resolve();
    },
    now: () => Date.now(), newId: () => orders.length ? "delegation-" + (orders.length + 1) : "delegation", schedule: () => () => {},
  });
  spyOn(claude, "selectedClaudePane").mockImplementation(async pane => ({ ...pane, agent_session: {
    agent: "claude", kind: "id", value: state.session, selection: state.session, source: "ovis:claude",
  } }));
  spyOn(claude, "claudeSelectionCurrent").mockReturnValue(true);
  spyOn(agy, "agySelection").mockImplementation(async () => state.session);
  spyOn(herdr, "paneProcessInfo").mockImplementation(async id => ({ pane_id: id, shell_pid: 123,
    foreground_processes: [{ pid: 456, name: worker, argv: [worker] }] }) as never);
  const passiveSnapshot = async () => ({ herdr_lifetime: state.runtime, workspaces: [{ workspace_id: "w" }], tabs: [], agents: [], panes: ["A", "B"].map(id => ({
    pane_id: id, cwd: state.cwd, terminal_id: id === "B" && state.replaceWorker ? "other" : "terminal-" + id, workspace_id: id === "B" ? state.workspace : "w",
    tab_id: "tab-" + id, agent: id === "A" ? caller : worker, agent_status: id === "B" ? state.status : "idle",
    ...(id === "B" && state.background ? { background_wait: true } : {}),
    ...(id === "B" && state.failed ? { turn_failed: true } : {}),
    agent_session: (id === "A" ? caller : worker) !== "codex" ? null : { agent: "codex", kind: "id", value: state.session, selection: state.session, source: "ovis:codex" },
  })) });
  const core = { nativeTasks, sessions, agents, delegations, passiveSnapshot, broadcastAll() {} };
  const client = createOvisClient({ transport: {
    openSocket() { throw new Error("unexpected socket"); },
    async fetch(path, init) {
      const url = new URL(path, "http://host");
      const request = new Request(url, init);
      const response = await nativeTaskRoutes({
        request, url, pathname: url.pathname, loginOwner: "token", readOnly: state.readOnly, bridgeAuthorized: state.bridge,
        permissions: { owner: state.owner, terminalGrant: () => ({ deviceId: "own", readOnly: state.readOnly }) },
        ctx: { services: { core, options: {}, devices: { canDrive: () => state.drive } }, peer: { kind: "direct" }, timeout() {} },
      } as never);
      if (!(response instanceof Response)) throw new Error("no handler");
      return response;
    },
  } });
  return { client, state, orders, created, delegations, nativeTasks, accepted: accepted.promise, acceptedAgain: acceptedAgain.promise };
}

describe("native task lifecycle", () => {
  it("assigns to an existing Agy once with its current permissions and keeps a report across restart", () =>
    withTempDir("task-assign-", async dir => {
      const { client, state, orders, accepted, nativeTasks } = host(dir, "codex", "agy");
      state.status = "done";
      const task = await invokeSurface(client, "tasks.assign", assignment) as NativeTask;
      await accepted;
      expect(await client.tasks.assign(assignment)).toMatchObject({ id: task.id, to: "B", state: "accepted" });
      expect(orders).toHaveLength(1);
      expect(orders[0]).toContain(task.id);
      const waiting = client.tasks.wait(task.id, { waitMs: 1000 });
      await client.tasks.report(task.id, { by: "B", outcome: "completed", summary: "reviewed" });
      expect(await waiting).toMatchObject({ report: { summary: "reviewed" } });
      await expect(client.tasks.start({ ...input, agent: "agy" })).rejects.toMatchObject({ code: "task_key_reused" });
      await expect(client.tasks.assign({ ...assignment, target: { ...assignment.target, binding: "other" } })).rejects.toMatchObject({ code: "task_key_reused" });
      expect([state.creates, state.launches]).toEqual([0, 0]);
      nativeTasks.stop();
      expect(readFileSync(join(dir, "native-tasks-v1.json"), "utf8")).not.toContain("first");
      const restored = host(dir, "codex", "agy");
      expect(await restored.client.tasks.assign(assignment)).toMatchObject({ id: task.id, report: { summary: "reviewed" } });
      expect(restored.orders).toHaveLength(0);
    }));

  it("never sends to a busy, blocked, unverified, moved or replaced worker and never starts a replacement", async () => {
    for (const change of [{ status: "working" }, { status: "blocked" }, { status: "unknown" }, { status: "paused" },
      { status: "done", background: true }, { status: "idle", failed: true }, { waiting: true }, { session: "" },
      { session: "second" }, { workspace: "other" }, { runtime: "r2" }, { replaceWorker: true }]) {
      const { client, state, orders } = host(undefined, "codex", "agy");
      Object.assign(state, change);
      const task = await client.tasks.assign(assignment);
      expect(await client.tasks.wait(task.id, { waitMs: 1000 })).toMatchObject({ state: "needs_terminal", to: "B" });
      expect([state.creates, state.launches, orders.length]).toEqual([0, 0, 0]);
    }
  });

  it("accepts at most one simultaneous assignment before the reused pane reports activity", async () => {
    const { client, orders, accepted } = host(undefined, "codex", "agy");
    const tasks = await Promise.all([client.tasks.assign(assignment), client.tasks.assign({ ...assignment, key: "another" })]);
    await accepted;
    const results = await Promise.all(tasks.map(task => client.tasks.read(task.id)));
    expect(results.map(t => t.state).sort()).toEqual(["accepted", "needs_terminal"]);
    expect(results.find(t => t.state === "needs_terminal")?.reason).toBe("task_worker_busy");
    expect(orders).toHaveLength(1);
  });

  it("follows a human approval on the same ID, then reuses that Agy for a second review", async () => {
    const { client, state, orders, accepted, acceptedAgain, delegations } = host(undefined, "codex", "agy");
    const first = await client.tasks.assign(assignment);
    await accepted;
    const status = (agent_status: string) => {
      state.status = agent_status;
      delegations.observe({ type: "pane-status", pane_id: "B", agent_status });
    };
    delegations.receipt({ type: "task-receipt", pane_id: "B", state: "outcome_unknown", request_id: "delegation" }, "scope");
    status("blocked");
    expect(await client.tasks.wait(first.id, { waitMs: 1000 })).toMatchObject({ waiting: true });
    status("working");
    await client.tasks.report(first.id, { by: "B", outcome: "completed", summary: "first report" });
    status("done");
    const second = await client.tasks.assign({ ...assignment, key: "second", prompt: "Review the new diff" });
    expect(second.id).not.toBe(first.id);
    await acceptedAgain;
    expect(await client.tasks.read(second.id)).toMatchObject({ to: "B", state: "accepted" });
    await client.tasks.report(second.id, { by: "B", outcome: "completed", summary: "second report" });
    expect(await client.tasks.read(first.id)).toMatchObject({ report: { summary: "first report" } });
    expect([state.creates, state.launches, orders.length]).toEqual([0, 0, 2]);
  });

  it("names a folder trust gate and reuses that pane only after the person approves and selects it", async () => {
    const { client, state, orders, created, accepted } = host(undefined, "codex", "agy");
    const time = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(time);
    const selection = spyOn(agy, "agySelection").mockImplementation(async () => {
      clock.mockReturnValue(time + 10_001);
      return null;
    });
    spyOn(herdr, "paneRead").mockResolvedValue({ text: readFileSync(join(import.meta.dir, "../fixtures/agy-1.5.20-trust.txt"), "utf8") } as never);
    created.resolve();
    const open = await client.tasks.start({ ...input, agent: "agy" });
    expect(await client.tasks.wait(open.id, { waitMs: 1000 })).toMatchObject({
      state: "needs_terminal", to: "B", reason: "task_folder_trust",
    });
    expect(orders).toEqual([]);
    selection.mockResolvedValue("first");
    await client.tasks.assign({ ...assignment, key: "after-trust" });
    await accepted;
    expect([state.creates, state.launches, orders.length]).toEqual([1, 1, 1]);
  });

  it("requires the original selection and exact first message when Agy creates its ledger", async () => {
    const { client, state, orders, accepted } = host(undefined, "codex", "agy");
    const task = await client.tasks.assign({ ...assignment, prompt: "Review\r\nthis\rfile" });
    await accepted;
    const delivered = orders[0]!.replace("Review\r\nthis\rfile", "Review\nthis\nfile");
    await expect(client.tasks.assign({ ...assignment, prompt: "Review\nthis\nfile" })).rejects.toMatchObject({ code: "task_key_reused" });
    state.session = "written";
    const result = { by: "B", outcome: "completed", summary: "ok" } as const;
    const proof = spyOn(agy, "agyFirstTask").mockResolvedValue({ request: "other", bindings: [assignment.target.binding] });
    await expect(client.tasks.report(task.id, result)).rejects.toMatchObject({ code: "task_target_changed" });
    proof.mockResolvedValue({ request: delivered, bindings: ["wrong"] });
    await expect(client.tasks.report(task.id, result)).rejects.toMatchObject({ code: "task_target_changed" });
    proof.mockResolvedValue({ request: delivered, bindings: [assignment.target.binding] });
    expect(await client.tasks.report(task.id, result)).toMatchObject({ report: { summary: "ok" } });
    expect(await client.tasks.report(task.id, result)).toMatchObject({ report: { summary: "ok" } });
    state.session = "replacement";
    await expect(client.tasks.report(task.id, result)).rejects.toMatchObject({ code: "task_target_changed" });
  });

  it("refuses a missing selection, a mismatched pane or PC, and an unapproved caller", async () => {
    const { client, state, orders } = host(undefined, "codex", "agy");
    await expect(invokeSurface(client, "tasks.assign", { ...assignment, target: null })).rejects.toMatchObject({ kind: "usage" });
    await expect(client.tasks.assign({ ...assignment, to: "C" })).rejects.toMatchObject({ code: "pending_target_changed" });
    await expect(client.tasks.assign({ ...assignment, target: { ...assignment.target, machineId: "far" } })).rejects.toMatchObject({ code: "pending_target_changed" });
    state.readOnly = true;
    await expect(client.tasks.assign(assignment)).rejects.toMatchObject({ code: "task_access" });
    state.readOnly = false;
    state.bridge = true;
    await expect(client.tasks.assign(assignment)).rejects.toMatchObject({ code: "task_access" });
    expect(orders).toEqual([]);
  });

  for (const caller of harnesses) for (const worker of harnesses) {
    it(`SDK and host with simulated ${caller} → ${worker}, from native tab creation to worker report`, async () => {
      const { client, created, accepted, orders, delegations } = host(undefined, caller, worker);
      created.resolve();
      const request = { ...input, agent: worker };
      const task = await invokeSurface(client, "tasks.start", request) as NativeTask;
      await accepted;
      expect(delegations.get("delegation")).toMatchObject({ from: "A", from_agent: caller, to: "B", to_agent: worker, task_id: task.id });
      expect(orders).toHaveLength(1);
      expect(orders[0]).toContain(input.prompt);
      const wait = invokeSurface(client, "tasks.wait", { id: task.id, waitMs: 1000 });
      await invokeSurface(client, "tasks.report", { id: task.id, by: "B", outcome: "completed", summary: "pong" });
      expect(await wait).toMatchObject({ id: task.id, agent: worker, report: { summary: "pong" } });
      expect(await client.tasks.start(request)).toMatchObject({ id: task.id, to: "B" });
      expect(orders).toHaveLength(1);
    });
  }

  it("opens one visible tab, delegates once, guards worker reports and retains the result on restart", () =>
    withTempDir("native-tasks-", async dir => {
      const { client, state, created, orders, nativeTasks, delegations, accepted } = host(dir);
      const [one, two] = await Promise.all([client.tasks.start(input), client.tasks.start(input)]);
      expect(one.id).toBe(two.id);
      expect(state.creates).toBe(1);
      expect(await client.tasks.list()).toHaveLength(1);
      await expect(client.tasks.start({ ...input, prompt: "another" })).rejects.toMatchObject({ code: "task_key_reused" });
      created.resolve();
      await accepted;
      const started = await client.tasks.read(one.id);
      expect(started).toMatchObject({ state: "accepted", to: "B", delegationId: "delegation" });
      expect(orders).toHaveLength(1);
      expect(orders[0]).toContain(one.id);
      const waiting = client.tasks.wait(one.id, { waitMs: 1000 });
      const report = { by: "B", outcome: "completed", summary: "Ran the checks", artifacts: ["reports/tests.txt"] } as const;
      await expect(client.tasks.report(one.id, { ...report, by: "A" })).rejects.toMatchObject({ code: "task_access" });
      await expect(client.tasks.report(one.id, { ...report, artifacts: ["../bad"] })).rejects.toMatchObject({ code: "invalid_report" });
      state.session = "other";
      await expect(client.tasks.report(one.id, report)).rejects.toMatchObject({ code: "task_target_changed" });
      state.session = "first";
      await client.tasks.report(one.id, report);
      expect(await waiting).toMatchObject({ state: "accepted", report: { outcome: "completed", artifacts: ["reports/tests.txt"] } });
      await client.tasks.report(one.id, report);
      await expect(client.tasks.report(one.id, { ...report, summary: "changed" })).rejects.toMatchObject({ code: "task_reported" });
      delegations.receipt({ type: "task-receipt", pane_id: "B", state: "finished", request_id: "delegation", turn_id: "turn" }, "scope");
      expect(await client.tasks.wait(one.id)).toMatchObject({ state: "done", turnId: "turn" });
      nativeTasks.stop();
      const restored = new NativeTasks(dir);
      expect(restored.start("token", input, () => { throw new Error("launched twice"); })).toMatchObject({
        id: one.id, state: "done", report: { summary: report.summary },
      });
      expect(readFileSync(join(dir, "native-tasks-v1.json"), "utf8")).not.toContain(input.prompt);
    }));

  it("publishes only explicit, bounded files and retrieves them independently of the live worker", () =>
    withTempDir("native-uploads-", async dir => {
      const { client, created, accepted, nativeTasks, state } = host(dir);
      created.resolve();
      const task = await client.tasks.start(input);
      await accepted;
      const report = { id: task.id, by: "B", outcome: "completed", summary: "ready", artifacts: ["a.bin", "local.txt"] };
      const data = { path: "a.bin", base64: "AQID" };
      for (const uploads of [[{ ...data, path: "other" }], [data, data], [{ ...data, base64: "***" }], [{ ...data, base64: "A".repeat(700_000) }]]) {
        await expect(invokeSurface(client, "tasks.report", { ...report, uploads })).rejects.toMatchObject({ code: "invalid_report" });
      }
      const saved = await invokeSurface(client, "tasks.report", { ...report, uploads: [data] });
      expect(saved).toMatchObject({ report: { uploads: [{ path: "a.bin", bytes: 3, sha256: expect.any(String) }] } });
      expect(JSON.stringify(saved)).not.toContain("AQID");
      await expect(client.tasks.artifact(task.id, "local.txt")).rejects.toMatchObject({ code: "artifact_missing" });
      await expect(client.tasks.artifact(task.id, "../a.bin")).rejects.toMatchObject({ code: "artifact_missing" });
      expect(await client.tasks.artifact(task.id, "a.bin")).toEqual(data);
      state.readOnly = true;
      await expect(client.tasks.artifact(task.id, "a.bin")).rejects.toMatchObject({ code: "task_access" });
      nativeTasks.stop();
      expect(new NativeTasks(dir).artifact(task.id, "a.bin")).toEqual(data);
    }));

  it("prunes uploads even when the host lost the report or the entire task record", () =>
    withTempDir("task-orphans-", dir => {
      const file = join(dir, "native-tasks-v1.json");
      const upload = (id: string) => file + "." + createHash("sha256").update(JSON.stringify(id)).digest("hex") + ".artifacts";
      const record = (id: string) => ({ key: id, request: id, task: { id, updatedAt: 1, state: "done" } });
      writeFileSync(file, JSON.stringify([record("expired"), record("blocked")]));
      for (const id of ["expired", "orphan"]) writeFileSync(upload(id), "[]");
      mkdirSync(upload("blocked"));
      writeFileSync(file + ".unrelated.artifacts", "mine");
      const book = new NativeTasks(dir);
      expect(book.list()).toEqual([]);
      expect(existsSync(upload("expired"))).toBe(false);
      expect(existsSync(upload("orphan"))).toBe(false);
      expect(existsSync(upload("blocked"))).toBe(true);
      expect(readFileSync(file + ".unrelated.artifacts", "utf8")).toBe("mine");
      const task = book.start("owner", input, async () => {});
      expect(book.get(task.id)).toEqual(task);
      book.stop();
    }));

  it("keeps incompatible records private and their launch keys reserved across native writes", () =>
    withTempDir("task-mixed-", async dir => {
      const journal = join(dir, "native-tasks-v1.json");
      const digest = (key: string) => createHash("sha256").update(JSON.stringify(["token", key])).digest("hex");
      const old = [
        { key: digest("remote"), request: "reserved", task: { id: "other", backend: "external", updatedAt: 0 } },
        { key: digest("shared"), request: "reserved", task: { id: "shared", surface: "external", updatedAt: 0 } },
      ];
      writeFileSync(journal, JSON.stringify(old));
      const book = new NativeTasks(dir);
      const run = mock(async () => {});
      expect(book.list()).toEqual([]);
      const task = book.start("token", input, run);
      book.stop();
      const restored = new NativeTasks(dir);
      expect(restored.list().map(row => row.id)).toEqual([task.id]);
      for (const key of ["remote", "shared"]) {
        expect(() => restored.start("token", { ...input, key }, run)).toThrow("Use a new key");
      }
      expect(run).toHaveBeenCalledTimes(1);
      expect(JSON.parse(readFileSync(journal, "utf8"))).toEqual(expect.arrayContaining(old));
      restored.stop();
    }));

  it("recovers an interrupted launch as unknown and never resends a lost reply", () => withTempDir("task-restart-", async dir => {
    const { client, created, nativeTasks, orders } = host(dir);
    const task = await client.tasks.start(input);
    nativeTasks.stop();
    created.resolve();
    const restored = new NativeTasks(dir);
    expect(restored.start("token", input, () => { throw new Error("unexpected retry"); })).toMatchObject({ id: task.id, state: "unknown" });
    expect(orders).toHaveLength(0);
  }));

  it("cancels during launch, keeps partial failures visible and stops across a runtime replacement", async () => {
    for (const reason of ["cancel", "failed", "runtime", "revoked"]) {
      const { client, created, state, orders, nativeTasks } = host();
      const task = await client.tasks.start(input);
      if (reason === "cancel") {
        await expect(client.tasks.cancel(task.id, { by: "B" })).rejects.toMatchObject({ code: "task_access" });
        expect(await client.tasks.cancel(task.id, { by: "A" })).toMatchObject({ state: "cancelled" });
      } else if (reason === "runtime") state.runtime = "r2";
      else if (reason === "revoked") state.drive = false;
      else state.agentStarted = false;
      created.resolve();
      const result = await nativeTasks.wait(task.id, AbortSignal.timeout(1000));
      state.drive = true;
      expect(result.state).toBe(reason === "cancel" ? "cancelled" : reason === "failed" ? "failed" : "unknown");
      if (reason === "failed") expect(result.to).toBe("B");
      expect(orders).toEqual([]);
      expect(state.launches).toBe(reason === "failed" ? 1 : 0);
    }
  });

  it("refuses a replacement terminal at the new pane ID before delegating", async () => {
    const { client, created, state, orders } = host();
    const task = await client.tasks.start(input);
    state.replaceWorker = true;
    created.resolve();
    expect(await client.tasks.wait(task.id, { waitMs: 1000 })).toMatchObject({ state: "needs_terminal", reason: "task_target_unconfirmed" });
    expect(orders).toEqual([]);
  });

  it("wakes on a blocking question and releases a delivered task without stopping the worker", async () => {
    const { client, created, delegations, accepted } = host();
    created.resolve();
    const task = await invokeSurface(client, "tasks.start", input) as NativeTask;
    const wait = client.tasks.wait(task.id, { waitMs: 500 });
    await accepted;
    delegations.observe({ type: "pane-status", pane_id: "B", agent_status: "blocked" } as never);
    expect(await wait).toMatchObject({ state: "accepted", waiting: true });
    expect(await client.tasks.cancel(task.id, { by: "A" })).toMatchObject({ state: "released" });
  });

  it("returns an opened worker to the PC proxy but gives the launch endpoint no way to send", async () => {
    const { client, state, created, orders } = host();
    state.bridge = true;
    created.resolve();
    const worker = await client.sessions.spawn({ workspaceId: "w", agent: "codex", label: "Review" });
    expect(worker).toMatchObject({ paneId: "B", target: { paneId: "B", binding: expect.any(String) } });
    expect(orders).toEqual([]);
    state.readOnly = true;
    await expect(client.sessions.spawn({ workspaceId: "w", agent: "codex" })).rejects.toMatchObject({ code: "task_access" });
    expect(state.creates).toBe(1);
  });

  it("blocks SSH bridge, read-only and unknown operations before launching", async () => {
    const { client, state } = host();
    await expect(invokeSurface(client, "tasks.start", { ...input, extra: true })).rejects.toMatchObject({ kind: "usage" });
    await expect(invokeSurface(client, "tasks.read", { id: "x" }, { readOnly: true })).rejects.toMatchObject({ code: "read_only" });
    state.readOnly = true;
    await expect(client.tasks.start(input)).rejects.toMatchObject({ code: "task_access" });
    state.readOnly = false;
    state.bridge = true;
    await expect(client.tasks.list()).rejects.toMatchObject({ code: "task_access" });
    expect(state.creates).toBe(0);
  });
});

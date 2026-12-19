import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import type { NativeTask } from "../../../packages/protocol/native-task.ts";
import { createNativeClient } from "../../../packages/sdk/core.ts";
import { createOvisClient } from "../../../packages/sdk/index.ts";
import { invokeSurface } from "../../../packages/sdk/surface.ts";
import * as herdr from "../herdr/client.ts";
import { NativeTasks } from "../core/native-tasks.ts";
import { DelegationBook } from "../core/delegations.ts";
import { nativeTaskRoutes } from "./native-task-routes.ts";

afterEach(() => mock.restore());

const input = { from: "A", key: "review-1", agent: "codex", prompt: "Private request text", label: "Review" } as const;

function host(dir?: string) {
  const nativeTasks = new NativeTasks(dir);
  const state = { drive: true, readOnly: false, agentStarted: true, replaceWorker: false, session: "first", runtime: "r1", creates: 0, launches: 0, bridge: false };
  const orders: string[] = [];
  const agents = { launch: async () => {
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
  const delegations = new DelegationBook({
    waiting: () => false,
    send(order) {
      orders.push(order.text);
      return { abort() {}, done: Promise.resolve({ sent: true }), scope: "scope" };
    },
    publish: frame => {
      nativeTasks.observe(frame.delegations);
      if (frame.delegations.some(item => item.state === "accepted")) accepted.resolve();
    },
    now: () => Date.now(), newId: () => "delegation", schedule: () => () => {},
  });
  spyOn(herdr, "paneProcessInfo").mockImplementation(async id => ({ pane_id: id, shell_pid: 123,
    foreground_processes: [{ pid: 456, name: "codex", argv: ["codex"] }] }) as never);
  const passiveSnapshot = async () => ({ herdr_lifetime: state.runtime, workspaces: [{ workspace_id: "w" }], tabs: [], agents: [], panes: ["A", "B"].map(id => ({
    pane_id: id, terminal_id: id === "B" && state.replaceWorker ? "other" : "terminal-" + id, workspace_id: "w", tab_id: "tab-" + id, agent: "codex", agent_status: "idle",
    agent_session: { agent: "codex", kind: "id", value: state.session, selection: state.session, source: "ovis:codex" },
  })) });
  const core = { nativeTasks, sessions, agents, delegations, passiveSnapshot, broadcastAll() {} };
  const client = createOvisClient({ transport: {
    openSocket() { throw new Error("unexpected FAP or PTY connection"); },
    async fetch(path, init) {
      const url = new URL(path, "http://host");
      const request = new Request(url, init);
      const response = await nativeTaskRoutes({
        request, url, pathname: url.pathname, loginOwner: "token", readOnly: state.readOnly, bridgeAuthorized: state.bridge,
        permissions: { terminalGrant: () => ({ deviceId: "own", readOnly: state.readOnly }) },
        ctx: { services: { core, devices: { canDrive: () => state.drive } }, peer: { kind: "direct" }, timeout() {} },
      } as never);
      if (!(response instanceof Response)) throw new Error("no handler");
      return response;
    },
  } });
  return { client, state, orders, created, delegations, nativeTasks, accepted: accepted.promise };
}

describe("native task lifecycle", () => {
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

  it("blocks non-local, read-only and unknown operations before launching", async () => {
    const { client, state } = host();
    await expect(invokeSurface(client, "tasks.start", { ...input, extra: true })).rejects.toMatchObject({ kind: "usage" });
    await expect(invokeSurface(client, "tasks.read", { id: "x" }, { readOnly: true })).rejects.toMatchObject({ code: "read_only" });
    state.readOnly = true;
    await expect(client.tasks.start(input)).rejects.toMatchObject({ code: "task_access" });
    state.readOnly = false;
    state.bridge = true;
    await expect(client.tasks.list()).rejects.toMatchObject({ code: "task_access" });
    const far = createNativeClient({ transport: client.transport }, "far");
    await expect(far.tasks.start(input)).rejects.toMatchObject({ code: "task_remote_unsupported" });
    expect(state.creates).toBe(0);
  });
});

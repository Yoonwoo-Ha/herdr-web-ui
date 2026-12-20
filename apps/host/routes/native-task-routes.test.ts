import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import type { NativeTask } from "../../../packages/protocol/native-task.ts";
import { createNativeClient } from "../../../packages/sdk/core.ts";
import { createOvisClient } from "../../../packages/sdk/index.ts";
import { invokeSurface } from "../../../packages/sdk/surface.ts";
import * as herdr from "../herdr/client.ts";
import * as claude from "../agents/claude/claude-selection.ts";
import * as agy from "../panes/agy-selection.ts";
import { NativeTasks } from "../core/native-tasks.ts";
import { DelegationBook } from "../core/delegations.ts";
import { nativeTaskRoutes } from "./native-task-routes.ts";
import * as runtime from "../herdr-core/runtime.ts";
import * as caps from "../runtime/capabilities.ts";
import * as sdk from "../services/fap/native-sdk.ts";
import * as borrower from "../services/fap/borrowed-worker.ts";
import * as background from "../services/fap/task-worker.ts";
import { privateStateFs } from "../platform/private-state.ts";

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
    workspace: "w", status: "idle", background: false, failed: false, waiting: false, owner: true, fapDisabled: false, cwd: process.cwd() };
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
    openSocket() { throw new Error("unexpected FAP or PTY connection"); },
    async fetch(path, init) {
      const url = new URL(path, "http://host");
      const request = new Request(url, init);
      const response = await nativeTaskRoutes({
        request, url, pathname: url.pathname, loginOwner: "token", readOnly: state.readOnly, bridgeAuthorized: state.bridge,
        permissions: { owner: state.owner, terminalGrant: () => ({ deviceId: "own", readOnly: state.readOnly }) },
        ctx: { services: { core, options: { fapDisabled: state.fapDisabled }, devices: { canDrive: () => state.drive } }, peer: { kind: "direct" }, timeout() {} },
      } as never);
      if (!(response instanceof Response)) throw new Error("no handler");
      return response;
    },
  } });
  return { client, state, orders, created, delegations, nativeTasks, accepted: accepted.promise, acceptedAgain: acceptedAgain.promise };
}

describe("background task lifecycle", () => {
  const request = { ...input, backend: "fap", surface: "exec", permission: "read-only" } as const;
  const ref = { hostId: "server", threadId: "018d1c44-2025-7000-8888-101010101010", turnId: "t0001" };
  const finished = { state: "done", waiting: false, report: { outcome: "completed", summary: "results", artifacts: [] } } as const;

  it("pins the caller directory, journals a single turn and recovers its result without creating a tab", () =>
    withTempDir("background-task-", async dir => {
      const { client, nativeTasks, state, orders } = host(dir);
      const start = spyOn(background, "startFapTask").mockImplementation(async (args, options) => {
        expect(args).toMatchObject({ cwd: state.cwd, surface: "exec", permission: "read-only" });
        expect(await options?.beforeCreate?.()).toBe(true);
        options?.onDispatch?.();
        return ref;
      });
      const read = spyOn(background, "readFapTask").mockResolvedValueOnce({ state: "working", waiting: true }).mockResolvedValue(finished);
      const [one, two] = await Promise.all([client.tasks.start(request), client.tasks.start(request)]);
      expect(one.id).toBe(two.id);
      expect(await client.tasks.wait(one.id, { waitMs: 1000 })).toMatchObject({ ...ref, workspaceId: "w", backend: "fap", waiting: true });
      expect(start.mock.calls[0]?.[0].id).toBe(one.id);
      expect(read.mock.calls[0]?.[0]).toEqual(ref);
      await expect(client.tasks.start(input)).rejects.toMatchObject({ code: "task_key_reused" });
      await expect(client.tasks.start({ ...request, permission: "auto" } as const)).rejects.toMatchObject({ code: "task_key_reused" });
      await expect(client.tasks.report(one.id, { by: "A", outcome: "completed", summary: "forged" })).rejects.toMatchObject({ code: "task_access" });
      expect([state.creates, state.launches, orders.length]).toEqual([0, 0, 0]);
      nativeTasks.stop();
      const restored = host(dir);
      expect(await restored.client.tasks.start(request)).toMatchObject({ id: one.id, state: "unknown", reason: "host_restarted" });
      expect(await restored.client.tasks.read(one.id)).toMatchObject(finished);
      expect((await restored.client.tasks.read(one.id)).reason).toBeUndefined();
      expect(read).toHaveBeenCalledTimes(2);
      expect(start).toHaveBeenCalledTimes(1);
      expect(readFileSync(join(dir, "background-tasks-v1.json"), "utf8")).not.toContain(input.prompt);
      const compatibility = readFileSync(join(dir, "native-tasks-v1.json"), "utf8");
      expect(compatibility).not.toContain(one.id);
      expect(compatibility).not.toContain(ref.threadId);
      expect(compatibility).not.toContain("results");
      restored.nativeTasks.stop();
    }));

  it("checks the planned source before touching the driver and binds retry keys to that source", async () => {
    const { client, state } = host();
    const start = spyOn(background, "startFapTask").mockResolvedValue(ref);
    const expected = { terminalId: "terminal-A", cwd: state.cwd, workspaceId: "w", hostId: ref.hostId };
    for (const change of [{ cwd: state.cwd + "/other" }, { terminalId: "other" }, { workspaceId: "other" }]) {
      const key = crypto.randomUUID();
      const result = await client.tasks.start({ ...request, key, expected: { ...expected, ...change } });
      expect(await client.tasks.wait(result.id, { waitMs: 500 })).toMatchObject({ state: "failed", reason: "task_source_changed" });
      await expect(client.tasks.start({ ...request, key, expected })).rejects.toMatchObject({ code: "task_key_reused" });
    }
    expect(start).not.toHaveBeenCalled();
    await client.tasks.start({ ...request, expected });
    expect(start.mock.calls[0]?.[0].expected).toEqual(expected);
  });

  it("never makes background calls for unprivileged, disabled, proxy or revoked requests", async () => {
    const { client, state } = host();
    const start = spyOn(background, "startFapTask").mockResolvedValue(ref);
    const read = spyOn(background, "readFapTask").mockResolvedValue(finished);
    const task = await client.tasks.start(request);
    expect(await client.tasks.wait(task.id, { waitMs: 500 })).toMatchObject(finished);
    for (const change of [{ owner: false }, { fapDisabled: true }, { bridge: true }, { drive: false }, { readOnly: true }]) {
      const before = { ...state };
      Object.assign(state, change);
      await expect(client.tasks.start(request)).rejects.toMatchObject({ code: "task_access" });
      await expect(client.tasks.read(task.id)).rejects.toMatchObject({ code: "task_access" });
      if ("owner" in change || "fapDisabled" in change) expect(await client.tasks.list()).toEqual([]);
      Object.assign(state, before);
    }
    expect(read).toHaveBeenCalledTimes(1);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending launch and refuses a changed runtime or directory before dispatch", async () => {
    for (const scenario of ["cancel", "replace", "move", "revoke"]) {
      const { client, state, nativeTasks } = host();
      const planning = Promise.withResolvers<void>();
      const gate = Promise.withResolvers<void>();
      spyOn(background, "startFapTask").mockImplementation(async (_args, options) => {
        planning.resolve();
        await gate.promise;
        expect(await options?.beforeCreate?.()).toBe(false);
        throw new background.FapTaskError("fap_access");
      });
      const task = await client.tasks.start(request);
      await planning.promise;
      if (scenario === "cancel") await client.tasks.cancel(task.id, { by: "A", backend: "fap" });
      if (scenario === "replace") state.runtime = "replaced";
      if (scenario === "move") state.cwd += "/other";
      if (scenario === "revoke") state.drive = false;
      gate.resolve();
      expect((await nativeTasks.wait(task.id, AbortSignal.timeout(500))).state).toBe(scenario === "cancel" ? "cancelled" : "failed");
    }
  });

  it("never treats a dispatched create as cancelled without its receipt, then interrupts only that turn", async () => {
    const { client } = host();
    const dispatched = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    spyOn(background, "startFapTask").mockImplementation(async (_, options) => {
      options?.onDispatch?.();
      dispatched.resolve();
      await gate.promise;
      return ref;
    });
    spyOn(background, "readFapTask").mockResolvedValue({ state: "working", waiting: false });
    const cancel = spyOn(background, "cancelFapTask").mockResolvedValue({ state: "cancelled", waiting: false });
    const task = await client.tasks.start(request);
    await dispatched.promise;
    await expect(client.tasks.cancel(task.id, { by: "A", backend: "fap" })).rejects.toMatchObject({ code: "task_unconfirmed" });
    gate.resolve();
    expect(await client.tasks.wait(task.id, { waitMs: 500 })).toMatchObject({ state: "working" });
    await expect(client.tasks.cancel(task.id, { by: "A" })).rejects.toMatchObject({ code: "task_access" });
    await expect(client.tasks.cancel(task.id, { by: "B", backend: "fap" })).rejects.toMatchObject({ code: "task_access" });
    expect(await client.tasks.cancel(task.id, { by: "A", backend: "fap" })).toMatchObject({ state: "cancelled" });
    expect(cancel.mock.calls[0]?.[0]).toEqual(ref);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("links only related tasks and never retries a lost create or falls back to another backend", async () => {
    const { client, state, created, accepted } = host();
    created.resolve();
    const parent = await client.tasks.start(input);
    await accepted;
    const start = spyOn(background, "startFapTask").mockRejectedValue(new background.FapTaskError("fap_delivery_unknown", true));
    const child = { ...request, key: "sub-review", from: "B", parentId: parent.id };
    const task = await client.tasks.start(child);
    expect(await client.tasks.wait(task.id, { waitMs: 500 })).toMatchObject({ state: "unknown", parentId: parent.id, workspaceId: "w" });
    expect((await client.tasks.start(child)).id).toBe(task.id);
    state.workspace = "foreign";
    const refused = await client.tasks.start({ ...child, key: "other" });
    expect(await client.tasks.wait(refused.id, { waitMs: 500 })).toMatchObject({ state: "failed", reason: "task_parent_unconfirmed" });
    expect(start).toHaveBeenCalledTimes(1);
    expect(state.creates).toBe(1);
  });

  it("accepts a confirmed result after a racing read went unknown only for the original turn", () => {
    const book = new NativeTasks();
    const { id } = book.start("local", request, async () => {});
    book.backgroundStarted(id, ref);
    const before = book.get(id);
    const unknown = book.backgroundUpdate(before, { state: "unknown", waiting: false, reason: "fap_unavailable" });
    expect(book.backgroundUpdate({ ...before, turnId: "t0002" }, finished)).toBe(unknown);
    expect(book.backgroundUpdate(before, { state: "working", waiting: false })).toBe(unknown);
    const confirmed = book.backgroundUpdate(before, finished);
    expect(confirmed).toMatchObject(finished);
    expect(confirmed.reason).toBeUndefined();
    expect(book.backgroundUpdate(unknown, { state: "failed", waiting: false })).toBe(confirmed);
    book.stop();
  });

  it("keeps unresolved remote-owned turns across restarts and starts retention when their end is confirmed", () =>
    withTempDir("fap-retention-", dir => {
      const day = 86_400_000;
      let now = 1;
      const initial = new NativeTasks(dir, () => now);
      const { id } = initial.start("owner", request, async () => {});
      initial.backgroundStarted(id, ref);
      initial.stop();
      now += 3 * day;
      const restored = new NativeTasks(dir, () => now);
      expect(restored.start("owner", request, async () => { throw new Error("unexpected replay"); })).toMatchObject({ id, ...ref, state: "unknown" });
      restored.backgroundUpdate(restored.get(id), { state: "unknown", reason: "fap_unavailable", waiting: false });
      restored.stop();
      now += 2 * day;
      const again = new NativeTasks(dir, () => now);
      expect(again.get(id)).toMatchObject({ ...ref, state: "unknown" });
      again.backgroundUpdate(again.get(id), finished);
      now += day - 1;
      expect(again.get(id)).toMatchObject(finished);
      now += 2;
      expect(again.list()).toEqual([]);
      again.stop();
    }));

  it("separates a mixed development journal on the next write without exposing new reports on rollback", () =>
    withTempDir("fap-split-", dir => {
      const native = join(dir, "native-tasks-v1.json");
      const backgroundFile = join(dir, "background-tasks-v1.json");
      const first = new NativeTasks(dir);
      const { id } = first.start("owner", request, async () => {});
      first.backgroundStarted(id, ref);
      first.backgroundUpdate(first.get(id), finished);
      first.stop();
      const legacy = readFileSync(backgroundFile, "utf8");
      writeFileSync(native, legacy);
      // Both copies can be present after a crash between the two commits.
      const recovered = new NativeTasks(dir);
      expect(recovered.list()).toHaveLength(1);
      expect(readFileSync(native, "utf8")).toBe(legacy);
      const local = recovered.start("owner", { ...input, key: "local" }, async () => {});
      recovered.stop();
      const rolledBack = readFileSync(native, "utf8");
      expect(rolledBack).toContain(local.id);
      for (const field of [id, ref.threadId, ref.hostId, finished.report.summary]) expect(rolledBack).not.toContain(field);
      expect(new NativeTasks(dir).get(id)).toMatchObject(finished);
    }));

  it("allows a native assignment even when a full background journal is still awaiting reconciliation", () => {
    const book = new NativeTasks();
    for (let i = 0; i < 256; i++) book.start("owner", { ...request, key: String(i) }, async () => {});
    expect(() => book.start("owner", request, async () => {})).toThrow("background task journal is full");
    expect(book.start("owner", input, async () => {}).state).toBe("opening");
    book.stop();
  });

  it("finishes migration before admitting a start and retains only opaque retry guards for older hosts", () =>
    withTempDir("background-reserve-", dir => {
      const native = join(dir, "native-tasks-v1.json");
      const file = join(dir, "background-tasks-v1.json");
      const original = new NativeTasks(dir);
      original.start("owner", request, async () => {});
      original.stop();
      writeFileSync(native, readFileSync(file, "utf8"));
      const next = { ...request, key: "new" };
      const rename = privateStateFs.renameSync;
      const writer = spyOn(privateStateFs, "renameSync").mockImplementation((from, to) => {
        if (to === native) throw new Error("No space left");
        return rename(from, to);
      });
      const run = mock(async () => {});
      try {
        expect(() => new NativeTasks(dir).start("owner", next, run)).toThrow("No space left");
        expect(run).not.toHaveBeenCalled();
        expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1);
      } finally { writer.mockRestore(); }
      const restart = new NativeTasks(dir);
      const task = restart.start("owner", next, run);
      expect(run).toHaveBeenCalledTimes(1);
      const saved = JSON.parse(readFileSync(file, "utf8")).find((entry: { task: NativeTask }) => entry.task.id === task.id);
      const guards = JSON.parse(readFileSync(native, "utf8"));
      const guard = guards.find((entry: { key: string }) => entry.key === saved.key);
      expect(guard.request).not.toBe(saved.request);
      expect(guard.task.id).not.toBe(task.id);
      expect(new NativeTasks(dir).start("owner", next, run).id).toBe(task.id);
      expect(run).toHaveBeenCalledTimes(1);
      restart.stop();
    }));

  it("isolates a corrupt background file from native control and leaves the file and key reserved", () =>
    withTempDir("background-corrupt-", dir => {
      const file = join(dir, "background-tasks-v1.json");
      const first = new NativeTasks(dir);
      const worker = first.start("owner", request, async () => {});
      first.stop();
      const saved = readFileSync(file);
      writeFileSync(file, "broken");
      const local = new NativeTasks(dir);
      expect(local.list()).toEqual([]);
      expect(() => local.start("owner", request, async () => {})).toThrow("Restore the background");
      expect(() => local.start("owner", input, async () => {})).toThrow("Restore the background");
      const other = local.start("owner", { ...input, key: "native" }, async () => {});
      expect(local.opening(other.id, { state: "cancelled" })).toBe(true);
      local.stop();
      expect(readFileSync(file, "utf8")).toBe("broken");
      writeFileSync(file, saved);
      const recovered = new NativeTasks(dir);
      expect(recovered.get(other.id).state).toBe("cancelled");
      expect(recovered.get(worker.id).state).toBe("unknown");
    }));

  it("releases only an owner's unresolved task without contacting or cancelling its worker", async () => {
    const { client, state } = host();
    spyOn(background, "startFapTask").mockResolvedValue(ref);
    const read = spyOn(background, "readFapTask").mockResolvedValueOnce({ state: "working", waiting: false })
      .mockResolvedValueOnce({ state: "unknown", reason: "fap_target_changed", waiting: false });
    const cancel = spyOn(background, "cancelFapTask").mockRejectedValue(new Error("unexpected interrupt"));
    const task = await client.tasks.start(request);
    expect((await client.tasks.wait(task.id, { waitMs: 500 })).state).toBe("working");
    await expect(client.tasks.release(task.id, { by: "A" })).rejects.toMatchObject({ code: "task_unconfirmed" });
    expect((await client.tasks.read(task.id)).state).toBe("unknown");
    state.owner = false;
    await expect(client.tasks.release(task.id, { by: "A" })).rejects.toMatchObject({ code: "task_access" });
    state.owner = true;
    await expect(client.tasks.release(task.id, { by: "B" })).rejects.toMatchObject({ code: "task_access" });
    expect(await client.tasks.release(task.id, { by: "A" })).toMatchObject({ state: "released", ...ref });
    expect((await client.tasks.cancel(task.id, { by: "A", backend: "fap" })).state).toBe("released");
    expect((await client.tasks.start(request)).state).toBe("released");
    expect(cancel).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("preserves a final report across racing reads and keeps an interrupt slot free for a busy host", () => {
    const book = new NativeTasks();
    const { id } = book.start("local", request, async () => {});
    book.backgroundStarted(id, ref);
    const before = book.get(id);
    const readers = Array.from({ length: 64 }, () => book.admitBackground(id, false));
    expect(() => book.admitBackground(id, false)).toThrow("Too many task readers.");
    const release = book.admitBackground(id, true);
    expect(() => book.admitBackground(id, true)).toThrow("An interrupt is already in progress.");
    readers.forEach(leave => leave());
    release();
    const progress = book.backgroundUpdate(before, { state: "working", waiting: true });
    expect(book.backgroundUpdate(before, finished)).toMatchObject(finished);
    expect(book.backgroundUpdate(progress, { state: "working", waiting: false })).toMatchObject(finished);
    book.stop();
  });
});

describe("borrowed worker lifecycle", () => {
  it("does not report a failed return for a borrow refused before setup", () =>
    withTempDir("task-refused-", async dir => {
      const { client, orders, nativeTasks } = host(dir, "codex", "agy");
      spyOn(caps, "capabilities").mockReturnValue(caps.HERDR_CORE);
      spyOn(runtime, "heldCoreEndpoint").mockReturnValue("/isolated");
      spyOn(runtime, "hcMachine").mockReturnValue(null);
      spyOn(sdk, "nativeEnabled").mockReturnValue(true);
      spyOn(borrower, "runBorrowedTask").mockRejectedValue(new Error("Missing SDK module"));
      const task = await client.tasks.assign({ ...assignment, borrow: "full-access" });
      const refusal = { state: "needs_terminal", reason: "borrow_unconfirmed" };
      expect(await client.tasks.wait(task.id, { waitMs: 1000 })).toMatchObject(refusal);
      expect(await client.tasks.cancel(task.id, { by: "A" })).toMatchObject(refusal);
      expect(orders).toEqual([]);
      nativeTasks.stop();
      const restored = host(dir, "codex", "agy");
      expect(await restored.client.tasks.cancel(task.id, { by: "A" })).toMatchObject(refusal);
      restored.nativeTasks.stop();
    }));

  it("keeps a failed return visible after cancellation during SDK setup and after restart", () =>
    withTempDir("task-borrow-", async dir => {
      const { client, orders, nativeTasks } = host(dir, "codex", "agy");
      spyOn(caps, "capabilities").mockReturnValue(caps.HERDR_CORE);
      spyOn(runtime, "heldCoreEndpoint").mockReturnValue("/isolated");
      spyOn(runtime, "hcMachine").mockReturnValue(null);
      spyOn(sdk, "nativeEnabled").mockReturnValue(true);
      const starting = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      spyOn(borrower, "runBorrowedTask").mockImplementation(async () => {
        starting.resolve();
        await finish.promise;
        throw new borrower.BorrowCleanupError();
      });
      const task = await client.tasks.assign({ ...assignment, borrow: "full-access" });
      await starting.promise;
      const drain = nativeTasks.awaitReturn.bind(nativeTasks);
      spyOn(nativeTasks, "awaitReturn").mockImplementation(id => {
        expect(nativeTasks.get(id).state).toBe("cancelled");
        finish.resolve();
        return drain(id);
      });
      const cancel = () => client.tasks.cancel(task.id, { by: "A" });
      await expect(cancel()).rejects.toMatchObject({ code: "borrow_unconfirmed" });
      expect(await client.tasks.read(task.id)).toMatchObject({ state: "unknown", reason: "borrow_unconfirmed" });
      await expect(drain(task.id)).rejects.toMatchObject({ code: "borrow_unconfirmed" });
      expect(orders).toEqual([]);
      nativeTasks.stop();
      const restored = host(dir, "codex", "agy");
      await expect(restored.client.tasks.cancel(task.id, { by: "A" })).rejects.toMatchObject({ code: "borrow_unconfirmed" });
      restored.nativeTasks.stop();
    }));

  it("refuses a missing SDK or untrusted caller without sending a native fallback", async () => {
    const { client, state, orders } = host(undefined, "codex", "agy");
    const request = { ...assignment, borrow: "full-access" as const };
    spyOn(sdk, "nativeEnabled").mockReturnValue(false);
    await expect(client.tasks.assign(request)).rejects.toMatchObject({ code: "task_access" });
    state.owner = false;
    await expect(client.tasks.assign(request)).rejects.toMatchObject({ code: "task_access" });
    expect(orders).toEqual([]);
  });

  it("tracks one verified assignment through the native task report, keeping its key and worker", async () => {
    const { client, state, orders, accepted, nativeTasks } = host(undefined, "codex", "agy");
    spyOn(caps, "capabilities").mockReturnValue(caps.HERDR_CORE);
    spyOn(runtime, "heldCoreEndpoint").mockReturnValue("/isolated");
    spyOn(runtime, "hcMachine").mockReturnValue(null);
    spyOn(sdk, "nativeEnabled").mockReturnValue(true);
    spyOn(runtime, "coreConnection").mockReturnValue({
      hello: async () => ({ core: { id: "here" } }),
      call: async () => ({ address: "terminal-B", pid: 456, created_ms: 1, state: "live", labels: {}, cwd: "/work" }),
    } as never);
    const report = Promise.withResolvers<string>();
    const selection = Promise.withResolvers<() => Promise<borrower.BorrowSelection | undefined>>();
    const thread = crypto.randomUUID();
    spyOn(borrower, "runBorrowedTask").mockImplementation(async (_id, message, owner) => {
      const target = await owner.inspect();
      if (!target) throw new Error("missing target");
      selection.resolve(() => owner.inspect());
      report.resolve(owner.dispatch({ ...target, message, thread, turn_id: "t0001", signal: new AbortController().signal }));
      await report.promise;
    });
    const request = { ...assignment, borrow: "full-access" as const };
    const task = await invokeSurface(client, "tasks.assign", request) as NativeTask;
    await accepted;
    expect(await client.tasks.assign(request)).toMatchObject({ id: task.id, surface: "terminal-borrowed", threadId: thread });
    await expect(client.tasks.assign(assignment)).rejects.toMatchObject({ code: "task_key_reused" });
    const inspect = await selection.promise;
    state.session = "written";
    const proof = spyOn(agy, "agyFirstTask").mockResolvedValue({ request: "unrelated", bindings: [assignment.target.binding] });
    expect(await inspect()).toBeUndefined();
    proof.mockResolvedValue({ request: orders[0]!, bindings: [assignment.target.binding] });
    expect((await inspect())?.conversation).toBe(assignment.target.binding);
    await client.tasks.report(task.id, { by: "B", outcome: "completed", summary: "reviewed" });
    expect(await report.promise).toBe("reviewed");
    await nativeTasks.awaitReturn(task.id);
    expect((await inspect())?.conversation).toBe(assignment.target.binding);
    state.session = "replacement";
    expect(await inspect()).toBeUndefined();
    expect(orders).toHaveLength(1);
    nativeTasks.stop();
  });
});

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

  it("refuses a missing selection, the wrong pane, a remote PC or an unapproved caller", async () => {
    const { client, state, orders } = host(undefined, "codex", "agy");
    await expect(invokeSurface(client, "tasks.assign", { ...assignment, target: null })).rejects.toMatchObject({ kind: "usage" });
    await expect(client.tasks.assign({ ...assignment, to: "C" })).rejects.toMatchObject({ code: "pending_target_changed" });
    await expect(client.tasks.assign({ ...assignment, target: { ...assignment.target, machineId: "far" } })).rejects.toMatchObject({ code: "pending_target_changed" });
    const far = createNativeClient({ transport: client.transport }, "far");
    await expect(far.tasks.assign(assignment)).rejects.toMatchObject({ code: "task_remote_unsupported" });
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

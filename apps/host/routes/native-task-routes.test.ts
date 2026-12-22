import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { withSavedLaunchMode } from "../panes/saved-launch-mode.ts";
import { type NativeTask, TASK_REPORT_REFUSALS } from "../../../packages/protocol/native-task.ts";
import type { SharedPreferences } from "../../../packages/protocol/preferences.ts";
import { createOvisClient } from "../../../packages/sdk/index.ts";
import { invokeSurface } from "../../../packages/sdk/surface.ts";
import * as herdr from "../herdr/client.ts";
import * as claude from "../agents/claude/claude-selection.ts";
import * as codex from "../agents/codex/codex-processes.ts";
import * as agy from "../panes/agy-selection.ts";
import * as pi from "../core/pi-target.ts";
import { agentInFront, pinTarget, type AgentLaunch } from "../core/index.ts";
import * as starts from "../platform/process-start.ts";
import { NativeTasks } from "../core/native-tasks.ts";
import { DelegationBook, WORKER_GONE_MS, type SendResult } from "../core/delegations.ts";
import { successorOf, workerRuns } from "../core/delegation-target.ts";
import * as served from "../runtime/capabilities.ts";
import { HERDR_CORE } from "../runtime/capabilities.ts";
import { nativeTaskRoutes } from "./native-task-routes.ts";

afterEach(() => mock.restore());

const input = { from: "A", key: "review-1", agent: "codex", prompt: "Private request text", label: "Review" } as const;
const assignment = {
  from: "A", to: "B", key: input.key, agent: "agy", prompt: input.prompt,
  target: { machineId: "local", paneId: "B", binding: agy.agyBinding({ agent: "agy", pane_id: "B", terminal_id: "terminal-B" }, "first", "r1")! },
} as const;

const harnesses = ["claude", "codex", "agy"] as const;
type Harness = typeof harnesses[number] | "pi";
function host(dir?: string, caller: Harness = "codex", worker: Harness = "codex") {
  const nativeTasks = new NativeTasks(dir);
  /** each task's whole handoff: once it settled, the host does nothing more to send that task */
  const handoffs = new Map<string, Promise<void>>();
  const start = nativeTasks.start.bind(nativeTasks);
  spyOn(nativeTasks, "start").mockImplementation((owner, request, run) => start(owner, request, id => {
    const handoff = run(id);
    handoffs.set(id, handoff.catch(() => {}));
    return handoff;
  }));
  const state = { drive: true, readOnly: false, agentStarted: true, replaceWorker: false,
    /** the ID of the worker's pane now, whether another pane has "B" since it moved, the agent in it, and Agy's ledger */
    at: "B", given: false, front: worker, ledger: null as string | null, session: "first", selection: "", named: true, runtime: "r1", creates: 0, launches: 0, bridge: false,
    /** the process in front of B: its pid, its start, a bound on when it began, and whether the runtime lists it now */
    pid: 456, start: 1 as number | null, begun: null as number | null, processes: "listed" as "listed" | "shell" | "empty" | "fails", roster: true, shown: true, sendResult: { sent: true } as SendResult, workspace: "w", status: "idle", background: false, failed: false, waiting: false, owner: true, cwd: process.cwd(), endGrant: () => {},
    saved: {} as SharedPreferences["settings"] };
  const orders: string[] = [];
  const launched: AgentLaunch[] = [];
  const agents = { asSaved: (agent: AgentLaunch) => withSavedLaunchMode(agent, state.saved), launch: async (pane: string, launch: AgentLaunch) => {
    expect([pane, launch.kind]).toEqual(["B", worker]);
    launched.push(launch);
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
      return { abort() {}, done: Promise.resolve(state.sendResult), scope: "scope" };
    },
    publish: frame => {
      nativeTasks.observe(frame.delegations, id => delegations.ending(id));
      if (frame.delegations.some(item => item.state === "accepted")) accepted.resolve();
      if (frame.delegations.some(item => item.id === "delegation-2" && item.state === "accepted")) acceptedAgain.resolve();
    },
    now: () => Date.now(), newId: () => orders.length ? "delegation-" + (orders.length + 1) : "delegation", schedule: () => () => {},
    running: workerRuns, successor: async pin => successorOf(await passiveSnapshot() as never, pin),
  });
  spyOn(claude, "selectedClaudePane").mockImplementation(async pane => ({ ...pane, agent_session: {
    agent: "claude", kind: "id", value: state.session, selection: state.selection || state.session, source: "ovis:claude",
  } }));
  spyOn(claude, "claudeSelectionCurrent").mockReturnValue(true);
  spyOn(agy, "agySelection").mockImplementation(async () => state.selection || state.session);
  spyOn(agy, "agyLedger").mockImplementation(() => state.ledger);
  spyOn(pi, "piTarget").mockImplementation(async () => ({ seen: { path: state.session, named: state.session, fileIdentity: "1:1", selection: state.selection || "branch", terminalId: "terminal-B" }, found: null, reads: [] }));
  // as Herdr does: a moved pane answers to its old ID until another one has it
  spyOn(herdr, "paneGet").mockImplementation(async id => {
    const pane = roster().panes.find(row => row.pane_id === (id === "B" && !state.given ? state.at : id));
    if (!pane) throw new Error("no such pane");
    return pane as never;
  });
  spyOn(herdr, "paneProcessInfo").mockImplementation(async id => {
    if (state.processes === "fails") throw new Error("no answer");
    return { pane_id: id, shell_pid: 123, foreground_processes: state.processes === "empty" ? []
      : state.processes === "shell" ? [{ pid: 123, name: "bash", argv: ["bash"] }] : [{ pid: state.pid, name: state.front, argv: [state.front] }] } as never;
  });
  spyOn(starts, "processStartIdentity").mockImplementation(() => state.start);
  spyOn(starts, "processAlive").mockImplementation(pid => state.processes === "listed" && pid === state.pid);
  spyOn(starts, "processStartUpperBound").mockImplementation(() => state.begun);
  const passiveSnapshot = async () => {
    if (!state.roster) throw new Error("no answer");
    return roster();
  };
  const roster = () => ({ herdr_lifetime: state.runtime, workspaces: [{ workspace_id: "w" }, { workspace_id: "other" }], tabs: [], agents: [], panes: ["A", "B", ...(state.given ? ["later"] : [])].map(id => ({
    pane_id: id === "B" ? state.at : id === "later" ? "B" : id, cwd: state.cwd, terminal_id: id === "B" && state.replaceWorker ? "other" : "terminal-" + id, workspace_id: id === "B" ? state.workspace : "w",
    tab_id: "tab-" + id, agent: id === "A" ? caller : state.shown ? state.front : null, agent_status: id === "B" ? state.status : "idle",
    ...(id === "B" && state.background ? { background_wait: true } : {}),
    ...(id === "B" && state.failed ? { turn_failed: true } : {}),
    agent_session: (id === "A" ? caller : state.front) !== "codex" || (id === "B" && !state.named) ? null : { agent: "codex", kind: "id", value: state.session, selection: state.selection || state.session, source: "ovis:codex" },
  })) });
  const core = { nativeTasks, sessions, agents, delegations, passiveSnapshot, broadcastAll() {} };
  const client = createOvisClient({ transport: {
    openSocket() { throw new Error("unexpected socket"); },
    async fetch(path, init) {
      const url = new URL(path, "http://host");
      const request = new Request(url, init);
      const response = await nativeTaskRoutes({
        request, url, pathname: url.pathname, loginOwner: "token", readOnly: state.readOnly, bridgeAuthorized: state.bridge,
        permissions: { owner: state.owner, streamLifetime: () => (close: () => void) => { state.endGrant = close; return () => {}; }, terminalGrant: () => ({ deviceId: "own", readOnly: state.readOnly }) },
        ctx: { services: { core, options: {}, devices: { canDrive: () => state.drive } }, peer: { kind: "direct" }, timeout() {} },
      } as never);
      if (!(response instanceof Response)) throw new Error("no handler");
      return response;
    },
  } });
  return { client, state, orders, launched, created, delegations, nativeTasks, snapshot: passiveSnapshot as () => Promise<never>, handedOff: (id: string) => handoffs.get(id), accepted: accepted.promise, acceptedAgain: acceptedAgain.promise };
}

describe("the saved launch mode", () => {
  const saved = { claudeLaunchMode: "auto", codexLaunchMode: "readOnly", agentPermissions: { agy: "on" } };
  const args = { claude: ["--permission-mode", "auto"], codex: ["--sandbox", "read-only", "--ask-for-approval", "on-request"], agy: ["--dangerously-skip-permissions"] };

  it.each(harnesses)("starts a new %s task in the mode the person saved for it", async agent => {
    const { client, state, launched, created, accepted } = host(undefined, "codex", agent);
    state.saved = saved;
    created.resolve();
    await client.tasks.start({ ...input, agent });
    await accepted;
    expect(launched).toEqual([{ kind: agent, args: args[agent] }]);
  });

  it.each(harnesses)("starts a spawned %s session in the mode the person saved for it", async agent => {
    const { client, state, launched, created } = host(undefined, "codex", agent);
    state.saved = saved;
    created.resolve();
    await client.sessions.spawn({ workspaceId: "w", agent, label: "Review" });
    expect(launched).toEqual([{ kind: agent, args: args[agent] }]);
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
      { session: "second" }, { runtime: "r2" }, { replaceWorker: true }]) {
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

  /** The host's pause between two looks at a new tab lasts until `look` ends it; `paused` waits for the host to be in one. */
  function stepLooks() {
    let pauses = Promise.withResolvers<() => void>();
    spyOn(Bun, "sleep").mockImplementation(() => {
      const pause = Promise.withResolvers<void>();
      pauses.resolve(pause.resolve);
      return pause.promise;
    });
    const paused = async () => { await pauses.promise; };
    const look = async () => {
      const resume = await pauses.promise;
      pauses = Promise.withResolvers();
      resume();
    };
    return { look, paused };
  }
  /** An Agy that stops at its folder trust prompt, until `answer` names the conversation the person let it open. */
  async function atTrust(dir?: string, before?: (h: ReturnType<typeof host>) => void) {
    const h = host(dir, "codex", "agy");
    before?.(h);
    let selected: string | null = null;
    spyOn(agy, "agySelection").mockImplementation(async () => selected);
    const screen = { text: readFileSync(join(import.meta.dir, "../fixtures/agy-1.5.20-trust.txt"), "utf8") };
    spyOn(herdr, "paneRead").mockImplementation(async () => screen as never);
    h.state.status = "blocked";
    const { look, paused } = stepLooks();
    h.created.resolve();
    const request = { ...input, agent: "agy" } as const;
    const task = await h.client.tasks.start(request);
    const held = await h.client.tasks.wait(task.id, { waitMs: 3000 });
    await paused();
    /** the person answers in the terminal, and a conversation is there */
    const answered = () => {
      screen.text = "";
      h.state.status = "idle";
      selected = "first";
    };
    /** the host looks once more, and either waits again or ends its handoff */
    const looked = async () => {
      await look();
      await Promise.race([paused(), h.handedOff(task.id)]);
      return h.client.tasks.read(task.id);
    };
    const answer = async () => {
      answered();
      await look();
      await h.handedOff(task.id);
    };
    return { ...h, task, held, request, look, paused, answer, answered, looked };
  }

  it("tells its caller about a folder trust prompt at once, and sends the same task once after the person answers it", async () => {
    const { client, state, orders, task, held, request, answer, accepted } = await atTrust();
    expect(held).toMatchObject({ state: "opening", waiting: true, reason: "task_folder_trust", to: "B" });
    expect(orders).toEqual([]);
    await answer();
    await accepted;
    const sent = await client.tasks.read(task.id);
    expect(sent).toMatchObject({ id: task.id, state: "accepted", waiting: false });
    expect(sent.reason).toBeUndefined();
    expect(await client.tasks.start(request)).toMatchObject({ id: task.id });
    expect([state.creates, state.launches, orders.length]).toEqual([1, 1, 1]);
    expect(await client.tasks.report(task.id, { by: "B", outcome: "completed", summary: "ok" })).toMatchObject({ report: { summary: "ok" } });
  });

  it("sends nothing after the prompt when the task was cancelled or the tab is no longer the one it opened", async () => {
    const changes = { cancelled: {}, runtime: { runtime: "r2" }, terminal: { replaceWorker: true }, workspace: { workspace: "other" },
      process: { pid: 789 }, reusedPid: { start: 2 }, access: { drive: false }, grant: {} };
    for (const [name, change] of Object.entries(changes)) {
      const { client, state, orders, task, answer } = await atTrust();
      if (name === "cancelled") expect(await client.tasks.cancel(task.id, { by: "A" })).toMatchObject({ state: "cancelled", waiting: false });
      Object.assign(state, change);
      if (name === "grant") state.endGrant();
      await answer();
      state.drive = true;
      expect(await client.tasks.read(task.id)).toMatchObject(name === "cancelled" ? { state: "cancelled" }
        : { state: "needs_terminal", waiting: false, reason: name === "access" || name === "grant" ? "task_access" : "task_target_unconfirmed" });
      expect(orders).toEqual([]);
      mock.restore();
    }
  });

  it("knows the agent's process before it tells anyone to answer it, so one that quits at once is not waited for", async () => {
    const { client, state, orders, task, answer } = await atTrust(undefined, h => {
      const opening = h.nativeTasks.opening.bind(h.nativeTasks);
      spyOn(h.nativeTasks, "opening").mockImplementation((id, patch) => {
        const moved = opening(id, patch);
        if (patch.waiting) h.state.pid = 789;
        return moved;
      });
    });
    expect(state.pid).toBe(789);
    await answer();
    expect(await client.tasks.read(task.id)).toMatchObject({ state: "needs_terminal", reason: "task_target_unconfirmed" });
    expect(orders).toEqual([]);
  });

  it("sends nothing while it cannot read which process is in front, and waits on for the one it was told about", async () => {
    for (const processes of ["fails", "empty"] as const) for (const then of ["same", "replaced", "never read"] as const) {
      const { state, orders, answered, looked } = await atTrust();
      // the trust was given: what a person is still needed for is another reason
      const waits = { state: "opening", waiting: true, reason: "task_target_unconfirmed" };
      // the first agent was quit, and another one with a conversation of its own is there: no read tells them apart
      state.processes = processes;
      answered();
      expect(await looked()).toMatchObject(waits);
      expect(await looked()).toMatchObject(waits);
      expect(orders).toEqual([]);
      if (then === "never read") spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60_000);
      else state.processes = "listed";
      if (then === "replaced") state.pid = 789;
      const last = await looked();
      if (then === "same") expect(last).toMatchObject({ state: "accepted", waiting: false });
      else expect(last).toMatchObject({ state: "needs_terminal", waiting: false, reason: "task_target_unconfirmed" });
      expect(orders).toHaveLength(then === "same" ? 1 : 0);
      mock.restore();
    }
  });

  it("sends to a process it could not read when the wait began only once that one is shown to be older than the wait", async () => {
    for (const begun of ["before", "after", "unknown"] as const) {
      const { state, orders, held, answered, looked } = await atTrust(undefined, h => { h.state.processes = "empty"; });
      expect(held).toMatchObject({ waiting: true, reason: "task_folder_trust" });
      answered();
      expect(await looked()).toMatchObject({ state: "opening", waiting: true });
      state.processes = "listed";
      state.begun = begun === "unknown" ? null : begun === "before" ? held.updatedAt - 1000 : Date.now() + 1000;
      const read = await looked();
      if (begun === "before") expect(read).toMatchObject({ state: "accepted", waiting: false });
      else {
        expect(read).toMatchObject({ state: "opening", waiting: true });
        spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60_000);
        expect(await looked()).toMatchObject({ state: "needs_terminal", reason: "task_target_unconfirmed" });
      }
      expect(orders).toHaveLength(begun === "before" ? 1 : 0);
      mock.restore();
    }
  });

  it("sends nothing to a process whose start it cannot read, since a later one can have the same pid", async () => {
    for (const [atWait, later] of [[null, null], [null, 1], [1, null]] as const) {
      const { state, orders, answered, looked } = await atTrust(undefined, h => { h.state.start = atWait; });
      state.start = later;
      answered();
      expect(await looked()).toMatchObject({ state: "opening", waiting: true, reason: "task_target_unconfirmed" });
      expect(orders).toEqual([]);
      if (atWait !== null) {
        // the read works again, and it is the process the wait began on
        state.start = atWait;
        expect(await looked()).toMatchObject({ state: "accepted", waiting: false });
      } else {
        spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 60_000);
        expect(await looked()).toMatchObject({ state: "needs_terminal", waiting: false, reason: "task_target_unconfirmed" });
      }
      expect(orders).toHaveLength(atWait === null ? 0 : 1);
      mock.restore();
    }
  });

  it("ends the wait at once when the agent had already left the tab as the wait began", async () => {
    const { orders, looked } = await atTrust(undefined, h => { h.state.processes = "shell"; });
    expect(await looked()).toMatchObject({ state: "needs_terminal", waiting: false, reason: "task_target_unconfirmed" });
    expect(orders).toEqual([]);
  });

  it("keeps the trust prompt as its reason while a read of the tab fails", async () => {
    const { client, state, orders, task, looked } = await atTrust();
    const now = Date.now();
    spyOn(Date, "now").mockReturnValue(now + 60_000);
    const screen = spyOn(herdr, "paneRead").mockRejectedValueOnce(new Error("no answer"));
    expect(await looked()).toMatchObject({ state: "opening", waiting: true, reason: "task_folder_trust" });
    state.roster = false;
    await looked();
    state.roster = true;
    expect(await client.tasks.read(task.id)).toMatchObject({ state: "opening", waiting: true, reason: "task_folder_trust" });
    // a screen that is read and shows no trust prompt says so
    screen.mockResolvedValue({ text: "Sign in to continue" } as never);
    expect(await looked()).toMatchObject({ state: "opening", waiting: true, reason: "task_target_unconfirmed" });
    expect(orders).toEqual([]);
  });

  it("reads the agent's process where the runtime names none, or only the pane's shell", async () => {
    const info = (...foreground_processes: unknown[]) =>
      spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: "B", shell_pid: 10, foreground_processes } as never);
    // herdr-core on Linux, with a Codex that keeps other programs from reading it
    info();
    const found = spyOn(codex, "codexProcessesOf").mockResolvedValue({ list: [{ pid: 456 }], key: "456" });
    expect(await agentInFront("B", "codex", undefined, "linux")).toMatchObject({ pid: 456 });
    expect(await agentInFront("B", "agy", undefined, "linux")).toBeUndefined();
    found.mockResolvedValue({ list: [], key: "" });
    expect(await agentInFront("B", "codex", undefined, "linux")).toBeUndefined();
    // herdr on Windows: the agent is below the shell, and a table that cannot be read says nothing
    const shell = { pid: 10, name: "powershell.exe", argv: ["powershell.exe"] };
    info(shell);
    const row = (pid: number, parent: number, commandLine: string) => ({ pid, parent, path: null, commandLine });
    const table = [row(10, 1, "powershell.exe"), row(456, 10, "agy.exe"), row(789, 1, "agy.exe")];
    expect(await agentInFront("B", "agy", undefined, "win32", async () => table)).toMatchObject({ pid: 456 });
    expect(await agentInFront("B", "agy", 456, "win32", async () => table.slice(0, 1))).toBeNull();
    for (const unread of [async () => [], async () => { throw new Error("no table"); }]) {
      expect(await agentInFront("B", "agy", 456, "win32", unread)).toBeUndefined();
    }
    expect(await agentInFront("B", "agy", undefined, "linux")).toBeNull();
  });

  it("waits on for the first status an answered agent reports on herdr-core, however long that takes within the wait", async () => {
    const { state, orders, answered, looked } = await atTrust(undefined, () => { spyOn(served, "capabilities").mockReturnValue(HERDR_CORE); });
    answered();
    state.status = "unknown";
    expect(await looked()).toMatchObject({ state: "opening", waiting: true });
    spyOn(Date, "now").mockReturnValue(Date.now() + 60_000);
    expect(await looked()).toMatchObject({ state: "opening", waiting: true });
    expect(orders).toEqual([]);
    state.status = "idle";
    expect(await looked()).toMatchObject({ state: "accepted", waiting: false });
    expect(orders).toHaveLength(1);
  });

  it("keeps every other task out of its new tab from the start, before a person is asked for anything", async () => {
    const { client, state, orders, created, accepted, snapshot } = host();
    state.status = "unknown";
    const { look, paused } = stepLooks();
    created.resolve();
    const task = await client.tasks.start(input);
    await paused();
    expect(await client.tasks.read(task.id)).toMatchObject({ state: "opening", to: "B" });
    expect((await client.tasks.read(task.id)).waiting).toBeFalsy();
    // the agent is ready before the host looks again
    state.status = "idle";
    const binding = (await pinTarget(await snapshot(), "B"))!.pin.binding;
    const other = await client.tasks.assign({ ...assignment, agent: "codex", key: "other", target: { ...assignment.target, binding } });
    expect(await client.tasks.wait(other.id, { waitMs: 1000 })).toMatchObject({ state: "needs_terminal", reason: "task_worker_busy" });
    await look();
    await accepted;
    expect(await client.tasks.read(task.id)).toMatchObject({ to: "B", state: "accepted" });
    expect(orders).toHaveLength(1);
  });

  it("holds the tab for its waiting task, and leaves it to a task another caller handed it meanwhile", async () => {
    const { client, state, orders, task, answer, delegations } = await atTrust();
    const other = await client.tasks.assign({ ...assignment, key: "other" });
    expect(await client.tasks.wait(other.id, { waitMs: 1000 })).toMatchObject({ state: "needs_terminal" });
    delegations.delegate({ pane: "C", terminal: "terminal-C" }, "B", "Someone else's", "k", null, { from: null, to: "agy" },
      { binding: "b", terminal: "terminal-B", agent: "agy", pid: state.pid, start: state.start });
    await answer();
    expect(await client.tasks.read(task.id)).toMatchObject({ state: "needs_terminal", reason: "task_worker_busy" });
    expect(orders).toEqual(["Someone else's"]);
  });

  it("ends a task no one answered for within its bound, and one a host restart interrupted", () => withTempDir("task-trust-", async dir => {
    const { client, orders, task, look, paused, handedOff, nativeTasks } = await atTrust(dir);
    const restored = new NativeTasks(dir);
    expect(restored.get(task.id)).toMatchObject({ state: "unknown", waiting: false, reason: "host_restarted" });
    restored.stop();
    const now = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(now + 29 * 60_000);
    await look();
    await paused();
    expect(await client.tasks.read(task.id)).toMatchObject({ state: "opening", waiting: true });
    clock.mockReturnValue(now + 31 * 60_000);
    await look();
    await handedOff(task.id);
    expect(await client.tasks.read(task.id)).toMatchObject({ state: "needs_terminal", waiting: false, reason: "task_folder_trust" });
    expect(orders).toEqual([]);
    nativeTasks.stop();
  }));

  it("goes on by itself after any other question that kept a new worker's conversation unconfirmed", async () => {
    const { client, state, orders, created, accepted } = host(undefined, "codex", "agy");
    const selection = spyOn(agy, "agySelection").mockResolvedValue(null);
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "Sign in to continue" } as never);
    state.status = "blocked";
    const { look, paused } = stepLooks();
    created.resolve();
    const task = await client.tasks.start({ ...input, agent: "agy" });
    expect(await client.tasks.wait(task.id, { waitMs: 3000 })).toMatchObject({ state: "opening", waiting: true, reason: "task_target_unconfirmed" });
    // the conversation is there, and the agent still asks: nothing is typed into its question
    selection.mockResolvedValue("first");
    await look();
    await paused();
    expect(orders).toEqual([]);
    state.status = "idle";
    await look();
    await accepted;
    expect(orders).toHaveLength(1);
    expect(await client.tasks.read(task.id)).toMatchObject({ state: "accepted", waiting: false });
  });

  // on Windows every Codex is refused for its platform before its runtime or setting is looked at
  it.skipIf(process.platform === "win32")("ends a task at once where this host can never confirm its Codex, and says why", async () => {
    const shell = process.env["OVIS_CODEX_SHELL"];
    try {
      for (const [optedIn, version, reason] of [["0", "0.179.0", "codex_target_off"], ["1", "0.168.0", "codex_version_unsupported"], ["1", "0.180.0", "codex_version_unsupported"]] as const) {
        process.env["OVIS_CODEX_SHELL"] = optedIn;
        spyOn(served, "capabilities").mockReturnValue(HERDR_CORE);
        spyOn(herdr, "paneRead").mockResolvedValue({ text: `  >_ OpenAI Codex (v${version})\n\n› Ask Codex to do anything\n` } as never);
        const { client, state, orders, created, handedOff, nativeTasks } = host();
        state.named = false;
        const { look, paused } = stepLooks();
        created.resolve();
        const task = await client.tasks.start(input);
        await paused();
        expect(await client.tasks.read(task.id)).toMatchObject({ state: "opening", waiting: false });
        const now = Date.now();
        const clock = spyOn(Date, "now").mockReturnValue(now + 11_000);
        await look();
        await handedOff(task.id);
        expect(await client.tasks.read(task.id)).toMatchObject({ state: "needs_terminal", waiting: false, reason });
        expect(orders).toEqual([]);
        clock.mockRestore();
        nativeTasks.stop();
        mock.restore();
      }
    } finally {
      if (shell === undefined) delete process.env["OVIS_CODEX_SHELL"];
      else process.env["OVIS_CODEX_SHELL"] = shell;
    }
  });

  it.skipIf(process.platform === "win32")("tells that a new Codex on herdr needs its first prompt from the person, then sends the task itself", async () => {
    const { client, state, orders, created, accepted, snapshot } = host();
    state.named = false;
    spyOn(herdr, "paneRead").mockResolvedValue({ text: "  >_ OpenAI Codex (v0.179.0)\n\n› Ask Codex to do anything\n" } as never);
    const { look, paused } = stepLooks();
    created.resolve();
    const task = await client.tasks.start(input);
    await paused();
    const clock = spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
    await look();
    await paused();
    clock.mockRestore();
    expect(await client.tasks.read(task.id)).toMatchObject({ state: "opening", waiting: true, reason: "codex_first_prompt" });
    // that prompt's own turn runs: the task waits for no person, and still keeps every other task out of its tab
    Object.assign(state, { named: true, status: "working" });
    await look();
    await paused();
    const working = await client.tasks.read(task.id);
    expect([working.state, working.waiting, working.reason]).toEqual(["opening", false, undefined]);
    state.status = "idle";
    const binding = (await pinTarget(await snapshot(), "B"))!.pin.binding;
    const other = await client.tasks.assign({ ...assignment, agent: "codex", key: "other", target: { ...assignment.target, binding } });
    expect(await client.tasks.wait(other.id, { waitMs: 1000 })).toMatchObject({ state: "needs_terminal", reason: "task_worker_busy" });
    expect(orders).toEqual([]);
    await look();
    await accepted;
    expect(await client.tasks.read(task.id)).toMatchObject({ state: "accepted", waiting: false });
    expect(orders).toHaveLength(1);
  });

  const screens = {
    claude: "Claude Code v2.1.354\n" + "─".repeat(40) + "\n❯ \n" + "─".repeat(40) + "\n  ? for shortcuts",
    codex: "  >_ OpenAI Codex (v0.163.0)\n     /tmp/work\n\n› Ask Codex to do anything\n\n  gpt-6.1-terra medium · Context 100% left\n  ← for agents · ? for shortcuts",
    agy: "",
  };
  /** A new worker whose conversation is known while the runtime has not told its status, its host paused after that first look. */
  async function starting(worker: typeof harnesses[number], runtime: "herdr" | "herdr-core" = "herdr", drawn = true) {
    if (runtime === "herdr-core") spyOn(served, "capabilities").mockReturnValue(HERDR_CORE);
    const h = host(undefined, "codex", worker);
    spyOn(herdr, "paneRead").mockImplementation(async () => ({ text: drawn ? screens[worker] : "$ " + worker }) as never);
    h.state.status = "unknown";
    const { look, paused } = stepLooks();
    h.created.resolve();
    const task = await h.client.tasks.start({ ...input, agent: worker });
    const settled = () => Promise.race([paused(), h.handedOff(task.id)]);
    await settled();
    const looked = async () => { await look(); await settled(); return h.client.tasks.read(task.id); };
    return { ...h, task, looked };
  }

  for (const worker of harnesses) it(`waits until a new ${worker} is ready before it hands the task over, on both runtimes`, async () => {
    for (const runtime of ["herdr", "herdr-core"] as const) {
      const { client, state, orders, task, looked } = await starting(worker, runtime);
      expect([await client.tasks.read(task.id), orders]).toMatchObject([{ state: "opening" }, []]);
      const still = await looked();
      expect([still.state, !!still.waiting, orders.length]).toEqual(["opening", false, 0]);
      state.status = "idle";
      expect(await looked()).toMatchObject({ id: task.id, state: "accepted", waiting: false });
      expect(orders).toHaveLength(1);
      mock.restore();
    }
  });

  it("types nothing into a dialog a new agent shows, or into the shell it left, while it waits for it to be ready", async () => {
    for (const end of ["dialog", "shell"] as const) {
      const { state, orders, looked } = await starting("claude");
      if (end === "dialog") state.status = "blocked";
      else Object.assign(state, { shown: false, processes: "shell" });
      if (end === "dialog") expect(await looked()).toMatchObject({ state: "opening", waiting: true, reason: "task_target_unconfirmed" });
      else {
        spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
        await looked();
        expect(await looked()).toMatchObject({ state: "needs_terminal", waiting: false });
      }
      expect(orders).toEqual([]);
      mock.restore();
    }
  });

  it("goes by the agent's own prompt when no status comes, only where the send does too, and else asks for a look", async () => {
    // Codex takes a message through its own server, and a Claude Code on herdr-core by its drawn prompt
    for (const [worker, runtime, drawn, sent] of [["codex", "herdr", true, true], ["codex", "herdr", false, false], ["claude", "herdr-core", true, true],
      ["claude", "herdr-core", false, false], ["claude", "herdr", true, false], ["agy", "herdr", true, false], ["agy", "herdr-core", true, false]] as const) {
      const { state, orders, looked } = await starting(worker, runtime, drawn);
      spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
      const late = await looked();
      expect([worker, runtime, drawn, orders.length]).toEqual([worker, runtime, drawn, sent ? 1 : 0]);
      if (!sent) {
        expect(late).toMatchObject({ state: "opening", waiting: true, reason: "task_target_unconfirmed" });
        state.status = "idle";
        expect(await looked()).toMatchObject({ state: "accepted", waiting: false });
        expect(orders).toHaveLength(1);
      }
      mock.restore();
    }
  });

  it("gives a new Codex it has confirmed none of the reasons of one it never can", async () => {
    for (const runtime of ["herdr", "herdr-core"] as const) for (const then of ["a message of its person", "a missed read"] as const) {
      const { state, orders, looked } = await starting("codex", runtime);
      if (then === "a missed read") state.session = "";
      else spyOn(herdr, "paneRead").mockResolvedValue({ text: screens.codex.replace("› Ask", "› hello\n\n• Hi.\n\n› Ask") } as never);
      spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
      expect([runtime, then, await looked()]).toMatchObject([runtime, then, { state: "opening", waiting: true, reason: "task_target_unconfirmed" }]);
      expect(orders).toEqual([]);
      mock.restore();
    }
  });

  for (const worker of harnesses) it(`sends a new ${worker} its task only in the conversation it first confirmed`, async () => {
    for (const runtime of ["herdr", "herdr-core"] as const) for (const then of ["another", "none, then another", "none, then the same"] as const) {
      const { state, orders, looked } = await starting(worker, runtime);
      if (then !== "another") {
        state.session = "";
        expect(await looked()).toMatchObject({ state: "opening" });
      }
      Object.assign(state, { session: then === "none, then the same" ? "first" : "second", status: "idle" });
      const read = await looked();
      if (then === "none, then the same") expect(read).toMatchObject({ state: "accepted" });
      else expect(read).toMatchObject({ state: "needs_terminal", waiting: false, reason: "task_target_unconfirmed" });
      expect(orders).toHaveLength(then === "none, then the same" ? 1 : 0);
      mock.restore();
    }
  });

  for (const worker of ["claude", "codex"] as const) it(`knows a new ${worker}'s conversation again when a missed read has it selected anew`, async () => {
    const { state, orders, looked } = await starting(worker);
    state.session = "";
    expect(await looked()).toMatchObject({ state: "opening" });
    Object.assign(state, { session: "first", selection: "another-look", status: "idle" });
    expect(await looked()).toMatchObject({ state: "accepted" });
    expect(orders).toHaveLength(1);
  });

  it("sends nothing after a person's answer when the conversation it had confirmed is no longer the one there", async () => {
    for (const session of ["first", "second"]) {
      const { state, orders, looked } = await starting("claude");
      state.status = "blocked";
      expect(await looked()).toMatchObject({ state: "opening", waiting: true });
      Object.assign(state, { session, status: "idle" });
      expect(await looked()).toMatchObject(session === "first" ? { state: "accepted" } : { state: "needs_terminal", reason: "task_target_unconfirmed" });
      expect(orders).toHaveLength(session === "first" ? 1 : 0);
      mock.restore();
    }
  });

  it("follows an unused Agy into the file its own conversation gets, and into no other conversation", async () => {
    for (const same of [true, false]) {
      const { state, orders, looked } = await starting("agy");
      const proof = spyOn(agy, "agySameConversation").mockResolvedValue(same);
      Object.assign(state, { session: "written", status: "idle" });
      expect(await looked()).toMatchObject(same ? { state: "accepted" } : { state: "needs_terminal", reason: "task_target_unconfirmed" });
      expect(proof.mock.calls[0]?.slice(1)).toEqual(["r1", expect.stringContaining("first"), expect.stringContaining("written")]);
      expect(orders).toHaveLength(same ? 1 : 0);
      mock.restore();
    }
  });

  it("returns an opened worker once it is ready, or as it is after a bounded time", async () => {
    for (const tells of [true, false]) {
      const { client, state, created } = host(undefined, "codex", "claude");
      state.status = "unknown";
      const { look, paused } = stepLooks();
      created.resolve();
      let opened: unknown;
      const spawned = client.sessions.spawn({ workspaceId: "w", agent: "claude", label: "Review" }).then(worker => { opened = worker; });
      await Promise.race([paused(), spawned]);
      expect(opened).toBeUndefined();
      if (tells) state.status = "idle";
      else spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
      await look();
      await spawned;
      expect(opened).toMatchObject({ paneId: "B", target: { paneId: "B", binding: expect.any(String) } });
      mock.restore();
    }
  });

  it("names no target for an opened worker whose conversation changed while it started", async () => {
    const { client, state, created } = host(undefined, "codex", "claude");
    state.status = "unknown";
    const { look, paused } = stepLooks();
    created.resolve();
    const spawned = client.sessions.spawn({ workspaceId: "w", agent: "claude", label: "Review", prompt: "Review the diff" });
    await paused();
    Object.assign(state, { session: "second", status: "idle" });
    await look();
    const opened = await spawned;
    expect(opened).toMatchObject({ paneId: "B", target: null, reason: "task_target_unconfirmed" });
    expect(opened.receipt).toBeUndefined();
  });

  it("tells a finished turn without a report from one still working and from an unknown delivery", async () => {
    for (const worker of ["agy", "codex"] as const) {
      const { client, created, accepted, delegations } = host(undefined, "codex", worker);
      created.resolve();
      const task = await client.tasks.start({ ...input, agent: worker });
      await accepted;
      const receipt = (state: "outcome_unknown" | "started" | "finished") => delegations.receipt({ type: "task-receipt", pane_id: "B",
        request_id: "delegation", state, ...(worker === "codex" && { turn_id: "turn" }) }, "scope");
      receipt(worker === "agy" ? "outcome_unknown" : "started");
      delegations.observe({ type: "pane-status", pane_id: "B", agent_status: "working" });
      const working = await client.tasks.read(task.id);
      expect(working.state).toBe("working");
      expect(working.reason).toBeUndefined();
      if (worker === "codex") receipt("finished");
      delegations.observe({ type: "pane-status", pane_id: "B", agent_status: "done" });
      const finished = await client.tasks.wait(task.id, { waitMs: 1000 });
      expect(finished).toMatchObject({ state: worker === "agy" ? "unknown" : "done", reason: "task_report_missing" });
      expect(finished.report).toBeUndefined();
      const reported = await client.tasks.report(task.id, { by: "B", outcome: "completed", summary: "late" });
      expect(reported.report?.summary).toBe("late");
      expect(reported.reason).toBeUndefined();
      mock.restore();
    }
    const { client, state, created } = host();
    state.sendResult = { unknown: true };
    created.resolve();
    const lost = await client.tasks.start(input);
    expect(await client.tasks.wait(lost.id, { waitMs: 1000 })).toMatchObject({ state: "unknown", reason: "task_delivery_unknown" });
  });

  describe("a worker whose process ended in its open pane", () => {
    async function killed(worker: Harness) {
      const made = host(undefined, "codex", worker);
      const { client, state, created, accepted, delegations } = made;
      created.resolve();
      const task = await client.tasks.start({ ...input, agent: worker });
      await accepted;
      delegations.receipt({ type: "task-receipt", pane_id: "B", request_id: "delegation",
        ...(worker === "codex" ? { state: "started" as const, turn_id: "turn" } : { state: "outcome_unknown" as const }) }, "scope");
      const status = (agent_status: string) => { state.status = agent_status; delegations.observe({ type: "pane-status", pane_id: "B", agent_status }); };
      status("working");
      const from = Date.now();
      const clock = spyOn(Date, "now");
      /** `ms` after the kill the pane is read again, and what the host asked about it is answered */
      const later = async (ms: number, agent_status: string) => {
        clock.mockReturnValue(from + ms);
        status(agent_status);
        for (let turn = 0; turn < 50; turn++) await Promise.resolve();
        return client.tasks.read(task.id);
      };
      state.processes = "shell";
      state.shown = false;
      return { ...made, task, later, back: (pid: number) => Object.assign(state, { processes: "listed", shown: true, pid, start: pid }) };
    }

    it.each(harnesses)("ends the task of a %s with a reason of its own, which an accepted report clears", async worker => {
      const { client, state, task, later, back } = await killed(worker);
      expect(await later(0, "unknown")).toMatchObject({ state: "working" });
      expect(await later(WORKER_GONE_MS - 1_000, "unknown")).toMatchObject({ state: "working" });
      const ended = await later(WORKER_GONE_MS, "unknown");
      expect(ended).toMatchObject({ state: "unknown", reason: "task_worker_gone" });
      expect(ended.report).toBeUndefined();
      // one from a new process is refused where its binding changed with it: this one reads as before
      back(state.pid + 1);
      const reported = await client.tasks.report(task.id, { by: "B", outcome: "completed", summary: "late" });
      expect(reported.report?.summary).toBe("late");
      expect(reported.reason).toBeUndefined();
    });

    it.each(harnesses)("keeps the task of a %s its person started again in time", async worker => {
      const { state, later, back } = await killed(worker);
      await later(0, "unknown");
      back(state.pid + 1);
      for (const ms of [6_000, WORKER_GONE_MS, 5 * 60_000]) expect(await later(ms, "idle")).toMatchObject({ state: "working" });
      expect((await later(6 * 60_000, "working")).reason).toBeUndefined();
    });

    it("ends it when another conversation, or another agent, has the pane now", async () => {
      for (const taken of ["conversation", "agent"]) {
        const { state, later, back } = await killed("claude");
        await later(0, "unknown");
        if (taken === "conversation") {
          back(state.pid + 1);
          state.session = "second";
        } else spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: "B", shell_pid: 123, foreground_processes: [{ pid: 9, name: "codex", argv: ["codex"] }] } as never);
        expect(await later(WORKER_GONE_MS, "idle")).toMatchObject({ state: "unknown", reason: "task_worker_gone" });
        mock.restore();
      }
    });

    it("keeps it while its pane cannot be read, or the agent there has not named its conversation yet", async () => {
      for (const unread of ["roster", "processes", "conversation"]) {
        const { state, later, back } = await killed("codex");
        await later(0, "unknown");
        if (unread === "roster") state.roster = false;
        else if (unread === "processes") state.processes = "fails";
        else {
          back(state.pid + 1);
          state.named = false;
        }
        expect(await later(5 * 60_000, "idle")).toMatchObject({ state: "working" });
        mock.restore();
      }
    });
  });

  it("assigns to a worker in another workspace of this PC, whose own tasks may name it as their parent", async () => {
    const { client, state, orders, accepted, nativeTasks, delegations } = host(undefined, "codex", "agy");
    state.workspace = "other";
    const task = await client.tasks.assign(assignment);
    await accepted;
    expect(await client.tasks.read(task.id)).toMatchObject({ state: "accepted", to: "B", workspaceId: "w" });
    expect(orders).toHaveLength(1);
    await client.tasks.report(task.id, { by: "B", outcome: "completed", summary: "ok" });
    const child = (key: string, from: string, workspace: string) => {
      const row = nativeTasks.start("token", { ...input, key, from }, async () => {});
      return [nativeTasks.workspace(row.id, workspace, task.id), nativeTasks.get(row.id).reason];
    };
    expect(child("c1", "B", "other")).toEqual([true, undefined]);
    expect(child("c2", "A", "w")).toEqual([true, undefined]);
    // the parent's own two panes, each in its own workspace, and no other
    for (const [key, from, workspace] of [["c3", "B", "w"], ["c4", "A", "other"], ["c5", "C", "other"]] as const) {
      expect(child(key, from, workspace)).toEqual([false, "task_parent_unconfirmed"]);
    }
    expect(delegations.list("B")).toHaveLength(1);
  });

  it("refuses a worker that moved to another workspace while it was checked", async () => {
    const { client, state, orders } = host(undefined, "codex", "agy");
    spyOn(agy, "agySelection").mockImplementation(async () => { state.workspace = "other"; return "first"; });
    const task = await client.tasks.assign(assignment);
    expect(await client.tasks.wait(task.id, { waitMs: 1000 })).toMatchObject({ state: "needs_terminal", reason: "task_target_unconfirmed" });
    expect(orders).toEqual([]);
  });

  it("requires the original process and exact first message when Agy creates its ledger", async () => {
    const { client, state, orders, accepted } = host(undefined, "codex", "agy");
    const task = await client.tasks.assign({ ...assignment, prompt: "Review\r\nthis\rfile" });
    await accepted;
    const delivered = orders[0]!.replace("Review\r\nthis\rfile", "Review\nthis\nfile");
    await expect(client.tasks.assign({ ...assignment, prompt: "Review\nthis\nfile" })).rejects.toMatchObject({ code: "task_key_reused" });
    state.session = "written";
    const result = { by: "B", outcome: "completed", summary: "ok" } as const;
    state.ledger = "written.jsonl";
    const proof = spyOn(agy, "agyFirstTask").mockResolvedValue("other");
    await expect(client.tasks.report(task.id, result)).rejects.toMatchObject({ code: "task_target_changed" });
    proof.mockResolvedValue(delivered);
    for (const process of [{ pid: 789 }, { start: 2 }, { start: null }]) {
      const { pid, start } = state;
      Object.assign(state, process);
      await expect(client.tasks.report(task.id, result)).rejects.toMatchObject({ code: "task_target_changed" });
      Object.assign(state, { pid, start });
    }
    expect(await client.tasks.report(task.id, result)).toMatchObject({ report: { summary: "ok" } });
    expect(await client.tasks.report(task.id, result)).toMatchObject({ report: { summary: "ok" } });
    Object.assign(state, { session: "replacement", ledger: "replacement.jsonl" });
    await expect(client.tasks.report(task.id, result)).rejects.toMatchObject({ code: "task_target_changed" });
  });

  describe("a report once Ovis restarted or the worker's tab moved", () => {
    const report = { outcome: "completed", summary: "done" } as const;
    const changes = { restarted: true, moved: true, "moved and restarted": true, "restarted and moved": true } as const;
    type Change = keyof typeof changes;
    const workers = [...harnesses, "pi"] as const;
    /** A task at its worker, then the change. The host that runs after a restart makes other selections of the same conversation. */
    async function after(dir: string, worker: Harness, change: Change) {
      let h = host(dir, "codex", worker);
      Object.assign(h.state, { ledger: "first.jsonl", session: "first" });
      h.created.resolve();
      const { id } = await h.client.tasks.start({ ...input, agent: worker });
      await h.accepted;
      for (const step of change.split(" and ")) {
        const { state } = h;
        if (step === "moved") {
          state.at = "C";
          h.delegations.observe({ type: "pane-moved", from: "B", to: "C" });
        } else {
          h.nativeTasks.stop();
          mock.restore();
          h = host(dir, "codex", worker);
          // Pi's extension names its branch itself
          Object.assign(h.state, { at: state.at, ledger: state.ledger, selection: worker === "pi" ? "" : "next-run" });
        }
      }
      return { ...h, id };
    }

    for (const worker of workers) for (const change of Object.keys(changes) as Change[]) {
      it(`is taken from the ${worker} that got the task: ${change}`, () => withTempDir("task-report-", async dir => {
        const { client, state, id } = await after(dir, worker, change);
        const task = await client.tasks.report(id, { by: state.at, ...report });
        expect(task).toMatchObject({ to: state.at, report: { summary: "done" } });
        expect(await client.tasks.wait(id, { waitMs: 1000 })).toMatchObject({ report: { summary: "done" } });
        // the same report again, as after a lost answer
        expect(await client.tasks.report(id, { by: state.at, ...report })).toMatchObject({ report: { summary: "done" } });
      }));
    }

    it("is taken from a worker that still names its pane by the ID it had before the move", () => withTempDir("task-report-", async dir => {
      const { client, state, id } = await after(dir, "claude", "restarted and moved");
      expect(state.at).toBe("C");
      expect(await client.tasks.report(id, { by: "B", ...report })).toMatchObject({ to: "C", report: { summary: "done" } });
    }));

    it.each(workers)("is refused from anyone else in or beside the pane of a %s", worker => withTempDir("task-report-", async dir => {
      const { client, state, id } = await after(dir, worker, "moved and restarted");
      const other = worker === "claude" ? "pi" : "claude";
      const others = { "a new conversation": { session: "second", ledger: "second.jsonl" }, "another agent": { front: other },
        "another terminal": { replaceWorker: true }, "a new runtime": { runtime: "r2" }, "no agent that is seen": { shown: false },
        ...(worker === "pi" && { "another branch": { selection: "sibling" } }), ...(worker === "agy" && { "no conversation": { ledger: null } }) };
      for (const [name, change] of Object.entries(others)) {
        const before = { ...state };
        Object.assign(state, change);
        const seen = name !== "no agent that is seen";
        const error = await client.tasks.report(id, { by: "C", ...report }).then(() => `taken from ${name}`, (e: Error) => e);
        expect(error).toMatchObject({ code: seen ? "task_target_changed" : "task_access", message: TASK_REPORT_REFUSALS[seen ? "conversation" : "unseen"] });
        Object.assign(state, before);
      }
      // the number the worker's pane had is another pane's now
      state.given = true;
      await expect(client.tasks.report(id, { by: "B", ...report })).rejects.toMatchObject({ code: "task_access", message: TASK_REPORT_REFUSALS.pane });
      await expect(client.tasks.report(id, { by: "nowhere", ...report })).rejects.toMatchObject({ code: "task_access", message: TASK_REPORT_REFUSALS.pane });
      expect(await client.tasks.read(id)).not.toHaveProperty("report");
      expect(await client.tasks.report(id, { by: "C", ...report })).toMatchObject({ report: { summary: "done" } });
    }));

    it("is taken from an Agy that made its conversation with the task, by that first request", () => withTempDir("task-report-", async dir => {
      const first = host(dir, "codex", "agy");
      first.created.resolve();
      const { id } = await first.client.tasks.start({ ...input, agent: "agy" });
      await first.accepted;
      first.nativeTasks.stop();
      mock.restore();
      const { client, state } = host(dir, "codex", "agy");
      Object.assign(state, { selection: "next-run", at: "C" });
      const proof = spyOn(agy, "agyFirstTask").mockResolvedValue(first.orders[0]!);
      // no conversation yet, as after `/new` in the same process
      await expect(client.tasks.report(id, { by: "C", ...report })).rejects.toMatchObject({ code: "task_target_changed" });
      state.ledger = "made.jsonl";
      proof.mockResolvedValue("another first request");
      await expect(client.tasks.report(id, { by: "C", ...report })).rejects.toMatchObject({ code: "task_target_changed" });
      proof.mockResolvedValue(first.orders[0]!);
      expect(await client.tasks.report(id, { by: "C", ...report })).toMatchObject({ to: "C", report: { summary: "done" } });
    }));

    it("is taken again from an Agy whose ledger was not seen yet as it reported first", async () => {
      const { client, state, orders, created, accepted } = host(undefined, "codex", "agy");
      created.resolve();
      const { id } = await client.tasks.start({ ...input, agent: "agy" });
      await accepted;
      expect(await client.tasks.report(id, { by: "B", ...report })).toMatchObject({ report: { summary: "done" } });
      Object.assign(state, { selection: "written", ledger: "made.jsonl" });
      spyOn(agy, "agyFirstTask").mockResolvedValue(orders[0]!);
      expect(await client.tasks.report(id, { by: "B", ...report })).toMatchObject({ report: { summary: "done" } });
    });

    it("goes by the whole binding for a record an older Ovis wrote, and keeps what an older Ovis goes by", () => withTempDir("task-report-", async dir => {
      const journal = join(dir, "native-tasks-v1.json");
      for (const worker of ["codex", "claude"] as const) {
        const { id, nativeTasks } = await after(dir, worker, "restarted");
        nativeTasks.stop();
        mock.restore();
        const rows = JSON.parse(readFileSync(journal, "utf8")) as Record<string, unknown>[];
        const row = rows.find(({ task }) => (task as NativeTask).id === id)!;
        expect(row["targetHash"]).toMatch(/^[a-f0-9]{64}$/);
        const old = Object.fromEntries(["task", "key", "request", "targetHash"].map(key => [key, row[key]]));
        writeFileSync(journal, JSON.stringify([old]));
        const { client, state } = host(dir, "codex", worker);
        state.selection = "next-run";
        // nothing in that record outlasts the restart: the worker is told what to do with its result
        await expect(client.tasks.report(id, { by: "B", ...report })).rejects.toMatchObject({ code: "task_target_changed", message: TASK_REPORT_REFUSALS.conversation });
        state.selection = "";
        expect(await client.tasks.report(id, { by: "B", ...report })).toMatchObject({ report: { summary: "done" } });
        mock.restore();
        rmSync(journal);
      }
    }));

    it("tells where the worker is after a move that nothing told of, and never by its old number", () => withTempDir("task-report-", async dir => {
      const { client, state, id } = await after(dir, "claude", "restarted");
      const { updatedAt } = await client.tasks.read(id);
      expect(await client.tasks.read(id)).toMatchObject({ to: "B", updatedAt, reason: "host_restarted" });
      Object.assign(state, { at: "C", given: true });
      expect(await client.tasks.wait(id, { waitMs: 1000 })).toMatchObject({ to: "C", state: "unknown", reason: "host_restarted" });
      expect((await client.tasks.list()).map(task => task.to)).toEqual(["C"]);
      // a roster that cannot be read, or another runtime's, tells nothing
      Object.assign(state, { at: "D", roster: false });
      expect(await client.tasks.read(id)).toMatchObject({ to: "C" });
      Object.assign(state, { roster: true, runtime: "r2" });
      expect(await client.tasks.read(id)).toMatchObject({ to: "C" });
    }));

    it("tells where the worker is once it repeats its report from another pane, and keeps the report", () => withTempDir("task-report-", async dir => {
      const { client, state, id, nativeTasks } = await after(dir, "claude", "restarted");
      const told = await client.tasks.report(id, { by: "B", ...report });
      expect(told.to).toBe("B");
      Object.assign(state, { at: "C", given: true });
      await expect(client.tasks.report(id, { by: "C", ...report, summary: "another" })).rejects.toMatchObject({ code: "task_reported" });
      expect(await client.tasks.read(id)).toMatchObject({ to: "B" });
      expect(await client.tasks.report(id, { by: "C", ...report })).toMatchObject({ to: "C", state: told.state, report: told.report });
      expect(await client.tasks.read(id)).toMatchObject({ to: "C", report: told.report });
      nativeTasks.stop();
      mock.restore();
      expect(await host(dir, "codex", "claude").client.tasks.read(id)).toMatchObject({ to: "C", report: told.report });
    }));

    it("says so when the task takes no report", async () => {
      const { client, created, accepted } = host();
      created.resolve();
      const task = await client.tasks.start(input);
      await accepted;
      await client.tasks.cancel(task.id, { by: "A" });
      await expect(client.tasks.report(task.id, { by: "B", ...report })).rejects.toMatchObject({ code: "task_target_changed", message: TASK_REPORT_REFUSALS.closed });
    });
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

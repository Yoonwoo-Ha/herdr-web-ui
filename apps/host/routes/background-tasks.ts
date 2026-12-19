import { isAbsolute } from "node:path";
import { type BackgroundTaskStart, type NativeTask } from "../../../packages/protocol/native-task.ts";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { NativeTaskError } from "../core/index.ts";
import { cancelFapTask, FapTaskError, readFapTask, startFapTask, type FapTaskOptions } from "../services/fap/task-worker.ts";
import { type RouteRequest, stillDrives } from "./route-request.ts";

/** Keep the same PC and owner boundary as an operating /ws/fap connection. */
export function backgroundAccess(route: RouteRequest): boolean {
  const { options } = route.ctx.services;
  return route.permissions.owner && !route.readOnly && !route.bridgeAuthorized && route.ctx.peer.kind !== "channel"
    && options.fapDisabled !== true && options.localFiles !== false && stillDrives(route);
}

function caller(snapshot: SessionSnapshot, paneId: string) {
  const pane = snapshot.panes.find(row => row.pane_id === paneId);
  const cwd = pane?.foreground_cwd || pane?.cwd;
  if (!snapshot.herdr_lifetime || !pane?.terminal_id || !pane.workspace_id || !cwd || !isAbsolute(cwd)) return null;
  return { terminal: pane.terminal_id, workspace: pane.workspace_id, cwd, lifetime: snapshot.herdr_lifetime };
}

function context(route: RouteRequest, signal: AbortSignal): FapTaskOptions {
  return {
    signal, allowed: () => !signal.aborted && backgroundAccess(route),
    ...(route.actor && { audit: { log: route.ctx.services.auditLog, actor: route.actor } }),
  };
}

/** The journal reserves a key before this starts. Dropping the initiating HTTP connection never replays a create. */
export async function launchBackground(route: RouteRequest, input: BackgroundTaskStart, id: string): Promise<void> {
  const { nativeTasks: tasks, sessions, passiveSnapshot, delegations } = route.ctx.services.core;
  const lifetime = sessions.captureLifetime();
  const signal = AbortSignal.timeout(60_000);
  let dispatched = false;
  let leave: (() => void) | undefined;
  try {
    leave = delegations.admit();
    const source = caller(await passiveSnapshot(), input.from);
    if (!source) {
      tasks.opening(id, { state: "failed", reason: "task_source_missing" });
      return;
    }
    const expected = input.expected;
    if (expected && (source.workspace !== expected.workspaceId || source.terminal !== expected.terminalId || source.cwd !== expected.cwd)) {
      tasks.opening(id, { state: "failed", reason: "task_source_changed" });
      return;
    }
    const allowed = () => !signal.aborted && lifetime() && backgroundAccess(route)
      && (dispatched ? tasks.get(id).state === "sent" : tasks.isOpening(id));
    if (!allowed()) {
      tasks.opening(id, { state: "failed", reason: "task_interrupted" });
      return;
    }
    if (!tasks.workspace(id, source.workspace, input.parentId)) return;
    const ref = await startFapTask({
      id, cwd: source.cwd, agent: input.agent, surface: input.surface, permission: input.permission,
      prompt: input.prompt, label: input.label, model: input.model, expected,
    }, {
      ...context(route, signal), allowed,
      async beforeCreate() {
        const current = caller(await passiveSnapshot(), input.from);
        return allowed() && current?.terminal === source.terminal && current.workspace === source.workspace
          && current.cwd === source.cwd && current.lifetime === source.lifetime;
      },
      onDispatch() {
        if (dispatched) return;
        if (!allowed() || !tasks.opening(id, { state: "sent" })) throw new NativeTaskError("task_interrupted", "Task stopped before delivery.");
        dispatched = true;
      },
    });
    tasks.backgroundStarted(id, ref);
  } catch (error) {
    const message = error instanceof FapTaskError || error instanceof NativeTaskError ? error.code : "launch_unconfirmed";
    tasks.backgroundStarted(id, null, message, error instanceof FapTaskError ? error.uncertain : dispatched);
  } finally { leave?.(); }
}

/** Only an explicit read follows a thread. No standing poller, native input, or automatic cancellation. */
export async function backgroundResult(route: RouteRequest, id: string, ms: number, cancel: boolean): Promise<NativeTask> {
  const { ctx, request } = route;
  const { nativeTasks: tasks } = ctx.services.core;
  ctx.timeout(request, Math.ceil(ms / 1000) + 20);
  const deadline = Date.now() + ms;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(ms || 15_000)]);
  if (cancel && tasks.opening(id, { state: "cancelled" })) return tasks.get(id);
  const task = ms ? await tasks.wait(id, signal) : tasks.get(id);
  if (signal.aborted || task.report || ["cancelled", "released", "failed", "done"].includes(task.state)) return task;
  if (!task.threadId || !task.hostId || !task.turnId) {
    if (cancel) throw new NativeTaskError("task_unconfirmed", "The host has not confirmed a turn to interrupt. Check this task again.");
    return task;
  }
  const ref = { threadId: task.threadId, hostId: task.hostId, turnId: task.turnId };
  const options = context(route, signal);
  if (!backgroundAccess(route)) throw new NativeTaskError("task_access", "This task requires owner access.", 403);
  const leave = tasks.admitBackground(id, cancel);
  try {
    const update = cancel ? await cancelFapTask(ref, options) : await readFapTask(ref, Math.max(0, deadline - Date.now()), options);
    return tasks.backgroundUpdate(task, update);
  } catch (error) {
    if (signal.aborted && !cancel) return tasks.get(id);
    const code = error instanceof FapTaskError ? error.code : "fap_unavailable";
    if (cancel) throw new NativeTaskError(code, "The interrupt was not confirmed. Check the task before acting again.", 502);
    return tasks.backgroundUpdate(task, { state: "unknown", waiting: false, reason: code });
  } finally { leave(); }
}

import { isAgentAtRest, isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import { createHash } from "node:crypto";
import {
  ARTIFACT_LIMIT, ARTIFACT_PATH, type WorkerArtifact, TASK_AGENTS, TASK_ARTIFACT_MAX, TASK_PATH, TASK_REPORT_MAX, TASK_WAIT_MS, WORKER_PATH, type WorkerLaunch, type WorkerOpened,
  validTaskParent, type TaskAgent, type TaskAssignRequest, type TaskReport, type TaskStart,
} from "../../../packages/protocol/native-task.ts";
import { DELEGATION_ENDED } from "../../../packages/protocol/delegation.ts";
import { sameBoundSession } from "../../../packages/protocol/live-session.ts";
import type { HerdrPane, SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { firstMessageFault, hasNoControlCharacters } from "../../../packages/protocol/launch-rules.ts";
import { agentOf, CODEX_FIRST_PROMPT, codexVersionRefusal, DelegationRefused, NativeTaskError, pinTarget, targetRefusals } from "../core/index.ts";
import { agyFirstTask, agySameConversation } from "../panes/agy-selection.ts";
import { claudeInputBoxContent } from "../agents/claude/claude-input.ts";
import { codexProcessesOf } from "../agents/codex/codex-processes.ts";
import { codexStartScreenUnused } from "../agents/common/start-screen.ts";
import { parseAgyTrust } from "../dialogs/agy.ts";
import { paneProcessInfo, paneRead } from "../herdr/client.ts";
import { agentProcessInFront } from "../panes/agent-process.ts";
import { badRequest, isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { processStartIdentity, processStartUpperBound } from "../platform/process-start.ts";
import { descendantProcesses, windowsProcessStarted, windowsProcessTable } from "../platform/windows-processes.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { NO_ROUTE, stillDrives, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const only = (body: Record<string, unknown>, keys: string[]) => Object.keys(body).every(key => keys.includes(key));
const taskAgent = (value: unknown): value is TaskAgent => TASK_AGENTS.some(agent => agent === value);
const answer = (body: unknown, status = 200) => jsonResponse(body, status, { "cache-control": "no-store" });
const denied = () => answer({ error: { code: "task_access", message: "Drive this PC directly to use native tasks." } }, 403);

function startInput(body: Record<string, unknown>, assign: boolean): TaskStart | TaskAssignRequest | null {
  const { from, key, agent, prompt, label, to, target, parentId } = body;
  if (!validTaskParent(parentId) || (parentId !== undefined && !text(parentId))
    || !text(from) || !text(key) || key.length > 128 || !taskAgent(agent) || !text(prompt)
    || prompt.length > 19_000 || firstMessageFault(prompt, agent)) return null;
  if (assign) {
    if (!only(body, ["from", "key", "agent", "prompt", "to", "target", "parentId"]) || !text(to) || !text(target) || to === from) return null;
    return { from, key, agent, prompt, to, target, parentId };
  }
  if (!only(body, ["from", "key", "agent", "prompt", "label", "parentId"])
    || (label !== undefined && (!text(label) || label.length > 80 || !hasNoControlCharacters(label)))) return null;
  return { from, key, agent, prompt, label, parentId };
}

function reportInput(body: Record<string, unknown>): { report: TaskReport; uploads: WorkerArtifact[] } | null {
  const { outcome, summary, artifacts = [] } = body;
  if (!only(body, ["id", "by", "outcome", "summary", "artifacts", "uploads"]) || !text(summary) || summary.length > TASK_REPORT_MAX
    || (outcome !== "completed" && outcome !== "blocked" && outcome !== "failed") || !Array.isArray(artifacts)
    || artifacts.length > TASK_ARTIFACT_MAX || !artifacts.every(path => text(path) && path.length <= 512
      && hasNoControlCharacters(path) && !/^[/\\]|^[A-Za-z]:/.test(path) && !path.split(/[/\\]/).includes(".."))) return null;
  const files = body["uploads"] === undefined ? [] : body["uploads"];
  if (!Array.isArray(files) || files.length > TASK_ARTIFACT_MAX) return null;
  let total = 0;
  const uploads: WorkerArtifact[] = [];
  const metadata = [];
  for (const file of files) {
    if (!isJsonObject(file) || !only(file, ["path", "base64"])) return null;
    const { path, base64 } = file;
    if (!text(path) || !artifacts.includes(path) || uploads.some(item => item.path === path)
      || typeof base64 !== "string" || base64.length > 4 * Math.ceil(ARTIFACT_LIMIT / 3)) return null;
    const bytes = Buffer.from(base64, "base64");
    total += bytes.length;
    if (total > ARTIFACT_LIMIT || bytes.toString("base64") !== base64) return null;
    uploads.push({ path, base64 });
    metadata.push({ path, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  return { report: { outcome, summary, artifacts, ...(uploads.length && { uploads: metadata }) }, uploads };
}

/** How long a new worker may take to name its conversation, and how long its task then waits for a person to help it. */
const CONFIRM_MS = 10_000;
const PERSON_WAIT_MS = 30 * 60_000;

/** The time a new worker's tab is followed by. A test passes its own. */
export interface WorkerClock { now(): number; sleep(ms: number): Promise<void> }
/** The gap between two looks of openWorker's bounded loop. */
const pause = (ms: number) => Bun.sleep(ms);
const HOST_CLOCK: WorkerClock = { now: () => Date.now(), sleep: pause };

/** One run of an agent: its pid, what tells it from a later process with that pid, and a time it had begun by. */
interface AgentRun { readonly pid: number; readonly start: number | null; readonly begunBy: number | null }

/** The agent's process in front of the pane. `null`: only other programs are there. `undefined`: the read says nothing. */
export async function agentInFront(paneId: string, agent: TaskAgent, pid?: number, platform = process.platform, table = windowsProcessTable): Promise<AgentRun | null | undefined> {
  const info = await paneProcessInfo(paneId).catch(() => null);
  if (!info) return undefined;
  let listed: { pid: number; name: string; argv?: string[] | null }[] = info.foreground_processes ?? [];
  if (platform === "win32" && info.shell_pid && !info.other_machine) {
    // Windows has no foreground group: the runtime can name the pane's shell alone, and the agent runs below it
    const rows = await table().catch(() => null);
    if (!rows?.length) return undefined;
    listed = [...listed, ...descendantProcesses(rows, info.shell_pid).map(row => ({ ...row, name: "" }))];
  } else if (!listed.length && agent === "codex") {
    // herdr-core on Linux names no process for a Codex that keeps other programs from reading it
    const codex = await codexProcessesOf(paneId, info).catch(() => null);
    listed = (codex?.list ?? []).map(row => ({ pid: row.pid, name: agent }));
  }
  if (!listed.length) return undefined;
  const front = agentProcessInFront({ ...info, foreground_processes: listed }, agent, pid);
  if (!front) return null;
  const started = windowsProcessStarted(front.pid);
  return { pid: front.pid, start: started ?? processStartIdentity(front.pid), begunBy: started ?? processStartUpperBound(front.pid) };
}

/**
 * A task's wait for a person: what for, since when, and the agent that ran then. No `reason`: the person did their part,
 * and the agent they helped is followed until it is at rest. No `run`: it could not be read.
 */
interface PersonWait { reason: string | undefined; readonly since: number; run: AgentRun | undefined }

/**
 * Whether the agent in front is still the run `wait` began on. Its task is sent on `true` alone: `false` is another
 * process or none, and `undefined` proves neither, so the wait goes on. A run first read later counts once it is shown to have
 * begun before the wait did, when the caller had not yet been told that a person is needed.
 */
async function sameRun(paneId: string, agent: TaskAgent, wait: PersonWait): Promise<boolean | undefined> {
  const front = await agentInFront(paneId, agent, wait.run?.pid);
  if (!front) return front === null ? false : undefined;
  if (wait.run && front.pid !== wait.run.pid) return false;
  // a pid alone proves nothing: a later process can have the same one
  if (front.start === null || wait.run?.start === null) return undefined;
  if (wait.run) return front.start === wait.run.start;
  if (front.begunBy === null || front.begunBy > wait.since) return undefined;
  wait.run = front;
  return true;
}

/**
 * Whether an agent whose status never came shows its own prompt and is sent to by it: a Codex through its own server, and
 * a Claude Code on herdr-core, which some versions leave at unknown (claude-live-box.ts claudeInputFault). Any other send of a
 * task is refused until the runtime tells a status.
 */
async function takesUntold(paneId: string, agent: TaskAgent): Promise<boolean> {
  if (agent !== "codex" && !(agent === "claude" && capabilities().agents === "reported")) return false;
  const screen = await paneRead({ paneId, source: "detection", format: "text" }).catch(() => null);
  return !!screen && (agent === "codex" ? codexStartScreenUnused(screen.text) : claudeInputBoxContent(screen.text)?.startsWith("❯") === true);
}

/**
 * Opens the worker's tab, confirms its conversation and waits until it is ready for a message. A new agent can stop
 * first at a question only its person may answer (folder trust, a sign-in). With `held`, the caller is told so at once
 * and the same tab is followed until the person has answered there, within PERSON_WAIT_MS. `held` without a reason says
 * that nobody is needed any more. Nothing here answers or types.
 */
export async function openWorker(route: RouteRequest, input: WorkerLaunch, lifetime: string, allowed: () => boolean, opened: (id: string) => boolean,
  held?: (reason?: string) => void, clock = HOST_CLOCK) {
  const { sessions, agents, broadcastAll, passiveSnapshot, delegations } = route.ctx.services.core;
  const created = await sessions.create({ workspaceId: input.workspaceId, ...(input.label && { label: input.label }) }, allowed);
  const to = created.pane_id;
  broadcastAll({ type: "session-changed" });
  if (!opened(to) || !allowed()) throw new NativeTaskError("task_interrupted", "Check the new tab.");
  const launched = await agents.launch(to, agents.asSaved({ kind: input.agent }), undefined, undefined, allowed);
  broadcastAll({ type: "session-changed" });
  if (!launched.agent_started) {
    return { to, terminal: created.terminal_id, failure: { state: "failed" as const, reason: launched.error.code } };
  }
  const terminal = created.terminal_id;
  const unready = (reason: string) => ({ to, terminal, target: undefined, failure: { state: "needs_terminal" as const, reason } });
  let confirmBy = clock.now() + CONFIRM_MS;
  let waiting: PersonWait | undefined;
  /** The conversation first confirmed here. The task goes to that one alone, however long the wait after it. */
  let binding: string | undefined;
  /**
   * Until when a confirmed agent's first status may still come: herdr reads it from the agent's screen seconds after its
   * prompt is drawn, and on herdr-core the agent reports it. Either refuses a prompt for an agent of unknown status.
   */
  let tellBy: number | undefined;
  // Some TUIs report their conversation after the foreground process appears. Never follow
  // a replacement runtime, tab, or another agent that appeared while waiting for this one.
  const look = async () => {
    const roster = await passiveSnapshot();
    const pane = roster.panes.find(row => row.pane_id === to);
    if (roster.herdr_lifetime !== lifetime || !pane || pane.workspace_id !== input.workspaceId
      || !terminal || terminal !== pane.terminal_id || (pane.agent && pane.agent !== input.agent)) return "changed" as const;
    const target = await pinTarget(roster, to);
    if (target && target.agent !== input.agent) return "changed" as const;
    if (target && target.pin.binding !== (binding ??= target.pin.binding)) {
      const same = input.agent === "agy" ? await agySameConversation(pane, lifetime, binding, target.pin.binding) : sameBoundSession(binding, target.pin.binding);
      if (!same) return "changed" as const;
      binding = target.pin.binding;
    }
    // read after the conversation: a process still in front now was in front when that was read
    const same = waiting && await sameRun(to, input.agent, waiting);
    if (same === false) return "changed" as const;
    const status = pane.agent_status;
    const asking = status === "blocked" || delegations.asks(to);
    const untold = !!target && !asking && !isAgentAtRest(status) && !isAgentBusy(status);
    tellBy = untold ? tellBy ?? clock.now() + CONFIRM_MS : undefined;
    const overdue = tellBy !== undefined && clock.now() >= tellBy;
    // with no caller to hold it for, the worker is answered as it is once its time is over
    const ready = !held ? !untold || overdue
      : !asking && (!waiting || (same && !isAgentBusy(status))) && (!untold || (overdue && await takesUntold(to, input.agent)));
    if (target && ready) return { target };
    const drawn = !target && input.agent === "agy";
    const screen = drawn ? await paneRead({ paneId: to, source: "detection", format: "text" }).catch(() => null) : null;
    // a screen that cannot be read still shows what it showed last
    const trust = screen ? !!parseAgyTrust(screen.text) : drawn && waiting?.reason === "task_folder_trust";
    return { confirmed: !!target && !overdue, asking, trust, same, busy: isAgentBusy(status), refusal: target || drawn ? undefined : targetRefusals(roster)[to]?.code };
  };
  /** Why this host cannot confirm the new Codex, once its time to name its conversation is over. One confirmed before has no such reason. */
  const codexRefusal = async (known: string | undefined): Promise<string | undefined> => {
    if (binding) return undefined;
    if (known || input.agent !== "codex") return known;
    const screen = await paneRead({ paneId: to, source: "detection", format: "text" }).catch(() => null);
    return screen ? codexVersionRefusal(screen.text)?.code : undefined;
  };
  for (let delay = 100; allowed(); delay = Math.min(delay * 2, waiting ? 2000 : 1000)) {
    if (waiting && clock.now() >= waiting.since + PERSON_WAIT_MS) return unready(waiting.reason ?? "task_target_unconfirmed");
    // one failed read does not end a wait that lasts minutes, nor tell anything new of it
    const seen = await look().catch((error: unknown) => { if (!waiting) throw error; });
    if (seen === "changed" || !allowed()) break;
    if (seen && "target" in seen) return { to, terminal, target: seen.target };
    const now = clock.now();
    // the agent gets its time to start again once its question is gone
    if (held && (seen?.trust || seen?.asking)) confirmBy = now + CONFIRM_MS;
    const late = now + delay >= confirmBy && !seen?.confirmed;
    if (seen && (late || (held && (seen.trust || seen.asking)))) {
      const refusal = late && !seen.asking ? await codexRefusal(seen.refusal) : undefined;
      const reason = seen.trust ? "task_folder_trust" : refusal ?? "task_target_unconfirmed";
      // a wait is for what a person can do in that tab: the host's own setting or the installed Codex is not
      if (!held || (refusal && refusal !== CODEX_FIRST_PROMPT)) return unready(reason);
      // known before the caller hears of it: from then on the person may quit that agent and start another
      const before = waiting?.reason;
      waiting ??= { reason, since: now, run: await agentInFront(to, input.agent) ?? undefined };
      waiting.reason = reason;
      if (reason !== before) held(reason);
    } else if (waiting && seen?.confirmed && (!seen.same || seen.busy || waiting.reason === CODEX_FIRST_PROMPT)) {
      // the person did their part, unless nothing tells whether this is still the agent they were asked for
      const reason = seen.same || (!waiting.reason && now + delay < confirmBy) ? undefined : "task_target_unconfirmed";
      if (reason !== waiting.reason) held?.(reason);
      waiting.reason = reason;
      // one missed read of its conversation or its process from here on calls nobody
      if (seen.same) confirmBy = now + CONFIRM_MS;
    }
    await clock.sleep(delay);
  }
  return unready("task_target_unconfirmed");
}

/** A peer may open a new agent. It never gets to name an existing pane or forward a local delegation grant. */
async function openOnPc(route: RouteRequest): Promise<Response> {
  const { request, ctx, permissions } = route;
  setRequestRoute(WORKER_PATH);
  if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
  if (route.readOnly || !(permissions.owner || route.bridgeAuthorized) || !stillDrives(route)) return denied();
  const input: unknown = await request.json().catch(() => null);
  if (!isJsonObject(input) || !only(input, ["workspaceId", "agent", "label"]) || !text(input["workspaceId"])
    || !taskAgent(input["agent"]) || (input["label"] !== undefined && (!text(input["label"]) || input["label"].length > 80 || !hasNoControlCharacters(input["label"])))) {
    return badRequest("invalid_task", "Name an agent and a workspace on the target PC.");
  }
  const { agent, workspaceId, label } = input;
  const core = ctx.services.core;
  const lifetime = core.sessions.captureLifetime();
  const allowed = () => lifetime() && !request.signal.aborted && stillDrives(route);
  ctx.timeout(request, 90);
  let leave: (() => void) | undefined;
  try {
    leave = core.delegations.admit();
    const snapshot = await core.passiveSnapshot();
    if (!snapshot.herdr_lifetime || !snapshot.workspaces.some(w => w.workspace_id === workspaceId)) {
      return answer({ error: { code: "workspace_not_found", message: "Select a current workspace on the destination." } }, 409);
    }
    if (!allowed()) return denied();
    const opened = await openWorker(route, { agent, workspaceId, label }, snapshot.herdr_lifetime, allowed, () => true);
    if (!allowed()) return denied();
    return answer({ agent, workspaceId, paneId: opened.to, terminalId: opened.terminal, binding: opened.target?.pin.binding ?? null,
      ...(opened.failure && { reason: opened.failure.reason }) } satisfies WorkerOpened);
  } catch (error) {
    if (error instanceof DelegationRefused) return answer({ error: { code: "task_busy", message: error.message } }, error.status);
    return answer({ error: { code: "outcome_unknown", message: "Check the destination tabs before starting another worker." } }, 502);
  } finally { leave?.(); }
}

/** A background turn can resume by itself. A hook can also show a failure
 * while the terminal is still working. Neither is proof of a reusable worker. */
function workerAtRest(pane: HerdrPane | undefined): boolean {
  return !!pane && isAgentAtRest(pane.agent_status) && !pane.background_wait && !pane.turn_failed;
}

/** Reuse only the selected conversation, in any workspace of this PC. A refusal never falls back to a new worker. */
async function existingWorker(snapshot: SessionSnapshot, pane: HerdrPane | undefined, input: TaskAssignRequest) {
  const { to } = input;
  const target = pane?.agent === input.agent ? await pinTarget(snapshot, to) : null;
  if (!target || target.pin.binding !== input.target) {
    return { failure: { state: "needs_terminal" as const, reason: "task_target_changed" } };
  }
  if (!workerAtRest(pane)) return { failure: { state: "needs_terminal" as const, reason: "task_worker_busy" } };
  return { to, terminal: target.pin.terminal, target };
}

/** Both paths send through the guarded Chat handoff with the caller's own access. */
async function handoff(route: RouteRequest, input: TaskStart | TaskAssignRequest, id: string): Promise<void> {
  const { nativeTasks: tasks, sessions, passiveSnapshot, delegations } = route.ctx.services.core;
  const leave = delegations.admit();
  // the wait for a person can outlast the caller's access: it ends with the grant, as an open stream does
  let granted = true;
  const release = route.permissions.streamLifetime(route.ctx.services.devices)?.(() => { granted = false; });
  const drives = () => granted && stillDrives(route);
  try {
    const lifetime = sessions.captureLifetime();
    const snapshot = await passiveSnapshot();
    const source = snapshot.panes.find(pane => pane.pane_id === input.from);
    if (!source?.terminal_id || !source.workspace_id || !snapshot.herdr_lifetime) {
      tasks.opening(id, { state: "failed", reason: "task_source_missing" });
      return;
    }
    const allowed = () => lifetime() && tasks.isOpening(id) && drives();
    if (!allowed()) throw new NativeTaskError("task_access", "The original launch is no longer allowed.");
    const selected = "target" in input ? snapshot.panes.find(pane => pane.pane_id === input.to) : undefined;
    const workspace = selected?.workspace_id ?? source.workspace_id;
    if (!tasks.workspace(id, source.workspace_id, input.parentId, workspace)) return;
    const opened = "target" in input
      ? await existingWorker(snapshot, selected, input)
      : await openWorker(route, { ...input, workspaceId: source.workspace_id }, snapshot.herdr_lifetime,
        allowed, to => tasks.opening(id, { to }), reason => {
          // a person takes minutes: the wait keeps no other request out
          leave();
          tasks.opening(id, reason ? { waiting: true, reason } : {});
        });
    if (opened.failure) {
      tasks.opening(id, { state: opened.failure.state, reason: drives() ? opened.failure.reason : "task_access" });
      return;
    }
    const { target, to, terminal } = opened;
    const current = await passiveSnapshot();
    const parent = current.panes.find(row => row.terminal_id === source.terminal_id);
    const worker = current.panes.find(row => row.pane_id === to && row.terminal_id === terminal);
    if (allowed() && parent && current.herdr_lifetime === snapshot.herdr_lifetime && target.agent === input.agent
      && worker?.agent === input.agent && parent.workspace_id === source.workspace_id && worker.workspace_id === workspace) {
      // Check again after pinning. Another request may have reserved this worker before its TUI shows activity.
      if (("target" in input && (!workerAtRest(worker) || tasks.awaits(to)))
        || delegations.list(to).some(d => d.to === to && !DELEGATION_ENDED.has(d.state))) {
        tasks.opening(id, { state: "needs_terminal", reason: "task_worker_busy" });
        return;
      }
      const message = input.prompt + "\n\nOvis task " + id + ". Before finishing, use the ovis-workspace skill to report the result with tasks.report. Include relative paths to any artifacts.";
      const made = delegations.delegate({ pane: parent.pane_id, terminal: source.terminal_id, grant: route.permissions.terminalGrant(false) },
        to, message, id, ["native-task", id], { from: agentOf(current, parent.pane_id), to: target.agent, status: worker.agent_status, taskId: id }, target.pin);
      tasks.attach(id, target.pin.binding, made.delegation, message);
      return;
    }
    tasks.opening(id, { state: "needs_terminal", reason: "task_target_unconfirmed" });
  } catch (error) {
    if (!(error instanceof DelegationRefused)) throw error;
    tasks.opening(id, { state: "needs_terminal", reason: `delegation_${error.code}` });
  } finally {
    release?.();
    leave();
  }
}

export async function nativeTaskRoutes(route: RouteRequest): Promise<RouteAnswer> {
  const { pathname, request, url, ctx } = route;
  if (pathname === ARTIFACT_PATH) {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    if (route.readOnly || !(route.permissions.owner || route.bridgeAuthorized) || !stillDrives(route)) return denied();
    const body: unknown = await request.json().catch(() => null);
    if (!isJsonObject(body) || !only(body, ["id", "path"]) || !text(body["id"]) || !text(body["path"])) {
      return badRequest("invalid_task", "Pass the task ID and a published artifact path.");
    }
    if (!stillDrives(route)) return denied();
    try { return answer(ctx.services.core.nativeTasks.artifact(body["id"], body["path"])); }
    catch { return answer({ error: { code: "artifact_missing", message: "This task has no matching upload." } }, 404); }
  }
  if (pathname === WORKER_PATH) return openOnPc(route);
  if (pathname !== TASK_PATH && !pathname.startsWith(TASK_PATH + "/")) return NO_ROUTE;
  const action = pathname.slice(TASK_PATH.length);
  if (!["", "/start", "/assign", "/cancel", "/report"].includes(action)) return NO_ROUTE;
  setRequestRoute(pathname);
  if (route.readOnly || route.bridgeAuthorized || ctx.peer.kind === "channel" || !stillDrives(route)) return denied();
  const { nativeTasks: tasks, delegations, passiveSnapshot } = ctx.services.core;
  try {
    if (action === "") {
      if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
      const id = url.searchParams.get("id");
      const ms = Number(url.searchParams.get("wait_ms") ?? "0");
      if (!Number.isSafeInteger(ms) || ms < 0 || ms > TASK_WAIT_MS || (ms && !id)) return badRequest("invalid_query", "Pass a task ID and a wait of at most 60000 ms.");
      if (id === null) return answer({ tasks: tasks.list() });
      if (!ms) return answer(tasks.get(id));
      ctx.timeout(request, Math.ceil(ms / 1000) + 5);
      const task = await tasks.wait(id, AbortSignal.any([request.signal, AbortSignal.timeout(ms)]));
      return stillDrives(route) ? answer(task) : denied();
    }
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const body: unknown = await request.json().catch(() => null);
    if (!isJsonObject(body)) return badRequest("invalid_task", "Pass a JSON object.");
    if (!stillDrives(route)) return denied();
    if (action === "/start" || action === "/assign") {
      const input = startInput(body, action === "/assign");
      if (!input) return badRequest("invalid_task", action === "/assign" ? "Pass from, agent, key, prompt and a different pane with its verified target."
        : "Pass from, agent, key, prompt and an optional tab label.");
      return answer(tasks.start(route.loginOwner ?? "local", input, id => handoff(route, input, id)), 202);
    }
    const { id, by } = body;
    if (!text(id) || !text(by)) return badRequest("invalid_task", "Pass id and your own pane as by.");
    const task = tasks.get(id);
    if (action === "/cancel") {
      if (!only(body, ["id", "by"]) || by !== task.from) return denied();
      const cancelledBeforeSend = tasks.opening(id, { state: "cancelled" });
      if (!cancelledBeforeSend && task.delegationId && delegations.get(task.delegationId)) {
        const cancelled = await delegations.cancel(task.delegationId, by, false);
        tasks.observe([cancelled]);
      }
      return answer(tasks.get(id));
    }
    const report = reportInput(body);
    if (!report) return badRequest("invalid_report", "Pass an outcome, short summary and optional relative artifact paths.");
    if (by !== task.to) return denied();
    const snapshot = await passiveSnapshot();
    const target = await pinTarget(snapshot, by);
    if (!target || !stillDrives(route)) return denied();
    const pane = snapshot.panes.find(row => row.pane_id === by);
    const first = pane?.agent === "agy" && snapshot.herdr_lifetime && tasks.needsFirstRequest(id, target.pin.binding)
      ? await agyFirstTask(pane, snapshot.herdr_lifetime, target.pin.binding).catch(() => null) : null;
    if (!stillDrives(route)) return denied();
    return answer(tasks.report(id, by, target.pin.binding, report.report, report.uploads, first));
  } catch (error) {
    if (error instanceof NativeTaskError || error instanceof DelegationRefused) {
      return answer({ error: { code: error.code, message: error.message } }, error.status);
    }
    return answer({ error: { code: "task_unavailable", message: "The native task journal is unavailable. Check Terminal before retrying." } }, 503);
  }
}

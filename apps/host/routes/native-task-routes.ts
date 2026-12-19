import { createHash } from "node:crypto";
import {
  ARTIFACT_LIMIT, ARTIFACT_PATH, type WorkerArtifact, TASK_AGENTS, TASK_ARTIFACT_MAX, TASK_PATH, TASK_REPORT_MAX, TASK_WAIT_MS, WORKER_PATH, type WorkerLaunch, type WorkerOpened,
  type TaskAgent, type TaskReport, type TaskStart,
} from "../../../packages/protocol/native-task.ts";
import { firstMessageFault, hasNoControlCharacters } from "../../../packages/protocol/launch-rules.ts";
import { agentOf, DelegationRefused, NativeTaskError, pinTarget } from "../core/index.ts";
import { badRequest, isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { NO_ROUTE, stillDrives, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const only = (body: Record<string, unknown>, keys: string[]) => Object.keys(body).every(key => keys.includes(key));
const taskAgent = (value: unknown): value is TaskAgent => TASK_AGENTS.some(agent => agent === value);
const answer = (body: unknown, status = 200) => jsonResponse(body, status, { "cache-control": "no-store" });
const denied = () => answer({ error: { code: "task_access", message: "Drive this PC directly to use native tasks." } }, 403);

function startInput(body: Record<string, unknown>): TaskStart | null {
  const { from, key, agent, prompt, label } = body;
  if (!only(body, ["from", "key", "agent", "prompt", "label"]) || !text(from) || !text(key) || key.length > 128
    || !taskAgent(agent) || !text(prompt) || prompt.length > 19_000 || firstMessageFault(prompt, agent)
    || (label !== undefined && (!text(label) || label.length > 80 || !hasNoControlCharacters(label)))) return null;
  return { from, key, agent, prompt, label };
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

async function openWorker(route: RouteRequest, input: WorkerLaunch, lifetime: string, allowed: () => boolean, opened: (id: string) => boolean) {
  const { sessions, agents, broadcastAll, passiveSnapshot } = route.ctx.services.core;
  const created = await sessions.create({ workspaceId: input.workspaceId, ...(input.label && { label: input.label }) }, allowed);
  const to = created.pane_id;
  broadcastAll({ type: "session-changed" });
  if (!opened(to) || !allowed()) throw new NativeTaskError("task_interrupted", "Check the new tab.");
  const launched = await agents.launch(to, { kind: input.agent }, undefined, undefined, allowed);
  broadcastAll({ type: "session-changed" });
  if (!launched.agent_started) {
    return { to, terminal: created.terminal_id, failure: { state: "failed" as const, reason: launched.error.code } };
  }
  // Some TUIs report their conversation after the foreground process appears. Never follow
  // a replacement runtime, tab, or another agent that appeared while waiting for this one.
  const deadline = Date.now() + 10_000;
  const terminal = created.terminal_id;
  for (let delay = 100; allowed() && Date.now() < deadline; delay = Math.min(delay * 2, 1000)) {
    const roster = await passiveSnapshot();
    const pane = roster.panes.find(row => row.pane_id === to);
    if (roster.herdr_lifetime !== lifetime || !pane || pane.workspace_id !== input.workspaceId
      || !terminal || terminal !== pane.terminal_id || (pane.agent && pane.agent !== input.agent)) break;
    const target = await pinTarget(roster, to);
    if (!target) { await Bun.sleep(delay); continue; }
    if (target.agent === input.agent && allowed()) return { to, terminal, target };
    break;
  }
  return { to, terminal, failure: { state: "needs_terminal" as const, reason: "task_target_unconfirmed" } };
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

/**
 * Only a new tab, in the requester's workspace. Never forward the prompt as argv, type a shell
 * command, or guess which conversation to use from an old launch or an unbound transcript.
 */
async function launch(route: RouteRequest, input: TaskStart, id: string): Promise<void> {
  const { nativeTasks: tasks, sessions, passiveSnapshot, delegations } = route.ctx.services.core;
  const leave = delegations.admit();
  try {
    const lifetime = sessions.captureLifetime();
    const snapshot = await passiveSnapshot();
    const source = snapshot.panes.find(pane => pane.pane_id === input.from);
    if (!source?.terminal_id || !source.workspace_id || !snapshot.herdr_lifetime) {
      tasks.opening(id, { state: "failed", reason: "task_source_missing" });
      return;
    }
    const allowed = () => lifetime() && tasks.isOpening(id) && stillDrives(route);
    if (!allowed()) throw new NativeTaskError("task_access", "The original launch is no longer allowed.");
    const opened = await openWorker(route, { ...input, workspaceId: source.workspace_id }, snapshot.herdr_lifetime,
      allowed, to => tasks.opening(id, { to }));
    if (opened.failure) {
      tasks.opening(id, { state: opened.failure.state, reason: opened.failure.reason });
      return;
    }
    const { target, to, terminal } = opened;
    const current = await passiveSnapshot();
    const parent = current.panes.find(row => row.terminal_id === source.terminal_id);
    if (allowed() && parent && current.herdr_lifetime === snapshot.herdr_lifetime && target.agent === input.agent
      && current.panes.some(row => row.pane_id === to && row.terminal_id === terminal && row.agent === input.agent)) {
      const message = input.prompt + "\n\nOvis task " + id + ". Before finishing, use the ovis-workspace skill to report the result with tasks.report. Include relative paths to any artifacts.";
      const made = delegations.delegate({ pane: parent.pane_id, terminal: source.terminal_id, grant: route.permissions.terminalGrant(false) },
        to, message, id, ["native-task", id], { from: agentOf(current, parent.pane_id), to: target.agent, status: target.status, taskId: id }, target.pin);
      tasks.attach(id, target.pin.binding, made.delegation);
      return;
    }
    tasks.opening(id, { state: "needs_terminal", reason: "task_target_unconfirmed" });
  } catch (error) {
    if (!(error instanceof DelegationRefused)) throw error;
    tasks.opening(id, { state: "needs_terminal", reason: `delegation_${error.code}` });
  } finally { leave(); }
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
  if (!["", "/start", "/cancel", "/report"].includes(action)) return NO_ROUTE;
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
    if (action === "/start") {
      const input = startInput(body);
      if (!input) return badRequest("invalid_task", "Pass from, agent, key, prompt and an optional tab label.");
      return answer(tasks.start(route.loginOwner ?? "local", input, id => launch(route, input, id)), 202);
    }
    const { id, by } = body;
    if (!text(id) || !text(by)) return badRequest("invalid_task", "Pass id and your own pane as by.");
    const task = tasks.get(id);
    if (action === "/cancel") {
      if (!only(body, ["id", "by"]) || by !== task.from) return denied();
      if (tasks.opening(id, { state: "cancelled" })) return answer(tasks.get(id));
      if (task.delegationId && delegations.get(task.delegationId)) {
        const cancelled = await delegations.cancel(task.delegationId, by, false);
        tasks.observe([cancelled]);
      }
      return answer(tasks.get(id));
    }
    const report = reportInput(body);
    if (!report) return badRequest("invalid_report", "Pass an outcome, short summary and optional relative artifact paths.");
    if (by !== task.to) return denied();
    const target = await pinTarget(await passiveSnapshot(), by);
    if (!target || !stillDrives(route)) return denied();
    return answer(tasks.report(id, by, target.pin.binding, report.report, report.uploads));
  } catch (error) {
    if (error instanceof NativeTaskError || error instanceof DelegationRefused) {
      return answer({ error: { code: error.code, message: error.message } }, error.status);
    }
    return answer({ error: { code: "task_unavailable", message: "The native task journal is unavailable. Check Terminal before retrying." } }, 503);
  }
}

import {
  TASK_AGENTS, TASK_ARTIFACT_MAX, TASK_PATH, TASK_REPORT_MAX, TASK_WAIT_MS,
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

function reportInput(body: Record<string, unknown>): TaskReport | null {
  const { outcome, summary, artifacts = [] } = body;
  if (!only(body, ["id", "by", "outcome", "summary", "artifacts"]) || !text(summary) || summary.length > TASK_REPORT_MAX
    || (outcome !== "completed" && outcome !== "blocked" && outcome !== "failed") || !Array.isArray(artifacts)
    || artifacts.length > TASK_ARTIFACT_MAX || !artifacts.every(path => text(path) && path.length <= 512
      && hasNoControlCharacters(path) && !/^[/\\]|^[A-Za-z]:/.test(path) && !path.split(/[/\\]/).includes(".."))) return null;
  return { outcome, summary, artifacts };
}

/**
 * Only a new tab, in the requester's workspace. Never forward the prompt as argv, type a shell
 * command, or guess which conversation to use from an old launch or an unbound transcript.
 */
async function launch(route: RouteRequest, input: TaskStart, id: string): Promise<void> {
  const { nativeTasks: tasks, sessions, agents, passiveSnapshot, broadcastAll, delegations } = route.ctx.services.core;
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
    const created = await sessions.create({ workspaceId: source.workspace_id, ...(input.label && { label: input.label }) }, allowed);
    const to = created.pane_id;
    broadcastAll({ type: "session-changed" });
    if (!tasks.opening(id, { to }) || !allowed()) throw new NativeTaskError("task_interrupted", "Check the new tab.");
    const launched = await agents.launch(to, { kind: input.agent }, undefined, undefined, allowed);
    broadcastAll({ type: "session-changed" });
    if (!launched.agent_started) {
      tasks.opening(id, { state: "failed", reason: launched.error.code });
      return;
    }
    // Some TUIs report their conversation after the foreground process appears. Never follow
    // a replacement runtime, tab, or another agent that appeared while waiting for this one.
    const deadline = Date.now() + 10_000;
    const terminal = created.terminal_id;
    for (let delay = 100; allowed() && Date.now() < deadline; delay = Math.min(delay * 2, 1000)) {
      const roster = await passiveSnapshot();
      const pane = roster.panes.find(row => row.pane_id === to);
      if (roster.herdr_lifetime !== snapshot.herdr_lifetime || !pane || pane.workspace_id !== source.workspace_id
        || !terminal || terminal !== pane.terminal_id || (pane.agent && pane.agent !== input.agent)) break;
      const target = await pinTarget(roster, to);
      if (!target) { await Bun.sleep(delay); continue; }
      const current = await passiveSnapshot();
      const parent = current.panes.find(row => row.terminal_id === source.terminal_id);
      if (!allowed() || !parent || current.herdr_lifetime !== snapshot.herdr_lifetime || target.agent !== input.agent
        || !current.panes.some(row => row.pane_id === to && row.terminal_id === terminal && row.agent === input.agent)) break;
      const message = input.prompt + "\n\nOvis task " + id + ". Before finishing, use the ovis-workspace skill to report the result with tasks.report. Include relative paths to any artifacts.";
      const made = delegations.delegate({ pane: parent.pane_id, terminal: source.terminal_id, grant: route.permissions.terminalGrant(false) },
        to, message, id, ["native-task", id], { from: agentOf(current, parent.pane_id), to: target.agent, status: target.status }, target.pin);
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
    return answer(tasks.report(id, by, target.pin.binding, report));
  } catch (error) {
    if (error instanceof NativeTaskError || error instanceof DelegationRefused) {
      return answer({ error: { code: error.code, message: error.message } }, error.status);
    }
    return answer({ error: { code: "task_unavailable", message: "The native task journal is unavailable. Check Terminal before retrying." } }, 503);
  }
}

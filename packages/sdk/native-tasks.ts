import { machinePath } from "../protocol/machines.ts";
import { ARTIFACT_PATH, type WorkerArtifact, TASK_AGENTS, TASK_PATH, TASK_WAIT_MS, type NativeTask, type TaskAssign, type TaskAssignRequest, type TaskReport, type TaskStart } from "../protocol/native-task.ts";
import { assertKnownKeys, OvisError } from "./errors.ts";
import { requestJson, sendSessionChange, type OvisTransport } from "./transport.ts";

interface Request { readonly signal?: AbortSignal | undefined }
export interface TasksApi {
  start(input: TaskStart & Request): Promise<NativeTask>;
  assign(input: TaskAssign & Request): Promise<NativeTask>;
  list(options?: Request): Promise<NativeTask[]>;
  read(id: string, options?: Request): Promise<NativeTask>;
  /** A bounded wait for a report, question or terminal state. A timeout returns the latest state. */
  wait(id: string, options?: Request & { readonly waitMs?: number | undefined }): Promise<NativeTask>;
  cancel(id: string, options: Request & { readonly by: string }): Promise<NativeTask>;
  artifact(id: string, path: string, options?: Request): Promise<WorkerArtifact>;
  report(id: string, options: Request & Omit<TaskReport, "artifacts" | "uploads"> & {
    readonly uploads?: readonly WorkerArtifact[] | undefined;
    readonly by: string; readonly artifacts?: readonly string[] | undefined;
  }): Promise<NativeTask>;
}

function required(text: string, field: string): string {
  if (typeof text !== "string" || !text.trim()) throw new OvisError({ kind: "usage", code: "invalid_task", message: `Pass a non-empty ${field}.` });
  return text;
}

export function createTasksApi(transport: OvisTransport, machineId: string): TasksApi {
  const local = () => {
    if (machineId !== "local") throw new OvisError({ kind: "unsupported", code: "task_remote_unsupported", message: "Connect directly to the PC running the delegator." });
  };
  const get = async <T>(suffix: string, signal?: AbortSignal) => {
    local();
    return requestJson<T>(transport, TASK_PATH + suffix, { method: "GET", ...(signal && { signal }) });
  };
  const post = async (action: string, data: unknown, signal?: AbortSignal) => {
    local();
    return sendSessionChange<NativeTask>(transport, TASK_PATH + "/" + action, data, signal);
  };
  const query = (id: string) => "?id=" + encodeURIComponent(required(id, "task id"));
  return {
    async start(options) {
      assertKnownKeys({ ...options }, ["from", "agent", "key", "label", "prompt", "signal"], "tasks.start");
      const { from, agent, key, label, prompt, signal } = options;
      required(from, "source pane"); required(key, "key"); required(prompt, "prompt");
      if (!TASK_AGENTS.includes(agent)) throw new OvisError({ kind: "usage", code: "invalid_task_agent", message: "Choose a native task agent." });
      return post("start", { from, agent, key, label, prompt }, signal);
    },
    async assign(options) {
      local();
      assertKnownKeys({ ...options }, ["from", "agent", "key", "to", "target", "prompt", "signal"], "tasks.assign");
      const { from, agent, key, to, target, prompt, signal } = options;
      required(from, "source pane"); required(to, "worker pane"); required(key, "key"); required(prompt, "prompt");
      if (!TASK_AGENTS.includes(agent)) throw new OvisError({ kind: "usage", code: "invalid_task_agent", message: "Choose a native task agent." });
      if (target?.machineId !== machineId || target.paneId !== to) {
        throw new OvisError({ kind: "conflict", code: "pending_target_changed", message: "Use the selected pane's target from sessions.list on this PC." });
      }
      return post("assign", { from, agent, key, to, target: required(target.binding, "worker binding"), prompt } satisfies TaskAssignRequest, signal);
    },
    async list(options = {}) {
      assertKnownKeys({ ...options }, ["signal"], "tasks.list");
      return (await get<{ tasks: NativeTask[] }>("", options.signal)).tasks;
    },
    async read(id, options = {}) {
      assertKnownKeys({ ...options }, ["signal"], "tasks.read");
      return get<NativeTask>(query(id), options.signal);
    },
    async wait(id, options = {}) {
      assertKnownKeys({ ...options }, ["waitMs", "signal"], "tasks.wait");
      const ms = options.waitMs ?? TASK_WAIT_MS;
      if (!Number.isSafeInteger(ms) || ms < 0 || ms > TASK_WAIT_MS) throw new OvisError({ kind: "usage", code: "invalid_wait", message: "waitMs must be an integer from 0 to 60000." });
      return get<NativeTask>(query(id) + "&wait_ms=" + ms, options.signal);
    },
    async cancel(id, options) {
      assertKnownKeys({ ...options }, ["by", "signal"], "tasks.cancel");
      return post("cancel", { id: required(id, "task id"), by: required(options.by, "delegating pane") }, options.signal);
    },
    async artifact(id, path, options = {}) {
      assertKnownKeys({ ...options }, ["signal"], "tasks.artifact");
      const result = await sendSessionChange<WorkerArtifact>(transport, machinePath(machineId, ARTIFACT_PATH),
        { id: required(id, "task id"), path: required(path, "artifact path") }, options.signal);
      if (result?.path !== path || typeof result.base64 !== "string") {
        throw new OvisError({ kind: "protocol", code: "invalid_artifact", message: "The worker artifact was not confirmed." });
      }
      return result;
    },
    async report(id, options) {
      assertKnownKeys({ ...options }, ["by", "outcome", "summary", "artifacts", "uploads", "signal"], "tasks.report");
      const { by, outcome, summary, artifacts, uploads, signal } = options;
      return post("report", { id: required(id, "task id"), by: required(by, "worker pane"), outcome, summary, artifacts, uploads }, signal);
    },
  };
}

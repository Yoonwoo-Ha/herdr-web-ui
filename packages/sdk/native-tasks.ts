import { machinePath } from "../protocol/machines.ts";
import {
  ARTIFACT_PATH, TASK_AGENTS, TASK_PATH, TASK_WAIT_MS, validBackgroundTask, validTaskParent,
  type BackgroundTaskStart, type NativeTask, type TaskAssign, type TaskAssignRequest, type TaskReport, type TaskStart, type WorkerArtifact,
} from "../protocol/native-task.ts";
import { assertKnownKeys, OvisError } from "./errors.ts";
import { requestJson, sendSessionChange, type OvisTransport } from "./transport.ts";

interface Request { readonly signal?: AbortSignal | undefined }
export interface TasksApi {
  /** Only an explicit FAP backend, surface and permission preset can start a background thread. */
  start(input: (TaskStart | BackgroundTaskStart) & Request): Promise<NativeTask>;
  assign(input: TaskAssign & Request): Promise<NativeTask>;
  list(options?: Request): Promise<NativeTask[]>;
  read(id: string, options?: Request): Promise<NativeTask>;
  /** A bounded wait for a report, question or terminal state. A timeout returns the latest state. */
  wait(id: string, options?: Request & { readonly waitMs?: number | undefined }): Promise<NativeTask>;
  /** A native cancellation releases the worker. A FAP interrupt must opt in and targets the recorded turn. */
  cancel(id: string, options: Request & { readonly by: string; readonly backend?: "native" | "fap" | undefined }): Promise<NativeTask>;
  /** Acknowledge abandonment of an unknown FAP task locally. The worker may continue running. */
  release(id: string, options: Request & { readonly by: string }): Promise<NativeTask>;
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

function checkParent(parentId: string | undefined): void {
  if (!validTaskParent(parentId)) throw new OvisError({ kind: "usage", code: "invalid_task", message: "Pass a parent task UUID." });
}

function nativeBackend(backend: unknown): void {
  if (backend !== undefined && backend !== "native") {
    throw new OvisError({ kind: "usage", code: "invalid_task", message: "Select a supported task backend." });
  }
}

export function createTasksApi(transport: OvisTransport, machineId: string, backgroundMode: "operate" | "read" = "operate"): TasksApi {
  const local = () => {
    if (machineId !== "local") throw new OvisError({ kind: "unsupported", code: "task_remote_unsupported", message: "Connect directly to the PC running the delegator." });
  };
  const backgroundWrite = () => {
    local();
    if (backgroundMode !== "operate") throw new OvisError({ kind: "forbidden", code: "read_only", message: "Background task writes require an operate client." });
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
      if (options.backend === "fap") {
        backgroundWrite();
        const { signal, ...task } = options;
        if (!validBackgroundTask(task)) throw new OvisError({ kind: "usage", code: "invalid_task", message: "Use a listed FAP agent and surface with an explicit permission preset." });
        return post("background", task, signal);
      }
      nativeBackend(options.backend);
      assertKnownKeys({ ...options }, ["from", "agent", "key", "label", "prompt", "signal", "backend", "parentId"], "tasks.start");
      const { from, agent, key, label, prompt, parentId, signal } = options;
      checkParent(parentId);
      required(from, "source pane"); required(key, "key"); required(prompt, "prompt");
      if (!TASK_AGENTS.includes(agent)) throw new OvisError({ kind: "usage", code: "invalid_task_agent", message: "Choose a native task agent." });
      return post("start", { from, agent, key, label, prompt, parentId }, signal);
    },
    async assign(options) {
      local();
      nativeBackend(options.backend);
      assertKnownKeys({ ...options }, ["from", "agent", "key", "to", "target", "prompt", "signal", "parentId", "backend", "borrow"], "tasks.assign");
      const { from, agent, key, to, target, prompt, parentId, signal, borrow } = options;
      if (borrow !== undefined) {
        backgroundWrite();
        if (borrow !== "full-access" || agent === "pi") throw new OvisError({ kind: "usage", code: "invalid_task", message: "Borrowing needs a running Claude, Codex or agy and its native permissions." });
      }
      checkParent(parentId);
      required(from, "source pane"); required(to, "worker pane"); required(key, "key"); required(prompt, "prompt");
      if (!TASK_AGENTS.includes(agent)) throw new OvisError({ kind: "usage", code: "invalid_task_agent", message: "Choose a native task agent." });
      if (target?.machineId !== machineId || target.paneId !== to) {
        throw new OvisError({ kind: "conflict", code: "pending_target_changed", message: "Use the selected pane's target from sessions.list on this PC." });
      }
      return post("assign", { from, agent, key, to, target: required(target.binding, "worker binding"), prompt, parentId, ...(borrow && { borrow }) } satisfies TaskAssignRequest, signal);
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
      assertKnownKeys({ ...options }, ["by", "signal", "backend"], "tasks.cancel");
      const { backend, signal, by } = options;
      if (backend === "fap") backgroundWrite();
      else nativeBackend(backend);
      return post("cancel", { id: required(id, "task id"), by: required(by, "delegating pane"), ...(backend === "fap" && { backend }) }, signal);
    },
    async release(id, options) {
      backgroundWrite();
      assertKnownKeys({ ...options }, ["by", "signal"], "tasks.release");
      return post("release", { id: required(id, "task id"), by: required(options.by, "delegating pane"), backend: "fap" }, options.signal);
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

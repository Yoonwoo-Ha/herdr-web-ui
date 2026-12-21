import { machinePath } from "../protocol/machines.ts";
import { JOB_PATH, JOB_WAIT_MS, validStart, type JobAction, type JobResult, type JobStart, type JobStatus } from "../protocol/machine-jobs.ts";
import { assertKnownKeys, OvisError } from "./errors.ts";
import { sendSessionChange, type OvisTransport } from "./transport.ts";

type Request = { readonly signal?: AbortSignal | undefined };
type Wait = Request & { readonly waitMs?: number | undefined };
export interface JobHandle {
  readonly id: string;
  status(options?: Request): Promise<JobStatus>;
  output(options?: Request): Promise<string | undefined>;
  result(options?: Request): Promise<JobResult>;
  wait(options?: Wait): Promise<JobResult>;
  cancel(options?: Request): Promise<JobResult>;
}

export interface JobsApi {
  start(options: Request & JobStart): Promise<JobStatus>;
  list(options?: Request): Promise<JobStatus[]>;
  get(id: string): JobHandle;
  /** One parallel wait per distinct job. Results follow input order, even if still running. */
  waitAll(ids: readonly string[], options?: Wait): Promise<JobResult[]>;
}

const invalid = (message: string) => new OvisError({ kind: "usage", code: "invalid_job", message });

function checkedId(id: string): string {
  if (typeof id !== "string" || !id.trim()) throw invalid("Pass a job ID on the selected PC.");
  return id;
}

function waitTime(options: Wait): number {
  const waitMs = options.waitMs ?? JOB_WAIT_MS;
  if (!Number.isSafeInteger(waitMs) || waitMs < 0 || waitMs > JOB_WAIT_MS) throw invalid("waitMs must be between 0 and 60000.");
  return waitMs;
}

export function createJobsApi(transport: OvisTransport, machineId: string): JobsApi {
  const post = <T>(action: JobAction, args: object, signal?: AbortSignal) =>
    sendSessionChange<T>(transport, machinePath(machineId, JOB_PATH), { ...args, action }, signal);
  return {
    async start(options) {
      const { signal, ...job } = options;
      if (!validStart(job)) throw invalid("Provide a unique key, argv and the working folder on the selected PC.");
      return post<JobStatus>("start", job, signal);
    },
    async list(options = {}) {
      assertKnownKeys({ ...options }, ["signal"], "jobs.list");
      return (await post<{ jobs: JobStatus[] }>("list", {}, options.signal)).jobs;
    },
    async waitAll(ids, options = {}) {
      assertKnownKeys({ ...options }, ["signal", "waitMs"], "jobs.waitAll");
      if (!Array.isArray(ids) || ids.length > 8) throw invalid("Pass up to eight job IDs.");
      const waitMs = waitTime(options);
      const ordered = Array.from(ids, checkedId);
      const waits = new Map([...new Set(ordered)].map(id =>
        [id, post<JobResult>("wait", { id, waitMs }, options.signal)]));
      return Promise.all(ordered.map(id => waits.get(id)!));
    },
    get(id) {
      checkedId(id);
      const read = async (options: Request = {}) => {
        assertKnownKeys({ ...options }, ["signal"], "jobs.read");
        return post<JobResult>("read", { id }, options.signal);
      };
      return {
        id, result: read,
        async status(options) {
          const { output: _output, truncated: _truncated, ...status } = await read(options);
          return status;
        },
        async output(options) { return (await read(options)).output; },
        async wait(options = {}) {
          assertKnownKeys({ ...options }, ["signal", "waitMs"], "jobs.wait");
          const waitMs = waitTime(options);
          return post<JobResult>("wait", { id, waitMs }, options.signal);
        },
        async cancel(options = {}) {
          assertKnownKeys({ ...options }, ["signal"], "jobs.cancel");
          return post<JobResult>("cancel", { id }, options.signal);
        },
      };
    },
  };
}

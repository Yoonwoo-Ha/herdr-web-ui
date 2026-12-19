import { isAbsolute } from "node:path";
import { EXEC_PATH, validMachineExec, type MachineExecResult } from "../../../packages/protocol/machine-exec.ts";
import { JOB_PATH, JOB_WAIT_MS, validStart } from "../../../packages/protocol/machine-jobs.ts";
import { JobError } from "../core/index.ts";
import { coreConnection, hcMachine } from "../herdr-core/runtime.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { badRequest, isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { NO_ROUTE, stillDrives, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const failure = (code: string, message: string, status: number) => jsonResponse({ error: { code, message } }, status);
const denied = () => failure("owner_only", "Only the owner or a paired driving PC can run commands.", 403);

/** Execute only through the target core. A connection failure after dispatch must never run argv again. */
export async function machineExecRoute(route: RouteRequest): Promise<RouteAnswer> {
  if (route.pathname !== EXEC_PATH && route.pathname !== JOB_PATH) return NO_ROUTE;
  setRequestRoute(route.pathname);
  const { request, permissions, ctx } = route;
  if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
  if (route.readOnly || !(permissions.owner || route.bridgeAuthorized) || !stillDrives(route)) return denied();
  const current = ctx.services.core.sessions.captureLifetime();
  const body: unknown = await request.json().catch(() => null);
  if (route.pathname === JOB_PATH) return jobs(route, body, current);
  if (!validMachineExec(body) || !isAbsolute(body.cwd)) {
    return badRequest("invalid_exec", "Pass an argv array, an absolute cwd on the target PC and optional timeoutSeconds (1 to 60).");
  }
  if (capabilities().spawner !== "core") return failure("exec_unsupported", "This PC needs herdr-core for commands.", 409);
  const timeout = body.timeoutSeconds ?? 30;
  ctx.timeout(request, timeout + 10);
  try {
    const hc = coreConnection();
    if (!(await hc.hello()).methods.includes("machine.exec")) return failure("exec_unsupported", "This core does not offer machine.exec.", 409);
    if (!stillDrives(route)) return denied();
    const result = await hc.call("machine.exec", { argv: [...body.argv], cwd: body.cwd, timeout }, (timeout + 5) * 1000,
      request.signal, () => {
        if (!current() || !stillDrives(route)) throw new Error("Command target or grant changed");
      });
    if (!stillDrives(route)) return denied();
    const decode = (data: string) => Buffer.from(data, "base64").toString("utf8");
    return jsonResponse({
      code: result.code ?? null, signal: result.signal ?? null, stdout: decode(result.stdout), stderr: decode(result.stderr),
      timedOut: result.timed_out, truncated: result.truncated, durationMs: result.ms,
    } satisfies MachineExecResult, 200, { "cache-control": "no-store" });
  } catch {
    return failure("outcome_unknown", "This PC did not confirm the result. Check the machine before retrying.", 502);
  }
}

/** Long waits hold only an HTTP request. Losing a viewer cannot cancel or repeat an accepted launch. */
async function jobs(route: RouteRequest, body: unknown, current: () => boolean): Promise<Response> {
  const { request, ctx } = route;
  const { jobs } = ctx.services.core;
  if (!isJsonObject(body)) return badRequest("invalid_job", "Pass a job operation.");
  const { action, ...args } = body;
  const { id, waitMs = 0 } = args;
  const start = action === "start" && validStart(args) && isAbsolute(args.cwd) ? args : null;
  if (action === "start" ? !start : action === "list" ? Object.keys(args).length !== 0
    : (action !== "read" && action !== "wait" && action !== "cancel") || typeof id !== "string" || !id
    || !Object.keys(args).every(key => key === "id" || (action === "wait" && key === "waitMs"))
    || typeof waitMs !== "number" || !Number.isSafeInteger(waitMs) || waitMs < 0 || waitMs > JOB_WAIT_MS) {
    return badRequest("invalid_job", "Pass a command with a key and absolute directory, or a valid job operation.");
  }
  if (capabilities().spawner !== "core") return failure("exec_unsupported", "This PC needs herdr-core for jobs.", 409);
  const check = () => {
    if (!current()) throw new JobError("job_target_changed", "The runtime changed. Check the job again.");
    if (!stillDrives(route)) throw new JobError("owner_only", "Command access was revoked.", 403);
  };
  try {
    check();
    const hc = coreConnection();
    const hello = await hc.hello();
    if (!["terminal.run", "terminal.get", "terminal.read", "terminal.kill"].every(key => hello.methods.includes(key))) {
      return failure("exec_unsupported", "This core cannot manage background jobs.", 409);
    }
    check();
    const connection = { hc, core: hcMachine()?.id ?? hello.core.id, check };
    ctx.timeout(request, Math.ceil(Number(waitMs) / 1000) + 30);
    const result = start ? await jobs.start(connection, start)
      : action === "list" ? { jobs: jobs.list() }
      : await jobs.read(connection, String(id), Number(waitMs), action === "cancel", request.signal);
    check();
    return jsonResponse(result, 200, { "cache-control": "no-store" });
  } catch (error) {
    if (error instanceof JobError) return failure(error.code, error.message, error.status);
    return failure("outcome_unknown", "Check the job on this PC. Reuse the launch key if the reply was lost.", 502);
  }
}

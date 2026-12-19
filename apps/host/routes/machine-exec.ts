import { isAbsolute } from "node:path";
import { EXEC_PATH, validMachineExec, type MachineExecResult } from "../../../packages/protocol/machine-exec.ts";
import { coreConnection } from "../herdr-core/runtime.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { badRequest, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { NO_ROUTE, stillDrives, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const failure = (code: string, message: string, status: number) => jsonResponse({ error: { code, message } }, status);
const denied = () => failure("owner_only", "Only the owner or a paired driving PC can run commands.", 403);

/** Execute only through the target core. A connection failure after dispatch must never run argv again. */
export async function machineExecRoute(route: RouteRequest): Promise<RouteAnswer> {
  if (route.pathname !== EXEC_PATH) return NO_ROUTE;
  setRequestRoute(EXEC_PATH);
  const { request, permissions, ctx } = route;
  if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
  if (route.readOnly || !(permissions.owner || route.bridgeAuthorized) || !stillDrives(route)) return denied();
  const current = ctx.services.core.sessions.captureLifetime();
  const body: unknown = await request.json().catch(() => null);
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

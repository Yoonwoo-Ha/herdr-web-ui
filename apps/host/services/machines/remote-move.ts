import type { PcMoveOffer, PcMoveStatus } from "../../../../packages/protocol/machines.ts";
import type { MoveUnavailable } from "../../../../packages/protocol/runtime-move.ts";
import { isJsonObject } from "../../platform/http.ts";
import { parseJson, readCapped, REMOTE_LIMITS } from "../../platform/remote-json.ts";

export const PC_UPDATE_REQUIRED = "Update Ovis on that PC first, then move it.";

export function answerCode(body: Uint8Array | null): string | null {
  if (!body || body.byteLength === 0) return null;
  try {
    const answer = parseJson<{ error?: { code?: unknown } }>(body);
    return typeof answer.error?.code === "string" ? answer.error.code : null;
  } catch { return null; }
}

/**
 * Whether a PC's answer to a move route says its Ovis predates moves from another PC: it knows no such
 * route (`not_found`, its answer to every unknown one; a herdr error on a known route is a 404 too). An address
 * PC's 401 or 403 is that PC refusing this server's device, which an update would not change.
 */
export function tooOldToMove(status: number, code: string | null): boolean {
  return status === 404 && code === "not_found";
}

const MOVE_STEPS = new Set(["ending_agents", "building", "starting_agents", "switching"]);
/** the reasons this version knows (packages/protocol/runtime-move.ts MoveUnavailable): any other words of that PC are not carried */
const MOVE_REASONS = new Set<string>(["not_herdr", "no_herdr_core", "runtime_locked", "herdr_app"] satisfies MoveUnavailable[]);
/** What of a PC's move status the roster carries (PcMoveStatus): no reason or agent's words, which name folders. */
function moveSummary(status: Record<string, unknown>): PcMoveStatus | null {
  const { state } = status;
  if (state === "idle" || state === "waiting" || state === "done") return { state };
  if (state === "moving") {
    const { step, done, total } = status;
    if (typeof step !== "string" || !MOVE_STEPS.has(step) || typeof done !== "number" || typeof total !== "number") return null;
    return { state, step: step as Extract<PcMoveStatus, { state: "moving" }>["step"], done, total };
  }
  if (state === "rolled_back" || state === "interrupted") return { state, left: Array.isArray(status.left) ? status.left.length : 0 };
  return null;
}

/**
 * A PC's move badge from its own plan answer: null when it cannot tell (an Ovis without the route, one
 * that does not take this server's credential there, or one with no runtime to switch), undefined when it
 * did not answer now (herdr away, a timeout), so the badge it had stays.
 */
export async function readMoveOffer(endpoint: { url: string; token: string }): Promise<PcMoveOffer | null | undefined> {
  const response = await fetch(`${endpoint.url}/api/runtime/move`, { headers: { authorization: `Bearer ${endpoint.token}` }, redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) {
    const code = answerCode(await readCapped(response, REMOTE_LIMITS.bridgeError).catch(() => null));
    const cannotTell = response.status === 401 || response.status === 403 || response.status === 404 && code === "not_found" || response.status === 409 && code === "runtime_locked";
    return cannotTell ? null : undefined;
  }
  const answer = parseJson<{ available?: unknown; reason?: unknown; install?: unknown; status?: unknown }>(await readCapped(response, REMOTE_LIMITS.proxy));
  if (!isJsonObject(answer) || !isJsonObject(answer.status)) return null;
  const status = moveSummary(answer.status);
  const reason = answer.available === true ? null : answer.reason;
  if (status === null || reason !== null && (typeof reason !== "string" || !MOVE_REASONS.has(reason))) return null;
  return { serving: reason === "not_herdr" ? "herdr-core" : "herdr", offered: answer.available === true || answer.install !== undefined, reason: reason as MoveUnavailable | null, status };
}

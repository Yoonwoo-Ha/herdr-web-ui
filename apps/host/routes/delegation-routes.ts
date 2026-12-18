/**
 * The delegation routes (packages/protocol/delegation.ts): an agent in a pane of this PC hands a task to another pane's
 * agent, reads how it goes, and cancels it; a person sees and cancels them from Chat. The host makes each task whole:
 * it pins the target, sends once, and answers once that send ended. A delegated task restricts no other input to either
 * pane. The dispatcher's gate ran first: a watching device changes nothing here.
 */
import {
  DELEGATE_PATH, DELEGATION_CANCEL_PATH, DELEGATION_WAIT_MAX_MS, DELEGATIONS_PATH, fromSdkCaller,
  type DelegateAccepted, type Delegation,
} from "../../../packages/protocol/delegation.ts";
import { agentOf, DelegationRefused, pinTarget } from "../core/index.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { badRequest, isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const NO_STORE = { "cache-control": "no-store" };
const refused = (error: DelegationRefused): Response =>
  jsonResponse({ error: { code: `delegation_${error.code}`, message: error.message } }, error.status, NO_STORE);
const MESSAGE_BYTES = 64 * 1024;

async function body(request: Pick<Request, "json">): Promise<Record<string, unknown> | null> {
  const value: unknown = await request.json().catch(() => null);
  return isJsonObject(value) ? value : null;
}

const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
/** an agent's or a script's SDK call (it says so itself, kept by a PC's proxy), never a person's page or the relay */
const fromSdk = ({ request, ctx }: RouteRequest): boolean => ctx.peer.kind !== "relay" && fromSdkCaller(request.headers);
/** a request another PC passed on with this PC's credential: its asker's device does not come along */
const throughAnotherPc = ({ bridgeAuthorized, ctx }: RouteRequest): boolean => bridgeAuthorized || ctx.peer.kind === "channel";

/** Whether the caller may still drive this PC now: its device not revoked nor made watch only, the LAN gate not closed. */
function stillDrives({ permissions, ctx }: RouteRequest): boolean {
  const grant = permissions.terminalGrant(false);
  if (grant.readOnly) return false;
  if (grant.deviceId !== undefined && !ctx.services.devices.canDrive(grant.deviceId)) return false;
  return !(grant.open === true && ctx.services.devices.gated);
}

/** `work`, or what is there once the caller stopped waiting (the work goes on). */
async function unlessLeft<T>(work: Promise<T>, signal: AbortSignal, now: () => T): Promise<T> {
  if (signal.aborted) return now();
  const left = Promise.withResolvers<T>();
  const stop = () => left.resolve(now());
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([work, left.promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function delegationRoutes(route: RouteRequest): Promise<RouteAnswer> {
  const { request, url, pathname, ctx } = route;
  const { delegations } = ctx.services.core;

  if (pathname === DELEGATIONS_PATH) {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const paneId = url.searchParams.get("pane_id") ?? undefined;
    const id = url.searchParams.get("id") ?? undefined;
    const since = Number(url.searchParams.get("since") ?? "NaN");
    const wait = Number(url.searchParams.get("wait_ms") ?? "0");
    if (!Number.isSafeInteger(wait) || wait < 0 || wait > DELEGATION_WAIT_MAX_MS) {
      return badRequest("invalid_query", `wait_ms is a whole number of milliseconds, at most ${DELEGATION_WAIT_MAX_MS}`);
    }
    const read = (): Delegation[] => {
      const listed = delegations.list(paneId);
      return id === undefined ? listed : listed.filter((each) => each.id === id);
    };
    let shown = read();
    // a reader that waits for its tasks to change asks again only once they did: no polling here or there
    if (wait > 0 && Number.isFinite(since)) {
      ctx.timeout(request, Math.ceil(wait / 1000) + 5);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(wait)]);
      while (!signal.aborted && shown.every((each) => each.updated_at <= since)) {
        const changed = delegations.changed(signal);
        if (changed === false) break;
        await changed;
        shown = read();
      }
    }
    return jsonResponse({ delegations: shown }, 200, NO_STORE);
  }

  if ((pathname === DELEGATE_PATH || pathname === DELEGATION_CANCEL_PATH) && throughAnotherPc(route)) {
    setRequestRoute(pathname);
    return refused(new DelegationRefused("remote_unsupported", 409));
  }

  if (pathname === DELEGATE_PATH) {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const given = await body(request);
    if (!given) return badRequest("invalid_body", "send a JSON object");
    return delegate(route, given);
  }

  if (pathname === DELEGATION_CANCEL_PATH) {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const given = await body(request);
    if (!given || !text(given["id"])) return badRequest("invalid_cancel", "id is required");
    const by = given["by"];
    // a person's page (or the relay) cancels any task; an agent names its own pane, which must be the delegator's
    const person = !fromSdk(route);
    if (!person && !text(by)) return refused(new DelegationRefused("not_delegator", 403));
    // `by` is what the caller says it is, as the SDK header is: the check keeps honest agents apart, it proves nothing
    let leave: (() => void) | undefined;
    try {
      leave = delegations.admit();
      // the caller's access as it is now, past the body's read: one revoked meanwhile changes nothing
      if (!stillDrives(route)) throw new DelegationRefused("access", 403);
      const id = given["id"];
      const delegation = await unlessLeft<Delegation | undefined>(delegations.cancel(id, person ? undefined : by as string, given["take_back"] === true),
        request.signal, () => delegations.get(id));
      if (!delegation) throw new DelegationRefused("not_found", 404);
      return jsonResponse({ delegation }, 200, NO_STORE);
    } catch (error) {
      return error instanceof DelegationRefused ? refused(error) : errorResponse(error);
    } finally {
      leave?.();
    }
  }
  return NO_ROUTE;
}

/** One request, one task: pinned, recorded and sent here, answered once its send ended. */
async function delegate(route: RouteRequest, given: Record<string, unknown>): Promise<Response> {
  const { request, ctx } = route;
  const { delegations, passiveSnapshot } = ctx.services.core;
  const { from, to, target, message, key } = given;
  if (!text(from) || !text(to) || !text(message) || !text(key) || key.length > 128 || (target !== undefined && !text(target))) {
    return badRequest("invalid_delegation", "from, to, message and key are required");
  }
  if (new TextEncoder().encode(message).byteLength > MESSAGE_BYTES) return badRequest("invalid_delegation", "the task is too long");
  // what the key stands for: the same request under it is answered, never sent again; another is refused
  const asked = ["to", to, target ?? null, message];
  ctx.timeout(request, 90);
  let leave: (() => void) | undefined;
  try {
    // a bounded number of requests read panes at once: one more is refused before it costs any
    leave = delegations.admit();
    const snapshot = await passiveSnapshot();
    const source = snapshot.panes.find((pane) => pane.pane_id === from);
    if (!source?.terminal_id) return jsonResponse({ error: { code: "pane_not_found", message: "The delegating pane must be open on this PC." } }, 404, NO_STORE);
    // the asker's own grant goes with the send: a device revoked before the paste or Enter types nothing
    const asker = { pane: from, terminal: source.terminal_id, grant: route.permissions.terminalGrant(false) };
    // a known key first: its task is answered even when its target has moved since
    const before = delegations.replay(asker, key, asked);
    if (before) return await answer(delegations, before, request.signal);
    if (!snapshot.panes.some((pane) => pane.pane_id === to)) {
      return jsonResponse({ error: { code: "pane_not_found", message: "Both panes must be open on this PC." } }, 404, NO_STORE);
    }
    const pinned = await pinTarget(snapshot, to);
    if (!pinned) throw new DelegationRefused("target_required", 409);
    // a selection the caller made before: a pane that shows another conversation by now is not the one it chose
    if (target !== undefined && target !== pinned.pin.binding) {
      return jsonResponse({ error: { code: "pending_target_changed", message: "That pane shows another conversation now. List the sessions again." } }, 409, NO_STORE);
    }
    // the panes as they are now, past the target's verification: a delegator that closed meanwhile takes nothing along,
    // and one herdr moved is recorded by its new ID. From here to the record nothing else runs
    const roster = await passiveSnapshot();
    const delegator = roster.panes.find((pane) => pane.terminal_id === source.terminal_id);
    if (!delegator) throw new DelegationRefused("closed", 409);
    const targetPane = roster.panes.find((pane) => pane.terminal_id === pinned.pin.terminal);
    if (!stillDrives(route)) throw new DelegationRefused("access", 403);
    const made = delegations.delegate({ ...asker, pane: delegator.pane_id }, targetPane?.pane_id ?? to, message, key, asked,
      { from: agentOf(roster, delegator.pane_id), to: pinned.agent, status: pinned.status }, pinned.pin);
    return await answer(delegations, made, request.signal);
  } catch (error) {
    return error instanceof DelegationRefused ? refused(error) : errorResponse(error);
  } finally {
    leave?.();
  }
}

/** The task once its send ended; a caller that stopped waiting is let go at once (the send goes on, its key keeps it). */
async function answer(delegations: RouteRequest["ctx"]["services"]["core"]["delegations"], made: { delegation: Delegation; sent: Promise<void>; replayed: boolean },
  signal: AbortSignal): Promise<Response> {
  const left = Promise.withResolvers<void>();
  const stop = () => left.resolve();
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (!signal.aborted) await Promise.race([made.sent, left.promise]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
  return jsonResponse({ delegation: delegations.get(made.delegation.id) ?? made.delegation, ...(made.replayed ? { replayed: true as const } : {}) } satisfies DelegateAccepted,
    made.replayed ? 200 : 201, NO_STORE);
}

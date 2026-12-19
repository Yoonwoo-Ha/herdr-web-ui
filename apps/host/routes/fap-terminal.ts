import { FAP_TERMINAL_PATH, FAP_WHOLE_THREAD, HC_REFERENCE_PROVIDER, type FapTerminalResult } from "../../../packages/protocol/fap-terminal.ts";
import { coreConnection, hcMachine, heldCoreEndpoint } from "../herdr-core/runtime.ts";
import { badRequest, isJsonObject, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { capabilities } from "../runtime/capabilities.ts";
import { hostBridge } from "../services/fap/bridge.ts";
import { NO_ROUTE, stillDrives, type RouteAnswer, type RouteRequest } from "./route-request.ts";

const reply = (body: FapTerminalResult) => jsonResponse(body, 200, { "cache-control": "no-store" });
const absent = () => reply({ terminal: null });
const denied = () => jsonResponse({ error: { code: "owner_only", message: "Use the local owner's agent link." } }, 403);

/**
 * Each lookup checks both records afresh. A session ID, terminal name, runner process or
 * stale thread view cannot identify a live pane. Nothing here opens, focuses or attaches it.
 */
export async function fapTerminalRoute(route: RouteRequest): Promise<RouteAnswer> {
  if (route.pathname !== FAP_TERMINAL_PATH) return NO_ROUTE;
  setRequestRoute(FAP_TERMINAL_PATH);
  const { request, ctx, permissions } = route;
  if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
  const { options, bootId, core } = ctx.services;
  if (route.readOnly || !permissions.owner || route.bridgeAuthorized || ctx.peer.kind === "channel"
    || options.fapDisabled || options.localFiles === false || !stillDrives(route)) return denied();
  const current = core.sessions.captureLifetime();
  const body: unknown = await request.json().catch(() => null);
  if (!isJsonObject(body) || Object.keys(body).length !== 3 || typeof body["bootId"] !== "string"
    || typeof body["hostId"] !== "string" || !body["hostId"] || body["hostId"].length > 256
    || typeof body["thread"] !== "string" || !FAP_WHOLE_THREAD.test(body["thread"])) {
    return badRequest("invalid_thread", "Pass the server boot ID, agent host ID and a whole local thread ID.");
  }
  // coreConnection() alone could fall back to a default socket when the server holds none.
  const endpoint = heldCoreEndpoint();
  if (!endpoint || body["bootId"] !== bootId || capabilities().spawner !== "core" || hcMachine() !== null) return absent();
  const { thread, hostId } = body;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
  const allowed = () => !signal.aborted && current() && heldCoreEndpoint() === endpoint && stillDrives(route);
  try {
    if (!allowed()) return absent();
    const result = await hostBridge().callOnHost(hostId, "thread_read", { thread, limit: 1, max_bytes: 1024 }, { signal, allowed });
    if (!allowed() || result.kind !== "ok") return absent();
    const view = result["thread"];
    if (!isJsonObject(view) || view["thread"] !== thread || view["status"] === "archived") return absent();
    return reply(await verifiedTerminal(route, view, thread, signal, allowed));
  } catch {
    return absent();
  }
}

/** A thread reference alone is never enough to show a pane or a page. */
export async function verifiedTerminal(route: RouteRequest, view: Record<string, unknown>, thread: string,
  signal: AbortSignal, allowed: () => boolean): Promise<FapTerminalResult> {
  const { core } = route.ctx.services;
  if (!heldCoreEndpoint() || capabilities().spawner !== "core" || hcMachine() !== null) return { terminal: null };
  const ref = view["terminal_ref"];
  if (!isJsonObject(ref)) {
    // A custom terminal driver can name its only surface "default" before first session creation.
    return view["status"] === "running" && (view["surface"] === "terminal" || view["surface"] === "terminal-interactive"
      || (view["surface"] === "default" && view["session_id"] === undefined))
      ? { terminal: null, starting: true } : { terminal: null };
  }
  const terminalId = ref["terminal_id"];
  const instanceId = ref["instance_id"];
  if (ref["provider"] !== HC_REFERENCE_PROVIDER || (ref["ownership"] !== "owned" && ref["ownership"] !== "borrowed")
    || typeof terminalId !== "string" || !/^t[a-z0-9]{1,64}$/.test(terminalId)
    || typeof instanceId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(instanceId)) return { terminal: null };
  const roster = await core.passiveSnapshot();
  if (!allowed() || !roster.herdr_lifetime) return { terminal: null };
  const matches = roster.panes.filter(pane => pane.terminal_id === terminalId);
  if (matches.length !== 1) return { terminal: null };
  const terminal = await coreConnection().call("terminal.get", { terminal: terminalId }, 3_000, signal);
  if (!allowed() || terminal.state !== "live" || terminal.address !== terminalId
    || terminal.labels["fap.thread"] !== thread || terminal.labels["fap.instance"] !== instanceId) return { terminal: null };
  return { terminal: { paneId: matches[0]!.pane_id, terminalId, instanceId, lifetime: roster.herdr_lifetime } };
}

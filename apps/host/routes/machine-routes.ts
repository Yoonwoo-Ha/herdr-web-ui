import { machineVisibility } from "../services/machines/machine-events.ts";
import { machineReadError, machineRoster } from "../services/machines/machine-profile.ts";
import { connectionData } from "../core/index.ts";
import { bearerMatches, isSecureRequest, unauthorizedJson } from "../services/access/auth.ts";
import { newStreamKey, streamCookie, streamKeys } from "../services/access/devices.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { handleMachineRequest, windowPcOnly } from "./machine-api.ts";
import { personCaller } from "./browser-routes.ts";
import type { MachineRelay } from "../services/machines/machine-relay.ts";
import { badRequest, jsonResponse, setRequestRoute } from "../platform/http.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { FAP_SOCKET_PATH, handleFapSocket } from "./fap-routes.ts";
import { auditConnection } from "../services/access/audit-log.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";
import { paneContext } from "../agents/common/pane-context.ts";
import { handleMachineFileRequest } from "../services/files/machine-files.ts";
import { bridgeIdentity } from "../services/machines/bridge.ts";
import { discoverHerdrSessions } from "../herdr-host/herdr-discovery.ts";
import type { MachineRoster } from "../../../packages/protocol/machines.ts";
import { pcLinks } from "../../../packages/protocol/pc-links.ts";
import { listedDevices } from "../services/access/listed-devices.ts";
import { machinePairingEvents } from "./machine-pairing-events.ts";
import { RECEIPT_RESUME_ID } from "../../../packages/protocol/receipt-resume.ts";
import { visitSurface } from "../services/telemetry-records.ts";
import type { TelemetryIngress } from "../../../packages/protocol/telemetry.ts";

const OTHER_MACHINE_FILES = /^\/api\/(?:fs\/|pane\/(?:files|docs|image)$|workspace\/(?:diff\/|git\/|directories$|pr(?:$|\/)))/;

// the panes' files are on another machine: this disk's would be shown, listed, diffed or written as theirs,
// so what is read there is read there (herdr-core/machine-files.ts), and the rest is refused
async function otherMachineFileResponse(
  request: Request,
  url: URL,
  pathname: string,
  options: RouteRequest["ctx"]["services"]["options"],
): Promise<Response> {
  setRequestRoute(pathname);
  const paneCwd = (paneId: string) => paneContext(paneId).then((context) => context.cwd, () => null);
  try {
    const served = options.machineFiles ? await handleMachineFileRequest(request, url, pathname, options.machineFiles(), paneCwd) : null;
    if (served !== null) return served;
  } catch (error) { return errorResponse(error); }
  return jsonResponse({ error: { code: "unsupported", message: "Diffs, git, edits and searches of another machine of herdr-core are not reachable from Ovis yet" } }, 501);
}

/** Another PC's files, this PC as another server's bridge, its PCs and their links, and the sockets: the terminal's and the agent link's. */
export function pcRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, url, headers, ctx, target, permissions, access, bridgeAuthorized, ownWindow, windowCredential, profileRoster, engineRefusal, pathname } = route;
  const { options, token, bootId, devices, preferences, herdrSidebar, browserSnapshot, seen } = ctx.services;
  const { sidecar, clientSnapshot, machines } = ctx.services.core;
  if (options.localFiles === false && OTHER_MACHINE_FILES.test(pathname)) {
    return otherMachineFileResponse(request, url, pathname, options);
  }

  if (pathname === "/api/bridge") return (async () => {
    setRequestRoute(pathname);
    const discover = url.searchParams.get("discover") === "herdr";
    // discovery is the owner's (a paired driving device, their Tailscale login, this PC) or the bridge token's, on a
    // tokenless installation too; the identity alone stays the bridge token's there
    if (discover && !bridgeAuthorized && !permissions.owner) return jsonResponse({ error: { code: "forbidden", message: "Only the owner can discover this PC's sessions" } }, 403);
    if (token === "" && !bridgeAuthorized && !discover) return unauthorizedJson();
    try {
      const identity = await bridgeIdentity(sidecar);
      return jsonResponse(discover ? { ...identity, found_herdr_sessions: await discoverHerdrSessions() } : identity);
    } catch (error) { return errorResponse(error); }
  })();
  if (profileRoster || pathname === "/api/pc-links") return (async () => {
    setRequestRoute(pathname);
    if (!sameOrigin(request)) return jsonResponse({ error: { code: "invalid_origin", message: "Use PC controls from this app" } }, 403);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const links = pathname === "/api/pc-links";
    if (links && !ownWindow && (access.level !== "full" || !access.device)) return unauthorizedJson("pairing_required");
    let roster: MachineRoster | undefined;
    if (profileRoster) {
      try {
        roster = await machineRoster(url, async () => browserSnapshot(await clientSnapshot()), { bootId, serverId: ctx.services.relay.serverId() }, options.machineEngine ?? "herdr", engineRefusal);
      } catch (error) { return machineReadError(error, options.machineEngine ?? "herdr", engineRefusal); }
      if (!links) return jsonResponse(roster, 200, { "cache-control": "no-store" });
    }
    if (devices.error !== null) return jsonResponse({ error: { code: "device_store_unavailable", message: "Device list unavailable" } }, 503);
    return jsonResponse(pcLinks(roster?.machines ?? machines?.list() ?? [], listedDevices(devices, access, () => ctx.services.relay.connections())), 200, { "cache-control": "no-store" });
  })();
  if (target.kind === "machines") {
    if (!machines) return jsonResponse({ error: { code: "bridge_only", message: "Manage PCs on the connection server" } }, 404);
    if (target.localAlias) {
      if (!sameOrigin(request) || (request.method !== "GET" && request.headers.get("x-herdr-machine") !== "1")) return jsonResponse({ error: { code: "invalid_origin", message: "Use PC controls from this app" } }, 403);
      if (target.localPath === null) return badRequest("invalid_route", "Unknown PC endpoint");
      url.pathname = target.localPath;
      route.pathname = target.localPath;
      if (options.localFiles === false && OTHER_MACHINE_FILES.test(target.localPath)) {
        return otherMachineFileResponse(request, url, target.localPath, options);
      }
      return NO_ROUTE;
    }
    return (async () => {
      ctx.timeout(request, target.timeoutSeconds);
      const { issuedKey, pairings } = eventSubscription(route, pathname === "/api/machines/events");
      const response = await handleMachineRequest(request, machines, {
        target, preferences, herdrSidebar, seen, browserPanels: ctx.services.browserPanels ?? undefined, pairings, relayBudget: ctx.relayBodyBudget,
        readOnly: permissions.readOnly, owner: permissions.owner, ownWindow: windowCredential,
        onRevoke: permissions.streamLifetime(devices), accountOpensAll: devices.opensAll(), source: devices, ovisPort: ctx.port,
        person: personCaller(route, { device: false }),
      });
      response.headers.set("cache-control", "no-store");
      if (issuedKey !== null && response.ok) response.headers.append("set-cookie", streamCookie(issuedKey, isSecureRequest(request)));
      return response;
    })();
  }
  if (target.kind === "socket") return terminalSocket(route, target.id);
  if (pathname === FAP_SOCKET_PATH) {
    setRequestRoute(pathname);
    return handleFapSocket(
      request,
      access,
      (owner, socketReadOnly = false) =>
        ctx.upgrade(request, { headers, data: connectionData({ relay: owner, ...permissions.socketGrant(socketReadOnly) }) }),
      {
        ...(options.fapDisabled !== undefined ? { fapDisabled: options.fapDisabled } : {}),
        ...(options.localFiles !== undefined ? { localFiles: options.localFiles } : {}),
        ...(route.actor === null ? {} : { audit: { log: ctx.services.auditLog, actor: route.actor } }),
      },
    );
  }
  return NO_ROUTE;
}

/** Both transports present the same browser keys and subscribe to the same authorized pairing events. */
function eventSubscription(route: RouteRequest, issue: boolean) {
  const presented = streamKeys(route.request);
  const issuedKey = issue && presented.length === 0 ? newStreamKey() : null;
  const keys = issuedKey === null ? presented : [issuedKey];
  return { issuedKey, pairings: machinePairingEvents(route.ctx, route.access, keys, route.joinViewer) };
}

async function terminalSocket(route: RouteRequest, machineId: string | null): Promise<Response | undefined> {
  const { request, pathname, url, headers, ctx, permissions, access, bridgeAuthorized, windowCredential, loopback, requestIngress } = route;
  const { options, token, preferences, herdrSidebar, browserSnapshot, seen } = ctx.services;
  const { machines } = ctx.services.core;
  const { deviceId, readOnly } = permissions;
  setRequestRoute(pathname);
  if (!sameOrigin(request)) return new Response("invalid origin", { status: 403 });
  const browser = url.searchParams.get("receipt_resume_id");
  const commandBrowser = browser && RECEIPT_RESUME_ID.test(browser) ? browser : undefined;
  if (machineId !== null) {
    if (access.level === "none") return unauthorizedJson(access.reason);
    if (!windowCredential && machines?.ownWindowDrives(machineId)) return windowPcOnly();
    let relay: MachineRelay | undefined;
    try {
      relay = await machines?.openTerminal(machineId, {
        signal: request.signal, readOnly, browserSnapshot, receiptIds: ctx.services.relayReceiptIds,
        principal: permissions.receiptPrincipal(), browser: commandBrowser,
      });
      if (!relay) return jsonResponse({ error: { code: "machine_offline", message: "This PC is disconnected" } }, 503);
      request.signal.throwIfAborted();
      const upgraded = ctx.upgrade(request, { headers, data: connectionData({ relay, ...permissions.terminalGrant(false) }) });
      if (upgraded) return undefined;
      relay.close();
    } catch {
      relay?.close();
      return new Response("remote websocket unavailable", { status: 502 });
    }
    return new Response("websocket upgrade required", { status: 426 });
  }
  // what the daily active message counts of this visit: the page's kind of screen and the way it came in;
  // nothing for another server's bridge, or for a surface no page names (visitSurface)
  const surface = bridgeAuthorized ? false : visitSurface(url.searchParams.get("surface"));
  const observed = surface === false ? undefined : requestIngress(false);
  const ingress: TelemetryIngress | undefined = observed === "direct" ? (loopback ? "local" : "lan") : observed;
  // Reuse the terminal socket for the same authorized event document as /api/machines/events.
  const useMachineEvents = machines && !bridgeAuthorized && process.env["OVIS_MACHINE_EVENTS_WS"] !== "0";
  const events = useMachineEvents ? eventSubscription(route, true) : undefined;
  if (events?.issuedKey) headers.append("set-cookie", streamCookie(events.issuedKey, isSecureRequest(request)));
  const machineEvents = machines && events ? {
    manager: machines, preferences, herdrSidebar, seen, browserPanels: ctx.services.browserPanels ?? undefined, pairings: events.pairings,
    ...machineVisibility(machines, windowCredential),
  } : undefined;
  const managedReceipts = options.bridgeOnly === true && ctx.peer.kind !== "relay" && bearerMatches(request, token);
  const upgraded = ctx.upgrade(request, { headers, data: auditConnection(connectionData({
    ...permissions.terminalGrant(bridgeAuthorized), bridge: bridgeAuthorized, managedReceipts,
    ...(machineEvents === undefined ? {} : { machineEvents }),
    ...(commandBrowser === undefined ? {} : { commandBrowser }),
    ...(ctx.peer.kind === "relay" && ctx.peer.device.id === deviceId && ctx.peer.key ? { provedKey: ctx.peer.key } : {}),
    ...(surface ? { surface } : {}), ...(ingress === undefined ? {} : { ingress }),
  }), ctx.services.auditLog, route.actor) });
  if (upgraded) return undefined;
  return new Response("websocket upgrade required", { status: 426 });
}

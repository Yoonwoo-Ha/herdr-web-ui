import { machineRosterPath, machineRouteRestricted, machineTcpAnswer, machineUnauthorized } from "../services/machines/machine-profile.ts";
import { hostTarget, nonCanonicalPath } from "../services/machines/machine-routing.ts";
import { mutatingMethod, PermissionManager } from "../services/access/permission-manager.ts";
import type { ObservedIngress } from "../../../packages/protocol/protocol.ts";
import type { DeviceMatch, DeviceStore } from "../services/access/devices.ts";
import type { JoinViewer } from "../services/access/join-notices.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { SESSION_PASSIVE_PATH } from "./local-routes.ts";
import type { RouteRequest } from "./route-request.ts";
import type { ServerContext } from "./dispatch.ts";
import { authClient, deviceAuthorizationValue, deviceCookies, isNextApi, presentedToken, presentedTokenHeld, recordPresentedTokenFailure, requiresAuth, unauthorizedJson } from "../services/access/auth.ts";
import { cameThroughProxy, decideAccess, decideMachineAccess, forwardingHeaders, inTailnet, isLoopbackAddress, isServeOwnerRequest, machineForwardingHeaders, observedIngress } from "../services/access/access.ts";
import { tailnetNodeGate } from "../services/access/tailnet-nodes.ts";
import { TAILSCALE_CONTROLS } from "./dispatch-routes.ts";
import { jsonResponse, setRequestRoute } from "../platform/http.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { auditActor } from "../services/access/audit-log.ts";

/** The paired device a request proves to be, by its header or by the first of its cookies under the device's name that is a device's: a browser sends its oldest first, and one that another page planted came later. */
function deviceOf(devices: DeviceStore, request: Request): DeviceMatch | null {
  const header = deviceAuthorizationValue(request);
  for (const token of header === undefined ? deviceCookies(request) : [header]) {
    const device = devices.match(token);
    if (device) return device;
  }
  return null;
}

/** Authenticate the transport first, then check the request against that grant before any handler can run. */
export async function admitRequest(request: Request, headers: Headers, ctx: ServerContext): Promise<RouteRequest | Response> {
  const { options, token, devices, identityOf, serveOnly } = ctx.services;
  const url = new URL(request.url);
  const { pathname } = url;
  const relayPeer = ctx.peer.kind === "relay" ? ctx.peer.device : undefined;
  const target = hostTarget(url);
  // an account-joined device has a paired device's rights while the account lists it with the key it signed in with
  if (ctx.peer.kind === "relay" && devices.isAccountRow(ctx.peer.device.id)) {
    const row = ctx.services.accountRows?.row(ctx.peer.device.id);
    if (!row || row.key !== ctx.peer.key || !devices.canDrive(row.id)) {
      return jsonResponse({ error: { code: "not_listed", message: "This device is not on this PC's account list" } }, 403);
    }
  }
  // answered before the remote action log: a connected PC on an older Ovis asks /api/usage/peer every few minutes
  if (["/api/account/approval", "/api/account/lock", "/api/account/unlock", "/api/usage/peer"].includes(pathname)) {
    return jsonResponse({ error: { code: "not_found", message: `unknown endpoint ${pathname}` } }, 404);
  }
  // the machine profile on TCP: its liveness for every caller; no credential or header of the request is read
  if (options.profile === "machine" && relayPeer === undefined && ctx.ownerSocket !== true) return machineTcpAnswer(request, pathname);
  const ip = relayPeer === undefined ? ctx.requestIP(request) : null;
  const loopback = ip !== null && isLoopbackAddress(ip.address);
  const forwarded = relayPeer === undefined && cameThroughProxy(request.headers);
  const funnel = relayPeer === undefined && request.headers.has("tailscale-funnel-request");
  const tailscaleLogin = relayPeer === undefined ? request.headers.get("tailscale-user-login") : null;
  const forwardedFor = relayPeer === undefined ? request.headers.get("x-forwarded-for") : null;
  const requestHost = request.headers.get("host");
  // the guessing budget of the address that asks (auth.ts): a token presented while it waits is not compared
  // on the LAN listener `via lan-https` puts every peer in one shared budget too (auth.ts sharedKey)
  const client = relayPeer !== undefined ? `relay:${relayPeer.id}` : ctx.lanHttps === true && ip !== null ? `${ip.address} via lan-https` : authClient(ip?.address ?? null, request.headers);
  const presented = relayPeer === undefined ? presentedToken(request, token, client) : null;
  // counted at once, before any await below lets a concurrent guess pass the same check. Every
  // wrong token counts, a paired watch device's too (a right one would upgrade it to drive)
  if (presented === "wrong") recordPresentedTokenFailure(client);
  const tokenMatched = presented === "match";
  let pairedDevice: DeviceMatch | null;
  try {
    // a script's `Authorization: Device` header stands for the cookie a browser holds (#2744)
    // the machine profile reads no device cookie: it lets in no device but through the relay
    pairedDevice = relayPeer ?? (options.profile === "machine" ? null : deviceOf(devices, request));
  } catch (error) {
    // First-cookie confirmation is an authorization write, not best-effort telemetry.
    return errorResponse(error);
  }
  const requestShape = { loopback, forwarded, funnel, tailscaleLogin, forwardedFor, serveOnly };
  const calls = pathname.startsWith("/api/") || isNextApi(pathname);
  const apiPath = pathname === "/ws" || calls;
  const identity = relayPeer === undefined
    ? await identityOf(token === "" && pairedDevice === null && isServeOwnerRequest(requestShape) && apiPath, requestHost,
      // only the shape decideAccess could let in by login: from loopback, one tailnet address, not Funnel
      token === "" && pairedDevice === null && loopback && tailscaleLogin !== null && !funnel && inTailnet(forwardedFor) && apiPath)
    : { owner: null, tagged: false, soleLogin: null, dnsName: null, tailnetIp: null };
  // How this request came, for /api/health and the daily active message: the relay session it arrived on (any of
  // its carriers), else what the request itself proves (observedIngress)
  const requestIngress = (): ObservedIngress => {
    if (relayPeer !== undefined) return "relay";
    return observedIngress({ ...requestShape, ...identity, peerKnown: ip !== null, forwardingHeaders: forwardingHeaders(request.headers) });
  };
  let access = options.profile === "machine" ? decideMachineAccess({ relayPeer, ownerSocket: ctx.ownerSocket === true, host: requestHost, forwarded: machineForwardingHeaders(request.headers) }) : decideAccess({
    relayPeer,
    ...requestShape,
    host: requestHost,
    tokenMatched,
    device: pairedDevice,
    ...identity,
    tokenConfigured: token !== "",
    gated: devices.gated || ctx.lanHttps === true,
  });
  // a node the owner removed gets no Tailscale grant, and a device's own credential over the tailnet names its node on
  // its row (apps/host/services/access/tailnet-nodes.ts). Through Serve (loopback) only the address the local tailscaled wrote counts:
  // one source. A direct connection to a tailnet bind is named by its socket's peer, never by a header it sent
  let tailnetNode: string | null = null;
  if (options.profile !== "machine" && relayPeer === undefined) {
    const peer = ip?.address.replace(/^::ffff:/i, "") ?? null;
    ({ access, node: tailnetNode } = await tailnetNodeGate(access, {
      address: loopback ? (forwarded && !funnel && inTailnet(forwardedFor) ? forwardedFor : null) : inTailnet(peer) ? peer : null,
      owner: identity.owner, nodes: ctx.services.tailnetNodes, rows: devices, whois: ctx.services.whoisNode,
      locked: () => devices.failsClosed,
    }));
  }
  const node = tailnetNode;
  const permissions = new PermissionManager(access, {
    loopback, forwarded,
    untilRefused: node === null ? undefined : (close) => ctx.services.tailnetNodes.onBlocked(node, close),
  });
  const { ownWindow, readOnly, loginOwner } = permissions;
  // who is told of a join that waits to be seen, and may mark it seen (apps/host/services/access/join-notices.ts shownTo)
  const joinViewer: JoinViewer = { ownWindow, since: access.level === "full" && access.device ? devices.addedAt(access.device.id) : undefined };
  // a Tailscale change (serve Ovis on the tailnet, open the app) is asked only from this PC's own window: any other
  // caller, a relayed or account-joined one included, is told so before anything is read or run
  const tailscaleControl = pathname === TAILSCALE_CONTROLS.serve || pathname === TAILSCALE_CONTROLS.open;
  if (tailscaleControl && !ownWindow) {
    setRequestRoute(pathname);
    return jsonResponse({ error: { code: "local_required", message: "Set up Tailscale on this PC's own screen." } }, 403, { "cache-control": "no-store" });
  }
  const authenticated = access.level === "full";

  // on the owner's socket a request naming another host or showing a proxy gets nothing, its health included
  if (options.profile === "machine" && access.level !== "full") return machineUnauthorized(pathname);

  if (requiresAuth(pathname) && !authenticated) {
    setRequestRoute("auth-refusal");
    // a script's Bearer guess is told to wait; a browser's cookie gets the usual 401 and its sign-in form
    if (presented === "held" && pathname !== "/ws" && request.headers.has("authorization")) return presentedTokenHeld(client);
    // this PC's own window is told what it cannot read (the file, the folder), where any other caller hears the general words
    return pathname === "/ws" ? new Response("unauthorized", { status: 401 })
      : unauthorizedJson(access.level === "none" ? access.reason : "token_required", ownWindow ? devices.accountError : null);
  }

  if (options.profile === "machine" && machineRouteRestricted(pathname, request.method)) {
    setRequestRoute("machine-profile-refusal");
    return jsonResponse({ error: { code: "machine_profile", message: "This control is unavailable in the machine profile" } }, 409);
  }
  const profileRoster = options.profile === "machine" && machineRosterPath(pathname);
  const engineRefusal = profileRoster || (options.profile === "machine" && (pathname === "/api/session" || pathname === SESSION_PASSIVE_PATH || pathname === "/ws")) ? await options.machineRefusal?.() : undefined;

  if (calls && mutatingMethod(request.method) && !sameOrigin(request)) {
    setRequestRoute("origin-refusal");
    return jsonResponse({ error: { code: "invalid_origin", message: "Use controls from this app" } }, 403);
  }
  // Apply the same path spelling to every route check, including the machine proxy.
  if (calls && nonCanonicalPath(pathname)) return jsonResponse({ error: { code: "not_found", message: "not found" } }, 404);
  const refusal = permissions.refusal(pathname, request.method, target, {
    funnel, provisional: relayPeer?.provisional === true,
  });
  if (refusal) {
    const { route, code, message } = refusal;
    setRequestRoute(route);
    return jsonResponse({ error: { code, message } }, 403);
  }
  // who the remote action log names for what this request does (apps/host/services/access/audit-log.ts)
  const actor = auditActor({
    access, ownWindow,
    address: ip?.address ?? null, node, headers: request.headers,
  });
  return {
    request, url, pathname, headers, ctx, target, permissions, access, relayPeer,
    loopback, forwarded, funnel, requestHost, client, pairedDevice, tailnetNode: node, requestIngress, ownWindow,
    joinViewer, tailscaleControl, authenticated, profileRoster, engineRefusal, readOnly, loginOwner, actor,
  };
}

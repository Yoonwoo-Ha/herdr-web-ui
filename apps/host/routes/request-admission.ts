import { machineRosterPath, machineRouteRestricted, machineTcpAnswer, machineUnauthorized } from "../services/machines/machine-profile.ts";
import { hostTarget, nonCanonicalPath } from "../services/machines/machine-routing.ts";
import { ARTIFACT_PATH, WORKER_PATH } from "../../../packages/protocol/native-task.ts";
import { DELEGATE_PATH, DELEGATION_CANCEL_PATH, DELEGATIONS_PATH } from "../../../packages/protocol/delegation.ts";
import { mutatingMethod, PermissionManager } from "../services/access/permission-manager.ts";
import type { ObservedIngress } from "../../../packages/protocol/protocol.ts";
import type { DeviceMatch } from "../services/access/devices.ts";
import type { JoinViewer } from "../services/access/join-notices.ts";
import { errorResponse } from "../herdr/worded-errors.ts";
import { windowPcOnly } from "./machine-api.ts";
import { SESSION_PASSIVE_PATH } from "./local-routes.ts";
import type { RouteRequest } from "./route-request.ts";
import type { ServerContext } from "./dispatch.ts";
import { authClient, deviceAuthorizationValue, deviceCookieValue, isAuthenticated, parseCookies, presentedToken, presentedTokenHeld, recordPresentedTokenFailure, requiresAuth, unauthorizedJson, windowSecretMatches } from "../services/access/auth.ts";
import { cameThroughProxy, decideAccess, decideMachineAccess, forwardingHeaders, inTailnet, isLoopbackAddress, isServeOwnerRequest, machineForwardingHeaders, observedIngress } from "../services/access/access.ts";
import { tailnetNodeGate } from "../services/access/tailnet-nodes.ts";
import { TAILSCALE_CONTROLS } from "./dispatch-routes.ts";
import { jsonResponse, setRequestRoute } from "../platform/http.ts";
import { AGENT_MODELS_PATH } from "../../../packages/protocol/agent-models.ts";
import { INSTALL_PATH } from "../panes/agent-catalog-install.ts";
import { RUNTIME_MOVE_ROUTE } from "../services/machines/runtime-move.ts";
import { SESSION_HISTORY_PATH, SESSION_RESUME_PATH } from "./session-history-routes.ts";
import { STOPPED_SESSIONS_PATH } from "../../../packages/protocol/stopped-sessions.ts";
import { sameOrigin } from "../services/access/machine-security.ts";
import { FAP_SOCKET_PATH } from "./fap-routes.ts";
import { auditActor } from "../services/access/audit-log.ts";

/** Authenticate the transport first, then check the request against that grant before any handler can run. */
export async function admitRequest(request: Request, headers: Headers, ctx: ServerContext): Promise<RouteRequest | Response> {
  const { options, token, bridgeToken, devices, identityOf, serveOnly } = ctx.services;
  const { machines } = ctx.services.core;
  const url = new URL(request.url);
  const { pathname } = url;
  const relayPeer = ctx.peer.kind === "relay" ? ctx.peer.device : undefined;
  const channelPeer = ctx.peer.kind === "channel";
  // once this server has a protected channel, the token its registration names opens nothing outside it: the bridge token,
  // and for a bridge this app started (bridgeOnly) its own token too, which is the one that bridge registers
  const offChannel = ctx.services.bridgeChannel && !channelPeer;
  const target = hostTarget(url);
  const windowPcAction = target.kind === "machines" ? target.windowAction : undefined;
  const machineAsked = target.kind === "machines" ? target.id : undefined;
  // an account-joined device has a paired device's rights while the account lists it with the key it signed in with
  if (ctx.peer.kind === "relay" && devices.isAccountRow(ctx.peer.device.id)) {
    const row = ctx.services.accountRows?.row(ctx.peer.device.id);
    if (!row || row.key !== ctx.peer.key || !devices.canDrive(row.id)) {
      return jsonResponse({ error: { code: "not_listed", message: "This device is not on this PC's account list" } }, 403);
    }
  }
  // A relay principal is never the own window.
  if (relayPeer && windowPcAction) {
    setRequestRoute(pathname);
    return windowPcOnly();
  }
  // the account PCs the own window opened are its alone: another device neither drives nor reads them
  if (relayPeer && machineAsked !== undefined && machines?.ownWindowDrives(machineAsked)) {
    setRequestRoute("window-pc-refusal");
    return windowPcOnly();
  }
  if (["/api/account/approval", "/api/account/lock", "/api/account/unlock"].includes(pathname)) {
    return jsonResponse({ error: { code: "not_found", message: `unknown endpoint ${pathname}` } }, 404);
  }
  // the machine profile on TCP: its liveness for every caller; no credential or header of the request is read
  if (options.profile === "machine" && relayPeer === undefined && ctx.ownerSocket !== true) return machineTcpAnswer(request, pathname);
  // an act waiting for this PC's screen is answered there alone (apps/host/account/local-confirm.ts): every caller of a
  // route gets the same refusal, before anything about it is decided
  if (/^\/api\/account\/local-confirm(?:\/|$)/.test(pathname) && ctx.services.localConfirms !== undefined) {
    setRequestRoute("/api/account/local-confirm");
    return jsonResponse({ error: { code: "local_required", message: "Confirm this on this PC's own screen." } }, 403);
  }
  const bridgeAuthorized = options.profile !== "machine" && relayPeer === undefined && ctx.lanHttps !== true && !offChannel && isAuthenticated(request, bridgeToken);
  // the connection server that reaches this one as its PC reads its update status and asks for the
  // update on offer: an Ovis run on this PC by itself is updated through its own updater, never
  // replaced (apps/host/services/machines/machines.ts ownOffer). An install still names the offered revision and the
  // custom header (update-api.ts), and whoever holds the token already drives every pane here. Only those two
  // requests, each by its own method and with no query: the token opens nothing else of these routes (#2054)
  const bridgeUpdatePath = url.search === "" && (pathname === "/api/updates" ? request.method === "GET" : (pathname === "/api/updates/install" || pathname === "/api/updates/cancel") && request.method === "POST");
  // the same server runs the move to herdr-core here for the person on its side (docs/runtime-move.md,
  // "On another PC"); each move route still asks for the app's own header and no query (updateRequestAllowed)
  const bridgeMovePath = RUNTIME_MOVE_ROUTE.test(pathname);
  const bridgePath = pathname === ARTIFACT_PATH || pathname === WORKER_PATH || pathname === "/api/commands/jobs" || pathname === "/api/commands/exec" || pathname === "/api/bridge" || pathname === "/api/session" || pathname === DELEGATIONS_PATH || pathname === DELEGATE_PATH || pathname === DELEGATION_CANCEL_PATH || pathname === SESSION_PASSIVE_PATH || pathname === SESSION_HISTORY_PATH || pathname === SESSION_RESUME_PATH || pathname === STOPPED_SESSIONS_PATH || pathname === "/api/agents" || pathname === "/api/agent-catalog" || pathname === INSTALL_PATH || pathname === "/api/agent/rename" || pathname === "/api/agent/commands" || pathname === "/api/integrations" || ((pathname === "/api/system" || pathname === "/api/relay/usage" || pathname === "/api/usage/shared") && request.method === "GET") || (pathname === "/api/usage/peer" && request.method === "POST") || pathname === "/api/usage/statusline" || pathname === "/api/plugins/actions" || pathname === "/api/plugin/action" || pathname.startsWith("/api/pane/") || pathname.startsWith("/api/workspace/") || pathname.startsWith("/api/worktree/") || pathname.startsWith("/api/tab/") || pathname === "/api/layout/ratio" || pathname.startsWith("/api/fs/") || pathname === "/ws" || bridgeUpdatePath || bridgeMovePath;
  // a channel peer's address is this server's own channel end, never the person's: it is not a local connection
  const ip = relayPeer === undefined && !channelPeer ? ctx.requestIP(request) : null;
  const loopback = ip !== null && isLoopbackAddress(ip.address);
  const forwarded = relayPeer === undefined && cameThroughProxy(request.headers);
  const funnel = relayPeer === undefined && request.headers.has("tailscale-funnel-request");
  const tailscaleLogin = relayPeer === undefined ? request.headers.get("tailscale-user-login") : null;
  const forwardedFor = relayPeer === undefined ? request.headers.get("x-forwarded-for") : null;
  const requestHost = request.headers.get("host");
  // the guessing budget of the address that asks (auth.ts): a token presented while it waits is not compared
  // on the LAN listener `via lan-https` puts every peer in one shared budget too (auth.ts sharedKey)
  const client = relayPeer !== undefined ? `relay:${relayPeer.id}` : channelPeer ? "bridge-channel" : ctx.lanHttps === true && ip !== null ? `${ip.address} via lan-https` : authClient(ip?.address ?? null, request.headers);
  const presented = relayPeer === undefined && !(offChannel && options.bridgeOnly === true) ? presentedToken(request, token, client) : null;
  // counted at once, before any await below lets a concurrent guess pass the same check. Every
  // wrong token counts, a paired watch device's too (a right one would upgrade it to drive);
  // the connection server's own bridge token does not
  if (presented === "wrong" && !bridgeAuthorized) recordPresentedTokenFailure(client);
  const tokenMatched = presented === "match";
  // the channel lets in nobody by where they come from: only its connection server's token
  // the token the channel's registration names alone: the bridge token, or for a bridge this app started (bridgeOnly) its own
  // token, which is the one it registers; never another way in this server has
  if (channelPeer && !(options.bridgeOnly === true ? tokenMatched : bridgeAuthorized)) {
    setRequestRoute("bridge-channel");
    return unauthorizedJson();
  }
  let pairedDevice: DeviceMatch | null;
  try {
    // a script's `Authorization: Device` header stands for the cookie a browser holds (#2744)
    // the machine profile reads no device cookie: it lets in no device but through the relay
    pairedDevice = relayPeer ?? (options.profile === "machine" ? null : devices.match(deviceAuthorizationValue(request) ?? deviceCookieValue(parseCookies(request.headers.get("cookie")))));
  } catch (error) {
    // First-cookie confirmation is an authorization write, not best-effort telemetry.
    return errorResponse(error);
  }
  const requestShape = { loopback, forwarded, funnel, tailscaleLogin, forwardedFor, serveOnly };
  const apiPath = pathname === "/ws" || pathname === FAP_SOCKET_PATH || pathname.startsWith("/api/");
  const identity = relayPeer === undefined
    ? await identityOf(token === "" && pairedDevice === null && isServeOwnerRequest(requestShape) && apiPath, requestHost,
      // only the shape decideAccess could let in by login: from loopback, one tailnet address, not Funnel
      token === "" && pairedDevice === null && loopback && tailscaleLogin !== null && !funnel && inTailnet(forwardedFor) && apiPath)
    : { owner: null, tagged: false, soleLogin: null, dnsName: null, tailnetIp: null };
  // Portal reaches this server over loopback, never the LAN listener: its proof is not a way in there
  const portalProven = relayPeer === undefined && ctx.lanHttps !== true && (options.portal?.vouches(request.headers.get("x-portal-proof") ?? null) ?? false);
  // How this request came, for /api/health and the daily active message: the relay session it arrived on (any of
  // its carriers), Portal, else what the request itself proves (observedIngress). Portal's proof says so even when
  // the token or a paired device signed the request in. A Portal with no sign-in has no proof to send: for
  // /api/health (`portalShape`) a request from this PC in the shape it forwards (X-Forwarded-Proto https) to an
  // address it serves is taken as Portal's, since another program here could send the same and would only
  // mislabel its own answer. That shape is headers, so the counts never take it
  const requestIngress = (portalShape: boolean): ObservedIngress => {
    if (relayPeer !== undefined) return "relay";
    if (portalProven || (portalShape && loopback && request.headers.get("x-forwarded-proto") === "https" && (options.portal?.serves(requestHost) ?? false))) return "portal";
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
    portal: {
      proven: portalProven,
      user: portalProven ? request.headers.get("x-portal-user") : null,
      auth: portalProven ? request.headers.get("x-portal-auth") : null,
      role: portalProven ? options.portal?.roleFor(request.headers.get("x-portal-user"), request.headers.get("x-portal-auth")) ?? "watch" : "watch",
    },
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
    loopback, forwarded, portalRecheckMs: options.portal?.recheckMs,
    untilRefused: node === null ? undefined : (close) => ctx.services.tailnetNodes.onBlocked(node, close),
  });
  const { ownWindow, readOnly, loginOwner } = permissions;
  // the desktop app's own window, by the secret it started this server with: any other program on this PC reaches
  // loopback too, so only this opens, signs for, drives and lists the account PCs that window opened
  const windowCredential = ownWindow && windowSecretMatches(request, ctx.services.windowSecret);
  if (!windowCredential && machineAsked !== undefined && machines?.ownWindowDrives(machineAsked) === true) {
    setRequestRoute("window-pc-refusal");
    return windowPcOnly();
  }
  if (!windowCredential && windowPcAction) {
    setRequestRoute(pathname);
    return windowPcOnly();
  }
  // who is told of a join that waits to be seen, and may mark it seen (apps/host/services/access/join-notices.ts shownTo)
  const joinViewer: JoinViewer = { ownWindow, since: access.level === "full" && access.device ? devices.addedAt(access.device.id) : undefined };
  // a key that waits for this PC's screen: its own window may have the confirm page opened, which decides it with its
  // own same-user check; any other window is told so (the page's port is never sent, R8)
  if (pathname === "/api/account/confirm-page" && ctx.services.openConfirmPage !== undefined) {
    setRequestRoute(pathname);
    const refuse = (code: string, message: string, status: number) => jsonResponse({ error: { code, message } }, status, { "cache-control": "no-store" });
    if (request.method !== "POST") return refuse("method_not_allowed", "use POST", 405);
    if (!ownWindow) return refuse("local_required", "Open the confirm page on this PC's own screen.", 403);
    if (!sameOrigin(request) || request.headers.get("x-herdr-machine") !== "1") return refuse("invalid_origin", "Open it from this app", 403);
    return await ctx.services.openConfirmPage() ? new Response(null, { status: 204, headers: { "cache-control": "no-store" } })
      : refuse("confirm_page_unavailable", "The confirm page could not be opened here. Run ovis confirm on this PC.", 409);
  }
  // a Tailscale change (serve Ovis on the tailnet, open the app) is asked only from this PC's own window: any other
  // caller, a relayed or account-joined one included, is told so before anything is read or run
  const tailscaleControl = pathname === TAILSCALE_CONTROLS.serve || pathname === TAILSCALE_CONTROLS.open;
  if (tailscaleControl && !ownWindow) {
    setRequestRoute(pathname);
    return jsonResponse({ error: { code: "local_required", message: "Set up Tailscale on this PC's own screen." } }, 403, { "cache-control": "no-store" });
  }
  const bridgeModelRead = pathname === AGENT_MODELS_PATH && request.method === "GET";
  const authenticated = access.level === "full" || ((bridgePath || bridgeModelRead) && bridgeAuthorized);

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

  if (pathname.startsWith("/api/") && mutatingMethod(request.method) && !sameOrigin(request)) {
    setRequestRoute("origin-refusal");
    return jsonResponse({ error: { code: "invalid_origin", message: "Use controls from this app" } }, 403);
  }
  // Apply the same path spelling to every route check, including the machine proxy.
  if (pathname.startsWith("/api/") && nonCanonicalPath(pathname)) return jsonResponse({ error: { code: "not_found", message: "not found" } }, 404);
  // a vouched peer PC connects with role "watch" for panes, yet is an authenticated peer PC for POST /api/usage/peer
  // only when the current relay session proved the row's registered key (never an unproved generic digit comparison)
  const vouchedPeerDevice = ctx.peer.kind === "relay" && access.level === "full" && access.device !== undefined && devices.isVouchedPeerPcSession(access.device.id, ctx.peer.key)
    ? access.device
    : null;
  const refusal = permissions.refusal(pathname, request.method, target, {
    bridgeAuthorized, funnel, provisional: relayPeer?.provisional === true, vouchedPeer: vouchedPeerDevice !== null,
  });
  if (refusal) {
    const { route, code, message } = refusal;
    setRequestRoute(route);
    return jsonResponse({ error: { code, message } }, 403);
  }
  // who the remote action log names for what this request does (apps/host/services/access/audit-log.ts)
  const actor = auditActor({
    access, ownWindow, bridge: bridgeAuthorized || channelPeer, vouchedPeer: vouchedPeerDevice !== null,
    address: ip?.address ?? null, node, headers: request.headers,
  });
  return {
    request, url, pathname, headers, ctx, target, permissions, access, relayPeer, bridgeAuthorized, bridgeUpdatePath,
    loopback, forwarded, funnel, requestHost, client, pairedDevice, requestIngress, ownWindow, windowCredential,
    joinViewer, tailscaleControl, authenticated, profileRoster, engineRefusal, readOnly, loginOwner, vouchedPeerDevice, actor,
  };
}

import { machineFailure, machineLayoutReason } from "../services/machines/machine-profile.ts";
import type { createCore, SocketData, StoppedSessions } from "../core/index.ts";
import { isSecureRequest } from "../services/access/auth.ts";
import type { TailnetNodes } from "../services/access/tailnet-nodes.ts";
import type { AgentInstaller } from "../panes/agent-catalog-install.ts";
import type { EventStreamBudget } from "./machine-api.ts";
import type { RelayReceiptIds } from "../services/machines/machine-relay.ts";
import { admitRequest } from "./request-admission.ts";
import { pcRoutes } from "./machine-routes.ts";
import type { ClientConnectionLog } from "./client-connection-log.ts";
import type { RequestLog } from "./request-log.ts";
import type { AuditLog } from "../services/access/audit-log.ts";
import type { OrderSequence } from "../platform/order-sequence.ts";
import { DEFAULT_PORT, type SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { type DeviceMatch, type DeviceStore, newStreamKey, streamCookie, streamKeys } from "../services/access/devices.ts";
import type { PreferenceStore } from "../services/preferences.ts";
import type { SeenStore } from "../services/notify/seen.ts";
import type { TailnetIdentity, TailnetNode } from "../services/access/tailscale.ts";
import { jsonResponse, requestIdContext, setRequestRoute } from "../platform/http.ts";
import { errorResponse, wordHerdrFailures } from "../herdr/worded-errors.ts";
import { requestOrigin, serveStatic, staticSite } from "./static.ts";
import { compressResponse } from "./compress.ts";
import type { ShellAgentLocator } from "../agents/shell-agents.ts";
import type { AgentDetector } from "../panes/agent-catalog-detect.ts";
import type { MoveService } from "../services/machines/runtime-move-service.ts";
import type { BrowserControls } from "../services/browser/browser-control.ts";
import type { BrowserPanels } from "../services/browser/browser-panels.ts";
import type { OpenCodePromptState } from "../agents/opencode/opencode-prompt.ts";
import type { ApprovalHub } from "../approvals/hub.ts";
import type { LocalConfirms } from "../account/local-confirm.ts";
import type { PendingRedemption, PendingRedemptions } from "../account/pending.ts";
import type { KeyProofPairings } from "../account/key-proof.ts";
import type { AccountMailbox } from "../account/mailbox.ts";
import type { AccountMove } from "../account/account-move.ts";
import type { accountRowsFor } from "../account/account-row-source.ts";
import type { RelayService } from "../relay/service.ts";
import type { SystemSampler } from "../services/system-stats.ts";
import type { UsageAccountList } from "../services/usage/usage-account-list.ts";
import type { PeerUsageSync } from "../services/usage/usage-peer.ts";
import type { JoinNotices } from "../services/access/join-notices.ts";
import type { PiSessionReader } from "../agents/pi/pi-session-metadata.ts";
import type { HerdrSidebarConfig } from "../herdr-host/herdr-sidebar.ts";
import type { ServerOptions } from "./server-options.ts";
import type { CLIProxyRoutes } from "./cliproxy-routes.ts";
import type { UsageLoginService } from "../services/usage/usage-login.ts";
import type { UsageService } from "../services/usage/usage.ts";
import { handleVoiceRequest, type VoiceService } from "../services/voice.ts";
import { NO_ROUTE, type RouteAnswer, type RouteRequest } from "./route-request.ts";
import { deviceRoutes } from "./device-routes.ts";
import { runtimeRoutes, updateRoutes } from "./runtime-routes.ts";
import { moveSuggestionRoutes } from "./move-suggestion-routes.ts";
import { serviceRoutes, usageRoutes } from "./service-routes.ts";
import { healthRoutes } from "./health-routes.ts";
import { localRoutes } from "./local-routes.ts";
import { askedRoutes } from "./asked-routes.ts";
import { browserRoutes } from "./browser-routes.ts";
import { delegationRoutes } from "./delegation-routes.ts";
import type { ViewBroker } from "../services/fap/view-broker.ts";
import { workerViewRoute } from "./fap-views.ts";
import { fapTerminalRoute } from "./fap-terminal.ts";
import { machineExecRoute } from "./machine-exec.ts";
import { nativeTaskRoutes } from "./native-task-routes.ts";
import { handlePortalRequest } from "../services/access/portal.ts";
import { handleAccountRequest } from "../account/routes.ts";
import { handleRelayRequest } from "../relay/routes.ts";
import { handleAlertWebhookRequest } from "../services/notify/alert-webhook.ts";
import { handlePushRequest } from "../services/notify/push-requests.ts";

type PortalStartup = { ok: true } | { ok: false; error: unknown };

export interface RequestServices {
  readonly runtimeMove: MoveService | null;
  /** the agents a restart of this PC's runtime stopped; null where the server keeps no record of them */
  readonly stoppedSessions: StoppedSessions | null;
  readonly relay: RelayService;
  readonly relayReceiptIds: RelayReceiptIds;
  /** this server's route table (handleRequest), which a relay session hands each request it does not refuse itself */
  readonly dispatch: typeof handleRequest;
  readonly options: ServerOptions;
  readonly hostname: string;
  readonly token: string;
  readonly bridgeToken: string;
  /**
   * This server answers its connection server through a protected channel (bridge-channel.ts): the token its registration
   * names then opens nothing on any other listener, only through that channel's `channel` peer.
   */
  readonly bridgeChannel: boolean;
  readonly bootId: string;
  readonly devices: DeviceStore;
  /** the desktop app's per-launch secret for its own window (packages/protocol/machines.ts WINDOW_SECRET_ENV); empty when none */
  readonly windowSecret: string;
  /** the joins no window of this PC has seen yet (apps/host/services/access/join-notices.ts) */
  readonly joins: JoinNotices;
  readonly accountMailbox: AccountMailbox;
  readonly accountMove: AccountMove | null;
  readonly accountHolds: { enrolling(): boolean };
  /** the account safety log; null while OVIS_ACCOUNT_OPENS_ALL is off */
  /** Step 2 (S2-27): the wait after a start for rows not paired at this PC; null with the release flag off. */
  /** Step 2 (S2-25): the account-joined rows of this PC's relay identity; null with the release flag off. */
  readonly accountRows: ReturnType<typeof accountRowsFor> | null;
  readonly preferences: PreferenceStore;
  readonly herdrSidebar: HerdrSidebarConfig;
  /** `loginPath`: the request states a Tailscale login, so the PC's own login must be known, not merely cached as unknown */
  readonly identityOf: (grantPath: boolean, host: string | null, loginPath?: boolean) => Promise<TailnetIdentity>;
  readonly serveOnly: boolean;
  /** the tailnet nodes this PC keeps out (apps/host/services/access/tailnet-nodes.ts), and the WhoIs read that names a request's node */
  readonly tailnetNodes: TailnetNodes;
  readonly whoisNode: (address: string) => Promise<TailnetNode | null>;
  readonly portalGuards: () => { tokenSet: boolean; serveOnly: boolean };
  readonly shellAgents: ShellAgentLocator;
  readonly agentDetector: AgentDetector;
  readonly agentOffered: (kind: string, checkProfile?: boolean) => Promise<boolean>;
  readonly agentInstaller: AgentInstaller;
  readonly openCodeState: OpenCodePromptState;
  readonly approvals: ApprovalHub;
  readonly cliProxyRoutes: CLIProxyRoutes;
  readonly usageLogin: UsageLoginService;
  readonly usage: UsageService;
  readonly usageAccounts: UsageAccountList;
  readonly peerUsageSync?: PeerUsageSync;
  readonly systemSampler: SystemSampler | null;
  /** the state folder's fonts/, served to every device that may read this PC (apps/host/services/user-fonts.ts) */
  readonly fontsDir: string;
  readonly voice: VoiceService;
  readonly browserSnapshot: <S extends SessionSnapshot>(snapshot: S) => S;
  readonly core: ReturnType<typeof createCore>;
  readonly seen: SeenStore;
  /** the browser panels kept for this server's PCs; null on a server that manages none */
  readonly browserPanels: BrowserPanels | null;
  /** agents' control of those panels' pages; null where there are no panels */
  readonly browserControls: BrowserControls | null;
  readonly workerViews?: ViewBroker | undefined;
  readonly piReader: PiSessionReader;
  readonly orderSequence: OrderSequence;
  readonly clientConnectionLog: ClientConnectionLog;
  readonly requestLog: RequestLog;
  /** the remote action log (apps/host/services/access/audit-log.ts) */
  readonly auditLog: AuditLog;
  /** acts waiting for this PC's screen (apps/host/account/local-confirm.ts); only with the Step 2 release flag */
  readonly localConfirms?: LocalConfirms | undefined;
  /** releases `ovis recover` made since this start (apps/host/account/recovery.ts); only with the release flag */
  /** devices waiting for this PC's screen to approve their key (apps/host/account/pending.ts); only with the release flag */
  readonly pendingRedemptions?: PendingRedemptions | undefined;
  /** pairings that prove their key and wait for this PC's screen (apps/host/account/key-proof.ts); Linux with the flag only */
  readonly keyProofPairings?: KeyProofPairings | undefined;
  /**
   * Opens this PC's local confirm page in a browser on its own desktop, as `ovis confirm` does, so its port stays in no
   * answer (R8). False when no page listens or there is no desktop to open it on.
   */
  readonly openConfirmPage?: (() => Promise<boolean>) | undefined;
  /** the tailscale CLI /api/access reads and POST /api/access/tailscale/serve runs; unset, the one this PC has */
  readonly tailscaleBinary?: string | null | undefined;
  /** puts a waiting key on this PC's screen */
  readonly askScreenForKey?: ((entry: PendingRedemption) => void) | undefined;
  readonly portalStartupResult: PortalStartup | undefined;
  readonly portalStartup: Promise<PortalStartup>;
}

export interface ServerContext {
  requestIP(request: Request): { address: string } | null;
  timeout(request: Request, seconds: number): void;
  upgrade(request: Request, options: { headers?: Bun.HeadersInit; data: SocketData }): boolean;
  readonly port: number | undefined;
  /** `serverId`: the relay identity the device signed in to, which a `link` must name (docs/account.md). */
  /**
   * `channel`: the request came through this server's protected channel (bridge-channel.ts), to the listener it binds for
   * that alone. It is never a local connection, whatever address it comes from, and only a bearer token admits it.
   */
  readonly peer: { kind: "socket" } | { kind: "channel" } | { kind: "relay"; device: DeviceMatch; sessionId: string; serverId: string; key: string };
  readonly services: RequestServices;
  readonly relayBodyBudget?: EventStreamBudget | undefined;
  /**
   * The request came in on the machine profile's owner socket (`<state folder>/serve.sock`): set by the
   * server for that listener alone, never read from the request. Only there is a local owner of the profile.
   */
  readonly ownerSocket?: boolean;
  /**
   * The request came to the opt-in LAN HTTPS listener (apps/host/services/access/lan-https.ts), from a private IPv4 peer:
   * it gets in only with the token or a paired device, never as an open install, by the bridge token,
   * and its wrong tokens share one budget with every other peer there.
   */
  readonly lanHttps?: boolean;
}

/** the route groups in the order handleRequest asks them */
const ROUTE_GROUPS: readonly ((route: RouteRequest) => RouteAnswer | Promise<RouteAnswer>)[] = [
  pcRoutes, deviceRoutes, updateRoutes, accountRoutes, serviceRoutes, usageRoutes, notifyRoutes, healthRoutes, runtimeRoutes, moveSuggestionRoutes,
  browserRoutes, auditRoutes, delegationRoutes, fapTerminalRoute, workerViewRoute, nativeTaskRoutes, machineExecRoute, localRoutes, askedRoutes,
];

export async function handleRequest(request: Request, ctx: ServerContext): Promise<Response | undefined> {
  const { options, requestLog, portalStartupResult, portalStartup } = ctx.services;
  return requestLog.handle(request, async (headers) => {
    if (options.profile === "machine") wordHerdrFailures(machineFailure, machineLayoutReason);
    const startup = portalStartupResult ?? await portalStartup;
    if (!startup.ok) {
      setRequestRoute("startup");
      return compressResponse(request, errorResponse(startup.error));
    }
    const admitted = await admitRequest(request, headers, ctx);
    if (admitted instanceof Response) return compressResponse(request, admitted);
    // every admitted request another party makes passes here once: the remote action log's one HTTP hook, which writes
    // its line after the answer and never holds it up
    const audited = ctx.services.auditLog.beginRequest(admitted.actor, request, admitted.url);
    let response: Response | undefined;
    try {
      response = await dispatch(admitted);
    } catch (error) {
      response = errorResponse(error);
    }
    void audited?.end(requestIdContext.getStore()?.route ?? "unmatched", response?.status ?? 101);
    return compressResponse(request, response);
  });
}

/** GET /api/audit: where the remote action log is and how it stands, for this PC's own window and CLI alone. */
function auditRoutes(route: RouteRequest): RouteAnswer {
  if (route.pathname !== "/api/audit") return NO_ROUTE;
  setRequestRoute(route.pathname);
  if (route.request.method !== "GET") return jsonResponse({ error: { code: "method_not_allowed", message: "use GET" } }, 405);
  if (!route.ownWindow) return jsonResponse({ error: { code: "local_required", message: "Read the remote action log on this PC: run ovis audit there." } }, 403, { "cache-control": "no-store" });
  return jsonResponse(route.ctx.services.auditLog.status(), 200, { "cache-control": "no-store" });
}

async function dispatch(route: RouteRequest): Promise<Response | undefined> {
  const { ctx, request, pathname, authenticated } = route;
  const { options } = ctx.services;
  // API reads can chain several bounded 10 s Herdr RPCs. Give the handler time to return
  // its JSON result or timeout instead of Bun closing the socket at its default 10 s idle
  // cutoff. Static files keep their default; streaming and long-operation routes override
  // this finite budget below, after access and origin checks have passed. Only a signed-in
  // request gets it: the routes open without sign-in (health, auth, pairing) keep the default,
  // so an unauthenticated client cannot hold idle sockets for a minute.
  if (pathname.startsWith("/api/") && authenticated) ctx.timeout(request, 60);

  // the route groups in the order their routes are tried: the first that answers is the answer. A group whose routes
  // do not match says so at once, so the request reaches its route without waiting a turn; only a group that answers
  // or asks a handler hands back a promise
  for (const routes of ROUTE_GROUPS) {
    const asked = routes(route);
    const answer = asked instanceof Promise ? await asked : asked;
    if (answer !== NO_ROUTE) return answer;
  }

  if (route.pathname.startsWith("/api/")) {
    return jsonResponse({ error: { code: "not_found", message: `unknown endpoint ${route.pathname}` } }, 404);
  }

  // static client - public even when the API is gated, so the login UI can load
  setRequestRoute("static");
  return (options.distDir === undefined ? serveStatic : staticSite(options.distDir))(route.pathname, request.headers.get("accept-encoding"), requestOrigin(request));
}

/** Portal, the account and the relay. */
function accountRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, pathname, ctx, access, ownWindow } = route;
  const { options, portalGuards } = ctx.services;
  if (pathname === "/api/portal" || pathname.startsWith("/api/portal/")) {
    return handlePortalRequest(request, pathname, options.portal, { port: ctx.port ?? DEFAULT_PORT, ...portalGuards() });
  }
  if (pathname.startsWith("/api/account/")) return handleAccountRequest(request, pathname, ctx, access);
  if (pathname === "/api/relay" || pathname.startsWith("/api/relay/")) {
    // the paired device that asks, when one does: a pairing code it starts or is handed goes with it (DeviceStore.revoke)
    return handleRelayRequest(request, pathname, ctx, route.permissions.deviceId ?? null, access.level === "full" && access.via === "local", ownWindow);
  }
  return NO_ROUTE;
}

/** CLIProxy, voice, and where alerts go: a webhook and push. */
function notifyRoutes(route: RouteRequest): RouteAnswer | Promise<RouteAnswer> {
  const { request, pathname, ctx, permissions } = route;
  const { cliProxyRoutes, voice } = ctx.services;
  const { push, alertWebhook } = ctx.services.core;
  if (pathname === "/api/cliproxy" || pathname.startsWith("/api/cliproxy/")) { ctx.timeout(request, 60); return cliProxyRoutes.handle(request); }
  // a long clip can keep a non-streaming provider silent past Bun's 10 s idle limit before the first line
  if (pathname === "/api/voice" || pathname.startsWith("/api/voice/")) { ctx.timeout(request, 180); return handleVoiceRequest(request, pathname, voice); }

  // Settings → Alerts → Also send to: one destination this PC also posts its alerts to (a watching device: none, above)
  if (pathname === "/api/alerts/webhook" || pathname === "/api/alerts/webhook/test") return (async () => {
    try { return (await handleAlertWebhookRequest(request, pathname, alertWebhook, permissions.alertOwner))!; } catch (error) { return errorResponse(error); }
  })();
  if (pathname === "/api/push" || pathname.startsWith("/api/push/")) return (async () => {
    try {
      // the subscription remembers its browser's stream keys, so that browser's own pairing is not
      // pushed to it whoever owns the subscription; a browser without one gets one here
      const presentedKeys = streamKeys(request);
      const issuedKey = presentedKeys.length === 0 && request.method === "POST" && pathname === "/api/push/subscribe" ? newStreamKey() : null;
      const answered = await handlePushRequest(request, pathname, push, permissions.alertOwner, issuedKey === null ? presentedKeys : [issuedKey]);
      if (answered && issuedKey !== null && answered.ok) answered.headers.append("set-cookie", streamCookie(issuedKey, isSecureRequest(request)));
      if (answered) return answered;
    } catch (error) {
      return errorResponse(error);
    }
    return NO_ROUTE;
  })();
  return NO_ROUTE;
}

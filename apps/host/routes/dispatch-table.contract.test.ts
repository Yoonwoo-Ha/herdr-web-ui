/**
 * The route table of handleRequest (dispatch.ts): for each method and path, which handler answers, in which order the
 * handlers before it are asked, what the request log names its route (setRequestRoute), and the status. It pins the
 * dispatcher's own order and first match, so moving its route groups to files of their own can be checked against it.
 *
 * Every handler dispatch.ts hands a request to is replaced for the test: one that answers a path of its own alone
 * answers with status 299, one the dispatcher asks in turn (it answers only the paths it knows) answers nothing, so the
 * next is asked. What a handler does inside is its own tests'. A row's trace lists the handlers asked, with the path
 * each was given, and every idle timeout and upgrade the dispatcher set on the way.
 */
import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "../index.ts";
import { handleRequest, type ServerContext } from "./dispatch.ts";
import * as machineProfile from "../services/machines/machine-profile.ts";
import * as workspaceRoutes from "./workspace-routes.ts";
import * as alertWebhook from "../services/notify/alert-webhook.ts";
import * as paneRoutes from "./pane-routes.ts";
import * as integrationsRoutes from "./integrations-routes.ts";
import * as auth from "../services/access/auth.ts";
import * as deviceRequests from "../services/access/device-requests.ts";
import * as preferencesModule from "../services/preferences.ts";
import * as seenModule from "../services/notify/seen.ts";
import * as tailscale from "../services/access/tailscale.ts";
import * as tailnetNodes from "../services/access/tailnet-nodes.ts";
import * as staticRoutes from "./static.ts";
import * as tasksRoutes from "./tasks-routes.ts";
import * as planRoutes from "./plan-routes.ts";
import * as claudeArtifacts from "../agents/claude/claude-artifacts.ts";
import * as ompBtw from "../agents/omp/omp-btw.ts";
import * as sideQuestion from "../panes/side-question.ts";
import * as paneModel from "../panes/pane-model.ts";
import * as agentsRoutes from "./agents-routes.ts";
import * as agentCatalogRoutes from "./agent-catalog-routes.ts";
import * as fileRoutes from "./file-routes.ts";
import * as machineFiles from "../services/files/machine-files.ts";
import * as backgroundAgent from "../panes/background-agent.ts";
import * as herdrClient from "../herdr/client.ts";
import * as pushModule from "../services/notify/push-requests.ts";
import * as prompt from "../panes/prompt.ts";
import * as updateApi from "../services/updates/update-api.ts";
import * as herdrUpdate from "../services/updates/herdr-update.ts";
import * as portal from "../services/access/portal.ts";
import * as relayRoutes from "../relay/routes.ts";
import * as pendingRoutes from "../account/pending-routes.ts";
import * as accountRoutes from "../account/routes.ts";
import * as telemetry from "../services/telemetry.ts";
import * as usageModule from "../services/usage/usage.ts";
import * as systemStats from "../services/system-stats.ts";
import * as userFonts from "../services/user-fonts.ts";
import * as voiceModule from "../services/voice.ts";
import * as bridge from "../services/machines/bridge.ts";
import * as herdrDiscovery from "../herdr-host/herdr-discovery.ts";
import * as machineApi from "./machine-api.ts";
import * as joinNotices from "../services/access/join-notices.ts";
import * as sessionHistory from "./session-history-routes.ts";
import * as herdrUi from "../herdr-host/herdr-ui.ts";
import * as ghosttyConfig from "../services/ghostty-config.ts";
import * as fapRoutes from "./fap-routes.ts";
import * as pluginRoutes from "./plugin-routes.ts";

/** answers a path of its own alone: the row ends with it */
const ANSWERS = 299;
const answer = () => new Response(null, { status: ANSWERS });

let trace: string[] = [];
let asked = "";
/**
 * A handler's name, with each route path it was handed (a URL by its path) that is not the path the request asked:
 * the one a route rewrote before handing it on.
 */
const called = (name: string, args: readonly unknown[]) => {
  const paths = args.flatMap((arg) => arg instanceof URL ? [arg.pathname] : typeof arg === "string" ? [arg] : [])
    .filter((path) => /^\/?(?:api\/|ws(?:\/|$))/.test(path) && path !== asked);
  trace.push(paths.length === 0 ? name : `${name}(${paths.join(",")})`);
};
/** a handler handed a way to hold the connection open uses it once, so the row shows what that callback sets */
const holdOpen = (args: readonly unknown[]) => {
  for (const arg of args) {
    const hold = arg !== null && typeof arg === "object" ? (arg as { holdOpen?: unknown }).holdOpen : undefined;
    if (typeof hold === "function") hold(7);
  }
};
type Module = Record<string, any>;
function answering(module: Module, name: string, result: () => unknown = answer, label = name) {
  spyOn(module, name).mockImplementation((...args: unknown[]) => { called(label, args); holdOpen(args); return result(); });
}
/**
 * A handler the dispatcher asks in turn answers only the paths it is handed that are its own, as the real ones answer
 * only the paths they know: its sentinel path (SENTINEL), and for two of them a real path too (ANSWERED). A row for that
 * path shows the dispatcher stops at it, and that it handed the handler that path.
 */
const SENTINEL: Record<string, string> = { handlePushRequest: "/api/push/pin-answer", handlePromptRequest: "/api/pane/prompt/pin-answer" };
const sentinel = (label: string) => SENTINEL[label] ?? `/api/pin-answer/${label}`;
const ANSWERED: Record<string, readonly string[]> = { handleAgentsRequest: ["/api/agents"], handlePushRequest: ["/api/push", "/api/push/subscribe"] };
/** every route path a handler is handed, a URL by its path, one without its leading slash included */
const handed = (args: readonly unknown[]) => args.flatMap((arg) => arg instanceof URL ? [arg.pathname] : typeof arg === "string" && /^\/?(?:api\/|ws(?:\/|$))/.test(arg) ? [arg] : []);
function passing(module: Module, name: string, label = name) {
  spyOn(module, name).mockImplementation(async (...args: unknown[]) => {
    called(label, args);
    holdOpen(args);
    const paths = handed(args);
    // only when every path it is handed is that one: a second argument handed another path leaves it unanswered
    const own = [sentinel(label), ...ANSWERED[label] ?? []];
    return paths.length > 0 && own.some((path) => paths.every((handedPath) => handedPath === path)) ? answer() : undefined;
  });
}
function failing(module: Module, name: string, label = name) {
  spyOn(module, name).mockImplementation(async (...args: unknown[]) => { called(label, args); throw new Error("pinned"); });
}

const stateDir = mkdtempSync(join(tmpdir(), "ovis-dispatch-table-"));
const TOKEN = "dispatch-table-token";
let app: ReturnType<typeof createServer>;
let origin = "";

beforeAll(() => {
  app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: TOKEN, tailscaleOwner: null, machines: true, sidecar: false, accountService: { url: "off" } });
  origin = `http://127.0.0.1:${app.port}`;
  for (const [module, name] of [
    [machineApi, "handleMachineRequest"], [auth, "handleAuthRequest"], [pendingRoutes, "handlePendingRequest"],
    [joinNotices, "handleJoinSeen"], [tailnetNodes, "handleTailnetNodeRequest"], [deviceRequests, "handleDeviceRequest"],
    [updateApi, "handleUpdateRequest"], [herdrUpdate, "handleHerdrUpdateRequest"], [portal, "handlePortalRequest"],
    [accountRoutes, "handleAccountRequest"], [relayRoutes, "handleRelayRequest"], [telemetry, "handleTelemetryRequest"],
    [preferencesModule, "handlePreferencesRequest"], [seenModule, "handleSeenRequest"], [systemStats, "handleSystemRequest"],
    [userFonts, "handleUserFontsRequest"], [usageModule, "handleUsageRequest"], [usageModule, "handleSharedUsageRequest"], [usageModule, "handleStatuslineRequest"],
    [voiceModule, "handleVoiceRequest"], [alertWebhook, "handleAlertWebhookRequest"], [backgroundAgent, "handleBackgroundAgentRequest"],
    [sessionHistory, "handleSessionHistoryRequest"], [sessionHistory, "handleSessionResumeRequest"], [staticRoutes, "serveStatic"],
    [machineFiles, "handleMachineFileRequest"],
  ] as const) answering(module, name);
  // the agent link's socket is upgraded through the callback it is handed: the row shows that upgrade, taken or not
  spyOn(fapRoutes, "handleFapSocket").mockImplementation(((_request: Request, _access: unknown, upgrade: (owner: unknown) => boolean) => {
    called("handleFapSocket", []);
    return upgrade({}) ? undefined : answer();
  }) as never);
  answering(bridge, "bridgeIdentity", async () => ({ pinned: true }));
  answering(herdrDiscovery, "discoverHerdrSessions", async () => []);
  answering(tailscale, "remoteAccess", async () => ({ pinned: true }));
  answering(herdrUi, "readHerdrUi", () => ({ pinned: true }));
  answering(ghosttyConfig, "readGhosttyConfig", () => ({ pinned: true }));
  answering(machineProfile, "machineRoster", async () => ({ machines: [] }));
  answering(tailscale, "openTailscaleApp", () => ({ ok: false, code: "tailscale_app_missing" }));
  failing(tailscale, "serveTailscale");
  failing(herdrClient, "ping");
  // the stand-ins that fail are answered as an internal error, which errorResponse logs: the row's status says it
  spyOn(console, "error").mockImplementation(() => {});
  for (const [module, name] of [
    [pushModule, "handlePushRequest"], [agentsRoutes, "handleAgentsRequest"], [agentCatalogRoutes, "handleAgentCatalogRequest"],
    [integrationsRoutes, "handleIntegrationsRequest"], [fileRoutes, "handleFileRequest"], [workspaceRoutes, "handleWorkspaceRequest"],
    [pluginRoutes, "handlePluginRequest"], [paneRoutes, "handlePaneRequest"], [tasksRoutes, "handleTasksRequest"],
    [planRoutes, "handlePlanRequest"], [claudeArtifacts, "handleArtifactsRequest"], [ompBtw, "handleBtwRequest"],
    [sideQuestion, "handleSideQuestionRequest"], [paneModel, "handlePaneModelRequest"], [prompt, "handlePromptRequest"],
  ] as const) passing(module, name);
  const { services } = app.context;
  for (const [service, label, name] of [
    [services.clientConnectionLog, "clientConnectionLog", "handle"], [services.usageAccounts, "usageAccounts", "handle"],
    [services.usageLogin, "usageLogin", "handle"], [services.usageLogin, "usageLogin", "handlePrompt"], [services.cliProxyRoutes, "cliProxyRoutes", "handle"],
  ] as const) answering(service as unknown as Module, name, answer, `${label}.${name}`);
  passing(services.agentInstaller as unknown as Module, "handle", "agentInstaller.handle");
  failing(services.core as unknown as Module, "clientSnapshot", "core.clientSnapshot");
  failing(services.core as unknown as Module, "passiveSnapshot", "core.passiveSnapshot");
});

afterAll(async () => {
  mock.restore();
  try { await app?.stop(); } finally { rmSync(stateDir, { recursive: true, force: true }); }
});

/**
 * owner: this PC's own loopback with the access token. anon: a LAN address with no credential. bridge: another Ovis
 * server with its bridge token. foreign: the owner, from a page of another origin. upgraded: the owner, whose socket
 * upgrade is taken. remote-files: the owner of a server whose panes' files are on another machine. pending: the owner,
 * with key approvals waiting for this PC's screen. machine: the machine profile's owner socket.
 */
type Caller = "owner" | "anon" | "bridge" | "foreign" | "upgraded" | "remote-files" | "pending" | "machine";
async function row(caller: Caller, method: string, path: string): Promise<string> {
  trace = [];
  asked = new URL(path, origin).pathname;
  const { services } = app.context;
  const context: ServerContext = {
    ...app.context,
    requestIP: () => ({ address: caller === "anon" ? "192.168.1.20" : "127.0.0.1" }),
    timeout: (_request, seconds) => { trace.push(`timeout(${seconds})`); },
    upgrade: () => { trace.push("upgrade"); return caller === "upgraded"; },
    ...(caller === "machine" ? { ownerSocket: true } : {}),
    services: {
      ...services,
      ...(caller === "remote-files" ? { options: { ...services.options, localFiles: false, machineFiles: () => ({}) as never } } : {}),
      ...(caller === "machine" ? { options: { ...services.options, profile: "machine" as const, machineEngine: "herdr", machineRefusal: () => null } } : {}),
      ...(caller === "pending" ? { pendingRedemptions: {} as never } : {}),
    },
  };
  // the owner's socket of the machine profile lets in only a request whose Host is exactly localhost
  const host = caller === "machine" ? "localhost" : new URL(origin).host;
  const credential: Record<string, string> = caller === "anon" || caller === "machine" ? {} : { authorization: `Bearer ${caller === "bridge" ? services.bridgeToken : TOKEN}` };
  // the machine profile's owner reads as a browser's same-origin GET does, with no Origin
  const pageOrigin: Record<string, string> = caller === "machine" ? {} : { origin: caller === "foreign" ? "https://elsewhere.example" : origin };
  const headers: Record<string, string> = { host, ...pageOrigin, "x-herdr-machine": "1", "content-type": "application/json", ...credential };
  const response = await handleRequest(new Request(`${origin}${path}`, { method, headers, ...(method === "GET" || method === "HEAD" ? {} : { body: "{}" }) }), context);
  const lines = readFileSync(join(stateDir, "http-requests.jsonl"), "utf8").trim().split("\n");
  const logged = JSON.parse(lines[lines.length - 1]!) as { route: string; status: number };
  return `${caller} ${method} ${path} => ${response?.status ?? "upgrade"} ${logged.route}${trace.length === 0 ? "" : ` ${trace.join(" ")}`}`;
}

const REQUESTS: readonly (readonly [Caller, string, string])[] = [
  // refused or answered before any route
  ["owner", "GET", "/api/account/approval"],
  ["anon", "GET", "/api/session"],
  ["anon", "GET", "/ws"],
  ["anon", "GET", "/api/health"],
  ["anon", "GET", "/api/auth"],
  ["anon", "POST", "/api/devices/pair"],
  ["anon", "GET", "/"],
  ["owner", "GET", "/api/access/tailscale/serve"],
  ["owner", "POST", "/api/access/tailscale/open"],
  ["owner", "GET", "/api//session"],
  // this PC and the PCs it reaches
  ["owner", "GET", "/api/bridge"],
  ["owner", "GET", "/api/bridge?discover=herdr"],
  ["owner", "GET", "/api/pc-links"],
  ["owner", "POST", "/api/pc-links"],
  ["owner", "GET", "/api/machines"],
  ["owner", "GET", "/api/machines/events"],
  ["owner", "POST", "/api/machines/relay/account/pair"],
  ["owner", "POST", "/api/machines/m1/runtime/move/install"],
  ["owner", "POST", "/api/machines/m1/workspace/create"],
  ["owner", "GET", "/api/machines/local/session"],
  ["owner", "GET", "/api/machines/local/pane/snapshot"],
  ["owner", "GET", "/api/machines/local/agents"],
  ["owner", "GET", "/api/machines/local/unknown"],
  ["owner", "GET", "/ws"],
  ["owner", "GET", "/ws?machine_id=m1"],
  ["owner", "GET", "/ws/fap"],
  // sign-in, devices, updates, Portal, the account and the relay
  ["owner", "GET", "/api/auth"],
  ["owner", "DELETE", "/api/auth"],
  ["owner", "GET", "/api/devices/pending"],
  ["owner", "GET", "/api/devices/joins/seen"],
  ["owner", "GET", "/api/devices/tailnet-nodes"],
  ["owner", "GET", "/api/devices"],
  ["owner", "POST", "/api/devices/pair"],
  ["owner", "GET", "/api/updates"],
  ["owner", "POST", "/api/updates/install"],
  ["owner", "POST", "/api/herdr/update"],
  ["owner", "GET", "/api/portal"],
  ["owner", "GET", "/api/portal/status"],
  ["owner", "GET", "/api/account/status"],
  ["owner", "POST", "/api/account/ssh-add"],
  ["owner", "GET", "/api/relay"],
  ["owner", "GET", "/api/relay/pairings"],
  // the PC's own services
  ["owner", "POST", "/api/connection-diagnostics"],
  ["owner", "POST", "/api/telemetry"],
  ["owner", "GET", "/api/preferences"],
  ["owner", "GET", "/api/seen"],
  ["owner", "GET", "/api/system"],
  ["owner", "GET", "/api/fonts"],
  ["owner", "GET", "/api/fonts/a.woff2"],
  ["owner", "GET", "/api/usage"],
  ["owner", "GET", "/api/usage/shared"],
  ["owner", "GET", "/api/usage/peer"],
  ["owner", "POST", "/api/usage/peer"],
  ["owner", "GET", "/api/usage/accounts"],
  ["owner", "POST", "/api/usage/statusline"],
  ["owner", "POST", "/api/usage/login"],
  ["owner", "POST", "/api/usage/login/prompt"],
  ["owner", "POST", "/api/usage/login/code"],
  ["owner", "POST", "/api/usage/login/cancel"],
  ["owner", "GET", "/api/cliproxy"],
  ["owner", "GET", "/api/cliproxy/status"],
  ["owner", "GET", "/api/voice"],
  ["owner", "POST", "/api/voice/transcribe"],
  ["owner", "GET", "/api/alerts/webhook"],
  ["owner", "POST", "/api/alerts/webhook/test"],
  ["owner", "GET", "/api/push"],
  ["owner", "POST", "/api/push/subscribe"],
  ["owner", "GET", "/api/health"],
  ["owner", "GET", "/api/health?scope=bridge"],
  // the runtime and its move
  ["owner", "GET", "/api/runtime"],
  ["owner", "POST", "/api/runtime"],
  ["owner", "GET", "/api/runtime/move/install"],
  ["owner", "POST", "/api/runtime/move/stop"],
  ["owner", "POST", "/api/runtime/move/stop-all"],
  ["owner", "GET", "/api/runtime/move"],
  ["owner", "GET", "/api/browser-panels"],
  ["owner", "GET", "/api/browser-panels/bp_0123456789abcdef"],
  ["owner", "PUT", "/api/browser-panels"],
  ["foreign", "POST", "/api/browser-panels"],
  ["owner", "GET", "/api/herdr-ui"],
  ["owner", "POST", "/api/herdr-ui"],
  ["owner", "GET", "/api/ghostty-config"],
  ["owner", "POST", "/api/ghostty-config"],
  ["owner", "GET", "/api/access"],
  ["owner", "GET", "/api/session"],
  ["owner", "GET", "/api/session?passive=1"],
  // the handlers asked in turn, then the last word
  ["owner", "GET", "/api/agents"],
  ["owner", "POST", "/api/pane/prompt"],
  ["owner", "GET", "/api/pane/background-agent"],
  ["owner", "GET", "/api/sessions/history"],
  ["owner", "POST", "/api/sessions/resume"],
  ["owner", "GET", "/api/agents/models"],
  ["owner", "GET", "/api/agents/models?agent="],
  ["owner", "GET", "/api/nothing-here"],
  ["owner", "GET", "/"],
  ["owner", "GET", "/assets/app.js"],
  // each handler asked in turn, at the one path it answers: the dispatcher stops there
  ["owner", "GET", "/api/pin-answer/handleAgentsRequest"],
  ["owner", "GET", "/api/pin-answer/agentInstaller.handle"],
  ["owner", "GET", "/api/pin-answer/handleAgentCatalogRequest"],
  ["owner", "GET", "/api/pin-answer/handleIntegrationsRequest"],
  ["owner", "GET", "/api/pin-answer/handleFileRequest"],
  ["owner", "GET", "/api/pin-answer/handleWorkspaceRequest"],
  ["owner", "GET", "/api/pin-answer/handlePluginRequest"],
  ["owner", "GET", "/api/pin-answer/handlePaneRequest"],
  ["owner", "GET", "/api/pin-answer/handleTasksRequest"],
  ["owner", "GET", "/api/pin-answer/handlePlanRequest"],
  ["owner", "GET", "/api/pin-answer/handleArtifactsRequest"],
  ["owner", "GET", "/api/pin-answer/handleBtwRequest"],
  ["owner", "GET", "/api/pin-answer/handleSideQuestionRequest"],
  ["owner", "GET", "/api/pin-answer/handlePaneModelRequest"],
  ["owner", "POST", "/api/push/pin-answer"],
  ["owner", "POST", "/api/pane/prompt/pin-answer"],
  // other callers and server shapes
  ["foreign", "POST", "/api/preferences"],
  ["foreign", "GET", "/api/preferences"],
  ["owner", "POST", "/api/runtime/move/install"],
  ["bridge", "GET", "/api/bridge"],
  ["bridge", "GET", "/api/session"],
  ["bridge", "GET", "/api/health?scope=bridge"],
  ["bridge", "GET", "/api/updates"],
  ["bridge", "POST", "/api/updates/install"],
  ["bridge", "POST", "/api/runtime/move/install"],
  ["bridge", "GET", "/api/preferences"],
  ["bridge", "GET", "/ws"],
  ["upgraded", "GET", "/ws"],
  ["upgraded", "GET", "/ws/fap"],
  ["remote-files", "GET", "/api/fs/file"],
  ["remote-files", "GET", "/api/workspace/diff/x"],
  ["remote-files", "GET", "/api/pane/files"],
  ["remote-files", "GET", "/api/machines/local/workspace/diff/x"],
  ["remote-files", "GET", "/api/machines/local/pane/files"],
  ["remote-files", "GET", "/api/machines/local/session"],
  ["remote-files", "GET", "/api/session"],
  ["pending", "GET", "/api/devices/pending"],
  ["pending", "POST", "/api/devices/pending/abc"],
  ["machine", "GET", "/api/health"],
  ["machine", "GET", "/api/machines"],
  ["machine", "GET", "/api/pc-links"],
  ["machine", "GET", "/api/session"],
  ["machine", "GET", "/ws"],
  ["machine", "POST", "/api/updates/install"],
];

/** the handlers the dispatcher asks in turn, each answering only the paths it knows, up to the tasks */
const ASKED = "handleAgentsRequest agentInstaller.handle handleAgentCatalogRequest handleIntegrationsRequest handleFileRequest handleWorkspaceRequest handlePluginRequest handlePaneRequest handleTasksRequest";
/** and the next ones it asks; timeout(7) is the side question's stand-in using the hold-open callback it is handed */
const ASKED_AFTER_TASKS = "handlePlanRequest handleArtifactsRequest handleBtwRequest handleSideQuestionRequest timeout(7)";

const EXPECTED: readonly string[] = [
  "owner GET /api/account/approval => 404 unmatched",
  "anon GET /api/session => 401 auth-refusal",
  "anon GET /ws => 401 auth-refusal",
  "anon GET /api/health => 500 /api/health ping",
  "anon GET /api/auth => 299 /api/auth handleAuthRequest",
  "anon POST /api/devices/pair => 299 unmatched handleDeviceRequest",
  `anon GET / => 299 static ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest serveStatic`,
  "owner GET /api/access/tailscale/serve => 405 /api/access/tailscale/serve timeout(60)",
  "owner POST /api/access/tailscale/open => 409 /api/access/tailscale/open timeout(60) openTailscaleApp",
  "owner GET /api//session => 404 unmatched",
  "owner GET /api/bridge => 200 /api/bridge timeout(60) bridgeIdentity",
  "owner GET /api/bridge?discover=herdr => 200 /api/bridge timeout(60) bridgeIdentity discoverHerdrSessions",
  "owner GET /api/pc-links => 200 /api/pc-links timeout(60)",
  "owner POST /api/pc-links => 400 /api/pc-links timeout(60)",
  "owner GET /api/machines => 299 unmatched timeout(60) timeout(80) handleMachineRequest",
  "owner GET /api/machines/events => 299 unmatched timeout(60) timeout(0) handleMachineRequest",
  "owner POST /api/machines/relay/account/pair => 299 unmatched timeout(60) timeout(180) handleMachineRequest",
  "owner POST /api/machines/m1/runtime/move/install => 299 unmatched timeout(60) timeout(210) handleMachineRequest",
  "owner POST /api/machines/m1/workspace/create => 299 unmatched timeout(60) timeout(80) handleMachineRequest",
  "owner GET /api/machines/local/session => 500 /api/session timeout(60) core.clientSnapshot",
  "owner GET /api/machines/local/pane/snapshot => 404 unmatched timeout(60) handleAgentsRequest(/api/pane/snapshot) agentInstaller.handle(/api/pane/snapshot) handleAgentCatalogRequest(/api/pane/snapshot) handleIntegrationsRequest(/api/pane/snapshot) handleFileRequest(/api/pane/snapshot,/api/pane/snapshot) handleWorkspaceRequest(/api/pane/snapshot,/api/pane/snapshot) handlePluginRequest(/api/pane/snapshot,/api/pane/snapshot) handlePaneRequest(/api/pane/snapshot,/api/pane/snapshot) handleTasksRequest(/api/pane/snapshot,/api/pane/snapshot) handlePlanRequest(/api/pane/snapshot,/api/pane/snapshot) handleArtifactsRequest(/api/pane/snapshot,/api/pane/snapshot) handleBtwRequest(/api/pane/snapshot,/api/pane/snapshot) handleSideQuestionRequest(/api/pane/snapshot) timeout(7) handlePaneModelRequest(/api/pane/snapshot,/api/pane/snapshot)",
  "owner GET /api/machines/local/agents => 299 unmatched timeout(60) handleAgentsRequest(/api/agents)",
  "owner GET /api/machines/local/unknown => 400 unmatched timeout(60)",
  "owner GET /ws => 426 /ws upgrade",
  "owner GET /ws?machine_id=m1 => 503 /ws",
  "owner GET /ws/fap => 299 /ws/fap handleFapSocket upgrade",
  "owner GET /api/auth => 299 /api/auth timeout(60) handleAuthRequest",
  "owner DELETE /api/auth => 299 /api/auth timeout(60) handleAuthRequest",
  "owner GET /api/devices/pending => 299 unmatched timeout(60) handleDeviceRequest",
  "owner GET /api/devices/joins/seen => 299 unmatched timeout(60) handleJoinSeen",
  "owner GET /api/devices/tailnet-nodes => 299 unmatched timeout(60) handleTailnetNodeRequest",
  "owner GET /api/devices => 299 unmatched timeout(60) handleDeviceRequest",
  "owner POST /api/devices/pair => 299 unmatched timeout(60) handleDeviceRequest",
  "owner GET /api/updates => 299 unmatched timeout(60) handleUpdateRequest",
  "owner POST /api/updates/install => 299 unmatched timeout(60) handleUpdateRequest",
  "owner POST /api/herdr/update => 299 /api/herdr/update timeout(60) handleHerdrUpdateRequest",
  "owner GET /api/portal => 299 unmatched timeout(60) handlePortalRequest",
  "owner GET /api/portal/status => 299 unmatched timeout(60) handlePortalRequest",
  "owner GET /api/account/status => 299 unmatched timeout(60) handleAccountRequest",
  "owner POST /api/account/ssh-add => 299 unmatched timeout(60) handleAccountRequest",
  "owner GET /api/relay => 299 unmatched timeout(60) handleRelayRequest",
  "owner GET /api/relay/pairings => 299 unmatched timeout(60) handleRelayRequest",
  "owner POST /api/connection-diagnostics => 299 /api/connection-diagnostics timeout(60) clientConnectionLog.handle",
  "owner POST /api/telemetry => 299 /api/telemetry timeout(60) handleTelemetryRequest",
  "owner GET /api/preferences => 299 /api/preferences timeout(60) handlePreferencesRequest",
  "owner GET /api/seen => 299 /api/seen timeout(60) handleSeenRequest",
  "owner GET /api/system => 299 /api/system timeout(60) handleSystemRequest",
  "owner GET /api/fonts => 299 unmatched timeout(60) handleUserFontsRequest",
  "owner GET /api/fonts/a.woff2 => 299 unmatched timeout(60) handleUserFontsRequest",
  "owner GET /api/usage => 299 /api/usage timeout(60) handleUsageRequest",
  "owner GET /api/usage/shared => 299 /api/usage/shared timeout(60) handleSharedUsageRequest",
  "owner GET /api/usage/peer => 405 /api/usage/peer timeout(60)",
  "owner POST /api/usage/peer => 403 /api/usage/peer timeout(60)",
  "owner GET /api/usage/accounts => 299 /api/usage/accounts timeout(60) usageAccounts.handle",
  "owner POST /api/usage/statusline => 299 /api/usage/statusline timeout(60) handleStatuslineRequest",
  "owner POST /api/usage/login => 299 /api/usage/login timeout(60) timeout(30) usageLogin.handle",
  "owner POST /api/usage/login/prompt => 299 /api/usage/login/prompt timeout(60) usageLogin.handlePrompt",
  "owner POST /api/usage/login/code => 299 /api/usage/login/code timeout(60) usageLogin.handlePrompt",
  "owner POST /api/usage/login/cancel => 299 /api/usage/login/cancel timeout(60) usageLogin.handlePrompt",
  "owner GET /api/cliproxy => 299 unmatched timeout(60) timeout(60) cliProxyRoutes.handle",
  "owner GET /api/cliproxy/status => 299 unmatched timeout(60) timeout(60) cliProxyRoutes.handle",
  "owner GET /api/voice => 299 unmatched timeout(60) timeout(180) handleVoiceRequest",
  "owner POST /api/voice/transcribe => 299 unmatched timeout(60) timeout(180) handleVoiceRequest",
  "owner GET /api/alerts/webhook => 299 unmatched timeout(60) handleAlertWebhookRequest",
  "owner POST /api/alerts/webhook/test => 299 unmatched timeout(60) handleAlertWebhookRequest",
  "owner GET /api/push => 299 unmatched timeout(60) handlePushRequest",
  "owner POST /api/push/subscribe => 299 unmatched timeout(60) handlePushRequest",
  "owner GET /api/health => 500 /api/health timeout(60) ping",
  "owner GET /api/health?scope=bridge => 200 /api/health timeout(60)",
  "owner GET /api/runtime => 400 /api/runtime timeout(60)",
  "owner POST /api/runtime => 403 /api/runtime timeout(60)",
  "owner GET /api/runtime/move/install => 400 /api/runtime/move/install timeout(60)",
  "owner POST /api/runtime/move/stop => 403 /api/runtime/move/stop timeout(60)",
  "owner POST /api/runtime/move/stop-all => 403 /api/runtime/move/stop-all timeout(60)",
  "owner GET /api/runtime/move => 409 /api/runtime/move timeout(60)",
  "owner GET /api/browser-panels => 200 /api/browser-panels timeout(60)",
  "owner GET /api/browser-panels/bp_0123456789abcdef => 404 /api/browser-panels/:id timeout(60)",
  "owner PUT /api/browser-panels => 405 /api/browser-panels timeout(60)",
  "foreign POST /api/browser-panels => 403 origin-refusal",
  "owner GET /api/herdr-ui => 200 unmatched timeout(60) readHerdrUi",
  "owner POST /api/herdr-ui => 400 unmatched timeout(60)",
  "owner GET /api/ghostty-config => 200 unmatched timeout(60) readGhosttyConfig",
  "owner POST /api/ghostty-config => 400 unmatched timeout(60)",
  "owner GET /api/access => 200 /api/access timeout(60) remoteAccess",
  "owner GET /api/session => 500 /api/session timeout(60) core.clientSnapshot",
  "owner GET /api/session?passive=1 => 500 /api/session timeout(60) core.passiveSnapshot",
  "owner GET /api/agents => 299 unmatched timeout(60) handleAgentsRequest",
  `owner POST /api/pane/prompt => 404 unmatched timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest handlePromptRequest`,
  `owner GET /api/pane/background-agent => 299 unmatched timeout(60) ${ASKED} handleBackgroundAgentRequest`,
  `owner GET /api/sessions/history => 299 /api/sessions/history timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handleSessionHistoryRequest`,
  `owner POST /api/sessions/resume => 299 /api/sessions/resume timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handleSessionResumeRequest timeout(7)`,
  `owner GET /api/agents/models => 400 /api/agents/models timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest timeout(20)`,
  `owner GET /api/agents/models?agent= => 400 /api/agents/models timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest timeout(20)`,
  `owner GET /api/nothing-here => 404 unmatched timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest`,
  `owner GET / => 299 static ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest serveStatic`,
  `owner GET /assets/app.js => 299 static ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest serveStatic`,
  "owner GET /api/pin-answer/handleAgentsRequest => 299 unmatched timeout(60) handleAgentsRequest",
  "owner GET /api/pin-answer/agentInstaller.handle => 299 unmatched timeout(60) handleAgentsRequest agentInstaller.handle",
  "owner GET /api/pin-answer/handleAgentCatalogRequest => 299 unmatched timeout(60) handleAgentsRequest agentInstaller.handle handleAgentCatalogRequest",
  "owner GET /api/pin-answer/handleIntegrationsRequest => 299 unmatched timeout(60) handleAgentsRequest agentInstaller.handle handleAgentCatalogRequest handleIntegrationsRequest",
  "owner GET /api/pin-answer/handleFileRequest => 299 unmatched timeout(60) handleAgentsRequest agentInstaller.handle handleAgentCatalogRequest handleIntegrationsRequest handleFileRequest",
  "owner GET /api/pin-answer/handleWorkspaceRequest => 299 unmatched timeout(60) handleAgentsRequest agentInstaller.handle handleAgentCatalogRequest handleIntegrationsRequest handleFileRequest handleWorkspaceRequest",
  "owner GET /api/pin-answer/handlePluginRequest => 299 unmatched timeout(60) handleAgentsRequest agentInstaller.handle handleAgentCatalogRequest handleIntegrationsRequest handleFileRequest handleWorkspaceRequest handlePluginRequest",
  "owner GET /api/pin-answer/handlePaneRequest => 299 unmatched timeout(60) handleAgentsRequest agentInstaller.handle handleAgentCatalogRequest handleIntegrationsRequest handleFileRequest handleWorkspaceRequest handlePluginRequest handlePaneRequest",
  "owner GET /api/pin-answer/handleTasksRequest => 299 unmatched timeout(60) handleAgentsRequest agentInstaller.handle handleAgentCatalogRequest handleIntegrationsRequest handleFileRequest handleWorkspaceRequest handlePluginRequest handlePaneRequest handleTasksRequest",
  `owner GET /api/pin-answer/handlePlanRequest => 299 unmatched timeout(60) ${ASKED} handlePlanRequest`,
  `owner GET /api/pin-answer/handleArtifactsRequest => 299 unmatched timeout(60) ${ASKED} handlePlanRequest handleArtifactsRequest`,
  `owner GET /api/pin-answer/handleBtwRequest => 299 unmatched timeout(60) ${ASKED} handlePlanRequest handleArtifactsRequest handleBtwRequest`,
  `owner GET /api/pin-answer/handleSideQuestionRequest => 299 unmatched timeout(60) ${ASKED} ${ASKED_AFTER_TASKS}`,
  `owner GET /api/pin-answer/handlePaneModelRequest => 299 unmatched timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest`,
  "owner POST /api/push/pin-answer => 299 unmatched timeout(60) handlePushRequest",
  `owner POST /api/pane/prompt/pin-answer => 299 unmatched timeout(60) ${ASKED} ${ASKED_AFTER_TASKS} handlePaneModelRequest handlePromptRequest`,
  "foreign POST /api/preferences => 403 origin-refusal",
  "foreign GET /api/preferences => 299 /api/preferences timeout(60) handlePreferencesRequest",
  "owner POST /api/runtime/move/install => 403 /api/runtime/move/install timeout(60) timeout(180)",
  "bridge GET /api/bridge => 200 /api/bridge timeout(60) bridgeIdentity",
  "bridge GET /api/session => 500 /api/session timeout(60) core.clientSnapshot",
  "bridge GET /api/health?scope=bridge => 200 /api/health",
  "bridge GET /api/updates => 299 unmatched timeout(60) handleUpdateRequest",
  "bridge POST /api/updates/install => 299 unmatched timeout(60) handleUpdateRequest",
  "bridge POST /api/runtime/move/install => 403 /api/runtime/move/install timeout(60) timeout(180)",
  "bridge GET /api/preferences => 401 auth-refusal",
  "bridge GET /ws => 426 /ws upgrade",
  "upgraded GET /ws => upgrade /ws upgrade",
  "upgraded GET /ws/fap => upgrade /ws/fap handleFapSocket upgrade",
  "remote-files GET /api/fs/file => 299 /api/fs/file timeout(60) handleMachineFileRequest",
  "remote-files GET /api/workspace/diff/x => 299 /api/workspace/diff/x timeout(60) handleMachineFileRequest",
  "remote-files GET /api/pane/files => 299 /api/pane/files timeout(60) handleMachineFileRequest",
  "remote-files GET /api/machines/local/workspace/diff/x => 299 /api/workspace/diff/x timeout(60) handleMachineFileRequest(/api/workspace/diff/x,/api/workspace/diff/x)",
  "remote-files GET /api/machines/local/pane/files => 299 /api/pane/files timeout(60) handleMachineFileRequest(/api/pane/files,/api/pane/files)",
  "remote-files GET /api/machines/local/session => 500 /api/session timeout(60) core.clientSnapshot",
  "remote-files GET /api/session => 500 /api/session timeout(60) core.clientSnapshot",
  "pending GET /api/devices/pending => 299 unmatched timeout(60) handlePendingRequest",
  "pending POST /api/devices/pending/abc => 299 unmatched timeout(60) handlePendingRequest",
  "machine GET /api/health => 200 /api/health timeout(60) ping",
  "machine GET /api/machines => 200 /api/machines timeout(60) machineRoster",
  "machine GET /api/pc-links => 200 /api/pc-links timeout(60) machineRoster",
  "machine GET /api/session => 500 /api/session timeout(60) core.clientSnapshot",
  "machine GET /ws => 426 /ws upgrade",
  "machine POST /api/updates/install => 299 unmatched timeout(60) handleUpdateRequest",
];

test("every path and method reaches the handler it reached before, in the same order, under the same route name", async () => {
  const rows: string[] = [];
  for (const [caller, method, path] of REQUESTS) rows.push(await row(caller, method, path));
  expect(rows).toEqual([...EXPECTED]);
});

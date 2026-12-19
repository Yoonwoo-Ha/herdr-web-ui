/**
 * The demo's routes on the PC itself (health, devices, account, relay, usage, settings, push, alerts,
 * sessions and worktrees) and the state they keep; route() hands the rest to paneRoute().
 */
import { pcLinks } from "../../../../packages/protocol/pc-links.ts";
import { resolveHerdrKeys } from "../../../../packages/protocol/herdr-keys.ts";
import type { DevicePairedEvent, DevicePairedSeenEvent, DevicesRevokedAll, HealthAuth, IntegrationsResponse, OmoActivity, PairedDevice, PairingCode, PluginActionsResponse, PortalStatus, RelayStatus, RelayUsage, UsageReport, WorktreeEntry, WorktreeInventory, WorktreeListing, WorktreeOpened, WorktreeRemoved } from "../../../../packages/protocol/protocol.ts";
import type { PushSubscriptionStatus, SessionHistoryAgent, SessionHistoryResponse, SessionResumeResponse } from "../../../../packages/protocol/protocol.ts";
import type { GitHubCliStatus, GitResolveResponse, PullRequestsOverviewResponse, WorkspaceCloneResponse } from "../../../../packages/protocol/pull-request.ts";
import type { SystemReport } from "../../../../packages/protocol/system.ts";
import type { AgentSkillsResponse } from "../../../../packages/protocol/agent-skills.ts";
import { VOICE_DEFAULTS, type VoiceStatus } from "../../../../packages/protocol/voice.ts";
import { ALERT_WEBHOOK_PRESETS, type AlertWebhookSave, type AlertWebhookView } from "../../../../packages/protocol/alert-webhook.ts";
import { DEFAULT_ALERTS } from "../../../../packages/protocol/notify-policy.ts";
import { encodeOffer } from "../../../../packages/mux/relay-offer.ts";
import { thisDeviceLabel } from "../../src/lib/phone.ts";
import { DEMO_AGENT_CATALOG, DEMO_AGENT_CATALOG_EMPTY, DEMO_AGENT_CATALOG_NONE, DEMO_PUSH, PROMPT, SESSION_HISTORY_AGENTS, sessionHistoryRows, SPECS } from "./fixtures.ts";
import agentsFixture from "./fixtures/agents.json";
import { error, json, noStore, noContent, demoOk, readOnly, bodyOf, layoutBodyOf } from "./respond.ts";
import { snapshot, sockets, ago, emitSse, demoRelayServerId, readSnapshot, local, integrationsFixture, keyOfPane, promptId, BACKGROUND_TASKS, demoSecurity, DEMO_SECURITY_FACTS, DEMO_RUNTIME_FACTS, orderOf, machines, verifySourceBoot, note, orderControl, readRoster, preferences, changePreferences, rotateRelayIdentity, repositories, structureChanged, worktreeMetadata } from "./state.ts";
import { promptOpen, outcomesByPane, paneCommandRows } from "./turns.ts";
import { PLUGINS, closeDemoWorkspaces, createDemoWorkspace, paneRoute } from "./paneRoutes.ts";

const DEMO_CLAUDE_STORE = "de000000000000000000c1ad";
const olderBridgeWorkspace = (workspaceId: string): boolean => snapshot().workspaces.find((workspace) => workspace.workspace_id === workspaceId)?.label === SPECS.find((spec) => spec.key === "flaky")?.label;

/**
 * `?demo_usage=refused` starts Claude refused as a blocked network refuses it (a 403 to a
 * token that has not expired), offering the status line until it is turned on.
 */
let demoStatusline = false;
const removedUsageAccounts = new Set<string>();
const USAGE_STATE = new URLSearchParams(location.search).get("demo_usage");

function systemReport(): SystemReport {
  const wobble = (base: number, spread: number): number => Math.round((base + (Math.random() - 0.5) * spread) * 10) / 10;
  const gib = 1024 ** 3;
  return {
    sampled_at: Date.now(), platform: "linux", uptime_s: 3 * 86400 + 5 * 3600, cpu_count: 8,
    cpu_percent: wobble(24, 16), memory: { used: 11.2 * gib, total: 32 * gib, percent: 35 },
    load: [0.86, 0.72, 0.64], disks: [{ path: "/", used: 412 * gib, total: 931 * gib, percent: 44.3 }],
  };
}

/**
 * `?demo_sign_in=1`: the in-browser sign-in plays the flows recorded from Claude Code 2.1.312 and
 * codex-cli 0.163.0 (apps/host/fixtures/usage-login): Claude starts with no account, so its row offers
 * Sign in; its page wants a code pasted back, and a sent code signs it in. Codex shows its device page
 * and code, and signs in after a few reads. Without the switch the demo runs no login.
 */
const SIGN_IN_DEMO = new URLSearchParams(location.search).get("demo_sign_in") === "1";
const signInDemo = { panes: new Map<string, { provider: "claude" | "codex"; account: string; reads: number; code: boolean }>(), signedIn: new Set<string>(), next: 1 };
const CLAUDE_SIGN_IN_URL = "https://claude.com/cai/oauth/authorize?code=true&client_id=9d1c250a-e61b-44d9-88ed-5944d1962f5e&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&code_challenge=demo&code_challenge_method=S256&state=demo";

function usageReport(machineId?: string): UsageReport {
  const now = Date.now();
  const at = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
  // Claude and Codex state a window's length (5 h, 7 days), so the server knows when it began; the others do not
  const session = (hours: number) => ({ resets_at: at(hours), starts_at: at(hours - 5) });
  const week = (hours: number) => ({ resets_at: at(hours), starts_at: at(hours - 168) });
  const checked = new Date(now).toISOString();
  if (USAGE_STATE === "multi-pc") {
    const newer = new Date(now - 30_000).toISOString();
    const older = new Date(now - 5 * 60_000).toISOString();
    if (machineId === "home-server") {
      return {
        server_time: checked,
        providers: [
          { id: "claude", key: "claude:work-uuid", account: "hako@work.dev", plan: "ultra", problem: null, checked_at: newer, windows: [
            { kind: "session", scope: null, used_percent: 15, ...session(3.8) },
            { kind: "week", scope: null, used_percent: 48, ...week(64) },
            { kind: "week", scope: "Fable", used_percent: 32, ...week(64) },
            { kind: "week", scope: "Sonnet", used_percent: 11, ...week(64) },
            { kind: "week", scope: "Opus", used_percent: 22, ...week(64) },
          ] },
          { id: "claude", key: "claude:cliproxy:team.json", account: "team@ovis.sh", plan: "max", problem: null, checked_at: newer, windows: [
            { kind: "session", scope: null, used_percent: 71, ...session(1.6) },
            { kind: "week", scope: null, used_percent: 66, ...week(42) },
          ] },
          { id: "claude", key: "claude:cliproxy:backup.json", account: "backup@ovis.sh", plan: "pro", problem: null, checked_at: newer, windows: [
            { kind: "session", scope: null, used_percent: 4, ...session(4.7) },
            { kind: "week", scope: null, used_percent: 19, ...week(151) },
          ] },
          { id: "codex", key: "codex:user1__ws-work", account: "hako@work.dev", plan: "pro", problem: null, checked_at: newer, windows: [
            { kind: "session", scope: null, used_percent: 9, ...session(4.4) },
            { kind: "week", scope: null, used_percent: 58, ...week(88) },
          ], credits: { kind: "balance", balance: 2400, unlimited: false } },
          { id: "codex", key: "codex:cliproxy:team.json", account: "team@ovis.sh", plan: "plus", problem: null, checked_at: newer, windows: [
            { kind: "session", scope: null, used_percent: 88, ...session(0.6) },
            { kind: "week", scope: null, used_percent: 92, ...week(14) },
          ] },
          { id: "antigravity", key: "antigravity@home-server", account: "hako@gmail.com", plan: null, problem: null, checked_at: newer, windows: [
            { kind: "session", scope: null, used_percent: 42, resets_at: at(2.1), starts_at: null },
            { kind: "week", scope: null, used_percent: 67, resets_at: at(54), starts_at: null },
            { kind: "session", scope: "Other models", used_percent: 15, resets_at: at(2.1), starts_at: null },
            { kind: "week", scope: "Other models", used_percent: 24, resets_at: at(54), starts_at: null },
          ] },
          { id: "opencode", key: "opencode:hs-go", account: null, plan: "Go", problem: null, checked_at: newer, windows: [
            { kind: "session", scope: null, used_percent: 10, resets_at: at(3.2), starts_at: null },
            { kind: "week", scope: null, used_percent: 28, resets_at: at(18), starts_at: null },
            { kind: "month", scope: null, used_percent: 15, resets_at: at(520), starts_at: null },
          ] },
        ],
      };
    }
    return {
      server_time: checked,
      providers: [
        { id: "claude", key: "claude:work-uuid", account: "hako@work.dev", plan: "max", problem: null, checked_at: older, windows: [
          { kind: "session", scope: null, used_percent: 38, ...session(2.4) },
          { kind: "week", scope: null, used_percent: 62, ...week(78) },
          { kind: "week", scope: "Sonnet", used_percent: 14, ...week(78) },
          { kind: "week", scope: "Opus", used_percent: 0, ...week(78) },
        ], credits: { kind: "spend", currency: "USD", used: 12.19, limit: 15.39, used_percent: 79.2 } },
        { id: "claude", key: "claude:cliproxy:personal.json", account: "hako@personal.me", plan: "pro", problem: null, checked_at: newer, windows: [
          { kind: "session", scope: null, used_percent: 12, ...session(4.1) },
          { kind: "week", scope: null, used_percent: 29, ...week(132) },
          { kind: "week", scope: "Sonnet", used_percent: 6, ...week(132) },
        ] },
        { id: "codex", key: "codex:user1__ws-work", account: "hako@work.dev", plan: "pro", problem: null, checked_at: older, windows: [
          { kind: "session", scope: null, used_percent: 22, ...session(1.2) },
          { kind: "week", scope: null, used_percent: 84, ...week(97) },
        ], credits: { kind: "balance", balance: 1232, unlimited: false }, resets: { available: 1, expires_at: at(52) } },
        { id: "codex", key: "codex:user1__ws-home", account: "hako@personal.me", plan: "plus", problem: null, checked_at: newer, windows: [
          { kind: "session", scope: null, used_percent: 5, ...session(3.1) },
          { kind: "week", scope: null, used_percent: 31, ...week(140) },
        ] },
        { id: "antigravity", key: "antigravity@macbook", account: "hako@gmail.com", plan: null, problem: null, checked_at: older, windows: [
          { kind: "session", scope: null, used_percent: 18, resets_at: at(3.4), starts_at: null },
          { kind: "week", scope: null, used_percent: 41, resets_at: at(116), starts_at: null },
          { kind: "session", scope: "Other models", used_percent: 9, resets_at: at(3.4), starts_at: null },
          { kind: "week", scope: "Other models", used_percent: 0, resets_at: at(116), starts_at: null },
        ] },
        { id: "cursor", key: "cursor:local-pro", account: "hako@work.dev", plan: "pro", problem: null, checked_at: newer, windows: [
          { kind: "month", scope: null, used_percent: 27, resets_at: at(290), starts_at: null },
          { kind: "month", scope: "Cursor models", used_percent: 19, resets_at: at(290), starts_at: null },
          { kind: "month", scope: "Other models", used_percent: 8, resets_at: at(290), starts_at: null },
        ] },
      ],
    };
  }
  const report: UsageReport = { providers: [
    USAGE_STATE === "refused" && !demoStatusline
      ? { id: "claude", key: "claude:demo-claude", account: "sam@example.com", plan: "max", problem: "expired", checked_at: null, windows: [], statusline_offer: true }
      : { id: "claude", key: "claude:demo-claude", account: "sam@example.com", plan: "max", problem: null, checked_at: checked, windows: [
        { kind: "session", scope: null, used_percent: 38, ...session(2.4) },
        { kind: "week", scope: null, used_percent: 61, ...week(78) },
        ...(demoStatusline ? [] : [{ kind: "week" as const, scope: "Sonnet", used_percent: 12, ...week(78) }]),
      ], credits: { kind: "spend", currency: "USD", used: 12.19, limit: 15.39, used_percent: 79.2 } },
    { id: "codex", key: "codex:demo-codex-work", account: "sam@work.example", plan: "pro", problem: null, checked_at: checked, windows: [
      { kind: "session", scope: null, used_percent: 22, ...session(1.2) },
      { kind: "week", scope: null, used_percent: 84, ...week(97) },
    ], credits: { kind: "balance", balance: 1232, unlimited: false }, resets: { available: 1, expires_at: at(52) } },
    { id: "codex", key: "codex:demo-codex-home", account: "sam@example.com", plan: "plus", problem: null, checked_at: checked, windows: [
      { kind: "session", scope: null, used_percent: 5, ...session(3.1) },
      { kind: "week", scope: null, used_percent: 31, ...week(140) },
    ] },
    { id: "cursor", key: "cursor:demo-cursor", account: "sam@example.com", plan: "pro", problem: null, checked_at: checked, windows: [
      { kind: "month", scope: null, used_percent: 27, resets_at: at(290), starts_at: null },
      { kind: "month", scope: "Cursor models", used_percent: 19, resets_at: at(290), starts_at: null },
      { kind: "month", scope: "Other models", used_percent: 8, resets_at: at(290), starts_at: null },
    ] },
    { id: "opencode", key: "opencode:demo-opencode", account: null, plan: "Go", problem: null, checked_at: checked, windows: [
      { kind: "session", scope: null, used_percent: 10, resets_at: at(3.2), starts_at: null },
      { kind: "week", scope: null, used_percent: 28, resets_at: at(18), starts_at: null },
      { kind: "month", scope: null, used_percent: 15, resets_at: at(520), starts_at: null },
    ] },
  ] };
  return SIGN_IN_DEMO && USAGE_STATE !== "refused" && !signInDemo.signedIn.has("claude") ? { providers: report.providers.filter((usage) => usage.id !== "claude") } : report;
}


/** No real credential is involved anywhere. */
const DEVICE_STATE = new URLSearchParams(location.search).get("demo_devices");
const ACCOUNT_MEMBER = new URLSearchParams(location.search).get("demo_account") === "member";
let demoApprovalRequired = false;
const CONNECTION_DROPS = new URLSearchParams(location.search).get("demo_connection") === "drops";
export let connectionLost = false;
if (new URLSearchParams(location.search).get("demo_connection") === "switch") Object.assign(globalThis, {
  herdrDemoLoseConnection: () => {
    connectionLost = true;
    for (const socket of [...sockets]) socket.close(1006, "demo: the connection was lost");
  },
  herdrDemoRestoreConnection: () => {
    connectionLost = false;
    for (const socket of [...sockets]) if (socket.readyState === 0) socket.close(1006, "demo: the attempt failed");
  },
});
const DEVICE_PAIRS_AFTER_MS = 1800;
const PAIRING_HELD = new URLSearchParams(location.search).get("demo_pairing") === "held";
const heldPairings: (() => void)[] = [];
if (PAIRING_HELD) (globalThis as { herdrDemoReleasePairing?: () => boolean }).herdrDemoReleasePairing = () => {
  const release = heldPairings.shift();
  release?.();
  return release !== undefined;
};
const deviceListHeld = DEVICE_STATE === "slow" ? new Promise<void>((resolve) => { (globalThis as { herdrDemoReleaseDevices?: () => void }).herdrDemoReleaseDevices = resolve; }) : null;
// `account`: no device paired here, two the PC's account let in (`through_account`): this one, and one connected through the relay
const demoDevices: PairedDevice[] = DEVICE_STATE === "empty" ? [] : DEVICE_STATE === "computer" ? [
  { id: "c3d9e1f24a5b6078", label: "Chrome (Windows)", role: "drive", kind: "computer", created_at: ago(3 * 24 * 60), last_seen_at: ago(5), current: false },
] : DEVICE_STATE === "account" ? [
  { id: "7b4e1f0a9c2d5836", label: "iPhone · Safari", role: "drive", kind: "phone", created_at: ago(24 * 60), last_seen_at: `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`,
    current: true, via_relay: true, through_account: true, connection: { route: "relay", relay: "wss://relay.ovis.sh", rtt_ms: 31, since: ago(2) } },
  { id: "5e2d8c1a7f3b9046", label: "Galaxy S25", role: "drive", kind: "phone", created_at: ago(2 * 24 * 60), last_seen_at: `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`,
    current: false, via_relay: true, through_account: true, connection: { route: "relay", relay: "wss://relay.ovis.sh", rtt_ms: 48, since: ago(6) } },
] : [
  { id: "6f1c2a9d4b7e8503", label: "Pixel 9", role: "drive", kind: "phone", created_at: ago(41 * 24 * 60), last_seen_at: ago(3), current: DEVICE_STATE === "watch" },
  { id: "0b8e7d6c5a493f21", label: "iPad", role: "drive", kind: "phone", created_at: ago(12 * 24 * 60), last_seen_at: ago(26 * 60), current: false },
  { id: "c3d9e1f24a5b6078", label: "Kitchen laptop, the old one with the broken hinge", role: "drive", kind: "computer", created_at: ago(3 * 24 * 60), last_seen_at: null, current: false },
  ...(DEVICE_STATE === "relay" ? [{ id: "9a7e5c3b1d2f4068", label: thisDeviceLabel(), role: "drive" as const, created_at: ago(5 * 24 * 60), last_seen_at: ago(40), current: false, via_relay: true as const }] : []),
];
const DEMO_VIA = new URLSearchParams(location.search).get("demo_via");
const DEMO_VIA_DEVICE = DEMO_VIA === "device";
const demoAuth: HealthAuth = DEVICE_STATE === "watch" ? { required: false, authenticated: true, via: "device", role: "watch" } : DEMO_VIA_DEVICE ? { required: false, authenticated: true, via: "device" } : DEMO_VIA === "local" ? { required: false, authenticated: true, via: "local" } : { required: false, authenticated: true };
let demoPairings = 0;
const registryUnwritable = () => error("internal_error", "internal error (d3m0f41l0001)", 500);
let demoPairing: PairingCode | null = null;
function startDemoPairing(): PairingCode {
  demoPairing = { code: "482913", expires_at: new Date(Date.now() + 10 * 60_000).toISOString() };
  return demoPairing;
}
const activeDemoPairing = (): PairingCode | null => demoPairing !== null && Date.parse(demoPairing.expires_at) > Date.now() ? demoPairing : null;
function demoDevicePairs(): void {
  demoPairings += 1;
  demoPairing = null;
  const device: PairedDevice = { id: `${demoPairings.toString(16).padStart(4, "0")}9e2d1c0b7a6f`, label: demoPairings === 1 ? "Living-room iPad" : `Phone ${demoPairings}`, role: "drive", kind: "phone", created_at: new Date().toISOString(), last_seen_at: new Date().toISOString(), current: false };
  demoDevices.push(device);
  emitSse({ type: "device-paired", event_id: `d${demoPairings.toString(16).padStart(15, "0")}`, device_id: device.id, label: device.label, enrolled_at: device.created_at } satisfies DevicePairedEvent);
  if (CONNECTION_DROPS) {
    connectionLost = true;
    for (const socket of [...sockets]) socket.close(1006, "demo: the connection was lost");
  }
}


const NO_PORTAL: PortalStatus = { supported: false, version: null, min_version: "v2.6.1", usable: false, phase: "idle", relay: null, url: null, blocked: null, error: null, output: null, auth: { method: "none", allow: [], issuer: null, client_id: null }, auth_methods: [], oidc_secret: false };


/** Nothing here opens a socket or holds a credential. */
const DEMO_RELAY = "wss://relay.ovis.sh";
const DEMO_RELAY_APP = "https://app.ovis.sh";
const DEMO_RELAY_PUBLIC_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, index) => (index * 37 + 11) & 0xff)));
const DEMO_RELAY_PARAM = new URLSearchParams(location.search).get("demo_relay");
const DEMO_RELAY_PASS = new URLSearchParams(location.search).get("demo_relay_pass");
let demoRelayOnline = DEMO_RELAY_PARAM === "on" || DEMO_RELAY_PASS !== null;
let demoRelayStartError: string | null = null;
let demoRelayDirect = false;
function demoRelayPass(): RelayStatus["pass"] | undefined {
  switch (DEMO_RELAY_PASS) {
    case "grace": return { state: "no_account", relay: "missing", enforce_at: new Date(Date.now() + 30 * 86_400_000).toISOString(), refused: false };
    case "required": return { state: "no_account", relay: null, enforce_at: null, refused: true };
    case "not-listed": return { state: "not_listed", relay: null, enforce_at: null, refused: true };
    case "limit": return { state: "limit", relay: null, enforce_at: null, refused: true };
    case "data-limit": return { state: "ok", relay: "ok", enforce_at: new Date(Date.now() - 86_400_000).toISOString(), refused: false, new_sessions: false };
    case null: default: return undefined;
  }
}
const demoRelayStatus = (): RelayStatus => {
  const pass = demoRelayOnline ? demoRelayPass() : undefined;
  const refused = pass?.refused === true;
  return {
    phase: !demoRelayOnline ? "off" : refused ? "error" : "online",
    relay: DEMO_RELAY, app: DEMO_RELAY_APP, sessions: 0, blocked: null,
    error: refused ? "The Ovis relay needs an Ovis account." : demoRelayStartError,
    direct: { on: demoRelayDirect, carriers: demoRelayDirect && demoRelayOnline ? ["ws://192.168.0.10:7319"] : [] },
    ...(pass ? { pass } : {}),
  };
};
/** Whether the demo PC used the relay before this page opened: its switch changes nothing of what was counted by then. */
const DEMO_RELAY_USED = demoRelayOnline;
/** What the demo PC counted of its relay traffic: nothing for one whose relay was never on. */
function demoRelayUsage(): RelayUsage {
  const mib = 1024 ** 2;
  const seconds = 3 * 3600 + 5 * 60;
  const none = { sent: 0, received: 0 };
  if (!DEMO_RELAY_USED) return { session: { seconds, ...none }, today: none, last_7_days: none };
  return {
    session: { seconds, sent: 18 * mib, received: 640 * 1024 },
    today: { sent: 212 * mib, received: 5 * mib },
    last_7_days: { sent: 1331 * mib, received: 38 * mib },
  };
}
function demoRelayOffer(): Response {
  if (!demoRelayOnline) return error("relay_off", "Start the relay before pairing.", 409);
  const pairing = activeDemoPairing() ?? startDemoPairing();
  const url = encodeOffer({ v: 1, server_id: demoRelayServerId(), server_public_key: DEMO_RELAY_PUBLIC_KEY, relay: DEMO_RELAY, code: pairing.code }, DEMO_RELAY_APP);
  return json({ url, expires_at: pairing.expires_at }, 200, { "cache-control": "no-store" });
}
/**
 * The demo opens no public address, so its Portal section stays hidden. A QA script may stage a
 * fictional status (a recovering Portal, say) as JSON in sessionStorage["ovis:demo-portal"]
 * before the app loads; starting and stopping stay refused either way.
 */
function demoPortal(): PortalStatus {
  try {
    const staged = window.sessionStorage.getItem("ovis:demo-portal");
    if (staged !== null) return { ...NO_PORTAL, supported: true, ...(JSON.parse(staged) as Partial<PortalStatus>) };
  } catch { }
  return NO_PORTAL;
}

const sameRoutes = (paths: string[], reply: (paneId: string) => Response): Record<string, (paneId: string) => Response> =>
  Object.fromEntries(paths.map((path) => [path, reply]));

const DEMO_AGENTS = new URLSearchParams(location.search).get("demo_agents");
let demoAgentCatalogReads = 0;
function demoAgentCatalog() {
  demoAgentCatalogReads += 1;
  if (DEMO_AGENTS === "empty") return DEMO_AGENT_CATALOG_EMPTY;
  if (DEMO_AGENTS === "none") return DEMO_AGENT_CATALOG_NONE;
  if (DEMO_AGENTS === "drop" && demoAgentCatalogReads > 1) return DEMO_AGENT_CATALOG_EMPTY;
  return DEMO_AGENT_CATALOG;
}

const STATIC_ROUTES: Record<string, (paneId: string) => Response> = {
  "/api/runtime/move": () => noStore({ available: false, reason: "not_herdr", status: { state: "idle" } }),
  "/api/runtime/move-suggestion": () => noStore({ answered: true, tried: false }),
  "/api/session": () => json({ snapshot: readSnapshot(local) }),
  "/api/agents": () => json(agentsFixture),
  // Settings → Devices and access → Remote action log: a fictional path, as this PC's own window is told it
  "/api/audit": () => noStore({ path: "/home/demo/.local/state/ovis/remote-actions.jsonl", files: 1, bytes: 2048, limit_bytes: 3 * 1024 * 1024, last_write_at: null, last_error: null }),
  "/api/agent-catalog": () => noStore(demoAgentCatalog()),
  "/api/agent-catalog/install": () => error("demo", "The demo installs nothing. Install agents on your own PC.", 409),
  "/api/integrations": () => json({ integrations: integrationsFixture } satisfies IntegrationsResponse),
  "/api/updates": () => noStore({ managed: false, auto_update: false, phase: "idle", current_revision: null, latest_revision: null, current_version: __APP_VERSION__, latest_version: null, available: false, checked_at: null, blocked_reason: null, error: null }),
  "/api/updates/notes": () => noStore({ revision: null, releases: [], omitted: 0 }),
  "/api/updates/installed": () => noStore({ revision: null, version: null, previous_version: null, installed_at: null, releases: [], omitted: 0 }),
  // Connection breadcrumbs stay inside the fictional demo; never send them to a real endpoint.
  ...sameRoutes(["/api/connection-diagnostics", "/api/access/tailscale/open"], noContent),
  "/api/telemetry": () => noStore({ error: { code: "not_found", message: "This server sends no telemetry" } }, 404),
  // the demo keeps no browser panels, as a server that manages no PCs: a page opened here is this window's own
  "/api/browser-panels": () => noStore({ error: { code: "not_found", message: "The demo keeps no browser panels" } }, 404),
  // the demo's PCs never restart: nothing was stopped, and a restore has nothing to start
  "/api/sessions/stopped": () => noStore({ restart: null, sessions: [] }),
  "/api/herdr/update": () => noStore({ supported: false, phase: "idle", server_version: null, binary_version: null, stale: false, output: null, finished_at: null }),
  "/api/portal": () => noStore(demoPortal()),
  "/api/relay": () => noStore(demoRelayStatus()),
  "/api/relay/usage": () => noStore(demoRelayUsage()),
  // the demo is this PC's own window, with no account join waiting or Tailscale device kept out, nor one asking to get back in (apps/host/services/access/tailnet-nodes.ts)
  "/api/relay/joins": () => noStore({ joins: [] }),
  "/api/devices/tailnet-nodes": () => noStore({ pending: null, nodes: [] }),
  ...sameRoutes(["/api/portal/start", "/api/portal/stop", "/api/portal/invite"], () => error("portal_unsupported", "The demo opens no public address.", 409)),
  "/api/herdr-ui": () => noStore({ copy_on_select: true, keys: resolveHerdrKeys(undefined) }),
  "/api/ghostty-config": () => demoAuth.role === "watch" ? readOnly() : noStore({ error: { code: "ghostty_config_unreadable", message: "Not a readable Ghostty config", paths: ["~/.config/ghostty/config.ghostty"] } }, 404),
  // the own window's Tailscale controls: the demo serves at once, and has the app "opened" (its /api/access then says what it says)
  "/api/access/tailscale/serve": () => json({ port: 7317, platform: "darwin", relay: demoRelayStatus(), tailscale: { state: "running", dns_name: "workstation.example.ts.net", serving_url: "https://workstation.example.ts.net", serve_command: null, serve_url: null } }),
  "/api/system": () => noStore(systemReport()),
  ...sameRoutes(["/api/cliproxy/login", "/api/cliproxy/callback"], () => error("demo", "Sign in from an installed server, not the public demo.", 409)),
  "/api/machines/settings": () => json({ auto_update_bridges: true }),
  "/api/pane/prompt": (paneId) => json({ prompt: keyOfPane.get(paneId) === "web" && promptOpen ? { ...PROMPT, id: promptId } : null, outcomes: outcomesByPane.get(paneId) ?? [] }),
  "/api/pane/commands": (paneId) => json({ commands: paneCommandRows(paneId) }),
  "/api/pane/artifacts": () => json({ artifacts: [] }),
  "/api/pane/btw": () => json({ topics: [], more: false }),
  "/api/pane/omo-tasks": (paneId) => json({ tasks: keyOfPane.get(paneId) === "flaky" ? BACKGROUND_TASKS : [], runs: [], server_time: new Date().toISOString() } satisfies OmoActivity),
  ...sameRoutes(["/api/pane/input", "/api/pane/keys"], demoOk),
  "/api/plugins/actions": () => json({ plugins: PLUGINS } satisfies PluginActionsResponse),
  "/api/voice": () => noStore({ configured: false, source: null, ...VOICE_DEFAULTS } satisfies VoiceStatus),
  "/api/voice/config": () => error("demo", "the demo saves no OpenAI key", 409),
  "/api/commands/artifact": () => error("artifact_missing", "No worker files in the demo.", 404),
  "/api/commands/worker": () => error("task_unavailable", "The demo does not start workers.", 409),
  "/api/commands/jobs": () => error("exec_unsupported", "The demo does not run jobs.", 409),
  "/api/commands/exec": () => error("exec_unsupported", "The demo does not run commands.", 409),
  ...sameRoutes(["/api/native-tasks", "/api/native-tasks/start", "/api/native-tasks/cancel", "/api/native-tasks/report"],
    () => error("task_unavailable", "The demo does not run native workers.", 409)),
  "/api/voice/transcribe": () => error("voice_not_configured", "transcription is unavailable in the demo", 409),
};

export async function route(url: URL, method: string, init: RequestInit | undefined, input: RequestInfo | URL): Promise<Response> {
  const path = url.pathname;
  const query = url.searchParams;
  const paneId = query.get("pane_id") ?? "";

  if (Object.hasOwn(STATIC_ROUTES, path)) return STATIC_ROUTES[path]!(paneId);

  if (path === "/api/health") {
    const variant = demoSecurity();
    const auth: HealthAuth = variant === "watch" ? { required: false, authenticated: true, via: "device", role: "watch" } : demoAuth;
    const security = DEMO_SECURITY_FACTS[variant];
    const facts = security ? { security } : {};
    if (query.get("scope") === "bridge") {
      if (variant === "loading") return await new Promise<Response>(() => undefined);
      if (variant === "error") return error("server_unavailable", "The demo server is not answering.", 503);
      return noStore({ ok: true, auth, bridge_protocol: 1, relay: demoRelayStatus(), ...facts, ...DEMO_RUNTIME_FACTS });
    }
    // the LAN warning is drawn only where a real server would send it: an other-address bind, no token, nothing paired
    const lan = variant === "unknown" ? { lan_exposure: { host: "0.0.0.0" } } : {};
    const { version, protocol } = snapshot();
    return noStore({ ok: true, herdr: { version, protocol, terminal_attach: true }, auth, relay: demoRelayStatus(), ...lan, ...facts, ...DEMO_RUNTIME_FACTS, web_ui: { boot_id: orderOf(local.id).epoch, revision: null } });
  }
  if (path === "/api/devices/pair/start") {
    if (demoAuth.role === "watch") return readOnly();
    if (DEVICE_STATE !== null) {
      if (PAIRING_HELD) heldPairings.push(demoDevicePairs);
      else setTimeout(demoDevicePairs, DEVICE_PAIRS_AFTER_MS);
    }
    return noStore(startDemoPairing());
  }
  if (path === "/api/devices/joins/seen") {
    if (method !== "POST") return error("method_not_allowed", "use POST", 400);
    if (demoAuth.role === "watch") return readOnly();
    let body: { event_id?: unknown };
    try { body = JSON.parse(String(init?.body ?? "{}")) as { event_id?: unknown }; } catch { return error("invalid_json", "The body is not JSON", 400); }
    if (typeof body.event_id !== "string") return error("invalid_body", "event_id must be a join's event id", 400);
    // seen in one window, gone from every demo window, as the PC tells its streams
    emitSse({ type: "device-paired-seen", event_id: body.event_id } satisfies DevicePairedSeenEvent);
    return noStore({ seen: true });
  }
  if (path === "/api/account/status" && ACCOUNT_MEMBER) return noStore({ account: "demo-account", unlinked: [], removals: [], adds: [], blocked: [] });
  if (path === "/api/account/approval") {
    if (!ACCOUNT_MEMBER || demoAuth.role === "watch") return error("not_found", "Unavailable on this PC", 404);
    if (method === "POST") {
      const body = await bodyOf(init, input);
      if (typeof body?.required !== "boolean") return error("request_changed", "No device is waiting", 409);
      demoApprovalRequired = body.required;
    }
    return noStore({ required: demoApprovalRequired, requests: [] });
  }
  if (DEVICE_STATE !== null) {
    if (path === "/api/devices") {
      if (deviceListHeld) await deviceListHeld;
      return noStore({ devices: demoDevices });
    }
    if (path === "/api/devices/revoke-all") {
      if (demoAuth.role === "watch") return readOnly();
      if (DEVICE_STATE === "error") return registryUnwritable();
      const revoked = demoDevices.length;
      demoDevices.length = 0;
      return noStore({ revoked } satisfies DevicesRevokedAll);
    }
    const deviceId = /^\/api\/devices\/([0-9a-f]{16})$/.exec(path)?.[1];
    if (deviceId !== undefined) {
      if (demoAuth.role === "watch") return readOnly();
      const index = demoDevices.findIndex((device) => device.id === deviceId);
      if (index === -1) return error("not_found", "no such device", 404);
      if (DEVICE_STATE === "error") return registryUnwritable();
      if (method === "DELETE") { demoDevices.splice(index, 1); return noContent(); }
      const label = String((await bodyOf(init, input))["label"] ?? "").replace(/\s+/g, " ").trim().slice(0, 48) || "Device";
      demoDevices[index] = { ...demoDevices[index]!, label };
      return json(demoDevices[index]);
    }
  }
  if (path === "/api/pc-links") return method === "GET" ? noStore(pcLinks(machines, demoDevices)) : error("method_not_allowed", "use GET", 400);
  if (path === "/api/machines") {
    const asked = query.getAll("verify_source_boot");
    if (asked.length > 1) return error("invalid_query", "verify_source_boot names one PC", 400);
    if (asked.length === 1) return verifySourceBoot(asked[0]!);
    note("read-start", { machine_id: local.id, epoch: orderOf(local.id).epoch, seq: orderOf(local.id).seq });
    const roster = orderControl.cachedGets.shift() ?? readRoster();
    if (orderControl.holdGets) await new Promise<void>((resolve) => orderControl.gets.push(resolve));
    return json({ machines: roster });
  }
  if (path === "/api/seen") return method === "POST" ? noContent() : noStore({ finishes: [] });
  // the demo's skills are current, and it writes none to the visitor's PC
  if (path === "/api/agent-skills") {
    if (method === "POST") return error("demo", "The demo installs nothing. Ovis keeps its skills on your own PC.", 409);
    return noStore({ app_version: __APP_VERSION__, removed: false, outdated: false, skills: ["ovis-workspace", "ovis-setup"].map((name) => ({ name, copies: [
      { place: "agents" as const, path: `~/.agents/skills/${name}/SKILL.md`, state: "installed" as const, version: __APP_VERSION__ },
      { place: "claude" as const, path: `~/.claude/skills/${name}/SKILL.md`, state: "installed" as const, version: __APP_VERSION__ },
    ] })) } satisfies AgentSkillsResponse);
  }
  if (path === "/api/preferences") {
    if (method === "GET") return noStore(preferences);
    if (method !== "PUT") return error("method_not_allowed", "Use GET or PUT /api/preferences", 405);
    let raw: unknown;
    try { raw = init?.body ? JSON.parse(String(init.body)) : input instanceof Request ? await input.clone().json() : undefined; }
    catch { return error("invalid_json", "The body is not JSON", 400); }
    return changePreferences(raw);
  }
  if (path === "/api/relay/start" || path === "/api/relay/stop" || path === "/api/relay/offer" || path === "/api/relay/reset-identity"
    || path === "/api/relay/link" || path === "/api/relay/link/close" || path === "/api/relay/pairing" || path === "/api/relay/code" || path === "/api/relay/code/cancel" || path === "/api/relay/direct" || path === "/api/relay/join") {
    if (method !== "POST") return error("method_not_allowed", "Use GET for status and POST for relay actions.", 405);
    if (demoAuth.role === "watch") return readOnly();
    if (path === "/api/relay/offer") return demoRelayOffer();
    if (path === "/api/relay/link") {
      if (!demoRelayOnline) return error("relay_off", "Start the relay before pairing.", 409);
      return noStore({ url: encodeOffer({ v: 1, server_id: demoRelayServerId(), server_public_key: DEMO_RELAY_PUBLIC_KEY, relay: DEMO_RELAY }, DEMO_RELAY_APP) });
    }
    if (path === "/api/relay/code") {
      if (!demoRelayOnline) return error("relay_off", "Start the relay before pairing.", 409);
      const pairing = startDemoPairing();
      return noStore({ code: "7K3QD-M2XHA", expires_at: pairing.expires_at, server_id: demoRelayServerId() });
    }
    if (path === "/api/relay/code/cancel" || path === "/api/relay/link/close") return noStore({ ok: true });
    if (path === "/api/relay/join") return error("relay_pairing_gone", "That device is no longer waiting: it left, was decided, or its time ran out.", 404);
    if (path === "/api/relay/pairing") return error("relay_pairing_gone", "That phone is no longer waiting: it left, was decided, or its time ran out.", 404);
    if (path === "/api/relay/direct") {
      const body = await layoutBodyOf(method, init, input);
      if (body instanceof Response) return body;
      if (typeof body.on !== "boolean") return error("invalid_relay_direct", "Send { on: true } or { on: false }.", 400);
      demoRelayDirect = body.on;
      return noStore(demoRelayStatus());
    }
    if (path === "/api/relay/start" && new URLSearchParams(location.search).get("demo_relay_hold") === "1") {
      await new Promise<void>((done) => { (globalThis as { releaseDemoRelayStart?: () => void }).releaseDemoRelayStart = done; });
    }
    if (path === "/api/relay/start") { if (new URLSearchParams(location.search).get("demo_relay_fail") === "1") demoRelayStartError = "Could not reach relay.ovis.sh."; else demoRelayOnline = true; }
    else if (path === "/api/relay/stop") demoRelayOnline = false;
    else rotateRelayIdentity();
    return noStore(demoRelayStatus());
  }
  if (path === "/api/access") {
    const tailscale = new URLSearchParams(location.search).get("demo_tailscale");
    if (tailscale === "missing") return json({ port: 7317, relay: demoRelayStatus(), tailscale: { state: "missing", dns_name: null, serving_url: null, serve_command: null, serve_url: null } });
    if (tailscale === "command") return json({ port: 7317, relay: demoRelayStatus(), tailscale: { state: "running", dns_name: "workstation.example.ts.net", serving_url: null, serve_command: "tailscale serve --bg --https=443 http://127.0.0.1:7317", serve_url: "https://workstation.example.ts.net" } });
    return json({ port: 7317, relay: demoRelayStatus(), tailscale: { state: "running", dns_name: "workstation.example.ts.net", serving_url: "https://workstation.example.ts.net", serve_command: null, serve_url: null } });
  }
  if (path === "/api/usage") {
    const report = usageReport();
    const removed = report.providers.filter((account) => removedUsageAccounts.has(account.key));
    return noStore({ ...report, providers: report.providers.filter((account) => !removedUsageAccounts.has(account.key)), ...(removed.length > 0 ? { removed } : {}) });
  }
  if (path === "/api/usage/shared") {
    const report = usageReport();
    return noStore({ ...report, providers: report.providers.filter((account) => !removedUsageAccounts.has(account.key)).map(({ statusline_offer: _offer, ...account }) => account) });
  }
  if (path === "/api/usage/accounts") {
    if (method !== "DELETE" && method !== "POST") return error("method_not_allowed", "Use DELETE or POST /api/usage/accounts", 405);
    if (demoAuth.role === "watch") return readOnly();
    let body: unknown;
    try { body = JSON.parse(String(init?.body ?? "{}")); } catch { return error("invalid_json", "The body is not JSON", 400); }
    if (typeof body !== "object" || body === null || !("account" in body) || typeof body.account !== "string" || body.account === "") return error("invalid_account", "Name one listed account", 400);
    const key = body.account;
    if (method === "POST") { removedUsageAccounts.delete(key); return noContent(); }
    if (!usageReport().providers.some((account) => account.key === key)) return error("account_not_found", "This PC no longer lists that account", 404);
    removedUsageAccounts.add(key);
    return noContent();
  }
  if (path === "/api/usage/statusline") {
    if (method === "POST") {
      let raw: unknown;
      try { raw = init?.body ? JSON.parse(String(init.body)) : undefined; } catch { return error("invalid_json", "The body is not JSON", 400); }
      if (typeof raw !== "object" || raw === null || typeof (raw as { enabled?: unknown }).enabled !== "boolean") return error("invalid_body", "Send { \"enabled\": true } or { \"enabled\": false }", 400);
      demoStatusline = (raw as { enabled: boolean }).enabled;
    }
    return noStore({ installed: demoStatusline, supported: true });
  }
  if (SIGN_IN_DEMO && path === "/api/usage/login/prompt") {
    const login = signInDemo.panes.get(url.searchParams.get("login") ?? "");
    if (login === undefined) return error("login_not_found", "No sign-in this server started runs in that pane", 404);
    login.reads += 1;
    const ended = login.provider === "claude" ? login.code : login.reads > 3;
    if (ended) { signInDemo.signedIn.add(login.provider); removedUsageAccounts.delete(login.account); }
    if (ended) return noStore({ provider: login.provider, url: null, user_code: null, wants_code: false, ended: true, succeeded: true, account: login.provider === "claude" ? "me@example.test" : "codex@example.test" });
    return noStore(login.provider === "claude"
      ? { provider: "claude", url: CLAUDE_SIGN_IN_URL, user_code: null, wants_code: true, ended: false }
      : { provider: "codex", url: "https://auth.openai.com/codex/device", user_code: "PDLB-SLDUA", wants_code: false, ended: false });
  }
  if (SIGN_IN_DEMO && path === "/api/usage/login/code" && method === "POST") {
    const body = JSON.parse(String(init?.body ?? "{}")) as { login?: string; code?: string };
    const login = signInDemo.panes.get(body.login ?? "");
    if (login === undefined) return error("login_not_found", "This sign-in has ended. Start it again.", 404);
    if (!/^[A-Za-z0-9._~#-]{1,2048}$/.test((body.code ?? "").trim())) return error("invalid_code", "Paste the code the sign-in page showed, as it is", 400);
    login.code = true;
    return noContent();
  }
  if (SIGN_IN_DEMO && path === "/api/usage/login/cancel" && method === "POST") {
    const body = JSON.parse(String(init?.body ?? "{}")) as { login?: string };
    signInDemo.panes.delete(body.login ?? "");
    return noContent();
  }
  if (path === "/api/usage/login") {
    if (SIGN_IN_DEMO && method === "POST") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { provider?: string; follow?: boolean; account?: string };
      if (!body.follow || (body.provider !== "claude" && body.provider !== "codex")) return error("demo", "This demo follows Claude Code and Codex only.", 409);
      if (body.account !== undefined && !body.account.startsWith(`${body.provider}:`)) return error("account_not_found", "This PC no longer lists that account. Refresh and try again.", 404);
      const login = `demo-login-${signInDemo.next++}`;
      signInDemo.panes.set(login, { provider: body.provider, account: body.account ?? (body.provider === "claude" ? "claude:demo-claude" : "codex:demo-codex-home"), reads: 0, code: false });
      return json({ login_id: login, device_auth: body.provider === "codex" });
    }
    if (method === "GET") {
      const asked = url.searchParams.get("provider");
      if (SIGN_IN_DEMO && (asked === "claude" || asked === "codex")) {
        const had = asked === "codex" ? ["sam@work.example", "sam@example.com"] : [];
        return json({ accounts: signInDemo.signedIn.has(asked) ? [...had, asked === "claude" ? "me@example.test" : "codex@example.test"] : had });
      }
      if (url.searchParams.has("provider")) return json({ accounts: url.searchParams.get("provider") === "cursor" ? ["cursor@example.test"] : [] });
      return json({ providers: [
        { id: "claude", cli: "claude", installed: true, local: true, separate_home: true },
        { id: "codex", cli: "codex", installed: true, local: true, separate_home: true },
        { id: "cursor", cli: "Cursor CLI (agent)", installed: true, local: true, separate_home: false },
        { id: "copilot", cli: "GitHub CLI (gh)", installed: true, local: true, separate_home: false },
        { id: "grok", cli: "grok", installed: false, local: true, separate_home: false },
        { id: "antigravity", cli: "Antigravity CLI (agy)", installed: true, local: false, separate_home: false },
        { id: "opencode", cli: "opencode", installed: true, local: true, separate_home: false },
      ] });
    }
    return error("demo", "This demo cannot run a local CLI. Sign in on an installed server.", 409);
  }
  // Public demo never saves management credentials or starts a real OAuth login.
  if (path === "/api/cliproxy") {
    if (method === "GET") return json({ configured: false, url: "http://localhost:8317", ok: false, problem: null });
    return error("demo", "Connect CLIProxyAPI from an installed server, not the public demo.", 409);
  }
  if (path === "/api/push" || path.startsWith("/api/push/")) return pushRoute(path, method, init);
  if (path === "/api/alerts/webhook" || path === "/api/alerts/webhook/test") return alertWebhookRoute(path, method, init);
  if (path.startsWith("/api/machines/")) {
    const sharedMatch = /^\/api\/machines\/([^/]+)\/usage\/shared$/u.exec(path);
    if (USAGE_STATE === "multi-pc" && sharedMatch) {
      const targetId = decodeURIComponent(sharedMatch[1]!);
      if (targetId === "home-server") {
        return noStore(usageReport("home-server"));
      }
      return error("machine_offline", "Machine is offline", 503);
    }
    return error("demo", "remote PCs need a real machine", 404);
  }

  if (path === "/api/sessions/history") {
    if (method !== "GET") return error("method_not_allowed", "use GET", 400);
    const workspaceId = query.get("workspace_id");
    if (!workspaceId) return error("missing_workspace_id", "workspace_id is required", 400);
    const agent = query.get("agent") ?? "";
    if (!(SESSION_HISTORY_AGENTS as string[]).includes(agent)) return error("invalid_agent", "agent must name an agent whose sessions are listed", 400);
    const workspace = snapshot().workspaces.find((candidate) => candidate.workspace_id === workspaceId);
    if (!workspace) return error("workspace_not_found", "no such workspace", 404);
    const paneId = query.get("pane_id");
    if (paneId !== null && !snapshot().panes.some((pane) => pane.pane_id === paneId && pane.workspace_id === workspaceId)) return error("pane_not_in_workspace", "pane_id must name a pane of the workspace", 400);
    const cwd = workspace.worktree?.checkout_path || snapshot().panes.find((pane) => pane.workspace_id === workspaceId)?.cwd || "";
    const sessions = sessionHistoryRows(agent as SessionHistoryAgent).map((row) => agent === "claude" && paneId !== null && row.resume && !olderBridgeWorkspace(workspaceId) ? { ...row, resume: { ...row.resume, source: { pane_id: paneId, store_key: DEMO_CLAUDE_STORE } } } : row);
    const answer: SessionHistoryResponse = { workspace_id: workspaceId, agent: agent as SessionHistoryAgent, cwd, sessions };
    return json(answer, 200, { "cache-control": "no-store" });
  }
  if (path === "/api/sessions/resume") {
    if (method !== "POST") return error("method_not_allowed", "use POST", 400);
    const body = await bodyOf(init, input);
    if (body["agent"] !== "claude") return error("invalid_agent", "only a Claude session is resumed here", 400);
    if (body["store_key"] !== DEMO_CLAUDE_STORE) return error("invalid_store_key", "store_key must be the key the list gave", 400);
    const workspaceId = String(body["workspace_id"] ?? "");
    const sessionId = String(body["session_id"] ?? "");
    if (olderBridgeWorkspace(workspaceId)) return error("not_found", `unknown endpoint ${path}`, 404);
    if (!snapshot().workspaces.some((workspace) => workspace.workspace_id === workspaceId)) return error("workspace_not_found", "no such workspace", 404);
    const source = snapshot().panes.find((pane) => pane.pane_id === body["pane_id"]);
    if (!source) return error("stale_source", "the pane the list came from is gone: list the sessions again", 409);
    if (source.workspace_id !== workspaceId) return error("pane_not_in_workspace", "pane_id must name a pane of the workspace", 400);
    if (!sessionHistoryRows("claude").some((row) => row.id === sessionId)) return error("session_not_found", "no such session in this folder's store", 404);
    const showing = snapshot().panes.find((pane) => pane.workspace_id === workspaceId && pane.agent_session?.agent === "claude" && pane.agent_session.value === sessionId);
    if (showing) return json({ action: "opened", workspace_id: workspaceId, pane_id: showing.pane_id } satisfies SessionResumeResponse);
    const created = await route(new URL("/api/tab/create", url), "POST", { method: "POST", body: JSON.stringify({ workspace_id: workspaceId, agent: { kind: "claude", args: ["--resume", sessionId] } }) }, input);
    if (!created.ok) return created;
    return json({ action: "created", ...(await created.json() as { workspace_id: string; pane_id: string; agent_started: boolean }) } satisfies SessionResumeResponse);
  }

  if (path === "/api/worktree/inventory") {
    if (method !== "GET") return error("method_not_allowed", "use GET", 400);
    const workspaceIds = [...new Set(query.getAll("workspace_id"))];
    if (workspaceIds.length === 0 || workspaceIds.includes("")) return error("missing_workspace_id", "workspace_id is required", 400);
    const entries = await Promise.all(workspaceIds.map(async (workspaceId) => {
      const answer = await route(new URL(`/api/worktree/list?workspace_id=${encodeURIComponent(workspaceId)}`, url), "GET", undefined, input);
      if (answer.ok) return { workspace_id: workspaceId, listing: await answer.json() as WorktreeListing };
      const refused = await answer.json() as { error: { code: string; message: string } };
      return { workspace_id: workspaceId, error: { status: answer.status, code: refused.error.code, message: refused.error.message } };
    }));
    return json({ entries } satisfies WorktreeInventory);
  }

  if (path === "/api/worktree/list" || path === "/api/worktree/create" || path === "/api/worktree/open" || path === "/api/worktree/remove") {
    const listing = path === "/api/worktree/list";
    if (method !== (listing ? "GET" : "POST")) return error("method_not_allowed", listing ? "use GET" : "use POST", 400);
    const body = listing ? {} : await bodyOf(init, input);
    const workspaceId = listing ? query.get("workspace_id") : body["workspace_id"];
    if (typeof workspaceId !== "string" || !workspaceId) return error("missing_workspace_id", "workspace_id is required", 400);
    const workspace = snapshot().workspaces.find((candidate) => candidate.workspace_id === workspaceId);
    if (!workspace) return error("workspace_not_found", "no such workspace", 404);
    const info = workspace.worktree;
    const repo = info ? repositories.get(info.repo_key) : undefined;
    if (!info || !repo) return error("not_git_repository", "the workspace is not in a repository", 404);
    if (listing) {
      const worktrees = repo.checkouts.map((checkout) => ({ ...checkout, open_workspace_id: snapshot().workspaces.find((candidate) => candidate.worktree?.repo_key === repo.repoKey && candidate.worktree.checkout_path === checkout.path)?.workspace_id ?? null }));
      return json({ source: { repo_key: repo.repoKey, repo_name: repo.repoName, repo_root: repo.repoRoot, source_checkout_path: info.checkout_path, source_workspace_id: workspaceId }, worktrees } satisfies WorktreeListing);
    }
    if (path === "/api/worktree/remove") {
      if (body["force"] !== undefined && typeof body["force"] !== "boolean") return error("invalid_force", "force must be a boolean", 400);
      if (!info.is_linked_worktree) return error("not_linked_worktree", "the repository's main checkout cannot be removed", 404);
      const checkoutPath = info.checkout_path;
      repo.checkouts = repo.checkouts.filter((checkout) => checkout.path !== checkoutPath);
      // Removing a checkout leaves its branch available for a later create, as git does.
      closeDemoWorkspaces(new Set([workspaceId]));
      structureChanged();
      return json({ ok: true, path: checkoutPath, forced: body["force"] === true } satisfies WorktreeRemoved);
    }
    for (const field of ["branch", "base", "label", "path"] as const) {
      if (body[field] !== undefined && body[field] !== null && typeof body[field] !== "string") return error(`invalid_${field}`, `${field} must be a string`, 400);
    }
    const branch = typeof body["branch"] === "string" ? body["branch"].trim() || undefined : undefined;
    const label = typeof body["label"] === "string" ? body["label"].trim() || undefined : undefined;
    const checkoutPath = typeof body["path"] === "string" ? body["path"] || undefined : undefined;
    if (checkoutPath && !checkoutPath.startsWith("/")) return error("invalid_path", "path must be absolute", 400);
    const creating = path === "/api/worktree/create";
    if (creating && !branch) return error("missing_branch", "branch is required", 400);
    if (!creating && !branch && !checkoutPath) return error("missing_target", "path or branch is required", 400);
    const agent = creating ? body["agent"] as { kind?: unknown; name?: unknown; args?: unknown } | null | undefined : null;
    if (agent !== undefined && agent !== null && (typeof agent !== "object" || typeof agent.kind !== "string" || agent.kind.length === 0
      || (agent.name !== undefined && typeof agent.name !== "string")
      || (agent.args !== undefined && (!Array.isArray(agent.args) || !agent.args.every((arg) => typeof arg === "string"))))) {
      return error("invalid_agent", "agent.kind is required; agent.name must be a string and agent.args must be an array of strings", 400);
    }
    let checkout: Omit<WorktreeEntry, "open_workspace_id"> | undefined;
    if (creating) {
      const targetPath = checkoutPath ?? `/home/demo/.herdr/worktrees/${repo.repoName}/${branch}`;
      if (repo.checkouts.some((candidate) => candidate.path === targetPath || candidate.branch === branch)) return error("worktree_exists", "that branch or path already has a checkout; open it instead", 404);
      checkout = { path: targetPath, branch: branch!, label: label ?? branch!, is_linked_worktree: true, is_bare: false, is_detached: false, is_prunable: false };
      repo.branches.add(branch!);
      repo.checkouts.push(checkout);
    } else {
      checkout = repo.checkouts.find((candidate) => checkoutPath ? candidate.path === checkoutPath : candidate.branch === branch);
      if (!checkout) return error("worktree_not_found", "no such checkout", 404);
    }
    const openWorkspace = snapshot().workspaces.find((candidate) => candidate.worktree?.repo_key === repo.repoKey && candidate.worktree.checkout_path === checkout.path);
    const openPane = openWorkspace && snapshot().panes.find((pane) => pane.workspace_id === openWorkspace.workspace_id);
    if (openWorkspace && openPane) {
      return json({ workspace_id: openWorkspace.workspace_id, pane_id: openPane.pane_id, already_open: true, path: checkout.path, branch: checkout.branch } satisfies WorktreeOpened);
    }
    const made = createDemoWorkspace(checkout.path, label ?? checkout.label, typeof agent?.kind === "string" ? agent.kind : null, worktreeMetadata(repo, checkout.path));
    structureChanged();
    return json({ workspace_id: made.workspace_id, pane_id: made.pane_id, already_open: false, path: checkout.path, branch: checkout.branch, ...(agent ? { agent_started: made.agent_started } : {}) } satisfies WorktreeOpened);
  }
  if (path === "/api/workspace/prs" && method === "GET") {
    const firstWorkspace = snapshot().workspaces[0];
    const firstPane = firstWorkspace && snapshot().panes.find((pane) => pane.workspace_id === firstWorkspace.workspace_id);
    const response: PullRequestsOverviewResponse = {
      items: firstWorkspace ? [{
        repo: "ovis-sh/ovis",
        repo_name: "ovis",
        host: "github",
        number: 585,
        title: "feat(workspace): start workspaces from Git/Issue/PR URLs",
        url: "https://github.com/ovis-sh/ovis/pull/585",
        head_ref: "feat/github-585-clone-pr",
        base_ref: "main",
        draft: false,
        author: "demo",
        checks_state: "pass",
        checks_label: "1/1 passed",
        review_decision: "APPROVED",
        workspace_id: firstWorkspace.workspace_id,
        pane_id: firstPane?.pane_id ?? null,
        repo_workspace_id: firstWorkspace.workspace_id,
      }] : [],
      repos_checked: firstWorkspace ? 1 : 0,
      cli_warning: null,
    };
    return json(response);
  }
  if (path === "/api/workspace/github/status" && method === "GET") {
    return json({ gh: "found", accounts: [{ host: "github.com", login: "demo", active: true }] } satisfies GitHubCliStatus);
  }
  if (path === "/api/workspace/github/sign-in" && method === "POST") {
    // the demo PC has no shell to run gh in
    return error("demo_only", "The demo PC has no GitHub CLI to sign in with.", 409);
  }
  if (path === "/api/workspace/git-resolve" && method === "POST") {
    const body = await bodyOf(init, input);
    const raw = typeof body["input"] === "string" ? body["input"].trim() : "";
    if (!raw || !raw.includes("/")) return error("invalid_git_target", "Enter owner/repo or a valid GitHub, GitLab, or Git URL.", 400);
    const firstWorkspace = snapshot().workspaces[0];
    const firstPane = firstWorkspace && snapshot().panes.find((pane) => pane.workspace_id === firstWorkspace.workspace_id);
    const response: GitResolveResponse = {
      kind: "repo",
      host: "github",
      host_name: "GitHub",
      repo: "ovis-sh/ovis",
      repo_name: "ovis",
      clone_url: "https://github.com/ovis-sh/ovis.git",
      ssh_url: "git@github.com:ovis-sh/ovis.git",
      suggested_dir: "~/workspace/ovis",
      existing: firstWorkspace ? { workspace_id: firstWorkspace.workspace_id, label: firstWorkspace.label, cwd: firstPane?.cwd ?? "/home/demo/ovis" } : null,
      cli_warning: null,
    };
    return json(response);
  }
  if (path === "/api/workspace/clone" && method === "POST") {
    const body = await bodyOf(init, input);
    const targetDir = typeof body["target_dir"] === "string" && body["target_dir"].trim() ? body["target_dir"].trim() : "/home/demo/workspace/ovis";
    const response: WorkspaceCloneResponse = { path: targetDir, cloned_via: "https", already_existed: false };
    return json(response);
  }
  return paneRoute(url, method, init, input);
}

interface DemoSubscription { endpoint: string; keys: { p256dh: string; auth: string } }
const pushRegistry = new Map<string, { keys: DemoSubscription["keys"]; status: PushSubscriptionStatus }>();
const FIXTURE_STATUS = new Map([DEMO_PUSH.retired, DEMO_PUSH.refused].map((fixture) => [fixture.subscription.endpoint, fixture]));
const sameKeys = (a: DemoSubscription["keys"], b: DemoSubscription["keys"]): boolean => a.p256dh === b.p256dh && a.auth === b.auth;

function parseDemoSubscription(value: unknown): DemoSubscription | null {
  const { endpoint, keys } = (value ?? {}) as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  if (typeof endpoint !== "string" || !endpoint.startsWith("https://") || typeof keys?.p256dh !== "string" || typeof keys.auth !== "string") return null;
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

async function pushRoute(path: string, method: string, init: RequestInit | undefined): Promise<Response> {
  if (path === "/api/push") return method === "GET" ? json({ public_key: DEMO_PUSH.publicKey }) : error("method_not_allowed", `${method} is not supported on ${path}`, 400);
  if (path !== "/api/push/subscribe" && path !== "/api/push/test" && path !== "/api/push/status") return error("demo", `${method} ${path} is not part of the demo`, 404);
  const body = (typeof init?.body === "string" ? JSON.parse(init.body) : {}) as { subscription?: unknown; endpoint?: unknown };
  const gone = () => error("subscription_gone", "the push service retired this subscription; subscribe again", 410);
  const notFound = () => error("subscription_not_found", "this device is not subscribed", 404);
  if (path === "/api/push/subscribe" && method === "POST") {
    const subscription = parseDemoSubscription(body.subscription);
    if (!subscription) return error("invalid_subscription", "subscription needs an https endpoint and p256dh/auth keys", 400);
    if (subscription.endpoint === DEMO_PUSH.retired.subscription.endpoint) return gone();
    const fixture = FIXTURE_STATUS.get(subscription.endpoint);
    const known = pushRegistry.get(subscription.endpoint);
    pushRegistry.set(subscription.endpoint, { keys: subscription.keys, status: known && sameKeys(known.keys, subscription.keys) ? known.status
      : fixture && sameKeys(fixture.subscription.keys, subscription.keys) ? fixture.status : { registered: true, last_success_at: null, last_failure_at: null, last_failure: null } });
    return noContent();
  }
  if (path === "/api/push/subscribe" && method === "DELETE") {
    if (typeof body.endpoint === "string") pushRegistry.delete(body.endpoint);
    return noContent();
  }
  if (path === "/api/push/test" && method === "POST") {
    if (typeof body.endpoint !== "string") return error("missing_endpoint", "endpoint is required", 400);
    if (body.endpoint === DEMO_PUSH.retired.subscription.endpoint) return gone();
    const known = pushRegistry.get(body.endpoint);
    if (!known) return notFound();
    known.status = { ...known.status, registered: true, last_success_at: new Date().toISOString() };
    return noContent();
  }
  if (path === "/api/push/status" && method === "POST") {
    const subscription = parseDemoSubscription(body.subscription);
    if (!subscription) return error("invalid_subscription", "subscription needs an https endpoint and p256dh/auth keys", 400);
    const known = pushRegistry.get(subscription.endpoint);
    if (known) return sameKeys(known.keys, subscription.keys) ? noStore(known.status) : notFound();
    // the retired fixture answers like a server's tombstone: its owner, holding its keys, and nobody else
    const fixture = FIXTURE_STATUS.get(subscription.endpoint);
    if (fixture && !fixture.status.registered && sameKeys(fixture.subscription.keys, subscription.keys)) return noStore(fixture.status);
    return notFound();
  }
  return error("method_not_allowed", `${method} is not supported on ${path}`, 400);
}

/** Settings → Alerts → Also send to: kept in this page only, and never posted anywhere. */
const NO_WEBHOOK: AlertWebhookView = { configured: false, preset: null, target: null, chat_id: null, alerts: DEFAULT_ALERTS, link: true, reachable_link: false, last_success_at: null, last_failure_at: null, last_error: null };
let demoWebhook: AlertWebhookView = NO_WEBHOOK;
const demoMask = (preset: string, secret: string): string => { if (preset === "telegram") return "…"; try { return `${new URL(secret).host}/…`; } catch { return "…"; } };

function alertWebhookRoute(path: string, method: string, init: RequestInit | undefined): Response {
  if (path === "/api/alerts/webhook/test" && method === "POST") {
    if (!demoWebhook.configured) return error("webhook_not_configured", "no destination is set", 404);
    demoWebhook = { ...demoWebhook, last_success_at: new Date().toISOString(), last_error: null };
    return noContent();
  }
  if (path !== "/api/alerts/webhook") return error("method_not_allowed", `${method} is not supported on ${path}`, 400);
  if (method === "GET") return noStore(demoWebhook);
  if (method === "DELETE") { demoWebhook = NO_WEBHOOK; return noContent(); }
  if (method !== "PUT") return error("method_not_allowed", `${method} is not supported on ${path}`, 400);
  const body = (typeof init?.body === "string" ? JSON.parse(init.body) : {}) as Partial<AlertWebhookSave>;
  const preset = body.preset;
  if (!preset || !(ALERT_WEBHOOK_PRESETS as readonly string[]).includes(preset)) return error("invalid_webhook", "unknown destination", 400);
  const secret = preset === "telegram" ? body.token : body.url;
  const same = demoWebhook.configured && demoWebhook.preset === preset;
  if (!secret && !same) return error("invalid_webhook", preset === "telegram" ? "a bot token is required" : "a URL is required", 400);
  demoWebhook = { ...NO_WEBHOOK, configured: true, preset, target: secret ? demoMask(preset, secret) : demoWebhook.target,
    chat_id: preset === "telegram" ? body.chat_id ?? (same ? demoWebhook.chat_id : null) : null, alerts: body.alerts ?? demoWebhook.alerts,
    link: body.link ?? (same ? demoWebhook.link : true),
    reachable_link: demoWebhook.reachable_link || !/^(?:localhost|.+\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\])\.?$/i.test(location.hostname) };
  return noStore(demoWebhook);
}

declare const __APP_VERSION__: string;

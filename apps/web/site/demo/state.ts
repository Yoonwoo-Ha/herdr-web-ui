/**
 * The demo's session: the PC in the roster, its panes, tabs, workspaces and layouts, their agents'
 * chats and statuses, and the machine events and socket fan-out that report a change.
 */
import type { AgentIntegration, AgentStatus, ConversationTurn, Machine, MachineEvent, OmoTask, PaneBackgroundAgentDetail, PlanStep, SecuritySummary, ServerMessage, SessionSnapshot, WorkspaceInfo, WorktreeEntry } from "../../../../packages/protocol/protocol.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import { OVIS_CLAUDE_SOURCE } from "../../../../packages/protocol/live-session.ts";
import { nextTabLabels, normalizeThemeChange, preferencesConflict, preferencesPutBody, type SharedPreferences } from "../../../../packages/protocol/preferences.ts";
import { closeLayoutPane, splitLayout } from "../../src/lib/layoutTree.ts";
import { rollupStatus } from "../../src/lib/status.ts";
import { movedTabOrder } from "../../src/lib/tabOrder.ts";
import { CHATS, DEMO_HC_VERSION, DEMO_IMPORTED_THEME, PROMPT, SPECS, type DemoSpec } from "./fixtures.ts";
import { DemoHistory } from "./history.ts";
import machinesFixture from "./fixtures/machines.json";
import panesFixture from "./fixtures/panes.json";
import { error, json } from "./respond.ts";
import type { DemoSocket } from "./socket.ts";

export const STREAM_DEMO = new URLSearchParams(location.search).get("streamDemo") === "1";
const DEMO_RUNTIME = { serving: "herdr" as const, source: "detected" as const, tui: { installed: true, running: true }, locked: null, default_runtime: "herdr-core" as const };
export const DEMO_RUNTIME_FACTS = new URLSearchParams(location.search).get("demo_runtime") === "both"
  ? { herdr_runtime: { ...DEMO_RUNTIME, app_installed: true, switch_to: "herdr-core" as const }, herdr_core: { version: DEMO_HC_VERSION, session: "default", running: true } }
  : { herdr_runtime: { ...DEMO_RUNTIME, app_installed: false, switch_to: null } };
const DEMO_SECURITY_AT_LOAD = new URLSearchParams(location.search).get("demo_security") ?? "known";
export const demoSecurity = (): string => {
  try { return sessionStorage.getItem("ovis:demo-security") ?? DEMO_SECURITY_AT_LOAD; } catch { return DEMO_SECURITY_AT_LOAD; }
};
export const DEMO_SECURITY_FACTS: Record<string, SecuritySummary> = {
  known: { token_configured: true, pairing_gate: "closed", bind_scope: "loopback", observed_ingress: "tailscale", public_exposure: "unknown" },
  watch: { token_configured: true, pairing_gate: "closed", bind_scope: "loopback", observed_ingress: "tailscale", public_exposure: "unknown" },
  unknown: { token_configured: false, pairing_gate: "open", bind_scope: "other", observed_ingress: "unknown", public_exposure: "unknown" },
  proxy: { token_configured: false, pairing_gate: "open", bind_scope: "loopback", observed_ingress: "proxy", public_exposure: "unknown" },
  gated: { token_configured: false, pairing_gate: "closed", bind_scope: "other", observed_ingress: "direct", public_exposure: "unknown" },
  funnel: { token_configured: true, pairing_gate: "closed", bind_scope: "loopback", observed_ingress: "funnel", public_exposure: "observed" },
  tailnet: { token_configured: true, pairing_gate: "closed", bind_scope: "tailnet", observed_ingress: "direct", public_exposure: "unknown" },
  unavailable: { token_configured: false, pairing_gate: "unavailable", bind_scope: "other", observed_ingress: "direct", public_exposure: "unknown" },
};
export const histories = new Map<string, DemoHistory>();
export const terminalGrids = new Map<string, { cols: number; rows: number }>();
export const heldCopyResends = new Map<string, { text: string; reply: Extract<ServerMessage, { type: "submit-result" }>; at: number }>();
export const HELD_RECEIPT_MS = 10 * 60 * 1000;
export const heldReceipts = new Map<string, { paneId: string; at: number }>();
/** a pane that closes takes its held receipts with it: a later pane given its ID is another pane */
export const forgetHeldReceipts = (paneId: string): void => { for (const [id, receipt] of heldReceipts) if (receipt.paneId === paneId) heldReceipts.delete(id); };
export const demoGrid = (paneId: string) => terminalGrids.get(paneId) ?? { cols: 80, rows: 24 };
export function redrawHistory(paneId: string): void {
  for (const socket of sockets) socket.renderHistory(paneId);
}
export const PROMPT_ANSWER_TURN_MS = 2600;
export const CHAT_ANSWER_MS = 2400;
export const OUTCOME_PREVIEW_MS = 600;
export const MAX_FRAME_GAP_MS = 500;
export const integrationsFixture: AgentIntegration[] = [
  ["pi", "pi", true, "not_installed"], ["omp", "omp", false, "not_installed"], ["claude", "claude", true, "current"],
  ["codex", "codex", true, "outdated"], ["copilot", "copilot", false, "not_installed"], ["opencode", "opencode", true, "not_installed"],
  ["cursor", "cursor-agent", false, "not_installed"], ["antigravity_cli", "agy", false, "not_installed"],
].map(([target, command, available, state]) => ({ target: target as string, label: (target as string).replace("_", "-"), command: command as string, available: available as boolean, state: state as string }));

export type Pane = SessionSnapshot["panes"][number];
export type SseListener = (event: MessageEvent) => void;


const DEMO_USAGE_MODE = new URLSearchParams(location.search).get("demo_usage");
const DEMO_LANG = new URLSearchParams(location.search).get("demo_lang");

export const machines: Machine[] = structuredClone(machinesFixture.machines as Machine[]);
if (DEMO_USAGE_MODE === "multi-pc") {
  machines[0]!.name = "macbook-pro";
  machines.push(
    { id: "home-server", name: "home-server", kind: "ssh", server_id: "11111111111111111111111111111111", enabled: true, state: "connected", error: null, snapshot: null },
    { id: "winvm", name: "winvm", kind: "ssh", server_id: "22222222222222222222222222222222", enabled: true, state: "disconnected", error: null, snapshot: null },
  );
}
export const local = machines[0]!;
export const snapshot = (): SessionSnapshot => local.snapshot!;
const FINISH_EPOCH = new URLSearchParams(location.search).get("demo_finish_epoch");
for (const machine of machines) if (machine.snapshot) {
  machine.snapshot.finish_epoch = FINISH_EPOCH ?? crypto.randomUUID();
  machine.snapshot.herdr_lifetime = `demo-${machine.id}`;
  for (const pane of machine.snapshot.panes) {
    pane.finish_id = pane.agent_status === "done" ? 1 : 0;
    const streamReadyPane = STREAM_DEMO && (
      (pane.pane_id === (panesFixture as Record<string, string>).web && pane.agent_status === "blocked")
      || (pane.pane_id === (panesFixture as Record<string, string>).api && pane.agent_status === "working")
    );
    if (streamReadyPane) {
      pane.agent_status = "idle";
      const agent = machine.snapshot.agents.find((entry) => entry.pane_id === pane.pane_id);
      if (agent) agent.agent_status = "idle";
      const tab = machine.snapshot.tabs.find((entry) => entry.tab_id === pane.tab_id);
      if (tab) tab.agent_status = "idle";
      const ws = machine.snapshot.workspaces.find((entry) => entry.workspace_id === pane.workspace_id);
      if (ws) ws.agent_status = "idle";
    }
  }
}
export const keyOfPane = new Map<string, string>(Object.entries(panesFixture as Record<string, string>).map(([key, paneId]) => [paneId, key]));
export const chats = new Map<string, { turns: ConversationTurn[]; metadata: { model: string; reasoning_effort: string } }>(
  Object.entries(CHATS).map(([key, chat]) => [key, structuredClone(chat)]),
);
{
  const stamps = [...chats.values()].flatMap((chat) => chat.turns.flatMap((turn) => [turn.ts, turn.end_ts].filter((v): v is string => typeof v === "string")));
  const newest = Math.max(...stamps.map((v) => Date.parse(v)));
  const shift = Date.now() - 3 * 60_000 - newest;
  for (const chat of chats.values()) for (const turn of chat.turns) {
    if (turn.ts) turn.ts = new Date(Date.parse(turn.ts) + shift).toISOString();
    if (turn.end_ts) turn.end_ts = new Date(Date.parse(turn.end_ts) + shift).toISOString();
    const last = turn.parts.at(-1);
    if (turn.role === "assistant" && turn.end_ts && last?.kind === "text") last.phase = "final_answer";
  }
  if (STREAM_DEMO) {
    const apiTurn = chats.get("api")?.turns.at(-1);
    if (apiTurn && apiTurn.role === "assistant" && !apiTurn.end_ts) apiTurn.end_ts = new Date(Date.now() - 2 * 60_000).toISOString();
  }
}
export let promptId = PROMPT.id;
let nextWorkspace = 100;
export const replying = new Set(snapshot().panes.filter((pane) => pane.agent && pane.agent_status === "working").map((pane) => pane.pane_id));
/** herdr's state_change_seq: one counter per session, bumped on every agent state change */
let stateSeq = Math.max(0, ...(local.snapshot?.agents ?? []).map((agent) => agent.state_change_seq ?? 0));
const nextStateSeq = (): number => ++stateSeq;
/** herdr lists an agent pane under `agents` too, with the counter the sidebar's Activity order reads */
const agentTemplate = local.snapshot?.agents[0] ? structuredClone(local.snapshot.agents[0]) : null;
function selectDemoClaude(pane: Pane): void {
  if (pane.agent !== "claude" || pane.agent_session?.source === OVIS_CLAUDE_SOURCE) return;
  pane.agent_session = {
    agent: "claude", kind: "id", source: OVIS_CLAUDE_SOURCE,
    value: pane.agent_session?.value ?? crypto.randomUUID(), selection: crypto.randomUUID(),
  };
}

export function addAgent(pane: Pane): void {
  selectDemoClaude(pane);
  pane.finish_id = pane.agent_status === "done" ? 1 : 0;
  const snap = snapshot();
  if (!pane.agent || !agentTemplate || snap.agents.some((agent) => agent.pane_id === pane.pane_id)) return;
  snap.agents.push({ ...structuredClone(agentTemplate), pane_id: pane.pane_id, tab_id: pane.tab_id, workspace_id: pane.workspace_id, terminal_id: pane.terminal_id,
    // AgentInfo is pinned to herdr's own type (apps/host/herdr/legacy/herdr-api.compat.test.ts); a pane's unset cwd is left out of the JSON either way
    agent: pane.agent, agent_session: pane.agent_session ?? null, agent_status: pane.agent_status, cwd: pane.cwd as string | null, foreground_cwd: pane.foreground_cwd as string | null, state_change_seq: nextStateSeq() });
}

export const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
export const planSteps: PlanStep[] = [
  { id: "1", label: "Trace replayed requests", active: null, status: "completed", blocked_by: [], owner: null, started_at: ago(8), ended_at: ago(6) },
  { id: "2", label: "Count idempotent replays", active: "Adding the replay metric", status: "in_progress", blocked_by: ["1"], owner: null, started_at: ago(5), ended_at: null },
  { id: "3", label: "Cover the metric with tests", active: null, status: "pending", blocked_by: ["2"], owner: null, started_at: null, ended_at: null },
];
/** herdr lays a new tab out as its one pane over the whole area: the demo's layout for it, so the layout operations find the pane. */
export function addDemoLayout(workspaceId: string, tabId: string, paneId: string): void {
  const area = { x: 0, y: 0, width: 120, height: 40 };
  snapshot().layouts.push({ workspace_id: workspaceId, tab_id: tabId, zoomed: false, area, focused_pane_id: paneId, panes: [{ pane_id: paneId, focused: true, rect: { ...area } }], splits: [] });
}

interface DemoRepository {
  repoKey: string;
  repoName: string;
  repoRoot: string;
  branches: Set<string>;
  checkouts: Array<Omit<WorktreeEntry, "open_workspace_id">>;
}
export const repositories = new Map<string, DemoRepository>();
export function repositoryAt(path: string): DemoRepository {
  const repoKey = `demo:${path}`;
  let repo = repositories.get(repoKey);
  if (!repo) {
    repo = { repoKey, repoName: path.split("/").filter(Boolean).pop() ?? "project", repoRoot: path, branches: new Set(["main"]), checkouts: [{ path, branch: "main", label: "main", is_linked_worktree: false, is_bare: false, is_detached: false, is_prunable: false }] };
    repositories.set(repoKey, repo);
  }
  return repo;
}
export function worktreeMetadata(repo: DemoRepository, path = repo.repoRoot): NonNullable<WorkspaceInfo["worktree"]> {
  return { repo_key: repo.repoKey, repo_name: repo.repoName, repo_root: repo.repoRoot, checkout_path: path, is_linked_worktree: path !== repo.repoRoot };
}

function layOutRoster(): void {
  const snap = snapshot();
  const paneTemplate = snap.panes.find((pane) => pane.agent) ?? snap.panes[0];
  const tabTemplate = snap.tabs[0];
  const workspaceTemplate = snap.workspaces[0];
  if (!paneTemplate || !tabTemplate || !workspaceTemplate) return;
  const named = new Set(SPECS.map((spec) => spec.key));
  const dropped = new Set(snap.panes.filter((pane) => !named.has(keyOfPane.get(pane.pane_id) ?? "")).map((pane) => pane.workspace_id));
  if (dropped.size > 0) {
    snap.panes = snap.panes.filter((pane) => !dropped.has(pane.workspace_id));
    snap.tabs = snap.tabs.filter((tab) => !dropped.has(tab.workspace_id));
    snap.workspaces = snap.workspaces.filter((workspace) => !dropped.has(workspace.workspace_id));
    snap.layouts = snap.layouts.filter((layout) => !dropped.has(layout.workspace_id));
    snap.agents = snap.agents.filter((agent) => !dropped.has(agent.workspace_id));
  }
  const paneOfKey = (key: string) => snap.panes.find((pane) => keyOfPane.get(pane.pane_id) === key);
  const pathOf = (spec: DemoSpec): string => {
    const parent = spec.worktreeOf ? SPECS.find((candidate) => candidate.key === spec.worktreeOf) : undefined;
    return parent ? `/home/demo/.herdr/worktrees/${parent.label}/${spec.label}` : `/home/demo/${spec.label}`;
  };
  for (const spec of SPECS) {
    if (paneOfKey(spec.key)) continue;
    const recordedId = (panesFixture as Record<string, string>)[spec.key];
    const id = recordedId?.split(":")[0] ?? `w${(nextWorkspace++).toString(36)}`;
    const paneId = recordedId ?? `${id}:p1`;
    const pane: Pane = { ...structuredClone(paneTemplate), pane_id: paneId, tab_id: `${id}:t1`, terminal_id: `${id}:term`, workspace_id: id, focused: false, agent: spec.agent, agent_status: spec.agent ? spec.state ?? "idle" : "unknown", revision: 1 };
    snap.panes.push(pane);
    addAgent(pane);
    snap.tabs.push({ ...structuredClone(tabTemplate), tab_id: pane.tab_id, workspace_id: id, number: 1, label: "1", agent_status: pane.agent_status, focused: false, pane_count: 1 });
    snap.workspaces.push({ ...structuredClone(workspaceTemplate), workspace_id: id, active_tab_id: pane.tab_id, agent_status: pane.agent_status, focused: false, pane_count: 1, tab_count: 1 });
    addDemoLayout(id, pane.tab_id, paneId);
    keyOfPane.set(paneId, spec.key);
  }
  for (const spec of SPECS) {
    const pane = paneOfKey(spec.key)!;
    const parent = spec.tabOf ? paneOfKey(spec.tabOf) : undefined;
    const cwd = pathOf(parent ? SPECS.find((candidate) => candidate.key === spec.tabOf)! : spec);
    Object.assign(pane, { label: spec.title, cwd, foreground_cwd: cwd });
    const agent = snap.agents.find((entry) => entry.pane_id === pane.pane_id);
    if (agent) Object.assign(agent, { cwd, foreground_cwd: cwd });
    const workspace = snap.workspaces.find((candidate) => candidate.workspace_id === pane.workspace_id)!;
    if (!parent) {
      workspace.label = spec.label;
      continue;
    }
    const tab = snap.tabs.find((candidate) => candidate.tab_id === pane.tab_id)!;
    if (pane.workspace_id === parent.workspace_id) {
      tab.label = spec.label;
      continue;
    }
    const own = pane.workspace_id;
    const into = parent.workspace_id;
    const number = snap.tabs.filter((tab) => tab.workspace_id === into).length + 1;
    const tabId = `${into}:t${number}`;
    const layout = snap.layouts.find((candidate) => candidate.tab_id === pane.tab_id);
    Object.assign(tab, { tab_id: tabId, workspace_id: into, number, label: spec.label, focused: false });
    if (layout) Object.assign(layout, { tab_id: tabId, workspace_id: into });
    Object.assign(pane, { tab_id: tabId, workspace_id: into, focused: false });
    if (agent) Object.assign(agent, { tab_id: tabId, workspace_id: into });
    snap.workspaces = snap.workspaces.filter((candidate) => candidate.workspace_id !== own);
    const host = snap.workspaces.find((candidate) => candidate.workspace_id === into)!;
    host.tab_count = number;
    host.pane_count = snap.panes.filter((candidate) => candidate.workspace_id === into).length;
  }
  const rank = (workspaceId: string) => SPECS.findIndex((spec) => paneOfKey(spec.key)?.workspace_id === workspaceId && !spec.tabOf);
  snap.workspaces.sort((a, b) => rank(a.workspace_id) - rank(b.workspace_id));
  snap.workspaces.forEach((workspace, index) => { workspace.number = index + 1; });
  for (const spec of SPECS) {
    if (spec.tabOf) continue;
    const workspace = snap.workspaces.find((candidate) => candidate.workspace_id === paneOfKey(spec.key)!.workspace_id)!;
    const parent = spec.worktreeOf ? SPECS.find((candidate) => candidate.key === spec.worktreeOf) : undefined;
    const repo = repositoryAt(pathOf(parent ?? spec));
    if (spec.worktreeOf && spec.branch) {
      const path = pathOf(spec);
      repo.branches.add(spec.branch);
      repo.checkouts.push({ path, branch: spec.branch, label: spec.label, is_linked_worktree: true, is_bare: false, is_detached: false, is_prunable: false });
      workspace.worktree = worktreeMetadata(repo, path);
    } else workspace.worktree = worktreeMetadata(repo);
  }
}
layOutRoster();
for (const pane of snapshot().panes) {
  selectDemoClaude(pane);
  const agent = snapshot().agents.find(entry => entry.pane_id === pane.pane_id);
  if (agent && pane.agent === "claude") agent.agent_session = pane.agent_session ?? null;
  if (keyOfPane.get(pane.pane_id) === "api") Object.assign(pane, { plan: { done: 1, total: planSteps.length, current: "Adding the replay metric" } });
}

const minutesAgo = (minutes: number, seconds = 0): string => new Date(Date.now() - minutes * 60_000 - seconds * 1000).toISOString();
export const BACKGROUND_TASKS: OmoTask[] = [
  { id: "demo-review", title: "Review the retry test for timing assumptions", category: "reviewer", model: "claude-opus-5-5", status: "running", started_at: minutesAgo(4), ended_at: null, turns: 3, tool_calls: 4, tokens: 48_120, detail_kind: "claude-subagent" },
  { id: "demo-flaky-run", title: "Run the retry test twenty times", category: "shell", model: null, status: "running", started_at: minutesAgo(1, 30), ended_at: null, turns: null, tool_calls: null, tokens: null, detail_kind: null },
  { id: "demo-lexer", title: "Check the lexer for the same race", category: "explorer", model: "claude-opus-5-5", status: "completed", started_at: minutesAgo(25), ended_at: minutesAgo(20), turns: 2, tool_calls: 3, tokens: 21_400, detail_kind: "claude-subagent" },
];
for (const pane of snapshot().panes) if (keyOfPane.get(pane.pane_id) === "flaky") Object.assign(pane, { background_tasks: 2 });
export const BACKGROUND_PROMPT = "Review test/retry.test.ts for assumptions about timing: the test fails one run in ten on CI. Report what races, and propose the smallest change that makes it deterministic.";
export const BACKGROUND_EVENTS: PaneBackgroundAgentDetail["events"] = [
  { kind: "text", text: "Reading the test and the retry helper it exercises first.", at: minutesAgo(3, 55) },
  { kind: "tool", text: 'Read {"file_path":"test/retry.test.ts"}', at: minutesAgo(3, 54) },
  { kind: "tool", text: 'Read {"file_path":"src/retry.ts"}', at: minutesAgo(3, 51) },
  { kind: "text", text: "The test waits 50 ms for the second attempt, but the backoff is 40 ms plus jitter of up to 20 ms: one run in ten the retry lands after the assertion.\n\nChecking whether the jitter can be injected.", at: minutesAgo(3, 30) },
  { kind: "tool", text: 'Grep {"pattern":"jitter","path":"src","output_mode":"content"}', at: minutesAgo(3, 29) },
];
export const BACKGROUND_MORE: PaneBackgroundAgentDetail["events"] = [
  { kind: "text", text: "The jitter comes from Math.random inside backoff(): injecting a clock and a random source makes the test deterministic without touching the retry policy.", at: minutesAgo(3, 10) },
  { kind: "tool", text: 'Edit {"file_path":"src/retry.ts","old_string":"const jitter = Math.random() * 20;","new_string":"const jitter = random() * 20;"}', at: minutesAgo(3, 5) },
  { kind: "tool", text: 'Bash {"command":"bun test test/retry.test.ts","description":"Run the retry test once"}', at: minutesAgo(2, 50) },
  { kind: "text", text: "Passing with the injected source. Running it twenty times in the background to be sure.", at: minutesAgo(2, 40) },
];


export const sseListeners = new Set<SseListener>();
export const sockets = new Set<DemoSocket>();
const conversationVersions = new Map<string, number>();

// herdr names an unnamed tab by its place in the row and moves that name up when an earlier tab
// closes; a renamed tab keeps its name.
export const autoTabs = new Set<string>();
export function relabelAutoTabs(workspaceId: string): void {
  const live = new Set(snapshot().tabs.map((tab) => tab.tab_id));
  for (const id of autoTabs) if (!live.has(id)) autoTabs.delete(id);
  let place = 0;
  for (const tab of snapshot().tabs) {
    if (tab.workspace_id !== workspaceId) continue;
    place += 1;
    if (autoTabs.has(tab.tab_id)) tab.label = String(place);
  }
}

export function emitSse(event: MachineEvent): void {
  const message = new MessageEvent("message", { data: JSON.stringify(event) });
  for (const listener of sseListeners) listener(message);
}

const DEMO_THEME = new URLSearchParams(location.search).get("demo_theme");
export let preferences: SharedPreferences = DEMO_THEME === "imported"
  ? { revision: 1, settings: { customThemes: DEMO_IMPORTED_THEME }, muted_panes: [] }
  : DEMO_USAGE_MODE === "multi-pc"
    ? { revision: 1, settings: { showUsage: true, usageCount: "left", usageSort: "remaining", usageSource: "*", ...(DEMO_LANG ? { language: DEMO_LANG } : {}) }, muted_panes: [] }
    : { revision: 0, settings: {}, muted_panes: [] };

export function changePreferences(raw: unknown): Response {
  const change = preferencesPutBody(raw);
  if (change === null) return error("invalid_body", "Send { settings: object, pins?: string[], muted_panes?: string[], tab_labels?: { [pane|terminal]: string }, tab_labels_removed?: string[], expected_revision?: non-negative safe integer }", 400);
  if (change.expected_revision !== undefined && change.expected_revision !== preferences.revision) {
    return json(preferencesConflict(preferences), 409, { "cache-control": "no-store" });
  }
  const { settings } = normalizeThemeChange(preferences.settings, change);
  const pins = change.pins ?? preferences.pins;
  const merged = { ...preferences.settings, ...settings };
  const labels = nextTabLabels(preferences.tab_labels, change, merged);
  const kept = labels !== undefined && Object.keys(labels).length > 0 ? labels : undefined;
  preferences = { revision: preferences.revision + 1, settings: merged, ...(pins === undefined ? {} : { pins }), muted_panes: change.muted_panes ?? preferences.muted_panes ?? [], ...(kept === undefined ? {} : { tab_labels: kept }) };
  emitSse({ type: "preferences", preferences });
  return json(preferences, 200, { "cache-control": "no-store" });
}

export function paneOf(paneId: string): Pane | undefined {
  return snapshot().panes.find((pane) => pane.pane_id === paneId);
}

export function setStatus(paneId: string, status: AgentStatus, failed = false): void {
  const pane = paneOf(paneId);
  if (!pane) return;
  if (failed) pane.turn_failed = true; else delete pane.turn_failed;
  if (status === "done" && pane.agent_status !== "done") pane.finish_id = (pane.finish_id ?? 0) + 1;
  pane.agent_status = status;
  // as herdr does, every state change bumps the session's counter on the pane's agent
  const agent = snapshot().agents.find((entry) => entry.pane_id === paneId);
  if (agent) Object.assign(agent, { agent_status: status, state_change_seq: nextStateSeq() });
  const snap = snapshot();
  const own = snap.panes.filter(other => other.workspace_id === pane.workspace_id);
  const workspace = snap.workspaces.find(row => row.workspace_id === pane.workspace_id);
  const tab = snap.tabs.find(row => row.tab_id === pane.tab_id);
  if (workspace) workspace.agent_status = rollupStatus(own.map(other => other.agent_status));
  if (tab) tab.agent_status = rollupStatus(own.filter(other => other.tab_id === pane.tab_id).map(other => other.agent_status));
  const message: ServerMessage = { type: "pane-status", pane_id: paneId, agent_status: status, finish_id: pane.finish_id, finish_epoch: snapshot().finish_epoch, ...(failed ? { turn_failed: true as const } : {}) };
  emitSse({ type: "machine-message", machine_id: local.id, message });
  for (const socket of sockets) socket.push(message);
}

export function conversationChanged(paneId: string): void {
  const revision = (conversationVersions.get(paneId) ?? 0) + 1;
  conversationVersions.set(paneId, revision);
  for (const socket of sockets) socket.push({ type: "conversation-changed", pane_id: paneId, signature: `demo:${revision}` });
}

export function conversationDelta(paneId: string, frame: Omit<Extract<ServerMessage, { type: "conversation-delta" }>, "type" | "pane_id">): void {
  for (const socket of sockets) socket.push({ type: "conversation-delta", pane_id: paneId, ...frame });
}

export const DELTA_STREAM_AGENTS = new Set(["codex", "gemini", "opencode", "gjc", "copilot", "agy", "kimi", "kiro", "qwen"]);

export function demoAnswerText(agent: string, userText: string): string {
  const base = `This is the demo, so nothing ran. In the real app that message went to ${agent} in this pane, and its answer would be written here as it arrives, with its commands and edits folded above it.`;
  if (!STREAM_DEMO) return base;
  const mode = DELTA_STREAM_AGENTS.has(agent) ? "A reply as it arrives" : "A reply when it is ready";
  const topic = userText.trim().slice(0, 60) || "how replies appear";
  return [
    `### ${mode}`,
    "",
    `Here is a sample reply about **"${topic}"**. ${base}`,
    "",
    "### Follow at your own pace",
    "",
    "Stay at the end of the chat to follow the answer, or scroll up to keep reading where you were. The button above the composer takes you back to the latest message.",
    "",
    "```ts",
    'const steps = ["Read the request", "Work through the details", "Share the result"];',
    "```",
    "",
    "| Step | What you see |",
    "| --- | --- |",
    "| Working | The latest progress in the chat |",
    "| Finished | The full reply, ready to copy or revisit |",
  ].join("\n");
}

export function chunkStreamText(text: string, targetChunks: number): string[] {
  const tokens = text.match(/\S+\s*|\s+/g) ?? [text];
  if (tokens.length <= targetChunks) return tokens;
  const perChunk = Math.ceil(tokens.length / targetChunks);
  const chunks: string[] = [];
  for (let i = 0; i < tokens.length; i += perChunk) chunks.push(tokens.slice(i, i + perChunk).join(""));
  return chunks;
}

interface DemoOrder { epoch: string; seq: number; legacy: boolean; accepted: string; cached: SessionSnapshot | null }
const orders = new Map<string, DemoOrder>();
export function orderOf(machineId: string): DemoOrder {
  let order = orders.get(machineId);
  if (!order) { const epoch = crypto.randomUUID(); order = { epoch, seq: 0, legacy: false, accepted: epoch, cached: null }; orders.set(machineId, order); }
  return order;
}
/** the panes called as a project's Collie on this PC */
export const collies = new Set<string>();
/** As the host (apps/host/core/collies.ts): of two in one project, after a tab was moved there, the one called last. */
function collieOfEach({ panes, workspaces }: SessionSnapshot): string[] {
  const byProject = new Map<string, string>();
  for (const id of collies) {
    const pane = panes.find((each) => each.pane_id === id);
    const workspace = pane && workspaces.find((each) => each.workspace_id === pane.workspace_id);
    if (workspace) byProject.set(workspace.worktree?.repo_key ?? workspace.workspace_id, id);
  }
  return [...byProject.values()];
}
export function readSnapshot(machine: Machine): SessionSnapshot | null {
  if (!machine.snapshot) return null;
  const order = orderOf(machine.id);
  if (order.legacy) return structuredClone(machine.snapshot);
  return { ...structuredClone(machine.snapshot), collies: collieOfEach(machine.snapshot), order_epoch: order.epoch, read_seq: order.seq };
}
export function readRoster(): Machine[] {
  return machines.map((machine) => {
    const order = orderOf(machine.id);
    const { source_boot_id: _proof, ...withoutId } = machine;
    const rest = machine.kind === "local" ? { ...withoutId, server_id: demoRelayServerId() } : withoutId;
    if (order.legacy) return { ...rest, snapshot: readSnapshot(machine) };
    if (order.epoch !== order.accepted) return { ...rest, snapshot: structuredClone(order.cached), source_boot_id: order.accepted };
    order.cached = readSnapshot(machine);
    return { ...rest, snapshot: structuredClone(order.cached), source_boot_id: order.accepted };
  });
}
type VerifyMode = "answer" | "proof-only" | "hold" | "refuse";
interface Admission { inflight: Promise<VerifyMode> | null; lastStart: number | null }
const admissions = new Map<string, Admission>();
const admissionOf = (machineId: string): Admission => {
  let admission = admissions.get(machineId);
  if (!admission) { admission = { inflight: null, lastStart: null }; admissions.set(machineId, admission); }
  return admission;
};
export const orderControl = {
  held: [] as Machine[][],
  cachedGets: [] as Machine[][],
  holdGets: false,
  gets: [] as (() => void)[],
  failAfter: null as number | null,
  clock: 0,
  holdSse: false,
  holdMoves: false,
  moves: [] as (() => void)[],
  verifyMode: "answer" as VerifyMode,
  verifies: [] as { machineId: string; release(mode?: VerifyMode): void }[],
  log: [] as { kind: string; machine_id?: string; epoch?: string | undefined; seq?: number | undefined; at: number }[],
};
export function note(kind: string, detail: { machine_id?: string; epoch?: string | undefined; seq?: number | undefined } = {}): void {
  orderControl.log.push({ kind, ...detail, at: orderControl.log.length });
}
function publishRoster(roster: Machine[] = readRoster()): void {
  note("publication", { machine_id: local.id, epoch: roster[0]?.snapshot?.order_epoch, seq: roster[0]?.snapshot?.read_seq });
  emitSse({ type: "machines", machines: roster });
}
const unverified = (headers: Record<string, string> = {}) => json({ error: { code: "source_unverified", message: "This PC's server could not be verified now" } }, 503, { "cache-control": "no-store", ...headers });
export async function verifySourceBoot(machineId: string): Promise<Response> {
  if (machineId === "") return error("invalid_query", "verify_source_boot names one PC", 400);
  const machine = machines.find((candidate) => candidate.id === machineId);
  if (!machine) return error("machine_not_found", "PC not found", 404);
  note("verify-request", { machine_id: machineId });
  const admission = admissionOf(machineId);
  if (admission.inflight) {
    await admission.inflight;
    note("verify-joined", { machine_id: machineId });
    return unverified();
  }
  if (admission.lastStart !== null && orderControl.clock - admission.lastStart < 1000) {
    note("verify-interval", { machine_id: machineId });
    return unverified({ "retry-after": "1" });
  }
  admission.lastStart = orderControl.clock;
  note("verify-start", { machine_id: machineId });
  const call = orderControl.verifyMode === "hold"
    ? new Promise<VerifyMode>((resolve) => { orderControl.verifies.push({ machineId, release: (next = "answer") => resolve(next) }); })
    : Promise.resolve(orderControl.verifyMode);
  admission.inflight = call;
  const mode = await call;
  admission.inflight = null;
  const order = orderOf(machineId);
  note(`verify-${mode}`, { machine_id: machineId, epoch: order.epoch });
  if (mode === "refuse" || order.legacy) return unverified();
  order.accepted = order.epoch;
  const roster = readRoster();
  return json({ machines: mode === "proof-only" ? roster.filter((candidate) => candidate.id !== machineId) : roster, verified_source_boot: { machine_id: machineId, boot_id: order.epoch } }, 200, { "cache-control": "no-store" });
}
(window as unknown as { __herdrDemoOrder: unknown }).__herdrDemoOrder = {
  hold: () => orderControl.held.push(readRoster()) - 1,
  deliverSse: (index: number) => { const roster = orderControl.held[index]!; note("publication", { machine_id: local.id, epoch: roster[0]?.snapshot?.order_epoch, seq: roster[0]?.snapshot?.read_seq }); emitSse({ type: "machines", machines: roster }); },
  cacheNextGet: (index: number) => { orderControl.cachedGets.push(orderControl.held[index]!); },
  holdSse: (on: boolean) => { orderControl.holdSse = on; },
  publish: () => publishRoster(),
  holdMoves: (on: boolean) => { orderControl.holdMoves = on; },
  releaseMove: () => { orderControl.moves.shift()?.(); },
  releaseAllMoves: () => { orderControl.holdMoves = false; for (const release of orderControl.moves.splice(0)) release(); },
  pendingMoves: () => orderControl.moves.length,
  verifyMode: (mode: VerifyMode) => { orderControl.verifyMode = mode; },
  releaseVerify: (mode?: VerifyMode) => { orderControl.verifies.shift()?.release(mode); },
  pendingVerifies: () => orderControl.verifies.length,
  restart: (machineId = local.id) => { const order = orderOf(machineId); order.epoch = crypto.randomUUID(); order.seq = 0; return order.epoch; },
  proveSource: (machineId = local.id) => { const order = orderOf(machineId); order.accepted = order.epoch; note("sideband-proof", { machine_id: machineId, epoch: order.epoch }); },
  advance: (ms: number) => { orderControl.clock += ms; },
  holdGets: (on: boolean) => { orderControl.holdGets = on; },
  releaseGet: () => { orderControl.gets.shift()?.(); },
  releaseAllGets: () => { orderControl.holdGets = false; for (const release of orderControl.gets.splice(0)) release(); },
  pendingGets: () => orderControl.gets.length,
  failMove: (skip = 0) => { orderControl.failAfter = skip; },
  legacy: (on: boolean, machineId = local.id) => { orderOf(machineId).legacy = on; },
  otherClientMove: (workspaceId: string, insertIndex: number) => {
    const snap = snapshot();
    const order = movedTabOrder(snap.workspaces.map((workspace) => workspace.workspace_id), workspaceId, insertIndex);
    if (order) snap.workspaces.sort((a, b) => order.indexOf(a.workspace_id) - order.indexOf(b.workspace_id));
    snap.workspaces.forEach((workspace, index) => { workspace.number = index + 1; });
    orderOf(local.id).seq++;
  },
  addPc: () => {
    if (machines.some((machine) => machine.id === "laptop")) return "laptop";
    machines.push({ ...structuredClone(local), id: "laptop", name: "laptop", kind: "ssh" } as Machine);
    publishRoster();
    return "laptop";
  },
  status: (paneId: string, status: AgentStatus) => setStatus(paneId, status),
  failed: (paneId: string) => setStatus(paneId, "idle", true),
  epoch: (machineId = local.id) => orderOf(machineId).epoch,
  seq: (machineId = local.id) => orderOf(machineId).seq,
  log: () => orderControl.log,
};

export function structureChanged(): void {
  if (!orderControl.holdSse) publishRoster();
  emitSse({ type: "machine-message", machine_id: local.id, message: { type: "session-changed" } });
  for (const socket of sockets) socket.push({ type: "session-changed" });
}

/**
 * A pane brought beside another tab's pane, as herdr moves it there: it takes half of the target as a split
 * does and leaves its tab as a close takes it, so a tab it leaves empty closes, and its workspace with it.
 * The demo keeps its ID, and herdr's focus on it goes with it. With no room beside the target, nothing moves.
 */
export function moveDemoPaneInto(pane: Pane, target: Pane, split: "right" | "down"): boolean {
  const snap = snapshot();
  const from = snap.layouts.find((layout) => layout.tab_id === pane.tab_id);
  const into = snap.layouts.find((layout) => layout.tab_id === target.tab_id);
  const cell = into?.panes.find((candidate) => candidate.pane_id === target.pane_id);
  if (!into || !cell || !splitLayout(into, target.pane_id, { pane_id: pane.pane_id, focused: false, rect: cell.rect }, split)) return false;
  // a tab the pane leaves shows its other panes again: a zoom on it would hide one of them
  if (from) { closeLayoutPane(from, pane.pane_id); from.zoomed = false; }
  const left = { tab: pane.tab_id, workspace: pane.workspace_id };
  Object.assign(pane, { tab_id: target.tab_id, workspace_id: target.workspace_id });
  const agent = snap.agents.find((entry) => entry.pane_id === pane.pane_id);
  if (agent) Object.assign(agent, { tab_id: target.tab_id, workspace_id: target.workspace_id });
  if (!snap.panes.some((candidate) => candidate.tab_id === left.tab)) {
    snap.tabs = snap.tabs.filter((tab) => tab.tab_id !== left.tab);
    snap.layouts = snap.layouts.filter((layout) => layout.tab_id !== left.tab);
    autoTabs.delete(left.tab);
    relabelAutoTabs(left.workspace);
  } else if (from && from.focused_pane_id === pane.pane_id) {
    from.focused_pane_id = from.panes[0]!.pane_id;
    for (const candidate of from.panes) candidate.focused = candidate.pane_id === from.focused_pane_id;
  }
  snap.workspaces = snap.workspaces.filter((workspace) => snap.tabs.some((tab) => tab.workspace_id === workspace.workspace_id));
  if (snap.focused_pane_id === pane.pane_id) {
    snap.focused_tab_id = target.tab_id;
    snap.focused_workspace_id = target.workspace_id;
    into.focused_pane_id = pane.pane_id;
    for (const candidate of into.panes) candidate.focused = candidate.pane_id === pane.pane_id;
    // as focusDemoPane does: the focused pane's tab is its workspace's active one
    const workspace = snap.workspaces.find((entry) => entry.workspace_id === target.workspace_id);
    if (workspace) workspace.active_tab_id = target.tab_id;
  }
  for (const tab of snap.tabs) {
    const own = snap.panes.filter((candidate) => candidate.tab_id === tab.tab_id);
    Object.assign(tab, { pane_count: own.length, agent_status: rollupStatus(own.map((candidate) => candidate.agent_status)), focused: tab.tab_id === snap.focused_tab_id });
  }
  for (const [index, workspace] of snap.workspaces.entries()) {
    const own = snap.panes.filter((candidate) => candidate.workspace_id === workspace.workspace_id);
    const tabs = snap.tabs.filter((tab) => tab.workspace_id === workspace.workspace_id);
    Object.assign(workspace, { number: index + 1, pane_count: own.length, tab_count: tabs.length, agent_status: rollupStatus(own.map((candidate) => candidate.agent_status)), focused: workspace.workspace_id === snap.focused_workspace_id });
    if (!tabs.some((tab) => tab.tab_id === workspace.active_tab_id)) workspace.active_tab_id = tabs[0]!.tab_id;
  }
  return true;
}

/** A click in herdr focuses the pane, its tab and its workspace while preserving other tabs' own focus. */
export function focusDemoPane(pane: Pane): void {
  const snap = snapshot();
  snap.focused_pane_id = pane.pane_id;
  snap.focused_tab_id = pane.tab_id;
  snap.focused_workspace_id = pane.workspace_id;
  const layout = snap.layouts.find((candidate) => candidate.tab_id === pane.tab_id);
  if (layout) {
    layout.focused_pane_id = pane.pane_id;
    for (const candidate of layout.panes) candidate.focused = candidate.pane_id === pane.pane_id;
  }
  for (const candidate of snap.panes) candidate.focused = candidate.pane_id === pane.pane_id;
  for (const tab of snap.tabs) tab.focused = tab.tab_id === pane.tab_id;
  for (const workspace of snap.workspaces) {
    workspace.focused = workspace.workspace_id === pane.workspace_id;
    if (workspace.focused) workspace.active_tab_id = pane.tab_id;
  }
}

export function agentOf(paneId: string): string {
  const key = keyOfPane.get(paneId);
  return SPECS.find((spec) => spec.key === key)?.agent ?? paneOf(paneId)?.agent ?? "the agent";
}

// Keep the roster, owner status and QR offer on one identity, including after a reset.
function demoIdentity() {
  const publicKey = crypto.getRandomValues(new Uint8Array(32));
  return { id: deriveServerId(publicKey), key: btoa(String.fromCharCode(...publicKey)) };
}
let identity = demoIdentity();
export const demoRelayServerId = (): string => identity.id;
export const demoRelayPublicKey = (): string => identity.key;
/** The next number for a new workspace's or pane's ID, from the one counter layOutRoster starts. */
export function takeWorkspaceNumber(): number { return nextWorkspace++; }
/** A new relay identity for this PC, as a reset gives it. */
export function rotateRelayIdentity(): void { identity = demoIdentity(); }

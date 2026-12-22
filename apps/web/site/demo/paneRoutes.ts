/** The demo's routes on panes, tabs, workspaces and their repositories: paneRoute() answers what route() in pcRoutes.ts does not. */
import type { PaneBackgroundAgentDetail, PaneDirection, PaneFindMatch, PaneFindRequest, PaneMoved, PanePlan, PaneResized, PaneSplit, PaneSwapped, PaneZoomed, PluginActionResult, PluginActions, SideQuestionAnswer, TabMoved, TabMovedToWorkspace, WorkspaceCreated, WorkspaceInfo } from "../../../../packages/protocol/protocol.ts";
import type { RepoBranchComparison, RepoDiffFileList, RepoDiffFilePatch, RepoDiffRefs, RepoDiffRepository, RepoDiffScope } from "../../../../packages/protocol/protocol.ts";
import type { PullRequestCheckLog, PullRequestView } from "../../../../packages/protocol/pull-request.ts";
import { isAgentName } from "../../../../packages/protocol/agent-name.ts";
import { firstMessageFault } from "../../../../packages/protocol/launch-rules.ts";
import { searchPattern, searchTurns, MAX_SEARCH_QUERY, type ConversationSearchResponse } from "../../../../packages/protocol/conversation-search.ts";
import { PANE_SUMMARY_MAX_IDS, summaryOf, type PaneSummaries } from "../../../../packages/protocol/pane-summary.ts";
import { neighborPane } from "../../src/lib/layoutMap.ts";
import { closeLayoutPane, moveLayoutPane, resizeLayout, setLayoutSplitRatio, splitLayout, swapLayoutPanes } from "../../src/lib/layoutTree.ts";
import { rollupStatus } from "../../src/lib/status.ts";
import { movedTabOrder } from "../../src/lib/tabOrder.ts";
import { agentSkillRows, resumedSession, SIDE_QUESTION_ANSWER } from "./fixtures.ts";
import { error, json, noStore, bodyOf, demoOk, layoutBodyOf } from "./respond.ts";
import { snapshot, collies, takeWorkspaceNumber, type Pane, addAgent, worktreeMetadata, repositoryAt, addDemoLayout, keyOfPane, chats, conversationChanged, replying, forgetHeldReceipts, sockets, repositories, agentOf, planSteps, promptId, paneOf, histories, redrawHistory, demoGrid, BACKGROUND_TASKS, BACKGROUND_EVENTS, BACKGROUND_MORE, BACKGROUND_PROMPT, structureChanged, relabelAutoTabs, focusDemoPane, moveDemoPaneInto, autoTabs, orderControl, note, local, orderOf } from "./state.ts";
import { finishDemoTurn, promptOpen, answerPrompt, queueFirstMessage } from "./turns.ts";
import { DEMO_FILES, DEMO_HEAD, DEMO_REFS, DEMO_DIFF_LIMITS, DEMO_MAIN, DEMO_BRANCH_COMPARISON, DEMO_DIFF, DEMO_BRANCH_DIFF, DEMO_PR_LOG, DEMO_PR } from "./repoFixtures.ts";

let backgroundReads = 0;

const newPaneTemplate = structuredClone(snapshot().panes[0]!);
const newTabTemplate = structuredClone(snapshot().tabs[0]!);
const newWorkspaceTemplate = structuredClone(snapshot().workspaces[0]!);

export function createDemoWorkspace(cwd: string, label: string, agent: string | null, worktree?: NonNullable<WorkspaceInfo["worktree"]>): WorkspaceCreated {
  const id = `w${takeWorkspaceNumber().toString(36)}`;
  const snap = snapshot();
  const pane: Pane = { ...structuredClone(newPaneTemplate), pane_id: `${id}:p1`, tab_id: `${id}:t1`, terminal_id: `${id}:term`, workspace_id: id, label: null, title: null, agent, agent_session: null, agent_status: agent ? "working" : "unknown", cwd, foreground_cwd: cwd, focused: false, terminal_title: null, terminal_title_stripped: null, revision: 1 };
  snap.panes.push(pane);
  addAgent(pane);
  snap.tabs.push({ ...structuredClone(newTabTemplate), tab_id: `${id}:t1`, workspace_id: id, label, number: 1, agent_status: pane.agent_status, focused: false, pane_count: 1 });
  snap.workspaces.push({ ...structuredClone(newWorkspaceTemplate), workspace_id: id, label, number: snap.workspaces.length + 1, active_tab_id: `${id}:t1`, agent_status: pane.agent_status, focused: false, pane_count: 1, tab_count: 1, worktree: worktree ?? worktreeMetadata(repositoryAt(cwd)) });
  addDemoLayout(id, `${id}:t1`, pane.pane_id);
  if (agent) {
    keyOfPane.set(pane.pane_id, pane.pane_id);
    chats.set(pane.pane_id, { turns: [], metadata: { model: agent === "codex" ? "gpt-5.6-sol" : "claude-opus-5-5", reasoning_effort: "medium" } });
    conversationChanged(pane.pane_id);
    setTimeout(() => { if (!replying.has(pane.pane_id)) finishDemoTurn(pane.pane_id, "idle"); }, 1500);
  }
  return { workspace_id: id, pane_id: pane.pane_id, agent_started: agent !== null };
}

export function closeDemoWorkspaces(ids: Set<string>): void {
  const snap = snapshot();
  for (const removed of snap.panes.filter((pane) => ids.has(pane.workspace_id))) {
    { forgetHeldReceipts(removed.pane_id); for (const socket of sockets) socket.holdPending(removed.pane_id, "pane_not_found", "This demo pane closed. Copy the message before discarding it."); }
    replying.delete(removed.pane_id);
  }
  snap.panes = snap.panes.filter((pane) => !ids.has(pane.workspace_id));
  snap.tabs = snap.tabs.filter((tab) => !ids.has(tab.workspace_id));
  snap.workspaces = snap.workspaces.filter((workspace) => !ids.has(workspace.workspace_id));
  const paneIds = new Set(snap.panes.map((pane) => pane.pane_id));
  snap.agents = snap.agents.filter((agent) => paneIds.has(agent.pane_id));
  snap.layouts = snap.layouts.filter((layout) => !ids.has(layout.workspace_id));
  const focused = snap.panes.find((pane) => pane.pane_id === snap.focused_pane_id) ?? snap.panes[0];
  snap.focused_pane_id = focused?.pane_id ?? null;
  snap.focused_tab_id = focused?.tab_id ?? null;
  snap.focused_workspace_id = focused?.workspace_id ?? null;
  for (const pane of snap.panes) pane.focused = pane.pane_id === snap.focused_pane_id;
  for (const tab of snap.tabs) tab.focused = tab.tab_id === snap.focused_tab_id;
  snap.workspaces.forEach((workspace, index) => { workspace.number = index + 1; workspace.focused = workspace.workspace_id === snap.focused_workspace_id; });
}

const holdClosedPane = (paneId: string): void => {
  forgetHeldReceipts(paneId);
  for (const socket of sockets) socket.holdPending(paneId, "pane_not_found", "This demo pane closed. Copy the message before discarding it.");
  replying.delete(paneId);
};
const demoRepoContext = (paneId: string, query: URLSearchParams) => {
  const root = snapshot().panes.find((pane) => pane.pane_id === paneId)?.cwd ?? query.get("directory") ?? "/home/demo/checkout-api";
  const branch = [...repositories.values()].flatMap((repo) => repo.checkouts).find((checkout) => checkout.path === root)?.branch ?? "main";
  return { root, branch };
};
const AGENT_TRANSCRIPT_SOURCES: Record<string, string> = {
  claude: "claude-transcript", codex: "codex-transcript", gjc: "gjc-transcript", omo: "omo-transcript",
  pi: "pi-transcript", cmd: "cmd-transcript", devin: "devin-transcript", hermes: "hermes-transcript",
};

export const PLUGINS: PluginActions[] = [
  { plugin_id: "example.layout", name: "Layout", version: "0.1.0", description: "Apply project layouts", enabled: true, actions: [
    { action_id: "apply", title: "Apply layout", description: "Arrange this workspace's panes", contexts: ["workspace"] },
    { action_id: "save", title: "Save layout", description: null, contexts: ["workspace"] },
  ] },
];

export async function paneRoute(url: URL, method: string, init: RequestInit | undefined, input: RequestInfo | URL): Promise<Response> {
  const path = url.pathname;
  const query = url.searchParams;
  const paneId = query.get("pane_id") ?? "";

  if (path === "/api/pane/conversation/search") {
    const q = query.get("q") ?? "";
    const pattern = q.length > MAX_SEARCH_QUERY ? null : searchPattern(q);
    if (pattern === null) return error("invalid_query", `q must hold a word and at most ${MAX_SEARCH_QUERY} characters`, 400);
    const key = keyOfPane.get(paneId);
    const chat = key ? chats.get(key) : undefined;
    return json({ matches: chat ? searchTurns(chat.turns, pattern) : [], cursor: null } satisfies ConversationSearchResponse);
  }
  if (path === "/api/pane/conversation") {
    const key = keyOfPane.get(paneId);
    const chat = key ? chats.get(key) : undefined;
    const agent = agentOf(paneId);
    if (!chat) return json({ source: "scrollback", turns: [] });
    const source = Object.hasOwn(AGENT_TRANSCRIPT_SOURCES, agent) ? AGENT_TRANSCRIPT_SOURCES[agent]! : "omp-transcript";
    return json({ source, turns: chat.turns, metadata: chat.metadata, cursor: null });
  }
  if (path === "/api/pane/plan") {
    if (method !== "GET") return error("method_not_allowed", "use GET", 400);
    if (!paneId) return error("missing_pane_id", "pane_id query parameter is required", 400);
    return json({ plan: keyOfPane.get(paneId) === "api" ? { steps: planSteps } : null, server_time: new Date().toISOString() } satisfies PanePlan);
  }
  if (path === "/api/pane/summary") {
    if (method !== "GET") return error("method_not_allowed", "use GET", 400);
    const paneIds = [...new Set(query.getAll("pane_id").filter((id) => id.trim() !== ""))];
    if (paneIds.length === 0) return error("missing_pane_id", "pane_id query parameter is required", 400);
    if (paneIds.length > PANE_SUMMARY_MAX_IDS) return error("too_many_panes", `at most ${PANE_SUMMARY_MAX_IDS} pane_id values`, 400);
    const summaries: PaneSummaries["summaries"] = Object.create(null);
    for (const id of paneIds) {
      const key = keyOfPane.get(id);
      const chat = key ? chats.get(key) : undefined;
      summaries[id] = chat ? summaryOf(chat.turns) : null;
    }
    return noStore({ server_time: new Date().toISOString(), summaries } satisfies PaneSummaries);
  }
  if (path === "/api/pane/prompt/answer") {
    const body = await bodyOf(init, input);
    const target = String(body["pane_id"] ?? "");
    if (keyOfPane.get(target) !== "web" || !promptOpen || body["prompt_id"] !== promptId) return error("prompt_changed", "the screen no longer shows that prompt", 409);
    answerPrompt(target, typeof body["option_index"] === "number" ? body["option_index"] : undefined);
    return demoOk();
  }
  if (path === "/api/agent/commands") {
    if (method !== "GET") return error("method_not_allowed", "use GET", 400);
    const agent = query.get("agent") ?? "";
    if (agent === "") return error("missing_agent", "agent query parameter is required", 400);
    const cwd = query.get("cwd") ?? "";
    if (cwd !== "" && !cwd.startsWith("/home/demo") && !cwd.startsWith("~")) return error("invalid_cwd", "cwd must be an existing directory", 400);
    return json({ commands: agentSkillRows(agent) });
  }
  if (path === "/api/pane/scroll") {
    const body = method === "POST" ? await bodyOf(init, input) : {};
    const target = method === "POST" ? String(body["pane_id"] ?? "") : paneId;
    if (!target) return error("missing_pane_id", "pane_id is required", 400);
    if (!paneOf(target)) return error("pane_not_found", "pane not found", 404);
    const history = histories.get(target);
    if (method === "POST") {
      const offset = body["offset_from_bottom"];
      if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) return error("invalid_offset", "offset_from_bottom must be a non-negative integer", 400);
      history?.setOffset(offset);
      if (history) redrawHistory(target);
    } else if (method !== "GET") return error("method_not_allowed", "use GET or POST", 400);
    return json({ scroll: history?.scroll() ?? { offset_from_bottom: 0, max_offset_from_bottom: 0, viewport_rows: demoGrid(target).rows } });
  }
  if (path === "/api/pane/find") {
    if (method !== "POST") return error("method_not_allowed", "use POST", 400);
    const body = await bodyOf(init, input);
    const target = body["pane_id"];
    if (typeof target !== "string" || target.length === 0) return error("missing_pane_id", "pane_id is required", 400);
    if (typeof body["query"] !== "string" || body["query"].length === 0 || body["query"].length > 1024) return error("invalid_query", "query must contain 1 to 1024 characters", 400);
    if (body["direction"] !== "forward" && body["direction"] !== "backward") return error("invalid_direction", "direction must be forward or backward", 400);
    if (body["jump"] !== undefined && typeof body["jump"] !== "boolean") return error("invalid_jump", "jump must be a boolean", 400);
    const point = (value: unknown): value is { row: number; col: number } => {
      if (!value || typeof value !== "object") return false;
      const { row, col } = value as { row: unknown; col: unknown };
      return typeof row === "number" && Number.isSafeInteger(row) && row >= 0 && row <= 0xffffffff
        && typeof col === "number" && Number.isSafeInteger(col) && col >= 0 && col <= 0xffff;
    };
    const previous = body["previous"] as Partial<PaneFindMatch> | undefined;
    const revision = body["content_revision"];
    if (previous !== undefined && (!previous || !point(previous.start) || !point(previous.end) || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)) return error("invalid_previous", "previous requires two history cells and content_revision", 400);
    if (revision !== undefined && (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)) return error("invalid_revision", "content_revision must be a non-negative integer", 400);
    if (!paneOf(target)) return error("pane_not_found", "pane not found", 404);
    const history = histories.get(target);
    if (!history) return error("find_unavailable", "Type demo logs in a demo shell to browse and search fictional log history.", 404);
    if (previous && revision !== history.revision) return error("stale_content", "Pane changed. Search again.", 409);
    const request: PaneFindRequest = {
      pane_id: target, query: body["query"], direction: body["direction"],
      ...(typeof body["jump"] === "boolean" ? { jump: body["jump"] } : {}),
      ...(previous && point(previous.start) && point(previous.end) ? { previous: { start: previous.start, end: previous.end }, content_revision: revision as number } : {}),
    };
    const result = history.find(request);
    if (request.jump !== false && result.match) redrawHistory(target);
    return json(result);
  }
  if (path === "/api/pane/side-question") return json({ answer: SIDE_QUESTION_ANSWER, via: "fork", thread: "demo" } satisfies SideQuestionAnswer);
  if (path === "/api/pane/side-question/close") return json({ ok: true });
  if (path === "/api/pane/image" && method === "POST") {
    const body = await bodyOf(init, input);
    const rawName = typeof body["name"] === "string" && body["name"].trim() !== "" ? body["name"].trim() : "pasted-file.png";
    const safeName = rawName.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80) || "pasted-file.txt";
    return json({ path: `.ovis/${safeName}` });
  }
  // the demo's agents are recordings, with no session to take a model change: each pill stays display-only, as for a pane without a data path
  if (path === "/api/pane/model") return error("no_model_control", "This pane's agent takes no model change from here", 404);
  if (path === "/api/pane/background-agent") {
    if (method !== "GET") return error("method_not_allowed", "use GET", 400);
    if (!paneId) return error("missing_pane_id", "pane_id query parameter is required", 400);
    const agentId = query.get("agent_id") ?? "";
    if (agentId === "") return error("missing_agent_id", "agent_id query parameter is required", 400);
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(agentId)) return error("invalid_agent_id", "agent_id must be a word of letters, digits, - and _, at most 128 characters", 400);
    if (!paneOf(paneId)) return error("pane_not_found", "pane not found", 404);
    if (agentOf(paneId) !== "claude") return error("background_detail_unsupported", "details can be read for a Claude Code subagent only", 501);
    const task = keyOfPane.get(paneId) === "flaky" ? BACKGROUND_TASKS.find((candidate) => candidate.id === agentId) : undefined;
    if (task === undefined) return error("background_agent_not_found", "no such subagent in the pane's session", 404);
    if (task.detail_kind === null) return error("background_detail_unsupported", "a background command's output is not read", 501);
    backgroundReads += 1;
    const events = [...BACKGROUND_EVENTS, ...BACKGROUND_MORE.slice(0, Math.min(backgroundReads - 1, BACKGROUND_MORE.length))];
    return json({
      agent_id: task.id, session_id: "demo-session-flaky", title: task.title, agent: task.category, prompt: BACKGROUND_PROMPT, events,
      truncated: false, incomplete: false, limits: { max_read_bytes: 256 * 1024, max_output_bytes: 128 * 1024, max_events: 128 }, server_time: new Date().toISOString(),
    } satisfies PaneBackgroundAgentDetail);
  }
  if (path === "/api/pane/files") {
    const q = (query.get("q") ?? "").toLowerCase();
    return json({ files: DEMO_FILES.filter((file) => file.toLowerCase().includes(q)).slice(0, Number(query.get("limit") ?? 20)) });
  }
  if (path === "/api/pane/docs") {
    const pane = paneOf(paneId);
    if (!pane) return error("pane_not_found", "no such pane", 404);
    const documents = DEMO_FILES.filter((file) => file.endsWith(".md")).map((file, index) => ({ path: file, size: 512, modified: new Date(Date.now() - (index + 1) * 3_600_000).toISOString() }));
    return json({ root: pane.foreground_cwd ?? pane.cwd ?? "", documents, truncated: false });
  }
  if (path === "/api/plugin/action") {
    if (method === "GET") return error("plugin_log_not_found", "plugin log not found", 404);
    const body = await bodyOf(init, input);
    const known = PLUGINS.some((plugin) => plugin.plugin_id === body["plugin_id"] && plugin.actions.some((action) => action.action_id === body["action_id"]));
    if (!known) return error("plugin_action_not_found", "plugin action not found", 404);
    return json({ log_id: "demo", status: "succeeded", exit_code: 0, output: null, opened_pane_id: null } satisfies PluginActionResult);
  }
  if (path === "/api/pane/rename") {
    const body = await bodyOf(init, input);
    const pane = paneOf(String(body["pane_id"] ?? ""));
    if (!pane) return error("not_found", "no such pane", 404);
    pane.label = String(body["label"] ?? "") || null;
    structureChanged();
    return json({ ok: true });
  }
  if (path === "/api/agent/rename") {
    const body = await bodyOf(init, input);
    const paneId = String(body["pane_id"] ?? "");
    const name = body["name"];
    if (name !== null && typeof name !== "string") return error("invalid_name", "name must be a string, or null to clear it", 400);
    const agent = snapshot().agents.find((entry) => entry.pane_id === paneId);
    if (!agent) return error("agent_not_found", `agent target ${paneId} not found`, 404);
    // herdr's refusals, in its words and with the status the server gives them
    if (name !== null && !isAgentName(name)) return error("invalid_agent_name", "agent name must start with a lowercase letter and contain only lowercase letters, digits, '-' or '_' (1-32 characters)", 404);
    const holder = name === null ? undefined : snapshot().agents.find((entry) => entry.name === name && entry.pane_id !== paneId);
    if (holder) return error("agent_name_taken", `agent name ${name} is already used; candidates: pane_id=${holder.pane_id} workspace_id=${holder.workspace_id}`, 404);
    agent.name = name;
    structureChanged();
    return json({ ok: true });
  }
  if (path === "/api/workspace/close") {
    const body = await bodyOf(init, input);
    const workspace = snapshot().workspaces.find((candidate) => candidate.workspace_id === body["workspace_id"]);
    if (!workspace) return error("not_found", "no such workspace", 404);
    if (body["close_group"] !== undefined && typeof body["close_group"] !== "boolean") return error("invalid_close_group", "close_group must be a boolean", 400);
    const info = workspace.worktree;
    const children = info && !info.is_linked_worktree ? snapshot().workspaces.filter((candidate) => candidate.worktree?.repo_key === info.repo_key && candidate.worktree.is_linked_worktree) : [];
    if (children.length > 0 && body["close_group"] !== true) return error("workspace_group_close_required", "close_group is required to close the workspace with its worktrees", 404);
    closeDemoWorkspaces(new Set([workspace.workspace_id, ...children.map((child) => child.workspace_id)]));
    structureChanged();
    return json({ ok: true });
  }
  if (path === "/api/pane/close") {
    const body = await bodyOf(init, input);
    const pane = paneOf(String(body["pane_id"] ?? ""));
    if (!pane) return error("not_found", "no such pane", 404);
    const snap = snapshot();
    const closedLayout = snap.layouts.find((layout) => layout.tab_id === pane.tab_id);
    if (closedLayout) closeLayoutPane(closedLayout, pane.pane_id);
    holdClosedPane(pane.pane_id);
    snap.panes = snap.panes.filter((candidate) => candidate.pane_id !== pane.pane_id);
    const survivingPanes = snap.panes.filter((candidate) => candidate.workspace_id === pane.workspace_id);
    snap.tabs = snap.tabs.filter((tab) => tab.workspace_id !== pane.workspace_id || survivingPanes.some((candidate) => candidate.tab_id === tab.tab_id));
    relabelAutoTabs(pane.workspace_id);
    const survivingTabs = snap.tabs.filter((tab) => tab.workspace_id === pane.workspace_id);
    snap.workspaces = snap.workspaces.filter((workspace) => workspace.workspace_id !== pane.workspace_id || survivingPanes.length > 0);
    const focused = snap.panes.find((candidate) => candidate.pane_id === snap.focused_pane_id)
      ?? survivingPanes.find((candidate) => candidate.tab_id === pane.tab_id)
      ?? survivingPanes[0]
      ?? snap.panes.find((candidate) => candidate.focused)
      ?? snap.panes[0];
    snap.focused_pane_id = focused?.pane_id ?? null;
    snap.focused_tab_id = focused?.tab_id ?? null;
    snap.focused_workspace_id = focused?.workspace_id ?? null;
    for (const candidate of snap.panes) candidate.focused = candidate.pane_id === snap.focused_pane_id;
    for (const tab of snap.tabs) {
      tab.focused = tab.tab_id === snap.focused_tab_id;
      if (tab.workspace_id !== pane.workspace_id) continue;
      const own = survivingPanes.filter((candidate) => candidate.tab_id === tab.tab_id);
      tab.pane_count = own.length;
      tab.agent_status = rollupStatus(own.map((candidate) => candidate.agent_status));
    }
    for (const [index, workspace] of snap.workspaces.entries()) {
      workspace.number = index + 1;
      workspace.focused = workspace.workspace_id === snap.focused_workspace_id;
      if (workspace.workspace_id !== pane.workspace_id) continue;
      workspace.pane_count = survivingPanes.length;
      workspace.tab_count = survivingTabs.length;
      workspace.agent_status = rollupStatus(survivingPanes.map((candidate) => candidate.agent_status));
      if (!survivingTabs.some((tab) => tab.tab_id === workspace.active_tab_id)) {
        workspace.active_tab_id = survivingTabs.find((tab) => tab.tab_id === snap.focused_tab_id)?.tab_id ?? survivingTabs[0]!.tab_id;
      }
    }
    const tabIds = new Set(snap.tabs.map((tab) => tab.tab_id));
    snap.layouts = snap.layouts.filter((layout) => tabIds.has(layout.tab_id));
    for (const layout of snap.layouts) {
      if (layout.workspace_id !== pane.workspace_id) continue;
      const own = survivingPanes.filter((candidate) => candidate.tab_id === layout.tab_id);
      layout.panes = layout.panes.filter((candidate) => own.some((survivor) => survivor.pane_id === candidate.pane_id));
      if (!own.some((candidate) => candidate.pane_id === layout.focused_pane_id)) {
        layout.focused_pane_id = own.find((candidate) => candidate.focused)?.pane_id ?? own[0]!.pane_id;
      }
      for (const candidate of layout.panes) candidate.focused = candidate.pane_id === layout.focused_pane_id;
    }
    structureChanged();
    return json({ ok: true });
  }
  if (path === "/api/layout/ratio") {
    const body = await layoutBodyOf(method, init, input);
    if (body instanceof Response) return body;
    if (typeof body["tab_id"] !== "string" || !body["tab_id"].trim()) return error("missing_tab_id", "tab_id is required", 400);
    const steps = body["path"];
    if (!Array.isArray(steps) || !steps.every((step) => typeof step === "boolean")) return error("invalid_path", "path must be an array of booleans", 400);
    const ratio = body["ratio"];
    if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0.1 || ratio > 0.9) return error("invalid_ratio", "ratio must be a number from 0.1 to 0.9", 400);
    const layout = snapshot().layouts.find((candidate) => candidate.tab_id === body["tab_id"]);
    if (!layout) return error("layout_not_found", "layout target not found", 404);
    if (!setLayoutSplitRatio(layout, steps, ratio)) return error("split_not_found", "split path not found", 404);
    structureChanged();
    return json({ ok: true });
  }
  // herdr's layout operations on the demo's own layouts: a split halves the pane's rect for a new
  // shell pane, a zoom flips the tab's flag (after focusing the pane, as herdr does), a swap
  // exchanges two rects, a move takes the pane out as a close does and into half of another's as a
  // split does, a resize moves the ratio of the split the border belongs to and lays its panes out
  // again (apps/web/src/lib/layoutTree.ts), and a clear blanks the pane's screen on every socket attached to it
  if (path === "/api/pane/split" || path === "/api/pane/zoom" || path === "/api/pane/swap" || path === "/api/pane/move" || path === "/api/pane/resize" || path === "/api/pane/clear" || path === "/api/pane/focus") {
    const body = await layoutBodyOf(method, init, input);
    if (body instanceof Response) return body;
    if (typeof body["pane_id"] !== "string" || !body["pane_id"].trim()) return error("missing_pane_id", "pane_id is required", 400);
    const pane = paneOf(body["pane_id"]);
    const snap = snapshot();
    const layout = pane ? snap.layouts.find((candidate) => candidate.tab_id === pane.tab_id) : undefined;
    const cell = layout?.panes.find((candidate) => candidate.pane_id === pane?.pane_id);
    if (!pane || !layout || !cell) return error("pane_not_found", "pane not found", 404);
    if (path === "/api/pane/focus") {
      focusDemoPane(pane);
      structureChanged();
      return json({ ok: true });
    }
    if (path === "/api/pane/clear") {
      histories.get(pane.pane_id)?.clear();
      for (const socket of sockets) socket.clearScreen(pane.pane_id);
      return json({ ok: true });
    }
    if (path === "/api/pane/split") {
      const direction = body["direction"];
      if (direction !== "right" && direction !== "down") return error("invalid_direction", "direction must be right or down", 400);
      const focus = body["focus"] === true;
      const serial = takeWorkspaceNumber().toString(36);
      const made: Pane = { ...structuredClone(pane), pane_id: `${pane.workspace_id}:p${serial}`, terminal_id: `${pane.workspace_id}:term${serial}`, label: null, title: null, agent: null, agent_session: null, agent_status: "unknown", focused: focus, terminal_title: null, terminal_title_stripped: null, revision: 1 };
      if (!splitLayout(layout, pane.pane_id, { pane_id: made.pane_id, focused: focus, rect: cell.rect }, direction)) {
        return error("split_failed", "The demo pane is too small to split.", 400);
      }
      snap.panes.push(made);
      if (focus) focusDemoPane(made);
      const tab = snap.tabs.find((candidate) => candidate.tab_id === pane.tab_id);
      if (tab) tab.pane_count += 1;
      const workspace = snap.workspaces.find((candidate) => candidate.workspace_id === pane.workspace_id);
      if (workspace) workspace.pane_count += 1;
      structureChanged();
      return json({ ok: true, pane: made } satisfies PaneSplit);
    }
    if (path === "/api/pane/zoom") {
      const mode = body["mode"] ?? "toggle";
      if (mode !== "toggle" && mode !== "on" && mode !== "off") return error("invalid_mode", "mode must be toggle, on or off", 400);
      // herdr focuses the pane before it reads the mode, or counts the panes: a zoomed tab then
      // shows this pane alone even when the flag's answer is already_zoomed
      const moved = layout.focused_pane_id !== pane.pane_id;
      focusDemoPane(pane);
      const answer = (zoomed: boolean, changed: boolean, reason: string | null) => {
        if (moved || changed) structureChanged();
        return json({ ok: true, zoomed, changed: moved || changed, reason } satisfies PaneZoomed);
      };
      if (layout.panes.length < 2) return answer(layout.zoomed, false, "single_pane");
      const zoomed = mode === "toggle" ? !layout.zoomed : mode === "on";
      if (zoomed === layout.zoomed) return answer(zoomed, false, zoomed ? "already_zoomed" : "already_unzoomed");
      layout.zoomed = zoomed;
      return answer(zoomed, true, null);
    }
    if (path === "/api/pane/move") {
      const target = body["target_pane_id"];
      const side = body["side"];
      if (typeof target !== "string" || !target.trim()) return error("invalid_target_pane_id", "target_pane_id must be a non-empty string", 400);
      if (side !== "left" && side !== "right" && side !== "up" && side !== "down") return error("invalid_side", "side must be left, right, up or down", 400);
      const other = paneOf(target);
      if (!other) return error("pane_not_found", "pane not found", 404);
      if (other.pane_id === pane.pane_id) return json({ ok: true, changed: false, reason: "same_pane" } satisfies PaneMoved);
      const split = side === "left" || side === "right" ? "right" : "down";
      const into = snap.layouts.find((candidate) => candidate.tab_id === other.tab_id);
      if (!into) return error("pane_not_found", "pane not found", 404);
      if (!(other.tab_id === pane.tab_id ? moveLayoutPane(layout, pane.pane_id, target, split) : moveDemoPaneInto(pane, other, split))) return error("split_failed", "The demo pane is too small to split.", 400);
      // herdr puts a moved pane right of or below its target: a swap puts it before
      if (side === "left" || side === "up") swapLayoutPanes(into, pane.pane_id, target);
      // a zoomed tab shows every pane again, as herdr-core's move makes it, so the moved one is in view
      into.zoomed = false;
      structureChanged();
      return json({ ok: true, changed: true, reason: null } satisfies PaneMoved);
    }
    const direction = body["direction"];
    const beside = (side: PaneDirection) => { const id = neighborPane(layout, pane.pane_id, side); return id === null ? undefined : layout.panes.find((candidate) => candidate.pane_id === id); };
    if (path === "/api/pane/swap") {
      const target = body["target_pane_id"];
      if (target !== undefined && direction !== undefined) return error("invalid_pane_swap", "provide exactly one of direction or target_pane_id", 400);
      if (target !== undefined) {
        if (typeof target !== "string" || !target.trim()) return error("invalid_target_pane_id", "target_pane_id must be a non-empty string", 400);
        const other = paneOf(target);
        const reason = !other ? "not_found" : other.pane_id === pane.pane_id ? "same_pane" : other.tab_id !== pane.tab_id ? "cross_tab" : null;
        if (reason) return json({ ok: true, changed: false, reason, target_pane_id: target } satisfies PaneSwapped);
        swapLayoutPanes(layout, pane.pane_id, target);
        focusDemoPane(pane);
        structureChanged();
        return json({ ok: true, changed: true, reason: null, target_pane_id: target } satisfies PaneSwapped);
      }
      if (direction !== "left" && direction !== "right" && direction !== "up" && direction !== "down") return error("invalid_direction", "direction must be left, right, up or down", 400);
      const other = beside(direction);
      if (!other) return json({ ok: true, changed: false, reason: "no_neighbor", target_pane_id: null } satisfies PaneSwapped);
      swapLayoutPanes(layout, pane.pane_id, other.pane_id);
      focusDemoPane(pane);
      structureChanged();
      return json({ ok: true, changed: true, reason: null, target_pane_id: other.pane_id } satisfies PaneSwapped);
    }
    if (direction !== "left" && direction !== "right" && direction !== "up" && direction !== "down") return error("invalid_direction", "direction must be left, right, up or down", 400);
    const amount = body["amount"];
    if (amount !== undefined && (typeof amount !== "number" || !(amount > 0) || amount > 0.5)) return error("invalid_amount", "amount must be a number above 0 and at most 0.5", 400);
    const resized = resizeLayout(layout, pane.pane_id, direction, amount ?? 0.05);
    if (!resized) return json({ ok: true, changed: false, reason: "unchanged" } satisfies PaneResized);
    layout.panes = resized;
    structureChanged();
    return json({ ok: true, changed: true, reason: null } satisfies PaneResized);
  }
  if (path === "/api/tab/rename") {
    const body = await bodyOf(init, input);
    const tab = snapshot().tabs.find((t) => t.tab_id === body["tab_id"]);
    if (!tab) return error("tab_not_found", "no such tab", 404);
    const label = String(body["label"] ?? "").trim();
    if (label === "") return error("missing_label", "label is required", 400);
    tab.label = label;
    autoTabs.delete(tab.tab_id);
    structureChanged();
    return json({ ok: true });
  }
  if (path === "/api/tab/move") {
    const body = await bodyOf(init, input);
    if (typeof body["tab_id"] !== "string" || !body["tab_id"]) return error("missing_tab_id", "tab_id is required", 400);
    const insertIndex = body["insert_index"];
    if (typeof insertIndex !== "number" || !Number.isSafeInteger(insertIndex) || insertIndex < 0) return error("invalid_index", "insert_index must be a non-negative safe integer", 400);
    const snap = snapshot();
    const tab = snap.tabs.find((entry) => entry.tab_id === body["tab_id"]);
    if (!tab) return error("tab_not_found", "no such tab", 404);
    const tabs = snap.tabs.filter((entry) => entry.workspace_id === tab.workspace_id);
    if (insertIndex > tabs.length) return error("tab_move_failed", "insert_index exceeds the tab count", 404);
    const source = tabs.indexOf(tab);
    const target = source < insertIndex ? insertIndex - 1 : insertIndex;
    tabs.splice(source, 1);
    tabs.splice(target, 0, tab);
    let place = 0;
    snap.tabs = snap.tabs.map((entry) => entry.workspace_id === tab.workspace_id ? tabs[place++]! : entry);
    relabelAutoTabs(tab.workspace_id);
    structureChanged();
    return json({ ok: true, tabs } satisfies TabMoved);
  }
  // herdr gives the pane a new ID in its new workspace; the demo keeps it, so its chat goes with it
  if (path === "/api/tab/move-to-workspace") {
    const body = await bodyOf(init, input);
    const snap = snapshot();
    const tab = snap.tabs.find((t) => t.tab_id === body["tab_id"]);
    if (!tab) return error("tab_not_found", "no such tab", 404);
    const workspace = snap.workspaces.find((w) => w.workspace_id === body["workspace_id"]);
    if (!workspace) return error("workspace_not_found", "no such workspace", 404);
    if (workspace.workspace_id === tab.workspace_id) return error("same_workspace", "the tab is already in that workspace", 409);
    const panes = snap.panes.filter((p) => p.tab_id === tab.tab_id);
    if (panes.length !== 1) return error("multi_pane_tab", "only a tab with one pane can move to another workspace", 409);
    const from = tab.workspace_id;
    const to = workspace.workspace_id;
    const number = Math.max(0, ...snap.tabs.filter((t) => t.workspace_id === to).map((t) => t.number)) + 1;
    const tabId = `${to}:t${number}`;
    // as the route does: a name herdr gave by the tab's place stays behind, and the new place names it
    const place = snap.tabs.filter((t) => t.workspace_id === from).indexOf(tab) + 1;
    const named = tab.label.trim();
    const placeNamed = named === "" || named === String(place);
    const label = placeNamed ? String(snap.tabs.filter((t) => t.workspace_id === to).length + 1) : tab.label;
    snap.tabs = [...snap.tabs.filter((t) => t !== tab), { ...tab, tab_id: tabId, workspace_id: to, number, label, focused: false }];
    snap.layouts = snap.layouts.filter((l) => l.tab_id !== tab.tab_id);
    Object.assign(panes[0]!, { tab_id: tabId, workspace_id: to, focused: false });
    const agent = snap.agents.find((entry) => entry.pane_id === panes[0]!.pane_id);
    if (agent) Object.assign(agent, { tab_id: tabId, workspace_id: to });
    addDemoLayout(to, tabId, panes[0]!.pane_id);
    // a tab named by its place keeps being named by it there, as herdr renumbers it
    if (autoTabs.delete(tab.tab_id) || placeNamed) autoTabs.add(tabId);
    relabelAutoTabs(from);
    relabelAutoTabs(to);
    for (const w of snap.workspaces) {
      w.tab_count = snap.tabs.filter((t) => t.workspace_id === w.workspace_id).length;
      w.pane_count = snap.panes.filter((p) => p.workspace_id === w.workspace_id).length;
    }
    const left = snap.tabs.find((t) => t.workspace_id === from);
    if (!left) snap.workspaces = snap.workspaces.filter((w) => w.workspace_id !== from);
    else for (const w of snap.workspaces) if (w.active_tab_id === tab.tab_id) w.active_tab_id = left.tab_id;
    // herdr's focus on the moved pane goes with it, as the demo keeps the pane's ID
    if (snap.focused_tab_id === tab.tab_id) {
      snap.focused_tab_id = tabId;
      snap.focused_workspace_id = to;
      workspace.active_tab_id = tabId;
    }
    panes[0]!.focused = panes[0]!.pane_id === snap.focused_pane_id;
    for (const t of snap.tabs) t.focused = t.tab_id === snap.focused_tab_id;
    for (const w of snap.workspaces) w.focused = w.workspace_id === snap.focused_workspace_id;
    structureChanged();
    return json({ ok: true, pane_id: panes[0]!.pane_id, tab_id: tabId } satisfies TabMovedToWorkspace);
  }
  if (path === "/api/tab/close") {
    const body = await bodyOf(init, input);
    const snap = snapshot();
    const tab = snap.tabs.find((t) => t.tab_id === body["tab_id"]);
    if (!tab) return error("tab_not_found", "no such tab", 404);
    for (const removed of snap.panes.filter((p) => p.tab_id === tab.tab_id)) holdClosedPane(removed.pane_id);
    snap.panes = snap.panes.filter((p) => p.tab_id !== tab.tab_id);
    snap.tabs = snap.tabs.filter((t) => t.tab_id !== tab.tab_id);
    autoTabs.delete(tab.tab_id);
    relabelAutoTabs(tab.workspace_id);
    snap.layouts = snap.layouts.filter((l) => l.tab_id !== tab.tab_id);
    if (!snap.tabs.some((t) => t.workspace_id === tab.workspace_id)) snap.workspaces = snap.workspaces.filter((w) => w.workspace_id !== tab.workspace_id);
    structureChanged();
    return json({ ok: true });
  }
  if (path === "/api/workspace/rename") {
    const body = await bodyOf(init, input);
    const workspace = snapshot().workspaces.find((w) => w.workspace_id === body["workspace_id"]);
    if (!workspace) return error("not_found", "no such workspace", 404);
    workspace.label = String(body["label"] ?? "");
    structureChanged();
    return json({ ok: true });
  }
  if (path === "/api/workspace/move") {
    const body = await bodyOf(init, input);
    const snap = snapshot();
    const workspace = snap.workspaces.find((w) => w.workspace_id === body["workspace_id"]);
    if (!workspace) return error("not_found", "no such workspace", 404);
    if (orderControl.failAfter !== null && orderControl.failAfter-- === 0) {
      orderControl.failAfter = null;
      note("move-refused", { machine_id: local.id });
      return error("herdr_error", "herdr refused the move", 500);
    }
    const ids = snap.workspaces.map((workspace) => workspace.workspace_id);
    const order = movedTabOrder(ids, workspace.workspace_id, Number(body["insert_index"] ?? 0));
    if (order) snap.workspaces.sort((a, b) => order.indexOf(a.workspace_id) - order.indexOf(b.workspace_id));
    snap.workspaces.forEach((w, i) => { w.number = i + 1; });
    const counter = orderOf(local.id);
    const receipt = { order_epoch: counter.epoch, moved_seq: ++counter.seq };
    note("move", { machine_id: local.id, epoch: receipt.order_epoch, seq: receipt.moved_seq });
    structureChanged();
    if (orderControl.holdMoves) await new Promise<void>((resolve) => orderControl.moves.push(resolve));
    return json(counter.legacy ? { ok: true } : { ok: true, ...receipt });
  }
  if (path === "/api/workspace/directories" && method === "POST") {
    const body = await bodyOf(init, input);
    const name = String(body["name"] ?? "").trim();
    if (name === "" || name === "." || name === ".." || /[/\\]/.test(name)) return error("invalid_name", "name must be one folder name", 400);
    const parent = String(body["path"] ?? "/home/demo");
    return json({ path: `${parent.replace(/\/$/, "")}/${name}` }, 201);
  }
  if (path === "/api/workspace/directories") {
    const dir = query.get("path") || "/home/demo";
    return json({ path: dir, parent: dir === "/" ? null : dir.replace(/\/[^/]*$/, "") || "/", home: "/home/demo", directories: dir === "/home/demo" ? ["checkout-api", "cli-tools"] : [], truncated: false, files: [] });
  }
  if (path === "/api/workspace/create") {
    const body = await bodyOf(init, input);
    const agent = (body["agent"] as { kind?: string } | null | undefined)?.kind ?? null;
    const firstFault = firstMessageFault(body["first_message"], agent);
    if (firstFault !== null) return error("invalid_first_message", firstFault, 400);
    const cwd = String(body["cwd"] ?? "/home/demo/new-project");
    const label = String(body["label"] ?? "") || cwd.split("/").pop() || "new";
    const made = createDemoWorkspace(cwd, label, agent);
    structureChanged();
    if (typeof body["first_message"] !== "string") return json(made);
    return json({ ...made, first_message: made.agent_started ? { id: queueFirstMessage(made.pane_id, body["first_message"], body["first_message_connection"]).id } : null });
  }
  if (path === "/api/tab/create") {
    const body = await bodyOf(init, input);
    const snap = snapshot();
    const workspace = snap.workspaces.find((w) => w.workspace_id === body["workspace_id"]);
    if (!workspace) return error("not_found", "no such workspace", 404);
    const launch = body["agent"] as { kind?: string; args?: unknown } | null | undefined;
    const agent = launch?.kind ?? null;
    const firstFault = firstMessageFault(body["first_message"], agent);
    if (firstFault !== null) return error("invalid_first_message", firstFault, 400);
    const projectOf = (w: typeof workspace): string => w.worktree?.repo_key ?? w.workspace_id;
    const ofProject = new Set(snap.workspaces.filter((w) => projectOf(w) === projectOf(workspace)).map((w) => w.workspace_id));
    if (body["collie"] === true && snap.panes.some((p) => collies.has(p.pane_id) && ofProject.has(p.workspace_id))) return error("collie_exists", "This project already has a Collie", 409);
    // a session resumed from the history dialog is the one the new pane shows, as herdr reports a pane's
    // session; any other two arguments (`--effort high`, `--settings {"ultracode":true}`) name none
    const resumed = resumedSession(agent, launch?.args);
    const id = workspace.workspace_id;
    const siblings = snap.panes.filter((p) => p.workspace_id === id);
    const cwd = String(body["cwd"] ?? siblings[0]?.cwd ?? "/home/demo");
    const tabs = snap.tabs.filter((tab) => tab.workspace_id === id);
    const number = Math.max(0, ...tabs.map((tab) => tab.number)) + 1;
    const tabId = `${id}:t${number}`;
    const template = snap.panes[0]!;
    const pane: Pane = { ...structuredClone(template), pane_id: `${id}:p${takeWorkspaceNumber().toString(36)}`, tab_id: tabId, terminal_id: `${id}:term${number}`, workspace_id: id, label: null, title: null, agent, agent_session: resumed === null || agent === null ? null : { agent, kind: "id", source: "demo", value: resumed }, agent_status: agent ? "working" : "unknown", cwd, foreground_cwd: cwd, focused: false, terminal_title: null, terminal_title_stripped: null, revision: 1 };
    snap.panes.push(pane);
    addAgent(pane);
    if (body["collie"] === true && agent) collies.add(pane.pane_id);
    const label = String(body["label"] ?? "");
    snap.tabs.push({ ...structuredClone(snap.tabs[0]!), tab_id: tabId, workspace_id: id, label, number, agent_status: pane.agent_status, focused: false, pane_count: 1 });
    addDemoLayout(id, tabId, pane.pane_id);
    if (label === "") autoTabs.add(tabId);
    else autoTabs.delete(tabId);
    relabelAutoTabs(id);
    workspace.tab_count = tabs.length + 1;
    workspace.pane_count = siblings.length + 1;
    if (agent) {
      keyOfPane.set(pane.pane_id, pane.pane_id);
      chats.set(pane.pane_id, { turns: [], metadata: { model: agent === "codex" ? "gpt-5.6-sol" : "claude-opus-5-5", reasoning_effort: "medium" } });
      conversationChanged(pane.pane_id);
      setTimeout(() => { if (!replying.has(pane.pane_id)) finishDemoTurn(pane.pane_id, "idle"); }, 1500);
    }
    structureChanged();
    const made: WorkspaceCreated = { workspace_id: id, pane_id: pane.pane_id, agent_started: agent !== null };
    if (typeof body["first_message"] !== "string") return json(made);
    return json({ ...made, first_message: agent !== null ? { id: queueFirstMessage(pane.pane_id, body["first_message"], body["first_message_connection"]).id } : null });
  }
  if (path === "/api/workspace/diff/files" || path === "/api/workspace/diff/file" || path === "/api/workspace/diff/refs") {
    const { root, branch } = demoRepoContext(paneId, query);
    const repository: RepoDiffRepository = { root, branch, head: DEMO_HEAD, detached: false, unborn: false };
    if (path === "/api/workspace/diff/refs") return json({ repository, refs: DEMO_REFS, truncated: false, limits: { max_refs: 200, max_list_bytes: DEMO_DIFF_LIMITS.max_list_bytes } } satisfies RepoDiffRefs);
    const scope = query.get("scope") || "workspace";
    if (scope !== "workspace" && scope !== "staged" && scope !== "commit" && scope !== "branch") return error("invalid_scope", "scope must be workspace, staged, commit or branch", 400);
    if (scope === "commit") return error("revision_not_found", "the demo repository has no commits to compare", 404);
    let comparison: RepoBranchComparison | null = null;
    if (scope === "branch") {
      const pinned = query.get("comparison");
      if (pinned !== null) {
        let parsed: unknown;
        try { parsed = JSON.parse(pinned); } catch { return error("invalid_comparison", "comparison must be the identity a branch list answered with", 400); }
        const identity = parsed as Partial<RepoBranchComparison> | null;
        if (identity === null || typeof identity !== "object" || identity.head_oid !== DEMO_HEAD || identity.base_oid !== DEMO_MAIN || identity.merge_base_oid !== DEMO_BRANCH_COMPARISON.merge_base_oid) return error("comparison_changed", "the repository or its HEAD is no longer the one this comparison was made on; refresh the list", 409);
        if (identity.repository_root !== root) return error("comparison_changed", "the repository or its HEAD is no longer the one this comparison was made on; refresh the list", 409);
      } else {
        const base = query.get("base") ?? "";
        if (path === "/api/workspace/diff/file") return error("invalid_comparison", "a branch patch needs the comparison its list answered with", 400);
        if (base === "") return error("invalid_revision", "scope=branch needs a base branch or commit", 400);
        if (!/^[A-Za-z0-9][A-Za-z0-9._/~^@{}-]{0,199}$/.test(base) || base.includes("..")) return error("invalid_revision", "base must name one commit", 400);
        if (!["main", "origin/main", "refs/heads/main", "refs/remotes/origin/main", DEMO_MAIN].includes(base)) return error("revision_not_found", "base names no commit in this repository", 404);
      }
      comparison = { ...DEMO_BRANCH_COMPARISON, repository_root: root };
    }
    const changed = scope === "workspace" ? DEMO_DIFF : scope === "branch" ? DEMO_BRANCH_DIFF : [];
    const compared: RepoDiffScope = scope;
    const shared = { repository, scope: compared, base: comparison?.base_oid ?? null, head: comparison?.head_oid ?? null, comparison };
    if (path === "/api/workspace/diff/files") {
      return json({ ...shared, files: changed.map((entry) => entry.file), total: changed.length, truncated: false, limits: { max_files: DEMO_DIFF_LIMITS.max_files, max_list_bytes: DEMO_DIFF_LIMITS.max_list_bytes } } satisfies RepoDiffFileList);
    }
    const entry = changed.find((candidate) => candidate.file.path === query.get("path"));
    if (!entry) return error("not_found", "nothing changed at that path in this comparison", 404);
    return json({ ...shared, file: entry.file, patch: entry.patch, unavailable: entry.patch === null ? "binary" : null, truncated: false, limits: { max_patch_bytes: DEMO_DIFF_LIMITS.max_patch_bytes, context_lines: DEMO_DIFF_LIMITS.context_lines } } satisfies RepoDiffFilePatch);
  }
  if (path === "/api/workspace/pr" || path === "/api/workspace/pr/log" || path === "/api/workspace/pr/merge") {
    const { branch } = demoRepoContext(paneId, query);
    if (branch === "main") return error("no_pull_request", "This branch has no pull request", 404);
    if (path === "/api/workspace/pr/merge") return error("merge_refused", "The demo merges nothing.", 409);
    if (path === "/api/workspace/pr/log") return json({ job_id: query.get("job_id") ?? "", text: DEMO_PR_LOG, truncated: true } satisfies PullRequestCheckLog);
    return noStore({ ...DEMO_PR, head_ref: branch } satisfies PullRequestView);
  }
  if (path.startsWith("/api/fs/")) return error("not_found", "the demo has no files to open", 404);
  return error("demo", `${method} ${path} is not part of the demo`, 404);
}

import { workspaceRequests } from "./workspace-requests.ts";
import type { SeenFinish, SeenPresentation } from "../protocol/seen.ts";
import { paneCommands, paneModel, readConversation, updatePaneModel } from "./session-requests.ts";
import type { AgentCatalogResponse, AgentTabStarted } from "../protocol/agent-catalog.ts";
import type { AgentSkillsChange, AgentSkillsResponse } from "../protocol/agent-skills.ts";
import { AGENT_MODELS_MISSING_CODES, AGENT_MODELS_PATH, type AgentModels, type AgentModelsMissing } from "../protocol/agent-models.ts";
import type { ConversationSearchResponse } from "../protocol/conversation-search.ts";
import type { PaneModelChange, PaneModelChanged, PaneModelState } from "../protocol/pane-model.ts";
import type { PaneDocuments } from "../protocol/files.ts";
import { machinePath } from "../protocol/machines.ts";
import type { ResumeCandidateView } from "../protocol/resume-candidates.ts";
import type { AgentKind, AgentRenameRequest, CommandOutcome, FocusPaneRequest, IntegrationsResponse, InteractivePrompt, OmoActivity, ClaudeArtifact, OmpBtwHistory, SideQuestionAnswer, PaneBackgroundAgentDetail, PaneDirection, PaneInfo, PanePlan, PaneReadResult, PaneResized, PaneSwapped, PaneZoomed, PaneFindRequest, PaneFindResponse, PlanStep, PromptAnswer, ResizePaneRequest, SessionSnapshot, SetSplitRatioRequest, SlashCommand, SplitPaneDirection, SwapPaneRequest, MovePaneRequest, PaneMoved, PluginActionRequest, PluginActionResult, PluginActions, PluginActionsResponse, ZoomPaneRequest } from "../protocol/protocol.ts";
import { SUPPORTED_AGENT_KINDS } from "../protocol/supported-agents.ts";
import type { PaneScrollInfo } from "../protocol/runtime-api.ts";
import { ApiError, type HostHttp } from "./host-http.ts";
import { USAGE_PROVIDERS_QUERY, answerPrompt, attachment, promptState, readTranscript as transcript, searchPath } from "./resource-requests.ts";

export interface PaneTextPoint { row: number; col: number }

export function createPanesRequests(http: HostHttp) {
  const { getJson, postJson, sendJson, apiFetch, errorFrom } = http;
  const { split } = workspaceRequests(http);

  async function fetchSession(machineId = "local"): Promise<SessionSnapshot> {
    const body = await getJson<{ snapshot: SessionSnapshot }>(machinePath(machineId, "session"));
    return body.snapshot;
  }

  async function searchPaneConversation(paneId: string, query: string, machineId = "local", page: { before?: string | undefined; historyId?: string | undefined; signal?: AbortSignal } = {}): Promise<ConversationSearchResponse> {
    return getJson(searchPath(machineId, paneId, query, page), page.signal ? { signal: page.signal } : undefined);
  }

  async function fetchPluginActions(machineId = "local"): Promise<PluginActions[]> {
    return (await getJson<PluginActionsResponse>(machinePath(machineId, "plugins/actions"))).plugins;
  }

  /** local patch 26: the conversations kept for a person to resume after a restart, and the resume or discard of one */
  async function fetchResumeCandidates(machineId = "local"): Promise<ResumeCandidateView[]> {
    return (await getJson<{ candidates: ResumeCandidateView[] }>(machinePath(machineId, "resume-candidates"))).candidates;
  }

  async function resumeKeptConversation(id: string, confirm: readonly ("executable" | "config")[], machineId = "local"): Promise<{ resumed: true; pane_id: string }> {
    return postJson(machinePath(machineId, "resume-candidates/resume"), { id, confirm });
  }

  async function discardKeptConversation(id: string, machineId = "local"): Promise<{ discarded: true }> {
    return postJson(machinePath(machineId, "resume-candidates/discard"), { id });
  }

  async function runPluginAction(request: PluginActionRequest, machineId = "local"): Promise<PluginActionResult> {
    return postJson(machinePath(machineId, "plugin/action"), request);
  }

  async function fetchPluginActionStatus(pluginId: string, logId: string, machineId = "local"): Promise<PluginActionResult> {
    return getJson<PluginActionResult>(machinePath(machineId, `plugin/action?plugin_id=${encodeURIComponent(pluginId)}&log_id=${encodeURIComponent(logId)}`));
  }

  async function fetchPaneScroll(paneId: string, machineId = "local"): Promise<PaneScrollInfo | null> {
    return (await getJson<{ scroll: PaneScrollInfo | null }>(machinePath(machineId, `pane/scroll?pane_id=${encodeURIComponent(paneId)}`))).scroll;
  }

  /** POST /api/pane/scroll: moves the viewport; herdr redraws the attached terminal. */
  async function scrollPane(paneId: string, offsetFromBottom: number, machineId = "local"): Promise<PaneScrollInfo | null> {
    const response = await sendJson(machinePath(machineId, "pane/scroll"), "POST", { pane_id: paneId, offset_from_bottom: offsetFromBottom });
    return ((await response.json()) as { scroll: PaneScrollInfo | null }).scroll;
  }

  async function findPane(request: PaneFindRequest, machineId = "local"): Promise<PaneFindResponse> {
    return postJson(machinePath(machineId, "pane/find"), request);
  }

  async function fetchPaneSelection(paneId: string, anchor: PaneTextPoint, cursor: PaneTextPoint, machineId = "local"): Promise<string> {
    const query = new URLSearchParams({
      pane_id: paneId,
      anchor_row: String(anchor.row), anchor_col: String(anchor.col),
      cursor_row: String(cursor.row), cursor_col: String(cursor.col),
    });
    return (await getJson<{ text: string }>(machinePath(machineId, `pane/selection?${query.toString()}`))).text;
  }

  async function closePane(paneId: string, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "pane/close"), "POST", { pane_id: paneId });
  }

  /** POST /api/pane/focus: herdr brings this pane and its tab/workspace to the front. */
  async function focusPane(paneId: string, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "pane/focus"), "POST", { pane_id: paneId } satisfies FocusPaneRequest);
  }

  /** GET /api/pane/model: the models and efforts the pane's agent offers and runs; 404 where it cannot be changed from here. */
  async function fetchPaneModel(paneId: string, machineId = "local", signal?: AbortSignal): Promise<PaneModelState> {
    return paneModel(getJson, machineId, paneId, signal);
  }

  /** The installed agent's model list on this PC; else why not, where the user can change it, or null if that PC has no list for it. */
  async function fetchAgentModels(agent: string, machineId = "local", signal?: AbortSignal, again = false): Promise<AgentModels | AgentModelsMissing | null> {
    const query = new URLSearchParams({ agent, ...(again && { again: "1" }) });
    const path = machinePath(machineId, `${AGENT_MODELS_PATH.slice("/api/".length)}?${query}`);
    try {
      return await getJson<AgentModels>(path, { cache: "no-store", ...(signal ? { signal } : {}) });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      return (Object.keys(AGENT_MODELS_MISSING_CODES) as AgentModelsMissing[]).find((why) => AGENT_MODELS_MISSING_CODES[why] === error.code) ?? null;
    }
  }

  /** POST /api/pane/model: what the agent reports after the change. */
  async function changePaneModel(change: PaneModelChange, machineId = "local"): Promise<PaneModelChanged> {
    return updatePaneModel(postJson, machineId, change);
  }

  async function renamePane(paneId: string, label: string, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "pane/rename"), "POST", { pane_id: paneId, label });
  }

  /** POST /api/agent/rename: the live name of the agent in the pane, what `herdr agent prompt <name>` addresses; null clears it. */
  async function renameAgent(paneId: string, name: string | null, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "agent/rename"), "POST", { pane_id: paneId, name } satisfies AgentRenameRequest);
  }

  async function splitPane(paneId: string, direction: SplitPaneDirection, focus = false, machineId = "local"): Promise<PaneInfo> {
    const result = await split({ pane_id: paneId, direction, ...(focus && { focus }) }, machineId);
    return result.pane;
  }

  async function zoomPane(paneId: string, mode: ZoomPaneRequest["mode"] = "toggle", machineId = "local"): Promise<PaneZoomed> {
    return postJson(machinePath(machineId, "pane/zoom"), { pane_id: paneId, mode } satisfies ZoomPaneRequest);
  }

  async function swapPane(paneId: string, direction: PaneDirection, machineId = "local"): Promise<PaneSwapped> {
    return postJson(machinePath(machineId, "pane/swap"), { pane_id: paneId, direction } satisfies SwapPaneRequest);
  }

  async function swapPaneWith(paneId: string, targetPaneId: string, machineId = "local"): Promise<PaneSwapped> {
    return postJson(machinePath(machineId, "pane/swap"), { pane_id: paneId, target_pane_id: targetPaneId } satisfies SwapPaneRequest);
  }

  /** POST /api/pane/move: the pane goes to that side of another pane of its tab; herdr's focus moves on the way and back, so its events wait as a swap's do. */
  async function movePaneBeside(paneId: string, targetPaneId: string, side: PaneDirection, machineId = "local"): Promise<PaneMoved> {
    return postJson(machinePath(machineId, "pane/move"), { pane_id: paneId, target_pane_id: targetPaneId, side } satisfies MovePaneRequest);
  }

  async function setSplitRatio(tabId: string, path: boolean[], ratio: number, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "layout/ratio"), "POST", { tab_id: tabId, path, ratio } satisfies SetSplitRatioRequest);
  }

  /** POST /api/pane/resize: the border the pane shares with a neighbour moves that way, by herdr's default share (0.05) of the split the border belongs to. */
  async function resizePane(paneId: string, direction: PaneDirection, machineId = "local"): Promise<PaneResized> {
    return postJson(machinePath(machineId, "pane/resize"), { pane_id: paneId, direction } satisfies ResizePaneRequest);
  }

  async function clearPane(paneId: string, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "pane/clear"), "POST", { pane_id: paneId });
  }

  async function fetchAgentKinds(machineId = "local"): Promise<AgentKind[]> {
    // filtered here, not on the server: a remote PC's older bridge still answers every manifest,
    // and says nothing of what is installed, so its supported kinds are all offered
    return (await getJson<{ agents: AgentKind[] }>(machinePath(machineId, "agents"))).agents.filter((agent) => SUPPORTED_AGENT_KINDS.has(agent.kind) && agent.installed !== false);
  }

  async function fetchAgentCatalog(machineId = "local", signal?: AbortSignal, recheck = false): Promise<AgentCatalogResponse> {
    const bounded = new AbortController();
    const end = () => bounded.abort();
    const timer = setTimeout(end, 30_000);
    if (signal?.aborted) end();
    else signal?.addEventListener("abort", end, { once: true });
    try {
      return await getJson<AgentCatalogResponse>(`${machinePath(machineId, "agent-catalog")}?${USAGE_PROVIDERS_QUERY}${recheck ? "&recheck=1" : ""}`, { signal: bounded.signal, cache: "no-store" });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
    }
  }

  async function startAgentInstall(agent: string, machineId = "local", alternative?: number): Promise<AgentTabStarted> {
    return postJson(machinePath(machineId, "agent-catalog/install"), alternative === undefined ? { agent } : { agent, alternative });
  }

  async function fetchIntegrations(machineId = "local"): Promise<IntegrationsResponse["integrations"]> {
    return (await getJson<IntegrationsResponse>(machinePath(machineId, "integrations"))).integrations;
  }

  /** This PC's agent skills (GET /api/agent-skills): what Ovis installed for coding agents, and each copy's state. */
  async function fetchAgentSkills(): Promise<AgentSkillsResponse> {
    return getJson<AgentSkillsResponse>("/api/agent-skills");
  }

  async function changeAgentSkills(action: AgentSkillsChange["action"]): Promise<AgentSkillsResponse> {
    return postJson("/api/agent-skills", { action } satisfies AgentSkillsChange);
  }

  async function fetchAgentCommands(agent: string, cwd: string | null, machineId = "local"): Promise<SlashCommand[]> {
    const query = new URLSearchParams({ agent, ...(cwd === null || cwd.trim() === "" ? {} : { cwd }) });
    return (await getJson<{ commands: SlashCommand[] }>(`${machinePath(machineId, "agent/commands")}?${query.toString()}`)).commands;
  }

  async function fetchPaneOmoActivity(paneId: string, machineId = "local"): Promise<{ tasks: OmoActivity["tasks"]; runs: OmoActivity["runs"]; serverTime: string | null; moreRunning: number }> {
    const activity = await getJson<Partial<OmoActivity>>(machinePath(machineId, `pane/omo-tasks?pane_id=${encodeURIComponent(paneId)}`));
    return { tasks: activity.tasks ?? [], runs: activity.runs ?? [], serverTime: activity.server_time ?? null, moreRunning: typeof activity.more_running === "number" && activity.more_running > 0 ? activity.more_running : 0 };
  }

  /**
   * GET /api/pane/background-agent: what a running Claude Code subagent's own transcript holds now,
   * read-only and bounded (its dispatch prompt, its prose and the tools it called), for the
   * background-task list's detail sheet. The PC resolves the session and the files: the caller
   * names a pane and the agent id the list gave it, nothing else.
   */
  async function fetchPaneBackgroundAgent(paneId: string, agentId: string, machineId = "local"): Promise<PaneBackgroundAgentDetail> {
    const query = new URLSearchParams({ pane_id: paneId, agent_id: agentId });
    return await getJson<PaneBackgroundAgentDetail>(machinePath(machineId, `pane/background-agent?${query.toString()}`));
  }

  async function fetchPaneArtifacts(paneId: string, machineId = "local"): Promise<ClaudeArtifact[]> {
    return (await getJson<{ artifacts: ClaudeArtifact[] }>(machinePath(machineId, `pane/artifacts?pane_id=${encodeURIComponent(paneId)}`))).artifacts;
  }

  async function fetchPaneBtw(paneId: string, machineId = "local", signal?: AbortSignal): Promise<OmpBtwHistory> {
    const answer = await getJson<Partial<OmpBtwHistory>>(machinePath(machineId, `pane/btw?pane_id=${encodeURIComponent(paneId)}`), { signal } as RequestInit);
    return { topics: answer.topics ?? [], more: answer.more === true };
  }

  /**
   * A side question (the chat's `/btw`) about the pane's conversation, or a follow-up in the side conversation `thread`
   * an answer named: the server holds it until the agent answers, for minutes at most.
   */
  async function askSideQuestion(paneId: string, question: string, machineId = "local", signal?: AbortSignal, thread?: string): Promise<SideQuestionAnswer> {
    const url = machinePath(machineId, "pane/side-question");
    const response = await apiFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-herdr-machine": "1" },
      body: JSON.stringify({ pane_id: paneId, question, ...(thread ? { thread } : {}) }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) throw await errorFrom(url, response);
    return await response.json() as SideQuestionAnswer;
  }

  /** The side question's card closed: the server throws its copy of the conversation away. */
  async function closeSideQuestion(thread: string, machineId = "local"): Promise<void> {
    await sendJson(machinePath(machineId, "pane/side-question/close"), "POST", { thread }, true);
  }

  async function fetchPanePlan(paneId: string, machineId = "local"): Promise<{ steps: PlanStep[] | null; serverTime: string | null }> {
    const answer = await getJson<Partial<PanePlan>>(machinePath(machineId, `pane/plan?pane_id=${encodeURIComponent(paneId)}`));
    return { steps: answer.plan?.steps ?? null, serverTime: answer.server_time ?? null };
  }

  async function fetchPaneFiles(paneId: string, query: string, limit = 20, machineId = "local"): Promise<string[]> {
    const params = new URLSearchParams({ pane_id: paneId, q: query, limit: String(limit) });
    return (await getJson<{ files: string[] }>(machinePath(machineId, `pane/files?${params.toString()}`))).files;
  }

  async function fetchPaneDocuments(paneId: string, machineId = "local", signal?: AbortSignal): Promise<PaneDocuments> {
    return getJson<PaneDocuments>(machinePath(machineId, `pane/docs?pane_id=${encodeURIComponent(paneId)}`), { signal } as RequestInit);
  }

  async function fetchPanePromptState(paneId: string, machineId = "local", signal?: AbortSignal): Promise<{ prompt: InteractivePrompt | null; suggestion: string | null; restored: string | null; outcomes: CommandOutcome[] }> {
    const body = await promptState(getJson, machineId, paneId, signal);
    return {
      prompt: body.prompt,
      suggestion: typeof body.suggestion === "string" && body.suggestion !== "" ? body.suggestion : null,
      restored: typeof body.restored === "string" && body.restored !== "" ? body.restored : null,
      outcomes: Array.isArray(body.outcomes) ? body.outcomes : [],
    };
  }

  /** The one way a card is answered: the server reads the prompt again and presses for it. Never type a guessed digit key instead. */
  async function answerPanePrompt(answer: PromptAnswer, machineId = "local"): Promise<void> {
    await answerPrompt((url, body) => sendJson(url, "POST", body), machineId, answer);
  }

  function fetchPaneCommands(paneId: string, machineId = "local", signal?: AbortSignal): Promise<SlashCommand[]> {
    return paneCommands(getJson, machineId, paneId, signal);
  }

  async function readTranscript(paneId: string, lines: number, source: "recent" | "recent_unwrapped", machineId: string, signal: AbortSignal): Promise<PaneReadResult> {
    return transcript(getJson, machineId, paneId, { lines, source, format: "text", signal });
  }

  function uploadAttachment(paneId: string, data: string, contentType: string, machineId: string, name?: string): Promise<{ path: string }> {
    return postJson(machinePath(machineId, "pane/image"), attachment(paneId, data, contentType, name));
  }

  function readPage(url: string, options: Parameters<typeof readConversation>[2]) {
    return readConversation(apiFetch, url, options);
  }

  async function shareSeen(finish: SeenFinish, presented: SeenPresentation | undefined, machineId: string): Promise<void> {
    const url = machinePath(machineId, "seen");
    const response = await apiFetch(url, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(presented === undefined ? finish : { ...finish, presented }) });
    if (!response.ok && response.status !== 404 && response.status !== 403) throw await errorFrom(url, response);
  }

  return {
    shareSeen, fetchSession, searchPaneConversation, fetchPluginActions, runPluginAction, fetchPluginActionStatus,
    fetchResumeCandidates, resumeKeptConversation, discardKeptConversation,
    fetchPaneScroll, scrollPane, findPane, fetchPaneSelection, closePane, focusPane, fetchPaneModel,
    fetchAgentModels, changePaneModel, renamePane, renameAgent, splitPane, zoomPane, swapPane, swapPaneWith,
    movePaneBeside, setSplitRatio, resizePane, clearPane, fetchAgentKinds, fetchAgentCatalog, startAgentInstall,
    fetchIntegrations, fetchAgentSkills, changeAgentSkills, fetchAgentCommands, fetchPaneOmoActivity, fetchPaneBackgroundAgent, fetchPaneArtifacts,
    fetchPaneBtw, askSideQuestion, closeSideQuestion, fetchPanePlan, fetchPaneFiles, fetchPaneDocuments,
    fetchPanePromptState, answerPanePrompt, fetchPaneCommands, readTranscript, uploadAttachment, readPage,
  };
}

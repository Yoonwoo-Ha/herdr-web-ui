import { createContext, useContext, useMemo } from "react";
import * as api from "./api.ts";
import type { PullRequestTarget, RepoDiffQuery } from "@ovis/sdk/host";
import { host } from "../../../../next/bridge/lib/host.ts";
import type { HerdrIdentity } from "../../../../packages/protocol/machines.ts";
import type { CreateTabRequest, CreateWorkspaceRequest, CreateWorktreeRequest, OpenWorktreeRequest, PaneDirection, PluginActionRequest, RemoveWorktreeRequest, SessionHistoryAgent, SessionResumeRequest, SplitPaneDirection } from "../../../../packages/protocol/protocol.ts";
import type { ZoomMode } from "./layoutMap.ts";
import { ReorderCoordinator } from "./workspaceOrder.ts";
export const MachineContext = createContext("local");
export const useMachineId = () => useContext(MachineContext);
/**
 * Which layout calls a PC's herdr answers, so the components offer only those, as VS Code's `when`
 * clauses leave a command out of its menus where it cannot run: renaming workspaces and tabs,
 * splitting a pane, moving a one-pane tab to another workspace, `arrange` for the rest (reordering,
 * swap, zoom, resize, pane names) and the worktree actions. herdr's TUI server answers all of them;
 * herdr-core (packages/protocol/machines.ts HerdrIdentity.runtime) only as its `layout` says. App provides it per PC beside MachineContext (the selected PC, each half of
 * the split view, each PC's sidebar); everything outside App, as for herdr's own TUI server.
 */
export interface LayoutOffer { rename: boolean; split: boolean; move: boolean; arrange: boolean; worktrees: boolean }
export const FULL_LAYOUT: LayoutOffer = Object.freeze({ rename: true, split: true, move: true, arrange: true, worktrees: true });
const NO_LAYOUT: LayoutOffer = Object.freeze({ rename: false, split: false, move: false, arrange: false, worktrees: false });
const coreOffers = new Map<string, LayoutOffer>();
export const AppLayoutContext = createContext<LayoutOffer>(FULL_LAYOUT);
export const useAppLayout = () => useContext(AppLayoutContext);
export const appLayoutOf = (herdr: HerdrIdentity | undefined): LayoutOffer => {
  if (herdr === undefined) return NO_LAYOUT;
  if (herdr.runtime !== "herdr-core") return FULL_LAYOUT;
  const { rename = false, split = false, move = false, arrange = false, worktrees = false } = herdr.layout ?? {};
  const key = `${rename}:${split}:${move}:${arrange}:${worktrees}`;
  let offer = coreOffers.get(key);
  if (!offer) coreOffers.set(key, offer = Object.freeze({ rename, split, move, arrange, worktrees }));
  return offer;
};
export const ReorderContext = createContext(new ReorderCoordinator());
export const useReorderCoordinator = () => useContext(ReorderContext);
export function useMachineApi() {
  const id = useMachineId();
  return useMemo(() => ({
    fetchPaneTranscript: (pane: string, lines: number, signal?: AbortSignal) => api.fetchPaneTranscript(pane, lines, id, signal),
    fetchPaneConversation: (pane: string, page?: api.ConversationPageQuery) => api.fetchPaneConversation(pane, id, page),
    peekPaneConversation: (pane: string, prompts?: number) => api.peekPaneConversation(pane, id, prompts),
    searchPaneConversation: (pane: string, query: string, page?: Parameters<typeof api.searchPaneConversation>[3]) => api.searchPaneConversation(pane, query, id, page),
    fetchPanePrompt: (pane: string) => api.fetchPanePrompt(pane, id),
    fetchPanePromptState: (pane: string, signal?: AbortSignal) => api.fetchPanePromptState(pane, id, signal),
    answerPanePrompt: (answer: Parameters<typeof api.answerPanePrompt>[0]) => api.answerPanePrompt(answer, id),
    uploadPaneImage: (pane: string, image: Blob) => api.uploadPaneImage(pane, image, id),
    fetchPaneCommands: (pane: string) => api.fetchPaneCommands(pane, id),
    fetchAgentCommands: (agent: string, cwd: string | null) => api.fetchAgentCommands(agent, cwd, id),
    fetchPaneFiles: (pane: string, query: string, limit = 20) => api.fetchPaneFiles(pane, query, limit, id),
    fetchPaneDocuments: (pane: string, signal?: AbortSignal) => api.fetchPaneDocuments(pane, id, signal),
    findPane: (request: Parameters<typeof api.findPane>[0]) => api.findPane(request, id),
    fetchPaneScroll: (pane: string) => api.fetchPaneScroll(pane, id),
    scrollPane: (pane: string, offset: number) => api.scrollPane(pane, offset, id),
    fetchPaneOmoActivity: (pane: string) => api.fetchPaneOmoActivity(pane, id),
    fetchPaneBackgroundAgent: (pane: string, agent: string) => api.fetchPaneBackgroundAgent(pane, agent, id),
    fetchPanePlan: (pane: string) => api.fetchPanePlan(pane, id),
    fetchPaneArtifacts: (pane: string) => api.fetchPaneArtifacts(pane, id),
    fetchPaneBtw: (pane: string, signal?: AbortSignal) => api.fetchPaneBtw(pane, id, signal),
    askSideQuestion: (pane: string, question: string, signal?: AbortSignal, thread?: string) => api.askSideQuestion(pane, question, id, signal, thread),
    closeSideQuestion: (thread: string) => api.closeSideQuestion(thread, id),
    fetchPaneModel: (pane: string, signal?: AbortSignal) => api.fetchPaneModel(pane, id, signal),
    fetchAgentModels: (agent: string, signal?: AbortSignal, again?: boolean) => api.fetchAgentModels(agent, id, signal, again),
    changePaneModel: (change: Parameters<typeof api.changePaneModel>[0]) => api.changePaneModel(change, id),
    closePane: (pane: string) => api.closePane(pane, id),
    focusPane: (pane: string) => api.focusPane(pane, id),
    closeWorkspace: (workspace: string, closeGroup = false) => host.workspaces.closeWorkspace(workspace, id, closeGroup),
    createWorktree: (request: CreateWorktreeRequest) => host.workspaces.createWorktree(request, id),
    listWorktrees: (workspace: string) => host.workspaces.listWorktrees(workspace, id),
    readWorktreeInventory: (workspaces: readonly string[]) => host.workspaces.readWorktreeInventory(workspaces, id),
    openWorktree: (request: OpenWorktreeRequest) => host.workspaces.openWorktree(request, id),
    removeWorktree: (request: RemoveWorktreeRequest) => host.workspaces.removeWorktree(request, id),
    renamePane: (pane: string, label: string) => api.renamePane(pane, label, id),
    renameAgent: (pane: string, name: string | null) => api.renameAgent(pane, name, id),
    splitPane: (pane: string, direction: SplitPaneDirection, focus = false) => api.splitPane(pane, direction, focus, id),
    zoomPane: (pane: string, mode: ZoomMode) => api.zoomPane(pane, mode, id),
    swapPane: (pane: string, direction: PaneDirection) => api.swapPane(pane, direction, id),
    swapPaneWith: (pane: string, target: string) => api.swapPaneWith(pane, target, id),
    movePaneBeside: (pane: string, target: string, side: PaneDirection) => api.movePaneBeside(pane, target, side, id),
    setSplitRatio: (tab: string, path: boolean[], ratio: number) => api.setSplitRatio(tab, path, ratio, id),
    resizePane: (pane: string, direction: PaneDirection) => api.resizePane(pane, direction, id),
    clearPane: (pane: string) => api.clearPane(pane, id),
    renameWorkspace: (workspace: string, label: string) => host.workspaces.renameWorkspace(workspace, label, id),
    moveWorkspace: (workspace: string, index: number) => host.workspaces.moveWorkspace(workspace, index, id),
    fetchAgentKinds: () => api.fetchAgentKinds(id),
    fetchIntegrations: () => api.fetchIntegrations(id),
    fetchDirectories: (path: string, hidden: boolean, files = false, pane: string | null = null) => host.files.fetchDirectories(path, hidden, id, files, pane),
    createDirectory: (path: string, name: string) => host.files.createDirectory(path, name, id),
    fetchFileInfo: (path: string, pane: string | null) => host.files.fetchFileInfo(path, pane, id),
    fileUrl: (path: string, pane: string | null, download = false) => host.files.fileUrl(path, pane, id, download),
    fetchEditableText: (path: string, pane: string) => host.files.fetchEditableText(path, pane, id),
    saveEditableText: (request: Parameters<typeof host.files.saveEditableText>[0]) => host.files.saveEditableText(request, id),
    fetchRepoDiffFiles: (query: RepoDiffQuery) => host.files.fetchRepoDiffFiles(query, id),
    fetchRepoDiffFile: (query: RepoDiffQuery, path: string, oldPath: string | null) => host.files.fetchRepoDiffFile(query, path, oldPath, id),
    fetchRepoDiffRefs: (query: Pick<RepoDiffQuery, "paneId" | "directory">) => host.files.fetchRepoDiffRefs(query, id),
    fetchPullRequest: (target: PullRequestTarget) => host.files.fetchPullRequest(target, id),
    fetchPullRequestLog: (target: PullRequestTarget, jobId: string, githubHost: string) => host.files.fetchPullRequestLog(target, jobId, githubHost, id),
    mergePullRequest: (target: PullRequestTarget, merge: Parameters<typeof host.files.mergePullRequest>[1]) => host.files.mergePullRequest(target, merge, id),
    resolveGitTarget: (input: string, signal?: AbortSignal) => host.files.resolveGitTarget(input, id, signal),
    cloneRepository: (request: Parameters<typeof host.files.cloneRepository>[0], signal?: AbortSignal) => host.files.cloneRepository(request, id, signal),
    fetchPullRequestsOverview: (refresh = false, signal?: AbortSignal) => host.files.fetchPullRequestsOverview(refresh, id, signal),
    createWorkspace: (request: CreateWorkspaceRequest) => host.workspaces.createWorkspace(request, id),
    createTab: (request: CreateTabRequest) => host.workspaces.createTab(request, id),
    fetchSessionHistory: (workspace: string, agent: SessionHistoryAgent, pane: string | null = null) => host.workspaces.fetchSessionHistory(workspace, agent, id, pane),
    fetchCodexHistoryView: (paneId: string, threadId: string, before?: string, signal?: AbortSignal) => host.workspaces.fetchCodexHistoryView(paneId, threadId, id, before, signal),
    resumeSession: (request: SessionResumeRequest) => host.workspaces.resumeSession(request, id),
    sessionHistoryOffered: () => host.workspaces.sessionHistoryOffered(id),
    renameTab: (tab: string, label: string) => host.workspaces.renameTab(tab, label, id),
    closeTab: (tab: string) => host.workspaces.closeTab(tab, id),
    moveTab: (tab: string, index: number) => host.workspaces.moveTab(tab, index, id),
    moveTabToWorkspace: (tab: string, workspace: string) => host.workspaces.moveTabToWorkspace(tab, workspace, id),
    fetchPluginActions: () => api.fetchPluginActions(id),
    runPluginAction: (request: PluginActionRequest) => api.runPluginAction(request, id),
    fetchPluginActionStatus: (pluginId: string, logId: string) => api.fetchPluginActionStatus(pluginId, logId, id),
  }), [id]);
}

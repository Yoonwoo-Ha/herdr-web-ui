export {
  createOvisClient,
  type OvisClient,
  type OvisClientHttpOptions,
  type OvisClientOptions,
  type OvisClientTransportOptions,
} from "./client.ts";

export { createNativeClient, type NativeClient, type NativeClientOptions } from "./core.ts";
export type { MachineExecRequest, MachineExecResult } from "../protocol/machine-exec.ts";
export type { JobHandle, JobsApi } from "./jobs.ts";
export type { JobStart, JobResult, JobState, JobStatus } from "../protocol/machine-jobs.ts";
export type { TasksApi } from "./native-tasks.ts";
export { taskNeedsAttention, type BackgroundTaskStart, type NativeTask, type NativeTaskState, type TaskAgent, type TaskAssign, type TaskReport, type TaskStart, type WorkerArtifact } from "../protocol/native-task.ts";
export type {
  LiveSession, ModelChangeOptions, SessionHandle, SessionReadOptions, SelfOptions, SpawnSessionOptions, SpawnedSession, SessionSendOptions, SessionsApi,
  CancelDelegationOptions, DelegateOptions, Delegation, DelegationState, DelegationsOptions,
  SessionHistoryOptions, SessionResumeOptions, ConversationResponse, PaneModelChanged,
  PaneModelState, SessionHistoryAgent, SessionHistoryResponse, SessionResumeResponse, SlashCommand,
} from "./core.ts";

// Re-export errors
export {
  OvisError,
  assertKnownKeys,
  fromFapError,
  fromHttpError,
  isOvisError,
  toOvisError,
  toSafeErrorPayload,
  type OvisErrorKind,
  type OvisErrorOptions,
  type SafeSerializedOvisError,
  type SerializedOvisError,
} from "./errors.ts";

// Re-export transport
export {
  assertValidMachineId,
  createHttpTransport,
  isLoopbackHostname,
  requestJson,
  sendJson,
  transportFetch,
  wsEventsPath,
  type HttpTransportOptions,
  type OvisCaller,
  type OvisEventSourceConstructor,
  type OvisEventSourceLike,
  type OvisSocketCloseEvent,
  type OvisSocketMessageEvent,
  type OvisTransport,
  type OvisWebSocketConstructor,
  type OvisWebSocketLike,
} from "./transport.ts";

// Re-export FAP client & support
export {
  FAP_WIRE,
  fapSocketPath,
  type FapLinkMode,
  type FapAnySocketPath,
  type FapOperateSocketPath,
  type FapReadSocketPath,
  LinkUnavailableError,
  StreamEndedError,
  createFapLink,
  createFapSupport,
  type CreateFapLinkOptions,
  type FapLink,
  type FapLinkOptions,
  type FapSocketOpen,
  type FapSupport,
  type FapSupportConnectOptions,
  type LinkUnavailable,
} from "./fap-client.ts";

// Re-export domain APIs & types
export {
  createAgentsApi,
  type AgentsApi,
  type CancelEntityKind,
  type CreateThreadOptions,
  type FapCallOptions,
  type ListHarnessesOptions,
  type ListModelsOptions,
  type ListThreadsOptions,
  type PermissionPreset,
  type ReasoningLevel,
  type ReasoningScope,
  type SessionsOptions,
  type ThreadAnswerRequestOptions,
  type ThreadCloseOptions,
  type ThreadConfigValue,
  type ThreadHandle,
  type ThreadInterruptOptions,
  type ThreadReadOptions,
  type ThreadReadView,
  type ThreadRenameOptions,
  type ThreadRetractOptions,
  type ThreadScopeOptions,
  type ThreadSendDelivery,
  type ThreadSendOptions,
  type ThreadSetModelOptions,
  type ThreadSetReasoningOptions,
  type ThreadState,
  type ThreadSubscribeOptions,
} from "./agents.ts";

export {
  createTerminalsApi,
  type TerminalDelivery,
  type TerminalHandle,
  type TerminalListOptions,
  type TerminalReadOptions,
  type TerminalResizeOptions,
  type TerminalSendOptions,
  type TerminalSendResult,
  type TerminalsApi,
} from "./terminals.ts";

export {
  createWorkspacesApi,
  type CloseWorkspaceOptions,
  type CreateTabOptions,
  type CreateWorkspaceOptions,
  type CreateWorktreeOptions,
  type RemoveWorktreeOptions,
  type SplitPaneOptions,
  type WorkspaceAgentLaunch,
  type WorkspaceListOptions,
  type WorkspacesApi,
  type WorktreesApi,
} from "./workspaces.ts";

export {
  createBrowserApi,
  type BrowserApi,
  type BrowserCdp,
  type BrowserDriver,
  type BrowserPanelOptions,
  type BrowserPanelPlaced,
  type BrowserPlace,
  type CloseBrowserPanelOptions,
  type ControlOptions,
  type OpenBrowserPanelOptions,
} from "./browser.ts";

export {
  DEFAULT_MAX_FILE_READ_BYTES,
  createFilesApi,
  encodeBase64,
  type FileDiffListOptions,
  type FileDiffOptions,
  type FileDiffPatchOptions,
  type FileReadOptions,
  type FileReadResult,
  type FileStatOptions,
  type FileTextOptions,
  type FilesApi,
  type SearchConversationOptions,
  type UploadImageOptions,
  type UploadImageResult,
} from "./files.ts";

export {
  createUsageApi,
  type UsageAccountSummary,
  type UsageAccountsReport,
  type UsageApi,
  type UsageQuotasOptions,
} from "./usage.ts";

export {
  createMachineClient,
  createMachinesApi,
  type FanoutFulfilled,
  type FanoutOptions,
  type FanoutRejected,
  type FanoutResult,
  type FanoutSkipped,
  type ListMachinesOptions,
  type MachineClient,
  type MachinesApi,
} from "./machine-client.ts";

export {
  openOvisEvents,
  type OvisEvent,
  type OvisEventStream,
  type OvisEventsOptions,
  type SessionEvent,
  type SessionEventStream,
} from "./events.ts";

export {
  OVIS_SDK_SURFACE,
  createSurface,
  filterSurfaceEntries,
  matchesToolPattern,
  type SurfaceFilter,
  getSurfaceEntry,
  invokeSurface,
  isSurfaceEntryReadOnly,
  listSurfaceEntries,
  type InvokeSurfaceOptions,
  type JsonSchemaObject,
  type OvisSurfaceClient,
  type OvisSurfaceEntry,
  type SurfaceAccess,
  type SurfaceCategory,
} from "./surface.ts";

// Re-export key FAP & protocol types for convenience
export type {
  AccessCeiling,
  Cursor,
  Delivered,
  EntityLine,
  ErrorCode as FapErrorCode,
  EventVocabulary,
  FapError,
  Hello as FapHello,
  Json,
  JsonObject,
  Link,
  PresetCeiling,
  Result as FapResult,
  StopSignal,
  SubscribeParams,
  ThreadEvent,
  UsageLine,
} from "../fap-link/link.ts";
export type { FapSocketPath, SocketHello } from "../fap-link/socket.ts";
export type { BrowserPanel, BrowserPanelDisplay, BrowserPanelOwner, BrowserRefusal } from "../protocol/browser-panel.ts";
export type { ActionResult, AgentAction, BrowserControl, ControlAction, ControlCdp, ControlFrame, ControlStarted, ControlState, PageElement, PageRead, PersonInput } from "../protocol/browser-control.ts";
export type { ConversationSearchResponse } from "../protocol/conversation-search.ts";
export type { EditableText, FileInfo } from "../protocol/files.ts";
export { machinePath, type Machine, type MachineRoster } from "../protocol/machines.ts";
export type { PaneDirection, PaneResized, PaneSplit, SplitPaneDirection } from "../protocol/pane-layout.ts";
export type { HerdrPane, HerdrWorkspace, SessionSnapshot } from "../protocol/protocol.ts";
export type { RepoDiffFileList, RepoDiffFilePatch, RepoDiffScope } from "../protocol/repo-diff.ts";
export type { PaneReadResult, ReadFormat, ReadSource } from "../protocol/runtime-api.ts";
export type { ServerMessage } from "../protocol/socket-frames.ts";
export type { ProviderUsage, UsageProviderId, UsageReport } from "../protocol/usage.ts";
export type {
  TabCreated,
  WorkspaceCreated,
  WorktreeListing,
  WorktreeOpened,
  WorktreeRemoved,
} from "../protocol/workspace-lifecycle.ts";
export type { SessionTarget } from "../protocol/live-session.ts";
export { OvisChannel, type OvisChannelHandlers, type OvisFrameHandler } from "./channel.ts";
export { keepEventSource, type OvisEventSourceHandlers, STREAM_REOPEN_MS, STREAM_REOPEN_MAX_MS } from "./event-source.ts";
export type { PanePromptResponse, PromptAnswer } from "../protocol/pane-prompt.ts";

export { createWorkerPlan, type WorkerDestination, type WorkerProgress, type WorkerStep } from "./worker-plan.ts";
export { chooseWorker, type WorkerChoice } from "./worker-choice.ts";

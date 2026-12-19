import { OvisError, assertKnownKeys } from "./errors.ts";
import { eventScope } from "./events.ts";
import { type FapLink, type FapLinkMode, createFapLink } from "./fap-client.ts";
import { type MachineClient, type MachinesApi, createMachinesApi } from "./machine-client.ts";
import {
  type HttpTransportOptions,
  type OvisTransport,
  assertValidMachineId,
  createHttpTransport,
} from "./transport.ts";

export interface OvisClientTransportOptions {
  readonly transport: OvisTransport;
  readonly fapMode?: FapLinkMode | undefined;
}

export interface OvisClientHttpOptions extends HttpTransportOptions {
  readonly fapMode?: FapLinkMode | undefined;
}

export type OvisClientOptions = OvisClientTransportOptions | OvisClientHttpOptions;

export interface OvisClient extends AsyncDisposable, Omit<MachineClient, "id" | "fapLink"> {
  readonly transport: OvisTransport;
  readonly fapMode: FapLinkMode;
  readonly machines: MachinesApi;
  machine(id: string): MachineClient;
  fapLink(machineId?: string, mode?: FapLinkMode): FapLink;
  close(): Promise<void>;
}

const TRANSPORT_OPTION_KEYS = ["transport", "fapMode"] as const;

/** An omitted id or `local` is this host; an explicit empty id is invalid, as everywhere else in the SDK. */
function normalizeMachineKey(machineId?: string): string {
  if (machineId === undefined || machineId === "local") return "local";
  return assertValidMachineId(machineId);
}

function validateFapMode(mode?: FapLinkMode): FapLinkMode {
  if (mode === undefined) return "operate";
  if (mode !== "operate" && mode !== "read") {
    throw new OvisError({
      kind: "usage",
      code: "invalid_fap_mode",
      message: `Invalid fapMode "${String(mode)}": expected "operate" or "read".`,
    });
  }
  return mode;
}

/**
 * Creates a portable `@ovis/sdk` client targeting an Ovis host over HTTP/WebSocket or a custom `OvisTransport`.
 * Manages reusable FAP links per `(mode, machine)` target (never sharing operate and read links)
 * and tears down all active links and event streams on `close()` / `await using`.
 */
export function createOvisClient(options: OvisClientOptions): OvisClient {
  if (typeof options !== "object" || options === null) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_options",
      message: "createOvisClient requires an options object with either transport or url.",
    });
  }

  const defaultFapMode = validateFapMode(options.fapMode);

  let transport: OvisTransport;
  if ("transport" in options) {
    assertKnownKeys(options as unknown as Record<string, unknown>, TRANSPORT_OPTION_KEYS, "createOvisClient");
    transport = options.transport;
  } else {
    const { fapMode: _fapMode, ...httpOptions } = options;
    transport = createHttpTransport(httpOptions);
  }

  const links = new Map<string, FapLink>();
  const streams = eventScope();
  let closed = false;

  const getFapLink = (machineId?: string, requestedMode?: FapLinkMode): FapLink => {
    const mode = requestedMode === undefined ? defaultFapMode : validateFapMode(requestedMode);
    if (defaultFapMode === "read" && mode !== "read") {
      throw new OvisError({
        kind: "forbidden",
        code: "read_only",
        message: "Cannot open an operate FAP link on a client configured with fapMode: \"read\".",
      });
    }
    const machineKey = normalizeMachineKey(machineId);
    const key = `${mode}:${machineKey}`;
    const existing = links.get(key);
    if (existing !== undefined) return existing;
    const link = createFapLink(
      (path) => transport.openSocket(path),
      {
        ...(machineKey === "local" ? {} : { machineId: machineKey }),
        mode,
      },
    );
    if (closed) {
      void link.close();
      return link;
    }
    links.set(key, link);
    void link.ended.then(() => {
      if (links.get(key) === link) links.delete(key);
    });
    return link;
  };

  const closeFapLink = async (machineId?: string, requestedMode?: FapLinkMode): Promise<void> => {
    const machineKey = normalizeMachineKey(machineId);
    const modesToClose: readonly FapLinkMode[] =
      requestedMode === undefined ? ["operate", "read"] : [validateFapMode(requestedMode)];
    const toClose: FapLink[] = [];
    for (const mode of modesToClose) {
      const key = `${mode}:${machineKey}`;
      const existing = links.get(key);
      if (existing !== undefined) {
        links.delete(key);
        toClose.push(existing);
      }
    }
    if (toClose.length > 0) {
      await Promise.allSettled(toClose.map((link) => link.close()));
    }
  };

  const machines = createMachinesApi({
    transport,
    fapMode: defaultFapMode,
    getFapLink,
    closeFapLink,
    trackEventStream: streams.track,
  });
  const local = machines.get("local");

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    const linksToClose = [...links.values()];
    links.clear();
    await Promise.allSettled([
      ...linksToClose.map((link) => link.close()),
      streams.close(),
    ]);
  };

  return {
    transport,
    fapMode: defaultFapMode,
    machines,
    machine: (id: string) => machines.get(id),
    agents: local.agents,
    sessions: local.sessions,
    tasks: local.tasks,
    jobs: local.jobs,
    spawn: input => local.spawn(input),
    exec: options => local.exec(options),
    terminals: local.terminals,
    workspaces: local.workspaces,
    browser: local.browser,
    files: local.files,
    usage: local.usage,
    events: options => local.events(options),
    fapLink: (machineId?: string, mode?: FapLinkMode) => getFapLink(machineId, mode),
    close,
    [Symbol.asyncDispose]: close,
  };
}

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

import { EXEC_PATH, validMachineExec, type MachineExecRequest, type MachineExecResult } from "../protocol/machine-exec.ts";
import { machinePath } from "../protocol/machines.ts";
import { createAsksApi } from "./asks.ts";
import { createBrowserApi } from "./browser.ts";
import { assertKnownKeys, OvisError } from "./errors.ts";
import { openOvisEvents, type OvisEventsOptions, type TrackEventStream } from "./events.ts";
import { createFilesApi } from "./files.ts";
import { createJobsApi } from "./jobs.ts";
import type { JobStart } from "../protocol/machine-jobs.ts";
import { createTasksApi } from "./native-tasks.ts";
import { createSessionsApi } from "./sessions.ts";
import { createTerminalsApi } from "./terminals.ts";
import { assertValidMachineId, createHttpTransport, sendSessionChange, type HttpTransportOptions, type OvisTransport } from "./transport.ts";
import { createUsageApi } from "./usage.ts";
import { createWorkspacesApi } from "./workspaces.ts";

export type NativeClientOptions = HttpTransportOptions | { readonly transport: OvisTransport };
export type NativeClient = ReturnType<typeof createNativeClient>;

/** One machine's native resources. Each events() subscriber owns its stream. */
export function createNativeClient(options: NativeClientOptions, machineId = "local", track?: TrackEventStream) {
  const id = assertValidMachineId(machineId);
  if (typeof options !== "object" || options === null) {
    throw new OvisError({ kind: "usage", code: "invalid_options", message: "Provide a transport or host URL." });
  }
  if ("transport" in options) assertKnownKeys({ ...options }, ["transport"], "createNativeClient");
  const transport = "transport" in options ? options.transport : createHttpTransport(options);
  const terminals = createTerminalsApi(transport, id);
  const jobs = createJobsApi(transport, id);
  return {
    id,
    terminals,
    jobs,
    async spawn(input: JobStart & { readonly signal?: AbortSignal | undefined }) {
      return jobs.get((await jobs.start(input)).id);
    },
    async exec(options: MachineExecRequest & { readonly signal?: AbortSignal | undefined }): Promise<MachineExecResult> {
      const { signal, ...input } = options;
      if (!validMachineExec(input)) throw new OvisError({ kind: "usage", code: "invalid_exec", message: "Pass argv, cwd and optional timeoutSeconds (1 to 60)." });
      return sendSessionChange<MachineExecResult>(transport, machinePath(id, EXEC_PATH), input, signal);
    },
    tasks: createTasksApi(transport, id),
    asks: createAsksApi(transport, id),
    sessions: createSessionsApi(transport, terminals, id, track),
    workspaces: createWorkspacesApi(transport, id),
    browser: createBrowserApi(transport, id),
    files: createFilesApi(transport, id),
    usage: createUsageApi(transport, id),
    events(options?: OvisEventsOptions) {
      const stream = openOvisEvents(transport, id, options);
      return track ? track(stream) : stream;
    },
  };
}

export { OvisError, isOvisError, toSafeErrorPayload } from "./errors.ts";
export { createHttpTransport, type HttpTransportOptions, type OvisTransport } from "./transport.ts";
export type { OvisEvent, OvisEventStream, OvisEventsOptions, SessionEvent, SessionEventStream } from "./events.ts";
export type { MachineExecRequest, MachineExecResult } from "../protocol/machine-exec.ts";
export type { JobHandle, JobsApi } from "./jobs.ts";
export type { JobStart, JobResult, JobState, JobStatus } from "../protocol/machine-jobs.ts";
export type { AsksApi } from "./asks.ts";
export type { Ask, AskChoice, AskState } from "../protocol/ask.ts";
export type { TasksApi } from "./native-tasks.ts";
export { taskNeedsAttention, type NativeTask, type NativeTaskState, type TaskAgent, type TaskAssign, type TaskReport, type TaskStart, type WorkerArtifact } from "../protocol/native-task.ts";
export type { CancelDelegationOptions, DelegateOptions, DelegationsOptions, LiveSession, ModelChangeOptions, SessionHandle, SessionReadOptions, SelfOptions, SpawnSessionOptions, SpawnedSession, SessionsApi } from "./sessions.ts";
export type { Delegation, DelegationState } from "../protocol/delegation.ts";
export type { SessionHistoryOptions } from "./session-requests.ts";
export type { SessionResumeOptions } from "./session-history.ts";
export type { SessionSendOptions, TerminalHandle, TerminalSendResult } from "./terminals.ts";
export type { BrowserApi, BrowserDriver, BrowserPanelOptions, CloseBrowserPanelOptions, OpenBrowserPanelOptions } from "./browser.ts";
export type { BrowserPanel, BrowserPanelDisplay, BrowserPanelOwner } from "../protocol/browser-panel.ts";
export type { ConversationResponse } from "../protocol/conversation.ts";
export type { PaneModelChanged, PaneModelState } from "../protocol/pane-model.ts";
export type { SessionHistoryAgent, SessionHistoryResponse, SessionResumeResponse } from "../protocol/session-history.ts";
export type { SlashCommand } from "../protocol/slash-commands.ts";
export type { SessionTarget } from "../protocol/live-session.ts";
export { OvisChannel, type OvisChannelHandlers, type OvisFrameHandler } from "./channel.ts";
export { keepEventSource, type OvisEventSourceHandlers, STREAM_REOPEN_MS, STREAM_REOPEN_MAX_MS } from "./event-source.ts";
export type { PanePromptResponse, PromptAnswer } from "../protocol/pane-prompt.ts";

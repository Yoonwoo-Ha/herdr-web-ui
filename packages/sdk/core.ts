import { createBrowserApi } from "./browser.ts";
import { assertKnownKeys, OvisError } from "./errors.ts";
import { openOvisEvents, type OvisEventsOptions, type TrackEventStream } from "./events.ts";
import { createFilesApi } from "./files.ts";
import { createSessionsApi } from "./sessions.ts";
import { createTerminalsApi } from "./terminals.ts";
import { assertValidMachineId, createHttpTransport, type HttpTransportOptions, type OvisTransport } from "./transport.ts";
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
  return {
    id,
    terminals,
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
export type { CancelDelegationOptions, DelegateOptions, DelegationsOptions, LiveSession, ModelChangeOptions, SessionHandle, SessionReadOptions, SessionsApi } from "./sessions.ts";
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

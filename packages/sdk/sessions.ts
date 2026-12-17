import type { PanePromptResponse, PromptAnswer } from "../protocol/pane-prompt.ts";
import { answerPrompt, promptState } from "./resource-requests.ts";
import { sidebarAgents } from "../protocol/agent-roster.ts";
import type { ConversationResponse } from "../protocol/conversation.ts";
import { sessionBinding, type SessionTarget, type TargetRefusal } from "../protocol/live-session.ts";
import { machinePath } from "../protocol/machines.ts";
import type { PaneModelChange, PaneModelChanged, PaneModelState } from "../protocol/pane-model.ts";
import type { HerdrPane, SessionSnapshot } from "../protocol/protocol.ts";
import type { SlashCommand } from "../protocol/slash-commands.ts";
import { openSessionEvents, type OvisEventsOptions, type SessionEventStream, type TrackEventStream } from "./events.ts";
import { assertKnownKeys, OvisError } from "./errors.ts";
import { createSessionHistoryApi, type SessionHistoryApi } from "./session-history.ts";
import { submitAgentMessageNow, type SessionSendOptions, type TerminalHandle, type TerminalsApi, type TerminalSendResult } from "./terminals.ts";
import { conversationUrl, PAGE_KEYS, paneCommands, paneModel, readConversation, updatePaneModel, type ConversationPage } from "./session-requests.ts";
import { assertValidMachineId, requestJson, sendSessionChange, type OvisTransport } from "./transport.ts";

export interface LiveSession {
  readonly target: SessionTarget | null;
  /** Why the host can offer no target for this pane, when it names a reason (`target` is then null). */
  readonly targetRefusal: TargetRefusal | null;
  readonly paneId: string;
  readonly terminalId: string;
  readonly workspaceId: string;
  readonly tabId: string;
  readonly agent: string | null;
  readonly label: string | null;
  readonly status: HerdrPane["agent_status"];
  readonly session: HerdrPane["agent_session"];
}

interface RequestOptions {
  readonly signal?: AbortSignal | undefined;
}

export interface ModelChangeOptions extends RequestOptions {
  readonly binding?: string | undefined;
}

export interface SessionReadOptions extends RequestOptions, ConversationPage {}

/** A live pane follows the agent currently in it. A saved conversation has a separate history ID. */
export interface SessionHandle {
  readonly paneId: string;
  readonly terminal: TerminalHandle;
  events(options?: OvisEventsOptions): SessionEventStream;
  read(options?: SessionReadOptions): Promise<ConversationResponse>;
  prompt(options?: RequestOptions): Promise<PanePromptResponse>;
  answer(answer: Omit<PromptAnswer, "pane_id">, options?: RequestOptions): Promise<void>;
  commands(options?: RequestOptions): Promise<SlashCommand[]>;
  model(options?: RequestOptions): Promise<PaneModelState>;
  setModel(model: string, options?: ModelChangeOptions): Promise<PaneModelChanged>;
  setReasoning(effort: string, options?: ModelChangeOptions): Promise<PaneModelChanged>;
  send(message: string, options?: SessionSendOptions): Promise<TerminalSendResult>;
}

export interface SessionsApi extends SessionHistoryApi {
  list(options?: RequestOptions): Promise<LiveSession[]>;
  get(paneId: string): SessionHandle;
}

export function createSessionsApi(transport: OvisTransport, terminals: TerminalsApi, machineId = "local", track?: TrackEventStream): SessionsApi {
  const readJson = <T>(url: string, init: RequestInit) => requestJson<T>(transport, url, { cache: "no-store", ...init });

  function get(paneId: string): SessionHandle {
    const terminal = terminals.get(paneId);
    const change = async (body: PaneModelChange, options: ModelChangeOptions = {}) => {
      assertKnownKeys({ ...options }, ["signal", "binding"], "sessions.model");
      if (options.binding !== undefined) {
        if (typeof options.binding !== "string" || !options.binding) {
          throw new OvisError({ kind: "usage", code: "invalid_binding", message: "Pass the binding from the pane's model choices." });
        }
        body.binding = options.binding;
      }
      const choice = "model" in body ? body.model : body.effort;
      if (typeof choice !== "string" || !choice.trim()) {
        throw new OvisError({ kind: "usage", code: "invalid_model_choice", message: "Choose a model or effort offered by this pane." });
      }
      return updatePaneModel((url, data, signal) => sendSessionChange(transport, url, data, signal), machineId, body, options.signal);
    };
    return {
      paneId,
      terminal,
      events: (options) => openSessionEvents(transport, machineId, paneId, options, track),
      async read(options = {}) {
        const page = { ...options };
        assertKnownKeys(page, [...PAGE_KEYS, "signal"], "sessions.read");
        for (const key of PAGE_KEYS) {
          const value = page[key];
          if (value === undefined) continue;
          if (key === "prompts" ? typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 50
            : typeof value !== "string" || !value.trim()) {
            throw new OvisError({ kind: "usage", code: "invalid_page", message: `Invalid conversation page option: ${key}.` });
          }
        }
        return readConversation<ConversationResponse>(readJson, conversationUrl(paneId, machineId, page), { signal: page.signal });
      },
      async prompt(options = {}) {
        assertKnownKeys({ ...options }, ["signal"], "sessions.prompt");
        return promptState(readJson, machineId, paneId, options.signal);
      },
      async answer(answer, options = {}) {
        assertKnownKeys({ ...options }, ["signal"], "sessions.answer");
        const body = { ...answer };
        assertKnownKeys(body, ["prompt_id", "option_index", "option_indices", "custom_text", "step_back", "step_next", "step_index", "draft"], "sessions.answer");
        if (typeof body.prompt_id !== "string" || !body.prompt_id.trim()) {
          throw new OvisError({ kind: "usage", code: "invalid_prompt", message: "Pass the id of the prompt being answered." });
        }
        return answerPrompt((url, data, signal) => sendSessionChange(transport, url, data, signal), machineId, { ...body, pane_id: paneId }, options.signal);
      },
      async commands(options = {}) {
        assertKnownKeys({ ...options }, ["signal"], "sessions.commands");
        return paneCommands(readJson, machineId, paneId, options.signal);
      },
      async model(options = {}) {
        assertKnownKeys({ ...options }, ["signal"], "sessions.model");
        return paneModel(readJson, machineId, paneId, options.signal);
      },
      setModel: (model, options) => change({ pane_id: paneId, model }, options),
      setReasoning: (effort, options) => change({ pane_id: paneId, effort }, options),
      send: (message, options) => submitAgentMessageNow(transport, machineId, paneId, message, options),
    };
  }

  const { history, resume, observe } = createSessionHistoryApi(transport, machineId);
  return {
    history,
    resume,
    get,
    async list(options = {}) {
      assertKnownKeys({ ...options }, ["signal"], "sessions.list");
      // The passive roster, and beside it the send targets the host confirmed itself. An older host names none.
      const { snapshot, targets, refusals } = await requestJson<{ snapshot: SessionSnapshot; targets?: unknown; refusals?: unknown }>(transport,
        machinePath(assertValidMachineId(machineId), "session/passive?targets=1"), { method: "GET", ...(options.signal && { signal: options.signal }) });
      observe(snapshot.panes);
      const confirmed = (paneId: string): string | null => {
        const binding = typeof targets === "object" && targets !== null ? (targets as Record<string, unknown>)[paneId] : undefined;
        return typeof binding === "string" && binding ? binding : null;
      };
      const refusal = (paneId: string): TargetRefusal | null => {
        const reason = typeof refusals === "object" && refusals !== null ? (refusals as Record<string, unknown>)[paneId] : undefined;
        if (typeof reason !== "object" || reason === null) return null;
        const { code, message } = reason as Record<string, unknown>;
        return typeof code === "string" && code && typeof message === "string" && message ? { code, message } : null;
      };
      return sidebarAgents(snapshot).map(({ pane, canonicalAgent, agentLabel }) => {
        // What a hook or a transcript path reports of Claude Code or Pi is the last conversation seen, never a target:
        // only the host's own check of the process in front is.
        const binding = canonicalAgent === "claude" || canonicalAgent === "pi" ? confirmed(pane.pane_id) : sessionBinding(pane, snapshot.herdr_lifetime);
        return {
          target: binding === null ? null : { machineId, paneId: pane.pane_id, binding },
          targetRefusal: binding === null ? refusal(pane.pane_id) : null,
          paneId: pane.pane_id, terminalId: pane.terminal_id, workspaceId: pane.workspace_id, tabId: pane.tab_id,
          agent: canonicalAgent, label: agentLabel, status: pane.agent_status, session: pane.agent_session,
        };
      });
    },
  };
}

import { sidebarAgents } from "../protocol/agent-roster.ts";
import type { ConversationResponse } from "../protocol/conversation.ts";
import type { PaneModelChange, PaneModelChanged, PaneModelState } from "../protocol/pane-model.ts";
import type { HerdrPane } from "../protocol/protocol.ts";
import type { SlashCommand } from "../protocol/slash-commands.ts";
import { assertKnownKeys, OvisError } from "./errors.ts";
import { createSessionHistoryApi, type SessionHistoryApi } from "./session-history.ts";
import { submitAgentMessageNow, type SessionSendOptions, type TerminalHandle, type TerminalsApi, type TerminalSendResult } from "./terminals.ts";
import { machinePath, readSnapshot, requestJson, sendSessionChange, type OvisTransport } from "./transport.ts";

export interface LiveSession {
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

export interface SessionReadOptions extends RequestOptions {
  readonly before?: string | undefined;
  readonly since?: string | undefined;
  readonly from?: string | undefined;
  readonly prompts?: number | undefined;
}

/** A live pane follows the agent currently in it. A saved conversation has a separate history ID. */
export interface SessionHandle {
  readonly paneId: string;
  readonly terminal: TerminalHandle;
  read(options?: SessionReadOptions): Promise<ConversationResponse>;
  commands(options?: RequestOptions): Promise<SlashCommand[]>;
  model(options?: RequestOptions): Promise<PaneModelState>;
  setModel(model: string, options?: RequestOptions): Promise<PaneModelChanged>;
  setReasoning(effort: string, options?: RequestOptions): Promise<PaneModelChanged>;
  send(message: string, options?: SessionSendOptions): Promise<TerminalSendResult>;
}

export interface SessionsApi extends SessionHistoryApi {
  list(options?: RequestOptions): Promise<LiveSession[]>;
  get(paneId: string): SessionHandle;
}

const PAGE_KEYS = ["before", "since", "from", "prompts"] as const;

export function createSessionsApi(transport: OvisTransport, terminals: TerminalsApi, machineId?: string): SessionsApi {
  const pathOf = (route: string) => machinePath(`/api/pane/${route}`, machineId);

  function get(paneId: string): SessionHandle {
    const terminal = terminals.get(paneId);
    const query = new URLSearchParams({ pane_id: paneId });
    const change = async (body: PaneModelChange, options: RequestOptions = {}) => {
      assertKnownKeys({ ...options }, ["signal"], "sessions.model");
      const choice = "model" in body ? body.model : body.effort;
      if (typeof choice !== "string" || !choice.trim()) {
        throw new OvisError({ kind: "usage", code: "invalid_model_choice", message: "Choose a model or effort offered by this pane." });
      }
      return sendSessionChange<PaneModelChanged>(transport, pathOf("model"), body, options.signal);
    };
    return {
      paneId,
      terminal,
      async read(options = {}) {
        assertKnownKeys({ ...options }, [...PAGE_KEYS, "signal"], "sessions.read");
        const page = new URLSearchParams(query);
        for (const key of PAGE_KEYS) {
          const value = options[key];
          if (value === undefined) continue;
          if (key === "prompts" ? typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 50
            : typeof value !== "string" || !value.trim()) {
            throw new OvisError({ kind: "usage", code: "invalid_page", message: `Invalid conversation page option: ${key}.` });
          }
          page.set(key, String(value));
        }
        return requestJson<ConversationResponse>(transport, `${pathOf("conversation")}?${page}`, { cache: "no-store", ...(options.signal && { signal: options.signal }) });
      },
      async commands(options = {}) {
        assertKnownKeys({ ...options }, ["signal"], "sessions.commands");
        const result = await requestJson<{ commands: SlashCommand[] }>(transport, `${pathOf("commands")}?${query}`, { cache: "no-store", ...(options.signal && { signal: options.signal }) });
        return result.commands;
      },
      async model(options = {}) {
        assertKnownKeys({ ...options }, ["signal"], "sessions.model");
        return requestJson<PaneModelState>(transport, `${pathOf("model")}?${query}`, { cache: "no-store", ...(options.signal && { signal: options.signal }) });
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
      const snapshot = await readSnapshot(transport, machineId, { signal: options.signal });
      observe(snapshot.panes);
      return sidebarAgents(snapshot).map(({ pane, canonicalAgent, agentLabel }) => ({
        paneId: pane.pane_id, terminalId: pane.terminal_id, workspaceId: pane.workspace_id, tabId: pane.tab_id,
        agent: canonicalAgent, label: agentLabel, status: pane.agent_status, session: pane.agent_session,
      }));
    },
  };
}

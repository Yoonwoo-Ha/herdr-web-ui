import { TASK_AGENTS, WORKER_PATH, type WorkerLaunch, type WorkerOpened } from "../protocol/native-task.ts";
import { firstMessageFault } from "../protocol/launch-rules.ts";
import type { PanePromptResponse, PromptAnswer } from "../protocol/pane-prompt.ts";
import { answerPrompt, promptState } from "./resource-requests.ts";
import { paneStatus, type KnownStatus } from "../protocol/agent-status.ts";
import { sidebarAgents } from "../protocol/agent-roster.ts";
import type { ConversationResponse } from "../protocol/conversation.ts";
import { sessionBinding, type SessionTarget, type TargetRefusal } from "../protocol/live-session.ts";
import { LOCAL_MACHINE, machinePath } from "../protocol/machines.ts";
import type { PaneModelChange, PaneModelChanged, PaneModelState } from "../protocol/pane-model.ts";
import type { HerdrPane, SessionSnapshot } from "../protocol/protocol.ts";
import type { SlashCommand } from "../protocol/slash-commands.ts";
import { openSessionEvents, type OvisEventsOptions, type SessionEventStream, type TrackEventStream } from "./events.ts";
import { assertKnownKeys, OvisError, toOvisError } from "./errors.ts";
import { createSessionHistoryApi, type SessionHistoryApi } from "./session-history.ts";
import { submitAgentMessageNow, type SessionSendOptions, type TerminalHandle, type TerminalsApi, type TerminalSendResult } from "./terminals.ts";
import { conversationUrl, PAGE_KEYS, paneCommands, paneModel, readConversation, updatePaneModel, type ConversationPage } from "./session-requests.ts";
import { DELEGATION_REFUSALS, type DelegateAccepted, type Delegation } from "../protocol/delegation.ts";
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
  /** The original status word. Check the target separately before any action. */
  readonly status: HerdrPane["agent_status"];
  /** The pane badge before a viewer's read markers. Older clients can omit it. */
  readonly displayStatus?: KnownStatus;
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

/**
 * A task for another agent's open pane (packages/protocol/delegation.ts), made whole by the host both panes run on: it
 * pins the target's conversation, sends the task once and answers once that send ended. `from` is the delegator's own
 * pane; with the row's `target` from sessions.list, a pane that shows another conversation by now is refused. `key`
 * makes the call idempotent: the same key and request, from the same delegating terminal, answer the task it made and
 * never send again, for 24 hours after that task ended. For a new agent, open its tab first (sessions, tabs) and
 * delegate once sessions.list confirms its target.
 */
export interface DelegateOptions extends RequestOptions {
  readonly from: string;
  readonly to: string;
  readonly message: string;
  readonly key: string;
  readonly target?: SessionTarget | undefined;
}

/** `since` with `waitMs`: the answer waits until a listed task changed after `since` (a task's `updated_at`). */
export interface DelegationsOptions extends RequestOptions {
  readonly paneId?: string | undefined;
  readonly id?: string | undefined;
  readonly since?: number | undefined;
  readonly waitMs?: number | undefined;
}

/**
 * `by`: the delegator's pane, which an agent must name. `takeBack`: the delegator takes the task over again. A task not
 * typed yet ends `cancelled`; one already typed ends `released`, its target untouched.
 */
export interface CancelDelegationOptions extends RequestOptions {
  readonly by?: string | undefined;
  readonly takeBack?: boolean | undefined;
}

/** Identity supplied by an agent's own process, never the focused pane or a screen match. */
export interface SelfOptions extends RequestOptions {
  readonly terminalId?: string | undefined;
  readonly paneId?: string | undefined;
  readonly cwd: string;
  readonly physicalCwd?: string | undefined;
}

export interface SpawnSessionOptions extends RequestOptions, WorkerLaunch {
  readonly prompt?: string | undefined;
}

export interface SpawnedSession extends WorkerLaunch {
  readonly paneId: string;
  readonly terminalId: string;
  readonly machineId: string;
  readonly target: SessionTarget | null;
  readonly reason?: string;
  readonly receipt?: TerminalSendResult;
}

export interface SessionsApi extends SessionHistoryApi {
  spawn(options: SpawnSessionOptions): Promise<SpawnedSession>;
  self(options: SelfOptions): Promise<Pick<LiveSession, "paneId" | "terminalId" | "workspaceId" | "tabId">>;
  list(options?: RequestOptions): Promise<LiveSession[]>;
  get(paneId: string): SessionHandle;
  delegate(options: DelegateOptions): Promise<Delegation>;
  delegations(options?: DelegationsOptions): Promise<Delegation[]>;
  cancelDelegation(id: string, options?: CancelDelegationOptions): Promise<Delegation>;
}

const invalidDelegation = (message: string) => new OvisError({ kind: "usage", code: "invalid_delegation", message });
/** A task is made and cancelled on the PC both panes run on, never through another PC: nothing is sent. */
const remoteDelegation = () => new OvisError({ kind: "unsupported", code: "delegation_remote_unsupported", message: DELEGATION_REFUSALS.remote_unsupported,
  hint: "Run the delegating agent on the PC its target runs on." });
const filled = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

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
  const post = <T>(url: string, body: unknown, signal?: AbortSignal) => sendSessionChange<T>(transport, url, body, signal);

  async function delegations(options: DelegationsOptions = {}): Promise<Delegation[]> {
    assertKnownKeys({ ...options }, ["paneId", "id", "since", "waitMs", "signal"], "sessions.delegations");
    const query = new URLSearchParams();
    if (options.paneId !== undefined) query.set("pane_id", options.paneId);
    if (options.id !== undefined) query.set("id", options.id);
    if (options.since !== undefined) query.set("since", String(options.since));
    if (options.waitMs !== undefined) query.set("wait_ms", String(options.waitMs));
    const search = query.toString();
    const path = machinePath(assertValidMachineId(machineId), `delegations${search ? `?${search}` : ""}`);
    return (await readJson<{ delegations: Delegation[] }>(path, { method: "GET", ...(options.signal && { signal: options.signal }) })).delegations;
  }

  const sessions: SessionsApi = {
    history,
    resume,
    get,
    delegations,
    async spawn(options) {
      assertKnownKeys({ ...options }, ["workspaceId", "agent", "prompt", "label", "signal"], "sessions.spawn");
      const { workspaceId, agent, prompt, label, signal } = options;
      if (!filled(workspaceId) || !TASK_AGENTS.includes(agent) || (prompt !== undefined && (!filled(prompt) || firstMessageFault(prompt, agent)))) {
        throw new OvisError({ kind: "usage", code: "invalid_task", message: "Pass a workspace, agent and optional plain-text prompt." });
      }
      const opened = await sendSessionChange<WorkerOpened>(transport, machinePath(machineId, WORKER_PATH), { workspaceId, agent, label }, signal);
      if (opened?.workspaceId !== workspaceId || opened.agent !== agent || !filled(opened.paneId) || !filled(opened.terminalId)) {
        throw new OvisError({ kind: "outcome_unknown", code: "worker_unconfirmed", message: "The worker launch was not confirmed. Inspect the destination tabs." });
      }
      const { paneId, terminalId, binding } = opened;
      const target = !opened.reason && filled(binding) ? { machineId, paneId, binding } : null;
      const worker = { workspaceId, agent, machineId, paneId, terminalId, target };
      if (!target) return { ...worker, reason: opened.reason || "task_target_unconfirmed" };
      if (prompt === undefined) return worker;
      // Re-use the caller's original authenticated socket path. The receiving host checks the
      // selection again after admission. A lost reply must never trigger another launch or paste.
      try {
        const receipt = await get(paneId).send(prompt, { signal, target });
        return { ...worker, receipt };
      } catch (error) {
        return { ...worker, target: null, reason: error instanceof OvisError ? error.code : "outcome_unknown" };
      }
    },
    async self(options) {
      assertKnownKeys({ ...options }, ["terminalId", "paneId", "cwd", "physicalCwd", "signal"], "sessions.self");
      const { terminalId, paneId, cwd, physicalCwd, signal } = options;
      if (machineId !== LOCAL_MACHINE || !filled(cwd) || !(filled(terminalId) || filled(paneId))
        || (terminalId !== undefined && !filled(terminalId)) || (paneId !== undefined && !filled(paneId))) {
        throw new OvisError({ kind: "usage", code: "invalid_self", message: "Supply the local terminal or pane ID and its current working directory." });
      }
      const panes = await terminals.list({ passive: true, signal });
      const named = (id: string | undefined) => panes.filter(pane =>
        (terminalId === undefined || terminalId === pane.terminal_id) && (id === undefined || id === pane.pane_id));
      let matches = named(paneId);
      // Herdr gives a moved pane a new ID, its programs keep the old one, and Herdr answers for that with the pane as it is now
      if (paneId !== undefined && !panes.some(pane => pane.pane_id === paneId)) {
        const read = await terminals.get(paneId).read({ source: "visible", lines: 1, signal }).catch((error: unknown) => {
          if (toOvisError(error).kind !== "not_found") throw error;
          return null;
        });
        if (read) matches = named(read.pane_id);
      }
      const own = matches.length === 1 ? matches[0] : undefined;
      const dir = own?.foreground_cwd || own?.cwd;
      if (!own || !dir || (dir !== cwd && dir !== physicalCwd)) {
        throw new OvisError({ kind: "conflict", code: "self_unconfirmed", message: "Cannot identify your pane on this PC. Check Terminal." });
      }
      return { paneId: own.pane_id, terminalId: own.terminal_id, workspaceId: own.workspace_id, tabId: own.tab_id };
    },
    async delegate(options) {
      assertKnownKeys({ ...options }, ["from", "to", "message", "key", "target", "signal"], "sessions.delegate");
      if (machineId !== LOCAL_MACHINE) throw remoteDelegation();
      const { from, to, message, key, target } = options;
      if (!filled(from) || !filled(to) || !filled(message) || !filled(key)) throw invalidDelegation("sessions.delegate requires from, to, message and key.");
      if (target !== undefined && (target.machineId !== machineId || target.paneId !== to || !filled(target.binding))) {
        throw new OvisError({ kind: "conflict", code: "pending_target_changed", message: "Use a target from sessions.list on this machine and pane." });
      }
      const body = { from, to, message, key, ...(target === undefined ? {} : { target: target.binding }) };
      // one request: the host pins, sends and answers. Asked again under the same key, it answers that task, never sending twice
      return (await post<DelegateAccepted>(machinePath(assertValidMachineId(machineId), "delegations/create"), body, options.signal)).delegation;
    },
    async cancelDelegation(id, options = {}) {
      assertKnownKeys({ ...options }, ["by", "takeBack", "signal"], "sessions.cancelDelegation");
      if (machineId !== LOCAL_MACHINE) throw remoteDelegation();
      if (!filled(id)) throw invalidDelegation("Pass the delegated task's id.");
      return (await post<{ delegation: Delegation }>(machinePath(assertValidMachineId(machineId), "delegations/cancel"),
        { id, ...(options.by === undefined ? {} : { by: options.by }), ...(options.takeBack ? { take_back: true } : {}) }, options.signal)).delegation;
    },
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
        const binding = canonicalAgent === "claude" || canonicalAgent === "pi" || canonicalAgent === "agy" ? confirmed(pane.pane_id) : sessionBinding(pane, snapshot.herdr_lifetime);
        return {
          target: binding === null ? null : { machineId, paneId: pane.pane_id, binding },
          targetRefusal: binding === null ? refusal(pane.pane_id) : null,
          paneId: pane.pane_id, terminalId: pane.terminal_id, workspaceId: pane.workspace_id, tabId: pane.tab_id,
          agent: canonicalAgent, label: agentLabel, status: pane.agent_status, displayStatus: paneStatus(pane), session: pane.agent_session,
        };
      });
    },
  };
  return sessions;
}

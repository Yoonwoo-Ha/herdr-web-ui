import type {
  Delivered,
  EventVocabulary,
  Json,
  JsonObject,
  Link,
  Result,
  StopSignal,
} from "../fap-link/link.ts";
import { OvisError, assertKnownKeys, fromFapError } from "./errors.ts";
import { StreamEndedError } from "./fap-client.ts";

export interface FapCallOptions {
  readonly signal?: StopSignal | undefined;
}

export interface ThreadScopeOptions extends FapCallOptions {
  readonly all_scope?: boolean | undefined;
}

export type ThreadState = "running" | "idle" | "archived";
export type ReasoningLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ReasoningScope = "session" | "turn";
export type PermissionPreset = "full-access" | "auto" | "accept-edits" | "read-only";
export type ThreadReadView = "messages" | "full";
export type ThreadSendDelivery = "auto" | "steer" | "follow_up";
export type ThreadConfigValue = string | boolean | null;
export type CancelEntityKind = "tool_call" | "terminal" | "subagent";

export interface ListHarnessesOptions extends FapCallOptions {
  readonly account?: boolean | undefined;
  readonly harness?: string | undefined;
  readonly refresh?: boolean | undefined;
}

export interface ListModelsOptions extends FapCallOptions {
  readonly harness: string;
  readonly refresh?: boolean | undefined;
}

export interface ListThreadsOptions extends FapCallOptions {
  readonly all_scope?: boolean | undefined;
  readonly state?: readonly ThreadState[] | undefined;
}

export interface CreateThreadOptions extends FapCallOptions {
  readonly harness?: string | undefined;
  readonly prompt?: string | undefined;
  readonly content?: readonly JsonObject[] | undefined;
  readonly name?: string | undefined;
  readonly alias?: string | undefined;
  readonly cwd?: string | undefined;
  readonly model?: string | undefined;
  readonly idempotency_key?: string | undefined;
  readonly fork_from?: string | undefined;
  readonly surface?: string | undefined;
  readonly reasoning?: ReasoningLevel | undefined;
  readonly permission_preset?: PermissionPreset | undefined;
  readonly skills?: readonly string[] | undefined;
  readonly add_dirs?: readonly string[] | undefined;
  readonly extra_args?: readonly string[] | undefined;
  readonly handover?: Json | undefined;
  readonly memory?: Json | undefined;
  readonly parent?: Json | undefined;
  readonly origin?: JsonObject | undefined;
  readonly json_schema?: JsonObject | undefined;
  readonly writes?: readonly string[] | undefined;
  readonly checks?: readonly JsonObject[] | undefined;
  readonly requests?: Json | undefined;
  readonly config?: JsonObject | undefined;
  readonly session?: string | undefined;
  readonly client?: JsonObject | undefined;
  readonly mcp_servers?: readonly JsonObject[] | undefined;
  readonly system_prompt?: Json | undefined;
  readonly sender?: string | undefined;
}

export interface ThreadReadOptions extends ThreadScopeOptions {
  readonly cursor?: string | undefined;
  readonly max_bytes?: number | undefined;
  readonly wait_ms?: number | undefined;
  readonly limit?: number | undefined;
  readonly view?: ThreadReadView | undefined;
}

export interface ThreadSendOptions extends ThreadScopeOptions {
  readonly message?: string | undefined;
  readonly content?: readonly JsonObject[] | undefined;
  readonly delivery?: ThreadSendDelivery | undefined;
  readonly expected_turn_id?: string | undefined;
  readonly summary?: string | undefined;
  readonly sender?: string | undefined;
  readonly idempotency_key?: string | undefined;
  readonly mcp_values?: readonly JsonObject[] | undefined;
}

export interface ThreadSubscribeOptions {
  readonly from_seq?: number | undefined;
  readonly from_turn?: string | undefined;
  readonly replay?: boolean | undefined;
  readonly until_idle?: boolean | undefined;
  readonly vocabulary?: EventVocabulary | undefined;
  readonly signal?: StopSignal | undefined;
}

export interface ThreadInterruptOptions extends ThreadScopeOptions {
  readonly turn_id?: string | undefined;
}

export interface ThreadRetractOptions extends ThreadScopeOptions {
  readonly turn_id: string;
  readonly idempotency_key?: string | undefined;
}

export interface ThreadSetModelOptions extends ThreadScopeOptions {
  readonly provider?: string | undefined;
  readonly idempotency_key?: string | undefined;
}

export interface ThreadSetReasoningOptions extends ThreadScopeOptions {
  readonly scope?: ReasoningScope | undefined;
  readonly idempotency_key?: string | undefined;
}

export interface ThreadRenameOptions extends ThreadScopeOptions {
  readonly name?: string | undefined;
  readonly alias?: string | undefined;
  readonly idempotency_key?: string | undefined;
}

export interface ThreadCloseOptions extends ThreadScopeOptions {
  readonly force?: boolean | undefined;
  readonly graceful?: boolean | undefined;
  readonly wait_ms?: number | undefined;
}

export interface ThreadAnswerRequestOptions extends ThreadScopeOptions {
  readonly option_id?: string | undefined;
  readonly comment?: string | undefined;
  readonly digest?: string | undefined;
}

export interface SessionsOptions extends FapCallOptions {
  readonly harness: string;
  readonly cwd?: string | undefined;
  readonly cursor?: string | undefined;
  readonly surface?: string | undefined;
}

export interface ThreadHandle {
  readonly id: string;
  read(options?: ThreadReadOptions): Promise<JsonObject>;
  send(input: string | ThreadSendOptions): Promise<JsonObject>;
  subscribe(options?: ThreadSubscribeOptions): AsyncIterable<Delivered>;
  sendAndStream(input: string | ThreadSendOptions, subscribeOptions?: ThreadSubscribeOptions): AsyncIterable<Delivered>;
  interrupt(options?: ThreadInterruptOptions): Promise<JsonObject>;
  retract(options: ThreadRetractOptions): Promise<JsonObject>;
  setModel(model: string, options?: ThreadSetModelOptions): Promise<JsonObject>;
  setReasoning(level: ReasoningLevel | (string & {}), options?: ThreadSetReasoningOptions): Promise<JsonObject>;
  getConfig(options?: ThreadScopeOptions): Promise<JsonObject>;
  setConfig(configId: string, value: ThreadConfigValue, options?: ThreadScopeOptions): Promise<JsonObject>;
  rename(input: string | ThreadRenameOptions, options?: Omit<ThreadRenameOptions, "name">): Promise<JsonObject>;
  close(options?: ThreadCloseOptions): Promise<JsonObject>;
  answerRequest(requestId: string, answer?: Json, options?: ThreadAnswerRequestOptions): Promise<JsonObject>;
  cancelEntity(entityId: string, entity: CancelEntityKind, options?: ThreadScopeOptions): Promise<JsonObject>;
}

export interface AgentsApi {
  harnesses(options?: ListHarnessesOptions): Promise<JsonObject>;
  models(options: ListModelsOptions): Promise<JsonObject>;
  list(options?: ListThreadsOptions): Promise<JsonObject>;
  create(options?: CreateThreadOptions): Promise<{ readonly thread: ThreadHandle; readonly result: JsonObject }>;
  get(threadId: string): ThreadHandle;
  sessions(options: SessionsOptions): Promise<JsonObject>;
}

const HARNESSES_KEYS = ["account", "harness", "refresh", "signal"] as const;
const MODELS_KEYS = ["harness", "refresh", "signal"] as const;
const LIST_KEYS = ["all_scope", "state", "signal"] as const;
const CREATE_KEYS = [
  "harness",
  "prompt",
  "content",
  "name",
  "alias",
  "cwd",
  "model",
  "idempotency_key",
  "fork_from",
  "surface",
  "reasoning",
  "permission_preset",
  "skills",
  "add_dirs",
  "extra_args",
  "handover",
  "memory",
  "parent",
  "origin",
  "json_schema",
  "writes",
  "checks",
  "requests",
  "config",
  "session",
  "client",
  "mcp_servers",
  "system_prompt",
  "sender",
  "signal",
] as const;
const READ_KEYS = ["all_scope", "cursor", "max_bytes", "wait_ms", "limit", "view", "signal"] as const;
const SEND_KEYS = [
  "all_scope",
  "message",
  "content",
  "delivery",
  "expected_turn_id",
  "summary",
  "sender",
  "idempotency_key",
  "mcp_values",
  "signal",
] as const;
const SUBSCRIBE_KEYS = ["from_seq", "from_turn", "replay", "until_idle", "vocabulary", "signal"] as const;
const INTERRUPT_KEYS = ["all_scope", "turn_id", "signal"] as const;
const RETRACT_KEYS = ["turn_id", "all_scope", "idempotency_key", "signal"] as const;
const SET_MODEL_KEYS = ["provider", "all_scope", "idempotency_key", "signal"] as const;
const SET_REASONING_KEYS = ["scope", "all_scope", "idempotency_key", "signal"] as const;
const SCOPE_KEYS = ["all_scope", "signal"] as const;
const RENAME_KEYS = ["name", "alias", "all_scope", "idempotency_key", "signal"] as const;
const CLOSE_KEYS = ["all_scope", "force", "graceful", "wait_ms", "signal"] as const;
const ANSWER_REQUEST_KEYS = ["all_scope", "option_id", "comment", "digest", "signal"] as const;
const SESSIONS_KEYS = ["harness", "cwd", "cursor", "surface", "signal"] as const;

const THREAD_STATES = new Set<ThreadState>(["running", "idle", "archived"]);
const REASONING_LEVELS = new Set<ReasoningLevel>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
const REASONING_SCOPES = new Set<ReasoningScope>(["session", "turn"]);
const PERMISSION_PRESETS = new Set<PermissionPreset>(["full-access", "auto", "accept-edits", "read-only"]);
const THREAD_READ_VIEWS = new Set<ThreadReadView>(["messages", "full"]);
const SEND_DELIVERIES = new Set<ThreadSendDelivery>(["auto", "steer", "follow_up"]);
const CANCEL_ENTITY_KINDS = new Set<CancelEntityKind>(["tool_call", "terminal", "subagent"]);

function compactJson(entries: Record<string, Json | undefined>): JsonObject {
  const out: Record<string, Json> = {};
  for (const [key, value] of Object.entries(entries)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function unwrapFapResult(result: Result): JsonObject {
  if (result.kind === "error") throw fromFapError(result.error);
  return result;
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractThreadId(result: JsonObject): string {
  const direct = result["thread"];
  if (typeof direct === "string" && direct.length > 0) return direct;
  if (isJsonObject(direct)) {
    if (typeof direct["thread"] === "string" && direct["thread"].length > 0) return direct["thread"];
    if (typeof direct["id"] === "string" && direct["id"].length > 0) return direct["id"];
  }
  if (typeof result["thread_id"] === "string" && result["thread_id"].length > 0) return result["thread_id"];
  if (typeof result["id"] === "string" && result["id"].length > 0) return result["id"];
  throw new OvisError({
    kind: "protocol",
    code: "missing_thread_id",
    message: "FAP thread_create response did not include a thread identifier.",
    details: { result },
  });
}

function extractTurnId(result: JsonObject): string | undefined {
  if (typeof result["turn_id"] === "string" && result["turn_id"].length > 0) return result["turn_id"];
  const prompt = result["prompt"];
  if (isJsonObject(prompt) && typeof prompt["turn_id"] === "string") {
    return prompt["turn_id"];
  }
  return undefined;
}

function requireNonEmpty(value: unknown, field: string, context: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} requires a non-empty ${field}.`,
    });
  }
  return value;
}

function requireOptionsObject(options: unknown, context: string): Record<string, unknown> {
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} requires an options object.`,
    });
  }
  return options as Record<string, unknown>;
}

function assertEnumValue<T extends string>(
  value: unknown,
  allowed: ReadonlySet<T>,
  field: string,
  context: string,
): asserts value is T {
  if (typeof value !== "string" || !allowed.has(value as T)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${context} received invalid ${field} "${String(value)}": expected one of ${[...allowed].join(", ")}.`,
    });
  }
}

/** Creates the FAP-backed `AgentsApi` for a local client. */
export function createAgentsApi(getFapLink: () => Link): AgentsApi {
  const invoke = async (op: string, params: JsonObject, signal?: StopSignal): Promise<JsonObject> => {
    const link = getFapLink();
    const limits = signal !== undefined ? { signal } : undefined;
    const result = await link.call(op, params, limits);
    return unwrapFapResult(result);
  };

  const makeHandle = (threadId: string): ThreadHandle => {
    const id = requireNonEmpty(threadId, "threadId", "agents.get");

    const send = async (input: string | ThreadSendOptions): Promise<JsonObject> => {
      const opts: ThreadSendOptions = typeof input === "string" ? { message: input } : input;
      assertKnownKeys(requireOptionsObject(opts, "agents.send"), SEND_KEYS, "agents.send");
      if (opts.message !== undefined && opts.content !== undefined) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: "agents.send accepts either message or content, not both.",
        });
      }
      if (opts.message === undefined && opts.content === undefined) {
        throw new OvisError({
          kind: "usage",
          code: "invalid_arguments",
          message: "agents.send requires either message or content.",
        });
      }
      if (opts.message !== undefined) {
        requireNonEmpty(opts.message, "message", "agents.send");
      }
      if (opts.delivery !== undefined) {
        assertEnumValue(opts.delivery, SEND_DELIVERIES, "delivery", "agents.send");
      }
      return invoke(
        "thread_send",
        compactJson({
          thread: id,
          all_scope: opts.all_scope,
          message: opts.message,
          content: opts.content !== undefined ? [...opts.content] : undefined,
          delivery: opts.delivery,
          expected_turn_id: opts.expected_turn_id,
          summary: opts.summary,
          sender: opts.sender,
          idempotency_key: opts.idempotency_key,
          mcp_values: opts.mcp_values !== undefined ? [...opts.mcp_values] : undefined,
        }),
        opts.signal,
      );
    };

    const subscribe = (options?: ThreadSubscribeOptions): AsyncIterable<Delivered> => {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, SUBSCRIBE_KEYS, "agents.subscribe");
      }
      const source = getFapLink().subscribe({
        thread: id,
        ...(options?.from_seq !== undefined ? { from_seq: options.from_seq } : {}),
        ...(options?.from_turn !== undefined ? { from_turn: options.from_turn } : {}),
        ...(options?.replay !== undefined ? { replay: options.replay } : {}),
        ...(options?.until_idle !== undefined ? { until_idle: options.until_idle } : {}),
        ...(options?.vocabulary !== undefined ? { vocabulary: options.vocabulary } : {}),
        ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      });
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<Delivered> {
          try {
            for await (const item of source) yield item;
          } catch (error) {
            if (error instanceof StreamEndedError) throw fromFapError(error.error);
            throw error;
          }
        },
      };
    };

    const sendAndStream = (
      input: string | ThreadSendOptions,
      subscribeOptions?: ThreadSubscribeOptions,
    ): AsyncIterable<Delivered> => {
      if (subscribeOptions !== undefined) {
        assertKnownKeys(subscribeOptions as unknown as Record<string, unknown>, SUBSCRIBE_KEYS, "agents.sendAndStream");
      }
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<Delivered> {
          // Subscribe live first (without until_idle) so we capture the cursor before sending and miss no events.
          const stream = subscribe({
            ...subscribeOptions,
            replay: subscribeOptions?.replay ?? false,
            until_idle: false,
          });
          const iterator = stream[Symbol.asyncIterator]();
          let targetTurnId: string | undefined;
          let sent = false;
          let sawPostSendActivity = false;
          try {
            const first = await iterator.next();
            if (first.done) {
              await send(input);
              return;
            }
            if (first.value.kind !== "idle") {
              yield first.value;
            }
            const sendResult = await send(input);
            sent = true;
            targetTurnId = extractTurnId(sendResult);

            while (true) {
              const step = await iterator.next();
              if (step.done) break;
              const event = step.value;
              if (event.kind === "idle") {
                if (!sent || !sawPostSendActivity) continue;
                yield event;
                break;
              }
              if (
                sent &&
                event.kind !== "cursor" &&
                event.kind !== "replay_complete" &&
                (targetTurnId === undefined || ("turn_id" in event && event.turn_id === targetTurnId))
              ) {
                sawPostSendActivity = true;
              }
              yield event;
              if (sent && event.kind === "turn_ended" && (targetTurnId === undefined || event.turn_id === targetTurnId)) {
                break;
              }
            }
          } catch (error) {
            if (!sent) {
              await iterator.return?.().catch(() => undefined);
            }
            throw error;
          } finally {
            await iterator.return?.().catch(() => undefined);
          }
        },
      };
    };

    return {
      id,
      read(options?: ThreadReadOptions): Promise<JsonObject> {
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, READ_KEYS, "agents.read");
          if (options.view !== undefined) {
            assertEnumValue(options.view, THREAD_READ_VIEWS, "view", "agents.read");
          }
        }
        return invoke(
          "thread_read",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            cursor: options?.cursor,
            max_bytes: options?.max_bytes,
            wait_ms: options?.wait_ms,
            limit: options?.limit,
            view: options?.view,
          }),
          options?.signal,
        );
      },
      send,
      subscribe,
      sendAndStream,
      interrupt(options?: ThreadInterruptOptions): Promise<JsonObject> {
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, INTERRUPT_KEYS, "agents.interrupt");
        }
        return invoke(
          "thread_interrupt",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            turn_id: options?.turn_id,
          }),
          options?.signal,
        );
      },
      retract(options: ThreadRetractOptions): Promise<JsonObject> {
        assertKnownKeys(requireOptionsObject(options, "agents.retract"), RETRACT_KEYS, "agents.retract");
        const turnId = requireNonEmpty(options.turn_id, "turn_id", "agents.retract");
        return invoke(
          "thread_retract",
          compactJson({
            thread: id,
            all_scope: options.all_scope,
            idempotency_key: options.idempotency_key,
            turn_id: turnId,
          }),
          options.signal,
        );
      },
      setModel(model: string, options?: ThreadSetModelOptions): Promise<JsonObject> {
        requireNonEmpty(model, "model", "agents.setModel");
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, SET_MODEL_KEYS, "agents.setModel");
        }
        return invoke(
          "thread_set_model",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            idempotency_key: options?.idempotency_key,
            model,
            provider: options?.provider,
          }),
          options?.signal,
        );
      },
      setReasoning(level: ReasoningLevel | (string & {}), options?: ThreadSetReasoningOptions): Promise<JsonObject> {
        requireNonEmpty(level, "level", "agents.setReasoning");
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, SET_REASONING_KEYS, "agents.setReasoning");
          if (options.scope !== undefined) {
            assertEnumValue(options.scope, REASONING_SCOPES, "scope", "agents.setReasoning");
          }
        }
        return invoke(
          "thread_set_reasoning",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            idempotency_key: options?.idempotency_key,
            level,
            scope: options?.scope,
          }),
          options?.signal,
        );
      },
      getConfig(options?: ThreadScopeOptions): Promise<JsonObject> {
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, SCOPE_KEYS, "agents.getConfig");
        }
        return invoke(
          "thread_config_get",
          compactJson({ thread: id, all_scope: options?.all_scope }),
          options?.signal,
        );
      },
      setConfig(configId: string, value: ThreadConfigValue, options?: ThreadScopeOptions): Promise<JsonObject> {
        requireNonEmpty(configId, "config_id", "agents.setConfig");
        if (typeof value !== "string" && typeof value !== "boolean" && value !== null) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: "agents.setConfig expects value to be a string, boolean, or null.",
          });
        }
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, SCOPE_KEYS, "agents.setConfig");
        }
        return invoke(
          "thread_config_set",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            config_id: configId,
            value,
          }),
          options?.signal,
        );
      },
      rename(input: string | ThreadRenameOptions, options?: Omit<ThreadRenameOptions, "name">): Promise<JsonObject> {
        let opts: ThreadRenameOptions;
        if (typeof input === "string") {
          if (options !== undefined) {
            assertKnownKeys(options as unknown as Record<string, unknown>, RENAME_KEYS, "agents.rename");
          }
          requireNonEmpty(input, "name", "agents.rename");
          opts = { ...options, name: input };
        } else {
          assertKnownKeys(requireOptionsObject(input, "agents.rename"), RENAME_KEYS, "agents.rename");
          opts = input;
          if (opts.name === undefined && opts.alias === undefined) {
            throw new OvisError({
              kind: "usage",
              code: "invalid_arguments",
              message: "agents.rename requires at least one of name or alias.",
            });
          }
          if (opts.name !== undefined) requireNonEmpty(opts.name, "name", "agents.rename");
          if (opts.alias !== undefined) requireNonEmpty(opts.alias, "alias", "agents.rename");
        }
        return invoke(
          "thread_rename",
          compactJson({
            thread: id,
            all_scope: opts.all_scope,
            idempotency_key: opts.idempotency_key,
            name: opts.name,
            alias: opts.alias,
          }),
          opts.signal,
        );
      },
      close(options?: ThreadCloseOptions): Promise<JsonObject> {
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, CLOSE_KEYS, "agents.close");
        }
        return invoke(
          "thread_close",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            force: options?.force,
            graceful: options?.graceful,
            wait_ms: options?.wait_ms,
          }),
          options?.signal,
        );
      },
      answerRequest(
        requestId: string,
        answer?: Json,
        options?: ThreadAnswerRequestOptions,
      ): Promise<JsonObject> {
        requireNonEmpty(requestId, "requestId", "agents.answerRequest");
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, ANSWER_REQUEST_KEYS, "agents.answerRequest");
        }
        return invoke(
          "request_answer",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            request_id: requestId,
            option_id: options?.option_id,
            answer,
            comment: options?.comment,
            digest: options?.digest,
          }),
          options?.signal,
        );
      },
      cancelEntity(entityId: string, entity: CancelEntityKind, options?: ThreadScopeOptions): Promise<JsonObject> {
        requireNonEmpty(entityId, "entityId", "agents.cancelEntity");
        assertEnumValue(entity, CANCEL_ENTITY_KINDS, "entity", "agents.cancelEntity");
        if (options !== undefined) {
          assertKnownKeys(options as unknown as Record<string, unknown>, SCOPE_KEYS, "agents.cancelEntity");
        }
        return invoke(
          "entity_cancel",
          compactJson({
            thread: id,
            all_scope: options?.all_scope,
            entity,
            entity_id: entityId,
          }),
          options?.signal,
        );
      },
    };
  };

  return {
    harnesses(options?: ListHarnessesOptions): Promise<JsonObject> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, HARNESSES_KEYS, "agents.harnesses");
      }
      return invoke(
        "harnesses",
        compactJson({
          account: options?.account,
          harness: options?.harness,
          refresh: options?.refresh,
        }),
        options?.signal,
      );
    },
    models(options: ListModelsOptions): Promise<JsonObject> {
      assertKnownKeys(requireOptionsObject(options, "agents.models"), MODELS_KEYS, "agents.models");
      const harness = requireNonEmpty(options.harness, "harness", "agents.models");
      return invoke(
        "models",
        compactJson({
          harness,
          refresh: options.refresh,
        }),
        options.signal,
      );
    },
    list(options?: ListThreadsOptions): Promise<JsonObject> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, LIST_KEYS, "agents.list");
        if (options.state !== undefined) {
          if (!Array.isArray(options.state)) {
            throw new OvisError({
              kind: "usage",
              code: "invalid_arguments",
              message: "agents.list expects state to be an array of thread states.",
            });
          }
          for (const entry of options.state) {
            assertEnumValue(entry, THREAD_STATES, "state", "agents.list");
          }
        }
      }
      return invoke(
        "thread_list",
        compactJson({
          all_scope: options?.all_scope,
          state: options?.state !== undefined ? [...options.state] : undefined,
        }),
        options?.signal,
      );
    },
    async create(options?: CreateThreadOptions): Promise<{ readonly thread: ThreadHandle; readonly result: JsonObject }> {
      if (options !== undefined) {
        assertKnownKeys(options as unknown as Record<string, unknown>, CREATE_KEYS, "agents.create");
        if (options.reasoning !== undefined) {
          assertEnumValue(options.reasoning, REASONING_LEVELS, "reasoning", "agents.create");
        }
        if (options.permission_preset !== undefined) {
          assertEnumValue(options.permission_preset, PERMISSION_PRESETS, "permission_preset", "agents.create");
        }
      }
      const result = await invoke(
        "thread_create",
        compactJson({
          harness: options?.harness,
          prompt: options?.prompt,
          content: options?.content !== undefined ? [...options.content] : undefined,
          name: options?.name,
          alias: options?.alias,
          cwd: options?.cwd,
          model: options?.model,
          idempotency_key: options?.idempotency_key,
          fork_from: options?.fork_from,
          surface: options?.surface,
          reasoning: options?.reasoning,
          permission_preset: options?.permission_preset,
          skills: options?.skills !== undefined ? [...options.skills] : undefined,
          add_dirs: options?.add_dirs !== undefined ? [...options.add_dirs] : undefined,
          extra_args: options?.extra_args !== undefined ? [...options.extra_args] : undefined,
          handover: options?.handover,
          memory: options?.memory,
          parent: options?.parent,
          origin: options?.origin,
          json_schema: options?.json_schema,
          writes: options?.writes !== undefined ? [...options.writes] : undefined,
          checks: options?.checks !== undefined ? [...options.checks] : undefined,
          requests: options?.requests,
          config: options?.config,
          session: options?.session,
          client: options?.client,
          mcp_servers: options?.mcp_servers !== undefined ? [...options.mcp_servers] : undefined,
          system_prompt: options?.system_prompt,
          sender: options?.sender,
        }),
        options?.signal,
      );
      return { thread: makeHandle(extractThreadId(result)), result };
    },
    get: makeHandle,
    sessions(options: SessionsOptions): Promise<JsonObject> {
      assertKnownKeys(requireOptionsObject(options, "agents.sessions"), SESSIONS_KEYS, "agents.sessions");
      const harness = requireNonEmpty(options.harness, "harness", "agents.sessions");
      return invoke(
        "sessions",
        compactJson({
          harness,
          cwd: options.cwd,
          cursor: options.cursor,
          surface: options.surface,
        }),
        options.signal,
      );
    },
  };
}

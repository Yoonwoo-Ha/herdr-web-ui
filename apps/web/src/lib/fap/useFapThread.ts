import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type {
  ConfigLine,
  Delivered,
  EntityLine,
  InfoLine,
  Json,
  JsonObject,
  MessageChunkLine,
  MessageLine,
  NoticeLine,
  PlanLine,
  PlanRemovedLine,
  ReplayCompleteLine,
  RequestLine,
  RequestResolvedLine,
  StateLine,
  SubagentLine,
  ThreadEvent,
  ToolCallChunkLine,
  ToolCallLine,
  UsageLine,
} from "../../../../../packages/fap-link/link.ts";
import { AGENT_KIND } from "../deepLink.ts";
import { getTransport, type Transport } from "../transport.ts";
import {
  LinkUnavailableError,
  createAgentsApi,
  type AgentsApi,
  type CancelEntityKind,
  type FapLink,
  type LinkUnavailable,
  type OvisClient,
  type ThreadHandle,
} from "./link.ts";
import { transportLinkSupport, type LinkSupportHandle } from "./support.ts";
import { parseOfferedHarnesses } from "./useFapThreads.ts";

export type {
  Json,
  LinkUnavailable,
};

export type FapConnectionStatus = "connecting" | "connected" | "unavailable";
export type FapTurnStatus = "idle" | "running";

export interface FapMessageItem {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly streaming: boolean;
  readonly name?: string | undefined;
  readonly turnId?: string | undefined;
  readonly at?: string | undefined;
}

export interface FapToolCallItem {
  readonly id: string;
  readonly name: string;
  readonly title?: string | undefined;
  readonly toolKind?: string | undefined;
  readonly status: string;
  readonly outputText: string;
  readonly rawInput?: Json | undefined;
  readonly rawOutput?: Json | undefined;
  readonly parentToolCallId?: string | undefined;
  readonly turnId?: string | undefined;
  readonly at?: string | undefined;
}

export interface FapPlanEntry {
  readonly id: string;
  readonly text: string;
  readonly status: string;
}

export interface FapPlanItem {
  readonly id: string;
  readonly entries: readonly FapPlanEntry[];
  readonly markdown?: string | undefined;
  readonly path?: string | undefined;
  readonly at?: string | undefined;
}

export interface FapSubagentItem {
  readonly id: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly agentType?: string | undefined;
  readonly state: string;
  readonly toolCallId?: string | undefined;
  readonly parentTurnId?: string | undefined;
  readonly requestId?: string | undefined;
  readonly orphaned: boolean;
  readonly cancellable: boolean;
  readonly at?: string | undefined;
}

export interface FapRequestOption {
  readonly id: string;
  readonly label: string;
  readonly value: Json;
  readonly kind?: string | undefined;
}

export interface FapRequestItem {
  readonly requestId: string;
  readonly turnId?: string | undefined;
  readonly requestKind: string;
  readonly approvalKind?: string | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly subject?: Json | undefined;
  readonly digest?: string | undefined;
  readonly unshowable?: boolean | JsonObject | undefined;
  readonly options: readonly FapRequestOption[];
  readonly blocking: boolean;
  readonly deadline?: string | undefined;
  readonly url?: string | undefined;
  readonly at?: string | undefined;
  /** The stream position of the event this card shows: a later event with the same request id replaces it. */
  readonly seq: number;
}

export type FapRequestAnswerInput =
  | string
  | { readonly optionId: string; readonly comment?: string | undefined }
  | { readonly answer: Json; readonly comment?: string | undefined };

const DECLINE_OPTION_RE = /^(?:deny|reject|decline|cancel)(?:$|[_-])/;

export function formatRequestSubject(subject: Json | undefined): string | undefined {
  if (subject === undefined || subject === null) return undefined;
  if (typeof subject === "string") {
    const trimmed = subject.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (Array.isArray(subject)) {
    return subject.length > 0 ? JSON.stringify(subject, null, 2) : undefined;
  }
  if (typeof subject === "object") {
    return Object.keys(subject).length > 0 ? JSON.stringify(subject, null, 2) : undefined;
  }
  return String(subject);
}

export function isRequestUnshowable(request: Pick<FapRequestItem, "unshowable">): boolean {
  return request.unshowable === true || (typeof request.unshowable === "object" && request.unshowable !== null);
}

export function isApprovalRequest(request: Pick<FapRequestItem, "requestKind" | "approvalKind">): boolean {
  if (request.approvalKind === "question" || request.requestKind === "question") return false;
  return request.requestKind === "approval" || request.approvalKind !== undefined;
}

export function isApprovalBlocked(
  request: Pick<FapRequestItem, "requestKind" | "approvalKind" | "subject" | "unshowable">,
): boolean {
  if (isRequestUnshowable(request)) return true;
  return isApprovalRequest(request) && formatRequestSubject(request.subject) === undefined;
}

export function isDeclineRequestOption(option: FapRequestOption): boolean {
  if (option.kind !== undefined) {
    return DECLINE_OPTION_RE.test(option.kind.toLowerCase());
  }
  return DECLINE_OPTION_RE.test(option.id.toLowerCase());
}

export interface FapNoticeItem {
  readonly id: string;
  readonly severity: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly at?: string | undefined;
}

export interface FapUsageSnapshot {
  readonly inputTokens?: number | undefined;
  readonly outputTokens?: number | undefined;
  readonly thinkingTokens?: number | undefined;
  readonly cacheReadTokens?: number | undefined;
  readonly cacheWriteTokens?: number | undefined;
  readonly totalTokens?: number | undefined;
  readonly contextUsed?: number | undefined;
  readonly contextSize?: number | undefined;
  readonly costUsd?: number | undefined;
  readonly costCurrency?: string | undefined;
}

export interface FapConfigState {
  readonly model?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly availableModels: readonly string[];
  readonly availableReasoning: readonly string[];
}

export type FapTimelineEntry =
  | { readonly kind: "message"; readonly id: string }
  | { readonly kind: "tool_call"; readonly id: string }
  | { readonly kind: "notice"; readonly id: string };

export interface FapThreadState {
  readonly title?: string | undefined;
  readonly lastSeq?: number | undefined;
  readonly replayComplete: boolean;
  readonly turnStatus: FapTurnStatus;
  readonly activeTurnId?: string | undefined;
  readonly lastTurnId?: string | undefined;
  readonly lastTurnStatus?: string | undefined;
  readonly lastTurnError?: string | undefined;
  readonly interrupting: boolean;
  readonly timeline: readonly FapTimelineEntry[];
  readonly messages: readonly FapMessageItem[];
  readonly toolCalls: readonly FapToolCallItem[];
  readonly plans: readonly FapPlanItem[];
  readonly subagents: readonly FapSubagentItem[];
  readonly pendingRequests: readonly FapRequestItem[];
  readonly notices: readonly FapNoticeItem[];
  readonly usage?: FapUsageSnapshot | undefined;
  readonly config: FapConfigState;
}

export interface InitialFapThreadConfig {
  readonly model?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly availableModels?: readonly string[] | undefined;
  readonly availableReasoning?: readonly string[] | undefined;
}

const DEFAULT_REASONING_LEVELS: readonly string[] = ["low", "medium", "high"];
const ACTIVE_SUBAGENT_STATES = new Set(["running", "requires_action"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function uniqueStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function extractBlockText(block: { readonly type: string; readonly [field: string]: Json }): string {
  if (typeof block["text"] === "string") return block["text"];
  if (typeof block["thinking"] === "string") return block["thinking"];
  if (typeof block["content"] === "string") return block["content"];
  if (typeof block["data"] === "string") return block["data"];
  if (typeof block["output"] === "string") return block["output"];
  return "";
}

function extractBlocksText(
  blocks: readonly { readonly type: string; readonly [field: string]: Json }[] | undefined,
): string {
  if (blocks === undefined || blocks.length === 0) return "";
  return blocks.map(extractBlockText).join("");
}

function parsePlanEntries(raw: readonly Json[] | undefined): FapPlanEntry[] {
  if (raw === undefined) return [];
  const entries: FapPlanEntry[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    if (typeof item === "string") {
      entries.push({ id: `step-${index}`, text: item, status: "pending" });
      continue;
    }
    if (!isRecord(item)) continue;
    const id = typeof item["id"] === "string" && item["id"].length > 0 ? item["id"] : `step-${index}`;
    const text =
      typeof item["content"] === "string"
        ? item["content"]
        : typeof item["text"] === "string"
          ? item["text"]
          : typeof item["title"] === "string"
            ? item["title"]
            : typeof item["label"] === "string"
              ? item["label"]
              : JSON.stringify(item);
    const status =
      typeof item["status"] === "string"
        ? item["status"]
        : typeof item["state"] === "string"
          ? item["state"]
          : item["completed"] === true
            ? "completed"
            : "pending";
    entries.push({ id, text, status });
  }
  return entries;
}

function parseRequestOptions(raw: readonly Json[] | undefined): FapRequestOption[] {
  if (raw === undefined) return [];
  const out: FapRequestOption[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index];
    if (typeof item === "string") {
      out.push({ id: item, label: item, value: item });
      continue;
    }
    if (!isRecord(item)) continue;
    const id =
      typeof item["option_id"] === "string"
        ? item["option_id"]
        : typeof item["id"] === "string"
          ? item["id"]
          : typeof item["value"] === "string"
            ? item["value"]
            : `opt-${index}`;
    const label =
      typeof item["label"] === "string"
        ? item["label"]
        : typeof item["name"] === "string"
          ? item["name"]
          : typeof item["title"] === "string"
            ? item["title"]
            : id;
    const value: Json =
      item["value"] !== undefined
        ? (item["value"] as Json)
        : item["option_id"] !== undefined
          ? (item["option_id"] as Json)
          : id;
    const kind = typeof item["kind"] === "string" ? item["kind"] : undefined;
    out.push({ id, label, value, kind });
  }
  return out;
}

function extractOptionValues(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const values: string[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      values.push(entry);
    } else if (isRecord(entry)) {
      const candidate = entry["value"] ?? entry["id"] ?? entry["model"] ?? entry["name"];
      if (typeof candidate === "string") values.push(candidate);
    }
  }
  return uniqueStrings(values);
}

function mergeConfigOptions(current: FapConfigState, options: readonly Json[]): FapConfigState {
  let model = current.model;
  let reasoning = current.reasoning;
  let availableModels = [...current.availableModels];
  let availableReasoning = [...current.availableReasoning];

  for (const item of options) {
    if (!isRecord(item)) continue;
    const rawKey = item["id"] ?? item["key"] ?? item["name"] ?? item["category"];
    if (typeof rawKey !== "string") continue;
    const key = rawKey.toLowerCase();
    const currentValue = item["currentValue"] ?? item["current_value"] ?? item["value"] ?? item["current"];
    const choices = extractOptionValues(item["options"] ?? item["values"] ?? item["choices"]);

    if (key === "model" || key === "models") {
      if (typeof currentValue === "string" && currentValue.length > 0) model = currentValue;
      if (choices.length > 0) availableModels = uniqueStrings([...availableModels, ...choices]);
      if (model !== undefined) availableModels = uniqueStrings([model, ...availableModels]);
    } else if (key === "reasoning" || key === "reasoning_effort" || key === "thinking" || key === "thinking_level") {
      if (typeof currentValue === "string" && currentValue.length > 0) reasoning = currentValue;
      if (choices.length > 0) availableReasoning = uniqueStrings([...availableReasoning, ...choices]);
      if (reasoning !== undefined) availableReasoning = uniqueStrings([reasoning, ...availableReasoning]);
    }
  }

  return { model, reasoning, availableModels, availableReasoning };
}

function parseCost(cost: JsonObject | undefined): { usd?: number | undefined; currency?: string | undefined } {
  if (cost === undefined) return {};
  const usdCandidate = cost["usd"] ?? cost["total_usd"] ?? cost["total"] ?? cost["amount"];
  const usd = typeof usdCandidate === "number" && Number.isFinite(usdCandidate) ? usdCandidate : undefined;
  const currency = typeof cost["currency"] === "string" ? cost["currency"] : usd !== undefined ? "USD" : undefined;
  return { usd, currency };
}

type KnownEntityLine =
  | MessageLine
  | MessageChunkLine
  | ToolCallLine
  | ToolCallChunkLine
  | PlanLine
  | PlanRemovedLine
  | SubagentLine
  | UsageLine
  | ConfigLine
  | RequestLine
  | RequestResolvedLine
  | NoticeLine
  | StateLine
  | InfoLine
  | ReplayCompleteLine;

const KNOWN_ENTITY_KINDS = new Set<string>([
  "message",
  "message_chunk",
  "tool_call",
  "tool_call_chunk",
  "plan",
  "plan_removed",
  "subagent",
  "usage",
  "config",
  "request",
  "request_resolved",
  "notice",
  "state",
  "info",
  "replay_complete",
]);

function isEntityLine(event: Delivered): event is EntityLine {
  return "v" in event && event.v === 2;
}

function asKnownEntityLine(event: EntityLine): KnownEntityLine | undefined {
  return KNOWN_ENTITY_KINDS.has(event.kind) ? (event as KnownEntityLine) : undefined;
}

function upsertTimeline(
  timeline: readonly FapTimelineEntry[],
  kind: FapTimelineEntry["kind"],
  id: string,
): readonly FapTimelineEntry[] {
  if (timeline.some((entry) => entry.kind === kind && entry.id === id)) return timeline;
  return [...timeline, { kind, id }];
}

function upsertById<T extends { readonly id: string }>(list: readonly T[], item: T): readonly T[] {
  const index = list.findIndex((existing) => existing.id === item.id);
  if (index < 0) return [...list, item];
  const next = [...list];
  next[index] = item;
  return next;
}

/** Creates an empty `FapThreadState`, optionally seeded with known model/reasoning choices. */
export function createInitialFapThreadState(initial?: InitialFapThreadConfig): FapThreadState {
  const models = uniqueStrings([
    ...(initial?.model !== undefined ? [initial.model] : []),
    ...(initial?.availableModels ?? []),
  ]);
  const reasoning = uniqueStrings([
    ...(initial?.reasoning !== undefined ? [initial.reasoning] : []),
    ...(initial?.availableReasoning ?? DEFAULT_REASONING_LEVELS),
  ]);
  return {
    replayComplete: false,
    turnStatus: "idle",
    interrupting: false,
    timeline: [],
    messages: [],
    toolCalls: [],
    plans: [],
    subagents: [],
    pendingRequests: [],
    notices: [],
    config: {
      model: initial?.model,
      reasoning: initial?.reasoning,
      availableModels: models,
      availableReasoning: reasoning,
    },
  };
}

/** The FAP cursor precedes the first deliverable event. Stored sequence
 * numbers increase across all event kinds and may have gaps (docs/agent-status.md).
 * Check at intake as well as in the reducer. A click can precede the render. */
function staleStatusEvent(event: Delivered, latest: number | undefined): boolean {
  if (latest === undefined || !("seq" in event) || event.seq > latest) return false;
  switch (event.kind) {
    case "cursor": case "state": case "turn_started": case "turn_ended":
    case "request": case "request_resolved": return true;
    default: return false;
  }
}

function sameRequestTurn(request: Pick<FapRequestItem, "turnId">, resolved: RequestResolvedLine): boolean {
  return !request.turnId || !resolved.turn_id || request.turnId === resolved.turn_id;
}

export function isFapTurnFailure(status: string | undefined): boolean {
  return status === "error" || status === "failed";
}

/** Older links report a bare idle without a turn id. */
function reduceTurnState(state: FapThreadState, event: Pick<StateLine, "state" | "error"> & { turn_id?: string }): FapThreadState {
  if (typeof event.state !== "string") return state;
  const next = event.state.toLowerCase();
  const id = event.turn_id || undefined;
  if (id && state.activeTurnId && id !== state.activeTurnId) return state;
  if (next === "running" || next === "working" || next === "busy") {
    return { ...state, turnStatus: "running", activeTurnId: id ?? state.activeTurnId };
  }
  if (!["idle", "success", "completed", "interrupted", "canceled", "cancelled", "failed", "error", "lost"].includes(next)) return state;
  // During replay a summary can repeat a preceding turn_ended without
  // repeating its error text. Keep that detail only for the same failure.
  const sameTurn = state.turnStatus === "idle" && (!id || id === state.lastTurnId);
  const repeated = sameTurn && isFapTurnFailure(next) && isFapTurnFailure(state.lastTurnStatus);
  const error = typeof event.error?.message === "string" ? event.error.message : repeated ? state.lastTurnError : undefined;
  const lastTurnId = id ?? state.activeTurnId ?? (repeated ? state.lastTurnId : undefined);
  return {
    ...state, turnStatus: "idle", activeTurnId: undefined, interrupting: false,
    ...(next === "idle" && sameTurn ? {} : { lastTurnId, lastTurnStatus: next, lastTurnError: error }),
  };
}

/**
 * Pure FAP event reducer handling V2 `EntityLine` updates (`message`, `message_chunk`, `tool_call`,
 * `tool_call_chunk`, `plan`, `plan_removed`, `subagent`, `usage`, `config`, `request`, `request_resolved`,
 * `notice`, `state`, `info`, `replay_complete`) as well as V1/turn lifecycle lines (`cursor`, `turn_started`,
 * `turn_ended`, `idle`, `assistant`, `tool`).
 */
export function reduceFapEvent(state: FapThreadState, event: Delivered): FapThreadState {
  if (staleStatusEvent(event, state.lastSeq)) return state;
  if (!isEntityLine(event)) {
    if (event.kind === "cursor") return { ...state, lastSeq: event.seq };
    if (event.kind === "idle") return reduceTurnState(state, { state: "idle" });
    return reduceThreadEvent(state, event);
  }

  const nextSeq = typeof event.seq === "number" ? Math.max(state.lastSeq ?? event.seq, event.seq) : state.lastSeq;
  const base: FapThreadState = nextSeq !== state.lastSeq ? { ...state, lastSeq: nextSeq } : state;
  const known = asKnownEntityLine(event);
  if (known === undefined) return base;

  switch (known.kind) {
    case "message": {
      const existing = base.messages.find((item) => item.id === known.message_id);
      const nextText = known.content !== undefined ? extractBlocksText(known.content) : (existing?.text ?? "");
      const item: FapMessageItem = {
        id: known.message_id,
        role: known.role,
        text: nextText,
        streaming: false,
        name: known.name ?? existing?.name,
        turnId: known.turn_id,
        at: known.at,
      };
      return {
        ...base,
        messages: upsertById(base.messages, item),
        timeline: upsertTimeline(base.timeline, "message", item.id),
      };
    }

    case "message_chunk": {
      const existing = base.messages.find((item) => item.id === known.message_id);
      const delta = extractBlockText(known.content);
      const item: FapMessageItem = {
        id: known.message_id,
        role: known.role,
        text: `${existing?.text ?? ""}${delta}`,
        streaming: true,
        name: existing?.name,
        turnId: known.turn_id,
        at: known.at,
      };
      return {
        ...base,
        messages: upsertById(base.messages, item),
        timeline: upsertTimeline(base.timeline, "message", item.id),
      };
    }

    case "tool_call": {
      const existing = base.toolCalls.find((item) => item.id === known.tool_call_id);
      const contentText = known.content !== undefined ? extractBlocksText(known.content) : undefined;
      const item: FapToolCallItem = {
        id: known.tool_call_id,
        name: known.name ?? existing?.name ?? "tool",
        title: known.title ?? existing?.title,
        toolKind: known.tool_kind ?? existing?.toolKind,
        status: known.status ?? existing?.status ?? "pending",
        outputText: contentText !== undefined && contentText.length > 0 ? contentText : (existing?.outputText ?? ""),
        rawInput: known.raw_input !== undefined ? known.raw_input : existing?.rawInput,
        rawOutput: known.raw_output !== undefined ? known.raw_output : existing?.rawOutput,
        parentToolCallId: known.parent_tool_call_id ?? existing?.parentToolCallId,
        turnId: known.turn_id,
        at: known.at,
      };
      return {
        ...base,
        toolCalls: upsertById(base.toolCalls, item),
        timeline: upsertTimeline(base.timeline, "tool_call", item.id),
      };
    }

    case "tool_call_chunk": {
      const existing = base.toolCalls.find((item) => item.id === known.tool_call_id);
      const delta = extractBlockText(known.content);
      const item: FapToolCallItem = {
        id: known.tool_call_id,
        name: existing?.name ?? "tool",
        title: existing?.title,
        toolKind: existing?.toolKind,
        status: existing?.status ?? "in_progress",
        outputText: `${existing?.outputText ?? ""}${delta}`,
        rawInput: existing?.rawInput,
        rawOutput: existing?.rawOutput,
        parentToolCallId: existing?.parentToolCallId,
        turnId: known.turn_id,
        at: known.at,
      };
      return {
        ...base,
        toolCalls: upsertById(base.toolCalls, item),
        timeline: upsertTimeline(base.timeline, "tool_call", item.id),
      };
    }

    case "plan": {
      const item: FapPlanItem = {
        id: known.plan_id,
        entries: parsePlanEntries(known.entries),
        markdown: known.markdown,
        path: known.path,
        at: known.at,
      };
      return {
        ...base,
        plans: upsertById(base.plans, item),
      };
    }

    case "plan_removed": {
      return {
        ...base,
        plans: base.plans.filter((plan) => plan.id !== known.plan_id),
      };
    }

    case "subagent": {
      const existing = base.subagents.find((item) => item.id === known.thread);
      const nextState = known.state ?? existing?.state ?? "running";
      const cancelCap = isRecord(known.capabilities) ? known.capabilities["cancel"] : undefined;
      const cancellable = ACTIVE_SUBAGENT_STATES.has(nextState) && cancelCap !== false;
      const item: FapSubagentItem = {
        id: known.thread,
        title: known.title ?? existing?.title ?? known.agent_type ?? known.thread,
        description: known.description ?? existing?.description,
        agentType: known.agent_type ?? existing?.agentType,
        state: nextState,
        toolCallId: known.tool_call_id ?? existing?.toolCallId,
        parentTurnId: known.parent_turn_id ?? existing?.parentTurnId,
        requestId: known.request_id ?? existing?.requestId,
        orphaned: known.orphaned ?? existing?.orphaned ?? false,
        cancellable,
        at: known.at,
      };
      return {
        ...base,
        subagents: upsertById(base.subagents, item),
      };
    }

    case "usage": {
      const { usd, currency } = parseCost(known.cost);
      const prev = base.usage;
      const usage: FapUsageSnapshot = {
        inputTokens: known.input_tokens ?? prev?.inputTokens,
        outputTokens: known.output_tokens ?? prev?.outputTokens,
        thinkingTokens: known.thinking_tokens ?? prev?.thinkingTokens,
        cacheReadTokens: known.cache_read_tokens ?? prev?.cacheReadTokens,
        cacheWriteTokens: known.cache_write_tokens ?? prev?.cacheWriteTokens,
        totalTokens: known.total_tokens ?? prev?.totalTokens,
        contextUsed: known.context_used ?? prev?.contextUsed,
        contextSize: known.context_size ?? prev?.contextSize,
        costUsd: usd ?? prev?.costUsd,
        costCurrency: currency ?? prev?.costCurrency,
      };
      return { ...base, usage };
    }

    case "config": {
      return {
        ...base,
        config: mergeConfigOptions(base.config, known.options),
      };
    }

    case "request": {
      const rawUnshowable = known.unshowable as unknown;
      const unshowable: boolean | JsonObject | undefined =
        rawUnshowable === true || isRecord(rawUnshowable) ? (rawUnshowable as boolean | JsonObject) : undefined;
      const digest =
        typeof known.digest === "string" && known.digest.trim().length > 0 ? known.digest.trim() : undefined;
      const item: FapRequestItem = {
        requestId: known.request_id,
        turnId: known.turn_id,
        requestKind: known.request_kind,
        approvalKind: known.approval_kind,
        title: known.title,
        description: known.description,
        subject: known.subject,
        digest,
        unshowable,
        options: parseRequestOptions(known.options),
        blocking: known.blocking,
        deadline: known.deadline,
        url: known.url,
        at: known.at,
        seq: known.seq,
      };
      const existingIndex = base.pendingRequests.findIndex((req) => req.requestId === item.requestId);
      const pendingRequests =
        existingIndex < 0
          ? [...base.pendingRequests, item]
          : base.pendingRequests.map((req, idx) => (idx === existingIndex ? item : req));
      return { ...base, pendingRequests };
    }

    case "request_resolved": {
      return {
        ...base,
        pendingRequests: base.pendingRequests.filter(req => req.requestId !== known.request_id || !sameRequestTurn(req, known)),
      };
    }

    case "notice": {
      const id = `notice-${known.seq}`;
      const item: FapNoticeItem = {
        id,
        severity: known.severity,
        title: known.title,
        description: known.description,
        at: known.at,
      };
      return {
        ...base,
        notices: upsertById(base.notices, item),
        timeline: upsertTimeline(base.timeline, "notice", id),
      };
    }

    case "state":
      return reduceTurnState(base, known);

    case "info": {
      return typeof known.title === "string" && known.title.length > 0
        ? { ...base, title: known.title }
        : base;
    }

    case "replay_complete": {
      return { ...base, replayComplete: true };
    }
  }
}

function reduceThreadEvent(state: FapThreadState, event: Exclude<ThreadEvent, { kind: "idle" }>): FapThreadState {
  const base: FapThreadState = { ...state, lastSeq: Math.max(state.lastSeq ?? event.seq, event.seq) };

  switch (event.kind) {
    case "turn_started": {
      const nextModel = event.model.length > 0 ? event.model : base.config.model;
      const nextModels =
        nextModel !== undefined
          ? uniqueStrings([nextModel, ...base.config.availableModels])
          : base.config.availableModels;
      return {
        ...base,
        turnStatus: "running",
        activeTurnId: event.turn_id,
        interrupting: false,
        config: {
          ...base.config,
          model: nextModel,
          availableModels: nextModels,
        },
      };
    }

    case "turn_ended": {
      const finalizedMessages = base.messages.map((message) =>
        message.streaming && message.turnId === event.turn_id ? { ...message, streaming: false } : message,
      );
      const hasTurnAssistant = finalizedMessages.some(
        (message) => message.role === "assistant" && message.turnId === event.turn_id && message.text.length > 0,
      );
      let messages: readonly FapMessageItem[] = finalizedMessages;
      let timeline = base.timeline;
      if (!hasTurnAssistant && event.response.length > 0) {
        const id = `turn-${event.turn_id}-assistant`;
        messages = upsertById(messages, {
          id,
          role: "assistant",
          text: event.response,
          streaming: false,
          turnId: event.turn_id,
          at: event.at,
        });
        timeline = upsertTimeline(timeline, "message", id);
      }
      // Only the live turn can take answers. A late end retires its own
      // requests even when the next turn has already opened another card.
      const pendingRequests = base.pendingRequests.filter(request => request.turnId !== event.turn_id);
      if (base.activeTurnId && event.turn_id !== base.activeTurnId) return { ...base, messages, timeline, pendingRequests };
      return {
        ...base,
        turnStatus: "idle",
        activeTurnId: undefined,
        lastTurnId: event.turn_id,
        lastTurnStatus: event.status,
        lastTurnError: event.error,
        interrupting: false,
        pendingRequests,
        messages,
        timeline,
      };
    }

    case "assistant": {
      const id = `v1-assistant-${event.seq}`;
      const item: FapMessageItem = {
        id,
        role: "assistant",
        text: event.text,
        streaming: false,
        turnId: event.turn_id,
        at: event.at,
      };
      return {
        ...base,
        messages: upsertById(base.messages, item),
        timeline: upsertTimeline(base.timeline, "message", id),
      };
    }

    case "tool": {
      const id = `v1-tool-${event.seq}`;
      const item: FapToolCallItem = {
        id,
        name: event.name,
        status: event.failed ? "failed" : "completed",
        outputText: event.content,
        turnId: event.turn_id,
        at: event.at,
      };
      return {
        ...base,
        toolCalls: upsertById(base.toolCalls, item),
        timeline: upsertTimeline(base.timeline, "tool_call", id),
      };
    }

    case "steered":
      return base;
  }
}

type ReducerAction =
  | { readonly type: "reset"; readonly initial?: InitialFapThreadConfig | undefined }
  | { readonly type: "event"; readonly event: Delivered }
  | { readonly type: "set_interrupting"; readonly interrupting: boolean }
  | { readonly type: "set_model"; readonly model: string }
  | { readonly type: "set_reasoning"; readonly reasoning: string }
  | { readonly type: "merge_models"; readonly models: readonly string[] }
  | { readonly type: "resolve_request_optimistic"; readonly requestId: string; readonly seq: number }
  | { readonly type: "mark_subagent_cancelling"; readonly entityId: string }
  | {
      readonly type: "rollback_subagent_cancelling";
      readonly entityId: string;
      readonly state: string;
      readonly cancellable: boolean;
    };

function threadReducer(state: FapThreadState, action: ReducerAction): FapThreadState {
  switch (action.type) {
    case "reset":
      return createInitialFapThreadState(action.initial);
    case "event":
      return reduceFapEvent(state, action.event);
    case "set_interrupting":
      return state.interrupting === action.interrupting ? state : { ...state, interrupting: action.interrupting };
    case "set_model":
      return {
        ...state,
        config: {
          ...state.config,
          model: action.model,
          availableModels: uniqueStrings([action.model, ...state.config.availableModels]),
        },
      };
    case "set_reasoning":
      return {
        ...state,
        config: {
          ...state.config,
          reasoning: action.reasoning,
          availableReasoning: uniqueStrings([action.reasoning, ...state.config.availableReasoning]),
        },
      };
    case "merge_models":
      return {
        ...state,
        config: {
          ...state.config,
          availableModels: uniqueStrings([...state.config.availableModels, ...action.models]),
        },
      };
    case "resolve_request_optimistic":
      return {
        ...state,
        pendingRequests: state.pendingRequests.filter(req => req.requestId !== action.requestId || req.seq !== action.seq),
      };
    case "mark_subagent_cancelling":
      return {
        ...state,
        subagents: state.subagents.map((item) =>
          item.id === action.entityId ? { ...item, state: "cancelling", cancellable: false } : item,
        ),
      };
    case "rollback_subagent_cancelling":
      return {
        ...state,
        subagents: state.subagents.map((item) =>
          item.id === action.entityId && item.state === "cancelling"
            ? { ...item, state: action.state, cancellable: action.cancellable }
            : item,
        ),
      };
  }
}

function parseModelListResponse(result: JsonObject): string[] {
  const list = result["models"] ?? result["items"];
  return extractOptionValues(list);
}

export interface UseFapThreadOptions {
  readonly threadId: string;
  readonly bootId: string;
  readonly harness?: string | undefined;
  readonly offeredHarnesses?: readonly string[] | undefined;
  readonly model?: string | undefined;
  readonly reasoning?: string | undefined;
  readonly availableModels?: readonly string[] | undefined;
  readonly availableReasoning?: readonly string[] | undefined;
  /** Whether this PC's terminal socket is up, asked when the link needs it (a probe), never sampled earlier. */
  readonly terminalConnected?: (() => boolean) | undefined;
  readonly transport?: Transport | undefined;
  readonly support?: LinkSupportHandle | undefined;
  readonly client?: OvisClient | undefined;
  /** Invoked only for live stream events received after `replay_complete`; cold replay stays silent. */
  readonly onLiveEvent?: ((event: Delivered) => void) | undefined;
}

export interface UseFapThreadResult {
  readonly connectionStatus: FapConnectionStatus;
  /** Present only on an identified, operating link that can read thread references. */
  readonly terminalHostId?: string | undefined;
  readonly unavailable?: LinkUnavailable | undefined;
  readonly readOnly: boolean;
  readonly actionError?: string | undefined;
  readonly state: FapThreadState;
  readonly send: (message: string) => Promise<boolean>;
  readonly interrupt: () => Promise<void>;
  readonly setModel: (model: string) => Promise<void>;
  readonly setReasoning: (level: string) => Promise<void>;
  /** Answers the request as it was shown: refused when that request has since changed or gone. */
  readonly answerRequest: (shown: FapRequestItem, answer: FapRequestAnswerInput) => Promise<void>;
  readonly cancelEntity: (entityId: string, entity?: CancelEntityKind) => Promise<void>;
  readonly clearError: () => void;
  readonly retry: () => void;
}

const connectedAlways = (): boolean => true;

/**
 * React hook managing a local FAP agent thread over `linkSupport`:
 * - Probes availability cleanly per `bootId` and surfaces `unavailable` when absent.
 * - Subscribes to V2 `EntityLine` streams (with V1 fallback) and reduces into reactive UI state.
 * - Provides optimistic `"interrupting"` state immediately on `interrupt()`.
 * - Exposes instant `setModel`, `setReasoning`, `answerRequest`, and `cancelEntity`.
 */
export function useFapThread(options: UseFapThreadOptions): UseFapThreadResult {
  const {
    threadId,
    bootId,
    harness,
    offeredHarnesses,
    model,
    reasoning,
    availableModels,
    availableReasoning,
    terminalConnected = connectedAlways,
    transport,
    support,
    client,
    onLiveEvent,
  } = options;

  const [state, dispatch] = useReducer(
    threadReducer,
    { model, reasoning, availableModels, availableReasoning },
    createInitialFapThreadState,
  );
  const [connectionStatus, setConnectionStatus] = useState<FapConnectionStatus>("connecting");
  const [terminalHostId, setTerminalHostId] = useState<string | undefined>();
  const [unavailable, setUnavailable] = useState<LinkUnavailable | undefined>(undefined);
  const [readOnly, setReadOnly] = useState(false);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);

  const threadRef = useRef<ThreadHandle | undefined>(undefined);
  const activeSupportRef = useRef<LinkSupportHandle | undefined>(undefined);
  const readOnlyRef = useRef(true);
  const stateRef = useRef<FapThreadState>(state);
  stateRef.current = state;

  const offeredHarnessesRef = useRef(offeredHarnesses);
  offeredHarnessesRef.current = offeredHarnesses;

  const terminalConnectedRef = useRef(terminalConnected);
  terminalConnectedRef.current = terminalConnected;
  /**
   * The pending requests as the stream last said them, by request id: the seq of the newest request event, gone once
   * resolved. Kept at intake, ahead of any render, so a card a render has not replaced yet still cannot be answered.
   */
  const receivedRequestsRef = useRef(new Map<string, Pick<FapRequestItem, "seq" | "turnId">>());

  const onLiveEventRef = useRef(onLiveEvent);
  onLiveEventRef.current = onLiveEvent;

  const initialConfigRef = useRef<InitialFapThreadConfig>({
    model,
    reasoning,
    availableModels,
    availableReasoning,
  });
  initialConfigRef.current = { model, reasoning, availableModels, availableReasoning };

  const handleActionFailure = useCallback((error: unknown, fallbackMessage: string) => {
    setActionError(error instanceof Error && error.message.length > 0 ? error.message : fallbackMessage);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let linkEnded = false;
    const streamController = new AbortController();
    let ownedLink: FapLink | undefined;

    threadRef.current = undefined;
    readOnlyRef.current = true;
    setConnectionStatus("connecting");
    setTerminalHostId(undefined);
    setUnavailable(undefined);
    setReadOnly(false);
    setActionError(undefined);
    dispatch({
      type: "reset",
      initial: initialConfigRef.current,
    });

    const activeTransport = transport ?? getTransport();
    const activeSupport =
      support ??
      transportLinkSupport(activeTransport, () => terminalConnectedRef.current());
    activeSupportRef.current = activeSupport;

    void (async () => {
      let threadHandle: ThreadHandle;
      let agentsApi: AgentsApi;
      let activeLink: FapLink;
      let offeredOps: readonly string[] = [];
      let hostId: string | undefined;

      if (client !== undefined) {
        const link = client.fapLink();
        activeLink = link;
        try {
          const hello = await link.hello(streamController.signal);
          if (cancelled || streamController.signal.aborted) return;
          const isReadOnly = hello.access !== "operate";
          readOnlyRef.current = isReadOnly;
          setReadOnly(isReadOnly);
          offeredOps = hello.ops;
          hostId = hello.host_id;
        } catch (error) {
          if (cancelled || streamController.signal.aborted) return;
          setUnavailable(error instanceof LinkUnavailableError ? error.why : { reason: "lost" });
          setConnectionStatus("unavailable");
          setActionError(error instanceof Error ? error.message : "Failed to connect.");
          return;
        }
        agentsApi = client.agents;
        threadHandle = agentsApi.get(threadId);
      } else {
        let result: Awaited<ReturnType<LinkSupportHandle["connect"]>>;
        try {
          result = await activeSupport.connect(bootId, {
            signal: streamController.signal,
          });
        } catch (error) {
          if (cancelled || streamController.signal.aborted) return;
          setUnavailable(error instanceof LinkUnavailableError ? error.why : { reason: "lost" });
          setConnectionStatus("unavailable");
          return;
        }
        if (cancelled || streamController.signal.aborted) {
          if ("link" in result) void result.link.close();
          return;
        }
        if ("unavailable" in result) {
          setUnavailable(result.unavailable);
          setConnectionStatus("unavailable");
          return;
        }
        ownedLink = result.link;
        activeLink = result.link;
        try {
          const hello = await result.link.hello(streamController.signal);
          if (cancelled || streamController.signal.aborted) {
            void result.link.close();
            return;
          }
          const isReadOnly = hello.access !== "operate";
          readOnlyRef.current = isReadOnly;
          setReadOnly(isReadOnly);
          offeredOps = hello.ops;
          hostId = hello.host_id;
        } catch (error) {
          if (cancelled || streamController.signal.aborted) {
            void result.link.close();
            return;
          }
          setUnavailable(error instanceof LinkUnavailableError ? error.why : { reason: "lost" });
          setConnectionStatus("unavailable");
          void result.link.close();
          return;
        }

        agentsApi = createAgentsApi(() => result.link);
        threadHandle = agentsApi.get(threadId);
      }

      if (cancelled || streamController.signal.aborted) return;

      void activeLink.ended.then((why) => {
        if (cancelled || streamController.signal.aborted) return;
        linkEnded = true;
        threadRef.current = undefined;
        setUnavailable(why);
        setConnectionStatus("unavailable");
      });

      const trimmedHarness = harness?.trim();
      const validHarness =
        trimmedHarness !== undefined && AGENT_KIND.test(trimmedHarness) ? trimmedHarness : undefined;
      if (offeredOps.includes("models") && validHarness !== undefined) {
        const prefetchModels = () => {
          void agentsApi
            .models({ harness: validHarness, signal: streamController.signal })
            .then((modelsResult) => {
              if (cancelled || streamController.signal.aborted) return;
              const parsed = parseModelListResponse(modelsResult);
              if (parsed.length > 0) dispatch({ type: "merge_models", models: parsed });
            })
            .catch(() => undefined);
        };
        if (offeredHarnessesRef.current !== undefined) {
          if (offeredHarnessesRef.current.includes(validHarness)) prefetchModels();
        } else if (offeredOps.includes("harnesses")) {
          void agentsApi
            .harnesses({ signal: streamController.signal })
            .then((harnessesResult) => {
              if (cancelled || streamController.signal.aborted) return;
              if (parseOfferedHarnesses(harnessesResult).includes(validHarness)) {
                prefetchModels();
              }
            })
            .catch(() => undefined);
        }
        // with neither list, the harness is unconfirmed: nothing is asked for it
      }

      threadRef.current = threadHandle;
      if (!readOnlyRef.current && offeredOps.includes("thread_read") && typeof hostId === "string") setTerminalHostId(hostId);
      setConnectionStatus("connected");

      try {
        let sawReplayComplete = false;
        let latest: number | undefined;
        receivedRequestsRef.current = new Map();
        for await (const event of threadHandle.subscribe({ replay: true, signal: streamController.signal })) {
          if (cancelled) break;
          if (staleStatusEvent(event, latest)) continue;
          if ("seq" in event && typeof event.seq === "number") latest = Math.max(latest ?? event.seq, event.seq);
          const line = isEntityLine(event) ? asKnownEntityLine(event) : undefined;
          if (line?.kind === "request") {
            receivedRequestsRef.current.set(line.request_id, { seq: line.seq, turnId: line.turn_id });
          } else if (line?.kind === "request_resolved") {
            const request = receivedRequestsRef.current.get(line.request_id);
            if (request && sameRequestTurn(request, line)) receivedRequestsRef.current.delete(line.request_id);
          } else if (event.kind === "turn_ended") {
            for (const [id, request] of receivedRequestsRef.current) {
              if (request.turnId === event.turn_id) receivedRequestsRef.current.delete(id);
            }
          }
          dispatch({ type: "event", event });
          if (isEntityLine(event) && event.kind === "replay_complete") {
            sawReplayComplete = true;
            continue;
          }
          if (sawReplayComplete) {
            onLiveEventRef.current?.(event);
          }
        }
      } catch {
        // the reason is given below as the thread's state, not as a passing banner
      }
      // The thread's stream ends only when this view stops it. Any other end (refused, finished, or failed while the
      // socket stays open) leaves nothing live to write to: the thread is unavailable until a manual Retry.
      if (cancelled || streamController.signal.aborted || linkEnded) return;
      threadRef.current = undefined;
      setUnavailable({ reason: "lost" });
      setConnectionStatus("unavailable");
    })();

    return () => {
      cancelled = true;
      streamController.abort();
      threadRef.current = undefined;
      if (ownedLink !== undefined) {
        void ownedLink.close();
      }
    };
  }, [threadId, bootId, harness, transport, support, client, attempt]);

  const send = useCallback(
    async (message: string): Promise<boolean> => {
      const trimmed = message.trim();
      const handle = threadRef.current;
      if (trimmed.length === 0 || handle === undefined || readOnlyRef.current) return false;
      setActionError(undefined);
      try {
        await handle.send(trimmed);
        return true;
      } catch (error) {
        handleActionFailure(error, "Failed to send message.");
        return false;
      }
    },
    [handleActionFailure],
  );

  const interrupt = useCallback(async (): Promise<void> => {
    const handle = threadRef.current;
    if (handle === undefined || readOnlyRef.current) return;
    setActionError(undefined);
    // Optimistically mark interrupting immediately to hide backend interrupt teardown latency.
    dispatch({ type: "set_interrupting", interrupting: true });
    try {
      await handle.interrupt();
      if (stateRef.current.turnStatus === "idle") {
        dispatch({ type: "set_interrupting", interrupting: false });
      }
    } catch (error) {
      dispatch({ type: "set_interrupting", interrupting: false });
      handleActionFailure(error, "Failed to interrupt thread.");
    }
  }, [handleActionFailure]);

  const setModel = useCallback(
    async (nextModel: string): Promise<void> => {
      const handle = threadRef.current;
      if (handle === undefined || readOnlyRef.current || nextModel.trim().length === 0) return;
      const previousModel = stateRef.current.config.model;
      setActionError(undefined);
      dispatch({ type: "set_model", model: nextModel });
      try {
        await handle.setModel(nextModel);
      } catch (error) {
        if (previousModel !== undefined) dispatch({ type: "set_model", model: previousModel });
        handleActionFailure(error, "Failed to change model.");
      }
    },
    [handleActionFailure],
  );

  const setReasoning = useCallback(
    async (level: string): Promise<void> => {
      const handle = threadRef.current;
      if (handle === undefined || readOnlyRef.current || level.trim().length === 0) return;
      const previousReasoning = stateRef.current.config.reasoning;
      setActionError(undefined);
      dispatch({ type: "set_reasoning", reasoning: level });
      try {
        await handle.setReasoning(level);
      } catch (error) {
        if (previousReasoning !== undefined) dispatch({ type: "set_reasoning", reasoning: previousReasoning });
        handleActionFailure(error, "Failed to change reasoning level.");
      }
    },
    [handleActionFailure],
  );

  const answerRequest = useCallback(
    async (shown: FapRequestItem, input: FapRequestAnswerInput): Promise<void> => {
      const handle = threadRef.current;
      if (handle === undefined || readOnlyRef.current) return;
      const requestId = shown.requestId;
      // a request event with the same id replaces the card, and a resolved one ends it: an answer made on a card that
      // is not the newest received event for its id is for something no longer pending (its digest is the shown one)
      const received = receivedRequestsRef.current.get(requestId);
      if (!received || received.seq !== shown.seq || received.turnId !== shown.turnId) {
        setActionError("This request changed or ended; review it again before answering.");
        return;
      }
      const pending = shown;
      const optionId =
        typeof input === "string"
          ? input
          : "optionId" in input && typeof input.optionId === "string"
            ? input.optionId
            : undefined;
      const comment = typeof input === "string" ? undefined : input.comment;
      const matchedOption =
        optionId !== undefined ? pending.options.find((opt) => opt.id === optionId) : undefined;

      if (
        isApprovalBlocked(pending) &&
        (matchedOption === undefined || !isDeclineRequestOption(matchedOption))
      ) {
        setActionError("Cannot approve: request details could not be shown.");
        return;
      }

      setActionError(undefined);
      try {
        // the digest of the card the person saw; the agent host refuses it if the request has moved on
        const digest = pending.digest;
        if (optionId !== undefined) {
          await handle.answerRequest(requestId, undefined, {
            option_id: matchedOption?.id ?? optionId,
            ...(digest !== undefined ? { digest } : {}),
            ...(comment !== undefined ? { comment } : {}),
          });
        } else {
          await handle.answerRequest(
            requestId,
            (input as { readonly answer: Json }).answer,
            {
              ...(digest !== undefined ? { digest } : {}),
              ...(comment !== undefined ? { comment } : {}),
            },
          );
        }
        // A new card can reuse the id while the previous answer is in flight.
        if (threadRef.current !== handle || receivedRequestsRef.current.get(requestId) !== received) return;
        receivedRequestsRef.current.delete(requestId);
        dispatch({ type: "resolve_request_optimistic", requestId, seq: shown.seq });
      } catch (error) {
        handleActionFailure(error, "Failed to answer request.");
      }
    },
    [handleActionFailure],
  );

  const cancelEntity = useCallback(
    async (entityId: string, entity: CancelEntityKind = "subagent"): Promise<void> => {
      const handle = threadRef.current;
      if (handle === undefined || readOnlyRef.current) return;
      const previousSubagent = stateRef.current.subagents.find((item) => item.id === entityId);
      setActionError(undefined);
      dispatch({ type: "mark_subagent_cancelling", entityId });
      try {
        await handle.cancelEntity(entityId, entity);
      } catch (error) {
        if (previousSubagent !== undefined) {
          dispatch({
            type: "rollback_subagent_cancelling",
            entityId,
            state: previousSubagent.state,
            cancellable: previousSubagent.cancellable,
          });
        }
        handleActionFailure(error, "Failed to cancel entity.");
      }
    },
    [handleActionFailure],
  );

  const clearError = useCallback(() => {
    setActionError(undefined);
  }, []);

  const retry = useCallback(() => {
    activeSupportRef.current?.reset(bootId);
    setAttempt((current) => current + 1);
  }, [bootId]);

  return {
    connectionStatus,
    terminalHostId: connectionStatus === "connected" ? terminalHostId : undefined,
    unavailable,
    readOnly,
    actionError,
    state,
    send,
    interrupt,
    setModel,
    setReasoning,
    answerRequest,
    cancelEntity,
    clearError,
    retry,
  };
}

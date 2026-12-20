import type { z } from "zod";
import type { BrowserApi, BrowserPlace } from "./browser.ts";
import type { Json, JsonObject } from "../fap-link/link.ts";
import type { PaneDirection, SplitPaneDirection } from "../protocol/pane-layout.ts";
import { KEY_HEADER } from "../protocol/browser-control.ts";
import type { PromptAnswer } from "../protocol/pane-prompt.ts";
import type { ReadFormat, ReadSource } from "../protocol/runtime-api.ts";
import type { SessionHistoryAgent } from "../protocol/session-history.ts";
import type { UsageProviderId } from "../protocol/usage.ts";
import {
  type AgentsApi,
  type CancelEntityKind,
  type PermissionPreset,
  type ReasoningLevel,
  type ReasoningScope,
  type ThreadConfigValue,
  type ThreadReadView,
  type ThreadSendDelivery,
  type ThreadState,
  createAgentsApi,
} from "./agents.ts";
import { OvisError } from "./errors.ts";
import type { FapLink, FapLinkMode } from "./fap-client.ts";
import { type FilesApi, encodeBase64 } from "./files.ts";
import type { MachineClient, MachinesApi } from "./machine-client.ts";
import type { BackgroundTaskStart, TaskAgent, TaskReport } from "../protocol/native-task.ts";
import type { NativeClient } from "./core.ts";
import type { TasksApi } from "./native-tasks.ts";
import type { SessionsApi } from "./sessions.ts";
import type { TerminalDelivery, TerminalsApi } from "./terminals.ts";
import type { OvisTransport } from "./transport.ts";
import type { UsageApi } from "./usage.ts";
import type { WorkspaceAgentLaunch, WorkspacesApi } from "./workspaces.ts";
import {
  OVIS_SDK_SURFACE,
  getSurfaceSchema,
  type JsonSchemaObject,
  type OvisSurfaceEntry,
  type SurfaceAccess,
  type SurfaceCategory,
} from "./surface-registry.ts";

export {
  OVIS_SDK_SURFACE,
  type JsonSchemaObject,
  type OvisSurfaceEntry,
  type SurfaceAccess,
  type SurfaceCategory,
};

export interface InvokeSurfaceOptions {
  readonly allowedTools?: ReadonlySet<string>;
  readonly readOnly?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Structural client interface accepted by `invokeSurface` (satisfied by `OvisClient`). */
export interface OvisSurfaceClient {
  readonly transport?: OvisTransport;
  fapLink?(machineId?: string, mode?: FapLinkMode): FapLink;
  readonly machines: MachinesApi;
  machine(id: string): MachineClient;
  readonly sessions: SessionsApi;
  readonly exec: NativeClient["exec"];
  readonly tasks: TasksApi;
  readonly jobs: NativeClient["jobs"];
  readonly agents: AgentsApi;
  readonly terminals: TerminalsApi;
  readonly workspaces: WorkspacesApi;
  readonly files: FilesApi;
  readonly usage: UsageApi;
  readonly browser: BrowserApi;
}

const SURFACE_BY_NAME: ReadonlyMap<string, OvisSurfaceEntry> = new Map(
  OVIS_SDK_SURFACE.map((entry) => [entry.name, entry]),
);

/** Returns true iff `entry` is strictly passive and permitted in read-only mode. */
export function isSurfaceEntryReadOnly(entry: OvisSurfaceEntry): boolean {
  return entry.access === "read" && entry.readOnly !== false;
}

export function getSurfaceEntry(toolName: string): OvisSurfaceEntry | undefined {
  return SURFACE_BY_NAME.get(toolName);
}

export function listSurfaceEntries(filter?: {
  readonly category?: SurfaceCategory | undefined;
  readonly access?: SurfaceAccess | undefined;
  readonly readOnly?: boolean | undefined;
}): readonly OvisSurfaceEntry[] {
  if (filter === undefined) return OVIS_SDK_SURFACE;
  return OVIS_SDK_SURFACE.filter(
    (entry) =>
      (filter.category === undefined || entry.category === filter.category) &&
      (filter.access === undefined || entry.access === filter.access) &&
      (filter.readOnly === undefined || isSurfaceEntryReadOnly(entry) === filter.readOnly),
  );
}

export interface SurfaceFilter {
  readonly readOnly?: boolean;
  readonly only?: readonly string[];
  readonly exclude?: readonly string[];
}

/** Matches a tool entry against an exact name (`agents.list`), domain wildcard (`agents.*`), or category (`agents`). */
export function matchesToolPattern(entry: OvisSurfaceEntry, rawPattern: string): boolean {
  const pattern = rawPattern.trim();
  if (pattern.length === 0) return false;
  if (pattern === "*") return true;
  if (pattern.endsWith("*")) {
    return entry.name.startsWith(pattern.slice(0, -1));
  }
  if (!pattern.includes(".")) {
    return entry.category === pattern || entry.name.startsWith(`${pattern}.`);
  }
  return entry.name === pattern;
}

/** Filters `OVIS_SDK_SURFACE` according to `--read-only`, `--only`, and `--exclude`. */
export function filterSurfaceEntries(options: SurfaceFilter = {}): readonly OvisSurfaceEntry[] {
  const only = options.only?.filter((item) => item.trim().length > 0) ?? [];
  const exclude = options.exclude?.filter((item) => item.trim().length > 0) ?? [];
  return OVIS_SDK_SURFACE.filter((entry) => {
    if (options.readOnly === true && !isSurfaceEntryReadOnly(entry)) return false;
    if (only.length > 0 && !only.some((pattern) => matchesToolPattern(entry, pattern))) return false;
    if (exclude.length > 0 && exclude.some((pattern) => matchesToolPattern(entry, pattern))) return false;
    return true;
  });
}

/** One policy controls both discovery and execution, even if the caller mutates its filter later. */
export function createSurface(client: OvisSurfaceClient, filter: SurfaceFilter = {}) {
  const entries = filterSurfaceEntries(filter);
  const allowedTools = new Set(entries.map(entry => entry.name));
  const readOnly = filter.readOnly === true;
  return {
    entries,
    call(toolName: string, input: unknown = {}, signal?: AbortSignal) {
      return invokeSurface(client, toolName, input, { readOnly, allowedTools, signal });
    },
  };
}

function asObjectInput(input: unknown, toolName: string): Record<string, unknown> {
  if (input === undefined || input === null) return Object.create(null) as Record<string, unknown>;
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `Input for ${toolName} must be a JSON object.`,
    });
  }
  // Copy own keys without recursing through potentially deep, not-yet-validated JSON.
  const root = Object.create(null) as Record<string, unknown>;
  const copies = new WeakMap<object, object>([[input, root]]);
  const pending: [object, object][] = [[input, root]];
  for (const [source, target] of pending) {
    for (const [key, value] of Object.entries(source)) {
      let copy: unknown = value;
      if (value !== null && typeof value === "object") {
        copy = copies.get(value);
        if (copy === undefined) {
          const child: object = Array.isArray(value) ? new Array(value.length) : Object.create(null);
          copies.set(value, child);
          pending.push([value, child]);
          copy = child;
        }
      }
      Object.defineProperty(target, key, { value: copy, enumerable: true, writable: true, configurable: true });
    }
  }
  return root;
}

function formatIssuePath(path: readonly PropertyKey[]): string {
  let out = "";
  for (const segment of path) {
    if (typeof segment === "number") {
      out += `[${segment}]`;
    } else {
      const key = String(segment);
      out += out.length > 0 ? `.${key}` : key;
    }
  }
  return out;
}

function valueAtPath(root: Record<string, unknown>, path: readonly PropertyKey[]): unknown {
  let current: unknown = root;
  for (const segment of path) {
    if (current === null || typeof current !== "object") return undefined;
    if (Array.isArray(current)) {
      if (typeof segment !== "number") return undefined;
      current = current[segment];
    } else {
      const key = String(segment);
      current = Object.hasOwn(current, key) ? (current as Record<string, unknown>)[key] : undefined;
    }
  }
  return current;
}

function isMissingRequiredIssue(issue: z.ZodError["issues"][number], args: Record<string, unknown>): boolean {
  if (issue.code !== "invalid_type" && issue.code !== "invalid_union" && issue.code !== "invalid_value") return false;
  const lastSegment = issue.path[issue.path.length - 1];
  return typeof lastSegment === "string" && valueAtPath(args, issue.path) === undefined;
}

function zodErrorToOvisError(error: z.ZodError, args: Record<string, unknown>, toolName: string): OvisError {
  // Top-level unknown options always report `unknown_option` ahead of missing required fields.
  const topUnknown = error.issues.find((issue) => issue.code === "unrecognized_keys" && issue.path.length === 0);
  if (topUnknown !== undefined && topUnknown.code === "unrecognized_keys") {
    const keys = topUnknown.keys.map((k) => `"${k}"`).join(", ");
    return new OvisError({
      kind: "usage",
      code: "unknown_option",
      message: `${toolName} does not allow unexpected property ${keys}.`,
    });
  }

  // Missing required fields take precedence over type/bounds issues on sibling fields.
  const missing = error.issues.find((issue) => isMissingRequiredIssue(issue, args));
  if (missing !== undefined) {
    const pathStr = formatIssuePath(missing.path);
    return new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: `${toolName} requires "${pathStr}".`,
    });
  }

  const issue = error.issues[0];
  if (issue === undefined) {
    return new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `Invalid arguments for ${toolName}.`,
    });
  }

  const pathStr = formatIssuePath(issue.path);
  const label = pathStr.length > 0 ? `"${pathStr}"` : "input";

  if (issue.code === "unrecognized_keys") {
    const firstKey = issue.keys[0] ?? "";
    const propPath = pathStr.length > 0 ? `${pathStr}.${firstKey}` : firstKey;
    return new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} does not allow unexpected property "${propPath}".`,
    });
  }

  return new OvisError({
    kind: "usage",
    code: "invalid_arguments",
    message: `${toolName} argument ${label}: ${issue.message}`,
  });
}

function validateSurfaceInput(toolName: string, schema: z.ZodType, input: unknown): Record<string, unknown> {
  const cleaned = asObjectInput(input, toolName);
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    throw zodErrorToOvisError(parsed.error, cleaned, toolName);
  }
  return parsed.data as Record<string, unknown>;
}

function decodeSurfaceFileRead(bytes: Uint8Array): { readonly encoding: "utf8" | "base64"; readonly content: string } {
  if (!bytes.includes(0)) {
    try {
      return {
        encoding: "utf8",
        // ignoreBOM keeps a leading byte-order mark in the text, so the bytes round-trip
        content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
      };
    } catch {
      // Binary or truncated/invalid UTF-8 bytes must stay base64-encoded rather than mislabelled as utf8.
    }
  }
  return {
    encoding: "base64",
    content: encodeBase64(bytes),
  };
}

/**
 * Validates and dispatches a declarative Ovis SDK tool invocation (for `ovis sdk` and `ovis mcp`).
 * Enforces `readOnly`, unknown tool names, unknown input keys, required arguments, and `machineId` scoping.
 */
export async function invokeSurface(
  client: OvisSurfaceClient,
  toolName: string,
  input: unknown = {},
  options?: InvokeSurfaceOptions,
): Promise<unknown> {
  const entry = SURFACE_BY_NAME.get(toolName);
  const schema = getSurfaceSchema(toolName);
  if (entry === undefined || schema === undefined) {
    throw new OvisError({
      kind: "not_found",
      code: "unknown_tool",
      message: `Unknown Ovis SDK tool "${toolName}".`,
      hint: "List available tools from OVIS_SDK_SURFACE.",
      details: { toolName },
    });
  }
  if (options?.readOnly === true && !isSurfaceEntryReadOnly(entry)) {
    throw new OvisError({
      kind: "forbidden",
      code: "read_only",
      message: `Tool "${toolName}" is not permitted in read-only mode.`,
      details: { toolName, access: entry.access, readOnly: false },
    });
  }

  if (options?.allowedTools !== undefined && !options.allowedTools.has(toolName)) {
    throw new OvisError({
      kind: "forbidden",
      code: "tool_filtered",
      message: `Tool "${toolName}" is disabled by server tool filter policy.`,
      details: { toolName },
    });
  }

  const args = validateSurfaceInput(toolName, schema, input);
  // Every field below has already been validated by `schema.safeParse`.
  const str = (key: string) => args[key] as string | undefined;
  const reqStr = (key: string) => args[key] as string;
  const bool = (key: string) => args[key] as boolean | undefined;
  const num = (key: string) => args[key] as number | undefined;
  const strArr = (key: string) => args[key] as string[] | undefined;
  const objArr = (key: string) => args[key] as JsonObject[] | undefined;

  const signal = options?.signal;
  const machineId = Object.hasOwn(entry.inputSchema.properties, "machineId") ? str("machineId") : undefined;
  const scopeId = machineId !== undefined && machineId !== "local" ? machineId : undefined;
  const target = scopeId !== undefined ? client.machine(scopeId) : client;
  // A read-only call goes over a read-mode agent link the host restricts; a client that cannot open one is refused,
  // never served over its ordinary operate link.
  const agentsTarget = (): AgentsApi => {
    if (options?.readOnly !== true) return target.agents;
    if (typeof client.fapLink !== "function") {
      throw new OvisError({
        kind: "unsupported",
        code: "read_link_required",
        message: "Read-only agent calls need a client that can open a read-mode agent link.",
      });
    }
    return createAgentsApi(() => client.fapLink!(scopeId, "read"));
  };

  switch (toolName) {
    // machines.*
    case "machines.exec":
      return target.exec({
        argv: args["argv"] as string[],
        cwd: reqStr("cwd"),
        timeoutSeconds: num("timeoutSeconds"),
        signal,
      });
    case "machines.list": {
      const verifySourceBoot = str("verifySourceBoot");
      if (options?.readOnly === true && verifySourceBoot !== undefined) {
        throw new OvisError({
          kind: "forbidden",
          code: "read_only",
          message: 'machines.list option "verifySourceBoot" is blocked in read-only mode.',
          details: { toolName, option: "verifySourceBoot" },
        });
      }
      return client.machines.list({
        verifySourceBoot,
        compact: bool("compact"),
        signal,
      });
    }

    case "jobs.start":
      return target.jobs.start({
        key: reqStr("key"),
        argv: args["argv"] as string[],
        cwd: reqStr("cwd"),
        signal,
      });
    case "jobs.list":
      return target.jobs.list({ signal });
    case "jobs.read":
      return target.jobs.get(reqStr("id")).result({ signal });
    case "jobs.wait":
      return target.jobs.get(reqStr("id")).wait({ waitMs: num("waitMs"), signal });
    case "jobs.cancel":
      return target.jobs.get(reqStr("id")).cancel({ signal });

    case "tasks.start":
    case "tasks.background":
    case "tasks.assign": {
      const task = {
        from: reqStr("from"),
        key: reqStr("key"),
        prompt: reqStr("prompt"),
        parentId: str("parentId"),
        signal,
      };
      const agent = reqStr("agent");
      if (toolName === "tasks.background") {
        return target.tasks.start({
          ...task,
          agent,
          backend: "fap",
          surface: reqStr("surface"),
          permission: reqStr("permission") as BackgroundTaskStart["permission"],
          label: str("label"),
          model: str("model"),
        });
      }
      if (toolName === "tasks.start") {
        return target.tasks.start({ ...task, agent: agent as TaskAgent, label: str("label") });
      }
      const borrow = args["borrow"] as "full-access" | undefined;
      return target.tasks.assign({
        ...task,
        ...(borrow !== undefined ? { borrow } : {}),
        agent: agent as TaskAgent,
        to: reqStr("to"),
        target: args["target"] as { machineId: string; paneId: string; binding: string },
      });
    }
    case "tasks.list":
      return target.tasks.list({ signal });
    case "tasks.read":
      return target.tasks.read(reqStr("id"), { signal });
    case "tasks.wait":
      return target.tasks.wait(reqStr("id"), { waitMs: num("waitMs"), signal });
    case "tasks.cancel":
    case "tasks.interrupt":
      return target.tasks.cancel(reqStr("id"), {
        by: reqStr("by"),
        ...(toolName === "tasks.interrupt" && { backend: "fap" as const }),
        signal,
      });
    case "tasks.release":
      return target.tasks.release(reqStr("id"), { by: reqStr("by"), signal });
    case "tasks.artifact":
      return target.tasks.artifact(reqStr("id"), reqStr("path"), { signal });
    case "tasks.report":
      return target.tasks.report(reqStr("id"), {
        by: reqStr("by"),
        outcome: reqStr("outcome") as TaskReport["outcome"],
        uploads: args["uploads"] as { path: string; base64: string }[] | undefined,
        summary: reqStr("summary"),
        artifacts: strArr("artifacts"),
        signal,
      });

    case "sessions.spawn":
      return target.sessions.spawn({
        workspaceId: reqStr("workspaceId"),
        agent: reqStr("agent") as TaskAgent,
        label: str("label"),
        prompt: str("prompt"),
        signal,
      });
    case "sessions.self":
      return target.sessions.self({
        terminalId: str("terminalId"),
        paneId: str("paneId"),
        cwd: reqStr("cwd"),
        physicalCwd: str("physicalCwd"),
        signal,
      });
    case "sessions.list":
      return target.sessions.list({ signal });
    case "sessions.read":
      return target.sessions.get(reqStr("paneId")).read({
        prompts: num("prompts"),
        before: str("before"),
        since: str("since"),
        from: str("from"),
        signal,
      });
    case "sessions.prompt":
      return target.sessions.get(reqStr("paneId")).prompt({ signal });
    case "sessions.answer":
      await target.sessions.get(reqStr("paneId")).answer(args["answer"] as Omit<PromptAnswer, "pane_id">, { signal });
      return { ok: true };
    case "sessions.commands":
      return target.sessions.get(reqStr("paneId")).commands({ signal });
    case "sessions.model":
      return target.sessions.get(reqStr("paneId")).model({ signal });
    case "sessions.set_model":
      return target.sessions.get(reqStr("paneId")).setModel(reqStr("model"), { binding: str("binding"), signal });
    case "sessions.set_reasoning":
      return target.sessions.get(reqStr("paneId")).setReasoning(reqStr("effort"), { binding: str("binding"), signal });
    case "sessions.send":
      return target.sessions.get(reqStr("paneId")).send(reqStr("message"), {
        signal,
        target: args["target"] as { machineId: string; paneId: string; binding: string } | undefined,
      });
    case "sessions.delegate":
      return target.sessions.delegate({
        from: reqStr("from"),
        to: reqStr("to"),
        message: reqStr("message"),
        key: reqStr("key"),
        target: args["target"] as { machineId: string; paneId: string; binding: string } | undefined,
        signal,
      });
    case "sessions.delegations":
      return target.sessions.delegations({
        paneId: str("paneId"),
        id: str("id"),
        since: num("since"),
        waitMs: num("waitMs"),
        signal,
      });
    case "sessions.cancel_delegation":
      return target.sessions.cancelDelegation(reqStr("id"), {
        by: reqStr("by"),
        takeBack: bool("takeBack"),
        signal,
      });
    case "sessions.history":
    case "sessions.resume": {
      const source = {
        workspaceId: reqStr("workspaceId"),
        agent: reqStr("agent") as SessionHistoryAgent,
        paneId: str("paneId"),
        signal,
      };
      if (toolName === "sessions.history") return target.sessions.history(source);
      return target.sessions.resume({
        ...source,
        sessionId: reqStr("sessionId"),
        storeKey: str("storeKey"),
      });
    }

    // agents.*
    case "agents.harnesses":
      return agentsTarget().harnesses({
        account: bool("account"),
        harness: str("harness"),
        refresh: bool("refresh"),
        signal,
      });
    case "agents.models":
      return agentsTarget().models({
        harness: reqStr("harness"),
        refresh: bool("refresh"),
        signal,
      });
    case "agents.list":
      return agentsTarget().list({
        all_scope: bool("all_scope"),
        state: strArr("state") as ThreadState[] | undefined,
        signal,
      });
    case "agents.create": {
      const created = await target.agents.create({
        harness: str("harness"),
        prompt: str("prompt"),
        content: objArr("content"),
        name: str("name"),
        alias: str("alias"),
        cwd: str("cwd"),
        model: str("model"),
        idempotency_key: str("idempotency_key"),
        fork_from: str("fork_from"),
        surface: str("surface"),
        reasoning: str("reasoning") as ReasoningLevel | undefined,
        permission_preset: str("permission_preset") as PermissionPreset | undefined,
        skills: strArr("skills"),
        add_dirs: strArr("add_dirs"),
        extra_args: strArr("extra_args"),
        handover: args["handover"] as Json | undefined,
        memory: args["memory"] as Json | undefined,
        parent: args["parent"] as Json | undefined,
        origin: args["origin"] as JsonObject | undefined,
        json_schema: args["json_schema"] as JsonObject | undefined,
        writes: strArr("writes"),
        checks: objArr("checks"),
        requests: args["requests"] as Json | undefined,
        config: args["config"] as JsonObject | undefined,
        session: str("session"),
        client: args["client"] as JsonObject | undefined,
        mcp_servers: objArr("mcp_servers"),
        system_prompt: args["system_prompt"] as Json | undefined,
        sender: str("sender"),
        signal,
      });
      return { threadId: created.thread.id, result: created.result };
    }
    case "agents.read":
      return agentsTarget().get(reqStr("threadId")).read({
        all_scope: bool("all_scope"),
        cursor: str("cursor"),
        max_bytes: num("max_bytes"),
        wait_ms: num("wait_ms"),
        limit: num("limit"),
        view: str("view") as ThreadReadView | undefined,
        signal,
      });
    case "agents.send":
      return target.agents.get(reqStr("threadId")).send({
        all_scope: bool("all_scope"),
        message: str("message"),
        content: objArr("content"),
        delivery: str("delivery") as ThreadSendDelivery | undefined,
        expected_turn_id: str("expected_turn_id"),
        summary: str("summary"),
        sender: str("sender"),
        idempotency_key: str("idempotency_key"),
        mcp_values: objArr("mcp_values"),
        signal,
      });
    case "agents.interrupt":
      return target.agents.get(reqStr("threadId")).interrupt({
        all_scope: bool("all_scope"),
        turn_id: str("turn_id"),
        signal,
      });
    case "agents.retract":
      return target.agents.get(reqStr("threadId")).retract({
        turn_id: reqStr("turn_id"),
        all_scope: bool("all_scope"),
        idempotency_key: str("idempotency_key"),
        signal,
      });
    case "agents.set_model":
      return target.agents.get(reqStr("threadId")).setModel(reqStr("model"), {
        provider: str("provider"),
        all_scope: bool("all_scope"),
        idempotency_key: str("idempotency_key"),
        signal,
      });
    case "agents.set_reasoning":
      return target.agents.get(reqStr("threadId")).setReasoning(reqStr("level"), {
        scope: str("scope") as ReasoningScope | undefined,
        all_scope: bool("all_scope"),
        idempotency_key: str("idempotency_key"),
        signal,
      });
    case "agents.config_get":
      return target.agents.get(reqStr("threadId")).getConfig({
        all_scope: bool("all_scope"),
        signal,
      });
    case "agents.config_set":
      return target.agents.get(reqStr("threadId")).setConfig(
        reqStr("config_id"),
        args["value"] as ThreadConfigValue,
        {
          all_scope: bool("all_scope"),
          signal,
        },
      );
    case "agents.rename":
      return target.agents.get(reqStr("threadId")).rename({
        name: str("name"),
        alias: str("alias"),
        all_scope: bool("all_scope"),
        idempotency_key: str("idempotency_key"),
        signal,
      });
    case "agents.close":
      return target.agents.get(reqStr("threadId")).close({
        all_scope: bool("all_scope"),
        force: bool("force"),
        graceful: bool("graceful"),
        wait_ms: num("wait_ms"),
        signal,
      });
    case "agents.answer_request":
      return target.agents.get(reqStr("threadId")).answerRequest(
        reqStr("requestId"),
        args["answer"] as Json | undefined,
        {
          all_scope: bool("all_scope"),
          option_id: str("option_id"),
          comment: str("comment"),
          digest: str("digest"),
          signal,
        },
      );
    case "agents.cancel_entity":
      return target.agents.get(reqStr("threadId")).cancelEntity(
        reqStr("entityId"),
        reqStr("entity") as CancelEntityKind,
        {
          all_scope: bool("all_scope"),
          signal,
        },
      );
    case "agents.sessions":
      return target.agents.sessions({
        harness: reqStr("harness"),
        cwd: str("cwd"),
        cursor: str("cursor"),
        surface: str("surface"),
        signal,
      });

    // terminals.*
    case "terminals.list":
      return target.terminals.list({ passive: true, signal });
    case "terminals.read":
      return target.terminals.get(reqStr("paneId")).read({
        source: str("source") as ReadSource | undefined,
        format: str("format") as ReadFormat | undefined,
        lines: num("lines"),
        signal,
      });
    case "terminals.send":
      return target.terminals.get(reqStr("paneId")).send(reqStr("text"), {
        expect: str("expect"),
        key: str("key"),
        delivery: str("delivery") as TerminalDelivery | undefined,
        force: bool("force"),
        signal,
      });
    case "terminals.keys":
      return target.terminals.get(reqStr("paneId")).keys(args["keys"] as string[], { signal });
    case "terminals.interrupt":
      return target.terminals.get(reqStr("paneId")).interrupt({ signal });
    case "terminals.resize":
      return target.terminals.get(reqStr("paneId")).resize(reqStr("direction") as PaneDirection, {
        amount: num("amount"),
        signal,
      });
    case "terminals.rename":
      return target.terminals.get(reqStr("paneId")).rename(reqStr("label"), { signal });
    case "terminals.close":
      return target.terminals.get(reqStr("paneId")).close({ signal });

    // workspaces.*
    case "workspaces.list":
      return target.workspaces.list({ passive: true, signal });
    case "workspaces.create":
      return target.workspaces.create({
        cwd: str("cwd"),
        label: str("label"),
        agent: args["agent"] as WorkspaceAgentLaunch | undefined,
        first_message: str("first_message"),
        first_message_connection: str("first_message_connection"),
        env: args["env"] as Record<string, string> | undefined,
        signal,
      });
    case "workspaces.rename":
      return target.workspaces.rename(reqStr("workspaceId"), reqStr("label"), { signal });
    case "workspaces.close":
      return target.workspaces.close(reqStr("workspaceId"), {
        closeGroup: bool("closeGroup"),
        signal,
      });
    case "workspaces.create_tab":
      return target.workspaces.createTab(reqStr("workspaceId"), {
        cwd: str("cwd"),
        label: str("label"),
        agent: args["agent"] as WorkspaceAgentLaunch | undefined,
        first_message: str("first_message"),
        first_message_connection: str("first_message_connection"),
        env: args["env"] as Record<string, string> | undefined,
        signal,
      });
    case "workspaces.split":
      return target.workspaces.split(reqStr("paneId"), reqStr("direction") as SplitPaneDirection, {
        focus: bool("focus"),
        signal,
      });
    case "workspaces.worktrees_list":
      return target.workspaces.worktrees.list(reqStr("workspaceId"), { signal });
    case "workspaces.worktrees_create":
      return target.workspaces.worktrees.create({
        workspaceId: reqStr("workspaceId"),
        branch: reqStr("branch"),
        base: str("base"),
        label: str("label"),
        path: str("path"),
        agent: args["agent"] as WorkspaceAgentLaunch | undefined,
        signal,
      });
    case "workspaces.worktrees_remove":
      return target.workspaces.worktrees.remove(reqStr("workspaceId"), {
        force: bool("force"),
        expectedCheckout: str("expectedCheckout"),
        expectedGitId: str("expectedGitId"),
        signal,
      });

    // browser.*
    case "browser.list":
      return target.browser.list({ signal });
    case "browser.open":
      return target.browser.open(reqStr("paneId"), reqStr("url"), {
        place: args["place"] as BrowserPlace | undefined,
        signal,
      });
    case "browser.close":
      return { panel: await target.browser.close(reqStr("panelId"), { tabId: str("tabId"), signal }) };
    case "browser.control": {
      const { control, driver } = await target.browser.control(reqStr("panelId"), reqStr("paneId"), {
        fresh: bool("fresh"),
        signal,
      });
      // the key once, as controlKey: the DevTools Protocol's address names the header it goes in
      return {
        control,
        controlKey: driver.key,
        ...(driver.cdp === null ? {} : { cdp: { url: driver.cdp.url, header: KEY_HEADER } }),
      };
    }
    case "browser.state":
      return target.browser.controlState(reqStr("panelId"), { signal });
    case "browser.navigate":
    case "browser.read":
    case "browser.click":
    case "browser.type":
    case "browser.press":
    case "browser.scroll":
    case "browser.screenshot":
    case "browser.end": {
      const driver = target.browser.driver(reqStr("panelId"), reqStr("controlKey"));
      switch (toolName) {
        case "browser.navigate": return driver.navigate(reqStr("url"), { signal });
        case "browser.read": return driver.read({ selector: str("selector"), signal });
        case "browser.click": {
          const selector = str("selector");
          const x = num("x");
          const y = num("y");
          if ((selector === undefined) === (x === undefined || y === undefined)) {
            throw new OvisError({ kind: "usage", code: "invalid_arguments", message: `${toolName} takes either selector or both x and y.` });
          }
          return driver.click(selector ?? { x: x!, y: y! }, { signal });
        }
        case "browser.type": return driver.type(reqStr("text"), { selector: str("selector"), submit: bool("submit"), signal });
        case "browser.press": return driver.press(reqStr("key"), { signal });
        case "browser.scroll": return driver.scroll(args["dy"] as number, { dx: num("dx"), signal });
        case "browser.screenshot": return driver.screenshot({ signal });
        case "browser.end":
          await driver.end({ signal });
          return { ended: true };
      }
    }

    // files.*
    case "files.stat":
      return target.files.stat({
        path: reqStr("path"),
        paneId: str("paneId"),
        signal,
      });
    case "files.read": {
      const result = await target.files.read({
        path: reqStr("path"),
        paneId: str("paneId"),
        maxBytes: num("maxBytes"),
        signal,
      });
      const decoded = decodeSurfaceFileRead(result.bytes);
      return {
        path: result.path,
        contentType: result.contentType,
        size: result.size,
        encoding: decoded.encoding,
        content: decoded.content,
      };
    }
    case "files.text":
      return target.files.text({
        paneId: reqStr("paneId"),
        path: reqStr("path"),
        signal,
      });
    case "files.search_conversation":
      return target.files.searchConversation({
        paneId: reqStr("paneId"),
        query: reqStr("query"),
        before: str("before"),
        historyId: str("historyId"),
        signal,
      });
    case "files.upload_image":
      return target.files.uploadImage({
        paneId: reqStr("paneId"),
        contentType: reqStr("contentType"),
        dataBase64: reqStr("dataBase64"),
        name: str("name"),
        signal,
      });

    // usage.*
    case "usage.quotas":
      return target.usage.quotas({
        refresh: bool("refresh"),
        providers: strArr("providers") as UsageProviderId[] | undefined,
        signal,
      });
    case "usage.accounts":
      return target.usage.accounts({
        refresh: bool("refresh"),
        providers: strArr("providers") as UsageProviderId[] | undefined,
        signal,
      });

    default:
      throw new OvisError({
        kind: "internal",
        code: "unhandled_tool",
        message: `Tool "${toolName}" is registered in OVIS_SDK_SURFACE but has no dispatcher handler.`,
      });
  }
}

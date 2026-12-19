import type { BrowserApi, BrowserPlace } from "./browser.ts";
import type { Json, JsonObject } from "../fap-link/link.ts";
import type { PaneDirection, SplitPaneDirection } from "../protocol/pane-layout.ts";
import { KEY_HEADER } from "../protocol/browser-control.ts";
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
import { OvisError, assertKnownKeys } from "./errors.ts";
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

function ownValue(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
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
  const clean = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(input as Record<string, unknown>)) {
    Object.defineProperty(clean, key, {
      value: (input as Record<string, unknown>)[key],
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return clean;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateAgainstSchema(
  value: unknown,
  schema: Readonly<Record<string, unknown>>,
  path: string,
  toolName: string,
): void {
  const label = path.length > 0 ? `"${path}"` : "input";

  const anyOf = Object.hasOwn(schema, "anyOf") ? schema["anyOf"] : undefined;
  if (Array.isArray(anyOf) && anyOf.length > 0) {
    for (const branch of anyOf) {
      if (!isPlainRecord(branch)) continue;
      try {
        validateAgainstSchema(value, branch, path, toolName);
        return;
      } catch {
        // try next branch
      }
    }
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} argument ${label} does not match any allowed schema.`,
    });
  }

  const schemaType = Object.hasOwn(schema, "type") ? schema["type"] : undefined;
  if (typeof schemaType === "string") {
    switch (schemaType) {
      case "string":
        if (typeof value !== "string") {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be a string.`,
          });
        }
        if (typeof schema["minLength"] === "number" && value.length < schema["minLength"]) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to have length >= ${schema["minLength"]}.`,
          });
        }
        if (typeof schema["maxLength"] === "number" && value.length > schema["maxLength"]) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to have length <= ${schema["maxLength"]}.`,
          });
        }
        break;
      case "boolean":
        if (typeof value !== "boolean") {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be a boolean.`,
          });
        }
        break;
      case "null":
        if (value !== null) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be null.`,
          });
        }
        break;
      case "integer":
      case "number": {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be a ${schemaType === "integer" ? "finite integer" : "finite number"}.`,
          });
        }
        if (schemaType === "integer" && !Number.isInteger(value)) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be an integer.`,
          });
        }
        if (typeof schema["minimum"] === "number" && value < schema["minimum"]) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be >= ${schema["minimum"]}.`,
          });
        }
        if (typeof schema["maximum"] === "number" && value > schema["maximum"]) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be <= ${schema["maximum"]}.`,
          });
        }
        if (typeof schema["exclusiveMinimum"] === "number" && value <= schema["exclusiveMinimum"]) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be > ${schema["exclusiveMinimum"]}.`,
          });
        }
        if (typeof schema["exclusiveMaximum"] === "number" && value >= schema["exclusiveMaximum"]) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be < ${schema["exclusiveMaximum"]}.`,
          });
        }
        break;
      }
      case "array": {
        if (!Array.isArray(value)) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be an array.`,
          });
        }
        const itemSchema = Object.hasOwn(schema, "items") ? schema["items"] : undefined;
        if (isPlainRecord(itemSchema)) {
          for (let i = 0; i < value.length; i += 1) {
            validateAgainstSchema(value[i], itemSchema, `${path}[${i}]`, toolName);
          }
        }
        break;
      }
      case "object": {
        if (!isPlainRecord(value)) {
          throw new OvisError({
            kind: "usage",
            code: "invalid_arguments",
            message: `${toolName} expects ${label} to be an object.`,
          });
        }
        const props = Object.hasOwn(schema, "properties") && isPlainRecord(schema["properties"])
          ? (schema["properties"] as Record<string, unknown>)
          : undefined;
        const required = Object.hasOwn(schema, "required") && Array.isArray(schema["required"])
          ? (schema["required"] as unknown[])
          : undefined;
        if (required !== undefined) {
          for (const reqKey of required) {
            if (typeof reqKey !== "string") continue;
            if (!Object.hasOwn(value, reqKey) || value[reqKey] === undefined) {
              const reqPath = path.length > 0 ? `${path}.${reqKey}` : reqKey;
              throw new OvisError({
                kind: "usage",
                code: "missing_argument",
                message: `${toolName} requires "${reqPath}".`,
              });
            }
          }
        }
        const additional = Object.hasOwn(schema, "additionalProperties") ? schema["additionalProperties"] : undefined;
        for (const key of Object.keys(value)) {
          const propVal = value[key];
          if (propVal === undefined) continue;
          const propPath = path.length > 0 ? `${path}.${key}` : key;
          if (props !== undefined && Object.hasOwn(props, key)) {
            const propSchema = props[key];
            if (isPlainRecord(propSchema)) {
              validateAgainstSchema(propVal, propSchema, propPath, toolName);
            }
          } else if (additional === false) {
            throw new OvisError({
              kind: "usage",
              code: path.length === 0 ? "unknown_option" : "invalid_arguments",
              message: `${toolName} does not allow unexpected property "${propPath}".`,
            });
          } else if (isPlainRecord(additional)) {
            validateAgainstSchema(propVal, additional, propPath, toolName);
          }
        }
        break;
      }
    }
  }

  const allowedEnum = Object.hasOwn(schema, "enum") ? schema["enum"] : undefined;
  if (Array.isArray(allowedEnum) && !allowedEnum.includes(value)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects ${label} to be one of: ${allowedEnum.map((v) => JSON.stringify(v)).join(", ")}.`,
    });
  }
}

function readString(obj: Record<string, unknown>, key: string, toolName: string, required: true): string;
function readString(obj: Record<string, unknown>, key: string, toolName: string, required?: false): string | undefined;
function readString(obj: Record<string, unknown>, key: string, toolName: string, required = false): string | undefined {
  const value = ownValue(obj, key);
  if (value === undefined) {
    if (required) {
      throw new OvisError({
        kind: "usage",
        code: "missing_argument",
        message: `${toolName} requires "${key}" (string).`,
      });
    }
    return undefined;
  }
  if (typeof value !== "string") {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be a string.`,
    });
  }
  return value;
}

function readBoolean(obj: Record<string, unknown>, key: string, toolName: string): boolean | undefined {
  const value = ownValue(obj, key);
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be a boolean.`,
    });
  }
  return value;
}

function readNumber(obj: Record<string, unknown>, key: string, toolName: string): number | undefined {
  const value = ownValue(obj, key);
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be a finite number.`,
    });
  }
  return value;
}

function readStringArray(obj: Record<string, unknown>, key: string, toolName: string, required: true): string[];
function readStringArray(obj: Record<string, unknown>, key: string, toolName: string, required?: false): string[] | undefined;
function readStringArray(obj: Record<string, unknown>, key: string, toolName: string, required = false): string[] | undefined {
  const value = ownValue(obj, key);
  if (value === undefined) {
    if (required) {
      throw new OvisError({
        kind: "usage",
        code: "missing_argument",
        message: `${toolName} requires "${key}" (string[]).`,
      });
    }
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be an array of strings.`,
    });
  }
  return value as string[];
}

function readObject(obj: Record<string, unknown>, key: string, toolName: string, required: true): Record<string, unknown>;
function readObject(obj: Record<string, unknown>, key: string, toolName: string, required?: false): Record<string, unknown> | undefined;
function readObject(obj: Record<string, unknown>, key: string, toolName: string, required = false): Record<string, unknown> | undefined {
  const value = ownValue(obj, key);
  if (value === undefined) {
    if (required) {
      throw new OvisError({
        kind: "usage",
        code: "missing_argument",
        message: `${toolName} requires "${key}" (object).`,
      });
    }
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be an object.`,
    });
  }
  return value as Record<string, unknown>;
}

function readObjectArray(obj: Record<string, unknown>, key: string, toolName: string): JsonObject[] | undefined {
  const value = ownValue(obj, key);
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== "object" || item === null || Array.isArray(item))) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be an array of objects.`,
    });
  }
  return value as JsonObject[];
}

function readConfigValue(obj: Record<string, unknown>, key: string, toolName: string): ThreadConfigValue {
  if (!Object.hasOwn(obj, key) || obj[key] === undefined) {
    throw new OvisError({
      kind: "usage",
      code: "missing_argument",
      message: `${toolName} requires "${key}" (string, boolean, or null).`,
    });
  }
  const value = obj[key];
  if (typeof value !== "string" && typeof value !== "boolean" && value !== null) {
    throw new OvisError({
      kind: "usage",
      code: "invalid_arguments",
      message: `${toolName} expects "${key}" to be a string, boolean, or null.`,
    });
  }
  return value;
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
  if (entry === undefined) {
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

  const args = asObjectInput(input, toolName);
  assertKnownKeys(args, Object.keys(entry.inputSchema.properties), toolName);
  validateAgainstSchema(args, entry.inputSchema as unknown as Record<string, unknown>, "", toolName);

  const signal = options?.signal;
  const machineId = Object.hasOwn(entry.inputSchema.properties, "machineId")
    ? readString(args, "machineId", toolName)
    : undefined;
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
        argv: readStringArray(args, "argv", toolName, true), cwd: readString(args, "cwd", toolName, true),
        timeoutSeconds: readNumber(args, "timeoutSeconds", toolName), signal,
      });
    case "machines.list": {
      const verifySourceBoot = readString(args, "verifySourceBoot", toolName);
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
        compact: readBoolean(args, "compact", toolName),
        signal,
      });
    }

    case "jobs.start":
      return target.jobs.start({ key: readString(args, "key", toolName, true), argv: readStringArray(args, "argv", toolName, true),
        cwd: readString(args, "cwd", toolName, true), signal });
    case "jobs.list":
      return target.jobs.list({ signal });
    case "jobs.read":
      return target.jobs.get(readString(args, "id", toolName, true)).result({ signal });
    case "jobs.wait":
      return target.jobs.get(readString(args, "id", toolName, true)).wait({ waitMs: readNumber(args, "waitMs", toolName), signal });
    case "jobs.cancel":
      return target.jobs.get(readString(args, "id", toolName, true)).cancel({ signal });

    case "tasks.start":
    case "tasks.background":
    case "tasks.assign": {
      const task = {
        from: readString(args, "from", toolName, true), key: readString(args, "key", toolName, true),
        prompt: readString(args, "prompt", toolName, true), parentId: readString(args, "parentId", toolName), signal,
      };
      const agent = readString(args, "agent", toolName, true);
      if (toolName === "tasks.background") return target.tasks.start({
        ...task, agent, backend: "fap", surface: readString(args, "surface", toolName, true),
        permission: readString(args, "permission", toolName, true) as BackgroundTaskStart["permission"],
        label: readString(args, "label", toolName), model: readString(args, "model", toolName),
      });
      if (toolName === "tasks.start") return target.tasks.start({ ...task, agent: agent as TaskAgent, label: readString(args, "label", toolName) });
      const expected = readObject(args, "target", toolName, true);
      const borrow = readString(args, "borrow", toolName);
      if (borrow !== undefined && borrow !== "full-access") throw new OvisError({ kind: "usage", code: "invalid_task", message: "Choose full-access only for an explicitly selected terminal." });
      return target.tasks.assign({ ...task, ...(borrow && { borrow }), agent: agent as TaskAgent, to: readString(args, "to", toolName, true), target: {
        machineId: readString(expected, "machineId", toolName, true),
        paneId: readString(expected, "paneId", toolName, true),
        binding: readString(expected, "binding", toolName, true),
      } });
    }
    case "tasks.list":
      return target.tasks.list({ signal });
    case "tasks.read":
      return target.tasks.read(readString(args, "id", toolName, true), { signal });
    case "tasks.wait":
      return target.tasks.wait(readString(args, "id", toolName, true), { waitMs: readNumber(args, "waitMs", toolName), signal });
    case "tasks.cancel":
    case "tasks.interrupt":
      return target.tasks.cancel(readString(args, "id", toolName, true), {
        by: readString(args, "by", toolName, true), ...(toolName === "tasks.interrupt" && { backend: "fap" as const }), signal,
      });
    case "tasks.release":
      return target.tasks.release(readString(args, "id", toolName, true), { by: readString(args, "by", toolName, true), signal });
    case "tasks.artifact":
      return target.tasks.artifact(readString(args, "id", toolName, true), readString(args, "path", toolName, true), { signal });
    case "tasks.report":
      return target.tasks.report(readString(args, "id", toolName, true), {
        by: readString(args, "by", toolName, true), outcome: readString(args, "outcome", toolName, true) as TaskReport["outcome"],
        uploads: readObjectArray(args, "uploads", toolName)?.map(file => ({
          path: readString(file, "path", toolName, true), base64: file["base64"] as string,
        })),
        summary: readString(args, "summary", toolName, true), artifacts: readStringArray(args, "artifacts", toolName), signal,
      });

    case "sessions.spawn":
      return target.sessions.spawn({
        workspaceId: readString(args, "workspaceId", toolName, true), agent: readString(args, "agent", toolName, true) as TaskAgent,
        label: readString(args, "label", toolName), prompt: readString(args, "prompt", toolName), signal,
      });
    case "sessions.self":
      return target.sessions.self({
        terminalId: readString(args, "terminalId", toolName), paneId: readString(args, "paneId", toolName),
        cwd: readString(args, "cwd", toolName, true), physicalCwd: readString(args, "physicalCwd", toolName), signal,
      });
    case "sessions.list":
      return target.sessions.list({ signal });
    case "sessions.read":
      return target.sessions.get(readString(args, "paneId", toolName, true)).read({
        prompts: readNumber(args, "prompts", toolName),
        before: readString(args, "before", toolName),
        since: readString(args, "since", toolName),
        from: readString(args, "from", toolName),
        signal,
      });
    case "sessions.prompt":
      return target.sessions.get(readString(args, "paneId", toolName, true)).prompt({ signal });
    case "sessions.answer": {
      const answer = asObjectInput(args["answer"], toolName);
      await target.sessions.get(readString(args, "paneId", toolName, true))
        .answer({ ...answer, prompt_id: readString(answer, "prompt_id", toolName, true) }, { signal });
      return { ok: true };
    }
    case "sessions.commands":
      return target.sessions.get(readString(args, "paneId", toolName, true)).commands({ signal });
    case "sessions.model":
      return target.sessions.get(readString(args, "paneId", toolName, true)).model({ signal });
    case "sessions.set_model":
      return target.sessions.get(readString(args, "paneId", toolName, true))
        .setModel(readString(args, "model", toolName, true), { binding: readString(args, "binding", toolName), signal });
    case "sessions.set_reasoning":
      return target.sessions.get(readString(args, "paneId", toolName, true))
        .setReasoning(readString(args, "effort", toolName, true), { binding: readString(args, "binding", toolName), signal });
    case "sessions.send": {
      const expected = readObject(args, "target", toolName);
      return target.sessions.get(readString(args, "paneId", toolName, true)).send(readString(args, "message", toolName, true), {
        signal,
        target: expected && {
          machineId: readString(expected, "machineId", toolName, true),
          paneId: readString(expected, "paneId", toolName, true),
          binding: readString(expected, "binding", toolName, true),
        },
      });
    }
    case "sessions.delegate": {
      const expected = readObject(args, "target", toolName);
      return target.sessions.delegate({
        from: readString(args, "from", toolName, true),
        to: readString(args, "to", toolName, true),
        message: readString(args, "message", toolName, true),
        key: readString(args, "key", toolName, true),
        target: expected && {
          machineId: readString(expected, "machineId", toolName, true),
          paneId: readString(expected, "paneId", toolName, true),
          binding: readString(expected, "binding", toolName, true),
        },
        signal,
      });
    }
    case "sessions.delegations":
      return target.sessions.delegations({
        paneId: readString(args, "paneId", toolName),
        id: readString(args, "id", toolName),
        since: readNumber(args, "since", toolName),
        waitMs: readNumber(args, "waitMs", toolName),
        signal,
      });
    case "sessions.cancel_delegation":
      return target.sessions.cancelDelegation(readString(args, "id", toolName, true), {
        by: readString(args, "by", toolName, true),
        takeBack: readBoolean(args, "takeBack", toolName),
        signal,
      });
    case "sessions.history":
    case "sessions.resume": {
      const source = {
        workspaceId: readString(args, "workspaceId", toolName, true),
        agent: readString(args, "agent", toolName, true) as SessionHistoryAgent,
        paneId: readString(args, "paneId", toolName),
        signal,
      };
      if (toolName === "sessions.history") return target.sessions.history(source);
      return target.sessions.resume({
        ...source,
        sessionId: readString(args, "sessionId", toolName, true),
        storeKey: readString(args, "storeKey", toolName),
      });
    }

    // agents.*
    case "agents.harnesses":
      return agentsTarget().harnesses({
        account: readBoolean(args, "account", toolName),
        harness: readString(args, "harness", toolName),
        refresh: readBoolean(args, "refresh", toolName),
        signal,
      });
    case "agents.models":
      return agentsTarget().models({
        harness: readString(args, "harness", toolName, true),
        refresh: readBoolean(args, "refresh", toolName),
        signal,
      });
    case "agents.list":
      return agentsTarget().list({
        all_scope: readBoolean(args, "all_scope", toolName),
        state: readStringArray(args, "state", toolName) as ThreadState[] | undefined,
        signal,
      });
    case "agents.create": {
      const created = await target.agents.create({
        harness: readString(args, "harness", toolName),
        prompt: readString(args, "prompt", toolName),
        content: readObjectArray(args, "content", toolName),
        name: readString(args, "name", toolName),
        alias: readString(args, "alias", toolName),
        cwd: readString(args, "cwd", toolName),
        model: readString(args, "model", toolName),
        idempotency_key: readString(args, "idempotency_key", toolName),
        fork_from: readString(args, "fork_from", toolName),
        surface: readString(args, "surface", toolName),
        reasoning: readString(args, "reasoning", toolName) as ReasoningLevel | undefined,
        permission_preset: readString(args, "permission_preset", toolName) as PermissionPreset | undefined,
        skills: readStringArray(args, "skills", toolName),
        add_dirs: readStringArray(args, "add_dirs", toolName),
        extra_args: readStringArray(args, "extra_args", toolName),
        handover: ownValue(args, "handover") as Json | undefined,
        memory: ownValue(args, "memory") as Json | undefined,
        parent: ownValue(args, "parent") as Json | undefined,
        origin: readObject(args, "origin", toolName) as JsonObject | undefined,
        json_schema: readObject(args, "json_schema", toolName) as JsonObject | undefined,
        writes: readStringArray(args, "writes", toolName),
        checks: readObjectArray(args, "checks", toolName),
        requests: ownValue(args, "requests") as Json | undefined,
        config: readObject(args, "config", toolName) as JsonObject | undefined,
        session: readString(args, "session", toolName),
        client: readObject(args, "client", toolName) as JsonObject | undefined,
        mcp_servers: readObjectArray(args, "mcp_servers", toolName),
        system_prompt: ownValue(args, "system_prompt") as Json | undefined,
        sender: readString(args, "sender", toolName),
        signal,
      });
      return { threadId: created.thread.id, result: created.result };
    }
    case "agents.read":
      return agentsTarget().get(readString(args, "threadId", toolName, true)).read({
        all_scope: readBoolean(args, "all_scope", toolName),
        cursor: readString(args, "cursor", toolName),
        max_bytes: readNumber(args, "max_bytes", toolName),
        wait_ms: readNumber(args, "wait_ms", toolName),
        limit: readNumber(args, "limit", toolName),
        view: readString(args, "view", toolName) as ThreadReadView | undefined,
        signal,
      });
    case "agents.send":
      return target.agents.get(readString(args, "threadId", toolName, true)).send({
        all_scope: readBoolean(args, "all_scope", toolName),
        message: readString(args, "message", toolName),
        content: readObjectArray(args, "content", toolName),
        delivery: readString(args, "delivery", toolName) as ThreadSendDelivery | undefined,
        expected_turn_id: readString(args, "expected_turn_id", toolName),
        summary: readString(args, "summary", toolName),
        sender: readString(args, "sender", toolName),
        idempotency_key: readString(args, "idempotency_key", toolName),
        mcp_values: readObjectArray(args, "mcp_values", toolName),
        signal,
      });
    case "agents.interrupt":
      return target.agents.get(readString(args, "threadId", toolName, true)).interrupt({
        all_scope: readBoolean(args, "all_scope", toolName),
        turn_id: readString(args, "turn_id", toolName),
        signal,
      });
    case "agents.retract":
      return target.agents.get(readString(args, "threadId", toolName, true)).retract({
        turn_id: readString(args, "turn_id", toolName, true),
        all_scope: readBoolean(args, "all_scope", toolName),
        idempotency_key: readString(args, "idempotency_key", toolName),
        signal,
      });
    case "agents.set_model":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .setModel(readString(args, "model", toolName, true), {
          provider: readString(args, "provider", toolName),
          all_scope: readBoolean(args, "all_scope", toolName),
          idempotency_key: readString(args, "idempotency_key", toolName),
          signal,
        });
    case "agents.set_reasoning":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .setReasoning(readString(args, "level", toolName, true), {
          scope: readString(args, "scope", toolName) as ReasoningScope | undefined,
          all_scope: readBoolean(args, "all_scope", toolName),
          idempotency_key: readString(args, "idempotency_key", toolName),
          signal,
        });
    case "agents.config_get":
      return target.agents.get(readString(args, "threadId", toolName, true)).getConfig({
        all_scope: readBoolean(args, "all_scope", toolName),
        signal,
      });
    case "agents.config_set":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .setConfig(
          readString(args, "config_id", toolName, true),
          readConfigValue(args, "value", toolName),
          {
            all_scope: readBoolean(args, "all_scope", toolName),
            signal,
          },
        );
    case "agents.rename":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .rename({
          name: readString(args, "name", toolName),
          alias: readString(args, "alias", toolName),
          all_scope: readBoolean(args, "all_scope", toolName),
          idempotency_key: readString(args, "idempotency_key", toolName),
          signal,
        });
    case "agents.close":
      return target.agents.get(readString(args, "threadId", toolName, true)).close({
        all_scope: readBoolean(args, "all_scope", toolName),
        force: readBoolean(args, "force", toolName),
        graceful: readBoolean(args, "graceful", toolName),
        wait_ms: readNumber(args, "wait_ms", toolName),
        signal,
      });
    case "agents.answer_request":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .answerRequest(
          readString(args, "requestId", toolName, true),
          Object.hasOwn(args, "answer") ? (args["answer"] as Json) : undefined,
          {
            all_scope: readBoolean(args, "all_scope", toolName),
            option_id: readString(args, "option_id", toolName),
            comment: readString(args, "comment", toolName),
            digest: readString(args, "digest", toolName),
            signal,
          },
        );
    case "agents.cancel_entity":
      return target.agents
        .get(readString(args, "threadId", toolName, true))
        .cancelEntity(
          readString(args, "entityId", toolName, true),
          readString(args, "entity", toolName, true) as CancelEntityKind,
          {
            all_scope: readBoolean(args, "all_scope", toolName),
            signal,
          },
        );
    case "agents.sessions":
      return target.agents.sessions({
        harness: readString(args, "harness", toolName, true),
        cwd: readString(args, "cwd", toolName),
        cursor: readString(args, "cursor", toolName),
        surface: readString(args, "surface", toolName),
        signal,
      });

    // terminals.*
    case "terminals.list":
      return target.terminals.list({ passive: true, signal });
    case "terminals.read":
      return target.terminals.get(readString(args, "paneId", toolName, true)).read({
        source: readString(args, "source", toolName) as ReadSource | undefined,
        format: readString(args, "format", toolName) as ReadFormat | undefined,
        lines: readNumber(args, "lines", toolName),
        signal,
      });
    case "terminals.send":
      return target.terminals
        .get(readString(args, "paneId", toolName, true))
        .send(readString(args, "text", toolName, true), {
          expect: readString(args, "expect", toolName),
          key: readString(args, "key", toolName),
          delivery: readString(args, "delivery", toolName) as TerminalDelivery | undefined,
          force: readBoolean(args, "force", toolName),
          signal,
        });
    case "terminals.keys":
      return target.terminals
        .get(readString(args, "paneId", toolName, true))
        .keys(readStringArray(args, "keys", toolName, true), { signal });
    case "terminals.interrupt":
      return target.terminals.get(readString(args, "paneId", toolName, true)).interrupt({ signal });
    case "terminals.resize":
      return target.terminals
        .get(readString(args, "paneId", toolName, true))
        .resize(readString(args, "direction", toolName, true) as PaneDirection, {
          amount: readNumber(args, "amount", toolName),
          signal,
        });
    case "terminals.rename":
      return target.terminals
        .get(readString(args, "paneId", toolName, true))
        .rename(readString(args, "label", toolName, true), { signal });
    case "terminals.close":
      return target.terminals.get(readString(args, "paneId", toolName, true)).close({ signal });

    // workspaces.*
    case "workspaces.list":
      return target.workspaces.list({ passive: true, signal });
    case "workspaces.create":
      return target.workspaces.create({
        cwd: readString(args, "cwd", toolName),
        label: readString(args, "label", toolName),
        agent: readObject(args, "agent", toolName) as WorkspaceAgentLaunch | undefined,
        first_message: readString(args, "first_message", toolName),
        first_message_connection: readString(args, "first_message_connection", toolName),
        env: readObject(args, "env", toolName) as Record<string, string> | undefined,
        signal,
      });
    case "workspaces.rename":
      return target.workspaces.rename(
        readString(args, "workspaceId", toolName, true),
        readString(args, "label", toolName, true),
        { signal },
      );
    case "workspaces.close":
      return target.workspaces.close(readString(args, "workspaceId", toolName, true), {
        closeGroup: readBoolean(args, "closeGroup", toolName),
        signal,
      });
    case "workspaces.create_tab":
      return target.workspaces.createTab(readString(args, "workspaceId", toolName, true), {
        cwd: readString(args, "cwd", toolName),
        label: readString(args, "label", toolName),
        agent: readObject(args, "agent", toolName) as WorkspaceAgentLaunch | undefined,
        first_message: readString(args, "first_message", toolName),
        first_message_connection: readString(args, "first_message_connection", toolName),
        env: readObject(args, "env", toolName) as Record<string, string> | undefined,
        signal,
      });
    case "workspaces.split":
      return target.workspaces.split(
        readString(args, "paneId", toolName, true),
        readString(args, "direction", toolName, true) as SplitPaneDirection,
        { focus: readBoolean(args, "focus", toolName), signal },
      );
    case "workspaces.worktrees_list":
      return target.workspaces.worktrees.list(readString(args, "workspaceId", toolName, true), { signal });
    case "workspaces.worktrees_create":
      return target.workspaces.worktrees.create({
        workspaceId: readString(args, "workspaceId", toolName, true),
        branch: readString(args, "branch", toolName, true),
        base: readString(args, "base", toolName),
        label: readString(args, "label", toolName),
        path: readString(args, "path", toolName),
        agent: readObject(args, "agent", toolName) as WorkspaceAgentLaunch | undefined,
        signal,
      });
    case "workspaces.worktrees_remove":
      return target.workspaces.worktrees.remove(readString(args, "workspaceId", toolName, true), {
        force: readBoolean(args, "force", toolName),
        expectedCheckout: readString(args, "expectedCheckout", toolName),
        expectedGitId: readString(args, "expectedGitId", toolName),
        signal,
      });

    // browser.*
    case "browser.list":
      return target.browser.list({ signal });
    case "browser.open":
      return target.browser.open(readString(args, "paneId", toolName, true), readString(args, "url", toolName, true), { place: ownValue(args, "place") as BrowserPlace | undefined, signal });
    case "browser.close":
      return { panel: await target.browser.close(readString(args, "panelId", toolName, true), { tabId: readString(args, "tabId", toolName), signal }) };
    case "browser.control": {
      const { control, driver } = await target.browser.control(readString(args, "panelId", toolName, true), readString(args, "paneId", toolName, true), { fresh: readBoolean(args, "fresh", toolName), signal });
      // the key once, as controlKey: the DevTools Protocol's address names the header it goes in
      return { control, controlKey: driver.key, ...(driver.cdp === null ? {} : { cdp: { url: driver.cdp.url, header: KEY_HEADER } }) };
    }
    case "browser.state":
      return target.browser.controlState(readString(args, "panelId", toolName, true), { signal });
    case "browser.navigate":
    case "browser.read":
    case "browser.click":
    case "browser.type":
    case "browser.press":
    case "browser.scroll":
    case "browser.screenshot":
    case "browser.end": {
      const driver = target.browser.driver(readString(args, "panelId", toolName, true), readString(args, "controlKey", toolName, true));
      switch (toolName) {
        case "browser.navigate": return driver.navigate(readString(args, "url", toolName, true), { signal });
        case "browser.read": return driver.read({ selector: readString(args, "selector", toolName), signal });
        case "browser.click": {
          const selector = readString(args, "selector", toolName);
          const x = readNumber(args, "x", toolName), y = readNumber(args, "y", toolName);
          if ((selector === undefined) === (x === undefined || y === undefined)) {
            throw new OvisError({ kind: "usage", code: "invalid_arguments", message: `${toolName} takes either selector or both x and y.` });
          }
          return driver.click(selector ?? { x: x!, y: y! }, { signal });
        }
        case "browser.type": return driver.type(readString(args, "text", toolName, true), { selector: readString(args, "selector", toolName), submit: readBoolean(args, "submit", toolName), signal });
        case "browser.press": return driver.press(readString(args, "key", toolName, true), { signal });
        case "browser.scroll": {
          const dy = readNumber(args, "dy", toolName);
          if (dy === undefined) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: `${toolName} requires dy.` });
          return driver.scroll(dy, { dx: readNumber(args, "dx", toolName), signal });
        }
        case "browser.screenshot": return driver.screenshot({ signal });
        case "browser.end":
          await driver.end({ signal });
          return { ended: true };
      }
    }

    // files.*
    case "files.stat":
      return target.files.stat({
        path: readString(args, "path", toolName, true),
        paneId: readString(args, "paneId", toolName),
        signal,
      });
    case "files.read": {
      const result = await target.files.read({
        path: readString(args, "path", toolName, true),
        paneId: readString(args, "paneId", toolName),
        maxBytes: readNumber(args, "maxBytes", toolName),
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
        paneId: readString(args, "paneId", toolName, true),
        path: readString(args, "path", toolName, true),
        signal,
      });
    case "files.search_conversation":
      return target.files.searchConversation({
        paneId: readString(args, "paneId", toolName, true),
        query: readString(args, "query", toolName, true),
        before: readString(args, "before", toolName),
        historyId: readString(args, "historyId", toolName),
        signal,
      });
    case "files.upload_image":
      return target.files.uploadImage({
        paneId: readString(args, "paneId", toolName, true),
        contentType: readString(args, "contentType", toolName, true),
        dataBase64: readString(args, "dataBase64", toolName, true),
        name: readString(args, "name", toolName),
        signal,
      });

    // usage.*
    case "usage.quotas":
      return target.usage.quotas({
        refresh: readBoolean(args, "refresh", toolName),
        providers: readStringArray(args, "providers", toolName) as UsageProviderId[] | undefined,
        signal,
      });
    case "usage.accounts":
      return target.usage.accounts({
        refresh: readBoolean(args, "refresh", toolName),
        providers: readStringArray(args, "providers", toolName) as UsageProviderId[] | undefined,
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

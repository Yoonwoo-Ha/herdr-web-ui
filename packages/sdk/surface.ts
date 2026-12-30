import type { z } from "zod";
import { type Awaited, HAND_OVER, KEY_HEADER, type OptionChoice } from "../protocol/browser-control.ts";
import type { PromptAnswer } from "../protocol/pane-prompt.ts";
import type { UsageProviderId } from "../protocol/usage.ts";
import { OvisError } from "./errors.ts";
import { encodeBase64 } from "./files.ts";
import type { MachineClient, MachinesApi } from "./machine-client.ts";
import type { NativeClient } from "./core.ts";
import type { OvisTransport } from "./transport.ts";
import {
  OVIS_SDK_SURFACE,
  getSurfaceSchema,
  type JsonSchemaObject,
  type OvisSurfaceEntry,
  type SurfaceInputFor,
  type SurfaceAccess,
  type SurfaceCategory,
  type SurfaceToolName,
} from "./surface-registry.ts";

export {
  OVIS_SDK_SURFACE,
  type JsonSchemaObject,
  type OvisSurfaceEntry,
  type SurfaceInputFor,
  type SurfaceAccess,
  type SurfaceCategory,
  type SurfaceToolName,
};

export interface InvokeSurfaceOptions {
  readonly allowedTools?: ReadonlySet<string>;
  readonly readOnly?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}

/** Structural client interface accepted by `invokeSurface` (satisfied by `OvisClient`). */
export interface OvisSurfaceClient extends Pick<NativeClient,
  "sessions" | "exec" | "tasks" | "jobs" | "terminals" | "workspaces" | "files" | "usage" | "browser"> {
  readonly transport?: OvisTransport;
  readonly machines: MachinesApi;
  machine(id: string): MachineClient;
}

const SURFACE_BY_NAME: ReadonlyMap<string, OvisSurfaceEntry> = new Map(
  OVIS_SDK_SURFACE.map((entry) => [entry.name, entry]),
);

function isSurfaceToolName(toolName: string): toolName is SurfaceToolName {
  return SURFACE_BY_NAME.has(toolName);
}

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

/** Matches a tool entry against an exact name (`sessions.list`), domain wildcard (`sessions.*`), or category (`sessions`). */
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

type ValidatedSurfaceInput = {
  [Name in SurfaceToolName]: readonly [toolName: Name, args: SurfaceInputFor<Name>];
}[SurfaceToolName];

function validateSurfaceInput(
  toolName: SurfaceToolName,
  input: unknown,
): ValidatedSurfaceInput {
  const cleaned = asObjectInput(input, toolName);
  const parsed = getSurfaceSchema(toolName).safeParse(cleaned);
  if (!parsed.success) {
    throw zodErrorToOvisError(parsed.error, cleaned, toolName);
  }
  // The schema was selected by this exact name. Preserve the correlation across dispatch.
  return [toolName, parsed.data] as ValidatedSurfaceInput;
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
  requestedToolName: string,
  input: unknown = {},
  options?: InvokeSurfaceOptions,
): Promise<unknown> {
  const entry = SURFACE_BY_NAME.get(requestedToolName);
  if (entry === undefined || !isSurfaceToolName(requestedToolName)) {
    throw new OvisError({
      kind: "not_found",
      code: "unknown_tool",
      message: `Unknown Ovis SDK tool "${requestedToolName}".`,
      hint: "List available tools from OVIS_SDK_SURFACE.",
      details: { toolName: requestedToolName },
    });
  }
  if (options?.readOnly === true && !isSurfaceEntryReadOnly(entry)) {
    throw new OvisError({
      kind: "forbidden",
      code: "read_only",
      message: `Tool "${requestedToolName}" is not permitted in read-only mode.`,
      details: { toolName: requestedToolName, access: entry.access, readOnly: false },
    });
  }

  if (options?.allowedTools !== undefined && !options.allowedTools.has(requestedToolName)) {
    throw new OvisError({
      kind: "forbidden",
      code: "tool_filtered",
      message: `Tool "${requestedToolName}" is disabled by server tool filter policy.`,
      details: { toolName: requestedToolName },
    });
  }

  const [toolName, args] = validateSurfaceInput(requestedToolName, input);

  const signal = options?.signal;
  const machineId = Object.hasOwn(entry.inputSchema.properties, "machineId") && "machineId" in args && Object.hasOwn(args, "machineId")
    ? args.machineId
    : undefined;
  const target = machineId !== undefined && machineId !== "local" ? client.machine(machineId) : client;
  switch (toolName) {
    // machines.*
    case "machines.exec":
      return target.exec({
        argv: args.argv,
        cwd: args.cwd,
        timeoutSeconds: args.timeoutSeconds,
        signal,
      });
    case "machines.list": {
      const verifySourceBoot = args.verifySourceBoot;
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
        compact: args.compact,
        signal,
      });
    }

    case "jobs.start":
      return target.jobs.start({
        key: args.key,
        argv: args.argv,
        cwd: args.cwd,
        signal,
      });
    case "jobs.list":
      return target.jobs.list({ signal });
    case "jobs.read":
      return target.jobs.get(args.id).result({ signal });
    case "jobs.wait":
      return target.jobs.get(args.id).wait({ waitMs: args.waitMs, signal });
    case "jobs.cancel":
      return target.jobs.get(args.id).cancel({ signal });


    case "tasks.start":
    case "tasks.assign": {
      const task = {
        from: args.from,
        key: args.key,
        prompt: args.prompt,
        parentId: args.parentId,
        signal,
      };
      if (toolName === "tasks.start") {
        return target.tasks.start({ ...task, agent: args.agent, label: args.label });
      }
      return target.tasks.assign({
        ...task,
        agent: args.agent,
        to: args.to,
        target: args.target,
      });
    }
    case "tasks.list":
      return target.tasks.list({ signal });
    case "tasks.read":
      return target.tasks.read(args.id, { signal });
    case "tasks.wait":
      return target.tasks.wait(args.id, { waitMs: args.waitMs, signal });
    case "tasks.cancel":
      return target.tasks.cancel(args.id, {
        by: args.by,
        signal,
      });
    case "tasks.artifact":
      return target.tasks.artifact(args.id, args.path, { signal });
    case "tasks.report":
      return target.tasks.report(args.id, {
        by: args.by,
        outcome: args.outcome,
        uploads: args.uploads,
        summary: args.summary,
        artifacts: args.artifacts,
        signal,
      });

    case "sessions.spawn":
      return target.sessions.spawn({
        workspaceId: args.workspaceId,
        agent: args.agent,
        label: args.label,
        prompt: args.prompt,
        signal,
      });
    case "sessions.self":
      return target.sessions.self({
        terminalId: args.terminalId,
        paneId: args.paneId,
        cwd: args.cwd,
        physicalCwd: args.physicalCwd,
        signal,
      });
    case "sessions.list":
      return target.sessions.list({ signal });
    case "sessions.read":
      return target.sessions.get(args.paneId).read({
        prompts: args.prompts,
        before: args.before,
        since: args.since,
        from: args.from,
        signal,
      });
    case "sessions.prompt":
      return target.sessions.get(args.paneId).prompt({ signal });
    case "sessions.answer":
      // Zod's optional output permits explicit undefined while PromptAnswer models absent keys only.
      await target.sessions.get(args.paneId).answer(args.answer as Omit<PromptAnswer, "pane_id">, { signal });
      return { ok: true };
    case "sessions.commands":
      return target.sessions.get(args.paneId).commands({ signal });
    case "sessions.model":
      return target.sessions.get(args.paneId).model({ signal });
    case "sessions.set_model":
      return target.sessions.get(args.paneId).setModel(args.model, { binding: args.binding, signal });
    case "sessions.set_reasoning":
      return target.sessions.get(args.paneId).setReasoning(args.effort, { binding: args.binding, signal });
    case "sessions.send":
      return target.sessions.get(args.paneId).send(args.message, {
        signal,
        target: args.target,
      });
    case "sessions.delegate":
      return target.sessions.delegate({
        from: args.from,
        to: args.to,
        message: args.message,
        key: args.key,
        target: args.target,
        signal,
      });
    case "sessions.delegations":
      return target.sessions.delegations({
        paneId: args.paneId,
        id: args.id,
        since: args.since,
        waitMs: args.waitMs,
        signal,
      });
    case "sessions.cancel_delegation":
      return target.sessions.cancelDelegation(args.id, {
        by: args.by,
        takeBack: args.takeBack,
        signal,
      });
    case "sessions.history":
    case "sessions.resume": {
      const source = {
        workspaceId: args.workspaceId,
        agent: args.agent,
        paneId: args.paneId,
        signal,
      };
      if (toolName === "sessions.history") return target.sessions.history(source);
      return target.sessions.resume({
        ...source,
        sessionId: args.sessionId,
        storeKey: args.storeKey,
      });
    }

    // terminals.*
    case "terminals.list":
      return target.terminals.list({ passive: true, signal });
    case "terminals.read":
      return target.terminals.get(args.paneId).read({
        source: args.source,
        format: args.format,
        lines: args.lines,
        signal,
      });
    case "terminals.send":
      return target.terminals.get(args.paneId).send(args.text, {
        expect: args.expect,
        key: args.key,
        delivery: args.delivery,
        force: args.force,
        signal,
      });
    case "terminals.keys":
      return target.terminals.get(args.paneId).keys(args.keys, { signal });
    case "terminals.interrupt":
      return target.terminals.get(args.paneId).interrupt({ signal });
    case "terminals.resize":
      return target.terminals.get(args.paneId).resize(args.direction, {
        amount: args.amount,
        signal,
      });
    case "terminals.rename":
      return target.terminals.get(args.paneId).rename(args.label, { signal });
    case "terminals.close":
      return target.terminals.get(args.paneId).close({ signal });

    // workspaces.*
    case "workspaces.list":
      return target.workspaces.list({ passive: true, signal });
    case "workspaces.create":
      return target.workspaces.create({
        cwd: args.cwd,
        label: args.label,
        agent: args.agent,
        first_message: args.first_message,
        first_message_connection: args.first_message_connection,
        env: args.env,
        signal,
      });
    case "workspaces.rename":
      return target.workspaces.rename(args.workspaceId, args.label, { signal });
    case "workspaces.close":
      return target.workspaces.close(args.workspaceId, {
        closeGroup: args.closeGroup,
        signal,
      });
    case "workspaces.create_tab":
      return target.workspaces.createTab(args.workspaceId, {
        cwd: args.cwd,
        label: args.label,
        agent: args.agent,
        first_message: args.first_message,
        first_message_connection: args.first_message_connection,
        env: args.env,
        signal,
      });
    case "workspaces.split":
      return target.workspaces.split(args.paneId, args.direction, {
        focus: args.focus,
        signal,
      });
    case "workspaces.worktrees_list":
      return target.workspaces.worktrees.list(args.workspaceId, { signal });
    case "workspaces.worktrees_create":
      return target.workspaces.worktrees.create({
        workspaceId: args.workspaceId,
        branch: args.branch,
        base: args.base,
        label: args.label,
        path: args.path,
        agent: args.agent,
        signal,
      });
    case "workspaces.worktrees_remove":
      return target.workspaces.worktrees.remove(args.workspaceId, {
        force: args.force,
        expectedCheckout: args.expectedCheckout,
        expectedGitId: args.expectedGitId,
        signal,
      });

    // browser.*
    case "browser.list":
      return target.browser.list({ signal });
    case "browser.open":
      return target.browser.open(args.paneId, args.url, {
        place: args.place,
        signal,
      });
    case "browser.close":
      return { panel: await target.browser.close(args.panelId, { tabId: args.tabId, signal }) };
    case "browser.control": {
      const { control, driver, lastPress } = await target.browser.control(args.panelId, args.paneId, {
        fresh: args.fresh,
        own: args.own,
        tab: args.tab,
        signal,
      });
      // the key once, as controlKey: the DevTools Protocol's address names the header it goes in
      return {
        control,
        controlKey: driver.key,
        ...(driver.cdp === null ? {} : { cdp: { url: driver.cdp.url, header: KEY_HEADER } }),
        // in words: whoever drives a page need not have read the guide
        ...(lastPress === undefined ? {} : { handOver: HAND_OVER[lastPress] }),
      };
    }
    case "browser.tabs":
      return { tabs: await target.browser.tabs(args.paneId, { own: args.own, signal }) };
    case "browser.state":
      return args.controlKey === undefined ? target.browser.controlState(args.panelId, { after: args.after, signal }) : target.browser.driver(args.panelId, args.controlKey).state({ after: args.after, signal });
    case "browser.navigate":
    case "browser.read":
    case "browser.wait":
    case "browser.collect":
    case "browser.hover":
    case "browser.select":
    case "browser.click":
    case "browser.type":
    case "browser.press":
    case "browser.scroll":
    case "browser.screenshot":
    case "browser.close_window":
    case "browser.answer_dialog":
    case "browser.give_files":
    case "browser.hand_over":
    case "browser.end": {
      const driver = target.browser.driver(args.panelId, args.controlKey);
      switch (toolName) {
        case "browser.navigate": return driver.navigate(args.url, { signal });
        case "browser.read": {
          // one line says all that is needed of each: told twice it is most of what an agent reads
          const { elements, ...page } = await driver.read({ selector: args.selector, accessibility: args.accessibility, visible: args.visible, signal });
          return args.elements === true ? { ...page, elements } : page;
        }
        case "browser.wait": {
          const { text, selector, url, gone, ms } = args;
          return driver.wait({ ...text !== undefined && { text }, ...selector !== undefined && { selector }, ...url !== undefined && { url } } as Awaited, { gone, ms, signal });
        }
        case "browser.collect": {
          const { items, fields, limit, scrolls } = args;
          return driver.collect({ items, ...fields !== undefined && { fields }, ...limit !== undefined && { limit }, ...scrolls !== undefined && { scrolls } }, { signal });
        }
        case "browser.hover":
        case "browser.select": {
          const { selector, ref, snapshotId } = args;
          if ((selector === undefined) === (ref === undefined) || (ref === undefined && snapshotId !== undefined)) {
            throw new OvisError({ kind: "usage", code: "invalid_arguments", message: toolName + " needs a selector or a ref. Only refs take a snapshotId." });
          }
          const target = selector ?? { ref: ref!, snapshotId };
          if (toolName === "browser.hover") return driver.hover(target, { signal });
          const { value, label, index } = args, option = { ...value !== undefined && { value }, ...label !== undefined && { label }, ...index !== undefined && { index } };
          return driver.select(target, option as OptionChoice, { signal });
        }
        case "browser.click": {
          const selector = args.selector;
          const ref = args.ref;
          const x = args.x;
          const y = args.y;
          const targets = [selector !== undefined, ref !== undefined, x !== undefined || y !== undefined].filter(Boolean).length;
          if (targets !== 1 || x !== undefined && y === undefined || x === undefined && y !== undefined) {
            throw new OvisError({ kind: "usage", code: "invalid_arguments", message: `${toolName} takes exactly one of selector, ref or both x and y.` });
          }
          if (ref === undefined && args.snapshotId !== undefined) {
            throw new OvisError({ kind: "usage", code: "invalid_arguments", message: `${toolName} takes snapshotId only with ref.` });
          }
          if (selector !== undefined) {
            return driver.click(selector, { signal });
          }
          if (ref !== undefined) {
            return driver.click({ ref, ...(args.snapshotId === undefined ? {} : { snapshotId: args.snapshotId }) }, { signal });
          }
          return driver.click({ x: x!, y: y! }, { signal });
        }
        case "browser.type": {
          if (args.ref === undefined && args.snapshotId !== undefined) throw new OvisError({ kind: "usage", code: "invalid_arguments", message: `${toolName} takes snapshotId only with ref.` });
          return driver.type(args.text, { selector: args.selector, ref: args.ref, snapshotId: args.snapshotId, clear: args.clear, submit: args.submit, signal });
        }
        case "browser.press": return driver.press(args.key, { signal });
        case "browser.scroll": return driver.scroll(args.dy, { dx: args.dx, signal });
        case "browser.screenshot": return driver.screenshot({ signal });
        case "browser.close_window": return driver.closeWindow({ signal });
        case "browser.answer_dialog": return driver.answerDialog(args.dialog, args.accept, { text: args.text, signal });
        case "browser.give_files": return driver.giveFiles(args.file, args.paths, { signal });
        case "browser.hand_over": return { control: await driver.handOver(args.reason, { signal }), wait: `ovis sdk follow ${args.panelId}` };
        case "browser.end":
          await driver.end({ signal });
          return { ended: true };
      }
    }

    // files.*
    case "files.stat":
      return target.files.stat({
        path: args.path,
        paneId: args.paneId,
        signal,
      });
    case "files.read": {
      const result = await target.files.read({
        path: args.path,
        paneId: args.paneId,
        maxBytes: args.maxBytes,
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
        paneId: args.paneId,
        path: args.path,
        signal,
      });
    case "files.search_conversation":
      return target.files.searchConversation({
        paneId: args.paneId,
        query: args.query,
        before: args.before,
        historyId: args.historyId,
        signal,
      });
    case "files.upload_image":
      return target.files.uploadImage({
        paneId: args.paneId,
        contentType: args.contentType,
        dataBase64: args.dataBase64,
        name: args.name,
        signal,
      });

    // usage.*
    // The surface keeps an open string[] schema while UsageApi's TS type lists known provider ids.
    case "usage.quotas":
      return target.usage.quotas({
        refresh: args.refresh,
        providers: args.providers as UsageProviderId[] | undefined,
        signal,
      });
    case "usage.accounts":
      return target.usage.accounts({
        refresh: args.refresh,
        providers: args.providers as UsageProviderId[] | undefined,
        signal,
      });

    default: {
      const unhandled: never = toolName;
      throw new OvisError({
        kind: "internal",
        code: "unhandled_tool",
        message: `Tool "${String(unhandled)}" is registered in OVIS_SDK_SURFACE but has no dispatcher handler.`,
      });
    }
  }
}

import { z } from "zod";
import { JOB_WAIT_MS } from "../protocol/machine-jobs.ts";
import { EXEC_MAX_SECONDS } from "../protocol/machine-exec.ts";
import { BACKGROUND_PERMISSIONS, TASK_AGENTS, TASK_ARTIFACT_MAX, TASK_REPORT_MAX, TASK_WAIT_MS } from "../protocol/native-task.ts";
import { SESSION_HISTORY_AGENTS } from "../protocol/session-history.ts";
import { DEFAULT_MAX_FILE_READ_BYTES } from "./files.ts";

export type SurfaceCategory = "machines" | "jobs" | "tasks" | "sessions" | "agents" | "terminals" | "workspaces" | "files" | "usage" | "browser";
export type SurfaceAccess = "read" | "write";

export interface JsonSchemaObject {
  readonly type: "object";
  readonly properties: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly required?: readonly string[];
  readonly additionalProperties: false;
}

export interface OvisSurfaceEntry {
  readonly name: string;
  readonly category: SurfaceCategory;
  readonly access: SurfaceAccess;
  /** True when the operation is strictly passive and permitted under read-only mode. */
  readonly readOnly?: boolean;
  readonly description: string;
  readonly inputSchema: JsonSchemaObject;
}

interface SurfaceEntrySpec {
  readonly name: string;
  readonly category: SurfaceCategory;
  readonly access: SurfaceAccess;
  readonly readOnly?: boolean;
  readonly description: string;
  readonly schema: z.ZodType;
}

function normalizeJsonSchemaNode(node: Record<string, unknown>): void {
  // Zod v4 attaches MAX_SAFE_INTEGER / MIN_SAFE_INTEGER to integer schemas without explicit bounds.
  if (node["type"] === "integer") {
    if (node["maximum"] === Number.MAX_SAFE_INTEGER) delete node["maximum"];
    if (node["minimum"] === Number.MIN_SAFE_INTEGER) delete node["minimum"];
  }
  // Zod v4 collapses primitive unions into `type: ["string", ...]`; preserve explicit `anyOf`.
  if (Array.isArray(node["type"])) {
    node["anyOf"] = (node["type"] as readonly string[]).map((t) => ({ type: t }));
    delete node["type"];
  }
  if (typeof node["properties"] === "object" && node["properties"] !== null) {
    for (const prop of Object.values(node["properties"] as Record<string, unknown>)) {
      if (typeof prop === "object" && prop !== null && !Array.isArray(prop)) {
        normalizeJsonSchemaNode(prop as Record<string, unknown>);
      }
    }
  }
  if (typeof node["items"] === "object" && node["items"] !== null && !Array.isArray(node["items"])) {
    normalizeJsonSchemaNode(node["items"] as Record<string, unknown>);
  }
  if (Array.isArray(node["anyOf"])) {
    for (const branch of node["anyOf"]) {
      if (typeof branch === "object" && branch !== null && !Array.isArray(branch)) {
        normalizeJsonSchemaNode(branch as Record<string, unknown>);
      }
    }
  }
  if (typeof node["additionalProperties"] === "object" && node["additionalProperties"] !== null && !Array.isArray(node["additionalProperties"])) {
    normalizeJsonSchemaNode(node["additionalProperties"] as Record<string, unknown>);
  }
}

function toSurfaceJsonSchema(schema: z.ZodType): JsonSchemaObject {
  const raw = z.toJSONSchema(schema, { unrepresentable: "any" }) as Record<string, unknown>;
  delete raw["$schema"];
  normalizeJsonSchemaNode(raw);
  return raw as unknown as JsonSchemaObject;
}

const NON_EMPTY = z.string().min(1);
// z.record drops an own "__proto__" key. Validate the cleaned record without rebuilding it.
const ANY_OBJECT = z.custom<Record<string, unknown>>(
  (value) => value !== null && typeof value === "object" && !Array.isArray(value),
).meta({ type: "object" });
const ENV = z.custom<Record<string, string>>(
  (value) => value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.values(value).every((item) => typeof item === "string"),
)
  .meta({ type: "object", additionalProperties: { type: "string" } });

// Unlike z.int(), unbounded SDK fields accept all integral JSON numbers.
const NON_NEGATIVE_INTEGER = z.number().min(0).refine(Number.isInteger).meta({ type: "integer" });
const POSITIVE_INTEGER = z.number().min(1).refine(Number.isInteger).meta({ type: "integer" });

const MACHINE_ID_PROP = {
  machineId: z.string().optional().meta({ description: "Target machine id (defaults to local)." }),
};

const MACHINE_ONLY_SCHEMA = z.strictObject({ ...MACHINE_ID_PROP });

const JOB_ID = NON_EMPTY.meta({ description: "The job ID returned on this PC." });
const JOB_READ = { category: "jobs", access: "read", readOnly: false } as const;
const JOB_BY_ID_FIELDS = { ...MACHINE_ID_PROP, id: JOB_ID };
const JOB_BY_ID = z.strictObject(JOB_BY_ID_FIELDS);

const TASK_ID = NON_EMPTY.meta({ description: "Task ID from tasks.start, tasks.assign or tasks.background." });
const TASK_PANE = NON_EMPTY.meta({ description: "Your own pane ID on this PC." });
const TASK_READ = { category: "tasks", access: "read", readOnly: false } as const;
const TASK_WRITE = { category: "tasks", access: "write" } as const;
const TASK_FIELDS = {
  from: TASK_PANE,
  agent: z.enum(TASK_AGENTS),
  key: z.string().min(1).max(128),
  prompt: z.string().min(1).max(19000),
  parentId: z.string().min(36).max(36).optional().meta({
    description: "Optional parent task UUID for grouping in this workspace. Grants no additional access.",
  }),
};
const TASK_LABEL = z.string().min(1).max(80).optional();
const TASK_CANCEL = z.strictObject({ id: TASK_ID, by: TASK_PANE });

const SESSION_TARGET_FIELDS = {
  machineId: z.string(),
  paneId: z.string(),
  binding: NON_EMPTY,
};
const DELEGATE_TARGET = z.strictObject(SESSION_TARGET_FIELDS).meta({
  description: "The target row's target from sessions.list.",
});

const SESSION_PANE_FIELDS = {
  ...MACHINE_ID_PROP,
  paneId: NON_EMPTY.meta({ description: "Agent pane id from sessions.list." }),
};
const SESSION_PANE_SCHEMA = z.strictObject(SESSION_PANE_FIELDS);

const MODEL_BINDING = NON_EMPTY.optional().meta({
  description: "Binding returned by sessions.model for the displayed choices.",
});

const SESSION_HISTORY_FIELDS = {
  ...MACHINE_ID_PROP,
  workspaceId: NON_EMPTY,
  agent: z.enum(SESSION_HISTORY_AGENTS),
  paneId: NON_EMPTY.optional().meta({ description: "Source pane for the agent's session store." }),
};
const SESSION_HISTORY_SCHEMA = z.strictObject(SESSION_HISTORY_FIELDS);

const AGENT_LAUNCH_SCHEMA = z.strictObject({
  kind: z.string(),
  name: z.string().optional(),
  args: z.array(z.string()).optional(),
});

const REASONING_LEVEL = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

const THREAD_SCOPE_FIELDS = {
  ...MACHINE_ID_PROP,
  threadId: z.string(),
  all_scope: z.boolean().optional(),
};

const TERMINAL_PANE_FIELDS = {
  ...MACHINE_ID_PROP,
  paneId: z.string(),
};

const WORKSPACE_ID_FIELDS = {
  ...MACHINE_ID_PROP,
  workspaceId: z.string(),
};

const USAGE_SCHEMA = z.strictObject({
  ...MACHINE_ID_PROP,
  refresh: z.boolean().optional(),
  providers: z.array(z.string()).optional(),
});

const PANEL_ID = NON_EMPTY.meta({ description: "Browser panel id from browser.list or browser.open." });
const CONTROL_KEY = NON_EMPTY.meta({
  description: "The key browser.control returned. Keep it to this task: never in a file or a log.",
});
const BROWSER_DRIVER_FIELDS = {
  panelId: PANEL_ID,
  controlKey: CONTROL_KEY,
};
const BROWSER_DRIVER_SCHEMA = z.strictObject(BROWSER_DRIVER_FIELDS);

const SURFACE_SPECS = [
  // machines.*
  {
    name: "machines.list",
    category: "machines",
    access: "read",
    readOnly: true,
    description: "List machines known to the Ovis host.",
    schema: z.strictObject({
      verifySourceBoot: z.string().optional().meta({ description: "Optional machine id whose live boot id should be verified." }),
      compact: z.boolean().optional().meta({ description: "Request compact agent fields in the machine roster." }),
    }),
  },
  {
    name: "machines.exec",
    category: "machines",
    access: "write",
    description: "Run argv directly on a selected herdr-core PC, with an absolute cwd and no implicit shell. Check code, timedOut and truncated. Never retry an unconfirmed command.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      argv: z.array(z.string()).min(1).max(256),
      cwd: NON_EMPTY,
      timeoutSeconds: z.int().min(1).max(EXEC_MAX_SECONDS).optional(),
    }),
  },

  // jobs.*
  {
    name: "jobs.start",
    category: "jobs",
    access: "write",
    description: "Run a long command in its own terminal on the selected PC. Keep the unique request key and job ID. Repeat the same key only for the same command.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      key: z.string().min(1).max(128),
      argv: z.array(z.string()).min(1).max(256),
      cwd: NON_EMPTY,
    }),
  },
  {
    ...JOB_READ,
    name: "jobs.list",
    description: "List the selected PC's last known job states. Refresh a job with jobs.read.",
    schema: MACHINE_ONLY_SCHEMA,
  },
  {
    ...JOB_READ,
    name: "jobs.read",
    description: "Read a job's current state, exit status and bounded terminal output.",
    schema: JOB_BY_ID,
  },
  {
    ...JOB_READ,
    name: "jobs.wait",
    description: "Wait for a job to finish. A timeout returns its current status and leaves it running.",
    schema: z.strictObject({
      ...JOB_BY_ID_FIELDS,
      waitMs: z.int().min(0).max(JOB_WAIT_MS).optional(),
    }),
  },
  {
    name: "jobs.cancel",
    category: "jobs",
    access: "write",
    description: "Stop only the original job terminal on the selected PC. Check the returned state.",
    schema: JOB_BY_ID,
  },

  // tasks.*
  {
    ...TASK_WRITE,
    name: "tasks.start",
    description: "Open a new tab using native agent defaults and delegate once its conversation is verified. To keep an existing tab's permissions, use tasks.assign. Reuse the same key on a lost response. Follow the ID with tasks.wait.",
    schema: z.strictObject({
      ...TASK_FIELDS,
      label: TASK_LABEL,
    }),
  },
  {
    ...TASK_WRITE,
    name: "tasks.background",
    description: "Start a tracked FAP task on this PC only when the person chooses background execution. Select an available harness, surface and approved permission preset. Keep the same key for retries and follow the ID with tasks.wait.",
    schema: z.strictObject({
      ...TASK_FIELDS,
      label: TASK_LABEL,
      agent: z.string().min(1).max(128).meta({ description: "Harness ID from agents.harnesses." }),
      surface: z.string().min(1).max(128).meta({ description: "Exact surface ID offered by this harness." }),
      permission: z.enum(BACKGROUND_PERMISSIONS),
      model: z.string().min(1).max(256).optional(),
    }),
  },
  {
    ...TASK_WRITE,
    name: "tasks.assign",
    description: "Reuse the person's chosen idle agent with its current permissions. For each new assignment verify the workspace, terminal and intended conversation using sessions.list. A first agy turn can change the binding. If unsure, stop. Use the verified row's paneId as to and copy its full target. Follow the ID with tasks.wait.",
    schema: z.strictObject({
      ...TASK_FIELDS,
      borrow: z.enum(["full-access"]).optional().meta({
        description: "Only with explicit user approval. Ask the local FAP host to borrow this conversation for one task while keeping its native permissions.",
      }),
      to: NON_EMPTY.meta({ description: "The selected worker pane ID." }),
      target: DELEGATE_TARGET,
    }),
  },
  {
    ...TASK_READ,
    name: "tasks.list",
    description: "List recent native and background tasks and their worker reports on this PC, newest first.",
    schema: z.strictObject({}),
  },
  {
    ...TASK_READ,
    name: "tasks.read",
    description: "Read a task by ID, including its worker report and artifact paths when provided.",
    schema: z.strictObject({ id: TASK_ID }),
  },
  {
    ...TASK_READ,
    name: "tasks.wait",
    description: "Wait for a worker report, a request for help or an end state. Returns current state on timeout.",
    schema: z.strictObject({
      id: TASK_ID,
      waitMs: z.int().min(0).max(TASK_WAIT_MS).optional(),
    }),
  },
  {
    ...TASK_WRITE,
    name: "tasks.cancel",
    description: "Stop a pending native handoff or release a task already delivered. Leaves the worker and its tab running.",
    schema: TASK_CANCEL,
  },
  {
    ...TASK_WRITE,
    name: "tasks.interrupt",
    description: "Interrupt the recorded turn of a background task you started. Leaves the FAP thread open. Check the returned state before taking over.",
    schema: TASK_CANCEL,
  },
  {
    ...TASK_WRITE,
    name: "tasks.release",
    description: "Only after the owner confirms abandonment, release an unknown FAP task from local tracking. The worker may still run. The retry key expires after 24 hours.",
    schema: TASK_CANCEL,
  },
  {
    ...TASK_WRITE,
    name: "tasks.report",
    description: "Report your result once, from the assigned worker pane. Artifact paths are relative to the checkout.",
    schema: z.strictObject({
      id: TASK_ID,
      by: TASK_PANE,
      outcome: z.enum(["completed", "blocked", "failed"]),
      summary: z.string().min(1).max(TASK_REPORT_MAX),
      artifacts: z.array(z.string().min(1).max(512)).max(TASK_ARTIFACT_MAX).optional(),
      uploads: z.array(
        z.strictObject({
          path: z.string().min(1).max(512),
          base64: z.string(),
        }),
      ).max(TASK_ARTIFACT_MAX).optional().meta({
        description: "Optional base64 file data, at most 512 KiB total. List each path in artifacts.",
      }),
    }),
  },
  {
    ...TASK_READ,
    name: "tasks.artifact",
    description: "Fetch one worker upload by task ID and exact relative path on the selected PC. Returns base64, never opens a filesystem path.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      id: TASK_ID,
      path: z.string().min(1).max(512),
    }),
  },

  // sessions.*
  {
    name: "sessions.spawn",
    category: "sessions",
    access: "write",
    description: "Open a visible agent in a workspace on the named PC. Send the optional prompt only to its verified conversation. Check receipt and reason before following the returned pane. Never automatically retry a launch.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      workspaceId: NON_EMPTY,
      agent: z.enum(TASK_AGENTS),
      label: TASK_LABEL,
      prompt: z.string().min(1).max(19000).optional(),
    }),
  },
  {
    name: "sessions.self",
    category: "sessions",
    access: "read",
    readOnly: true,
    description: "Find your own local pane from HC_TERMINAL_ID or HERDR_PANE_ID and the exact working directory. Never guesses from focus.",
    schema: z.strictObject({
      terminalId: NON_EMPTY.optional(),
      paneId: NON_EMPTY.optional(),
      cwd: NON_EMPTY,
      physicalCwd: NON_EMPTY.optional(),
    }),
  },
  {
    name: "sessions.list",
    category: "sessions",
    access: "read",
    readOnly: true,
    description: "List native agent sessions in Ovis panes.",
    schema: MACHINE_ONLY_SCHEMA,
  },
  {
    name: "sessions.read",
    category: "sessions",
    access: "read",
    readOnly: true,
    description: "Read a page of conversation turns from an agent pane.",
    schema: z.strictObject({
      ...SESSION_PANE_FIELDS,
      prompts: z.int().min(1).max(50).optional(),
      before: z.string().optional().meta({ description: "Read the page before this cursor." }),
      since: z.string().optional().meta({ description: "Stop at this cursor when reading older turns." }),
      from: z.string().optional().meta({ description: "Poll for turns starting at this cursor." }),
    }),
  },
  {
    name: "sessions.prompt",
    category: "sessions",
    access: "read",
    readOnly: false,
    description: "Read the current question or approval card, including its prompt id.",
    schema: SESSION_PANE_SCHEMA,
  },
  {
    name: "sessions.answer",
    category: "sessions",
    access: "write",
    description: "Submit one answer to the displayed prompt. The host refuses a changed prompt.",
    schema: z.strictObject({
      ...SESSION_PANE_FIELDS,
      answer: z.strictObject({
        prompt_id: NON_EMPTY,
        option_index: NON_NEGATIVE_INTEGER.optional(),
        option_indices: z.array(NON_NEGATIVE_INTEGER).optional(),
        custom_text: z.string().optional(),
        step_back: z.boolean().optional(),
        step_next: z.boolean().optional(),
        step_index: NON_NEGATIVE_INTEGER.optional(),
        draft: z.strictObject({
          option_indices: z.array(NON_NEGATIVE_INTEGER),
          custom_text: z.string(),
        }).optional(),
      }),
    }),
  },
  {
    name: "sessions.commands",
    category: "sessions",
    access: "read",
    readOnly: false,
    description: "List the agent's slash commands, including project and user commands.",
    schema: SESSION_PANE_SCHEMA,
  },
  {
    name: "sessions.model",
    category: "sessions",
    access: "read",
    readOnly: false,
    description: "Get the pane's current model, reasoning effort and available choices. This can start a model query process.",
    schema: SESSION_PANE_SCHEMA,
  },
  {
    name: "sessions.set_model",
    category: "sessions",
    access: "write",
    description: "Select a model offered by sessions.model.",
    schema: z.strictObject({
      ...SESSION_PANE_FIELDS,
      binding: MODEL_BINDING,
      model: NON_EMPTY,
    }),
  },
  {
    name: "sessions.set_reasoning",
    category: "sessions",
    access: "write",
    description: "Select a reasoning effort offered by sessions.model.",
    schema: z.strictObject({
      ...SESSION_PANE_FIELDS,
      binding: MODEL_BINDING,
      effort: NON_EMPTY,
    }),
  },
  {
    name: "sessions.send",
    category: "sessions",
    access: "write",
    description: "Submit a message immediately to the agent in an Ovis pane.",
    schema: z.strictObject({
      ...SESSION_PANE_FIELDS,
      message: NON_EMPTY,
      target: z.strictObject(SESSION_TARGET_FIELDS).optional().meta({
        description: "Target from sessions.list. Refuse if the pane has changed.",
      }),
    }),
  },
  {
    name: "sessions.delegate",
    category: "sessions",
    access: "write",
    description: "Hand a task to the agent in another open pane of this PC (to + its target from sessions.list). "
      + "A pane with no target is refused before anything is sent: offer its Terminal. The same key never sends a task twice (kept 24 hours after the task ends).",
    schema: z.strictObject({
      from: NON_EMPTY.meta({ description: "Your own pane id: the delegator." }),
      to: NON_EMPTY.meta({ description: "The target pane id, from sessions.list." }),
      message: NON_EMPTY.meta({ description: "The task, as the target agent should read it." }),
      key: z.string().min(1).max(128).meta({ description: "A key of your own for this task (a UUID). Retry with the same key." }),
      target: DELEGATE_TARGET.optional(),
    }),
  },
  {
    name: "sessions.delegations",
    category: "sessions",
    access: "read",
    readOnly: false,
    description: "List the delegated tasks of this PC, of one pane (paneId) or one task (id). With since and waitMs, wait until one changed.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      paneId: NON_EMPTY.optional(),
      id: NON_EMPTY.optional(),
      since: z.number().optional().meta({ description: "The updated_at you last saw." }),
      waitMs: z.int().min(0).max(60_000).optional(),
    }),
  },
  {
    name: "sessions.cancel_delegation",
    category: "sessions",
    access: "write",
    description: "Cancel a task you delegated (by: your pane id). Not typed yet: it is stopped (cancelled). Already typed: it is released, you stop waiting and the target is not touched. takeBack: you take the task over again.",
    schema: z.strictObject({
      id: NON_EMPTY,
      by: NON_EMPTY.meta({ description: "Your own pane id: the delegator." }),
      takeBack: z.boolean().optional(),
    }),
  },
  {
    name: "sessions.history",
    category: "sessions",
    access: "read",
    readOnly: false,
    description: "List earlier sessions for an agent in a workspace's folder.",
    schema: SESSION_HISTORY_SCHEMA,
  },
  {
    name: "sessions.resume",
    category: "sessions",
    access: "write",
    description: "Resume an earlier session from sessions.history. For Claude, also pass its source paneId and storeKey.",
    schema: z.strictObject({
      ...SESSION_HISTORY_FIELDS,
      sessionId: NON_EMPTY.meta({ description: "The session id from sessions.history." }),
      storeKey: NON_EMPTY.optional().meta({ description: "The store_key from the listed session's resume.source." }),
    }),
  },

  // agents.*
  {
    name: "agents.harnesses",
    category: "agents",
    access: "read",
    readOnly: true,
    description: "List available FAP agent harnesses.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      account: z.boolean().optional().meta({ description: "Include each harness's sign-in state." }),
      harness: z.string().optional().meta({ description: "Optional harness id filter." }),
      refresh: z.boolean().optional().meta({ description: "Re-query the harness past cached results." }),
    }),
  },
  {
    name: "agents.models",
    category: "agents",
    access: "read",
    readOnly: false,
    description: "List available models for a FAP agent harness.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      harness: z.string().meta({ description: "Harness id (as listed by agents.harnesses)." }),
      refresh: z.boolean().optional().meta({ description: "Re-query the harness past cached results." }),
    }),
  },
  {
    name: "agents.list",
    category: "agents",
    access: "read",
    readOnly: true,
    description: "List FAP agent threads.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      all_scope: z.boolean().optional().meta({ description: "Reach every workspace's threads." }),
      state: z.array(z.enum(["running", "idle", "archived"])).optional().meta({
        description: "Filter by thread states (default: running and idle).",
      }),
    }),
  },
  {
    name: "agents.create",
    category: "agents",
    access: "write",
    description: "Create a new FAP agent thread.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      harness: z.string().optional(),
      prompt: z.string().optional(),
      content: z.array(ANY_OBJECT).optional(),
      name: z.string().optional(),
      alias: z.string().optional(),
      cwd: z.string().optional(),
      model: z.string().optional(),
      idempotency_key: z.string().optional(),
      fork_from: z.string().optional(),
      surface: z.string().optional(),
      reasoning: REASONING_LEVEL.optional(),
      permission_preset: z.enum(["full-access", "auto", "accept-edits", "read-only"]).optional(),
      skills: z.array(z.string()).optional(),
      add_dirs: z.array(z.string()).optional(),
      extra_args: z.array(z.string()).optional(),
      handover: z.union([z.enum(["all", "none"]), ANY_OBJECT]).optional(),
      memory: z.union([z.enum(["auto"]), ANY_OBJECT]).optional(),
      parent: z.union([z.enum(["auto", "none"]), ANY_OBJECT]).optional(),
      origin: ANY_OBJECT.optional(),
      json_schema: ANY_OBJECT.optional(),
      writes: z.array(z.string()).optional(),
      checks: z.array(ANY_OBJECT).optional(),
      requests: z.union([z.enum(["preset", "wait"]), ANY_OBJECT]).optional(),
      config: ANY_OBJECT.optional(),
      session: z.string().optional(),
      client: ANY_OBJECT.optional(),
      mcp_servers: z.array(ANY_OBJECT).optional(),
      system_prompt: z.union([z.string(), ANY_OBJECT]).optional(),
      sender: z.string().optional(),
    }),
  },
  {
    name: "agents.read",
    category: "agents",
    access: "read",
    readOnly: true,
    description: "Read a FAP agent thread's state and history.",
    schema: z.strictObject({
      ...THREAD_SCOPE_FIELDS,
      cursor: z.string().optional(),
      max_bytes: POSITIVE_INTEGER.optional(),
      wait_ms: POSITIVE_INTEGER.optional(),
      limit: z.int().min(1).max(200).optional(),
      view: z.enum(["messages", "full"]).optional(),
    }),
  },
  {
    name: "agents.send",
    category: "agents",
    access: "write",
    description: "Send a prompt or content blocks to a FAP agent thread.",
    schema: z.strictObject({
      ...THREAD_SCOPE_FIELDS,
      message: z.string().optional(),
      content: z.array(ANY_OBJECT).optional(),
      delivery: z.enum(["auto", "steer", "follow_up"]).optional(),
      expected_turn_id: z.string().optional(),
      summary: z.string().optional(),
      sender: z.string().optional(),
      idempotency_key: z.string().optional(),
      mcp_values: z.array(ANY_OBJECT).optional(),
    }),
  },
  {
    name: "agents.interrupt",
    category: "agents",
    access: "write",
    description: "Interrupt the active turn on a FAP agent thread.",
    schema: z.strictObject({
      ...THREAD_SCOPE_FIELDS,
      turn_id: z.string().optional(),
    }),
  },
  {
    name: "agents.retract",
    category: "agents",
    access: "write",
    description: "Withdraw a queued turn on a FAP agent thread before it starts.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      threadId: z.string(),
      turn_id: z.string(),
      all_scope: z.boolean().optional(),
      idempotency_key: z.string().optional(),
    }),
  },
  {
    name: "agents.set_model",
    category: "agents",
    access: "write",
    description: "Set the model (and optional provider) for a FAP agent thread.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      threadId: z.string(),
      model: z.string(),
      provider: z.string().optional(),
      all_scope: z.boolean().optional(),
      idempotency_key: z.string().optional(),
    }),
  },
  {
    name: "agents.set_reasoning",
    category: "agents",
    access: "write",
    description: "Set the reasoning effort level for a FAP agent thread.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      threadId: z.string(),
      level: REASONING_LEVEL,
      scope: z.enum(["session", "turn"]).optional(),
      all_scope: z.boolean().optional(),
      idempotency_key: z.string().optional(),
    }),
  },
  {
    name: "agents.config_get",
    category: "agents",
    access: "read",
    readOnly: false,
    description: "Get configuration options for a FAP agent thread.",
    schema: z.strictObject(THREAD_SCOPE_FIELDS),
  },
  {
    name: "agents.config_set",
    category: "agents",
    access: "write",
    description: "Set or release (value: null) a configuration option for a FAP agent thread.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      threadId: z.string(),
      config_id: z.string(),
      value: z.union([z.string(), z.boolean(), z.null()]).meta({
        description: "A select option value id, boolean, or null to release a held value.",
      }),
      all_scope: z.boolean().optional(),
    }),
  },
  {
    name: "agents.rename",
    category: "agents",
    access: "write",
    description: "Rename or set an alias on a FAP agent thread.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      threadId: z.string(),
      name: z.string().optional(),
      alias: z.string().optional(),
      all_scope: z.boolean().optional(),
      idempotency_key: z.string().optional(),
    }),
  },
  {
    name: "agents.close",
    category: "agents",
    access: "write",
    description: "Close a FAP agent thread.",
    schema: z.strictObject({
      ...THREAD_SCOPE_FIELDS,
      force: z.boolean().optional(),
      graceful: z.boolean().optional(),
      wait_ms: POSITIVE_INTEGER.optional(),
    }),
  },
  {
    name: "agents.answer_request",
    category: "agents",
    access: "write",
    description: "Answer a pending approval or question request on a FAP agent thread.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      threadId: z.string(),
      requestId: z.string(),
      option_id: z.string().optional(),
      answer: z.unknown().optional(),
      comment: z.string().optional(),
      digest: z.string().optional(),
      all_scope: z.boolean().optional(),
    }),
  },
  {
    name: "agents.cancel_entity",
    category: "agents",
    access: "write",
    description: "Cancel a running entity (tool_call, terminal, or subagent) on a FAP agent thread.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      threadId: z.string(),
      entityId: z.string(),
      entity: z.enum(["tool_call", "terminal", "subagent"]),
      all_scope: z.boolean().optional(),
    }),
  },
  {
    name: "agents.sessions",
    category: "agents",
    access: "read",
    readOnly: false,
    description: "List recorded sessions for a FAP agent harness.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      harness: z.string(),
      cwd: z.string().optional(),
      cursor: z.string().optional(),
      surface: z.string().optional(),
    }),
  },

  // terminals.*
  {
    name: "terminals.list",
    category: "terminals",
    access: "read",
    readOnly: true,
    description: "List terminal panes in the current session.",
    schema: MACHINE_ONLY_SCHEMA,
  },
  {
    name: "terminals.read",
    category: "terminals",
    access: "read",
    readOnly: true,
    description: "Read visible screen or scrollback output from a terminal pane.",
    schema: z.strictObject({
      ...TERMINAL_PANE_FIELDS,
      source: z.enum(["visible", "recent", "recent_unwrapped", "detection"]).optional(),
      format: z.enum(["text", "ansi"]).optional(),
      lines: NON_NEGATIVE_INTEGER.optional(),
    }),
  },
  {
    name: "terminals.send",
    category: "terminals",
    access: "write",
    description: "Send text (and optional trailing key) to a terminal pane with optional screen expectation guard.",
    schema: z.strictObject({
      ...TERMINAL_PANE_FIELDS,
      text: z.string(),
      expect: z.string().optional(),
      key: z.string().optional(),
      delivery: z.enum(["immediate", "queue", "hold"]).optional(),
      force: z.boolean().optional(),
    }),
  },
  {
    name: "terminals.keys",
    category: "terminals",
    access: "write",
    description: "Send named keys (such as enter, esc, ctrl+c) to a terminal pane.",
    schema: z.strictObject({
      ...TERMINAL_PANE_FIELDS,
      keys: z.array(z.string()),
    }),
  },
  {
    name: "terminals.interrupt",
    category: "terminals",
    access: "write",
    description: "Send Ctrl+C to interrupt the foreground process in a terminal pane.",
    schema: z.strictObject(TERMINAL_PANE_FIELDS),
  },
  {
    name: "terminals.resize",
    category: "terminals",
    access: "write",
    description: "Resize a terminal pane border in a given direction.",
    schema: z.strictObject({
      ...TERMINAL_PANE_FIELDS,
      direction: z.enum(["left", "right", "up", "down"]),
      amount: z.number().gt(0).max(0.5).optional(),
    }),
  },
  {
    name: "terminals.rename",
    category: "terminals",
    access: "write",
    description: "Rename a terminal pane.",
    schema: z.strictObject({
      ...TERMINAL_PANE_FIELDS,
      label: z.string(),
    }),
  },
  {
    name: "terminals.close",
    category: "terminals",
    access: "write",
    description: "Close a terminal pane.",
    schema: z.strictObject(TERMINAL_PANE_FIELDS),
  },

  // workspaces.*
  {
    name: "workspaces.list",
    category: "workspaces",
    access: "read",
    readOnly: true,
    description: "List workspaces in the current session.",
    schema: MACHINE_ONLY_SCHEMA,
  },
  {
    name: "workspaces.create",
    category: "workspaces",
    access: "write",
    description: "Create a new workspace (optionally launching an agent).",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      cwd: z.string().optional(),
      label: z.string().optional(),
      agent: AGENT_LAUNCH_SCHEMA.optional(),
      first_message: z.string().optional(),
      first_message_connection: z.string().optional(),
      env: ENV.optional(),
    }),
  },
  {
    name: "workspaces.rename",
    category: "workspaces",
    access: "write",
    description: "Rename a workspace.",
    schema: z.strictObject({
      ...WORKSPACE_ID_FIELDS,
      label: z.string(),
    }),
  },
  {
    name: "workspaces.close",
    category: "workspaces",
    access: "write",
    description: "Close a workspace.",
    schema: z.strictObject({
      ...WORKSPACE_ID_FIELDS,
      closeGroup: z.boolean().optional(),
    }),
  },
  {
    name: "workspaces.create_tab",
    category: "workspaces",
    access: "write",
    description: "Create a new tab inside an existing workspace.",
    schema: z.strictObject({
      ...WORKSPACE_ID_FIELDS,
      cwd: z.string().optional(),
      label: z.string().optional(),
      agent: AGENT_LAUNCH_SCHEMA.optional(),
      first_message: z.string().optional(),
      first_message_connection: z.string().optional(),
      env: ENV.optional(),
    }),
  },
  {
    name: "workspaces.split",
    category: "workspaces",
    access: "write",
    description: "Split a pane right or down.",
    schema: z.strictObject({
      ...TERMINAL_PANE_FIELDS,
      direction: z.enum(["right", "down"]),
      focus: z.boolean().optional(),
    }),
  },
  {
    name: "workspaces.worktrees_list",
    category: "workspaces",
    access: "read",
    readOnly: true,
    description: "List git worktrees for a workspace's repository.",
    schema: z.strictObject(WORKSPACE_ID_FIELDS),
  },
  {
    name: "workspaces.worktrees_create",
    category: "workspaces",
    access: "write",
    description: "Create and open a new git worktree workspace.",
    schema: z.strictObject({
      ...WORKSPACE_ID_FIELDS,
      branch: z.string(),
      base: z.string().optional(),
      label: z.string().optional(),
      path: z.string().optional(),
      agent: AGENT_LAUNCH_SCHEMA.optional(),
    }),
  },
  {
    name: "workspaces.worktrees_remove",
    category: "workspaces",
    access: "write",
    description: "Remove a git worktree checkout.",
    schema: z.strictObject({
      ...WORKSPACE_ID_FIELDS,
      force: z.boolean().optional(),
      expectedCheckout: z.string().optional(),
      expectedGitId: z.string().optional(),
    }),
  },

  // files.*
  {
    name: "files.stat",
    category: "files",
    access: "read",
    readOnly: false,
    description: "Inspect metadata for a host file via /api/fs/stat.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      path: z.string().meta({ description: "Absolute path or pane-relative file path." }),
      paneId: z.string().optional().meta({ description: "Optional pane id used to resolve relative paths." }),
    }),
  },
  {
    name: "files.read",
    category: "files",
    access: "read",
    readOnly: false,
    description: "Read a host file via /api/fs/file with bounded size and UTF-8 or base64 encoding.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      path: z.string().meta({ description: "Absolute path or pane-relative file path." }),
      paneId: z.string().optional().meta({ description: "Optional pane id used to resolve relative paths." }),
      maxBytes: z.int().min(1).max(DEFAULT_MAX_FILE_READ_BYTES).optional().meta({
        description: `Maximum bytes to read (default and ceiling: ${DEFAULT_MAX_FILE_READ_BYTES}).`,
      }),
    }),
  },
  {
    name: "files.text",
    category: "files",
    access: "read",
    readOnly: false,
    description: "Read an editable UTF-8 text file within a pane folder via /api/fs/text.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      paneId: z.string().meta({ description: "Pane id whose folder bounds editable text reads." }),
      path: z.string().meta({ description: "File path inside the pane folder." }),
    }),
  },
  {
    name: "files.search_conversation",
    category: "files",
    access: "read",
    readOnly: true,
    description: "Search a pane's agent conversation history.",
    schema: z.strictObject({
      ...TERMINAL_PANE_FIELDS,
      query: z.string(),
      before: z.string().optional(),
      historyId: z.string().optional(),
    }),
  },
  {
    name: "files.upload_image",
    category: "files",
    access: "write",
    description: "Upload a base64-encoded image for a pane.",
    schema: z.strictObject({
      ...TERMINAL_PANE_FIELDS,
      contentType: z.string(),
      dataBase64: z.string(),
      name: z.string().optional(),
    }),
  },

  // usage.*
  {
    name: "usage.quotas",
    category: "usage",
    access: "read",
    readOnly: false,
    description: "Read Ovis subscription quota windows and status across signed-in providers.",
    schema: USAGE_SCHEMA,
  },
  {
    name: "usage.accounts",
    category: "usage",
    access: "read",
    readOnly: false,
    description: "List active and removed subscription accounts tracked by Ovis.",
    schema: USAGE_SCHEMA,
  },

  // browser.*
  {
    name: "browser.list",
    category: "browser",
    access: "read",
    readOnly: true,
    description: "List the browser panels the host keeps: web pages, each held by tabs, a PC's localhost pages and sites alike.",
    schema: MACHINE_ONLY_SCHEMA,
  },
  {
    name: "browser.open",
    category: "browser",
    access: "write",
    description: "Open any web page (http or https) as a browser panel standing beside a pane: beside paneId (place beside, the default), beside a new pane split off it (split), in a new tab of its workspace (tab), or beside { paneId } or the focused pane of { tabId }. Returns the panel, its tabId and paneId.",
    schema: z.strictObject({
      ...MACHINE_ID_PROP,
      paneId: NON_EMPTY,
      url: NON_EMPTY,
      place: z.union([
        z.enum(["beside", "split", "tab"]),
        z.strictObject({ paneId: NON_EMPTY }),
        z.strictObject({ tabId: NON_EMPTY }),
      ]).optional(),
    }),
  },
  {
    name: "browser.close",
    category: "browser",
    access: "write",
    description: "Let go of a browser panel for one tab, or close it for every tab.",
    schema: z.strictObject({
      panelId: PANEL_ID,
      tabId: NON_EMPTY.optional(),
    }),
  },
  {
    name: "browser.control",
    category: "browser",
    access: "write",
    description: "Start driving a browser panel's page as the agent in paneId (a pane of this PC), from this PC, in the agent browser's own profile (sign-ins kept) or, with fresh, an empty one gone with the control. Returns the control, its key and cdp: the page's DevTools Protocol address on this PC's loopback, for Playwright's connectOverCDP with the key in the header cdp.header.",
    schema: z.strictObject({
      panelId: PANEL_ID,
      paneId: NON_EMPTY,
      fresh: z.boolean().optional(),
    }),
  },
  {
    name: "browser.state",
    category: "browser",
    access: "read",
    readOnly: true,
    description: "Read a browser panel's control: who holds the page (agent or person), its address and title, and the last action. No image: use browser.screenshot.",
    schema: z.strictObject({ panelId: PANEL_ID }),
  },
  {
    name: "browser.navigate",
    category: "browser",
    access: "write",
    description: "Open another web page (any http or https address) in the controlled page; any other scheme is refused (browser_not_web).",
    schema: z.strictObject({
      ...BROWSER_DRIVER_FIELDS,
      url: NON_EMPTY,
    }),
  },
  {
    name: "browser.read",
    category: "browser",
    access: "write",
    description: "Read the controlled page: its text and the elements that can be clicked or typed into, each with a selector.",
    schema: z.strictObject({
      ...BROWSER_DRIVER_FIELDS,
      selector: NON_EMPTY.optional().meta({ description: "Read only this part of the page." }),
    }),
  },
  {
    name: "browser.click",
    category: "browser",
    access: "write",
    description: "Click an element of the controlled page by selector, or a point { x, y } of its 1280x800 view.",
    schema: z.strictObject({
      ...BROWSER_DRIVER_FIELDS,
      selector: NON_EMPTY.optional(),
      x: z.number().optional(),
      y: z.number().optional(),
    }),
  },
  {
    name: "browser.type",
    category: "browser",
    access: "write",
    description: "Type text into the focused element of the controlled page, or into the element selector names after clicking it.",
    schema: z.strictObject({
      ...BROWSER_DRIVER_FIELDS,
      text: NON_EMPTY,
      selector: NON_EMPTY.optional(),
      submit: z.boolean().optional().meta({ description: "Press Enter after the text." }),
    }),
  },
  {
    name: "browser.press",
    category: "browser",
    access: "write",
    description: "Press a key in the controlled page: Enter, Tab, Escape, an arrow key, ... or one character.",
    schema: z.strictObject({
      ...BROWSER_DRIVER_FIELDS,
      key: NON_EMPTY,
    }),
  },
  {
    name: "browser.scroll",
    category: "browser",
    access: "write",
    description: "Scroll the controlled page by dy (down when positive) and dx pixels.",
    schema: z.strictObject({
      ...BROWSER_DRIVER_FIELDS,
      dy: z.number(),
      dx: z.number().optional(),
    }),
  },
  {
    name: "browser.screenshot",
    category: "browser",
    access: "write",
    description: "Take a PNG of the controlled page's view (base64 in data).",
    schema: BROWSER_DRIVER_SCHEMA,
  },
  {
    name: "browser.end",
    category: "browser",
    access: "write",
    description: "End the control of the page. The panel stays open.",
    schema: BROWSER_DRIVER_SCHEMA,
  },
] as const satisfies readonly SurfaceEntrySpec[];

type SurfaceSpec = (typeof SURFACE_SPECS)[number];
export type SurfaceToolName = SurfaceSpec["name"];
export type SurfaceInputFor<Name extends SurfaceToolName> = z.output<
  Extract<SurfaceSpec, { readonly name: Name }>["schema"]
>;

/**
 * Single declarative registry of Ovis SDK operations exposed to `ovis sdk` and `ovis mcp`.
 * Every entry defines its access class (`read` vs `write`), description, and strict JSON Schema
 * generated from its Zod schema.
 */
export const OVIS_SDK_SURFACE: readonly OvisSurfaceEntry[] = SURFACE_SPECS.map((spec: SurfaceEntrySpec) => ({
  name: spec.name,
  category: spec.category,
  access: spec.access,
  ...(spec.readOnly !== undefined ? { readOnly: spec.readOnly } : {}),
  description: spec.description,
  inputSchema: toSurfaceJsonSchema(spec.schema),
}));

const SURFACE_SCHEMA_BY_NAME: ReadonlyMap<string, z.ZodType> = new Map(
  SURFACE_SPECS.map((spec) => [spec.name, spec.schema]),
);

/** Returns the runtime Zod validation schema for a registered surface tool. */
export function getSurfaceSchema<Name extends SurfaceToolName>(toolName: Name): Extract<
  SurfaceSpec,
  { readonly name: Name }
>["schema"];
export function getSurfaceSchema(toolName: string): z.ZodType | undefined;
export function getSurfaceSchema(toolName: string): z.ZodType | undefined {
  return SURFACE_SCHEMA_BY_NAME.get(toolName);
}

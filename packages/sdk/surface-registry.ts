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

const MACHINE_ID_PROP = {
  machineId: { type: "string", description: "Target machine id (defaults to local)." },
} as const;

const JOB_ID = { type: "string", minLength: 1, description: "The job ID returned on this PC." };
const JOB_READ = { category: "jobs", access: "read", readOnly: false } as const;
const JOB_BY_ID = { type: "object", required: ["id"], additionalProperties: false, properties: { ...MACHINE_ID_PROP, id: JOB_ID } } as const;

const TASK_ID = { type: "string", minLength: 1, description: "Task ID from tasks.start, tasks.assign or tasks.background." };
const TASK_PANE = { type: "string", minLength: 1, description: "Your own pane ID on this PC." };
const TASK_READ = { category: "tasks", access: "read", readOnly: false } as const;
const TASK_WRITE = { category: "tasks", access: "write" } as const;
const TASK_FIELDS = {
  from: TASK_PANE, agent: { type: "string", enum: TASK_AGENTS }, key: { type: "string", minLength: 1, maxLength: 128 },
  prompt: { type: "string", minLength: 1, maxLength: 19000 },
  parentId: { type: "string", minLength: 36, maxLength: 36, description: "Optional parent task UUID for grouping in this workspace. Grants no additional access." },
};
const TASK_LABEL = { type: "string", minLength: 1, maxLength: 80 };
const TASK_CANCEL = { type: "object", additionalProperties: false, required: ["id", "by"], properties: { id: TASK_ID, by: TASK_PANE } } as const;
const DELEGATE_TARGET = {
  type: "object", description: "The target row's target from sessions.list.",
  properties: { machineId: { type: "string" }, paneId: { type: "string" }, binding: { type: "string", minLength: 1 } },
  required: ["machineId", "paneId", "binding"], additionalProperties: false,
};

const SESSION_PANE_SCHEMA = {
  type: "object",
  properties: {
    ...MACHINE_ID_PROP,
    paneId: { type: "string", minLength: 1, description: "Agent pane id from sessions.list." },
  },
  required: ["paneId"],
  additionalProperties: false,
} as const;

const MODEL_BINDING = { type: "string", minLength: 1, description: "Binding returned by sessions.model for the displayed choices." };

const SESSION_HISTORY_SCHEMA = {
  type: "object",
  properties: {
    ...MACHINE_ID_PROP,
    workspaceId: { type: "string", minLength: 1 },
    agent: { type: "string", enum: SESSION_HISTORY_AGENTS },
    paneId: { type: "string", minLength: 1, description: "Source pane for the agent's session store." },
  },
  required: ["workspaceId", "agent"],
  additionalProperties: false,
} as const;

const AGENT_LAUNCH_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string" },
    name: { type: "string" },
    args: { type: "array", items: { type: "string" } },
  },
  required: ["kind"],
  additionalProperties: false,
} as const;

/**
 * Single declarative registry of Ovis SDK operations exposed to `ovis sdk` and `ovis mcp`.
 * Every entry defines its access class (`read` vs `write`), description, and strict JSON Schema.
 */
export const OVIS_SDK_SURFACE: readonly OvisSurfaceEntry[] = [
  // machines.*
  {
    name: "machines.list",
    category: "machines",
    access: "read",
    readOnly: true,
    description: "List machines known to the Ovis host.",
    inputSchema: {
      type: "object",
      properties: {
        verifySourceBoot: { type: "string", description: "Optional machine id whose live boot id should be verified." },
        compact: { type: "boolean", description: "Request compact agent fields in the machine roster." },
      },
      additionalProperties: false,
    },
  },

  {
    name: "machines.exec", category: "machines", access: "write",
    description: "Run argv directly on a selected herdr-core PC, with an absolute cwd and no implicit shell. Check code, timedOut and truncated. Never retry an unconfirmed command.",
    inputSchema: { type: "object", additionalProperties: false, required: ["argv", "cwd"], properties: {
      ...MACHINE_ID_PROP, argv: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 256 },
      cwd: { type: "string", minLength: 1 }, timeoutSeconds: { type: "integer", minimum: 1, maximum: EXEC_MAX_SECONDS },
    } },
  },
  {
    name: "jobs.start", category: "jobs", access: "write",
    description: "Run a long command in its own terminal on the selected PC. Keep the unique request key and job ID. Repeat the same key only for the same command.",
    inputSchema: { type: "object", additionalProperties: false, required: ["key", "argv", "cwd"], properties: {
      ...MACHINE_ID_PROP, key: { type: "string", minLength: 1, maxLength: 128 },
      argv: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 256 }, cwd: { type: "string", minLength: 1 },
    } },
  },
  {
    ...JOB_READ, name: "jobs.list", description: "List the selected PC's last known job states. Refresh a job with jobs.read.",
    inputSchema: { type: "object", additionalProperties: false, properties: MACHINE_ID_PROP },
  },
  {
    ...JOB_READ, name: "jobs.read", description: "Read a job's current state, exit status and bounded terminal output.", inputSchema: JOB_BY_ID,
  },
  {
    ...JOB_READ, name: "jobs.wait", description: "Wait for a job to finish. A timeout returns its current status and leaves it running.",
    inputSchema: { ...JOB_BY_ID, properties: { ...JOB_BY_ID.properties, waitMs: { type: "integer", minimum: 0, maximum: JOB_WAIT_MS } } },
  },
  {
    name: "jobs.cancel", category: "jobs", access: "write",
    description: "Stop only the original job terminal on the selected PC. Check the returned state.", inputSchema: JOB_BY_ID,
  },

  {
    ...TASK_WRITE, name: "tasks.start",
    description: "Open a new tab using native agent defaults and delegate once its conversation is verified. To keep an existing tab's permissions, use tasks.assign. Reuse the same key on a lost response. Follow the ID with tasks.wait.",
    inputSchema: { type: "object", additionalProperties: false, required: ["from", "agent", "key", "prompt"], properties: {
      ...TASK_FIELDS, label: TASK_LABEL,
    } },
  },
  {
    ...TASK_WRITE, name: "tasks.background",
    description: "Start a tracked FAP task on this PC only when the person chooses background execution. Select an available harness, surface and approved permission preset. Keep the same key for retries and follow the ID with tasks.wait.",
    inputSchema: { type: "object", additionalProperties: false, required: ["from", "agent", "key", "prompt", "surface", "permission"], properties: {
      ...TASK_FIELDS, label: TASK_LABEL,
      agent: { type: "string", minLength: 1, maxLength: 128, description: "Harness ID from agents.harnesses." },
      surface: { type: "string", minLength: 1, maxLength: 128, description: "Exact surface ID offered by this harness." },
      permission: { type: "string", enum: BACKGROUND_PERMISSIONS },
      model: { type: "string", minLength: 1, maxLength: 256 },
    } },
  },
  {
    ...TASK_WRITE, name: "tasks.assign",
    description: "Reuse the person's chosen idle agent with its current permissions. For each new assignment verify the workspace, terminal and intended conversation using sessions.list. A first agy turn can change the binding. If unsure, stop. Use the verified row's paneId as to and copy its full target. Follow the ID with tasks.wait.",
    inputSchema: { type: "object", additionalProperties: false, required: ["from", "agent", "key", "prompt", "to", "target"], properties: {
      ...TASK_FIELDS, borrow: { type: "string", enum: ["full-access"], description: "Only with explicit user approval. Ask the local FAP host to borrow this conversation for one task while keeping its native permissions." }, to: { type: "string", minLength: 1, description: "The selected worker pane ID." }, target: DELEGATE_TARGET,
    } },
  },
  {
    ...TASK_READ, name: "tasks.list",
    description: "List recent native and background tasks and their worker reports on this PC, newest first.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    ...TASK_READ, name: "tasks.read",
    description: "Read a task by ID, including its worker report and artifact paths when provided.",
    inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: TASK_ID } },
  },
  {
    ...TASK_READ, name: "tasks.wait",
    description: "Wait for a worker report, a request for help or an end state. Returns current state on timeout.",
    inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: {
      id: TASK_ID, waitMs: { type: "integer", minimum: 0, maximum: TASK_WAIT_MS },
    } },
  },
  {
    ...TASK_WRITE, name: "tasks.cancel",
    description: "Stop a pending native handoff or release a task already delivered. Leaves the worker and its tab running.",
    inputSchema: TASK_CANCEL,
  },
  {
    ...TASK_WRITE, name: "tasks.interrupt",
    description: "Interrupt the recorded turn of a background task you started. Leaves the FAP thread open. Check the returned state before taking over.",
    inputSchema: TASK_CANCEL,
  },
  {
    ...TASK_WRITE, name: "tasks.release",
    description: "Only after the owner confirms abandonment, release an unknown FAP task from local tracking. The worker may still run. The retry key expires after 24 hours.",
    inputSchema: TASK_CANCEL,
  },
  {
    ...TASK_WRITE, name: "tasks.report",
    description: "Report your result once, from the assigned worker pane. Artifact paths are relative to the checkout.",
    inputSchema: { type: "object", additionalProperties: false, required: ["id", "by", "outcome", "summary"], properties: {
      id: TASK_ID, by: TASK_PANE, outcome: { type: "string", enum: ["completed", "blocked", "failed"] },
      summary: { type: "string", minLength: 1, maxLength: TASK_REPORT_MAX },
      artifacts: { type: "array", maxItems: TASK_ARTIFACT_MAX, items: { type: "string", minLength: 1, maxLength: 512 } },
      uploads: { type: "array", maxItems: TASK_ARTIFACT_MAX, description: "Optional base64 file data, at most 512 KiB total. List each path in artifacts.",
        items: { type: "object", required: ["path", "base64"], additionalProperties: false,
          properties: { path: { type: "string", minLength: 1, maxLength: 512 }, base64: { type: "string" } } } },
    } },
  },
  {
    ...TASK_READ, name: "tasks.artifact",
    description: "Fetch one worker upload by task ID and exact relative path on the selected PC. Returns base64, never opens a filesystem path.",
    inputSchema: { type: "object", additionalProperties: false, required: ["id", "path"], properties: {
      ...MACHINE_ID_PROP, id: TASK_ID, path: { type: "string", minLength: 1, maxLength: 512 },
    } },
  },

  {
    name: "sessions.spawn", category: "sessions", access: "write",
    description: "Open a visible agent in a workspace on the named PC. Send the optional prompt only to its verified conversation. Check receipt and reason before following the returned pane. Never automatically retry a launch.",
    inputSchema: { type: "object", additionalProperties: false, required: ["workspaceId", "agent"], properties: {
      ...MACHINE_ID_PROP, workspaceId: { type: "string", minLength: 1 }, agent: { type: "string", enum: TASK_AGENTS },
      label: { type: "string", minLength: 1, maxLength: 80 }, prompt: { type: "string", minLength: 1, maxLength: 19000 },
    } },
  },
  {
    name: "sessions.self", category: "sessions", access: "read", readOnly: true,
    description: "Find your own local pane from HC_TERMINAL_ID or HERDR_PANE_ID and the exact working directory. Never guesses from focus.",
    inputSchema: { type: "object", additionalProperties: false, required: ["cwd"], properties: {
      terminalId: { type: "string", minLength: 1 }, paneId: { type: "string", minLength: 1 },
      cwd: { type: "string", minLength: 1 }, physicalCwd: { type: "string", minLength: 1 },
    } },
  },
  {
    name: "sessions.list",
    category: "sessions",
    access: "read",
    readOnly: true,
    description: "List native agent sessions in Ovis panes.",
    inputSchema: { type: "object", properties: MACHINE_ID_PROP, additionalProperties: false },
  },
  {
    name: "sessions.read",
    category: "sessions",
    access: "read",
    readOnly: true,
    description: "Read a page of conversation turns from an agent pane.",
    inputSchema: {
      ...SESSION_PANE_SCHEMA,
      properties: {
        ...SESSION_PANE_SCHEMA.properties,
        prompts: { type: "integer", minimum: 1, maximum: 50 },
        before: { type: "string", description: "Read the page before this cursor." },
        since: { type: "string", description: "Stop at this cursor when reading older turns." },
        from: { type: "string", description: "Poll for turns starting at this cursor." },
      },
    },
  },
  {
    name: "sessions.prompt",
    category: "sessions",
    access: "read",
    readOnly: false,
    description: "Read the current question or approval card, including its prompt id.",
    inputSchema: SESSION_PANE_SCHEMA,
  },
  {
    name: "sessions.answer",
    category: "sessions",
    access: "write",
    description: "Submit one answer to the displayed prompt. The host refuses a changed prompt.",
    inputSchema: {
      ...SESSION_PANE_SCHEMA,
      required: ["paneId", "answer"],
      properties: {
        ...SESSION_PANE_SCHEMA.properties,
        answer: {
          type: "object",
          required: ["prompt_id"],
          additionalProperties: false,
          properties: {
            prompt_id: { type: "string", minLength: 1 },
            option_index: { type: "integer", minimum: 0 },
            option_indices: { type: "array", items: { type: "integer", minimum: 0 } },
            custom_text: { type: "string" },
            step_back: { type: "boolean" },
            step_next: { type: "boolean" },
            step_index: { type: "integer", minimum: 0 },
            draft: {
              type: "object", required: ["option_indices", "custom_text"], additionalProperties: false,
              properties: { option_indices: { type: "array", items: { type: "integer", minimum: 0 } }, custom_text: { type: "string" } },
            },
          },
        },
      },
    },
  },
  {
    name: "sessions.commands",
    category: "sessions",
    access: "read",
    readOnly: false,
    description: "List the agent's slash commands, including project and user commands.",
    inputSchema: SESSION_PANE_SCHEMA,
  },
  {
    name: "sessions.model",
    category: "sessions",
    access: "read",
    readOnly: false,
    description: "Get the pane's current model, reasoning effort and available choices. This can start a model query process.",
    inputSchema: SESSION_PANE_SCHEMA,
  },
  {
    name: "sessions.set_model",
    category: "sessions",
    access: "write",
    description: "Select a model offered by sessions.model.",
    inputSchema: {
      ...SESSION_PANE_SCHEMA,
      properties: { ...SESSION_PANE_SCHEMA.properties, binding: MODEL_BINDING, model: { type: "string", minLength: 1 } },
      required: ["paneId", "model"],
    },
  },
  {
    name: "sessions.set_reasoning",
    category: "sessions",
    access: "write",
    description: "Select a reasoning effort offered by sessions.model.",
    inputSchema: {
      ...SESSION_PANE_SCHEMA,
      properties: { ...SESSION_PANE_SCHEMA.properties, binding: MODEL_BINDING, effort: { type: "string", minLength: 1 } },
      required: ["paneId", "effort"],
    },
  },
  {
    name: "sessions.send",
    category: "sessions",
    access: "write",
    description: "Submit a message immediately to the agent in an Ovis pane.",
    inputSchema: {
      ...SESSION_PANE_SCHEMA,
      properties: {
        ...SESSION_PANE_SCHEMA.properties,
        message: { type: "string", minLength: 1 },
        target: {
          type: "object", description: "Target from sessions.list. Refuse if the pane has changed.",
          properties: { machineId: { type: "string" }, paneId: { type: "string" }, binding: { type: "string", minLength: 1 } },
          required: ["machineId", "paneId", "binding"], additionalProperties: false,
        },
      },
      required: ["paneId", "message"],
    },
  },
  {
    name: "sessions.delegate",
    category: "sessions",
    access: "write",
    description: "Hand a task to the agent in another open pane of this PC (to + its target from sessions.list). "
      + "A pane with no target is refused before anything is sent: offer its Terminal. The same key never sends a task twice (kept 24 hours after the task ends).",
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string", minLength: 1, description: "Your own pane id: the delegator." },
        message: { type: "string", minLength: 1, description: "The task, as the target agent should read it." },
        key: { type: "string", minLength: 1, maxLength: 128, description: "A key of your own for this task (a UUID). Retry with the same key." },
        to: { type: "string", minLength: 1, description: "The target pane id, from sessions.list." },
        target: DELEGATE_TARGET,
      },
      required: ["from", "to", "message", "key"],
      additionalProperties: false,
    },
  },
  {
    name: "sessions.delegations",
    category: "sessions",
    access: "read",
    readOnly: false,
    description: "List the delegated tasks of this PC, of one pane (paneId) or one task (id). With since and waitMs, wait until one changed.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string", minLength: 1 },
        id: { type: "string", minLength: 1 },
        since: { type: "number", description: "The updated_at you last saw." },
        waitMs: { type: "integer", minimum: 0, maximum: 60_000 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "sessions.cancel_delegation",
    category: "sessions",
    access: "write",
    description: "Cancel a task you delegated (by: your pane id). Not typed yet: it is stopped (cancelled). Already typed: it is released, you stop waiting and the target is not touched. takeBack: you take the task over again.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        by: { type: "string", minLength: 1, description: "Your own pane id: the delegator." },
        takeBack: { type: "boolean" },
      },
      required: ["id", "by"],
      additionalProperties: false,
    },
  },
  {
    name: "sessions.history",
    category: "sessions",
    access: "read",
    readOnly: false,
    description: "List earlier sessions for an agent in a workspace's folder.",
    inputSchema: SESSION_HISTORY_SCHEMA,
  },
  {
    name: "sessions.resume",
    category: "sessions",
    access: "write",
    description: "Resume an earlier session from sessions.history. For Claude, also pass its source paneId and storeKey.",
    inputSchema: {
      ...SESSION_HISTORY_SCHEMA,
      properties: {
        ...SESSION_HISTORY_SCHEMA.properties,
        sessionId: { type: "string", minLength: 1, description: "The session id from sessions.history." },
        storeKey: { type: "string", minLength: 1, description: "The store_key from the listed session's resume.source." },
      },
      required: ["workspaceId", "agent", "sessionId"],
    },
  },

  // agents.*
  {
    name: "agents.harnesses",
    category: "agents",
    access: "read",
    readOnly: true,
    description: "List available FAP agent harnesses.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        account: { type: "boolean", description: "Include each harness's sign-in state." },
        harness: { type: "string", description: "Optional harness id filter." },
        refresh: { type: "boolean", description: "Re-query the harness past cached results." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "agents.models",
    category: "agents",
    access: "read",
    readOnly: false,
    description: "List available models for a FAP agent harness.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        harness: { type: "string", description: "Harness id (as listed by agents.harnesses)." },
        refresh: { type: "boolean", description: "Re-query the harness past cached results." },
      },
      required: ["harness"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.list",
    category: "agents",
    access: "read",
    readOnly: true,
    description: "List FAP agent threads.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        all_scope: { type: "boolean", description: "Reach every workspace's threads." },
        state: {
          type: "array",
          items: { type: "string", enum: ["running", "idle", "archived"] },
          description: "Filter by thread states (default: running and idle).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "agents.create",
    category: "agents",
    access: "write",
    description: "Create a new FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        harness: { type: "string" },
        prompt: { type: "string" },
        content: { type: "array", items: { type: "object" } },
        name: { type: "string" },
        alias: { type: "string" },
        cwd: { type: "string" },
        model: { type: "string" },
        idempotency_key: { type: "string" },
        fork_from: { type: "string" },
        surface: { type: "string" },
        reasoning: { type: "string", enum: ["off", "minimal", "low", "medium", "high", "xhigh", "max"] },
        permission_preset: { type: "string", enum: ["full-access", "auto", "accept-edits", "read-only"] },
        skills: { type: "array", items: { type: "string" } },
        add_dirs: { type: "array", items: { type: "string" } },
        extra_args: { type: "array", items: { type: "string" } },
        handover: { anyOf: [{ type: "string", enum: ["all", "none"] }, { type: "object" }] },
        memory: { anyOf: [{ type: "string", enum: ["auto"] }, { type: "object" }] },
        parent: { anyOf: [{ type: "string", enum: ["auto", "none"] }, { type: "object" }] },
        origin: { type: "object" },
        json_schema: { type: "object" },
        writes: { type: "array", items: { type: "string" } },
        checks: { type: "array", items: { type: "object" } },
        requests: { anyOf: [{ type: "string", enum: ["preset", "wait"] }, { type: "object" }] },
        config: { type: "object" },
        session: { type: "string" },
        client: { type: "object" },
        mcp_servers: { type: "array", items: { type: "object" } },
        system_prompt: { anyOf: [{ type: "string" }, { type: "object" }] },
        sender: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "agents.read",
    category: "agents",
    access: "read",
    readOnly: true,
    description: "Read a FAP agent thread's state and history.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        all_scope: { type: "boolean" },
        cursor: { type: "string" },
        max_bytes: { type: "integer", minimum: 1 },
        wait_ms: { type: "integer", minimum: 1 },
        limit: { type: "integer", minimum: 1, maximum: 200 },
        view: { type: "string", enum: ["messages", "full"] },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.send",
    category: "agents",
    access: "write",
    description: "Send a prompt or content blocks to a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        all_scope: { type: "boolean" },
        message: { type: "string" },
        content: { type: "array", items: { type: "object" } },
        delivery: { type: "string", enum: ["auto", "steer", "follow_up"] },
        expected_turn_id: { type: "string" },
        summary: { type: "string" },
        sender: { type: "string" },
        idempotency_key: { type: "string" },
        mcp_values: { type: "array", items: { type: "object" } },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.interrupt",
    category: "agents",
    access: "write",
    description: "Interrupt the active turn on a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        all_scope: { type: "boolean" },
        turn_id: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.retract",
    category: "agents",
    access: "write",
    description: "Withdraw a queued turn on a FAP agent thread before it starts.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        turn_id: { type: "string" },
        all_scope: { type: "boolean" },
        idempotency_key: { type: "string" },
      },
      required: ["threadId", "turn_id"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.set_model",
    category: "agents",
    access: "write",
    description: "Set the model (and optional provider) for a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        model: { type: "string" },
        provider: { type: "string" },
        all_scope: { type: "boolean" },
        idempotency_key: { type: "string" },
      },
      required: ["threadId", "model"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.set_reasoning",
    category: "agents",
    access: "write",
    description: "Set the reasoning effort level for a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        level: { type: "string", enum: ["off", "minimal", "low", "medium", "high", "xhigh", "max"] },
        scope: { type: "string", enum: ["session", "turn"] },
        all_scope: { type: "boolean" },
        idempotency_key: { type: "string" },
      },
      required: ["threadId", "level"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.config_get",
    category: "agents",
    access: "read",
    readOnly: false,
    description: "Get configuration options for a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        all_scope: { type: "boolean" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.config_set",
    category: "agents",
    access: "write",
    description: "Set or release (value: null) a configuration option for a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        config_id: { type: "string" },
        value: {
          anyOf: [{ type: "string" }, { type: "boolean" }, { type: "null" }],
          description: "A select option value id, boolean, or null to release a held value.",
        },
        all_scope: { type: "boolean" },
      },
      required: ["threadId", "config_id", "value"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.rename",
    category: "agents",
    access: "write",
    description: "Rename or set an alias on a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        name: { type: "string" },
        alias: { type: "string" },
        all_scope: { type: "boolean" },
        idempotency_key: { type: "string" },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.close",
    category: "agents",
    access: "write",
    description: "Close a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        all_scope: { type: "boolean" },
        force: { type: "boolean" },
        graceful: { type: "boolean" },
        wait_ms: { type: "integer", minimum: 1 },
      },
      required: ["threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.answer_request",
    category: "agents",
    access: "write",
    description: "Answer a pending approval or question request on a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        requestId: { type: "string" },
        option_id: { type: "string" },
        answer: {},
        comment: { type: "string" },
        digest: { type: "string" },
        all_scope: { type: "boolean" },
      },
      required: ["threadId", "requestId"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.cancel_entity",
    category: "agents",
    access: "write",
    description: "Cancel a running entity (tool_call, terminal, or subagent) on a FAP agent thread.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        threadId: { type: "string" },
        entityId: { type: "string" },
        entity: { type: "string", enum: ["tool_call", "terminal", "subagent"] },
        all_scope: { type: "boolean" },
      },
      required: ["threadId", "entityId", "entity"],
      additionalProperties: false,
    },
  },
  {
    name: "agents.sessions",
    category: "agents",
    access: "read",
    readOnly: false,
    description: "List recorded sessions for a FAP agent harness.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        harness: { type: "string" },
        cwd: { type: "string" },
        cursor: { type: "string" },
        surface: { type: "string" },
      },
      required: ["harness"],
      additionalProperties: false,
    },
  },

  // terminals.*
  {
    name: "terminals.list",
    category: "terminals",
    access: "read",
    readOnly: true,
    description: "List terminal panes in the current session.",
    inputSchema: {
      type: "object",
      properties: { ...MACHINE_ID_PROP },
      additionalProperties: false,
    },
  },
  {
    name: "terminals.read",
    category: "terminals",
    access: "read",
    readOnly: true,
    description: "Read visible screen or scrollback output from a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        source: { type: "string", enum: ["visible", "recent", "recent_unwrapped", "detection"] },
        format: { type: "string", enum: ["text", "ansi"] },
        lines: { type: "integer", minimum: 0 },
      },
      required: ["paneId"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.send",
    category: "terminals",
    access: "write",
    description: "Send text (and optional trailing key) to a terminal pane with optional screen expectation guard.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        text: { type: "string" },
        expect: { type: "string" },
        key: { type: "string" },
        delivery: { type: "string", enum: ["immediate", "queue", "hold"] },
        force: { type: "boolean" },
      },
      required: ["paneId", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.keys",
    category: "terminals",
    access: "write",
    description: "Send named keys (such as enter, esc, ctrl+c) to a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        keys: { type: "array", items: { type: "string" } },
      },
      required: ["paneId", "keys"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.interrupt",
    category: "terminals",
    access: "write",
    description: "Send Ctrl+C to interrupt the foreground process in a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
      },
      required: ["paneId"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.resize",
    category: "terminals",
    access: "write",
    description: "Resize a terminal pane border in a given direction.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        direction: { type: "string", enum: ["left", "right", "up", "down"] },
        amount: { type: "number", exclusiveMinimum: 0, maximum: 0.5 },
      },
      required: ["paneId", "direction"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.rename",
    category: "terminals",
    access: "write",
    description: "Rename a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        label: { type: "string" },
      },
      required: ["paneId", "label"],
      additionalProperties: false,
    },
  },
  {
    name: "terminals.close",
    category: "terminals",
    access: "write",
    description: "Close a terminal pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
      },
      required: ["paneId"],
      additionalProperties: false,
    },
  },

  // workspaces.*
  {
    name: "workspaces.list",
    category: "workspaces",
    access: "read",
    readOnly: true,
    description: "List workspaces in the current session.",
    inputSchema: {
      type: "object",
      properties: { ...MACHINE_ID_PROP },
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.create",
    category: "workspaces",
    access: "write",
    description: "Create a new workspace (optionally launching an agent).",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        cwd: { type: "string" },
        label: { type: "string" },
        agent: AGENT_LAUNCH_SCHEMA,
        first_message: { type: "string" },
        first_message_connection: { type: "string" },
        env: { type: "object", additionalProperties: { type: "string" } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.rename",
    category: "workspaces",
    access: "write",
    description: "Rename a workspace.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
        label: { type: "string" },
      },
      required: ["workspaceId", "label"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.close",
    category: "workspaces",
    access: "write",
    description: "Close a workspace.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
        closeGroup: { type: "boolean" },
      },
      required: ["workspaceId"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.create_tab",
    category: "workspaces",
    access: "write",
    description: "Create a new tab inside an existing workspace.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
        cwd: { type: "string" },
        label: { type: "string" },
        agent: AGENT_LAUNCH_SCHEMA,
        first_message: { type: "string" },
        first_message_connection: { type: "string" },
        env: { type: "object", additionalProperties: { type: "string" } },
      },
      required: ["workspaceId"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.split",
    category: "workspaces",
    access: "write",
    description: "Split a pane right or down.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        direction: { type: "string", enum: ["right", "down"] },
        focus: { type: "boolean" },
      },
      required: ["paneId", "direction"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.worktrees_list",
    category: "workspaces",
    access: "read",
    readOnly: true,
    description: "List git worktrees for a workspace's repository.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
      },
      required: ["workspaceId"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.worktrees_create",
    category: "workspaces",
    access: "write",
    description: "Create and open a new git worktree workspace.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
        branch: { type: "string" },
        base: { type: "string" },
        label: { type: "string" },
        path: { type: "string" },
        agent: AGENT_LAUNCH_SCHEMA,
      },
      required: ["workspaceId", "branch"],
      additionalProperties: false,
    },
  },
  {
    name: "workspaces.worktrees_remove",
    category: "workspaces",
    access: "write",
    description: "Remove a git worktree checkout.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        workspaceId: { type: "string" },
        force: { type: "boolean" },
        expectedCheckout: { type: "string" },
        expectedGitId: { type: "string" },
      },
      required: ["workspaceId"],
      additionalProperties: false,
    },
  },

  // files.*
  {
    name: "files.stat",
    category: "files",
    access: "read",
    readOnly: false,
    description: "Inspect metadata for a host file via /api/fs/stat.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        path: { type: "string", description: "Absolute path or pane-relative file path." },
        paneId: { type: "string", description: "Optional pane id used to resolve relative paths." },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "files.read",
    category: "files",
    access: "read",
    readOnly: false,
    description: "Read a host file via /api/fs/file with bounded size and UTF-8 or base64 encoding.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        path: { type: "string", description: "Absolute path or pane-relative file path." },
        paneId: { type: "string", description: "Optional pane id used to resolve relative paths." },
        maxBytes: {
          type: "integer",
          minimum: 1,
          maximum: DEFAULT_MAX_FILE_READ_BYTES,
          description: `Maximum bytes to read (default and ceiling: ${DEFAULT_MAX_FILE_READ_BYTES}).`,
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "files.text",
    category: "files",
    access: "read",
    readOnly: false,
    description: "Read an editable UTF-8 text file within a pane folder via /api/fs/text.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string", description: "Pane id whose folder bounds editable text reads." },
        path: { type: "string", description: "File path inside the pane folder." },
      },
      required: ["paneId", "path"],
      additionalProperties: false,
    },
  },
  {
    name: "files.search_conversation",
    category: "files",
    access: "read",
    readOnly: true,
    description: "Search a pane's agent conversation history.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        query: { type: "string" },
        before: { type: "string" },
        historyId: { type: "string" },
      },
      required: ["paneId", "query"],
      additionalProperties: false,
    },
  },
  {
    name: "files.upload_image",
    category: "files",
    access: "write",
    description: "Upload a base64-encoded image for a pane.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string" },
        contentType: { type: "string" },
        dataBase64: { type: "string" },
        name: { type: "string" },
      },
      required: ["paneId", "contentType", "dataBase64"],
      additionalProperties: false,
    },
  },

  // usage.*
  {
    name: "usage.quotas",
    category: "usage",
    access: "read",
    readOnly: false,
    description: "Read Ovis subscription quota windows and status across signed-in providers.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        refresh: { type: "boolean" },
        providers: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    },
  },
  {
    name: "usage.accounts",
    category: "usage",
    access: "read",
    readOnly: false,
    description: "List active and removed subscription accounts tracked by Ovis.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        refresh: { type: "boolean" },
        providers: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    },
  },

  // browser.*
  {
    name: "browser.list",
    category: "browser",
    access: "read",
    readOnly: true,
    description: "List the browser panels the host keeps: web pages, each held by tabs, a PC's localhost pages and sites alike.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser.open",
    category: "browser",
    access: "write",
    description: "Open any web page (http or https) as a browser panel standing beside a pane: beside paneId (place beside, the default), beside a new pane split off it (split), in a new tab of its workspace (tab), or beside { paneId } or the focused pane of { tabId }. Returns the panel, its tabId and paneId.",
    inputSchema: {
      type: "object",
      properties: {
        ...MACHINE_ID_PROP,
        paneId: { type: "string", minLength: 1 },
        url: { type: "string", minLength: 1 },
        place: {
          anyOf: [
            { type: "string", enum: ["beside", "split", "tab"] },
            { type: "object", properties: { paneId: { type: "string", minLength: 1 } }, required: ["paneId"], additionalProperties: false },
            { type: "object", properties: { tabId: { type: "string", minLength: 1 } }, required: ["tabId"], additionalProperties: false },
          ],
        },
      },
      required: ["paneId", "url"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.close",
    category: "browser",
    access: "write",
    description: "Let go of a browser panel for one tab, or close it for every tab.",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
        tabId: { type: "string", minLength: 1 },
      },
      required: ["panelId"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.control",
    category: "browser",
    access: "write",
    description: "Start driving a browser panel's page as the agent in paneId (a pane of this PC), from this PC, in the agent browser's own profile (sign-ins kept) or, with fresh, an empty one gone with the control. Returns the control, its key and cdp: the page's DevTools Protocol address on this PC's loopback, for Playwright's connectOverCDP with the key in the header cdp.header.",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
        paneId: { type: "string", minLength: 1 },
        fresh: { type: "boolean" },
      },
      required: ["panelId", "paneId"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.state",
    category: "browser",
    access: "read",
    readOnly: true,
    description: "Read a browser panel's control: who holds the page (agent or person), its address and title, and the last action. No image: use browser.screenshot.",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
      },
      required: ["panelId"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.navigate",
    category: "browser",
    access: "write",
    description: "Open another web page (any http or https address) in the controlled page; any other scheme is refused (browser_not_web).",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
        controlKey: { type: "string", minLength: 1, description: "The key browser.control returned. Keep it to this task: never in a file or a log." },
        url: { type: "string", minLength: 1 },
      },
      required: ["panelId", "controlKey", "url"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.read",
    category: "browser",
    access: "write",
    description: "Read the controlled page: its text and the elements that can be clicked or typed into, each with a selector.",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
        controlKey: { type: "string", minLength: 1, description: "The key browser.control returned. Keep it to this task: never in a file or a log." },
        selector: { type: "string", minLength: 1, description: "Read only this part of the page." },
      },
      required: ["panelId", "controlKey"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.click",
    category: "browser",
    access: "write",
    description: "Click an element of the controlled page by selector, or a point { x, y } of its 1280x800 view.",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
        controlKey: { type: "string", minLength: 1, description: "The key browser.control returned. Keep it to this task: never in a file or a log." },
        selector: { type: "string", minLength: 1 },
        x: { type: "number" },
        y: { type: "number" },
      },
      required: ["panelId", "controlKey"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.type",
    category: "browser",
    access: "write",
    description: "Type text into the focused element of the controlled page, or into the element selector names after clicking it.",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
        controlKey: { type: "string", minLength: 1, description: "The key browser.control returned. Keep it to this task: never in a file or a log." },
        text: { type: "string", minLength: 1 },
        selector: { type: "string", minLength: 1 },
        submit: { type: "boolean", description: "Press Enter after the text." },
      },
      required: ["panelId", "controlKey", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.press",
    category: "browser",
    access: "write",
    description: "Press a key in the controlled page: Enter, Tab, Escape, an arrow key, ... or one character.",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
        controlKey: { type: "string", minLength: 1, description: "The key browser.control returned. Keep it to this task: never in a file or a log." },
        key: { type: "string", minLength: 1 },
      },
      required: ["panelId", "controlKey", "key"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.scroll",
    category: "browser",
    access: "write",
    description: "Scroll the controlled page by dy (down when positive) and dx pixels.",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
        controlKey: { type: "string", minLength: 1, description: "The key browser.control returned. Keep it to this task: never in a file or a log." },
        dy: { type: "number" },
        dx: { type: "number" },
      },
      required: ["panelId", "controlKey", "dy"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.screenshot",
    category: "browser",
    access: "write",
    description: "Take a PNG of the controlled page's view (base64 in data).",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
        controlKey: { type: "string", minLength: 1, description: "The key browser.control returned. Keep it to this task: never in a file or a log." },
      },
      required: ["panelId", "controlKey"],
      additionalProperties: false,
    },
  },
  {
    name: "browser.end",
    category: "browser",
    access: "write",
    description: "End the control of the page. The panel stays open.",
    inputSchema: {
      type: "object",
      properties: {
        panelId: { type: "string", minLength: 1, description: "Browser panel id from browser.list or browser.open." },
        controlKey: { type: "string", minLength: 1, description: "The key browser.control returned. Keep it to this task: never in a file or a log." },
      },
      required: ["panelId", "controlKey"],
      additionalProperties: false,
    },
  },
];

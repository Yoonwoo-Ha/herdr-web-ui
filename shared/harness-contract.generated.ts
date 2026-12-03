/** Generated from shared/harness-contract.schema.json by bun run generate:types. */

export interface FapContentBlock {
  _meta?: Record<string, unknown>;
  annotations?: {
    audience?: ("assistant" | "user" | (string & {}))[];
    last_modified?: string;
    priority?: number;
  };
  data?: string;
  description?: string;
  mime_type?: string;
  name?: string;
  resource?: unknown;
  size?: number;
  text?: string;
  title?: string;
  type: string;
  uri?: string;
}

export interface Machine {
  id: string;
  name: string;
  online: boolean;
  reach: "address" | "hc-ssh" | "hc-via" | "local" | "relay" | (string & {});
  versions: {
    hc?: string;
    herdr?: string;
    ovis?: string;
  };
}

export interface Harness {
  capabilities: Capabilities;
  external?: {
    default_model?: string;
    label: string;
    usage: "none" | "tokens" | "tokens+cost" | (string & {});
  };
  installed: boolean | null;
  kind: string;
  presets?: ("accept-edits" | "auto" | "full-access" | "read-only" | (string & {}))[];
  signed_in: boolean | null;
  tier?: "A" | "B" | "C" | null | (string & {});
  version: string | null;
}

export interface Capabilities {
  acp_protocol: number | null;
  approvals: ("acp" | "hook" | "keys" | (string & {}))[];
  browser_tool: boolean;
  drive: Wire[];
  images: boolean;
  level: "structured" | "terminal" | (string & {});
  memory_tool: boolean;
  model_switch: "launch" | "none" | "session" | (string & {});
  resume: boolean;
  slash_commands: boolean;
  subagents: boolean;
  tool_delivery: ("mcp" | "shell" | (string & {}))[];
  transcript: "acp" | "file" | "none" | (string & {});
  turn_end: "none" | "strong" | "weak" | (string & {});
  turn_end_from: EndFrom[];
}

export interface AuditRecord {
  asked_by?: string;
  at: string;
  child: string;
  harness: string;
  id: string;
  machine: string;
  parent: string;
  principal: "agent" | "device" | "pane" | "pc" | (string & {});
  refusal?: RefusalCode;
  run: string;
  stop_reason: string | null;
  turn_id: string | null;
  verb: "answer" | "approve" | "claim" | "close" | "interrupt" | "model" | "open" | "report" | "send" | "start" | "stop" | "turn" | (string & {});
  via: Wire;
}

export interface PresetLaunch {
  args: string[];
  pinned: string;
}

export interface Receipt {
  at: string;
  delivery: "confirmed" | "started" | "typed" | (string & {});
  duplicate: boolean;
  id: string;
  key: string | null;
  session: string;
  turn_id: string | null;
  verb: "answer" | "close" | "interrupt" | "open" | "send" | (string & {});
  via: Wire;
}

export type Wire = "acp" | "fap" | "sdk" | "terminal" | (string & {});

export type EndFrom = "acp" | "fap" | "hook" | "process" | "reader" | "screen" | "sdk" | "terminal" | (string & {});

export interface Screen {
  cols: number;
  rows: number;
  text: Untrusted;
}

export interface TranscriptPage {
  items: SessionUpdate[];
  next: string | null;
}

export interface SessionUpdate {
  text: Untrusted;
  type: "agent_message_chunk" | "agent_thought_chunk" | "plan" | "tool_call" | "user_message_chunk" | (string & {});
}

export interface Refusal {
  error: {
    code: RefusalCode;
    message: string;
  };
}

export type Scope = "send" | "start" | "start_elsewhere" | "view" | (string & {});

export type RefusalCode = "ancestor_target" | "approval_required" | "bad_request" | "busy" | "depth_exceeded" | "not_granted" | "not_owner" | "queue_full" | "rate_limited" | "self_target" | "start_failed" | "taken_over" | "time_limit" | "tools_off" | "unavailable" | "unknown_contract" | "unknown_session" | "unsupported" | "waiting_human" | (string & {});

export interface Untrusted {
  from: string;
  text: string;
  truncated?: true;
  untrusted: true;
}

export interface PlaceRef {
  tab_id: string;
  workspace_id: string;
}

export type Place = {
  in: "other" | "parent" | (string & {});
} | {
  name?: string;
  tab?: string;
  workspace: string;
};

export interface SessionRef {
  address: string;
  agent_session_id: string | null;
  drive: Wire;
  harness: string;
  lead?: boolean;
  machine: string;
  mode?: "accept-edits" | "auto" | "ordinary" | "write" | (string & {});
  owner: "agent" | null | "user" | (string & {});
  parent: string | null;
  place: PlaceRef | null;
  real_tui: "attached" | "handoff" | "none" | (string & {});
  started_by: "agent" | "human" | (string & {});
  tier: "A" | "B" | "C" | (string & {});
  uid: string | null;
  version?: string;
}

export interface SessionState {
  on?: "approval" | "auth" | "question" | (string & {});
  question?: ChildQuestion;
  state: "done" | "gone" | "idle" | "waiting_human" | "waiting_parent" | "working" | (string & {});
  turn: number | null;
}

export interface ChildQuestion {
  accepts_text: boolean;
  choices: Untrusted[];
  id: string;
  multiple: boolean;
  prompt: Untrusted;
}

export interface FapRequest {
  approval_kind?: "command" | "file_change" | "other" | "permission" | "question" | (string & {});
  blocking: true;
  options?: ({
    name: string;
    option_id: string;
    option_kind?: "allow_always" | "allow_once" | "reject_always" | "reject_once" | (string & {});
  })[];
  ovis: {
    accepts_text?: boolean;
    description?: Untrusted;
    multiple?: boolean;
    options?: Untrusted[];
    question?: ChildQuestion;
    title?: Untrusted;
  };
  request_id: string;
  request_kind: "elicitation" | "permission" | (string & {});
  title: string;
}

export interface SendAccepted {
  accepted: true;
  duplicate: boolean;
  key: string | null;
  turn_id: string;
}

export interface FapEvent {
  at: string;
  end_from?: EndFrom;
  epoch: string;
  report_id?: number;
  seq: number;
  session: string;
  state?: SessionState;
  stop_reason?: string;
  turn_end?: "strong" | "weak" | (string & {});
  turn_id?: string;
  type: "claimed" | "report" | "session_closed" | "session_opened" | "state" | "turn_ended" | "turn_started" | (string & {});
}

export interface MissedSession {
  report_id?: number;
  session: string;
  state: SessionState;
  turn_id: string | null;
}

export interface AgentDescription {
  fap?: 1;
  id: string;
  label?: string;
  wires: AgentWire[];
}

export type AgentWire = AcpWire | TerminalWire | FapWire;

export interface FapWire {
  command: string[];
  default_model?: string;
  env?: Record<string, string>;
  resume?: boolean;
  steer?: boolean;
  usage?: "none" | "tokens" | "tokens+cost" | (string & {});
  wire: "fap";
}

export interface VersionWindow {
  below: string;
  from: string;
}

export interface AcpWire {
  command: {
    adapter?: {
      agent_path_env: string;
      binary: string;
      installed_by: "user";
    };
    args: string[];
    binary: string;
  };
  config_options?: Record<string, unknown>[];
  env?: Record<string, string>;
  modes: {
    full_access?: string[];
    none?: true;
    ordinary?: string;
  };
  note?: string;
  own_daemon?: {
    folder_env: string;
    socket_arg: string;
    socket_env: string;
    stop_args: string[];
  };
  session_meta?: Record<string, unknown>;
  set_mode?: string;
  tested?: {
    adapter?: VersionWindow;
    agent?: VersionWindow;
  };
  wire: "acp";
}

export interface TerminalWire {
  approvals?: {
    hook?: string;
    server?: "codex" | (string & {});
  };
  input: {
    box: "agent" | "claude" | (string & {});
    max_chars: number;
    multiline?: "bracketed" | (string & {});
    refuse_prefixes: string[];
  };
  interrupt: null | {
    only_when: "working";
  };
  launch: {
    binary: string;
    fork_args?: string[];
    mode_args: string[];
    preset_args?: {
      "accept-edits"?: PresetLaunch;
      auto?: PresetLaunch;
    };
    resume_args?: string[];
    via?: "codex-server" | (string & {});
    write_args?: string[];
  };
  mode: {
    none?: true;
    pinned?: string;
    told_by?: "hook" | (string & {});
  };
  note?: string;
  screen_end?: null;
  sdk?: "codex-server" | "opencode-service" | (string & {});
  tested: {
    agent: VersionWindow;
    multiline?: VersionWindow;
    sdk?: VersionWindow;
  };
  transcript: null | {
    reader: string;
  };
  turn_end: EndFrom[];
  wire: "terminal";
}

export type InterruptOutcome = "already_ended" | "exited" | "still_working" | "stopped" | "unknown" | (string & {});

export interface TurnResult {
  answer_from: "acp" | "fap" | null | "reader" | "sdk" | "terminal" | (string & {});
  end_from: EndFrom;
  error: Untrusted | null;
  failures?: number;
  fidelity: "derived" | "exact" | "guess" | (string & {});
  final_message: Untrusted | null;
  model: string | null;
  stop_reason: "cancelled" | "end_turn" | "gone" | "max_tokens" | "max_turn_requests" | "refusal" | "unknown" | (string & {});
  structured_error?: string;
  structured_output?: unknown;
  turn_end: "strong" | "weak" | (string & {});
  turn_id: string | null;
  usage: {
    cache_read_tokens?: number;
    cost?: {
      amount: number;
      currency: string;
    };
    cost_usd?: number;
    input_tokens?: number;
    output_tokens?: number;
    thinking_tokens?: number;
    tokens?: number;
  } | null;
}

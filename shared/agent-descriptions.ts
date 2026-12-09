import agy from "./agents/agy.json";
import claude from "./agents/claude.json";
import codex from "./agents/codex.json";
import copilot from "./agents/copilot.json";
import gemini from "./agents/gemini.json";
import gjc from "./agents/gjc.json";
import kimi from "./agents/kimi.json";
import kiro from "./agents/kiro.json";
import omo from "./agents/omo.json";
import omp from "./agents/omp.json";
import opencode from "./agents/opencode.json";
import pi from "./agents/pi.json";
import primeAgent from "./agents/prime-agent.json";
import qwen from "./agents/qwen.json";

export interface VersionWindow {
  below: string;
  from: string;
}

export interface PresetLaunch {
  args: string[];
  pinned: string;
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
  turn_end: string[];
  wire: "terminal";
}

export interface FapWire {
  command: string[];
  default_model?: string;
  env?: Record<string, string>;
  resume?: boolean;
  steer?: boolean;
  usage?: "none" | "tokens" | "tokens+cost" | (string & {});
  wire: "fap";
}

export type AgentWire = AcpWire | TerminalWire | FapWire;

export interface AgentDescription {
  fap?: 1;
  id: string;
  label?: string;
  wires: AgentWire[];
}

/**
 * Per-agent capability descriptions in `shared/agents/`, keyed by catalog id.
 */
export const AGENT_DESCRIPTIONS: readonly AgentDescription[] = [claude, codex, copilot, opencode, agy, gjc, gemini, kiro, kimi, qwen, primeAgent, omo, omp, pi] as AgentDescription[];

const byId = new Map(AGENT_DESCRIPTIONS.map(description => [description.id, description]));
export const acpWire = (id: string): AcpWire | null => (byId.get(id)?.wires.find(wire => wire.wire === "acp") as AcpWire | undefined) ?? null;
export const modeHeld = (wire: TerminalWire): boolean => wire.mode.pinned !== undefined || wire.mode.told_by !== undefined || wire.mode.none === true;
export const terminalWire = (id: string): TerminalWire | null => (byId.get(id)?.wires.find(wire => wire.wire === "terminal") as TerminalWire | undefined) ?? null;

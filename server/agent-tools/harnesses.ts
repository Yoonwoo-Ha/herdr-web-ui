import { realpathSync } from "node:fs";
import { delimiter, isAbsolute } from "node:path";
import { isBrowserToolAgent } from "../../shared/browser-tools.ts";
import { isRecord, UNASKED_HARNESSES } from "../../shared/harness-tool.ts";
import { acpWire, modeHeld, terminalWire } from "../../shared/agent-descriptions.ts";
import { meetsMinVersion } from "../../shared/agent-catalog.ts";
import type { Capabilities, SessionRef, VersionWindow } from "../../shared/harness-contract.generated.ts";
import type { ConversationResponse } from "../../shared/protocol.ts";
import type { AcpSpec } from "./fap-specs.ts";

type ReaderAgent = ConversationResponse["source"] extends infer S ? S extends `${infer A}-transcript` ? A : never : never;
const READER_AGENTS: ReadonlySet<string> = new Set<ReaderAgent>(["dsh", "kiro", "copilot", "grok", "agy", "muse", "letta", "kimi", "claude", "omp", "omo", "gjc", "pi", "cmd", "codex", "devin", "opencode", "hermes"]);
/** A terminal session's tier (FAP design, section 8): B when Ovis reads the agent's transcript file, else C (the screen only). */
export const terminalTier = (kind: string): SessionRef["tier"] => READER_AGENTS.has(kind) ? "B" : "C";

export interface HarnessCommand {
  readonly argv: readonly string[];
  readonly env?: Record<string, string>;
  readonly sessionMeta?: unknown;
  readonly configOptions?: readonly unknown[];
  /** A mode set with `session/set_mode` once the session opens, for a harness whose opening report is not its mode */
  readonly setMode?: string;
  /**
   * For an agent whose ACP mode is a client of a daemon it starts and that outlives it: the child gets a daemon of its
   * own on a socket in its private folder, passed after `socketArg`, and once the child has ended `stop` runs with the
   * socket and that folder in `socketEnv` and `folderEnv` (AcpStart.ownDaemon).
   */
  readonly ownDaemon?: OwnDaemon;
}
export interface OwnDaemon { readonly socketArg: string; readonly stop: readonly string[]; readonly socketEnv: string; readonly folderEnv: string }
/** The file a link on PATH names, or null once it is gone. */
const resolved = (path: string | null): string | null => {
  try { return path && realpathSync(path); } catch { return null; }
};
const onPath = (binary: string, path = process.env["PATH"]): string | null => resolved(Bun.which(binary, { PATH: path }));

/** The ACP launch on this PC, from a built-in description or a validated attachment. */
export function resolveHarness(kind: string, spec?: AcpSpec): HarnessCommand | null {
  const wire = acpWire(kind);
  if (spec?.id === kind && !wire) {
    const [binary, ...args] = spec.command;
    // The caller chooses cwd, not where the spec's executable is looked up.
    const path = (spec.env?.PATH ?? process.env["PATH"] ?? "").split(delimiter).filter(isAbsolute).join(delimiter);
    const program = onPath(binary, path);
    const setMode = spec.acp.presets?.["read-only"]?.mode;
    return program ? { argv: [program, ...args], ...(spec.env && { env: spec.env }), ...(setMode && { setMode }) } : null;
  }
  if (!wire) return null;
  const adapter = wire.command.adapter;
  const program = onPath(wire.command.binary);
  const agent = adapter ? onPath(kind) : program;
  if (!program || !agent) return null;
  const env = { ...wire.env, ...(adapter && { [adapter.agent_path_env]: agent }) };
  const daemon = wire.own_daemon;
  return {
    argv: [program, ...wire.command.args],
    ...(Object.keys(env).length > 0 && { env }),
    ...(wire.session_meta && { sessionMeta: wire.session_meta }),
    ...(wire.config_options && { configOptions: wire.config_options }),
    ...(wire.set_mode && { setMode: wire.set_mode }),
    ...(daemon && { ownDaemon: { socketArg: daemon.socket_arg, stop: [program, ...daemon.stop_args], socketEnv: daemon.socket_env, folderEnv: daemon.folder_env } }),
  };
}

/** Report the harness version, not the adapter version. */
export const harnessVersionExecutable = (kind: string, command: HarnessCommand): string | undefined => {
  const adapter = acpWire(kind)?.command.adapter;
  return adapter ? command.env?.[adapter.agent_path_env] : command.argv[0];
};

// ACP mode ids from the description files (`modes`), not permission settings. Some harnesses can pre-approve actions
// in their ordinary modes without exposing an all-access mode on the wire: their files name the full-access ones only.
/**
 * What a child of a harness without permission modes (UNASKED_HARNESSES) is expected to report instead of a mode: the
 * keeper takes it only while the agent reports no mode at all (crates/acp-keeper, `permits_tool_mode`).
 */
export const NO_MODES = "_keeper/no-modes";
/** Modes named by wider presets, including the agent's config option of category `mode`. */
export function widerAcpModes(spec: AcpSpec, options: readonly unknown[]): string[] {
  const ids = new Set(["mode"]);
  for (const option of options) {
    if (isRecord(option) && option.category === "mode" && typeof option.id === "string") ids.add(option.id);
  }
  return (["full-access", "accept-edits", "auto"] as const).flatMap(name => {
    const preset = spec.acp.presets?.[name];
    return [preset?.mode, ...[...ids].map(id => preset?.config?.[id])].filter((v): v is string => typeof v === "string" && v !== "");
  });
}
export function allowsDelegatedMode(kind: string, mode: string, wider?: readonly string[]): boolean {
  // an attached agent must tell its mode: only the built-in harnesses listed as unasked may start without one
  if (wider) return mode !== NO_MODES && !wider.includes(mode);
  if (UNASKED_HARNESSES.includes(kind) || mode === NO_MODES) return UNASKED_HARNESSES.includes(kind) && mode === NO_MODES;
  const modes = acpWire(kind)?.modes;
  if (modes?.ordinary !== undefined) return mode === modes.ordinary;
  return modes?.full_access?.includes(mode) !== true;
}

/** Whether `version` lies in a tested window: from its first measured version, below the first not measured. */
const inWindow = (version: string, window: VersionWindow): boolean => meetsMinVersion(version, window.from) && !meetsMinVersion(version, window.below);
type Tier = SessionRef["tier"];
const lower = (tier: Tier): Tier => tier === "A" ? "B" : "C";
/** Whether `version` is one the wire was measured on: a window for the agent's own version, where the file names one. */
function tested(window: VersionWindow | undefined, version: string | null): boolean {
  return window !== undefined && version !== null && inWindow(version, window);
}
/** Whether the terminal wire's structured side channel (the Codex server, the OpenCode service) serves this version. */
export const sdkServes = (kind: string, version: string | null): boolean => {
  const wire = terminalWire(kind);
  return wire?.sdk !== undefined && tested(wire.tested.sdk, version);
};

/**
 * A new child's tier on this PC (FAP design 8): its wire's own, one lower when the agent's version is outside the
 * window its file says was measured. An ACP wire measured only through its adapter (whose version Ovis does not read)
 * keeps its tier; a wire never measured at all drops one.
 */
export function childTier(kind: string, drive: "acp" | "terminal", version: string | null, served = true): Tier {
  if (drive === "acp") {
    const window = acpWire(kind)?.tested;
    const measured = window?.agent ? tested(window.agent, version) : window?.adapter !== undefined;
    return measured ? "A" : lower("A");
  }
  const wire = terminalWire(kind);
  // a child on its own server only where it runs on one (`served`: the launch went through it)
  const own: Tier = served && sdkServes(kind, version) ? "A" : wire?.transcript ? "B" : "C";
  return tested(wire?.tested.agent, version) ? own : lower(own);
}

/** Whether Ovis can open `kind` as its real TUI for an agent here: a terminal wire whose mode is pinned, told or absent, and its binary. */
export function terminalOpens(kind: string): boolean {
  const wire = terminalWire(kind);
  return wire !== null && modeHeld(wire) && onPath(wire.launch.binary) !== null;
}

/** Whether a child of `kind` can go on in a copy of another child's session here: its terminal launch forks one. */
export const harnessForks = (kind: string): boolean => terminalWire(kind)?.launch.fork_args !== undefined && terminalOpens(kind);

/**
 * The FAP presets a harness's child can be opened with here: its ordinary mode (read-only), the write mode its launch
 * pins (full-access), and the presets whose own mode its launch pins (accept-edits, auto). The wider ones are a lead's.
 */
export function harnessPresets(kind: string): string[] {
  // an agent that runs every action without asking has no mode a preset could name
  if (UNASKED_HARNESSES.includes(kind)) return [];
  const wire = terminalWire(kind);
  if (!wire || !terminalOpens(kind)) return ["read-only"];
  return ["read-only", ...(wire.launch.write_args && !wire.mode.told_by ? ["full-access"] : []), ...Object.keys(wire.launch.preset_args ?? {})];
}

/**
 * What `agent_harnesses` announces for one harness on this PC, built in this one place: its description file (what
 * could work) intersected with what Ovis can prove here (an ACP launch it resolves, a TUI it can open with its mode
 * held, an approval hook the hub handles, the agent's version inside a measured window, the browser tool). A flag that
 * is not proven reports its safe value (docs/harness-contract.md, "Capability flags"); `turn_end` is the best end a
 * proven path always gives, never the best it sometimes gives.
 */
export function harnessCapabilities(kind: string, hasHook: boolean, version: string | null = null, spec?: AcpSpec): Capabilities {
  const acp = resolveHarness(kind, spec) !== null, browser = isBrowserToolAgent(kind);
  const wire = terminalOpens(kind) ? terminalWire(kind) : null;
  const sdk = wire !== null && sdkServes(kind, version);
  const from = wire === null ? [] : wire.turn_end.filter(source => source === "sdk" ? sdk : source === "hook" ? hasHook : source !== "screen");
  const ends = [...new Set([...(acp ? ["acp" as const] : []), ...from])];
  return {
    drive: [...(acp ? ["acp" as const] : []), ...(wire ? ["terminal" as const] : [])], level: acp || sdk ? "structured" : "terminal", acp_protocol: acp ? 1 : null,
    approvals: ["keys", ...(hasHook ? ["hook"] : []), ...(acp ? ["acp"] : [])], transcript: acp ? "acp" : wire?.transcript ? "file" : "none",
    // a terminal wire always may give a weak end (a task typed before its server knows the thread, a server that is down)
    turn_end: acp ? "strong" : ends.length ? "weak" : "none", turn_end_from: ends,
    model_switch: "none", resume: wire?.launch.resume_args !== undefined, images: false, slash_commands: false, subagents: false, tool_delivery: browser || acp ? ["mcp", "shell"] : [],
    browser_tool: browser, memory_tool: false,
  };
}

/** The best tier a new child of `kind` gets on this PC, by the first wire that opens here (FAP design 9.1), or null for none. */
export function harnessTier(kind: string, version: string | null): Tier | null {
  return resolveHarness(kind) !== null ? childTier(kind, "acp", version) : terminalOpens(kind) ? childTier(kind, "terminal", version) : null;
}

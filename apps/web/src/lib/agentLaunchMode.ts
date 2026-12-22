import {
  agentPermissionArgs, hasNoControlCharacters, launchModeArgs, AGENT_PERMISSIONS, CLAUDE_EFFORTS, CLAUDE_LAUNCH_MODES, CLAUDE_ULTRACODE_SETTINGS, CODEX_EFFORTS,
  CODEX_LAUNCH_MODES, DSH_EFFORTS, MODEL_NAME, PERMISSION_ON,
  type AgentPermission, type ClaudeLaunchMode, type CodexLaunchMode,
} from "../../../../packages/protocol/launch-rules.ts";
import type { Translate } from "./i18n.ts";

export { AGENT_PERMISSIONS, CLAUDE_EFFORTS, CLAUDE_LAUNCH_MODES, CODEX_EFFORTS, CODEX_LAUNCH_MODES, PERMISSION_ON };
export type { AgentPermission, ClaudeLaunchMode, CodexLaunchMode };

/** each agent's choice by its kind; an agent absent adds no flag, as before */
export type AgentPermissions = Readonly<Record<string, string>>;

/**
 * The permission choices a launch of this agent takes, labelled (Settings → Permissions and the new workspace, tab and
 * worktree dialogs): Claude Code's modes, Codex's presets, another agent's flag values; null where Ovis sets none.
 */
export function permissionOptions(kind: string, t: Translate): { value: string; label: string }[] | null {
  if (kind === "claude") return CLAUDE_LAUNCH_MODES.map((mode) => ({ value: mode, label: claudeModeName(mode, t) }));
  if (kind === "codex") return CODEX_LAUNCH_MODES.map((mode) => ({ value: mode, label: codexModeName(mode, t) }));
  const permission = Object.hasOwn(AGENT_PERMISSIONS, kind) ? AGENT_PERMISSIONS[kind]! : null;
  if (permission === null) return null;
  return [{ value: "", label: t("Agent default") }, ...(permission.kind === "switch" ? [{ value: PERMISSION_ON, label: t("Run without asking") }] : permission.modes.map((mode) => ({ value: mode, label: mode })))];
}

export function claudeModeName(mode: ClaudeLaunchMode, t: Translate): string {
  return mode === "acceptEdits" ? t("Accept edits") : mode === "auto" ? t("Auto") : mode === "plan" ? t("Plan")
    : mode === "dontAsk" ? t("Don't ask") : mode === "bypassPermissions" ? t("Bypass permissions") : t("Agent default");
}
export function codexModeName(mode: CodexLaunchMode, t: Translate): string {
  return mode === "readOnly" ? t("Read only") : mode === "auto" ? t("Auto") : mode === "fullAccess" ? t("Full access") : t("Agent default");
}

/** the value that skips asking for an agent of AGENT_PERMISSIONS */
export function skipPermission(permission: AgentPermission): string {
  return permission.kind === "switch" ? PERMISSION_ON : permission.skip;
}

/** a stored choice kept only where AGENT_PERMISSIONS takes it: anything else would start an agent on a flag nobody chose */
export function sanitizeAgentPermissions(value: unknown): AgentPermissions {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([kind, choice]) => agentPermissionArgs(kind, choice).length > 0));
}

export interface LaunchModes {
  claudeLaunchMode: ClaudeLaunchMode;
  codexLaunchMode: CodexLaunchMode;
  agentPermissions: AgentPermissions;
}

/** the permission an agent starts with from Settings: Claude Code's mode, Codex's preset, another agent's choice ("" for none) */
export function savedPermission(modes: LaunchModes, kind: string): string {
  return kind === "claude" ? modes.claudeLaunchMode : kind === "codex" ? modes.codexLaunchMode : modes.agentPermissions[kind] ?? "";
}

/** the modes with one launch's own choice for its agent (New workspace, New tab, New worktree); null keeps the saved one */
export function withPermission(modes: LaunchModes, kind: string, choice: string | null): LaunchModes {
  if (choice === null) return modes;
  if (kind === "claude") return { ...modes, claudeLaunchMode: CLAUDE_LAUNCH_MODES.find((mode) => mode === choice) ?? modes.claudeLaunchMode };
  if (kind === "codex") return { ...modes, codexLaunchMode: CODEX_LAUNCH_MODES.find((mode) => mode === choice) ?? modes.codexLaunchMode };
  const { [kind]: _dropped, ...others } = modes.agentPermissions;
  return { ...modes, agentPermissions: choice === "" ? others : { ...others, [kind]: choice } };
}

export interface LaunchCapabilities {
  readonly model: boolean;
  readonly efforts: readonly string[];
  /** the flag an effort level goes after; `--effort` where unset (Codex's is its `-c` override) */
  readonly effortFlag?: string;
  /** Claude Code's Ultracode switch goes on the command line as one inline `--settings` object */
  readonly ultracode: boolean;
  /**
   * the first prompt goes on the command line after an end-of-options separator, which the agent's
   * parser verifiably takes as the prompt and never as a subcommand or a flag; otherwise the bridge
   * queues the message for the agent's first ready turn (POST .../create `first_message`)
   */
  readonly positionalPrompt: boolean;
}

const NO_CAPABILITIES: LaunchCapabilities = { model: false, efforts: [], ultracode: false, positionalPrompt: false };

const MODEL_ONLY: LaunchCapabilities = { ...NO_CAPABILITIES, model: true };

const CAPABILITIES: Readonly<Record<string, LaunchCapabilities>> = {
  // `claude "query"` starts an interactive session with that prompt; `--model` takes an alias (sonnet,
  // opus, haiku) or a full name; `--effort` a level (code.claude.com/docs/en/cli-reference, 2026-10-20).
  // The prompt never goes on its command line: Claude Code's parser (commander) dispatches the first
  // operand to a subcommand of that name even after `--` (commander's parseOptions pushes what follows
  // `--` to the operands, and _parseCommand dispatches operands[0]); verified on claude 2.1.304 in an
  // isolated HOME on 2026-10-20: `claude -- update` ran the updater, while `claude -- --help` and
  // `claude -- '-p x'` were prompts. So a first message for Claude Code is the bridge's pending message.
  // Ultracode is a setting, not a level, since 2.1.284 (packages/protocol/launch-rules.ts CLAUDE_EFFORTS). Its key in
  // 2.1.311's settings schema: "Enable ultracode for the session: standing dynamic-workflow orchestration
  // at any effort level. Session-scoped — typically provided via --settings or the apply_flag_settings
  // control request; interactive toggles never persist it." `--settings <file-or-json>` reads a value that
  // starts with `{` and ends with `}` as JSON, adds it over the settings files for this session only, and
  // keeps only the last of two; nothing in Ovis or herdr passes another. Verified on 2.1.311 on 2026-10-28:
  // `claude --effort medium --settings '{"ultracode":true}'` started at medium with Ultracode on, and a
  // model or a configuration without Ultracode ignores the key without an error. On a Windows PC the bridge
  // passes the same object as a settings file's path (apps/host/agents/claude/claude-settings-file.ts).
  claude: { ...MODEL_ONLY, efforts: CLAUDE_EFFORTS, ultracode: true },
  // `codex [OPTIONS] [PROMPT]`: "Optional user prompt to start the session" (codex-rs/tui/src/cli.rs);
  // `--model`/`-m` (codex-rs/utils/cli/src/shared_options.rs); `-c model_reasoning_effort=<level>` is
  // a config.toml override on the command line (codex-rs/utils/cli/src/config_override.rs), 2026-10-20.
  // The prompt goes after `--`: clap matches a subcommand only `if !trailing_values`, and `--` sets
  // `trailing_values = true` (clap_builder/src/parser/parser.rs, get_matches_with), so what follows is
  // the PROMPT positional whatever it says; verified on codex 0.163.0 in an isolated CODEX_HOME on
  // 2026-10-20: `codex -- logout`, `-- update`, `-- --help` and `-- '-p x'` all started the TUI, and
  // `codex -- logout extra` failed with the root `[PROMPT]` usage, `codex logout extra` with the subcommand's
  codex: { ...MODEL_ONLY, efforts: CODEX_EFFORTS, positionalPrompt: true },
  // dsh-tui 0.20.0 takes no effort flag: the bridge saves `--effort <level>` to ~/.dsh-tui/effort.json, which its
  // `/effort <id>` writes and its boot reads, and types the command without it (apps/host/panes/agent-launch.ts).
  "dsh-tui": { ...NO_CAPABILITIES, efforts: DSH_EFFORTS },
  // the other agents' own `--help`, 2026-11-30: a model flag each, and an effort flag with the levels it lists
  agy: { ...MODEL_ONLY, efforts: ["low", "medium", "high", "xhigh", "max"] }, // 1.5.20
  copilot: { ...MODEL_ONLY, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"], effortFlag: "--reasoning-effort" }, // 1.0.109
  muse: { ...MODEL_ONLY, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"], effortFlag: "--reasoning-effort" }, // 1.4.25
  hermes: { ...MODEL_ONLY, efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"], effortFlag: "--reasoning" }, // 0.21.5
  "prime-agent": { ...MODEL_ONLY, efforts: ["off", "minimal", "low", "medium", "high", "xhigh", "max"], effortFlag: "--thinking" }, // 0.10.5
  cmd: { ...MODEL_ONLY, efforts: ["low", "medium", "high"] }, // 1.88.2
  devin: MODEL_ONLY, grok: MODEL_ONLY, omp: MODEL_ONLY, omo: MODEL_ONLY, gjc: MODEL_ONLY,
  pi: MODEL_ONLY, letta: MODEL_ONLY, gemini: MODEL_ONLY, kimi: MODEL_ONLY, qwen: MODEL_ONLY,
};

const MODEL_ALIASES: Readonly<Record<string, readonly string[]>> = {
  claude: ["sonnet", "opus", "haiku"],
};

export function modelSuggestions(kind: string): readonly string[] {
  return Object.hasOwn(MODEL_ALIASES, kind) ? MODEL_ALIASES[kind]! : [];
}

export function launchCapabilities(kind: string): LaunchCapabilities {
  return Object.hasOwn(CAPABILITIES, kind) ? CAPABILITIES[kind]! : NO_CAPABILITIES;
}

export interface LaunchChoices {
  model?: string;
  effort?: string;
  ultracode?: boolean | undefined;
  prompt?: string;
}

export function launchChoiceFault(kind: string, choices: LaunchChoices): "model" | "effort" | "ultracode" | "prompt" | null {
  const can = launchCapabilities(kind);
  const model = choices.model?.trim() ?? "";
  if (model !== "" && (!can.model || !MODEL_NAME.test(model))) return "model";
  if (choices.effort && !can.efforts.includes(choices.effort)) return "effort";
  if (choices.ultracode && !can.ultracode) return "ultracode";
  if ((choices.prompt?.trim() ?? "") !== "" && kind === "") return "prompt";
  return null;
}

export function firstPromptDelivery(kind: string, prompt: string | undefined): "positional" | "pending" | null {
  const text = prompt?.trim() ?? "";
  if (text === "" || kind === "") return null;
  return launchCapabilities(kind).positionalPrompt && hasNoControlCharacters(text) ? "positional" : "pending";
}

export interface LaunchDefaultSettings {
  claudeLaunchModel: string;
  claudeLaunchEffort: string;
  codexLaunchModel: string;
  codexLaunchEffort: string;
  agentModels: LaunchDefaultsByAgent;
}

/** Settings → Models for the agents other than Claude Code and Codex: the model and effort each starts with */
export type LaunchDefaultsByAgent = Readonly<Record<string, LaunchSelection>>;
export interface LaunchSelection {
  readonly model: string;
  readonly effort: string;
}

function validSelection(kind: string, model: string, effort: string): LaunchSelection {
  return {
    model: launchChoiceFault(kind, { model }) === null ? model.trim() : "",
    effort: launchChoiceFault(kind, { effort }) === null ? effort : "",
  };
}

/** a stored choice kept only where the agent's launch takes it: anything else would start it on a flag nobody chose */
export function sanitizeAgentModels(value: unknown): LaunchDefaultsByAgent {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const kept: Record<string, LaunchSelection> = {};
  for (const [kind, entry] of Object.entries(value as Record<string, unknown>)) {
    if (kind === "claude" || kind === "codex" || !launchCapabilities(kind).model || typeof entry !== "object" || entry === null) continue;
    const { model, effort } = entry as Record<string, unknown>;
    const choice = validSelection(kind, typeof model === "string" ? model : "", typeof effort === "string" ? effort : "");
    if (choice.model !== "" || choice.effort !== "") kept[kind] = choice;
  }
  return kept;
}

export function launchDefaults(kind: string, settings: LaunchDefaultSettings): LaunchSelection {
  const set = kind === "claude" ? { model: settings.claudeLaunchModel, effort: settings.claudeLaunchEffort }
    : kind === "codex" ? { model: settings.codexLaunchModel, effort: settings.codexLaunchEffort }
    : Object.hasOwn(settings.agentModels, kind) ? settings.agentModels[kind]! : null;
  return set ? validSelection(kind, set.model, set.effort) : { model: "", effort: "" };
}

/** Keep the legacy Claude and Codex storage keys at the boundary. Apply edits to the latest settings. */
export function withLaunchDefaults(settings: LaunchDefaultSettings, kind: string, patch: Partial<LaunchSelection>) {
  const next = { ...launchDefaults(kind, settings), ...patch };
  const { model, effort } = validSelection(kind, next.model, next.effort);
  if (kind === "claude") return { claudeLaunchModel: model, claudeLaunchEffort: CLAUDE_EFFORTS.find((id) => id === effort) ?? "" } as const;
  if (kind === "codex") return { codexLaunchModel: model, codexLaunchEffort: CODEX_EFFORTS.find((id) => id === effort) ?? "" } as const;
  const agentModels = { ...settings.agentModels };
  if (model || effort) agentModels[kind] = { model, effort };
  else delete agentModels[kind];
  return { agentModels };
}

export function modelDraftAfterSync(kind: string, draft: string, model: string): string {
  return draft.trim() === model || launchChoiceFault(kind, { model: draft }) === "model" ? draft : model;
}

export function launchArgs(kind: string, modes: LaunchModes, choices: LaunchChoices = {}): string[] | undefined {
  const args: string[] = [...launchModeArgs(kind, modes)];
  const can = launchCapabilities(kind);
  const { model, effort } = validSelection(kind, choices.model ?? "", choices.effort ?? "");
  if (model) args.push("--model", model);
  if (effort) {
    if (kind === "codex") args.push("-c", `model_reasoning_effort=${effort}`);
    else args.push(can.effortFlag ?? "--effort", effort);
  }
  if (choices.ultracode && can.ultracode) args.push("--settings", CLAUDE_ULTRACODE_SETTINGS);
  // the prompt last, after the end-of-options separator: nothing it says can be a flag or a subcommand there
  if (firstPromptDelivery(kind, choices.prompt) === "positional") args.push("--", choices.prompt!.trim());
  return args.length === 0 ? undefined : args;
}

export function launchAgent(kind: string, modes: LaunchModes, choices: LaunchChoices = {}): { kind: string; args?: string[] } | null {
  if (!kind) return null;
  const args = launchArgs(kind, modes, choices);
  return args === undefined ? { kind } : { kind, args };
}

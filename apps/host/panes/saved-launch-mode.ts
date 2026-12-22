/**
 * The permission mode the person saved in Settings, on what an SDK or CLI call starts. Only a call whose every option is
 * listed here gets it. Any other option may allow, deny or limit something, in this version of the agent or a later one:
 * that call has chosen, and starts exactly as it was written.
 */
import { CLAUDE_ULTRACODE_SETTINGS, launchModeArgs, type SavedLaunchModes } from "../../../packages/protocol/launch-rules.ts";

const options = (valued: string, bare: string) => ({ valued: new Set(valued.split(" ")), bare: new Set(bare.split(" ")) });

/**
 * Each agent's options for the model, effort, folders, conversation and prompt, read from its own `--help` in an isolated
 * HOME on 2026-12-22 (the version beside each): those that need a value, then those that take none or may go without.
 * An option missing here costs its call the saved mode and never widens it, so this list need not follow each release.
 */
const PLAIN_OPTIONS: Readonly<Record<string, ReturnType<typeof options>>> = {
  // of --settings only Ultracode's own object
  claude: options("--model --effort --add-dir --system-prompt --append-system-prompt --name -n --session-id --settings", "--continue -c --resume -r --fork-session --worktree -w --verbose"), // 2.1.354
  // of -c only the model and its effort
  codex: options("--model -m --config -c --add-dir --cd -C --image -i", "--last --worktree --no-alt-screen"), // 0.179.0
  copilot: options("--model --reasoning-effort --add-dir -C --name -n --session-id --interactive -i", "--continue --resume -r"), // 1.0.109
  opencode: options("--session -s --prompt", "--continue -c"), // 2.2.2
  devin: options("--model --prompt-file --verbosity", "--continue -c --resume -r"), // 3000.12.43
  grok: options("--model -m --reasoning-effort --effort --add-dir --cwd --session-id -s", "--continue -c --resume -r --fork-session --worktree -w"), // 1.0.92
  agy: options("--model --effort --add-dir --conversation --resume -r --prompt-interactive -i", "--continue -c"), // 1.6.1
  kiro: options("--model --effort --resume-id", "--resume -r --resume-picker --verbose -v"), // 3.6.2
  omp: options("--model --thinking --add-dir --cwd --system-prompt --append-system-prompt", "--continue -c --resume -r"), // 18.14.0
  omo: options("--model --provider --thinking --session --session-id --name -n --system-prompt --append-system-prompt", "--continue -c --resume -r --verbose"), // 5.1.164
  cmd: options("--model -m --effort --add-dir --session --name -n", "--continue -c --resume -r --fork-session --worktree -w"), // 1.100.1
  muse: options("--model --reasoning-effort --effort --image", "--worktree -w"), // 1.4.25
  droid: options("--append-system-prompt --cwd --fork", "--resume -r --last --worktree -w"), // 1.9.0
  gemini: options("--model -m --prompt-interactive -i --include-directories --session-id", "--resume -r --worktree -w"), // 0.71.1
  qwen: options("--model -m --prompt-interactive -i --system-prompt --append-system-prompt --include-directories --add-dir --session-id", "--continue -c --resume -r --fork-session --worktree"), // 0.28.4
  kimi: options("--model -m --add-dir", "--session -S --continue -c"), // 2.8.1
};
const CODEX_PLAIN_CONFIG = /^\s*(["']?)model(?:_reasoning_effort)?\1\s*=/u;

/** Whether nothing in the call can be a choice of what the agent may do. */
function leavesModeOpen(kind: string, args: readonly string[]): boolean {
  const plain = Object.hasOwn(PLAIN_OPTIONS, kind) ? PLAIN_OPTIONS[kind]! : null;
  if (plain === null) return args.length === 0;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    // what follows is a prompt; only Claude Code and Codex were seen to read no option there
    if (arg === "--") return kind === "claude" || kind === "codex" || !args.slice(at + 1).some((word) => word.startsWith("-"));
    if (!arg.startsWith("-")) continue;
    const equals = arg.indexOf("=");
    const name = equals < 0 ? arg : arg.slice(0, equals);
    // Antigravity's parser takes one dash for two
    const option = kind === "agy" && /^-[a-z]{2}/u.test(name) ? `-${name}` : name;
    if (plain.bare.has(option)) continue;
    if (!plain.valued.has(option)) return false;
    const value = equals < 0 ? args[++at] : arg.slice(equals + 1);
    // Claude Code takes any word as the value. Another parser may read one with a dash as the next option.
    if (value === undefined || (equals < 0 && value.startsWith("-") && kind !== "claude")) return false;
    if (option === "--settings" && value !== CLAUDE_ULTRACODE_SETTINGS) return false;
    if ((option === "--config" || (option === "-c" && kind === "codex")) && !CODEX_PLAIN_CONFIG.test(value)) return false;
  }
  return true;
}

export function withSavedLaunchMode<Agent extends { kind: string; args?: string[] }>(agent: Agent, saved: SavedLaunchModes): Agent {
  const mode = launchModeArgs(agent.kind, saved);
  const given = agent.args ?? [];
  if (mode.length === 0 || !leavesModeOpen(agent.kind, given)) return agent;
  // Kiro's flag follows its chat command: a call that names chat keeps one, and one that names another command is no chat
  const command = mode[0]!.startsWith("-") ? undefined : mode[0];
  const named = command !== undefined && given[0] !== undefined && !given[0].startsWith("-");
  if (named && given[0] !== command) return agent;
  return { ...agent, args: [...mode, ...(named ? given.slice(1) : given)] };
}

/**
 * The permission mode the person saved in Settings, on what an SDK or CLI call starts. Only a call whose every option is
 * listed here gets it. Any other option may allow, deny or limit something, in this version of the agent or a later one:
 * that call has chosen, and starts exactly as it was written.
 */
import { PLAIN_OPTIONS } from "../../../packages/protocol/plain-options.ts";
import { CLAUDE_ULTRACODE_SETTINGS, launchModeArgs, type SavedLaunchModes } from "../../../packages/protocol/launch-rules.ts";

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
  return { ...agent, args: [...mode, ...given] };
}

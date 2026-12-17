import type { CommandForm, SlashCommand } from "../../../packages/protocol/protocol.ts";
import { userHome } from "../../../packages/protocol/user-home.ts";
import { commandSource, type AgentCommandSource, type ProcessRoots } from "../skills/index.ts";
import { ancestorsToRepoRoot } from "../skills/walk.ts";

const DESCRIPTIONS: Record<string, string> = {
  clear: "Clear the conversation", compact: "Compact conversation context", config: "Open configuration",
  cost: "Show token usage and cost", help: "Show available commands", init: "Initialize project instructions",
  memory: "Edit agent memory", model: "Choose a model", permissions: "Manage tool permissions", review: "Review changes",
  status: "Show session status", doctor: "Check the installation", login: "Sign in", logout: "Sign out",
  "pr-comments": "Fetch pull request comments", "release-notes": "Show release notes", "terminal-setup": "Configure terminal integration",
  vim: "Toggle Vim mode", new: "Start a new session", sessions: "List sessions", exit: "Exit the agent",
  diff: "Show the current diff", quit: "Exit the agent",
  goal: "[condition|clear] — Keep working until a condition is met",
  effort: "Set effort level for model usage",
};

const UNKNOWN_FORMS: readonly CommandForm[] = [{ match: "bare", interaction: "unknown" }];

const majorMinor = (version: string | null | undefined): string | null => version?.match(/^(\d+)\.(\d+)(?:\D|$)/)?.slice(1, 3).join(".") ?? null;

function visibility(source: AgentCommandSource, name: string): NonNullable<SlashCommand["visibility"]> {
  if (source.agentHidden?.includes(name)) return "agent-hidden";
  return "offered";
}

export function builtinCommands(agent: string | null | undefined, version?: string | null): SlashCommand[] {
  const source = commandSource(agent);
  return source ? sourceBuiltins(source, version) : [];
}

function sourceBuiltins(source: AgentCommandSource, version?: string | null): SlashCommand[] {
  const running = majorMinor(version);
  const verified = running !== null && [source.pin ?? []].flat().some((pin) => majorMinor(pin) === running);
  const builtinNames = [...new Set([...source.builtins, ...(source.agentHidden ?? [])])];
  return builtinNames.map((name) => ({
    name, description: source.descriptions?.[name] ?? DESCRIPTIONS[name] ?? `Run /${name}`, source: "builtin",
    forms: [...(source.forms?.[name] ?? UNKNOWN_FORMS)], visibility: visibility(source, name), provenance: { transport: "static", verified },
    ...(source.pickers && Object.hasOwn(source.pickers, name) && { picker: source.pickers[name]! }),
  }));
}

export function paneCommands(agent: string | null | undefined, cwd: string | null | undefined, home = userHome(), process: ProcessRoots = {}, version?: string | null, serverEnv?: Readonly<Record<string, string | undefined>>): SlashCommand[] {
  const source = commandSource(agent);
  if (!source) return [];
  const builtins = new Map(sourceBuiltins(source, version).map((command) => [command.name, command]));
  const ancestors = cwd ? ancestorsToRepoRoot(cwd, home) : [];
  const discovered = source.discover({ home, cwd, repoRoot: ancestors.at(-1) ?? null, env: process.environ ?? null, roots: process, version, ...(serverEnv ? { serverEnv } : {}) });
  const commands: SlashCommand[] = [];
  const seen = new Set<string>();
  for (const found of discovered) {
    const trigger = found.trigger ?? "/";
    if (found.id !== undefined) {
      const key = JSON.stringify([trigger, found.name, found.id]);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const command: SlashCommand = { ...found, forms: found.forms ?? [...UNKNOWN_FORMS], visibility: found.visibility ?? "offered", provenance: found.provenance ?? { transport: "scan", verified: false } };
    if (trigger === "/" && source.skillsOverrideBuiltins && builtins.delete(found.name)) command.shadows = "builtin";
    commands.push(command);
  }
  return [...builtins.values(), ...commands]
    .map<SlashCommand>((command) => command.source === "builtin" && source.chatPaletteHidden?.includes(command.name)
      ? { ...command, chatPaletteHidden: true } : command)
    .sort((left, right) => left.name.localeCompare(right.name) || left.source.localeCompare(right.source));
}

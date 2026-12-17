import { existsSync, realpathSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { CommandForm, SlashCommand } from "../../../packages/protocol/protocol.ts";
import type { AgentCommandSource } from "./index.ts";
import { ancestorsToRepoRoot, readFrontmatter, walkSkills } from "./walk.ts";

// agy 1.2.16's embedded migration guide, checked with
// strings ~/.local/bin/agy | rg 'gemini/config/skills', names ~/.gemini/config/skills.
// ~/.gemini/antigravity-cli/skills is not in that binary and is deliberately not scanned.
// The 1.5.30 slash command table (antigravity.google/docs/cli/reference.md) filtered to Chat-usable builtins.
// Left out because they only open a TUI panel, picker or voice session: agents, artifact, changelog, codesearch
// (cs, search), config (settings), context, credits, diff, feedback, help, hooks, keybindings, mcp, permissions,
// rewind (undo), switch and conversation (the /resume picker), tasks, usage (quota), voice and record; logout too,
// since signing in again needs the terminal. 1.1.0 removed /fast and replaced /planning with /plan, and
// /teamwork-preview is no longer listed.
const descriptions = {
  "add-dir": "Add a directory path to the active workspace",
  "agy-customizations": "Load the customization reference to create, fix, or explain rules, skills, plugins, hooks, and MCP servers",
  "antigravity-guide": "Ask how to use or configure Antigravity",
  boost: "Run on-demand multi-agent deep reasoning loops",
  browser: "Delegate web browsing, UI verification, and in-browser debugging to the browser subagent",
  btw: "Ask a side question in the background without interrupting the main conversation",
  clear: "Clear the terminal and reset active conversation contexts", new: "Clear the terminal and reset active conversation contexts",
  compact: "Summarize the conversation into a compaction checkpoint, optionally continuing with a message",
  copy: "Copy the last agent response, the n-th most recent response, or the latest /btw answer",
  effort: "Set the active model's reasoning effort level",
  exit: "Close the TUI session and restore your host shell", quit: "Close the TUI session and restore your host shell",
  fork: "Branch the current conversation into a new parallel session", branch: "Branch the current conversation into a new parallel session",
  goal: "Run autonomously until the goal is verified complete",
  "grill-me": "Have the agent interview you one question at a time before it starts work",
  learn: "Capture session corrections as persistent rules or skills",
  model: "Set a model, or run a single prompt on another model",
  open: "Open the path inside your default system editor",
  plan: "Explore the codebase, clarify requirements, and draft a reviewable implementation plan",
  plugin: "Install, uninstall, enable, disable, or list plugins", plugins: "Install, uninstall, enable, disable, or list plugins",
  "remote-control": "Toggle Remote Control for the active terminal session",
  rename: "Rename the current session thread",
  resume: "Open the conversation picker",
  schedule: "Set a one-shot timer or recurring schedule that wakes the agent with an instruction",
  skills: "Reload skills from disk",
  statusline: "Turn the status line on or off",
  swarm: "Run a swarm of named workers and a verifier that coordinate on a shared message board",
  teamwork: "Launch collaborative multi-agent teams for long-horizon projects",
  title: "Toggle or set terminal window title updates",
} as const;
const OPTIONAL: CommandForm[] = [{ match: "bare", interaction: "unknown" }, { match: "other", interaction: "unknown" }];
// No bare form: sent bare, the command waits for its argument or opens a TUI panel, picker or card in the pane.
const REQUIRED: CommandForm[] = [{ match: "other", interaction: "unknown" }];
const subs = (...names: string[]): CommandForm[] => names.map((sub) => ({ match: { sub }, interaction: "unknown" }));
const plugin = subs("install", "uninstall", "enable", "disable", "list");
const forms: Record<string, CommandForm[]> = {
  ...Object.fromEntries(["agy-customizations", "antigravity-guide", "compact", "copy", "fork", "branch", "grill-me", "learn", "plan",
    "remote-control", "title"].map((name) => [name, OPTIONAL])),
  // bare /btw reopens the last side answer as a card above agy's own prompt; bare /effort, /model, /plugin,
  // /skills and /statusline open a TUI panel. Chat picks /model's and /effort's argument itself (pickers below)
  ...Object.fromEntries(["add-dir", "boost", "browser", "btw", "effort", "goal", "model", "open", "rename", "schedule", "swarm",
    "teamwork"].map((name) => [name, REQUIRED])),
  plugin, plugins: plugin,
  skills: subs("reload"),
  statusline: subs("on", "off", "enable", "disable", "reset"),
};
const rules = { depth: "one", looseMarkdown: "none", ignoreFiles: false, requireDescription: true } as const;
const loadedBuiltinSkills: ReadonlySet<string> = new Set(["agy-customizations", "antigravity-guide"]);

export const source: AgentCommandSource = {
  builtins: Object.keys(descriptions),
  descriptions,
  forms,
  // `/model <slug>` and `/effort <level>` set it without the panel (recorded on 1.5.32: pane-models/agy-model.ts)
  pickers: { model: "model", effort: "effort" },
  // the 1.5.30 command table the builtin list, descriptions and forms were checked against
  pin: "1.5.30",
  discover({ home, cwd, repoRoot }) {
    const found = new Map<string, SlashCommand>();
    const add = (name: string, description: string, fields: Readonly<Record<string, unknown>>, origin: SlashCommand["origin"], path: string): void => {
      if (fields["disable-slash-command"] === true || found.has(name) ||
        (origin === "bundled" && (!loadedBuiltinSkills.has(name) || Object.hasOwn(descriptions, name)))) return;
      found.set(name, { name, description, source: "skill", origin, id: realpathSync(path) });
    };
    const scan = (root: string, origin: SlashCommand["origin"]): void => {
      for (const skill of walkSkills(root, rules)) {
        add(skill.name, skill.description, skill.fields, origin, skill.path);
      }
    };
    const declared = (directory: string, origin: SlashCommand["origin"]): void => {
      const path = join(directory, "skills.json");
      if (!existsSync(path)) return;
      let config: unknown;
      try { config = JSON.parse(readFileSync(path, "utf8")); }
      catch { return; }
      if (!config || typeof config !== "object" || !("entries" in config) || !Array.isArray(config.entries)) return;
      for (const entry of config.entries) {
        if (!entry || typeof entry !== "object" || typeof entry.path !== "string") continue;
        const root = entry.path.startsWith("~/") ? join(home, entry.path.slice(2)) : resolve(repoRoot ?? directory, entry.path);
        const excluded: unknown[] = Array.isArray(entry.exclude) ? entry.exclude : [];
        if (Array.isArray(entry.include_only)) {
          for (const name of entry.include_only) {
            if (typeof name !== "string" || excluded.includes(name)) continue;
            const fields = readFrontmatter(join(root, name, "SKILL.md"));
            if (typeof fields?.description !== "string" || !fields.description.trim()) continue;
            const skillPath = join(root, name, "SKILL.md");
            add(typeof fields.name === "string" && fields.name ? fields.name : basename(name), fields.description, fields, origin, skillPath);
          }
        } else {
          for (const skill of walkSkills(root, rules)) {
            if (!excluded.includes(basename(dirname(skill.path)))) {
              add(skill.name, skill.description, skill.fields, origin, skill.path);
            }
          }
        }
      }
    };
    const project = cwd ? ancestorsToRepoRoot(cwd, home) : [];
    for (const directory of project) {
      for (const prefix of [".agents", ".agent", "_agents", "_agent"]) scan(join(directory, prefix, "skills"), "project");
    }
    for (const directory of project) {
      for (const prefix of [".agents", ".agent", "_agents", "_agent"]) declared(join(directory, prefix), "project");
    }
    const config = join(home, ".gemini", "config");
    scan(join(config, "skills"), "user");
    const plugins = join(config, "plugins");
    if (existsSync(plugins)) {
      for (const plugin of readdirSync(plugins)) scan(join(plugins, plugin, "skills"), "plugin");
    }
    scan(join(home, ".gemini", "antigravity-cli", "builtin", "skills"), "bundled");
    declared(config, "user");
    return [...found.values()];
  },
};

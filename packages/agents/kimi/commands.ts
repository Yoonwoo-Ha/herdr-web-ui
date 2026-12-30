import { stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { Command, Running } from "../agent.ts";
import { files, json, listed, own, skillAt, skills, toml, upwards } from "../commands.ts";
import { homedir } from "../homes.ts";
import { homesOf } from "./records.ts";

const OWN = {
  "add-dir": "Let it work in one more folder", auto: "Let everything run without asking", btw: "Ask something aside while it works", compact: "Summarize the conversation to free context", copy: "Copy the last answer", desktop: "Open the page of the desktop app",
  editor: "Choose the editor for long messages", effort: "Set how much it thinks", exit: "Leave Kimi Code", "export-debug-zip": "Save the conversation with its logs", "export-md": "Save the conversation as Markdown", feedback: "Tell its makers something",
  find: "Search the conversation", fork: "Copy the conversation", goal: "Set, look at or clear the lasting goal", help: "Show its commands and keys", "import-sessions": "Bring conversations over from Claude Code and Codex", init: "Write an AGENTS.md for this project",
  lab: "Turn features on that are being tried out", login: "Sign in", logout: "Sign out", mcp: "Show its MCP servers", model: "Choose the model", new: "Start a new conversation", permission: "Set what it asks for before it acts", plan: "Turn plan mode on or off",
  plugins: "Manage plugins", provider: "Manage who its models are from", reload: "Read its settings anew", "reload-tui": "Read the settings of its screen anew", "remote-control": "Open the conversation on another device", "secondary-model": "Choose the model of its helpers",
  sessions: "Go on with an earlier conversation", settings: "Change its settings", status: "Show how the conversation stands", swarm: "Work with many helpers at once", tasks: "Show what runs in the background", theme: "Choose its colors", title: "Name the conversation",
  undo: "Take the last message back", usage: "Show what was used", version: "Show its version", web: "Open the conversation in a browser", workspace: "Choose the workspace of the account", worktree: "Manage worktrees", yolo: "Ask only before what is risky",
  // skills that come with it, which are called without `skill:`
  "check-kimi-code-docs": "Look something up in its documentation", "custom-theme": "Make a color theme", "import-from-cc-codex": "Bring instructions, skills and MCP servers over from Claude Code and Codex", "mcp-config": "Set MCP servers up", "sub-skill": "Put skills in order",
  "sub-skill.consolidate": "Group skills as was agreed", "sub-skill.review": "Look for skills that belong together", "update-config": "Change its settings with its help", "write-goal": "Write a goal down well",
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value : [value]).filter((one): one is string => typeof one === "string");

/** What somebody has turned off, by its name or its file: the last word on each counts. */
function turnedOff(settings: unknown): { name: (name: string) => boolean; file: (file: string) => boolean } {
  const rules = Object(settings)["config"], names = new Map<string, boolean>(), paths = new Map<string, boolean>();
  for (const rule of Array.isArray(rules) ? rules : []) {
    const { name, path, enabled } = Object(rule) as Record<string, unknown>;
    if (typeof name === "string") names.set(name.trim().toLowerCase(), enabled === false); else if (typeof path === "string") paths.set(resolve(path), enabled === false);
  }
  return { name: (name) => names.get(name.toLowerCase()) === true, file: (file) => paths.get(resolve(file)) === true };
}

/** The skills of a plugin and its commands, both behind its name. What its description names lies in its folder. */
async function inPlugin({ id, root, enabled }: Record<string, unknown>, off: ReturnType<typeof turnedOff>): Promise<Command[]> {
  if (typeof id !== "string" || typeof root !== "string" || !isAbsolute(root) || enabled === false) return [];
  const [plain, hidden] = await Promise.all([json(join(root, "kimi.plugin.json")), json(join(root, ".kimi-plugin", "plugin.json"))]), about = typeof plain["name"] === "string" ? plain : hidden;
  const inside = (value: unknown): string[] => strings(value).filter((one) => one.startsWith("./")).map((one) => resolve(root, one)).filter((path) => !/^\.\.(?:[\\/]|$)/.test(relative(root, path)));
  const skilled = about["skills"] === undefined ? [await skillAt(root, { named: true }) ?? []] : await Promise.all(inside(about["skills"]).map((at) => skillsIn(at, off)));
  const commands = await Promise.all(inside(about["commands"]).map(async (at) => at.endsWith(".md") ? await files(dirname(at), { deep: 1, off: (file) => resolve(file) !== at }) : await files(at, { between: "/", deep: 8 })));
  return [...skilled.flat().map((skill) => ({ ...skill, name: `skill:${id}:${skill.name}` })), ...commands.flat().map((command) => ({ ...command, name: `${id}:${command.name}` }))];
}

/** Those in folders, however deep, and at the top also in files of their own. */
const skillsIn = async (root: string, off: ReturnType<typeof turnedOff>): Promise<Command[]> => [
  ...await skills(root, { deep: 8, named: true, off: (folder) => off.file(join(folder, "SKILL.md")) }),
  ...await files(root, { deep: 1, named: true, told: false, off: (file) => basename(file) === "SKILL.md" || off.file(file) }),
].filter(({ name }) => !off.name(name));

/** Its own, and the skills of the project, of the person, of the folders its settings name and of plugins. Of two with one name the first counts. */
export async function commands(folder: string, processes: Running["processes"] = []): Promise<Command[]> {
  const home = (await homesOf({ processes }))[0]!, person = homedir(), [config, { plugins }, above] = await Promise.all([toml(join(home, "config.toml")), json(join(home, "plugins", "installed.json")), upwards(folder)]);
  // without a repository its project is the folder alone
  const top = above.at(-1), project = top && await stat(join(top, ".git")).then(() => true, () => false) ? top : folder, off = turnedOff(config["skills"]);
  const more = strings(config["extra_skill_dirs"]).map((at) => resolve(project, at.replace(/^~(?=\/|$)/, () => person)));
  const roots = [join(project, ".kimi-code", "skills"), join(project, ".agents", "skills"), join(home, "skills"), join(person, ".agents", "skills"), ...more];
  const [found, inPlugins] = await Promise.all([Promise.all(roots.map((root) => skillsIn(root, off))), Promise.all((Array.isArray(plugins) ? plugins : []).map((plugin) => inPlugin(Object(plugin) as Record<string, unknown>, off)))]);
  return listed(own(OWN), found.flat().map((skill) => ({ ...skill, name: `skill:${skill.name}` })), inPlugins.flat());
}

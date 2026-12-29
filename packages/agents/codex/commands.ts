import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Command, Running } from "../agent.ts";
import { folders, json, listed, type Looks, own, skills, toml, upwards } from "../commands.ts";
import { homeOf } from "./records.ts";

/** Its own, but for those that few have. */
const OWN = {
  btw: "Ask something aside while it works", clear: "Start a new chat", compact: "Summarize the conversation to free context", export: "Export the conversation", experimental: "Try what is not finished yet", goal: "Set the goal of a long task", hooks: "Look at its hooks",
  init: "Write an AGENTS.md for this project", mcp: "List its MCP servers", model: "Choose the model and how much it thinks", permissions: "Choose what it may do without asking", plan: "Plan before it changes anything", plugins: "Look at its plugins", recap: "Summarize where it stands",
  daybreak: "Turn Daybreak on or off", exit: "End Codex", ide: "Take along what is open in your editor", quit: "End Codex", raw: "Show the text plain, to copy it",
  rename: "Name the chat", resume: "Go on with an earlier chat", review: "Review the changes for bugs", skills: "Look at its skills", status: "Show its model, its folder and the allowance", statusline: "Choose what its status line shows", theme: "Choose its colors", stop: "Stop what runs in the background",
};

/** Those of a plugin have its name before theirs; of its versions the newest that is there counts. */
async function ofPlugins(home: string, plugins: Record<string, { enabled?: unknown } | undefined>, looks: Looks & { space: (folder: string) => Promise<string | null> }): Promise<Command[]> {
  return (await Promise.all(Object.entries(plugins).filter(([, plugin]) => plugin?.enabled === true).map(async ([id]) => {
    const [plugin = "", market = ""] = id.split("@"), versions = await folders(join(home, "plugins", "cache", market, plugin));
    const there = (await Promise.all(versions.map((version) => realpath(version).catch(() => null)))).findLast((version) => version !== null);
    if (!there) return [];
    return await skills(join(there, "skills"), { ...looks, space: async (folder) => await looks.space(folder) ?? plugin });
  }))).flat();
}

const MANIFESTS = ["plugin.json", ".codex-plugin/plugin.json", ".claude-plugin/plugin.json", ".cursor-plugin/plugin.json"];
/** The name of the nearest plugin at or above a folder: a skill of one has it before its own, wherever it was found. */
function spaces(): (folder: string) => Promise<string | null> {
  const known = new Map<string, Promise<string | null>>();
  const of = async (folder: string): Promise<string | null> => {
    for (const manifest of MANIFESTS) {
      const { name, $schema } = await json(join(folder, manifest));
      // many a project has a `plugin.json` of something else
      if (manifest === "plugin.json" && !String($schema).startsWith("https://agent-plugins.org/schemas/")) continue;
      if (typeof name === "string" && name.trim()) return name.trim();
    }
    return folder === dirname(folder) ? null : await space(dirname(folder));
  };
  const space = (folder: string): Promise<string | null> => known.get(folder) ?? (known.set(folder, of(folder)), known.get(folder)!);
  return space;
}

const DEEP = { deep: 6, named: true };
/** Its own commands, and with a `$` the skills of the project, the person, the machine and the plugins that are on. */
export async function commands(folder: string, processes: Running["processes"], record?: string): Promise<Command[]> {
  const { at: home } = await homeOf(processes, record);
  const config = await toml(join(home, "config.toml")) as any, set: any[] = Array.isArray(config.skills?.config) ? config.skills.config : [];
  const off = new Set(await Promise.all(set.flatMap((one) => one?.enabled === false && typeof one.path === "string" ? [realpath(dirname(one.path)).catch(() => one.path as string)] : [])));
  const looks = { ...DEEP, off, space: spaces() };
  const roots = [...(await upwards(folder)).flatMap((at) => [join(at, ".agents"), join(at, ".codex")]), join(homedir(), ".agents"), home].map((at) => join(at, "skills"));
  const found = await Promise.all([...roots, join(home, "skills", ".system"), "/etc/codex/skills"].map((root) => skills(root, looks)));
  return listed(own(OWN), [...found.flat(), ...await ofPlugins(home, Object(config.plugins), looks)].map((skill) => ({ ...skill, sign: "$" as const, inside: true as const })));
}

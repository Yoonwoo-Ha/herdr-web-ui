import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { Command } from "../agent.ts";
import { folders, json, listed, own, skills, upwards } from "../commands.ts";

const OWN = {
  "add-dir": "Add a folder to this session", "agy-customizations": "Make rules, skills, plugins and hooks", "antigravity-guide": "Ask how Antigravity works", boost: "Think with several agents at once", browser: "Have it use the browser",
  btw: "Ask something aside while it works", clear: "Start a new conversation", compact: "Summarize the conversation to free context", effort: "Set how much it thinks", fork: "Branch the conversation", goal: "Keep working until something is so",
  "grill-me": "Be asked before it begins", learn: "Keep what was corrected as a rule", model: "Choose the model", new: "Start a new conversation", plan: "Plan before it changes anything", "remote-control": "Turn remote control on or off",
  rename: "Name the conversation", resume: "Go on with an earlier conversation", schedule: "Run something at a time", swarm: "Work with several agents at once", teamwork: "Work with a team of agents on a long project",
};

/** The plugins that are on: a person's word counts before that of the plugin. */
async function plugins(config: string): Promise<string[]> {
  const set = Object((await json(join(config, "config.json")))["plugins"]) as Record<string, { enabled?: unknown } | undefined>, all = await folders(join(config, "plugins"));
  const on = await Promise.all(all.map(async (folder) => { const said = set[basename(folder)]?.enabled; return typeof said === "boolean" ? said : (await json(join(folder, "plugin.json")))["disabled"] !== true; }));
  return all.filter((_, i) => on[i]);
}

/** Its own, and the skills of the project, the person and the plugins. */
export async function commands(folder: string): Promise<Command[]> {
  const config = join(homedir(), ".gemini", "config");
  const roots = [...(await upwards(folder)).flatMap((at) => [".agents", ".agent", "_agents", "_agent"].map((kind) => join(at, kind))), config, ...await plugins(config)];
  return listed(own(OWN), (await Promise.all(roots.map((root) => skills(join(root, "skills"), { named: true })))).flat());
}

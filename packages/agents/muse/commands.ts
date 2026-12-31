import { dirname, isAbsolute, join } from "node:path";
import type { Agent, Command, Running } from "../agent.ts";
import { inside, listed, own, skillAt } from "../commands.ts";
import { configs, homedir, run } from "../homes.ts";
import { homes } from "./records.ts";

const OWN = {
  clear: "Start a new conversation", compact: "Summarize the conversation to free context", copy: "Copy an answer", cron: "Show or delete what runs at a time", "deep-research": "Search the web and write a report", effort: "Set how much it thinks", exit: "End Muse Code",
  export: "Save the conversation", feedback: "Tell its makers something", fork: "Branch the conversation", goal: "Set, change or clear the lasting goal", help: "Show its commands and keys", hud: "Choose what the last line shows", init: "Write an AGENTS.md for this project",
  keymap: "Show the keys", logout: "Sign out and end", loop: "Run a prompt again and again", mcp: "Show the MCP servers and their tools", model: "Choose the model", name: "Name the conversation", new: "Start a new conversation", onboarding: "Show the welcome again",
  permissions: "Set what it may do without asking", plugins: "Manage the plugins", quit: "End Muse Code", recap: "Sum up what was done last", resume: "Go on with an earlier conversation", rewind: "Go back to an earlier message", rules: "Show which files give it rules",
  settings: "Change its settings", side: "Ask something beside the conversation", skill: "Use a skill by its name", skills: "Turn skills on or off", status: "Show how the session stands", stop: "Stop all that runs in the background", subagents: "Show the helpers",
  tasks: "Show what runs in the background", theme: "Choose the colors", upgrade: "Show the subscription", usage: "Show what was used", vim: "Turn the keys of Vim on or off", voice: "Set up speaking to it", workflows: "Show the workflows",
};

interface Skill { name: string; description?: string | null; short_description?: string | null; scope: string; path: string; activation: string }
/** Where Muse says that one lies: below the person's folder, that of its settings, the project's, or among those that come with it, of which there may be more than one set. */
async function foldersOf({ path, scope }: Skill, folder: string, running: Pick<Running, "processes">): Promise<string[]> {
  const place = dirname(path), brought = /^bundled:\/\/(.+)$/.exec(place)?.[1];
  if (brought) return (await Promise.all((await homes(running)).map(async (home) => (await inside(join(home, "skills", "bundled"))).folders))).flat().map((set) => join(set, brought));
  const whole = place.replace(/^\$HOME(?=[\\/])/, () => homedir()).replace(/^\$CONFIG_DIR(?=[\\/])/, () => join(configs(), "muse"));
  return isAbsolute(whole) ? [whole] : scope === "project" ? [join(folder, whole)] : [];
}

/** Its skills are in the folders of several programs, turned on and off one by one, and some come with it that way: Muse itself says which. Those that only the model may take are among them, and not in its menu. */
async function skills(folder: string, running: Pick<Running, "processes">): Promise<Command[]> {
  // it runs in this folder already, so somebody trusts that; and a list is no time to look for a new version
  const told = await run(["muse", "skills", "list", "--json", "--trust-workspace", "--workspace", folder], 5_000, { cwd: folder, env: { MUSE_NO_AUTO_UPDATE: "1", HERDR_ENV: "1" } });
  let all: Skill[] = [];
  try { all = ((JSON.parse(told ?? "{}") as { skills?: Skill[] }).skills ?? []).filter(({ activation }) => activation !== "off"); } catch { /* another version's */ }
  const found = await Promise.all(all.map(async (skill) => {
    const tops = await Promise.all((await foldersOf(skill, folder, running)).map((at) => skillAt(at))), hidden = tops.some((top) => top?.length === 0);
    return hidden ? [] : [{ bundled: skill.scope === "bundled", name: skill.name, about: (skill.short_description || skill.description || "").replace(/\s+/g, " ").trim().slice(0, 200) }];
  }));
  // a person's own one of the same name stands before one that comes with it
  return found.flat().sort((a, b) => Number(a.bundled) - Number(b.bundled)).map(({ name, about }) => ({ name, about }));
}

export const commands = async (folder: string, processes: Running["processes"] = []): Promise<Command[]> => listed(own(OWN), await skills(folder, { processes }));
/** `Agent.hasRow`. For its skills it would have to be asked each time. */
export const hasRow: NonNullable<Agent["hasRow"]> = async (name) => Object.hasOwn(OWN, name.toLowerCase()) ? "own" : null;

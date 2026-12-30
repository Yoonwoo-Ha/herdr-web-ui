import { isAbsolute, join, resolve } from "node:path";
import type { Command, Running } from "../agent.ts";
import { files, listed, own, skills, upwards, yaml } from "../commands.ts";
import { homedir } from "../homes.ts";
import { homeOf } from "./records.ts";

/** Those that take words or one key in a dialog. What only shows something in its terminal that has to be closed there again is left out, and so is what ends or hides it. */
const OWN = {
  clear: "Forget the conversation so far, and go on in it", compact: "Summarize the conversation to free context", context: "Show what takes up the context", "contribute-pr": "Write down the session for somebody who makes a pull request of it",
  credential: "Choose the account for this session", drop: "Delete this conversation and start a new one", effort: "Set how much it thinks", export: "Export the conversation", fast: "Turn fast mode on or off", "fresh-audit": "Have a critic look at what this session takes for granted",
  goal: "Give it a goal to go on for by itself", handoff: "Sum the session up and go on with that in a new one", init: "Write an AGENTS.md for this project", jobs: "Show what runs in the background", mcp: "Look at the MCP servers of this session", memory: "Look at and look after its memory",
  model: "Choose the model", move: "Go on in another folder", new: "Start a new conversation", progress: "Show how far the goal, the list and the helpers are", rename: "Name the conversation", resume: "Go on with an earlier conversation", retry: "Try the last turn again",
  routing: "Choose the models of helpers by what they do", session: "Show or delete this conversation", ssh: "Manage SSH hosts", star: "Mark the conversation with a star", tools: "Show the tools it has", unstar: "Take the star off the conversation", usage: "Show what is left of the allowance",
};
const FLOWS = {
  autoresearch: "Research a question on the web and in data up to a verdict", "deep-interview": "Have it ask until it is clear what is wanted", ralplan: "Have a plan made, looked over and agreed on", ultragoal: "Work through a plan of several goals",
};

const object = (value: unknown): Record<string, unknown> => Object(Array.isArray(value) ? {} : value) as Record<string, unknown>;
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];

/** Its own, then the command files of the folder and the person's, and the skills up to the repository's and the person's, as far as the settings take them. */
export async function commands(folder: string, processes: Running["processes"] = []): Promise<Command[]> {
  const { root, agent } = await homeOf(folder, processes[0]), [theirs, ours] = await Promise.all([yaml(join(agent, "config.yml")), yaml(join(folder, ".gjc", "config.yml"))]);
  const said = { ...object(theirs["skills"]), ...object(ours["skills"]) }, off = new Set([...strings(theirs["disabledExtensions"]), ...strings(ours["disabledExtensions"])]);
  const globs = (key: string): Bun.Glob[] => strings(said[key]).map((one) => new Bun.Glob(one)), ignored = globs("ignoredSkills"), only = globs("includeSkills");
  const isShown = said["enableSkillCommands"] !== false, isOn = isShown && said["enabled"] !== false, isNear = isOn && said["trustProjectSkills"] !== false && said["enablePiProject"] !== false, isTheirs = isOn && said["trustUserSkills"] !== false && said["enablePiUser"] !== false;
  const at = (path: string): string => { const place = path.replace(/^~(?=\/|$)/, () => homedir()); return isAbsolute(place) ? place : resolve(folder, place); };
  const places = [...isNear ? (await upwards(folder)).map((one) => join(one, ".gjc", "skills")) : [], ...isTheirs ? [join(agent, "skills"), join(root, "skills"), ...strings(said["customDirectories"]).map(at)] : []];
  const found = (await Promise.all(places.map((place) => skills(place, { named: true })))).flat().filter(({ name }) => !off.has(name) && !off.has(`skill:${name}`) && !ignored.some((glob) => glob.match(name)) && (only.length === 0 || only.some((glob) => glob.match(name))));
  // those it brings along are there also where all others are turned off
  return listed(own(OWN), await files(join(folder, ".gjc", "commands")), await files(join(agent, "commands")), [...isShown ? own(FLOWS) : [], ...found].map((skill) => ({ ...skill, name: `skill:${skill.name}`, inside: true as const })));
}

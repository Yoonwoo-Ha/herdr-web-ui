import { realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Command, Running } from "../agent.ts";
import { folders, json, listed, own, skillAt, upwards } from "../commands.ts";
import { configs, homedir, settingsOf } from "../homes.ts";

/** The menu of Devin CLI 3000.18, without what is only for its own window. */
const OWN = {
  "accept-edits": "Change files without asking", "add-dir": "Add a folder to work in", ask: "Only answer, and change nothing", autonomous: "Work without asking, in a sandbox", btw: "Ask something aside while it works", bypass: "Run everything without asking", clear: "Start a new conversation",
  cloud: "Go on with this conversation in Devin's cloud", code: "Go back to writing code", compact: "Summarize the conversation to free context", config: "Change its settings", context: "Show what fills the context", continue: "Go on with the last conversation", copy: "Copy the last answer",
  exit: "Quit", fast: "Change to the fastest model", feedback: "Rate the last answer", fork: "Branch the conversation", fusion: "Choose two models that work together", goal: "Set a goal that it keeps working on", handoff: "Hand the work over to Devin's cloud, or back", help: "Show its commands", hooks: "Show its hooks",
  "list-sessions": "Show the last conversations", "login-status": "Show who is signed in", mcp: "Show its MCP servers", mode: "Show or change the mode", model: "Choose the model", normal: "Ask before it changes something", plan: "Write a plan and do nothing yet", quit: "Quit", recap: "Sum up the conversation so far",
  "remove-dir": "Take a folder out again", rename: "Name the conversation", resume: "Go on with an earlier conversation", revert: "Go back to an earlier message", "rm-session": "Delete a conversation", "session-stats": "Show how the conversation stands", share: "Share the conversation with the team", shortcuts: "Show its keys",
  smart: "Run by itself what a fast model takes for safe", status: "Show who is signed in", steps: "Show the messages to go back to", theme: "Choose its colours", update: "Look for a newer version", upgrade: "Change the plan", usage: "Show what was used", vim: "Edit as in Vim", workspace: "Show the folders it works in",
  "declarative-repo-setup": "Write down how this project is set up for Devin's cloud", "upload-secrets": "Hand secrets over to Devin's cloud",
};

/** The folders of skills it knows, in the person's own and in a project: whose they are, by which a skill is called where another one has its name. */
const OTHERS = [["claude", ".claude", ".claude"], ["codex", ".codex", ".codex"], ["cursor", ".cursor", ".cursor"], ["copilot", ".copilot", ".github"], ["windsurf", ".codeium/windsurf", ".windsurf"]] as const;
const DEVIN = [["devin", ".devin"], ["cognition", ".cognition"], ["agents", ".agents"]] as const;

/** Whether a person can call it, as its triggers tell. */
const isCalled = async (folder: string): Promise<boolean> => {
  const [, top = ""] = /^---\r?\n([^]*?)\r?\n---/.exec(await Bun.file(join(folder, "SKILL.md")).slice(0, 8_192).text().catch(() => "")) ?? [];
  try { const { triggers } = Object(Bun.YAML.parse(top)) as { triggers?: unknown }; return !Array.isArray(triggers) || triggers.includes("user"); } catch { return true; }
};

/** Its own, and the skills right in each of these folders, in those from this one up to the top of its repository. */
export async function commands(folder: string, processes: Running["processes"] = []): Promise<Command[]> {
  const front = processes[0], told = front && await settingsOf(front.pid, front.argv), home = told?.("HOME") || homedir(), settings = process.platform === "win32" ? process.env["APPDATA"] || join(home, "AppData", "Roaming") : told?.("XDG_CONFIG_HOME") || (told ? join(home, ".config") : configs());
  const project = await upwards(folder, home), top = project.at(-1) ?? folder;
  // what either of them turns off is off everywhere
  const off = new Set((await Promise.all([join(settings, "devin", "config.json"), join(top, ".devin", "config.json")].map(json))).flatMap(({ read_config_from: from }) => Object.entries(Object(from) as Record<string, unknown>).flatMap(([whose, on]) => on === false ? [whose] : [])));
  const others = OTHERS.filter(([whose]) => !off.has(whose));
  /** Of a scope the folders of Devin's own kinds count as one, in this order. */
  const scopes: [whose: string, at: string][][] = [
    [["devin", join(settings, "devin")], ["cognition", join(settings, "cognition")], ["agents", join(home, ".agents")]], ...others.map(([whose, own]): [string, string][] => [[whose, join(home, own)]]),
    ...project.flatMap((at): [string, string][][] => [DEVIN.map(([whose, name]) => [whose, join(at, name)]), ...others.map(([whose, , name]): [string, string][] => [[whose, join(at, name)]])]),
  ];
  const found = (await Promise.all(scopes.map(async (scope) => {
    const all = (await Promise.all(scope.map(async ([whose, at]) => (await Promise.all((await folders(join(at, "skills"))).map(async (place) => {
      // only a skill of Claude's goes by the name that stands in it; Devin takes one that says nothing of itself
      const [skill] = await skillAt(place, { named: whose === "claude", told: false }) ?? [];
      return skill && await isCalled(place) ? [{ whose, skill, place: await realpath(place).catch(() => place) }] : [];
    }))).flat()))).flat();
    return all.filter(({ skill }, at) => all.findIndex((other) => other.skill.name === skill.name) === at);
  }))).flat();
  // a link to one that is there already is no other one
  const each = found.filter(({ place }, at) => found.findIndex((other) => other.place === place) === at);
  return listed(own(OWN), each.flatMap(({ whose, skill }) => {
    const same = each.filter((other) => other.skill.name === skill.name);
    // two of one kind it calls by where their project is, which nobody types
    if (same.filter((other) => other.whose === whose).length > 1) return [];
    return [same.length > 1 ? { ...skill, name: `${whose}:${skill.name}` } : skill];
  }));
}

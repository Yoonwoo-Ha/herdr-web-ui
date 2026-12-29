import { join } from "node:path";
import type { Command, Running } from "../agent.ts";
import { files, json, listed, own, skills, upwards } from "../commands.ts";
import { homeOf } from "./records.ts";

/** Its own, but for those that go on in an editor or a browser. */
const OWN: Record<string, string> = {
  "add-dir": "Let it work in another folder as well", "advisor": "Have a stronger model look as well", "artifact-capabilities": "Read up on what an artifact can use", "artifact-diagramming": "Read up on diagrams in artifacts",
  "autocompact": "Set how full the context gets before it is summarized", "background": "Go on with this conversation in the background", "batch": "Carry out a large change in parallel", "branch": "Branch the conversation",
  "btw": "Ask something aside while it works", "claude-api": "Read up on the Claude API and Managed Agents", "claude-in-chrome": "Have it do something in your browser", "clear": "Start a new conversation",
  "code-review": "Review the changes for bugs", "color": "Set the color of its box", "compact": "Summarize the conversation to free context", "config": "Look at its settings and change them", "context": "Show what fills the context", "dataviz": "Read up on charts and dashboards",
  "debug": "Look for a fault with the debug log", "deep-research": "Search the web and write a report", "design": "Draft screens and flows", "design-sync": "Send your design system to Claude Design",
  "doctor": "Check how Claude Code is set up", "effort": "Set how much it thinks", "exit": "End Claude Code", "export": "Export the conversation", "fast": "Turn fast mode on or off",
  "fewer-permission-prompts": "Allow what it often asks for", "focus": "Turn the focused view on or off", "fork": "Go on with a copy in the background", "goal": "Keep working until something is so",
  "help": "Show what it can do", "hooks": "Look at its hooks",
  "init": "Write a CLAUDE.md for this project", "insights": "Write a report on how you use it", "list-agents": "List its agents and other sessions", "loop": "Run a prompt again and again", "mcp": "Look at its MCP servers", "model": "Choose the model",
  "output-style": "List or change how it answers", "permissions": "Choose what it may do without asking", "plan": "Plan before it changes anything", "plugin": "Look at its plugins and add more", "plugin-authoring": "Read up on writing a mod", "recap": "Say in one line where it stands", "release-notes": "Show what is new",
  "reload-plugins": "Load changed plugins", "reload-skills": "Look for skills anew", "rename": "Name the conversation", "resume": "Go on with an earlier conversation", "review": "Review the changes, or a pull request", "rewind": "Go back to an earlier message",
  "run": "Start the app and look at a change", "run-skill-generator": "Teach it how your app starts", "sandbox": "Choose what its commands can reach", "schedule": "Run something at a time", "security-review": "Review the changes for security",
  "simplify": "Tidy the changed code", "skills": "Look at its skills", "slides": "Make a presentation", "stats": "Show how much you use it", "status": "Show its version, account and model", "statusline": "Set up the status line", "stop": "Stop the background session on the screen",
  "subtask": "Hand something to an agent that knows the conversation", "tasks": "Look at what runs in the background", "team-onboarding": "Write a guide for the others in your team", "theme": "Choose its colors", "tui": "Choose how it draws the terminal",
  "update-config": "Say what to change in its settings", "usage": "Show how much of the allowance is used", "verify": "Look whether a change works", "workflow-authoring": "Read up on writing workflows",
};

async function ofPlugins(home: string, enabled: Record<string, unknown>): Promise<Command[]> {
  const { plugins } = await json(join(home, "plugins", "installed_plugins.json"));
  return (await Promise.all(Object.entries(enabled).map(async ([id, on]) => {
    const path = (Object(plugins) as Record<string, { installPath?: unknown }[] | undefined>)[id]?.[0]?.installPath;
    if (on !== true || typeof path !== "string") return [];
    return [...await skills(join(path, "skills")), ...await files(join(path, "commands"))].map(({ name, about }) => ({ name: `${id.split("@")[0]}:${name}`, about }));
  }))).flat();
}

/** Its own commands, and the skills and command files of the person, the project and the plugins that are on. The first of a name counts, as for Claude. */
export async function commands(folder: string, processes: Running["processes"], record?: string): Promise<Command[]> {
  const { at: home } = await homeOf(processes, record);
  const roots = [home, ...(await upwards(folder)).map((at) => join(at, ".claude"))];
  // the nearest settings count, and somebody's own before the project's
  const settings = await Promise.all([roots[0]!, ...roots.slice(1).reverse()].flatMap((root) => ["settings.json", "settings.local.json"].map((file) => json(join(root, file)))));
  const all = (key: string): Record<string, unknown> => Object.assign({}, ...settings.map((one) => one[key])) as Record<string, unknown>;
  const off = all("skillOverrides");
  const found = (await Promise.all([
    ...roots.map((root) => skills(join(root, "skills"))), ...roots.map((root) => files(join(root, "commands"))), skills(join(home, "skills", "synced")),
  ])).flat(), inside = (commands: readonly Command[]): Command[] => commands.map((command) => ({ ...command, inside: true }));
  return listed(inside(found), own(OWN), inside(await ofPlugins(home, all("enabledPlugins")))).filter(({ name }) => off[name] !== "off");
}

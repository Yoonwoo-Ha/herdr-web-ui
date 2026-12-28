import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Command, Running } from "../agent.ts";
import { json, listed, own } from "../commands.ts";
import { homedir, locate, settingsOf } from "../homes.ts";
import { skillsOf } from "../pi/commands.ts";

const OWN = {
  account: "Manage the accounts of any provider", btw: "Ask something aside while it works", clone: "Go on with a copy of the conversation", compact: "Summarize the conversation to free context", computer: "Turn the use of the computer on or off",
  diff: "Show what changed in Git", doctor: "Check its memory", dream: "Go through several conversations for its memory", export: "Export the conversation", fallback: "Choose which models step in for another",
  fast: "Turn fast mode on or off", files: "Show the files of this session", goal: "Set, look at or clear the lasting goal", history: "Search the earlier messages", import: "Go on with an exported conversation",
  loop: "Run a prompt again and again", mcp: "Look at and manage MCP servers", memory: "Show what it remembers", model: "Choose the model", new: "Start a new conversation", people: "Show the people it knows",
  recompile: "Read its memory anew at the next turn", reflect: "Go through this conversation for its memory", reload: "Load skills, prompts and extensions anew", remember: "Keep something in its memory",
  rename: "Name the conversation", resume: "Go on with an earlier conversation", rules: "Show the rules that count here", search: "Search earlier conversations", session: "Show what this session has used",
  todo: "Show or change the list of what is to do", websearch: "Show what searches the web",
};

/** The skills that come with it: beside the program, as it is installed by now, or in its package `omo-ai`, whatever runs that. */
async function brought(folder: string, processes: Running["processes"]): Promise<string | null> {
  const named = processes.flatMap(({ pid, argv }) => [...argv.filter((word) => /[\\/]omo(?:\.exe)?$|[\\/]omo-ai[\\/]/i.test(word)), ...process.platform === "linux" ? [`/proc/${pid}/exe`] : []]);
  // begun by its name alone, where nothing else tells what that was
  const byName = processes.some(({ argv }) => argv.some((word) => /^omo(?:\.(?:exe|cmd))?$/i.test(word))) ? [async () => (await locate("omo"))?.path] : [];
  for (const word of [...named.map((one) => () => Promise.resolve(one)), ...byName]) {
    const at = await word().then((one) => one === undefined ? null : realpath(resolve(folder, one))).catch(() => null), pack = at && /^.*[\\/]omo-ai(?=[\\/])/.exec(at)?.[0];
    for (const root of at ? [...pack ? [pack] : [], ...basename(at).startsWith("omo") ? [dirname(at)] : []] : []) {
      const skills = join(root, "plugin", "skills");
      if (await stat(skills).then((is) => is.isDirectory(), () => false)) return skills;
    }
  }
  return null;
}

/** Those that somebody turned off, by their folder: in their own settings, and in those of the folder and of each above it, by the profile it runs with as well. */
async function turnedOff(folder: string, processes: Running["processes"]): Promise<Set<string>> {
  const home = homedir(), real = (path: string): Promise<string> => realpath(path).catch(() => path), top = await real(home), files: string[] = [];
  const there = (path: string): Promise<"link" | "file" | null> => lstat(path).then((is) => is.isSymbolicLink() ? "link" : "file", () => null);
  // a link may lead into the person's folder: what lies above that is nobody's project
  for (let at = resolve(folder); at !== home && await real(at) !== top; at = dirname(at)) {
    const own = join(at, ".omo");
    // of a project it follows no link
    if (await there(own) === "file") files.push(join(own, await there(join(own, "omo.jsonc")) === "file" ? "omo.jsonc" : "omo.json"));
    if (at === dirname(at)) break;
  }
  const given = (await Promise.all(processes.map(({ pid, argv }) => settingsOf(pid, argv)))).find((one) => one), told = (name: string): string => given?.(name) || "";
  const profile = told("OMO_PROFILE") || told("OCX_PROFILE") || /(?:^|[\\/])profiles[\\/]([^\\/]+)[\\/]*$/.exec(told("OPENCODE_CONFIG_DIR"))?.[1];
  const linked = await Promise.all(files.map(async (file) => await there(file) === "file" ? json(file) : {})), mine = join(home, ".omo", "omo.jsonc");
  const all = [await json(await stat(mine).then(() => true, () => false) ? mine : join(home, ".omo", "omo.json")), ...linked], of = (settings: unknown, name: string): object => Object((settings as Record<string, unknown>)[name]) as object;
  return new Set(all.flatMap((settings) => [settings, ...profile ? [of(of(settings, "profiles"), profile)] : []]).flatMap((one) => [one, of(one, "[native]"), of(one, "[senpi]")])
    .flatMap((one) => { const names = (one as { disabled_skills?: unknown }).disabled_skills; return Array.isArray(names) ? names.flatMap((name) => typeof name === "string" ? [name.trim()] : []) : []; }));
}

/** Its own, those of the person, and those that come with it. */
export async function commands(folder: string, processes: Running["processes"] = []): Promise<Command[]> {
  const [root, off] = await Promise.all([brought(folder, processes), turnedOff(folder, processes)]);
  return listed(own(OWN), await skillsOf([join(process.env["PI_CODING_AGENT_DIR"] || join(homedir(), ".omo", "agent"), "skills"), join(homedir(), ".agents", "skills")]), root ? await skillsOf([root], (at) => off.has(basename(at))) : []);
}

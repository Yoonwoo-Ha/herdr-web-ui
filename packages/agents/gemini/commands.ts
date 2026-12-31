import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { Agent, Command, Running } from "../agent.ts";
import { folders, inside, json, listed, own, skills, toml } from "../commands.ts";
import { homedir } from "../homes.ts";
import { geminiHomes } from "./files.ts";

const OWN = {
  about: "Show the version", agents: "Look at or change its helpers", clear: "Start a new conversation", compress: "Summarize the conversation to free context", copy: "Copy the last answer", directory: "Add folders to work in",
  "export-session": "Write the conversation to a file", init: "Write a GEMINI.md for this project", mcp: "Look at its MCP servers", memory: "Look at what it remembers", model: "Choose the model", plan: "Plan before it changes anything",
  resume: "Go on with an earlier conversation", rewind: "Go back to an earlier message", skills: "Look at its skills", stats: "Show what this conversation has used", tools: "Look at its tools",
};
/** All that Gemini CLI 0.74 does itself by a name: another one of that name is called otherwise. */
const TAKEN = [...Object.keys(OWN), ..."auth bug bug-memory chat commands corgi docs editor extensions footer gemma help hooks ide oncall permissions policies privacy profile quit restore settings setup-github shortcuts tasks terminal-setup theme upgrade vim voice".split(" ")];
/** By these names it has some of them as well. */
const ALSO = "background bg compact dir exit new statusline summarize usage".split(" ");
/** `Agent.hasRow`. Of one that is only begun its list has one first that begins so, by whichever of its names. */
export const hasRow: NonNullable<Agent["hasRow"]> = async (name) => [...TAKEN, ...ALSO].some((one) => one.startsWith(name.toLowerCase())) ? "own" : null;

const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((one) => typeof one === "string") : [];
const part = (settings: Record<string, unknown>, name: string): Record<string, unknown> => Object(settings[name]) as Record<string, unknown>;

/** Whether what a project has of its own counts: only in a folder that somebody trusts. The rule for the nearest one above it says so. */
async function isTrusted(home: string, folder: string, settings: Record<string, unknown>, processes: Running["processes"]): Promise<boolean> {
  if (part(part(settings, "security"), "folderTrust")["enabled"] === false || processes.some(({ argv }) => argv.includes("--skip-trust"))) return true;
  const real = (path: string): Promise<string> => realpath(path).catch(() => path), at = await real(folder);
  const rules = await Promise.all(Object.entries(await json(join(home, "trustedFolders.json"))).map(async ([path, says]) => {
    const from = relative(await real(says === "TRUST_PARENT" ? dirname(path) : path), at);
    return from === ".." || from.startsWith(`..${sep}`) || isAbsolute(from) ? [] : [{ length: path.length, says }];
  }));
  return /^TRUST_/.test(String(rules.flat().sort((a, b) => b.length - a.length)[0]?.says));
}

/** The last rule that names the folder, or one above it, counts. */
function isOn(rules: unknown, folder: string): boolean {
  const at = `/${folder.replaceAll("\\", "/").replace(/^\/+|\/+$/g, "")}/`;
  return strings(rules).reduce((on, rule) => { const path = rule.replace(/^!/, ""); return (path.endsWith("*") ? at.startsWith(path.slice(0, -1)) : path === at) ? !rule.startsWith("!") : on; }, true);
}

/** `git/commit.toml` is `git:commit`. */
async function files(root: string): Promise<Command[]> {
  const found: Command[] = [], room = { left: 5_000 }, seen = new Set<string>();
  let at = [root];
  for (let deep = 0; deep < 6 && at.length > 0; deep++) {
    const next: string[] = [];
    for (const folder of at) {
      // links may lead round in a circle
      const place = await realpath(folder).catch(() => null);
      if (place === null || seen.has(place)) continue;
      seen.add(place);
      const { folders: inner, files: names } = await inside(folder, room, () => true);
      for (const file of names) {
        const { prompt, description } = file.endsWith(".toml") ? await toml(file) : {};
        if (typeof prompt !== "string") continue;
        const name = relative(root, file).slice(0, -5).split(/[\\/]/).map((one) => one.replace(/[^\w.-]/g, "_")).map((one) => one.length > 50 ? `${one.slice(0, 47)}...` : one).join(":");
        found.push({ name, about: typeof description === "string" ? description.replace(/\s+/g, " ").trim().slice(0, 200) : "" });
      }
      next.push(...inner);
    }
    at = next;
  }
  return found;
}

/** Its own, the skills, and the command files of the person, the project and what was installed. */
export async function commands(folder: string, processes: Running["processes"] = []): Promise<Command[]> {
  const home = (await geminiHomes({ processes }))[0]!, [settings, project, on] = await Promise.all([json(join(home, "settings.json")), json(join(folder, ".gemini", "settings.json")), json(join(home, "extensions", "extension-enablement.json"))]);
  // in the person's own folder both are the same
  const trusted = await isTrusted(home, folder, settings, processes), here = trusted && join(folder, ".gemini") !== home;
  const all = await Promise.all((await folders(join(home, "extensions"))).map(async (at) => {
    const { type, source } = await json(join(at, ".gemini-extension-install.json")), path = type === "link" && typeof source === "string" ? source : at, { name } = await json(join(path, "gemini-extension.json"));
    return typeof name === "string" && isOn(part(on, name)["overrides"], folder) ? [{ name, path }] : [];
  })), extensions = all.flat().sort((a, b) => a.name.localeCompare(b.name));
  const off = new Set([settings, ...trusted ? [project] : []].flatMap((one) => strings(part(one, "skills")["disabled"])).map((name) => name.toLowerCase())), without = [settings, ...trusted ? [project] : []].some((one) => part(one, "skills")["enabled"] === false);
  const skillsIn = async (at: string, of?: string) => without ? [] : (await skills(at, { named: true })).map(({ name, about }) => ({ skill: name.replace(/[:\\/<>*?"|]/g, "-"), about, of })).filter(({ skill }) => !off.has(skill.toLowerCase()));
  // of two skills of one name the last one counts
  const named = new Map((await Promise.all([
    ...extensions.map(({ name, path }) => skillsIn(join(path, "skills"), name)), skillsIn(join(home, "skills")), skillsIn(join(dirname(home) === homedir() ? homedir() : dirname(home), ".agents", "skills")),
    ...here ? [skillsIn(join(folder, ".gemini", "skills")), skillsIn(join(folder, ".agents", "skills"))] : [],
  ])).flat().map((skill) => [skill.skill, skill] as const));
  const found = [
    ...[...named.values()].map(({ skill, about, of }) => ({ name: skill.trim().replace(/\s+/g, "-"), about, of, prefix: of === undefined ? "" : `${of}:`, always: of !== undefined })),
    ...(await files(join(home, "commands"))).map((command) => ({ ...command, prefix: "user.", always: false })),
    ...here ? (await files(join(folder, ".gemini", "commands"))).map((command) => ({ ...command, prefix: "workspace.", always: false })) : [],
    ...trusted ? (await Promise.all(extensions.map(async ({ name, path }) => (await files(join(path, "commands"))).map((command) => ({ ...command, prefix: `${name}:`, always: false }))))).flat() : [],
  ];
  // two of one name are both called by where they are from
  const plain = found.filter(({ always }) => !always).map(({ name }) => name), names = new Set(TAKEN);
  return listed(own(OWN), found.map(({ name, about, prefix, always }) => {
    const base = always || TAKEN.includes(name) || plain.filter((other) => other === name).length > 1 ? prefix + name : name;
    let called = base;
    for (let n = 1; names.has(called); n++) called = `${base}${n}`;
    names.add(called);
    return { name: called, about };
  }));
}

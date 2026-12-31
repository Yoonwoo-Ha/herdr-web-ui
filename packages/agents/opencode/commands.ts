import { isAbsolute, join } from "node:path";
import type { Command, Running } from "../agent.ts";
import { files, json, listed, own, skills, upwards } from "../commands.ts";
import { homedir, run, settingsOf } from "../homes.ts";

const OWN = {
  compact: "Summarize the conversation to free context", exit: "End OpenCode", init: "Write an AGENTS.md for this project", new: "Start a new conversation",
  redo: "Take the undoing back", review: "Review the changes", undo: "Take the last message back", update: "Update OpenCode",
};
/** What came with its second version, which has the skills behind an `@` instead: only its own list can add one of those to a message, so they are not in this one. */
const SECOND = { cd: "Go to another folder", clear: "Empty the conversation", highlights: "Show what is new", pair: "Connect another device", reload: "Read its settings anew", rename: "Name the conversation", restart: "Start its server anew", stats: "Show what was used", terminal: "Open a terminal" };

/**
 * What of its own its list only writes down, for what is to follow, and some only since a version: before that it did `rename` at once, and had none of the others.
 * All else of its own it does at once, but for `cd`: behind that and a blank it lists folders, of which Enter would take the first one.
 */
const WRITTEN = ["init", "review"], WRITTEN_SINCE: ReadonlyMap<string, string> = new Map([["rename", "2.0.0"], ["btw", "2.0.8"], ["side", "2.7.0"]]);

/** The skill that its first version brings along, in the program itself. */
const BROUGHT: Command = { name: "customize-opencode", about: "Change OpenCode's own settings, agents, skills and plugins" };

/** The commands somebody wrote into its settings. */
const written = async (folder: string): Promise<Command[]> => (await Promise.all(["opencode.json", "opencode.jsonc"].map((file) => json(join(folder, file))))).flatMap((settings) => Object.entries(Object(settings["command"] ?? settings["commands"]) as Record<string, { description?: unknown } | null>)
  .map(([name, command]) => ({ name, about: typeof command?.description === "string" ? command.description : "" })));

/** The version of the one that this `PATH` finds, null while nobody knows. */
const versions = new Map<string, Promise<string | null>>();
const isFrom = (version: string, since: string): boolean => Bun.semver.order(version, since) >= 0;
/** What the one that works in `folder` has: its own, and what the person, the project and their skills have added. */
async function known(folder: string, processes: Running["processes"]): Promise<{ version: string | null; itself: Command[]; added: Command[] }> {
  const project = await upwards(folder), itself = processes.filter(({ argv }) => argv.slice(0, 2).some((word) => /(?:^|[\\/])\.?opencode(?:\.exe)?$/i.test(word)));
  // a shell that started it with settings of its own has others. Where nobody may see what it was given, ours count
  const given = (await Promise.all((itself.length > 0 ? itself : processes).map(({ pid, argv }) => settingsOf(pid, argv)))).find((one) => one), told = (name: string): string => (given?.(name) ?? process.env[name]) || "", isOn = (name: string): boolean => /^(?:1|true)$/.test(told(name));
  const path = process.env["PATH"] ?? "", asked = versions.get(path) ?? run(["opencode", "--version"]).then((said) => {
    const version = /\bv?(\d+\.\d+\.\d+)/.exec(said ?? "")?.[1] ?? null;
    if (version === null) versions.delete(path);
    return version;
  });
  versions.set(path, asked);
  const version = await asked, isSecond = version === null ? null : isFrom(version, "2.0.0");
  // it may have been started so that it leaves the skills of others alone, or those of Claude
  const others = isOn("OPENCODE_DISABLE_EXTERNAL_SKILLS") ? [] : [".agents", ...isOn("OPENCODE_DISABLE_CLAUDE_CODE_SKILLS") || isOn("OPENCODE_DISABLE_CLAUDE_CODE") ? [] : [".claude"]];
  const places = [...project.map((at) => join(at, ".opencode")), told("OPENCODE_CONFIG_DIR") || join(told("XDG_CONFIG_HOME") || join(homedir(), ".config"), "opencode")], shared = [...project, homedir()].flatMap((at) => others.map((kind) => join(at, kind)));
  const [ofSettings, ofFiles, ofSkills] = await Promise.all([
    Promise.all([...project, ...places].map(written)),
    Promise.all(places.flatMap((at) => ["commands", "command"].map((kind) => files(join(at, kind), { between: "/" })))),
    isSecond !== false ? [] : Promise.all([...places.flatMap((at) => ["skills", "skill"].map((kind) => join(at, kind))), ...shared.map((at) => join(at, "skills"))].map((root) => skills(root, { deep: 4, strict: true }))),
  ]);
  return { version, itself: own(isSecond ? { ...OWN, ...SECOND } : OWN), added: [...ofSettings.flat(), ...ofFiles.flat(), ...ofSkills.flat(), ...isSecond === false ? [BROUGHT] : []] };
}
export async function commands(folder: string, processes: Running["processes"] = []): Promise<Command[]> {
  const { itself, added } = await known(folder, processes);
  return listed(itself, added);
}

export async function completes(name: string, { folder, processes }: Pick<Running, "folder" | "processes">, isElsewhere: boolean): Promise<boolean> {
  if (WRITTEN.includes(name)) return true;
  // of another PC neither its version nor its files are here
  if (isElsewhere) return false;
  const { version, itself, added } = await known(isAbsolute(folder) ? folder : homedir(), processes), since = WRITTEN_SINCE.get(name), isIn = (all: readonly Command[]): boolean => all.some((one) => one.name === name);
  return (since !== undefined && version !== null && isFrom(version, since)) || (!isIn(itself) && isIn(added));
}

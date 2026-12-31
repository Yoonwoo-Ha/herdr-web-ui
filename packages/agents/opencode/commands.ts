import { isAbsolute, join } from "node:path";
import type { Agent, Command, Running } from "../agent.ts";
import { files, json, listed, own, skills, upwards } from "../commands.ts";
import { homedir, run, settingsOf } from "../homes.ts";

const OWN = {
  compact: "Summarize the conversation to free context", exit: "End OpenCode", init: "Write an AGENTS.md for this project", new: "Start a new conversation",
  redo: "Take the undoing back", review: "Review the changes", undo: "Take the last message back", update: "Update OpenCode",
};
/** What came with its second version, which has the skills behind an `@` instead: only its own list can add one of those to a message, so they are not in this one. */
const SECOND = { cd: "Go to another folder", clear: "Empty the conversation", highlights: "Show what is new", pair: "Connect another device", reload: "Read its settings anew", rename: "Name the conversation", restart: "Start its server anew", stats: "Show what was used", terminal: "Open a terminal" };

/** The skill that its first version brings along since 1.14.46, in the program itself. */
const BROUGHT: Command = { name: "customize-opencode", about: "Change OpenCode's own settings, agents, skills and plugins" };

/** The commands somebody wrote into its settings. */
const written = async (folder: string): Promise<Command[]> => (await Promise.all(["opencode.json", "opencode.jsonc"].map((file) => json(join(folder, file))))).flatMap((settings) => Object.entries(Object(settings["command"] ?? settings["commands"]) as Record<string, { description?: unknown } | null>)
  .map(([name, command]) => ({ name, about: typeof command?.description === "string" ? command.description : "" })));

/** The version of the one that this `PATH` finds, null while nobody knows. */
const versions = new Map<string, Promise<string | null>>();
const isFrom = (version: string, since: string): boolean => Bun.semver.order(version, since) >= 0;
/** The commands of the one that works in `folder`, and which of them are its own, and which are skills of its first version. */
async function known(folder: string, processes: Running["processes"]): Promise<{ all: Command[]; its: Command[]; skilled: Command[] }> {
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
  const skilled = isSecond === false ? [...ofSkills.flat(), ...isFrom(version!, "1.14.46") ? [BROUGHT] : []] : [], its = own(isSecond ? { ...OWN, ...SECOND } : OWN);
  return { all: listed(its, ofSettings.flat(), ofFiles.flat(), skilled), its, skilled };
}
export const commands = async (folder: string, processes: Running["processes"] = []): Promise<Command[]> => (await known(folder, processes)).all;

export async function hasRow(name: string, { folder, processes }: Pick<Running, "folder" | "processes">, isElsewhere: boolean): ReturnType<NonNullable<Agent["hasRow"]>> {
  // of another PC neither its version nor its files are here
  if (isElsewhere) return null;
  const { all, its, skilled } = await known(isAbsolute(folder) ? folder : homedir(), processes), one = all.find((one) => one.name === name);
  return !one ? null : skilled.includes(one) ? "none" : its.includes(one) ? "own" : "added";
}

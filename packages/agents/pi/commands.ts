import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { Command, Running } from "../agent.ts";
import { files, json, listed, type Looks, matching, own, skillAt, skills, upwards } from "../commands.ts";
import { placeOf } from "./store.ts";

/** The person's folder, and the one that Pi keeps all in. */
type Place = Pick<Awaited<ReturnType<typeof placeOf>>, "home" | "agent">;

/** The skills in `roots`, in folders or as files, each behind `skill:`, as pi and what is built on it call them. */
export const skillsOf = async (roots: readonly string[], off?: Exclude<Looks["off"], ReadonlySet<string>>): Promise<Command[]> =>
  called((await Promise.all(roots.map(async (root) => {
    // a folder that is a skill itself is looked into no further
    const itself = await skillAt(root, { named: true, ...off && { off } });
    return itself ?? [...await skills(root, { deep: 4, named: true, ...off && { off } }), ...await files(root, { deep: 1, named: true, off: (file) => basename(file) === "SKILL.md" || off?.(file) === true })];
  }))).flat());
const called = (all: readonly Command[]): Command[] => all.map((skill) => ({ ...skill, name: `skill:${skill.name}` }));

/** What the settings call a place: from where they stand on, or from the person's folder. */
const placed = (entry: string, { home, agent }: Place): string => resolve(agent, entry.replace(/^~(?=\/|$)/, () => home));
/** The places that an entry of the settings means. */
async function meant(entry: string, place: Place): Promise<string[]> {
  const at = placed(entry, place);
  return /[*?[{]/.test(entry) ? matching(at) : [at];
}
/** The skills that the settings name besides: a folder of them, one of them, or a file. */
async function besides(entries: readonly string[], place: Place, off?: (folder: string) => boolean): Promise<Command[]> {
  const places = [...new Set((await Promise.all(entries.map((entry) => meant(entry, place)))).flat())];
  return (await Promise.all(places.map(async (at) => {
    const is = await stat(at).catch(() => null);
    if (is?.isDirectory()) return skillsOf([at], off);
    if (!is?.isFile() || !at.endsWith(".md")) return [];
    return basename(at) === "SKILL.md" ? called(await skillAt(dirname(at), { named: true, ...off && { off } }) ?? []) : called(await files(dirname(at), { deep: 1, named: true, off: (file) => file !== at || off?.(file) === true }));
  }))).flat();
}

/** What the settings say of the person's own skills: `a/path` adds one, `+a/path` also where it is taken out, by `-a/path` or `!a*pattern`. */
async function chosen(place: Place): Promise<{ added: string[]; forced: string[]; off: (folder: string) => boolean }> {
  const { skills } = await json(join(place.agent, "settings.json")), all: string[] = Array.isArray(skills) ? skills.filter((one) => typeof one === "string") : [];
  const paths = all.filter((one) => one.startsWith("-")).map((one) => placed(one.slice(1), place)), globs = all.filter((one) => one.startsWith("!")).map((one) => new Bun.Glob(one.slice(1)));
  return { added: all.filter((one) => !/^[-+!]/.test(one)), forced: all.filter((one) => one.startsWith("+")).map((one) => one.slice(1)), off: (folder) => {
    const file = join(folder, "SKILL.md");
    return paths.some((path) => path === file || path === folder || folder.startsWith(path + sep)) || globs.some((glob) => [folder, file, relative(place.agent, folder), relative(place.agent, file)].some((path) => glob.match(path)));
  } };
}

/** Whether somebody trusts the project, or a folder above it: without that pi leaves alone what lies there. */
async function trusted(folder: string, { agent }: Place): Promise<boolean> {
  const [said, { defaultProjectTrust }] = await Promise.all([json(join(agent, "trust.json")), json(join(agent, "settings.json"))]);
  for (let at = await realpath(folder).catch(() => folder); ; at = dirname(at)) {
    const word = said[at];
    if (typeof word === "boolean") return word;
    if (at === dirname(at)) return defaultProjectTrust === "always";
  }
}

export async function commands(folder: string, processes: Running["processes"] = []): Promise<Command[]> {
  const place = await placeOf({ folder, processes }), [project, { added, forced, off }] = await Promise.all([trusted(folder, place), chosen(place)]), flat = { deep: 1 };
  return listed(own({
    clone: "Go on with a copy of the conversation", compact: "Summarize the conversation to free context", llama: "Manage the models of llama.cpp", mcp: "Look at and manage MCP servers", model: "Choose the model", name: "Name the conversation",
    new: "Start a new conversation", resume: "Go on with an earlier conversation", thinking: "Set how much it thinks",
  }), project ? await files(join(folder, ".pi", "prompts"), flat) : [], await files(join(place.agent, "prompts"), flat),
  await skillsOf(project ? (await upwards(folder, place.home)).flatMap((at) => [join(at, ".pi", "skills"), join(at, ".agents", "skills")]) : []),
  await skillsOf([place.agent, join(place.home, ".agents")].map((at) => join(at, "skills")), off), await besides(added, place, off), await besides(forced, place));
}

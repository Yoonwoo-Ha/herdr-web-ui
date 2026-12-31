import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import type { Agent, Command, Running } from "../agent.ts";
import { files, folders, json, listed, own, skillAt, skills, toml, upwards } from "../commands.ts";
import { homedir, homesFor, settingsOf } from "../homes.ts";

const OWN = {
  btw: "Ask something aside while it works", compact: "Summarize the conversation to free context", "deep-research": "Search the web and write a report", effort: "Set how much it thinks", goal: "Set, look at or clear the lasting goal",
  model: "Choose the model", new: "Start a new conversation", rename: "Name the conversation", resume: "Go on with an earlier conversation",
};
/** All that Grok 1.0.62 does itself by a name: a skill of the same one is called with where it is from. */
const TAKEN = new Set("agents agents-dashboard always-approve announcements auto btw cd changelog clear compact compact-mode config config-agents context context-window copy cost dashboard debug deep-research delete docs doctor dream edit-prompt effort exit expand export feedback find flush fork full fullscreen gboom goal guides help history home hooks hooks-add hooks-list hooks-remove hooks-trust hooks-untrust howto imagine imagine-video import-claude info jump log login logout loop m marketplace mcps mem memory minimal ml model multiline new onboarding personas plan plan-view plugin plugins preferences prefs privacy queue quit recap release-notes reload-plugins remember rename resume rewind session-info sessions settings share show-plan skills status summarize t tasks terminal-check terminal-info terminal-setup theme timeline timestamps title toggle-mouse-reporting tour transcript tutorial undo usage view-plan vim-mode voice welcome workflow workflows yolo".split(" "));

/** Where some of them are from, as Grok calls them where the name alone is not enough. */
interface From { scope: string; plugin?: true; commands: Promise<Command[]> }

/** Its own, and the skills and command files it finds in the folders of others, in those that its settings name, and in plugins. */
export async function commands(folder: string, processes: Running["processes"] = []): Promise<Command[]> {
  const home = (await homesFor({ processes }, ".grok", "GROK_HOME"))[0]!.at, person = homedir();
  const [config, project, given] = await Promise.all([toml(join(home, "config.toml")), upwards(folder), Promise.all(processes.map(({ pid, argv }) => settingsOf(pid, argv))).then((all) => all.find((one) => one))]);
  const settings = Object(config["skills"]) as { paths?: unknown; ignore?: unknown };
  const places = (value: unknown): string[] => Array.isArray(value) ? value.flatMap((one) => { const at = typeof one === "string" ? one.replace(/^~(?=\/|$)/, () => person) : ""; return isAbsolute(at) ? [resolve(at)] : []; }) : [];
  const ignored = places(settings.ignore), off = (at: string): boolean => ignored.some((one) => at === one || at.startsWith(one + sep)), looks = { deep: 4, named: true, off };
  const kinds = [".grok", ".agents", ...[".claude", ".cursor"].filter((kind) => given?.(`GROK_${kind.slice(1).toUpperCase()}_SKILLS_ENABLED`) !== "false")];
  // of Cursor it takes the skills alone
  const both = (at: string, scope: string): From[] => [{ scope, commands: skills(join(at, "skills"), looks) }, ...basename(at) === ".cursor" || ignored.includes(join(at, "commands")) ? [] : [{ scope, commands: files(join(at, "commands"), { deep: 1 }) }]];
  const plugin = (at: string, scope: string): From => ({ scope, plugin: true, commands: skills(join(at, "skills"), looks) });
  const inPlugins = await Promise.all([...project.flatMap((at) => [join(at, ".grok"), join(at, ".claude")]), home, join(person, ".claude")].map((at) => folders(join(at, "plugins"))));
  const { plugins } = await json(join(person, ".claude", "plugins", "installed_plugins.json"));
  const all: From[] = [
    ...project.flatMap((at, up) => kinds.flatMap((kind) => both(join(at, kind), up > 0 && up === project.length - 1 ? "repo" : "local"))),
    ...both(home, "user"), ...kinds.slice(1).flatMap((kind) => both(join(person, kind), "user")),
    ...places(settings.paths).flatMap((at) => [
      basename(at) === "SKILL.md" ? skillAt(dirname(at), { named: true, off }) : at.endsWith(".md") ? files(dirname(at), { deep: 1, named: true, off: (file) => file !== at || off(file) }) : skillAt(at, { named: true, off }), skills(at, looks),
    ].map((commands) => ({ scope: "user", commands: commands.then((those) => those ?? []) }))),
    ...both(join(home, "bundled"), "bundled"),
    ...inPlugins.flat().map((at) => plugin(at, basename(at))),
    ...Object.entries(Object(plugins) as Record<string, unknown>).flatMap(([name, those]) => (Array.isArray(those) ? those : []).flatMap((one: { installPath?: unknown } | null) => typeof one?.installPath === "string" ? [plugin(one.installPath, name.split("@")[0]!)] : [])),
  ];
  const named = new Map<string, Map<string, { command: Command; plugin: boolean }>>();
  for (const { scope, plugin = false, commands } of all) for (const command of await commands) {
    const those = named.get(command.name) ?? new Map<string, { command: Command; plugin: boolean }>();
    if (!those.has(scope)) those.set(scope, { command, plugin });
    named.set(command.name, those);
  }
  return listed(own(OWN), [...named].flatMap(([name, those]) => {
    // the one that comes with Grok gives way to any other but a plugin's
    if ([...those].some(([scope, { plugin }]) => scope !== "bundled" && !plugin)) those.delete("bundled");
    const several = TAKEN.has(name) || [...those.values()].filter(({ plugin }) => !plugin).length > 1;
    return [...those].map(([scope, { command, plugin }]) => several || plugin ? { ...command, name: `${scope}:${name}` } : command);
  }));
}

/** `Agent.hasRow`. What it does itself it has on any PC. */
export async function hasRow(name: string, { folder, processes }: Pick<Running, "folder" | "processes">, isElsewhere: boolean): ReturnType<NonNullable<Agent["hasRow"]>> {
  if (TAKEN.has(name.toLowerCase())) return "own";
  return !isElsewhere && (await commands(isAbsolute(folder) ? folder : homedir(), processes)).some((one) => one.name === name) ? "added" : null;
}

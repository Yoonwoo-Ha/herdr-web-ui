import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { Command, Running } from "../agent.ts";
import { folders, inside, json, listed, own, text, upwards, yaml } from "../commands.ts";
import { homedir, settingsOf } from "../homes.ts";

const OWN = {
  "add-dir": "Add a folder to this session", advisor: "Have a second model look at each turn", browser: "Show or hide the browser it uses", btw: "Ask something aside while it works", compact: "Summarize the conversation to free context",
  computer: "Turn the use of the computer on or off", dump: "Copy the whole conversation", export: "Export the conversation", "extended-context": "Turn the larger context on or off", fast: "Turn fast mode on or off", force: "Make the next turn use a tool",
  "forget-approvals": "Forget what was allowed for good", fresh: "Start anew with the provider, in the same conversation", handoff: "Sum the session up and go on with that", init: "Write an AGENTS.md for this project", jobs: "Show what runs in the background",
  memory: "Look at and look after its memory", model: "Choose the model", modelpreset: "Keep and change sets of models", pin: "Keep this session at the top", prewalk: "Hand over once to another model", ratchet: "Improve a prompt by its measure",
  "reload-plugins": "Load skills, commands and plugins anew", "remove-dir": "Take a folder out of this session", rename: "Name the conversation", resume: "Go on with an earlier conversation", retry: "Try the last turn again", security: "Look for security faults",
  shake: "Drop what is large from the context", share: "Share the conversation by a link", skillful: "Tell it of all skills or not", slow: "Turn slow mode on or off", ssh: "Manage SSH hosts", switch: "Choose the model for this session", todo: "Show or change the list of what is to do",
  trace: "Show this session's course", wt: "Go on in a new worktree",
};

/** All that omp 18.12.3 does itself by a name: a file of that name is never run. */
const TAKEN = new Set("add-dir advisor agents branch browser btw changelog cleanse clear collab compact computer context copy debug delete dirs dump effort exit export extended-context extensions fast force force: forget-approvals fork fresh git goal guided-goal handoff hotkeys hub init jobs join leave live login logout loop marketplace mcp memory model modelpreset models move new omfg open pause pin plan plan-review plugin plugins prewalk providers q queue quit ratchet record reload-plugins remove-dir rename restart resume retry rewind seance security session settings setup shake share skillful skills slow ssh stats status switch tan todo tools trace tree usage vibe worktree wt".split(" "));

type Fields = Readonly<Record<string, unknown>>;
/** A folder with skills or commands in it: whose it is, and the program it is made for. */
interface Place { at: string; level: "User" | "Project"; of: string; plugin?: string; isPlugin?: true }
interface Skill { name: string; file: string; fields: Fields; body: string }

const object = (value: unknown): Fields => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Fields : {};
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];
const real = (path: string): Promise<string> => realpath(path).catch(() => path);
const isThere = (path: string): Promise<boolean> => stat(path).then(() => true, () => false);

/** What stands at the top of a file, and what is below. One that is no strict YAML is read line by line, as omp does. */
function split(all: string): { fields: Fields; body: string } {
  const [whole = "", top] = /^---\r?\n([^]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(all) ?? [];
  if (top === undefined) return { fields: {}, body: all };
  const body = all.slice(whole.length);
  try { return { fields: object(Bun.YAML.parse(top)), body }; } catch { return { fields: Object.fromEntries([...top.matchAll(/^([\w-]+):[ \t]*(.*)$/gm)].map(([, name, value]) => [name, value!.trim()])), body }; }
}

/** The skills in the folders of one. */
async function skillsIn(folder: string): Promise<Skill[]> {
  const found: Skill[] = [];
  for (const at of await folders(folder)) {
    const file = join(at, "SKILL.md"), all = await text(file, true);
    if (all === null) continue;
    const { fields, body } = split(all), name = typeof fields["name"] === "string" && fields["name"] ? fields["name"].trim() : basename(at);
    if (typeof fields["description"] === "string" && fields["description"].trim() && name && !name.startsWith(".") && !/[\\/]/.test(name) && fields["enabled"] !== false) found.push({ name, file, fields, body });
  }
  return found;
}

interface Rule { base: string; not: boolean; folder: boolean; glob: Bun.Glob }
/** What the `.gitignore` of a folder says of all that is in it. */
const rulesOf = async (base: string): Promise<Rule[]> => (await text(join(base, ".gitignore"), true) ?? "").split(/\r?\n/).flatMap((line) => {
  const [, not, rooted, name, folder] = /^(!?)(\/?)(.*?)(\/?)[ \t]*$/.exec(line) ?? [];
  return !name || line.startsWith("#") ? [] : [{ base, not: not === "!", folder: folder === "/", glob: new Bun.Glob((rooted || name.includes("/") ? "" : "**/") + name.replace(/[{}]/g, "\\$&")) }];
});
/** Whether Git leaves a file alone by these rules, those of a folder after those of the ones above it. `top`: the highest that has any. */
function isLeft(file: string, top: string, rules: readonly Rule[]): boolean {
  // what lies in a folder that is left alone is left alone with it
  for (let at = top, rest = relative(top, file).split(sep); rest.length > 0; rest = rest.slice(1)) {
    at = join(at, rest[0]!);
    const last = rules.findLast(({ base, folder, glob }) => { const path = relative(base, at).split(sep); return (!folder || rest.length > 1) && path[0] !== ".." && glob.match(path.join("/")); });
    if (last && !last.not) return true;
  }
  return false;
}
/** The Markdown files of a folder; `deep`: and of those in it. */
async function filesIn(folder: string, deep: boolean): Promise<string[]> {
  if (!await isThere(folder)) return [];
  const above: string[] = [], all: string[] = [], room = { left: 5_000 }, seen = new Set<string>();
  for (let at = folder; ; at = dirname(at)) { above.unshift(at); if (at === dirname(at) || await isThere(join(at, ".git"))) break; }
  const rules = (await Promise.all(above.map(rulesOf))).flat();
  for (let next = [folder]; next.length > 0;) {
    const at = next.shift()!, place = await real(at);
    if (seen.has(place)) continue;
    seen.add(place);
    if (at !== folder) rules.push(...await rulesOf(at));
    const { folders, files } = await inside(at, room);
    all.push(...files.sort().filter((file) => file.endsWith(".md") && !isLeft(file, above[0]!, rules)));
    // a link would lead out of it
    if (deep) next.push(...(await Promise.all(folders.sort().map(async (one) => await lstat(one).then((is) => is.isDirectory(), () => false) ? [one] : []))).flat());
  }
  return all;
}

const SCHEMA = "https://agent-plugins.org/schemas/";
/** Whether a plugin says that it is one for any program: then it is held to that form, and is none where it breaks it. */
async function portable(at: string): Promise<boolean | null> {
  const says = await json(join(at, "plugin.json")), name = says["name"];
  if (typeof says["$schema"] !== "string" || !says["$schema"].startsWith(SCHEMA)) return null;
  return says["$schema"] === `${SCHEMA}1.0.0/plugin.schema.json` && typeof name === "string" && name.length <= 64 && /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name) && !/--|\.\./.test(name)
    && ["version", "description", "homepage", "repository", "license"].every((key) => says[key] === undefined || typeof says[key] === "string");
}
const isPortable = ({ name, file, fields }: Skill): boolean => fields["name"] === basename(dirname(file)) && name.length <= 64 && name === name.toLowerCase() && /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u.test(name) && String(fields["description"]).length <= 1024
  && Object.keys(fields).every((key) => ["name", "description", "license", "allowed-tools", "metadata", "compatibility"].includes(key)) && ["license", "allowed-tools", "compatibility"].every((key) => fields[key] === undefined || typeof fields[key] === "string")
  && (typeof fields["compatibility"] !== "string" || fields["compatibility"].length <= 500) && (fields["metadata"] === undefined || (fields["metadata"] !== null && typeof fields["metadata"] === "object" && !Array.isArray(fields["metadata"]) && Object.values(fields["metadata"]).every((value) => typeof value === "string")));

/** What a second skill of one name is called by: its plugin, the folder that has it, or the program it is made for. */
function spaceOf(file: string, { plugin, of }: Place): string {
  const parts = file.split(/[\\/]/), at = parts.lastIndexOf("skills"), owner = at > 0 ? parts[at - 1]! : parts.at(-3)!, cached = owner.split("___"), root = plugin ?? (cached.length === 3 ? cached[1]! : owner);
  return !root || root.startsWith(".") ? of : root.replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "") || of;
}

/** Those programs whose folders of the person omp takes in where somebody wants that. */
const OTHERS = new Set(["codex", "claude", "claude-plugins", "opencode"]);

/** Its own, and the skills, command files and prompts that it finds as its settings have it: in its own folders, in those of other programs, and in plugins. */
export async function commands(folder: string, processes: Running["processes"] = []): Promise<Command[]> {
  const person = homedir(), given = (await Promise.all(processes.map(({ pid, argv }) => settingsOf(pid, argv)))).find((one) => one), told = (name: string): string => (given ? given(name) : process.env[name]) || "";
  const expand = (path: string): string => resolve(folder, path.replace(/^~(?=\/|$)/, () => person)), root = join(person, told("PI_CONFIG_DIR") || ".omp");
  const first = (await yaml(join(root, "agent", "config.yml")))["profile"], profile = told("OMP_PROFILE") || told("PI_PROFILE") || (typeof first === "string" ? first : "");
  const agent = profile !== "default" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile) ? join(root, "profiles", profile, "agent") : told("PI_CODING_AGENT_DIR") ? expand(told("PI_CODING_AGENT_DIR")) : join(root, "agent");
  const [theirs, ours, project] = await Promise.all([yaml(join(agent, "config.yml")), yaml(join(folder, ".omp", "config.yml")), upwards(folder)]);
  const said = { ...object(theirs["skills"]), ...object(ours["skills"]) }, files = { ...object(theirs["commands"]), ...object(ours["commands"]) }, either = (key: string): string[] => strings(Array.isArray(ours[key]) ? ours[key] : theirs[key]);

  const user = (at: string, of: string): Place => ({ at, level: "User", of }), near = (at: string, of: string): Place => ({ at, level: "Project", of }), above = (dir: string, of: string): Place[] => project.map((at) => near(join(at, dir), of));
  // the person's folder is a project as well where somebody works in it, outside of any other
  const top = project.at(-1), last = top === undefined ? person : await isThere(join(top, ".git")) ? null : dirname(top), all = last === person ? [...project, person] : project;
  const mine = user(agent, "native"), here = near(join(folder, ".omp"), "native"), claudes = told("CLAUDE_CONFIG_DIR") ? expand(told("CLAUDE_CONFIG_DIR")) : join(person, ".claude");
  const agents = [...project.flatMap((at) => [near(join(at, ".agent"), "agents"), near(join(at, ".agents"), "agents")]), user(join(person, ".agent"), "agents"), user(join(person, ".agents"), "agents")];
  const codex = [user(join(person, ".codex"), "codex"), near(join(folder, ".codex"), "codex")], opencode = [user(join(person, ".config", "opencode"), "opencode"), near(join(folder, ".opencode"), "opencode")], github = near(join(folder, ".github"), "github");

  const plugins = async (): Promise<Place[]> => {
    const isOurs = Array.isArray(ours["extensions"]), named = either("extensions").map((at): Place => ({ at: expand(at), level: isOurs ? "Project" : "User", of: "omp-plugins", isPlugin: true })), installed = new Map<string, Place>(), bought = new Map<string, Place[]>();
    const nearest = (await Promise.all(all.map(async (at) => await isThere(join(at, ".omp")) || await isThere(join(at, ".git")) ? [at] : []))).flat()[0] ?? folder, repository = (await Promise.all(all.map(async (at) => await isThere(join(at, ".git")) ? [at] : []))).flat()[0] ?? folder;
    const scopes = [user(join(root, "plugins"), "omp-plugins"), near(join(nearest, ".omp", "plugins"), "omp-plugins")], off = strings((await json(join(folder, ".omp", "plugin-overrides.json")))["disabled"]);
    for (const { at, level, of } of scopes) {
      const [lock, wanted] = await Promise.all([json(join(at, "omp-plugins.lock.json")), json(join(at, "package.json"))]), known = object(lock["plugins"]);
      for (const name of new Set([...Object.keys(object(wanted["dependencies"])), ...Object.keys(known)])) {
        const its = await json(join(at, "node_modules", name, "package.json"));
        if ((its["omp"] || its["pi"]) && object(known[name])["enabled"] !== false && !off.includes(name)) installed.set(name, { at: join(at, "node_modules", name), level, of, isPlugin: true });
      }
    }
    const turned = Object.assign({}, ...(await Promise.all([join(claudes, "settings.json"), ...[...all].reverse().flatMap((at) => ["settings.json", "settings.local.json"].map((file) => join(at, ".claude", file)))].map(json))).map((one) => object(one["enabledPlugins"]))) as Fields;
    for (const { at, level, of } of [user(join(claudes, "plugins"), "claude-plugins"), ...scopes]) for (const [id, those] of Object.entries(object((await json(join(at, "installed_plugins.json")))["plugins"]))) {
      bought.set(id, (Array.isArray(those) ? those.map(object) : []).flatMap((one): Place[] => {
        const isNear = one["scope"] === "project" || one["scope"] === "local" || level === "Project";
        if (one["enabled"] === false || typeof one["installPath"] !== "string" || (of === "claude-plugins" && (turned[id] === false || (isNear && turned[id] !== true && one["projectPath"] !== repository)))) return [];
        return [{ at: one["installPath"], level: isNear ? "Project" : "User", of: "claude-plugins", isPlugin: true, plugin: id.split("@")[0]! }];
      }));
    }
    return [...named, ...installed.values(), ...[...bought.values()].flat()];
  };
  const forms = await Promise.all((await plugins()).map(async (place) => ({ place, form: await portable(place.at) }))), kept = (isBought: boolean): Place[] => forms.flatMap(({ place, form }) => form === null && (place.plugin !== undefined) === isBought ? [place] : []), strict = [true, false].flatMap((isBought) => forms.flatMap(({ place, form }) => form && (place.plugin !== undefined) === isBought ? [place] : []));
  /** Where a plugin has them: its manifest may name other folders in it. */
  const foldersOf = async ({ at, plugin }: Place, kind: "skills" | "commands"): Promise<string[]> => {
    if (plugin === undefined) return [join(at, kind)];
    const says = await json(join(at, ".claude-plugin", "plugin.json")), named = says[kind] ?? (kind === "commands" ? says["slash-commands"] : undefined), those = typeof named === "string" ? [named] : strings(named);
    return [...new Set([...kind === "skills" || those.length === 0 ? [join(at, kind)] : [], ...those.map((one) => resolve(at, one))])].filter((one) => !relative(at, one).startsWith(".."));
  };

  const offOf = new Set(either("disabledProviders")), on = new Set(either("enabledProviders")), isOn = ({ of }: Place): boolean => !offOf.has(of);
  const isWanted = ({ of, level }: Place): boolean => level === "User" && OTHERS.has(of) && [of, "*", "all", ...of === "claude-plugins" ? ["claude"] : []].some((one) => on.has(one));
  const isAny = ["enableCodexUser", "enableClaudeUser", "enableClaudeProject", "enablePiUser", "enablePiProject"].some((key) => said[key] !== false), switches: Record<string, string> = { native: "Pi", agents: "Agents", claude: "Claude" };
  const takes = (place: Place): boolean => { const key = switches[place.of] ? `enable${switches[place.of]}${place.level}` : place.of === "codex" && place.level === "User" ? "enableCodexUser" : null; return isOn(place) && ((key ? said[key] !== false : isAny) || isWanted(place)); };

  const found = new Map<string, Skill>(), seen = new Set<string>(), globs = (key: string): Bun.Glob[] => strings(said[key]).map((one) => new Bun.Glob(one)), ignored = globs("ignoredSkills"), only = globs("includeSkills"), disabled = new Set([...strings(theirs["disabledExtensions"]), ...strings(ours["disabledExtensions"])]);
  const isOut = (name: string): boolean => disabled.has(`skill:${name}`) || ignored.some((glob) => glob.match(name));
  const add = async (place: Place, folders: readonly string[], isStrict = false): Promise<void> => {
    for (const at of folders) for (const skill of await skillsIn(at)) {
      const file = await real(skill.file), same = [...found.values()].filter(({ name }) => name === skill.name);
      if (isOut(skill.name) || seen.has(file) || (isStrict && (!isPortable(skill) || relative(await real(place.at), file).startsWith("..")))) continue;
      // what omp has learned by itself gives way to what somebody wrote, and the same one twice is one
      if (same.length > 0 && (place.of === "managed" || same.some(({ fields, body }) => body === skill.body && Bun.deepEquals(fields, skill.fields)))) continue;
      let name = skill.name;
      for (let count = 1, space = `${spaceOf(skill.file, place)}/${skill.name}`; found.has(name); count++) name = count === 1 ? space : `${space}~${count}`;
      if (isOut(name)) continue;
      found.set(name, skill);
      seen.add(file);
    }
  };
  if (said["enabled"] !== false && said["enableSkillCommands"] !== false) {
    for (const at of strings(said["customDirectories"])) await add(user(expand(at), "custom"), [expand(at)]);
    for (const place of [...all.map((at) => near(join(at, ".omp"), "native")), mine, ...kept(false), user(claudes, "claude"), ...above(".claude", "claude"), ...strict, ...kept(true), ...agents, ...codex, ...opencode, github]) if (takes(place)) await add(place, strict.includes(place) ? [join(place.at, "skills")] : await foldersOf(place, "skills"), strict.includes(place));
    await add(user(agent, "managed"), [join(agent, "managed-skills")]);
  }

  const written = new Map<string, Command>(), write = (name: string, about: unknown): void => { if (!TAKEN.has(name) && !written.has(name)) written.set(name, { name, about: typeof about === "string" ? about.replace(/\s+/g, " ").trim().slice(0, 200) : "" }); };
  const take = async (file: string, name: (own: string | undefined) => string[]): Promise<void> => { const all = await text(file, true); if (all === null) return; const { fields } = split(all); for (const one of name(typeof fields["name"] === "string" ? fields["name"] : undefined)) write(one, fields["description"]); };
  for (const place of [here, mine, ...kept(false), user(claudes, "claude"), near(join(folder, ".claude"), "claude"), ...kept(true), ...agents, ...codex, ...opencode]) {
    if (!isOn(place) || (/^(?:claude|opencode)$/.test(place.of) && files[`enable${place.of === "claude" ? "Claude" : "Opencode"}${place.level}`] === false && !isWanted(place))) continue;
    for (const at of await foldersOf(place, "commands")) for (const file of await filesIn(at, place.of === "claude")) await take(file, (own) => {
      const name = /^(?:codex|opencode)$/.test(place.of) && own || basename(file, ".md"), path = relative(at, file).slice(0, -3).split(sep);
      return [place.plugin === undefined ? name : `${place.plugin}:${name}`, ...path.length > 1 ? [path.join(":")] : []];
    });
  }
  for (const place of [mine, here, ...kept(false), ...agents, ...codex, github]) if (isOn(place)) for (const file of await filesIn(join(place.at, "prompts"), place.of === "native")) {
    if (place.of !== "github" || file.endsWith(".prompt.md")) await take(file, (own) => [/^(?:github|codex)$/.test(place.of) && own || basename(file, place.of === "github" ? ".prompt.md" : ".md")]);
  }
  const skills = [...found].filter(([name]) => only.length === 0 || only.some((glob) => glob.match(name)));
  return listed(own(OWN), [...written.values()], skills.map(([name, { fields }]) => ({ name: `skill:${name}`, about: String(fields["description"]).replace(/\s+/g, " ").trim().slice(0, 200), inside: true as const })));
}

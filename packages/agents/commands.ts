import { constants } from "node:fs";
import { open, opendir, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { Command } from "./agent.ts";
import { homedir } from "./homes.ts";

/** So many names are looked at below one folder, and so much is read of a file: anybody may have written them, and a link may lead to a whole disk. */
const NAMES = 5_000, TOP_BYTES = 8_192, WHOLE_BYTES = 2_000_000;

/** The first bytes of a plain file, or `whole` of it; null for what is none or longer. A pipe of that name would never end. */
export async function text(path: string, whole = false, flags = 0): Promise<string | null> {
  try {
    await using file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | flags);
    const { size, ...is } = await file.stat().then((of) => ({ size: of.size, file: of.isFile() }));
    if (!is.file || (whole && size > WHOLE_BYTES)) return null;
    const { buffer, bytesRead } = await file.read(Buffer.alloc(whole ? size : TOP_BYTES), 0, whole ? size : TOP_BYTES, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } catch { return null; }
}
/** What a file of settings says; nothing where there is none, or none that can be read. */
const parsed = (parse: (text: string) => unknown) => async (file: string): Promise<Record<string, unknown>> => {
  try { return Object(parse(await text(file, true) ?? "")) as Record<string, unknown>; } catch { return {}; }
};
export const json = parsed(Bun.JSONC.parse), toml = parsed(Bun.TOML.parse), yaml = parsed(Bun.YAML.parse);

/** What is in a folder, as long as there is room for more names; `shows`: which of the hidden ones too. */
export async function inside(folder: string, room: { left: number } = { left: NAMES }, shows?: (name: string) => boolean): Promise<{ folders: string[]; files: string[] }> {
  const found = { folders: [] as string[], files: [] as string[] };
  try {
    for await (const entry of await opendir(folder)) {
      if (room.left-- <= 0) break;
      if (entry.name.startsWith(".") && !shows?.(entry.name)) continue;
      if (!entry.isFile()) found.folders.push(join(folder, entry.name));
      if (!entry.isDirectory()) found.files.push(join(folder, entry.name));
    }
  } catch { /* it has none */ }
  return found;
}

const said = (top: Record<string, unknown>, name: string): string => JSON.stringify(top[name] ?? "").replaceAll('"', "").toLowerCase();
/** What the head of such a file says, of which this is the top: its lines between two rules. */
export const headOf = (top: string): string => /^---\r?\n([^]*?)\r?\n---/.exec(top)?.[1] ?? "";
/** Its values; none where it is no YAML, as such a file still has its name. */
const valuesOf = (top: string): Record<string, unknown> | null => { try { return Object(Bun.YAML.parse(headOf(top))) as Record<string, unknown>; } catch { return {}; } };
/** What stands at the top of a skill or a command file; `named`: by the name in it; `told`: one that has no word about itself is none. */
function read(top: string, name: string, named = false, told = named, strict = false, reads = valuesOf): Command[] {
  const of = reads(top);
  if (of === null || /^(?:false|no|off|0)$/.test(said(of, "user-invocable")) || said(of, "disable-slash-command") === "true") return [];
  const own = of["name"], about = typeof of["description"] === "string" ? of["description"].replace(/\s+/g, " ").trim().slice(0, 200) : "";
  if (told && !about) return [];
  if (strict && (own !== name || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || !/^(?:undefined|string)$/.test(typeof of["description"]) || String(of["description"]).length > 1024)) return [];
  return [{ name: named && typeof own === "string" && /^.{1,100}$/.test(own) ? own : name, about }];
}

export interface Looks {
  deep?: number;
  /** By what stands at their top, else by their folder. */
  named?: boolean;
  /** One that says nothing about itself there is none: so it is for most that go by that name. */
  told?: boolean;
  /** As OpenCode takes them: only one whose name stands there too, in small letters and digits, and with no long word about itself. */
  strict?: boolean;
  /** What that program reads at the top of one; null where it leaves that out. */
  reads?: (top: string) => Record<string, unknown> | null;
  /** Folders of these names it does not go into. */
  skips?: ReadonlySet<string>;
  /** The real folders of those that are turned off. */
  off?: ReadonlySet<string> | ((folder: string) => boolean);
  /** As Codex looks: also in the folders of a skill, and at no `SKILL.md` that is a link. What it gives for a real folder stands before the name. */
  space?: (folder: string) => Promise<string | null>;
}
/** The skills in the folders of `root`, and in the folders of those down to `deep`. */
export async function skills(root: string, { deep = 1, named = false, told = named, strict = false, reads, skips, off, space }: Looks = {}): Promise<Command[]> {
  const found: Command[] = [], seen = new Set<string>(), room = { left: NAMES };
  let folders = [root];
  for (let depth = 0; depth <= deep; depth++) {
    const next: string[] = [];
    for (const folder of folders) {
      // links may lead round in a circle
      const place = await realpath(folder).catch(() => null);
      if (place === null || seen.has(place)) continue;
      seen.add(place);
      const top = depth > 0 ? await text(join(folder, "SKILL.md"), false, space && constants.O_NOFOLLOW) : null;
      if (top !== null && !(typeof off === "function" ? off(folder) : off?.has(place))) {
        const before = await space?.(place);
        found.push(...read(top, basename(folder), named, told, strict, reads).map((skill) => before ? { ...skill, name: `${before}:${skill.name}` } : skill));
      }
      if ((top === null || space) && depth < deep) next.push(...(await inside(folder, room)).folders.filter((one) => !skips?.has(basename(one))));
    }
    folders = next;
  }
  return found;
}

/** What a pattern of whole paths means, among so many names at most: it may be one for the whole disk. */
export async function matching(pattern: string): Promise<string[]> {
  const parts = pattern.split(/[\\/]/), first = parts.findIndex((part) => /[*?[{]/.test(part)), glob = new Bun.Glob(pattern.replaceAll("\\", "/")), found: string[] = [], room = { left: NAMES };
  // a hidden folder is meant only where the pattern says its dot
  const hidden = parts.slice(first).filter((part) => part.startsWith(".")).map((part) => new Bun.Glob(part)), shows = (name: string): boolean => hidden.some((one) => one.match(name));
  // one that goes any way down is followed until the names are used up
  const deep = pattern.includes("**") ? Infinity : parts.length - first;
  // a drive of Windows by its letter alone is the folder one is in there, and not its top
  let at = [{ folder: `${parts.slice(0, first).join("/")}${first === 1 ? "/" : ""}`, above: [] as readonly string[] }];
  for (let depth = 0; depth < deep && at.length > 0 && room.left > 0; depth++) {
    const next: typeof at = [];
    for (const { folder, above } of at) {
      // a link may lead round in a circle; one beside the folder it leads to is a way of its own
      const place = await realpath(folder).catch(() => null);
      if (place === null || above.includes(place)) continue;
      const { folders, files } = await inside(folder, room, shows);
      found.push(...[...new Set([...folders, ...files])].filter((one) => glob.match(one.replaceAll("\\", "/"))));
      next.push(...folders.map((one) => ({ folder: one, above: [...above, place] })));
    }
    at = next;
  }
  return found;
}

/** The skill that lies in this very folder, none where it is turned off or says nothing of itself; null where there is no file of one. */
export async function skillAt(folder: string, { named, told, reads, off }: Pick<Looks, "named" | "told" | "reads"> & { off?: (folder: string) => boolean } = {}): Promise<Command[] | null> {
  const top = await text(join(folder, "SKILL.md"));
  return top === null ? null : off?.(folder) ? [] : read(top, basename(folder), named, told, false, reads);
}

/** The command files in `root`, and in its folders down to `deep`: `git/commit.md` is `git:commit`. `named`, `told`, `off`: as with skills, of which some programs take such files too. */
export async function files(root: string, { between = ":", deep = 4, named = false, told = named, reads, off }: { between?: string; deep?: number } & Pick<Looks, "named" | "told" | "reads" | "off"> = {}): Promise<Command[]> {
  const found: Command[] = [], seen = new Set<string>(), room = { left: NAMES };
  let folders = [{ at: root, before: "" }];
  for (let depth = 0; depth < deep; depth++) {
    const next: typeof folders = [];
    for (const { at, before } of folders) {
      const place = await realpath(at).catch(() => null);
      if (place === null || seen.has(place)) continue;
      seen.add(place);
      const { folders: inner, files } = await inside(at, room);
      for (const file of files) if (file.endsWith(".md") && !(typeof off === "function" ? off(file) : off?.has(file))) { const top = await text(file); if (top !== null) found.push(...read(top, before + basename(file, ".md"), named, told, false, reads)); }
      next.push(...inner.map((folder) => ({ at: folder, before: `${before}${basename(folder)}${between}` })));
    }
    folders = next;
  }
  return found;
}

/** The folder and those above it, up to its repository or the person's folder, as the program that looks there finds that. */
export async function upwards(folder: string, home = homedir()): Promise<string[]> {
  const all: string[] = [], end = resolve(home);
  for (let at = folder; at !== end && at !== dirname(at); at = dirname(at)) {
    all.push(at);
    if (await stat(join(at, ".git")).then(() => true, () => false)) break;
  }
  return all;
}

/** The folders in one, by name, `1.9` before `1.10`. */
export const folders = async (root: string): Promise<string[]> => (await inside(root, { left: NAMES })).folders.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));

/** What a program does itself, by name. */
export const own = (commands: Readonly<Record<string, string>>): Command[] => Object.entries(commands).map(([name, about]) => ({ name, about }));

/** By name; the first of a name counts. One with a blank in it nobody can type. */
export const listed = (...commands: readonly (readonly Command[])[]): Command[] =>
  [...new Map(commands.flat().filter(({ name }) => !/\s/.test(name)).reverse().map((command) => [`${command.sign ?? "/"}${command.name}`, command])).values()].sort((a, b) => a.name.localeCompare(b.name));

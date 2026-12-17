import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { MAX_CONFIG_BYTES } from "../../../packages/hc/config-file.ts";
import { emptyGhostty, foldGhostty, GHOSTTY_OTHERS_SHOWN, ghosttyThemeNames, parseGhosttyConfig, type GhosttyConfigRead, type GhosttyInclude, type GhosttyTheme, type GhosttyUnread } from "../../../packages/protocol/ghostty-config.ts";
import { type FileSafetyPolicy, openVerifiedAbsolute } from "./files/fs-safety.ts";

/** A config with more files than this is not one a person wrote: the rest are not read. */
const MAX_FILES = 64;

export interface GhosttyPlaces {
  readonly env: Record<string, string | undefined>;
  readonly platform: NodeJS.Platform;
  readonly home: string;
}

const herePlaces = (): GhosttyPlaces => ({ env: process.env, platform: process.platform, home: homedir() });

const configDir = ({ env, home }: GhosttyPlaces): string => join(env["XDG_CONFIG_HOME"] || join(home, ".config"), "ghostty");

/** Where Ghostty looks for its config, in the order it loads every one there (its loadDefaultFiles: `config`, then `config.ghostty`). */
export function ghosttyConfigFiles(places: GhosttyPlaces = herePlaces()): string[] {
  const dirs = [configDir(places), ...places.platform === "darwin" ? [join(places.home, "Library", "Application Support", "com.mitchellh.ghostty")] : []];
  return dirs.flatMap((dir) => [join(dir, "config"), join(dir, "config.ghostty")]);
}

/** The `themes` folders Ghostty looks a theme name up in: the user's, then the ones an install ships. */
function themeDirs(places: GhosttyPlaces): string[] {
  const resources = places.env["GHOSTTY_RESOURCES_DIR"];
  const installed = places.platform === "darwin"
    ? ["/Applications/Ghostty.app/Contents/Resources/ghostty", join(places.home, "Applications", "Ghostty.app", "Contents", "Resources", "ghostty")]
    : ["/usr/share/ghostty", "/usr/local/share/ghostty", join(places.home, ".local", "share", "ghostty"), "/snap/ghostty/current/share/ghostty"];
  return [configDir(places), ...resources ? [resources] : [], ...installed].map((dir) => join(dir, "themes"));
}

const expandHome = (path: string, home: string): string => path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path;

type Opened = { readonly real: string; readonly text: string } | "absent" | "refused";

/**
 * The text of the config file at `path`, read as /api/fs/file reads one: the link a dotfiles folder makes is followed,
 * and the file it names is opened through the file policy (fs-safety.ts: no protected folder such as ~/.ssh or Ovis's
 * state, no sensitive name such as .env, a regular file only), from the handle that check opened.
 */
function openConfig(path: string, policy: FileSafetyPolicy): Opened {
  let real: string;
  try { real = realpathSync(path); } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "refused"; }
  let opened: ReturnType<typeof openVerifiedAbsolute>;
  try { opened = openVerifiedAbsolute(real, "file", policy); } catch { return "refused"; }
  if (opened === null) return "absent";
  try {
    const size = opened.stat.size;
    if (size > MAX_CONFIG_BYTES) return "refused";
    const buffer = Buffer.alloc(size + 1);
    let length = 0;
    for (let count = 1; count > 0 && length < buffer.length; length += count) count = opened.handle.read(buffer, length, buffer.length - length, length);
    return length > size ? "refused" : { real, text: buffer.subarray(0, length).toString("utf8") };
  } catch { return "refused"; }
  finally { opened.handle.close(); }
}

/** `unreadable`: the default files where Ghostty looks, or none for a typed path, which is not told apart further. */
export type GhosttyConfigAnswer = GhosttyConfigRead | { unreadable: string[] } | { refused: string };

/**
 * The Ghostty config at `asked` (absolute, or under `~/`), else every file where Ghostty looks for one, read as Ghostty
 * reads it (its loadDefaultFiles, then loadRecursiveFiles): the files first, then the one queue of their `config-file`
 * includes, each relative to the file that listed it, a `?` one only if it is there, a nested include joining the end,
 * and a file met again not twice; then the theme the config names. Every file goes through `policy` (openConfig).
 */
export function readGhosttyConfig(asked: string | null, places: GhosttyPlaces = herePlaces(), policy: FileSafetyPolicy = {}): GhosttyConfigAnswer {
  const typed = asked === null ? null : expandHome(asked.trim(), places.home);
  if (typed !== null && !isAbsolute(typed)) return { refused: "the path has to be absolute or start with ~/" };
  const values = emptyGhostty();
  const files: string[] = [];
  const unread: GhosttyUnread[] = [];
  const seen = new Set<string>();
  const queue: GhosttyInclude[] = [];
  const take = (path: string, optional: boolean): string | null => {
    if (seen.size >= MAX_FILES) { unread.push({ kind: "config-file", path, reason: "too-many" }); return null; }
    const opened = openConfig(path, policy);
    if (opened === "absent" || opened === "refused") {
      if (!(opened === "absent" && optional)) unread.push({ kind: "config-file", path, reason: "unreadable" });
      return null;
    }
    if (seen.has(opened.real)) { unread.push({ kind: "config-file", path, reason: "repeated" }); return null; }
    seen.add(opened.real);
    files.push(path);
    return opened.text;
  };
  const load = (path: string, optional: boolean): void => {
    const text = take(path, optional);
    if (text !== null) foldGhostty(values, parseGhosttyConfig(text), { queue, resolve: (include) => resolve(dirname(path), expandHome(include, places.home)) });
  };

  if (typed !== null) {
    load(typed, false);
    if (files.length === 0) return { unreadable: [] };
  } else {
    for (const path of ghosttyConfigFiles(places)) load(path, true);
    if (files.length === 0) return { unreadable: ghosttyConfigFiles(places) };
  }
  for (let at = 0; at < queue.length; at++) load(queue[at]!.path, queue[at]!.optional);

  const themes: GhosttyTheme[] = [];
  const names = values.theme === undefined ? null : ghosttyThemeNames(values.theme);
  if (values.theme !== undefined && names === null) unread.push({ kind: "theme", path: values.theme, reason: "unreadable" });
  for (const [name, side] of names === null ? [] : "name" in names ? [[names.name, undefined] as const] : [[names.dark, "dark"] as const, [names.light, "light"] as const]) {
    const written = expandHome(name, places.home);
    const candidates = isAbsolute(written) ? [written] : /[/\\]/.test(written) ? [] : themeDirs(places).map((dir) => join(dir, written));
    // a theme includes nothing, so it is not met twice the way an include is: a pair may name one file for both sides
    const path = candidates.find((candidate) => existsSync(candidate));
    const opened = path === undefined ? "absent" : openConfig(path, policy);
    if (opened === "absent" || opened === "refused") {
      unread.push({ kind: "theme", path: name, reason: "unreadable" });
      continue;
    }
    if (!files.includes(path!)) files.push(path!);
    const text = opened.text;
    const theme = emptyGhostty();
    foldGhostty(theme, parseGhosttyConfig(text), null);
    themes.push({ name, ...side ? { side } : {}, colors: theme.colors });
  }
  const others = values.others.slice(0, GHOSTTY_OTHERS_SHOWN);
  return { ...values, others, moreOthers: values.others.length - others.length, files, unread, themes };
}

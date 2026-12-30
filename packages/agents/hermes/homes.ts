import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Running } from "../agent.ts";
import { text } from "../commands.ts";
import { homedir, homesFor } from "../homes.ts";

/** Where Hermes keeps what it has as long as nobody moves it. On Windows that was in the person's own folder once, and is for who has it there. */
function usual(): string {
  const before = join(homedir(), ".hermes");
  if (process.platform !== "win32") return before;
  const now = join(process.env["LOCALAPPDATA"]?.trim() || join(homedir(), "AppData", "Local"), "hermes");
  return existsSync(join(before, "state.db")) && !existsSync(join(now, "state.db")) ? before : now;
}

const profileOf = (word: string | null | undefined): string | undefined => { const name = word?.trim().toLowerCase(); return name && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name) ? name : undefined; };
/** The profile that a command names, wherever that stands before a `--`. */
function namedBy(argv: readonly string[]): string | undefined {
  const end = argv.indexOf("--"), words = end < 0 ? argv : argv.slice(0, end);
  return words.map((word, at) => profileOf(/^(?:-p|--profile)$/.test(word) ? words[at + 1] : /^--profile=(.*)$/s.exec(word)?.[1])).find(Boolean);
}

const rootOf = (home: string): string => basename(dirname(home)) === "profiles" ? dirname(dirname(home)) : home;

/**
 * The folders these may keep what they have in, the likeliest first; for a `past` one the one it starts again in. A profile
 * has a folder of its own in that of all. The command names it, or HERMES_HOME leads there, or somebody has chosen it for
 * good, and perhaps only since these began.
 */
export async function homesOf({ processes, past }: { processes: Running["processes"]; past?: true | undefined }): Promise<string[]> {
  const named = processes.map(({ argv }) => namedBy(argv)).find(Boolean);
  const found = await Promise.all((await homesFor({ processes, past }, ".hermes", "HERMES_HOME")).map(async ({ at, given }) => {
    const home = given === undefined ? usual() : at, root = rootOf(home);
    // Hermes starts with none that is not there: such a word meant something else
    const thereOf = (profile: string | undefined): string | undefined => { const folder = profile === "default" ? root : profile && join(root, "profiles", profile); return folder && existsSync(folder) ? folder : undefined; };
    const told = thereOf(named) ?? (root === home ? undefined : home);
    return told ? [told] : [thereOf(profileOf(await text(join(root, "active_profile")))) ?? home, home];
  }));
  return [...new Set(found.flat())].slice(0, past && 1);
}
/** Those of all other profiles that there are. */
export const profilesBeside = async (homes: readonly string[]): Promise<string[]> =>
  (await Promise.all([...new Set(homes.map((home) => join(rootOf(home), "profiles")))].map(async (profiles) => (await readdir(profiles).catch(() => [])).map((name) => join(profiles, name))))).flat().filter((home) => !homes.includes(home));

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Running } from "../agent.ts";
import { homeIn, toldTo } from "../homes.ts";

/** What a command line says last of `name`, as a word behind it or behind a `=`; undefined where it says nothing. All behind `--` is for the model. */
function optionIn(argv: readonly string[], name: string): string | undefined {
  const end = argv.indexOf("--"), words = end < 0 ? argv : argv.slice(0, end), at = words.findLastIndex((word) => word === name || word.startsWith(`${name}=`));
  return words[at] === name ? words[at + 1] : words[at]?.slice(name.length + 1);
}

/** A profile that has a folder of its own: not the usual one, nor one that omp would not start with. */
const own = (name = ""): string | undefined => { const profile = name.trim(); return profile !== "default" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile) ? profile : undefined; };

/**
 * The folder an omp keeps its conversations in: the one that its command or its surroundings name for them, else one in the
 * folder of its profile. That lies in the person's, may be moved as well, or stands where XDG_DATA_HOME leads, once somebody
 * has let omp move there.
 */
export async function storeOf({ folder, processes: [front] }: Pick<Running, "folder" | "processes">): Promise<string> {
  const told = await toldTo(front), argv = front?.argv ?? [], chosen = optionIn(argv, "--session-dir") || told("PI_CODING_AGENT_SESSION_DIR");
  if (chosen) return resolve(folder, chosen);
  // an empty OMP_PROFILE is the usual one, whatever PI_PROFILE says
  const given = told("OMP_PROFILE") ?? told("PI_PROFILE"), profile = own(optionIn(argv, "--profile") ?? given), below = profile ? ["profiles", profile] : [];
  const root = join(homeIn(told), told("PI_CONFIG_DIR") || ".omp"), usual = join(root, ...below, "agent"), moved = told("PI_CODING_AGENT_DIR");
  // an omp tells those it starts the folder of its own profile, which is no move of the usual one
  const above = own(given) ?? own(told("PI_PROFILE")), isMoved = moved && !profile && !(above && moved === join(root, "profiles", above, "agent"));
  const agent = isMoved ? resolve(folder, moved) : usual, shared = told("XDG_DATA_HOME"), data = shared && join(shared, "omp", ...below);
  return join(data && agent === usual && process.platform !== "win32" && existsSync(data) ? data : agent, "sessions");
}

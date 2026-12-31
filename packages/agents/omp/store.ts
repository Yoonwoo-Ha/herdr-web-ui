import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Running } from "../agent.ts";
import { homeIn, type Surroundings, toldTo } from "../homes.ts";

/** What a command line says last of `name`, as a word behind it or behind a `=`; undefined where it says nothing. All behind `--` is for the model. */
function optionIn(argv: readonly string[], name: string): string | undefined {
  const end = argv.indexOf("--"), words = end < 0 ? argv : argv.slice(0, end), at = words.findLastIndex((word) => word === name || word.startsWith(`${name}=`));
  return words[at] === name ? words[at + 1] : words[at]?.slice(name.length + 1);
}

/** A profile that has a folder of its own: not the usual one, nor one that omp would not start with. */
const own = (name = ""): string | undefined => { const profile = name.trim(); return profile !== "default" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(profile) ? profile : undefined; };

/**
 * What the omp of a pane was told, the person's folder as it finds that, the one of all its profiles, and the one that `agent`
 * is of the profile it runs with, or where that was moved. `named`: the profile that its settings name, where nothing else does.
 */
export async function placeOf({ folder, processes: [front] }: Pick<Running, "folder" | "processes">, named?: (root: string) => Promise<string | undefined>): Promise<{ told: Surroundings; home: string; root: string; below: string[]; agent: string; isMoved: boolean }> {
  const told = await toldTo(front), home = homeIn(told), root = join(home, told("PI_CONFIG_DIR") || ".omp"), moved = told("PI_CODING_AGENT_DIR");
  // an empty OMP_PROFILE is the usual one, whatever PI_PROFILE says
  const given = told("OMP_PROFILE") ?? told("PI_PROFILE"), profile = own(optionIn(front?.argv ?? [], "--profile") ?? given ?? await named?.(root)), below = profile ? ["profiles", profile] : [];
  // an omp tells those it starts the folder of its own profile, which is no move of the usual one
  const above = own(given) ?? own(told("PI_PROFILE")), isMoved = Boolean(moved) && !profile && !(above && moved === join(root, "profiles", above, "agent"));
  return { told, home, root, below, agent: isMoved ? resolve(folder, moved!) : join(root, ...below, "agent"), isMoved };
}

/** The folder an omp keeps its conversations in: the one that its command or its surroundings name for them, else one in its own, or where XDG_DATA_HOME leads once somebody has let omp move there. */
export async function storeOf(running: Pick<Running, "folder" | "processes">): Promise<string> {
  const { told, below, agent, isMoved, root } = await placeOf(running), chosen = optionIn(running.processes[0]?.argv ?? [], "--session-dir") || told("PI_CODING_AGENT_SESSION_DIR");
  if (chosen) return resolve(running.folder, chosen);
  const shared = told("XDG_DATA_HOME"), data = shared && join(shared, "omp", ...below), isUsual = !isMoved || agent === join(root, "agent");
  return join(data && isUsual && process.platform !== "win32" && existsSync(data) ? data : agent, "sessions");
}

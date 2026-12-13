import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, type Stats } from "node:fs";
import { join } from "node:path";
import { DSH_EFFORTS } from "../../../../packages/protocol/launch-rules.ts";

/**
 * A dsh-tui launch's arguments without `--effort <level>`, which dsh-tui 0.20.0 has no flag for, and the level they
 * named. Read as launchArgsFault reads them: only before `--` (what follows is passed on as it is), and a level
 * outside DSH_EFFORTS is no level, so nothing the check would refuse is ever saved.
 */
export function dshEffortArgs(args: readonly string[]): { args: string[]; effort: string | undefined } {
  const rest: string[] = [];
  let effort: string | undefined;
  for (let at = 0; at < args.length; at++) {
    const arg = args[at]!;
    if (arg === "--") { rest.push(...args.slice(at)); break; }
    let value: string | undefined;
    if (arg === "--effort") value = args[++at] ?? "";
    else if (arg.startsWith("--effort=")) value = arg.slice("--effort=".length);
    else { rest.push(arg); continue; }
    effort = (DSH_EFFORTS as readonly string[]).includes(value) ? value : undefined;
  }
  return { args: rest, effort };
}

/**
 * Starts dsh-tui with its `--effort <level>` saved to `<home>/.dsh-tui/effort.json` instead, the file dsh-tui's own
 * `/effort <id>` writes and its boot reads (lib/types/effortPrefs.js), so the session starts on it and later ones
 * keep it, as after `/effort`; a /settings "default reasoning effort" set in dsh-tui still outranks it there. The
 * file is written just before the command is typed, since dsh-tui reads it as it boots, and put back as it was when
 * the start fails, unless something else wrote it meanwhile (even the same level). One file serves every dsh-tui and
 * none takes a level of its own, so two launches at about the same time may both start on the later level. With no
 * home a chosen level cannot be saved, so dsh-tui is not started.
 */
export async function startDshTui(args: string[], home: string, start: (args: string[]) => Promise<number | null>): Promise<number | null> {
  const { args: rest, effort } = dshEffortArgs(args);
  if (effort === undefined) return start(rest);
  if (home === "") throw new Error("the effort level could not be saved to ~/.dsh-tui/effort.json: this server has no home folder (HOME is not set)");
  const file = join(home, ".dsh-tui", "effort.json");
  const before = existsSync(file) ? readFileSync(file, "utf8") : null;
  const written = JSON.stringify({ effort }, null, 2);
  mkdirSync(join(home, ".dsh-tui"), { recursive: true });
  writeFileSync(file, written);
  const same = (stats: Stats, then: Stats): boolean => stats.ino === then.ino && stats.size === then.size && stats.mtimeMs === then.mtimeMs && stats.ctimeMs === then.ctimeMs;
  const ours = statSync(file);
  try {
    return await start(rest);
  } catch (error) {
    try {
      if (existsSync(file) && same(statSync(file), ours) && readFileSync(file, "utf8") === written) {
        if (before === null) rmSync(file);
        else writeFileSync(file, before);
      }
    } catch (restoreError) {
      console.warn(`dsh-tui effort: ${file} could not be put back (${restoreError instanceof Error ? restoreError.message : String(restoreError)})`);
    }
    throw error;
  }
}

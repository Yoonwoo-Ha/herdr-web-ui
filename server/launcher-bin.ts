import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ROOT } from "./entries.ts";
import { answersUsage, installedBinaryVouched, type BinaryVerdict } from "./native-binary.ts";

const EXE = process.platform === "win32" ? ".exe" : "";
export const LAUNCHER_NAME = `ovis-launcher${EXE}`;
export const LAUNCHER_USAGE = "Usage: ovis-launcher ";

/** Where a server root (server/entries.ts ROOT: a checkout, or the compiled server's folder) keeps its launcher. */
export function launcherPaths(root = ROOT): { installed: string; build: string } {
  return { installed: join(root, "bin", LAUNCHER_NAME), build: join(root, "crates", "ovis-launcher", "target", "release", LAUNCHER_NAME) };
}

const runsAsLauncher = (binary: string, env: Record<string, string | undefined>): BinaryVerdict =>
  answersUsage(binary, { usage: LAUNCHER_USAGE, what: "the Ovis launcher" }, env, 3000);

/**
 * The Rust launcher `plugin start` runs (crates/ovis-launcher), or null for the TypeScript one
 * (server/managed.ts): none with OVIS_NATIVE_LAUNCHER=0; OVIS_LAUNCHER_BIN when set (an absolute path that
 * runs as the launcher; when it does not, no other is tried); else the installed bin/ovis-launcher while its
 * record vouches for it (the PTY host's and the keeper's rule), else a local cargo build that runs as it.
 */
export function ovisLauncherBin(env: Record<string, string | undefined> = process.env, paths = launcherPaths()): string | null {
  if (env["OVIS_NATIVE_LAUNCHER"] === "0") return null;
  const chosen = env["OVIS_LAUNCHER_BIN"];
  if (chosen) {
    const verdict: BinaryVerdict = isAbsolute(chosen) ? runsAsLauncher(chosen, env) : { ok: false, reason: "not an absolute path" };
    if (verdict.ok) return chosen;
    console.error(`OVIS_LAUNCHER_BIN=${chosen}: ${verdict.reason}; starting the TypeScript launcher`);
    return null;
  }
  const installed: BinaryVerdict = !existsSync(paths.installed) ? { ok: false, reason: "not installed" }
    : installedBinaryVouched(paths.installed) ? runsAsLauncher(paths.installed, env) : { ok: false, reason: "no matching installation record" };
  if (installed.ok) return paths.installed;
  if (existsSync(paths.build) && runsAsLauncher(paths.build, env).ok) return paths.build;
  if (existsSync(paths.installed)) console.error(`The Rust launcher ${paths.installed} is not used (${installed.reason}); starting the TypeScript launcher`);
  return null;
}

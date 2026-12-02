import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/**
 * hc 0.1.23's `restore_screen`: a kept terminal hc brings back after a loss (its holder died, its program died by a
 * signal) shows the screen it lost above the new shell. It is a key of hc's own settings file, which every hc client of
 * this user reads (the Herdr app, `hc` in a shell): Ovis writes only the choice the person made in its setting.
 */
export function restoreScreenSupported(version: string): boolean {
  return Bun.semver.satisfies(version, ">=0.1.23");
}

/** hc's settings file, as `hc help` names it: `~/.config/herdr-core/config.toml`, under XDG_CONFIG_HOME where that is set. */
export function hcConfigPath(env: Record<string, string | undefined>): string {
  const config = env["XDG_CONFIG_HOME"] || join(env["HOME"] || homedir(), ".config");
  return join(config, "herdr-core", "config.toml");
}

/** the key bare or quoted (TOML allows `"restore_screen"` and `'restore_screen'` for the same key) */
const KEY_LINE = /^\s*(?:restore_screen|"restore_screen"|'restore_screen')\s*=/;
const TABLE_LINE = /^\s*\[/;

/**
 * `text` with its top-level `restore_screen` set to `on`: the key's line is replaced where it has one (only before the
 * first table, where top-level keys live), else `true` is written first; off where it has none is already off.
 */
export function withRestoreScreen(text: string, on: boolean): string {
  const lines = text.split("\n");
  const tables = lines.findIndex((line) => TABLE_LINE.test(line));
  const at = lines.slice(0, tables === -1 ? lines.length : tables).findIndex((line) => KEY_LINE.test(line));
  if (at !== -1) {
    lines[at] = `restore_screen = ${on}`;
    return lines.join("\n");
  }
  if (!on) return text;
  return `restore_screen = true\n${text}`;
}

/** Writes `on` into hc's settings file at `path` when it says otherwise; a file that is not there yet is made. */
export function writeRestoreScreen(path: string, on: boolean): void {
  let text = "";
  try { text = readFileSync(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const next = withRestoreScreen(text, on);
  if (next === text) return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // hc reads the file at any moment: it sees the old one or the new one, never half of it
  const partial = `${path}.ovis-${process.pid}`;
  writeFileSync(partial, next);
  renameSync(partial, path);
}

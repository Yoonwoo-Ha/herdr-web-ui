import { editHcConfig, topLevelKeyLine } from "./hc-config.ts";

/**
 * hc 0.1.23's `restore_screen`: a kept terminal hc brings back after a loss (its holder died, its program died by a
 * signal) shows the screen it lost above the new shell. It is a key of hc's own settings file, which every hc client of
 * this user reads (the Herdr app, `hc` in a shell): Ovis writes only the choice the person made in its setting.
 *
 * `text` with its top-level `restore_screen` set to `on`: the key's line is replaced where it has one (only before the
 * first table, where top-level keys live), else `true` is written first; off where it has none is already off.
 */
export function withRestoreScreen(text: string, on: boolean): string {
  const lines = text.split("\n");
  const at = topLevelKeyLine(lines, "restore_screen");
  if (at !== -1) {
    lines[at] = `restore_screen = ${on}`;
    return lines.join("\n");
  }
  if (!on) return text;
  return `restore_screen = true\n${text}`;
}

/** Writes `on` into hc's settings file at `path` when it says otherwise; a file that is not there yet is made. */
export function writeRestoreScreen(path: string, on: boolean): void {
  editHcConfig(path, (text) => withRestoreScreen(text, on));
}

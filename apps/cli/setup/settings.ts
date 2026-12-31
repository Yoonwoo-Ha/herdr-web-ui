import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RENAMED } from "../../host/platform/legacy-env.ts";
import { ENV_FILES, envLine, replaceFile } from "../plugin-settings.ts";

const nameOf = (line: string): string | undefined => /^\s*([A-Za-z0-9_]+)\s*=/.exec(line)?.[1];

/**
 * Sets `values` in Ovis's settings file, as install.sh and install.ps1 write theirs: each in one line at the end of `env`,
 * and none left in `.env`, which would win, nor under a name from before the rename. null takes a setting out. Every other
 * line stays as somebody wrote it, and what was there before stays beside it as `env.bak`.
 */
export function saveSettings(folder: string, values: Readonly<Record<string, string | null>>): void {
  const names = new Set([...Object.keys(values), ...Object.entries(RENAMED).flatMap(([former, now]) => now in values ? [former] : [])]);
  const lines = Object.entries(values).flatMap(([name, value]) => {
    if (value === null) return [];
    const line = envLine(name, value);
    if (line === null) throw new Error(`${name} holds a line break, which no line of ${join(folder, "env")} can`);
    return [line];
  }).join("");
  // `.env` first: a run cut off between the two leaves the one that wins without a line that `env` does not have yet
  for (const file of [...ENV_FILES].reverse()) {
    const path = join(folder, file), there = existsSync(path), text = there ? readFileSync(path, "utf8") : "";
    const kept = text.split("\n").filter((line) => !names.has(nameOf(line) ?? "")).join("\n"), own = file === ENV_FILES[0];
    const next = own ? `${kept}${kept === "" || kept.endsWith("\n") ? "" : "\n"}${lines}` : kept;
    if (next !== text && (there || own)) replaceFile(path, next, own);
  }
}

/**
 * Ovis's own settings files, as the plugin reads them: `env` and `.env` in its config dir. scripts/plugin.ts reads them
 * at import, and `ovis tui` reads them without that import (scripts/plugin-tui.ts).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { adoptLegacyEnv, RENAMED } from "../server/legacy-env.ts";

/**
 * Read in this order, so `.env` wins: `env` is what this plugin read first, `.env` is what herdr's
 * plugin docs suggest, and a user who edits `.env` from those docs must not be overridden by an old `env`.
 */
export const ENV_FILES = ["env", ".env"];
export const PLUGIN_ID = "devswha.ovis";
export const LEGACY_PLUGIN_ID = "devswha.herdr-web-ui";

/** An installed launcher from before the app's first start after an upgrade has only its config directory. */
export function desktopCommandRecord(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const config = env["HERDR_PLUGIN_CONFIG_DIR"];
  return env["OVIS_DESKTOP_COMMAND_RECORD"] ?? (config && join(dirname(config), "desktop.json"));
}

/** the dir under its Ovis name, or under the name before the rename while only that one exists */
export function ownDir(parent: string): string {
  const legacy = join(parent, "herdr-web-ui");
  const next = join(parent, "ovis");
  return existsSync(next) || !existsSync(legacy) ? next : legacy;
}

/** `KEY=value` lines of one settings file */
export function readEnvFile(file: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    vars[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
  }
  return vars;
}

/** A shell outside herdr has no injected directory: ask herdr on that shell's PATH. */
export function pluginConfigDir(env: Record<string, string | undefined>, home: string): string {
  const explicit = env["HERDR_PLUGIN_CONFIG_DIR"];
  if (explicit !== undefined) return explicit;
  const pathName = process.platform === "win32" ? Object.keys(env).find((name) => name.toUpperCase() === "PATH") : "PATH";
  const herdr = Bun.which("herdr", { PATH: env[pathName ?? "PATH"] ?? "" });
  if (herdr !== null) {
    for (const id of [PLUGIN_ID, LEGACY_PLUGIN_ID]) {
      try {
        const result = Bun.spawnSync([herdr, "plugin", "config-dir", id], {
          env, windowsHide: true, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 3000,
        });
        const dir = result.exitCode === 0 ? result.stdout.toString().trim() : "";
        if (dir !== "" && ENV_FILES.some((name) => existsSync(join(dir, name)))) return dir;
      } catch {
        break;
      }
    }
  }
  return ownDir(join(home, ".config"));
}

/**
 * The settings files' layers (`env`, then `.env`, which wins) as one, each setting under its name now, as a start reads
 * them over `env`, the environment it was started with: a name from before the rename gives way to its new name set in
 * a file or in `env`, and otherwise is read under its new name (renameLegacySettings writes it so).
 */
export function fileSettings(layers: readonly Record<string, string>[], env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const settings: Record<string, string | undefined> = Object.assign({}, ...layers);
  for (const [legacy, name] of Object.entries(RENAMED)) if (env[name] !== undefined) delete settings[legacy];
  adoptLegacyEnv(settings);
  return settings;
}

/** Ovis's settings files, read without copying any legacy files, each setting under its name now (fileSettings). */
export function readPluginSettings(env: Record<string, string | undefined>, home: string): Record<string, string | undefined> {
  const dir = pluginConfigDir(env, home);
  return fileSettings(ENV_FILES.map((name) => join(dir, name)).filter((file) => existsSync(file)).map(readEnvFile), env);
}

/** A new file at `path` holding `data`, created with `mode` (never a wider one left from before), then set to it exactly. */
function writeNew(path: string, data: string | Buffer, mode: number): void {
  rmSync(path, { force: true });
  writeFileSync(path, data, { mode, flag: "wx" });
  chmodSync(path, mode);
}

/**
 * `file` with `text` in its place, through a file renamed over it; the old one stays as `<file>.bak` with its mode. The
 * new one keeps that mode, owner-only where `added` holds a value it did not (it may be the token), and is owner-only
 * where there was none, as the installer writes it.
 */
function replaceFile(file: string, text: string, added: boolean): void {
  const old = existsSync(file) ? statSync(file).mode & 0o777 : null;
  if (old === null) mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  else writeNew(`${file}.bak`, readFileSync(file), old);
  const next = `${file}.${process.pid}.tmp`;
  writeNew(next, text, old === null ? 0o600 : added ? old & 0o700 : old);
  renameSync(next, file);
}

/** `name=value` as readEnvFile reads `value` back: quoted where it would trim or strip it unquoted; null where no line can hold it. */
function envLine(name: string, value: string): string | null {
  if (/[\r\n]/.test(value)) return null;
  return `${name}=${value.trim() !== value || /^["']|["']$/.test(value) ? `"${value}"` : value}\n`;
}

/**
 * Moves the settings Ovis's own files in `dir` (ENV_FILES) and the environment `env` hold under a name from before the
 * rename (server/legacy-env.ts) to their names now, once, where the new name is set nowhere: a file's line is rewritten
 * in place, and a setting found only in `env` (a shell or a service unit, which Ovis never edits) is written to `env` in
 * `dir`, so the next start has it without the old name. Returns the old names it moved; the values are never printed.
 *
 * `.env` is written first: it wins over `env`, so a run cut off between the two leaves the setting that wins as it was.
 * A file that cannot be written (a read-only mount) stops the rest with one line said: the start goes on with the
 * settings read under their new names (fileSettings), and the next one tries again.
 */
export function renameLegacySettings(dir: string, env: Readonly<Record<string, string | undefined>>): string[] {
  const files = ENV_FILES.map((name) => join(dir, name)).filter((file) => existsSync(file));
  const held = files.map(readEnvFile);
  const setNow = (name: string) => env[name] !== undefined || held.some((vars) => name in vars);
  const writes = new Map<string, { text: string; names: string[]; added: boolean }>();
  files.forEach((file, index) => {
    const names = Object.keys(RENAMED).filter((legacy) => legacy in held[index]! && !setNow(RENAMED[legacy]!));
    if (names.length === 0) return;
    writes.set(file, { names, added: false, text: readFileSync(file, "utf8").split("\n").map((line) => {
      const name = /^\s*([A-Za-z0-9_]+)\s*=/.exec(line)?.[1];
      return name !== undefined && names.includes(name) ? line.replace(name, RENAMED[name]!) : line;
    }).join("\n") });
  });
  const fromEnv = Object.keys(RENAMED).filter((legacy) => env[legacy] !== undefined && !setNow(RENAMED[legacy]!) && !held.some((vars) => legacy in vars));
  const lines = fromEnv.map((legacy) => envLine(RENAMED[legacy]!, env[legacy]!));
  const unwritable = fromEnv.filter((_, index) => lines[index] === null);
  if (unwritable.length > 0) console.error(`not saved in ${dir}, as no settings line holds its value: ${unwritable.join(", ")} (this start uses it under its new name)`);
  const added = lines.filter((line): line is string => line !== null).join("");
  if (added !== "") {
    const file = join(dir, ENV_FILES[0]!);
    const write = writes.get(file);
    const text = write?.text ?? (existsSync(file) ? readFileSync(file, "utf8") : "");
    writes.set(file, {
      text: `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}${added}`,
      names: [...write?.names ?? [], ...fromEnv.filter((legacy) => !unwritable.includes(legacy))],
      added: true,
    });
  }
  const moved: string[] = [];
  for (const file of [...ENV_FILES].reverse().map((name) => join(dir, name))) {
    const write = writes.get(file);
    if (write === undefined) continue;
    try {
      replaceFile(file, write.text, write.added);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "error";
      console.error(`could not save the renamed settings in ${file} (${code}): this start reads them under their new names, and the next one tries again`);
      break;
    }
    moved.push(...write.names);
  }
  return moved;
}

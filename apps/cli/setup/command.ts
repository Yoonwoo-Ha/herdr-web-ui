import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Env, Places } from "./places.ts";
import { powershell, type Run, systemFor } from "./service.ts";

/** By its second line install.sh knows the command as its own, and writes its newer one over it. */
const MARK = "# ovis launcher, written by install.sh";

/** The part of install.sh's `ovis` command that runs a release, which is all that an Ovis from the app is (command.test.ts). */
const SHELL = `#!/bin/sh
${MARK}
# Runs the installed Ovis's command line (apps/cli/plugin.ts): ovis add, ovis pair, ovis status.
set -eu
# the settings and state dirs a herdr-core service gives Ovis, unless already set; the old names' dirs where only they exist
  set_core_dirs() {
    if [ -z "\${HERDR_PLUGIN_CONFIG_DIR:-}" ]; then
      HERDR_PLUGIN_CONFIG_DIR="$HOME/.config/ovis"
      [ -d "$HERDR_PLUGIN_CONFIG_DIR" ] || [ ! -d "$HOME/.config/herdr-web-ui" ] || HERDR_PLUGIN_CONFIG_DIR="$HOME/.config/herdr-web-ui"
      export HERDR_PLUGIN_CONFIG_DIR
    fi
    if [ -z "\${HERDR_PLUGIN_STATE_DIR:-}" ]; then
      HERDR_PLUGIN_STATE_DIR="$HOME/.local/state/ovis"
      [ -d "$HERDR_PLUGIN_STATE_DIR" ] || [ ! -d "$HOME/.local/state/herdr-web-ui" ] || HERDR_PLUGIN_STATE_DIR="$HOME/.local/state/herdr-web-ui"
      export HERDR_PLUGIN_STATE_DIR
    fi
  }
# the release's compiled server, as install.sh installs it: it needs no Bun. On herdr-core it gets the
# settings and state dirs its service gives it.
ovis_home="$HOME/.local/share/ovis"
if [ -x "$ovis_home/bin/ovis-server" ]; then
  if [ "$(cat "$ovis_home/runtime" 2>/dev/null || true)" = herdr-core ]; then
    set_core_dirs
  fi
  # herdr where the installer puts it, for a shell whose PATH lacks it: the plugin finds its config dir through herdr
  PATH="$PATH:$HOME/.local/bin"
  export PATH
  exec "$ovis_home/bin/ovis-server" plugin "$@"
fi
`;
/** Where the former app kept its own `ovis`, which a link or the PATH may still lead to. */
const formerCommand = (places: Places, app: string): string => join(app, "cli", places.platform === "win32" ? "ovis.cmd" : "ovis");
const GONE = 'echo "ovis: Ovis is not installed on this PC. Get it at https://ovis.sh" >&2\nexit 1\n';

export function commandText({ platform, settings, state }: Places, server = "%~dp0..\\bin"): string {
  if (platform !== "win32") return SHELL + GONE;
  // `%~dp0`: beside itself, so a user folder outside ASCII stays whole
  return ["@echo off", "setlocal", `set "HERDR_PLUGIN_CONFIG_DIR=%USERPROFILE%\\.config\\${basename(settings)}"`, `set "HERDR_PLUGIN_STATE_DIR=%USERPROFILE%\\.local\\state\\${basename(state)}"`, `"${server}\\ovis-server.exe" plugin %*`, ""].join("\r\n");
}

export const commandFile = ({ platform, home, ovis }: Places): string => platform === "win32" ? join(ovis, "cmd", "ovis.cmd") : join(home, ".local", "bin", "ovis");

function isOurs(places: Places): boolean {
  const file = commandFile(places);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  const text = readFileSync(file, "utf8");
  return places.platform === "win32" ? text === commandText(places) : text.split("\n")[1] === MARK;
}

function write(file: string, text: string): void {
  const aside = `${file}.${process.pid}.new`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(aside, text);
  chmodSync(aside, 0o755);
  renameSync(aside, file);
}

/**
 * The folder of the command on the PATH that Windows keeps for this user, or not any more, as install.ps1 has it: read and
 * written as it is stored, as one that is read expanded would lose the variables in it. A variable that comes and goes tells
 * Explorer of it, and so the next terminal.
 */
export const pathScript = (folder: string, is: boolean): string => `$dir = '${folder.replaceAll("'", "''")}'
$key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
try {
  $all = @(([string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)) -split ';' | Where-Object { $_ })
  if (($all -contains $dir) -eq $${is ? "true" : "false"}) { exit 0 }
  $kind = if ($key.GetValueNames() -contains 'Path') { $key.GetValueKind('Path') } else { [Microsoft.Win32.RegistryValueKind]::ExpandString }
  $key.SetValue('Path', (${is ? "($all + $dir)" : "@($all | Where-Object { $_ -ne $dir })"} -join ';'), $kind)
  [Environment]::SetEnvironmentVariable('OVIS_PATH_CHANGED', '1', 'User')
  [Environment]::SetEnvironmentVariable('OVIS_PATH_CHANGED', $null, 'User')
} finally { $key.Dispose() }`;
function onPath(places: Places, is: boolean, env: Env, runs: Run): void {
  if (places.platform !== "win32") return;
  const { ok, out } = runs(powershell(env), ["-NoProfile", "-NonInteractive", "-Command", pathScript(dirname(commandFile(places)), is)]);
  if (!ok) console.error(`The PATH is as it was: ${out}`);
}

/** `ovis` for a terminal. What somebody else put under that name stays; that of a former `app` leads to this Ovis from now on. */
export function writeCommand(places: Places, app?: string, env: Env = process.env, runs = systemFor(places, env)): void {
  if (app !== undefined && existsSync(formerCommand(places, app))) write(formerCommand(places, app), commandText(places, "%LOCALAPPDATA%\\ovis\\bin"));
  if (lstatSync(commandFile(places), { throwIfNoEntry: false }) && !isOurs(places)) return;
  write(commandFile(places), commandText(places));
  onPath(places, true, env, runs);
}

export function removeCommand(places: Places, env: Env = process.env, runs = systemFor(places, env)): void {
  if (!existsSync(commandFile(places)) || !isOurs(places)) return;
  rmSync(commandFile(places));
  onPath(places, false, env, runs);
}

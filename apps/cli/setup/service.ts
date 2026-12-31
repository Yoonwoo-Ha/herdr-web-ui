/**
 * What starts Ovis when somebody signs in to this PC, for an install on herdr-core: the very service that install.sh
 * (core_service) and install.ps1 (Write-CoreLauncher, Set-CoreSignInStart) set up, so either finds the other's and none
 * stands there twice. service.test.ts holds the texts here to theirs.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Env, isOwnHome, type Places, serverIn } from "./places.ts";

export type Run = (program: string, args: readonly string[]) => { readonly ok: boolean; readonly out: string };
/** By the PATH of `env`, as everything else of a setup. */
export const runIn = (env: Env): Run => (program, args) => {
  try {
    const done = Bun.spawnSync([program, ...args], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true, timeout: 30_000 });
    return { ok: done.exitCode === 0, out: `${done.stdout.toString()}${done.stderr.toString()}`.trim() };
  } catch (error) { return { ok: false, out: error instanceof Error ? error.message : String(error) }; }
};

/** The same for what the system keeps by the user and not by the folder: in a borrowed home it is told nothing. */
export const systemFor = (places: Places, env: Env): Run => isOwnHome(places) ? runIn(env) : () => ({ ok: false, out: `${places.home} is not the home folder of whoever is signed in` });

export const UNIT = "ovis.service", AGENT = "sh.ovis.server", RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", RUN_NAME = "Ovis on herdr-core";

/** One line each: a line break in a value would begin a directive of its own. */
function plain(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error("a line break in PATH or in the name of the home folder cannot go into a service file");
  return value;
}
const unitText = (text: string, runs = false): string => { const said = plain(text).replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%"); return runs ? said.replaceAll("$", "$$$$") : said; };
const xmlText = (text: string): string => plain(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function unitFor(places: Places, path: string): string {
  const server = unitText(serverIn(places), true);
  return `[Unit]
Description=Ovis on herdr-core

[Service]
Type=oneshot
RemainAfterExit=yes
CPUWeight=10000
IOWeight=10000
Environment="PATH=${unitText(path)}"
Environment="HERDR_PLUGIN_CONFIG_DIR=${unitText(places.settings)}"
Environment="HERDR_PLUGIN_STATE_DIR=${unitText(places.state)}"
ExecStart="${server}" "plugin" start
ExecStop="${server}" "plugin" stop
TimeoutStartSec=120

[Install]
WantedBy=default.target
`;
}

export function agentFor(places: Places, path: string): string {
  const log = xmlText(join(places.home, "Library", "Logs", "Ovis", "start.log"));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${AGENT}</string>
  <key>ProgramArguments</key><array><string>${xmlText(serverIn(places))}</string><string>plugin</string><string>start</string></array>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>${xmlText(path)}</string>
    <key>HERDR_PLUGIN_CONFIG_DIR</key><string>${xmlText(places.settings)}</string>
    <key>HERDR_PLUGIN_STATE_DIR</key><string>${xmlText(places.state)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`;
}

/** Windows PowerShell reads a folder outside ASCII as it is where the script has a byte order mark. */
export function launcherFor(places: Places): string {
  const quoted = (text: string): string => text.replaceAll("'", "''");
  return `\uFEFF${`# Ovis on herdr-core, written by install.ps1 (and again on every run): run at this account's sign-in by the value
# 'Ovis on herdr-core' under HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run, and by the installer to start it now.
# The start does nothing where Ovis answers already, and the server it starts runs on after this script ends.
param([switch]$AtSignIn)
$env:HERDR_PLUGIN_CONFIG_DIR = '${quoted(places.settings)}'
$env:HERDR_PLUGIN_STATE_DIR = '${quoted(places.state)}'
$exe = Join-Path $PSScriptRoot 'bin\\ovis-server.exe'
if (-not (Test-Path -LiteralPath $exe)) { exit 0 }
# At sign-in the first health check can time out on a cold desktop. Let each start do its own health and locking checks.
$delays = if ($AtSignIn) { 0, 10, 20 } else { 0 }
foreach ($delay in $delays) {
    if ($delay) { Start-Sleep -Seconds $delay }
    $code = 1
    $child = $null
    try {
        $child = Start-Process -FilePath $exe -ArgumentList 'plugin', 'start' -WindowStyle Hidden -PassThru -ErrorAction Stop
        $null = $child.Handle
        $child.WaitForExit()
        $code = $child.ExitCode
    } catch {} finally { if ($child) { $child.Dispose() } }
    if ($code -eq 0) { exit 0 }
}
exit $code`.replaceAll("\n", "\r\n")}`;
}

const write = (file: string, text: string): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };
export const unitFile = (places: Places, env: Env): string => join(env["XDG_CONFIG_HOME"] || join(places.home, ".config"), "systemd", "user", UNIT);
export const agentFile = (places: Places): string => join(places.home, "Library", "LaunchAgents", `${AGENT}.plist`);
export const launcherFile = (places: Places): string => join(places.ovis, "start-ovis.ps1");
export const powershell = (env: Env): string => join(env["SystemRoot"] || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
export const signInCommand = (places: Places, env: Env): string => `"${powershell(env)}" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${launcherFile(places)}" -AtSignIn`;
const writeLauncher = (places: Places): void => write(launcherFile(places), launcherFor(places));
/** Now, by the script of the sign-in start: in a hidden console of its own, so that Ovis holds nothing of whoever asked for it. */
export function startOnWindows(places: Places, env: Env, runs = runIn(env)): { ok: boolean; out: string } {
  writeLauncher(places);
  return runs(powershell(env), ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", launcherFile(places)]);
}
const isOurs = (value: string): boolean => /[\\/]powershell\.exe" .*-File "[^"]*[\\/]ovis[\\/]start-ovis\.ps1"(?: -AtSignIn)?$/i.test(value);

const user = (): string => `gui/${process.getuid?.() ?? 0}`;

/** Whether Ovis starts at the next sign-in. `other`: something that is not ours stands at its place, and is left alone. */
export function startsAtSignIn(places: Places, env: Env = process.env, runs = systemFor(places, env)): "yes" | "no" | "other" {
  if (places.platform === "darwin") return existsSync(agentFile(places)) ? "yes" : "no";
  if (places.platform !== "win32") return existsSync(unitFile(places, env)) && runs("systemctl", ["--user", "is-enabled", UNIT]).ok ? "yes" : "no";
  const value = /REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/m.exec(runs("reg.exe", ["query", RUN_KEY, "/v", RUN_NAME]).out)?.[1];
  return value === undefined ? "no" : isOurs(value) ? "yes" : "other";
}

/** Null once it does; else why not, in the system's own words. Ovis runs all the same then, until somebody signs out. */
export function startAtSignIn(places: Places, path: string, env: Env = process.env, runs = systemFor(places, env)): string | null {
  if (places.platform === "darwin") {
    const file = agentFile(places);
    mkdirSync(join(places.home, "Library", "Logs", "Ovis"), { recursive: true });
    write(file, agentFor(places, path));
    runs("launchctl", ["bootout", `${user()}/${AGENT}`]);
    const { ok, out } = runs("launchctl", ["bootstrap", user(), file]);
    return ok ? null : out || `launchd did not take ${file}`;
  }
  if (places.platform !== "win32") {
    const asked = runs("systemctl", ["--user", "show-environment"]);
    if (!asked.ok) return asked.out || "this PC has no user service manager (systemd)";
    write(unitFile(places, env), unitFor(places, path));
    // restarted: the unit counts as active after its Ovis was stopped, and would start none
    for (const words of [["daemon-reload"], ["enable", UNIT], ["restart", UNIT]]) {
      const { ok, out } = runs("systemctl", ["--user", ...words]);
      if (!ok) return out || `systemd did not take ${unitFile(places, env)}`;
    }
    return null;
  }
  if (startsAtSignIn(places, env, runs) === "other") return `${RUN_KEY} holds a value '${RUN_NAME}' that is not Ovis's own`;
  writeLauncher(places);
  const { ok, out } = runs("reg.exe", ["add", RUN_KEY, "/v", RUN_NAME, "/t", "REG_SZ", "/d", signInCommand(places, env), "/f"]);
  return ok ? null : out || "Windows did not take the value under the Run key";
}

/** Takes that away again, and leaves what runs. */
export function noStartAtSignIn(places: Places, env: Env = process.env, runs = systemFor(places, env)): void {
  if (places.platform === "darwin") {
    // the agent has ended by now and Ovis runs apart from it
    runs("launchctl", ["bootout", `${user()}/${AGENT}`]);
    rmSync(agentFile(places), { force: true });
  } else if (places.platform !== "win32") {
    if (!existsSync(unitFile(places, env))) return;
    runs("systemctl", ["--user", "disable", UNIT]);
    rmSync(unitFile(places, env), { force: true });
    runs("systemctl", ["--user", "daemon-reload"]);
  } else {
    if (startsAtSignIn(places, env, runs) === "yes") runs("reg.exe", ["delete", RUN_KEY, "/v", RUN_NAME, "/f"]);
    const file = launcherFile(places);
    if (existsSync(file) && readFileSync(file, "utf8") === launcherFor(places)) rmSync(file);
  }
}

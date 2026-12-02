import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { realpathSync } from "node:fs";
import { dlopen } from "bun:ffi";
import { COMPILED, entryCommand, ROOT } from "./entries.ts";

export const WAITING_FOR_WINDOWS_LOGIN = "Waiting for Windows sign-in on this PC.";

export function windowsStartupStatus(registry: string, session?: string): string {
  return join(registry, `bridge${session ? `-${session}` : ""}.startup`);
}

const desktopLauncher = `
import { readFileSync, rmSync, openSync, closeSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
const path = fileURLToPath(new URL("./launch.json", import.meta.url));
const launch = JSON.parse(readFileSync(path, "utf8"));
rmSync(dirname(path), { recursive: true, force: true });
const log = openSync(launch.log, "a");
const child = Bun.spawn([launch.exe, ...launch.args], { cwd: launch.cwd, env: launch.env ?? { ...process.env, ...launch.overlay }, stdin: "ignore", stdout: log, stderr: log, windowsHide: true });
closeSync(log);
process.exit(await child.exited);
`;

// WScript is a GUI host: hide the first console process, not just the Herdr child it starts.
// Run expands environment references once. Keep the whole command in a process-local variable
// so literal percent signs in its paths are not interpreted a second time.
const hiddenLauncher = String.raw`
var shell = new ActiveXObject("WScript.Shell");
var environment = shell.Environment("PROCESS");
environment("OVIS_HERDR_START_COMMAND") = command;
WScript.Quit(shell.Run("%OVIS_HERDR_START_COMMAND%", 0, true));
`;

const interactiveScript = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.Encoding]::UTF8
$payloadText = [Console]::In.ReadToEnd()
$payload = $payloadText | ConvertFrom-Json
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$directory = Join-Path $payload.directory ('herdr-start-' + [Guid]::NewGuid().ToString('N'))
$taskName = 'Ovis-' + [IO.Path]::GetFileName($directory)
$registered = $null
$running = $null
try {
  # Windows file modes do not restrict readers: protect the directory before writing credentials.
  $acl = New-Object Security.AccessControl.DirectorySecurity
  $acl.SetAccessRuleProtection($true, $false)
  $acl.SetOwner($sid)
  foreach ($owner in @($sid, (New-Object Security.Principal.SecurityIdentifier 'S-1-5-18'))) {
    $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($owner, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow')))
  }
  [IO.Directory]::CreateDirectory($directory, $acl) | Out-Null
  $data = Join-Path $directory 'launch.json'
  [IO.File]::WriteAllText($data, $payloadText, (New-Object Text.UTF8Encoding $false))
  $launcher = Join-Path $directory 'start.ts'
  [IO.File]::WriteAllText($launcher, [string]$payload.launcher, (New-Object Text.UTF8Encoding $false))
  $hidden = Join-Path $directory 'start.js'
  # Only paths and the compiled entry name enter this script; credentials stay in launch.json.
  $command = '"' + $payload.bun + '" ' + [string]$payload.prefix + '"' + $launcher + '"'
  $literal = (ConvertTo-Json -InputObject $command -Compress).Replace([string][char]0x2028, '\u2028').Replace([string][char]0x2029, '\u2029')
  # WSH reads legacy JScript, not Bun's UTF-8 TypeScript: include a UTF-16LE BOM.
  [IO.File]::WriteAllText($hidden, ('var command = ' + $literal + ';' + [string]$payload.hiddenLauncher), [Text.Encoding]::Unicode)
  $scheduler = New-Object -ComObject Schedule.Service
  $scheduler.Connect()
  $folder = $scheduler.GetFolder('\')
  $task = $scheduler.NewTask(0)
  $task.Principal.UserId = $sid.Value
  $task.Principal.LogonType = 3 # TASK_LOGON_INTERACTIVE_TOKEN: no password or noninteractive fallback
  $task.Principal.RunLevel = 0 # ordinary user privileges
  $task.Settings.ExecutionTimeLimit = 'PT0S'
  # normal: a task's default, 7, runs the launcher below normal, and herdr with every terminal under it inherits that
  $task.Settings.Priority = 4
  $task.Settings.DisallowStartIfOnBatteries = $false
  $task.Settings.StopIfGoingOnBatteries = $false
  # Only the private launcher's path enters the task definition, never its environment.
  $direct = @{ Path = [string]$payload.bun; Arguments = [string]$payload.prefix + '"' + $launcher + '"' }
  $wscript = Join-Path ([Environment]::GetFolderPath('System')) 'wscript.exe'
  # Windows Script Host can be turned off by policy or blocked (AppLocker): then the launcher runs directly, its
  # console visible as before, rather than herdr not starting at all. A host turned off does not exit (it waits on
  # its notice), so that setting is read first; a blocked one never starts, and the loop below moves on.
  $wshOff = foreach ($hive in 'HKCU:', 'HKLM:') { (Get-ItemProperty -LiteralPath "$hive\Software\Microsoft\Windows Script Host\Settings" -Name Enabled -ErrorAction SilentlyContinue).Enabled }
  $starts = @(if ((Test-Path -LiteralPath $wscript) -and -not (@($wshOff) -contains 0)) { @{ Path = $wscript; Arguments = '//B //NoLogo //E:JScript "' + $hidden + '"' } }) + @($direct)
  foreach ($start in $starts) {
    $task.Actions.Clear()
    $action = $task.Actions.Create(0)
    $action.Path = $start.Path
    $action.Arguments = $start.Arguments
    $registered = $folder.RegisterTaskDefinition($taskName, $task, 6, $sid.Value, $null, 3) # TASK_CREATE_OR_UPDATE: the second way reuses the name
    try { $running = $registered.Run($null) }
    catch {
      $exception = $_.Exception
      while ($null -ne $exception.InnerException) { $exception = $exception.InnerException }
      if ($exception.HResult -eq -2147216608) { Write-Output 'waiting_login'; exit 0 } # SCHED_E_USER_NOT_LOGGED_ON
      throw
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    while ([IO.Directory]::Exists($directory)) {
      if ($running.State -ne 2 -and $running.State -ne 4) {
        # A signed-out user's fresh task can stay Ready/never-run without Run throwing an error.
        if ($registered.State -eq 3 -and $registered.LastTaskResult -eq 267011) { Write-Output 'waiting_login'; exit 0 } # SCHED_S_TASK_HAS_NOT_RUN
        # The payload is still there: nothing started, so the next way may run it.
        if ($start -ne $direct) { break }
        throw 'The interactive herdr launcher exited before reading its payload'
      }
      if ([DateTime]::UtcNow -ge $deadline) {
        $running.Stop()
        throw 'The interactive herdr launcher did not read its payload within 30 seconds'
      }
      Start-Sleep -Milliseconds 100
    }
    if (-not [IO.Directory]::Exists($directory)) { Write-Output 'started'; exit 0 }
  }
} finally {
  # Unregistering a task leaves its running action (and herdr) alive.
  try { if ($null -ne $registered) { $folder.DeleteTask($taskName, 0) } }
  finally { if ([IO.Directory]::Exists($directory)) { Remove-Item -LiteralPath $directory -Recurse -Force } }
}
`;

export function launcherAction(compiled = COMPILED): { bun: string; prefix?: string } {
  const [bun, entry] = entryCommand("windows-launch", ROOT, compiled);
  return compiled ? { bun, prefix: `${entry} ` } : { bun };
}

/** A launch-only task escapes the bridge job without taking herdr into Session 0. */
/**
 * `environment`: the one the program starts with (this process's by default), or `{ overlay }`, the signed-in user's
 * own environment as the task gets it from Windows with only these variables set over it.
 */
export async function startInteractiveWindowsHerdr(exe: string, args: string[], log: string,
  environment: { env: NodeJS.ProcessEnv } | { overlay: Record<string, string> } = { env: process.env }): Promise<"started" | "waiting_login"> {
  // PowerShell's .NET writes can reject the legacy registry junction as an untrusted mount point.
  const directory = realpathSync(dirname(log));
  const child = Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(interactiveScript, "utf16le").toString("base64")], { stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
  child.stdin.write(JSON.stringify({ exe, args, log, directory, cwd: homedir(), env: null, overlay: {}, ...environment, ...launcherAction(), launcher: desktopLauncher, hiddenLauncher }));
  child.stdin.end();
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  if (code !== 0) throw new Error(`herdr could not be started in the Windows desktop session: ${stderr.trim()}`);
  if (stdout.trim() === "waiting_login") return "waiting_login";
  if (stdout.trim() !== "started") throw new Error("The interactive herdr launcher returned no startup result");
  return "started";
}

/** This process's Windows session: 0 is the services' own, with no desktop to start a program in. */
export function windowsSessionId(): number {
  const kernel = dlopen("kernel32.dll", { ProcessIdToSessionId: { args: ["u32", "ptr"], returns: "i32" } });
  const session = new Uint32Array(1);
  try {
    if (!kernel.symbols.ProcessIdToSessionId(process.pid, session)) throw new Error("Windows could not tell this process's session");
  } finally { kernel.close(); }
  return session[0]!;
}

/** WMI keeps existing headless hosts independent of the bridge's kill-on-close job. */
export async function startHeadlessWindowsHerdr(exe: string, args: string[], log: string): Promise<void> {
  for (const value of [exe, ...args, log]) if (/["\r\n\0]/.test(value)) throw new Error(`Invalid characters in ${value}`);
  const line = `cmd.exe /d /c ""${exe}" ${args.join(" ")} >> "${log}" 2>&1"`;
  const environment = Object.entries(process.env).filter(([name, value]) => value !== undefined && !/[\r\n\0=]/.test(name) && !/[\r\n\0]/.test(value)).map(([name, value]) => `${name}=${value}`);
  const script = [
    "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'",
    "[Console]::InputEncoding = [Text.Encoding]::UTF8; $payload = [Console]::In.ReadToEnd() | ConvertFrom-Json",
    "$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0; EnvironmentVariables = [string[]]$payload.environment }",
    "$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $payload.line; CurrentDirectory = $payload.cwd; ProcessStartupInformation = $startup }",
    "exit $r.ReturnValue",
  ].join("\n");
  const ps = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { stdin: "pipe", stdout: "ignore", stderr: "pipe", windowsHide: true });
  ps.stdin.write(JSON.stringify({ line, environment, cwd: homedir() }));
  ps.stdin.end();
  const [code, stderr] = await Promise.all([ps.exited, new Response(ps.stderr).text()]);
  if (code !== 0) throw new Error(`herdr could not be started through WMI (${code}): ${stderr.trim()}`);
}

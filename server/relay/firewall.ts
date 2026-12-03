/**
 * Whether this PC's firewall keeps phones off the direct carrier's port (direct.ts), as a user who is not an
 * administrator can read it, and the one command that opens the port (docs/guide.md, "Which way the app connects").
 * Nothing here changes the firewall: the person runs the command themselves.
 *
 * - firewalld answers anyone (`firewall-cmd --state`, `--query-port`), asked about the zone of the home network's
 *   adapter (the default zone when it is in none): a closed port is `blocked`; the `trusted` zone lets everything in.
 * - ufw keeps its rules readable by root only (/etc/ufw/user.rules is 0640), so an enabled ufw that drops what no
 *   rule lets in is `maybe`: the rule may be there already.
 * - macOS's application firewall answers anyone (socketfilterfw): blocking everything, or this program, is
 *   `blocked`; this program not listed yet is `maybe` (macOS asks, or lets a signed program in).
 * - Windows, counting only rules and profiles of the networks the PC is on now: a block rule for this program (the
 *   "Cancel" on Windows' own prompt) is `blocked`, and since a block rule wins over any allow rule its command removes
 *   it too; a profile that blocks inbound connections with no enabled rule allowing the port or this program is `maybe`.
 */
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import type { DirectFirewall } from "../../shared/protocol.ts";
import { shellQuote } from "../machine-security.ts";
import { psQuote } from "../powershell.ts";

export interface FirewallProbe {
  readonly platform: NodeJS.Platform;
  /** this server's own program, which macOS and Windows list in their firewalls */
  readonly program: string;
  /** a command's exit code and output, or null when it could not run (not installed, timed out) */
  run(cmd: readonly string[]): Promise<{ readonly code: number | null; readonly stdout: string } | null>;
  /** a file's text, or null when it cannot be read */
  read(path: string): string | null;
  /** the name of the adapter that holds `address`, or null */
  interfaceOf(address: string): string | null;
}

const SOCKETFILTERFW = "/usr/libexec/ApplicationFirewall/socketfilterfw";

/** `lan`: the home network addresses listened on, the default route's first. */
export async function readFirewall(port: number, probe: FirewallProbe, lan: readonly string[] = []): Promise<DirectFirewall | null> {
  switch (probe.platform) {
    case "linux": return linuxFirewall(port, probe, lan);
    case "darwin": return macFirewall(port, probe);
    case "win32": return windowsFirewall(port, probe);
    default: return null;
  }
}

const ZONE = /^[\w.-]+$/;

async function linuxFirewall(port: number, probe: FirewallProbe, lan: readonly string[]): Promise<DirectFirewall | null> {
  const firewalld = await probe.run(["firewall-cmd", "--state"]);
  if (firewalld?.code === 0 && firewalld.stdout.trim() === "running") {
    const adapter = lan.map((address) => probe.interfaceOf(address)).find((name) => name !== null && ZONE.test(name)) ?? null;
    const own = adapter === null ? null : await probe.run(["firewall-cmd", `--get-zone-of-interface=${adapter}`]);
    const zone = (own?.code === 0 ? own.stdout : (await probe.run(["firewall-cmd", "--get-default-zone"]))?.stdout)?.trim() ?? "";
    if (zone === "trusted") return null;
    // now and for good, without --reload, which would drop every rule added for now only
    const open = (zone: string): string => `sudo firewall-cmd ${zone}--add-port=${port}/tcp && sudo firewall-cmd --permanent ${zone}--add-port=${port}/tcp`;
    if (!ZONE.test(zone)) return { state: "maybe", port, command: open("") };
    const query = (await probe.run(["firewall-cmd", `--zone=${zone}`, `--query-port=${port}/tcp`]))?.stdout.trim();
    if (query === "yes") return null;
    return { state: query === "no" ? "blocked" : "maybe", port, command: open(`--zone=${zone} `) };
  }
  const enabled = /^\s*ENABLED\s*=\s*"?yes"?\s*$/im.test(probe.read("/etc/ufw/ufw.conf") ?? "");
  const policy = /^\s*DEFAULT_INPUT_POLICY\s*=\s*"?(\w+)"?/m.exec(probe.read("/etc/default/ufw") ?? "")?.[1]?.toUpperCase();
  if (!enabled || policy === "ACCEPT") return null;
  return { state: "maybe", port, command: `sudo ufw allow ${port}/tcp` };
}

async function macFirewall(port: number, probe: FirewallProbe): Promise<DirectFirewall | null> {
  const global = (await probe.run([SOCKETFILTERFW, "--getglobalstate"]))?.stdout ?? "";
  // State = 1 is on; State = 2 lets in only what macOS itself needs
  const state = /State = (\d)/.exec(global)?.[1];
  if (state === undefined || state === "0") return null;
  const program = shellQuote(probe.program);
  const allow = `sudo ${SOCKETFILTERFW} --add ${program} && sudo ${SOCKETFILTERFW} --unblockapp ${program}`;
  const blockAll = state === "2" || /\benabled\b/i.test((await probe.run([SOCKETFILTERFW, "--getblockall"]))?.stdout ?? "");
  // with block-all off, this program's own rule applies again: it is allowed in the same command
  if (blockAll) return { state: "blocked", port, command: `sudo ${SOCKETFILTERFW} --setblockall off && ${allow}` };
  const app = (await probe.run([SOCKETFILTERFW, "--getappblocked", probe.program]))?.stdout ?? "";
  if (/is permitted/i.test(app)) return null;
  return { state: /is blocked/i.test(app) ? "blocked" : "maybe", port, command: allow };
}

/** Prints `open`, `blocked` or `maybe` (see the top of this file). */
export function windowsFirewallScript(port: number, program: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$program = ${psQuote(program)}`,
    // the networks the PC is on now, by the names firewall profiles and rules use (none known: every one counts)
    "$active = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | ForEach-Object { if (\"$($_.NetworkCategory)\" -eq 'DomainAuthenticated') { 'Domain' } else { \"$($_.NetworkCategory)\" } })",
    "function Covers($rule) { $p = \"$($rule.Profile)\"; if ($p -eq 'Any' -or $active.Count -eq 0) { return $true }; foreach ($a in $active) { if ($p -match $a) { return $true } }; return $false }",
    "$inbound = { $_.Enabled -eq 'True' -and $_.Direction -eq 'Inbound' -and (Covers $_) }",
    // rules a user may be refused reading: unread, they settle nothing, and a blocking profile is then `maybe`
    "try { $rules = @(Get-NetFirewallApplicationFilter -Program $program -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object $inbound) } catch { $rules = @() }",
    "if ($rules | Where-Object { $_.Action -eq 'Block' }) { 'blocked'; exit }",
    "if (-not (Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object { $_.Enabled -eq 'True' -and $_.DefaultInboundAction -ne 'Allow' -and ($active.Count -eq 0 -or $active -contains \"$($_.Name)\") })) { 'open'; exit }",
    "if ($rules | Where-Object { $_.Action -eq 'Allow' }) { 'open'; exit }",
    // a port rule opens it for this program only when it names no other program
    `try { if (Get-NetFirewallPortFilter -Protocol TCP | Where-Object { @($_.LocalPort) -contains '${port}' } | Get-NetFirewallRule | Where-Object $inbound | Where-Object { $_.Action -eq 'Allow' -and @('Any', $program) -contains "$(($_ | Get-NetFirewallApplicationFilter).Program)" }) { 'open'; exit } } catch {}`,
    "'maybe'",
  ].join("\n");
}

async function windowsFirewall(port: number, probe: FirewallProbe): Promise<DirectFirewall | null> {
  const script = windowsFirewallScript(port, probe.program);
  const answer = (await probe.run(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")]))?.stdout.trim();
  if (answer !== "blocked" && answer !== "maybe") return null;
  const allow = `New-NetFirewallRule -DisplayName "Ovis direct connection" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow`;
  return { state: answer, port, command: answer === "maybe" ? allow
    : `Get-NetFirewallApplicationFilter -Program ${psQuote(probe.program)} | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' } | Remove-NetFirewallRule; ${allow}` };
}

/** A PowerShell walk of every firewall rule on a PC with many takes seconds. */
const RUN_MS = 20_000;
const OUTPUT_BYTES = 4096;

export const systemFirewallProbe: FirewallProbe = {
  platform: process.platform,
  program: process.execPath,
  async run(cmd) {
    try {
      const child = Bun.spawn([...cmd], { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: RUN_MS, killSignal: "SIGKILL" });
      const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
      return { code, stdout: stdout.slice(0, OUTPUT_BYTES) };
    } catch {
      return null;
    }
  },
  read(path) {
    try { return readFileSync(path, "utf8"); } catch { return null; }
  },
  interfaceOf(address) {
    return Object.entries(networkInterfaces()).find(([, list]) => list?.some((entry) => entry.address === address))?.[0] ?? null;
  },
};

/**
 * What proves a bridge registered on a PC over SSH is the one it claims to be (MachineManager.prepare): every connection to
 * it runs through a protected channel with the key its registration names (bridge-channel.ts), its registry file and
 * process are the SSH account's own, and a chosen Ovis's core socket is confined to that account.
 */
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { importPublicKey } from "../../../../packages/crypto/vendor/paseo-e2ee/e2ee.ts";
import { isCoreAdapterSocket } from "../../herdr-core/pipe.ts";
import { shellQuote } from "../access/machine-security.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { bridgeAdapter, BridgeChannelRefused, openBridgeChannel } from "./bridge-channel.ts";
import { BRIDGE_ANSWER_MS, BRIDGE_CHANNEL_GONE, BRIDGE_LEGACY_CHANNEL, BridgePortTaken, bridgeUnreachable, MachineActionRequired, UPDATE_BRIDGE } from "./machine-setup.ts";
import { parseBirth, parseLstart, type ProcessBirth, recordedBirthMatch } from "../../platform/process-owner.ts";
import { bornAs, posixRegistry, registeredAs, registeredIn, runs } from "./pc-install.ts";
import { BUNDLE_DIR, legacyEntry, legacyName, posixLegacy, type RemoteHost, WINDOWS_BRIDGES, WINDOWS_REGISTRY, windowsLegacy } from "./remote-host.ts";
import type { SshConnection } from "./ssh.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { type BridgePins, remotePin } from "./bridge-pins.ts";

/** Whether a registration names a protected channel the app can open: its port, and a key of the right shape. */
export function channelReady(descriptor: Pick<BridgeDescriptor, "bridge_key" | "channel_port">): descriptor is { bridge_key: string; channel_port: number } {
  const { bridge_key: key, channel_port: port } = descriptor;
  if (typeof key !== "string" || !Number.isInteger(port) || port! < 1 || port! > 65535) return false;
  try { importPublicKey(key); return true; } catch { return false; }
}

/** What the app knows of a PC when it reaches its bridge (MachineManager.tunnel). */
export interface PcChannelState {
  /** this bridge slot of the PC has advertised the protected channel before (bridge-pins.ts): it must use it from now on */
  channelPinned: boolean;
  /**
   * this app can replace this bridge with one that answers the channel by itself: it carries a bundle of its own that does,
   * for this PC's platform (carriesChannelBundle), and the bridge is one it can stop safely (stoppable)
   */
  channelBundle: boolean;
}
/** no PC is known: nothing may fall back, the channel is required */
const NO_PC: PcChannelState = { channelPinned: true, channelBundle: false };

/**
 * THE rule for how the app reaches a PC's bridge, its one decision point (MachineManager.tunnel reads the PC's state and
 * acts on the answer, persisting a pin before anything else is sent):
 * - a registration naming a protected channel is reached through it, and pins the PC to it for good;
 * - a PC pinned to the channel whose registration names none is refused, its token never sent: a forged registration and
 *   a rolled-back bridge alike (no downgrade);
 * - a bridge this app started, which this build can update with a bundle that answers the channel, is updated first, never
 *   reached without it (prepare-run.ts routes it there; here it is refused);
 * - a registration from the folder older releases used (legacy) is refused for a slot that has advertised the channel, and
 *   refused when it names a channel itself (that folder is the fallback for bridges without one, so such an entry was not
 *   written by one); otherwise it is reached as before the channel, never pinning anything;
 * - anything else, a bridge too old for the channel that this build cannot update, is reached as before the channel
 *   (plainTunnel): the fallback, which the caller records and the PC's row names, until remote-v61 replaces it.
 *
 * So no token goes to an unproven peer on a pinned PC or with a channel-capable bridge. An older bridge on a PC that has
 * never advertised the channel is reached exactly as before it, its token on the forward, as on main.
 *
 * The registration is trusted: it is read only from paths the SSH account (or root) alone can change, checked in the same
 * command (remote-host.ts POSIX_REGISTRATIONS, WINDOWS_DESCRIPTORS). So its say steers the first contact (no channel named,
 * or unmanaged or unstoppable: the fallback), the pin is a flag while the key comes from the registration each time, and a
 * stop trusts its pid and start time: whoever can write that file is that account already, and owns the bridge and its
 * token, so none of these is worse than before the channel for any PC. What the channel closes is another account on this
 * computer squatting on the forwarded port. A registration found only in the old folder steers nothing past that: it is
 * never stopped (prepare-run.ts starts a new bridge beside it) and never pins.
 */
export function bridgeTransport(descriptor: BridgeDescriptor, pc: PcChannelState): "channel" | "plain" {
  if (descriptor.legacy) {
    if (pc.channelPinned) throw new Error(BRIDGE_CHANNEL_GONE);
    if (channelReady(descriptor)) throw new Error(BRIDGE_LEGACY_CHANNEL);
    return "plain";
  }
  if (channelReady(descriptor)) return "channel";
  if (pc.channelPinned) throw new Error(BRIDGE_CHANNEL_GONE);
  if (descriptor.managed_remote !== false && pc.channelBundle) throw new MachineActionRequired(UPDATE_BRIDGE, "update_bridge");
  return "plain";
}

/**
 * The bridge's endpoint (MachineManager.tunnel), as `bridgeTransport` decides for `pc` (none known: the channel is required).
 * Through the channel: an address in this process (bridge-channel.ts bridgeAdapter) whose every connection is a protected
 * channel, through the SSH forward, to the bridge whose key the registration names. One channel is opened first, so that a
 * forward something else answers is refused before the endpoint is handed out: whatever answers it without that key
 * (another program on this PC that took the port first, Windows' own OpenSSH saying nothing of its forward) gets nothing
 * to read. Its token is the adapter's own secret, never the bridge's: the bridge's token stays in the adapter, which puts
 * it into each request inside the channel, so it goes nowhere else even once the adapter has stopped and another program
 * has its port.
 */
export async function provenTunnel(ssh: SshConnection, descriptor: BridgeDescriptor, pc: PcChannelState = NO_PC): Promise<{ url: string; token: string; transport: "channel" | "plain" }> {
  if (!Number.isInteger(descriptor.port) || descriptor.port < 1 || descriptor.port > 65535 || typeof descriptor.token !== "string" || !/^[a-f0-9]{64}$/.test(descriptor.token)) throw new Error("Invalid bridge credentials");
  if (bridgeTransport(descriptor, pc) === "plain") return { ...await plainTunnel(ssh, descriptor), transport: "plain" };
  const channel = descriptor as BridgeDescriptor & { bridge_key: string; channel_port: number };
  const forward = await ssh.forward(channel.channel_port);
  const { port } = forward;
  try { (await openBridgeChannel(port, channel.bridge_key, AbortSignal.timeout(BRIDGE_ANSWER_MS))).close(); }
  catch (error) {
    await forward.close().catch(() => {});
    // something answered, with no handshake for the bridge's key: what took the forward's port is not the bridge
    if (error instanceof BridgeChannelRefused && error.answered) throw new BridgePortTaken();
    // a channel that did not open in time says so as the deadline it met (its cause)
    throw new Error(bridgeUnreachable(descriptor, (error as Error).cause ?? error), { cause: error });
  }
  const adapter = bridgeAdapter(port, channel.bridge_key, descriptor.token, BRIDGE_ANSWER_MS, { spares: true });
  ssh.whenClosed(() => adapter.stop());
  return { url: `http://127.0.0.1:${adapter.port}`, token: adapter.secret, transport: "channel" };
}

/**
 * The bridge's endpoint for the PC `pc` names (none, or one whose identity is not known: the channel is required), acting on
 * bridgeTransport's answer. A registration that names the channel pins its bridge slot in `pins` first (bridge-pins.ts),
 * durably, before any request that carries a credential and whether or not its handshake then succeeds; a pin that cannot
 * be saved throws, and nothing is sent. A PC reached without the channel is recorded as a fallback PC
 * (Machine.bridge_fallback), with a line in the log that names no secret.
 */
export async function reachBridge(ssh: SshConnection, descriptor: BridgeDescriptor, pc: { machine: Machine; channelUpdate?: ((descriptor: BridgeDescriptor) => boolean) | undefined; remoteIdentity?: string | undefined } | undefined,
  pins: BridgePins, changed: () => void): Promise<{ url: string; token: string }> {
  const machine = pc?.machine;
  const pin = pc?.remoteIdentity && typeof descriptor.socket_path === "string" ? remotePin(pc.remoteIdentity, descriptor.socket_path) : undefined;
  // only a registration from this app's own folder pins: one from the old folder never does
  if (pin && channelReady(descriptor) && !descriptor.legacy) pins.add(pin);
  const { transport, ...endpoint } = await provenTunnel(ssh, descriptor, machine && pin ? { channelPinned: pins.has(pin), channelBundle: pc!.channelUpdate?.(descriptor) === true } : undefined);
  if (!machine) return endpoint;
  if (transport === "channel" && machine.bridge_fallback) {
    delete machine.bridge_fallback;
    changed();
  } else if (transport === "plain") {
    // a fixed reason and this app's own id for the PC: nothing the PC's registration says is repeated here
    console.warn(`ssh_bridge_fallback reason=no_channel machine=${machine.id}`);
    if (!machine.bridge_fallback) { machine.bridge_fallback = true; changed(); }
  }
  return endpoint;
}

/** The bridge reached as before the channel, through the SSH forward to its plain port: bridgeTransport's fallback alone. */
async function plainTunnel(ssh: SshConnection, descriptor: BridgeDescriptor): Promise<{ url: string; token: string }> {
  const { port } = await ssh.forward(descriptor.port);
  return { url: `http://127.0.0.1:${port}`, token: descriptor.token };
}

/**
 * The birth a registration recorded, when it is one this PC's kind of host can read back (process-owner.ts birthValue):
 * the only thing that tells the bridge from a process that took its pid after it ended. A registration with none (an older
 * bridge's) or of another platform's is never stopped from here.
 */
export function pinnedBirth(descriptor: Pick<BridgeDescriptor, "birth">, kind: RemoteHost["kind"]): ProcessBirth | null {
  const birth = descriptor.birth === undefined ? null : parseBirth(descriptor.birth);
  return birth && (kind === "windows" ? birth.platform === "win32" : birth.platform === "linux" || birth.platform === "darwin") ? birth : null;
}

/**
 * Whether the process at a registration's pid is still the bridge that registered it, read on that PC with no token: its
 * registry file names that pid, and the process is of the birth recorded there (pinnedBirth). Nothing else counts.
 */
export async function registeredBridge(ssh: SshConnection, kind: RemoteHost["kind"], descriptor: BridgeDescriptor): Promise<boolean> {
  const { pid } = descriptor;
  const birth = pinnedBirth(descriptor, kind);
  if (!Number.isSafeInteger(pid) || pid <= 0 || typeof descriptor.socket_path !== "string" || !birth) return false;
  if (kind === "posix") return (await ssh.run(`${registeredAs(pid, { socket_path: descriptor.socket_path, birth, ...(descriptor.legacy ? { legacy: true as const } : {}) })} && ${runs(pid)} && printf registered || true`)) === "registered";
  const answer = await ssh.runPowerShell([
    `$f = Join-Path "${descriptor.legacy ? WINDOWS_REGISTRY : WINDOWS_BRIDGES}" '${createHash("sha256").update(descriptor.socket_path).digest("hex")}.json'`,
    `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction SilentlyContinue`,
    "if ($p -and $p.CreationDate -and (Test-Path -LiteralPath $f -PathType Leaf)) {",
    "  $item = Get-Item -LiteralPath $f -Force",
    "  $named = try { (Get-Content -LiteralPath $f -Raw -Encoding UTF8 | ConvertFrom-Json).pid } catch { $null }",
    // the creation time as Windows records it, in Unix milliseconds: what bridge.ts records there
    `  if (-not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $named -eq ${pid} -and ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() -eq ${birth.value}) { Write-Output 'registered' }`,
    "}",
  ].join("\n"));
  return answer.trim() === "registered";
}

/** What names an older bridge left running, as its registration tells it. */
type LeftoverRegistration = Pick<BridgeDescriptor, "pid" | "birth" | "socket_path" | "bundle_version" | "managed_remote">;

/**
 * The one command a person can run on that PC to stop an older bridge left running beside the new one (prepare-run.ts):
 * it stops only the process at that registration's pid, and only while it is still that bridge, by the start time it
 * recorded and a command line that runs from its own version's folder: no newer bridge's does, and releases up to 0.5.3
 * ran it there as `bin/bun server/remote-entry.ts`, not as `ovis-server remote`. Never by name. Null when it recorded no
 * start time this PC can read back, or is that PC's own Ovis, which runs from no such folder: then no command is offered.
 */
export function leftoverStopCommand(descriptor: LeftoverRegistration, kind: RemoteHost["kind"]): string | null {
  const birth = pinnedBirth(descriptor, kind);
  const { pid, bundle_version: version } = descriptor;
  if (!birth || !Number.isSafeInteger(pid) || pid <= 0 || descriptor.managed_remote === false || typeof version !== "string" || !/^\d{1,6}$/.test(version)) return null;
  if (kind === "windows") return `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p -and ([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds() -eq ${birth.value} -and $p.CommandLine -like '*\\remote-v${version}\\*') { Stop-Process -Id ${pid} }`;
  return `${bornAs(pid, birth)} && case "$(ps -o args= -p ${pid})" in */remote-v${version}/*) kill ${pid};; esac`;
}

/** An older bridge left running on a PC (leftover-bridges.ts), as its registration named it. */
export interface LeftoverBridge {
  readonly kind: RemoteHost["kind"];
  readonly pid: number;
  /** the herdr socket it serves: what its registration's file is named after */
  readonly socket: string;
  /** the birth it recorded, where this PC can read one back; else the birth of the process first seen at its pid (leftoverNow) */
  birth: ProcessBirth | null;
  /** leftoverStopCommand's */
  readonly command: string | null;
}
export const leftoverBridge = (descriptor: LeftoverRegistration, kind: RemoteHost["kind"]): LeftoverBridge =>
  ({ kind, pid: descriptor.pid, socket: descriptor.socket_path, birth: pinnedBirth(descriptor, kind), command: leftoverStopCommand(descriptor, kind) });

/**
 * What one look at an older bridge reads on its PC, in one command, a line each:
 * - `was …`, what runs at its pid: `none` when the PC shows that nothing does (its process table was read, and no signal
 *   reaches that pid), or the platform, the process's state and its birth as process-owner.ts records it. Nothing when it
 *   cannot tell: never a test that fails both for another process and for a PC that could not read (bornAs).
 * - `BODY …`, what the folder older releases use registers for its socket now, read after that: an older Ovis on another
 *   computer that lost this bridge starts it again, unasked, as a new process with a registration of its own.
 * - `is <pid> …`, what runs at the pid named there, as above.
 * - `new <pid>`, whom this app's own folder registers for that socket, read last: the new bridge also writes itself into
 *   the old folder when no older one is there.
 */
const posixLook = ({ pid, socket }: LeftoverBridge): string => [
  "at() {",
  '  p=$1; w=$2; case "$(uname -s)" in',
  "  Linux)",
  "    b=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); s=$(cat /proc/$p/stat 2>/dev/null)",
  // the fields after the command's name, which may hold spaces and brackets itself: the state is the first, the start the 20th
  '    if [ -n "$s" ]; then set -f; set -- ${s##*") "}; [ -z "$b" ] || echo "$w linux $1 $b:${20}"',
  '    elif [ -r /proc/self/stat ] && ! kill -0 $p 2>/dev/null; then echo "$w none"; fi ;;',
  "  Darwin)",
  "    s=$(LC_ALL=C TZ=UTC ps -o stat= -o lstart= -p $p 2>/dev/null); c=$?",
  '    if [ -n "$s" ]; then echo "$w darwin $s"',
  '    elif [ $c -eq 1 ] && [ -n "$(ps -o pid= -p $$ 2>/dev/null)" ] && ! kill -0 $p 2>/dev/null; then echo "$w none"; fi ;;',
  "  esac",
  "}",
  `named() { head -c 16385 "$1" 2>/dev/null | sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([0-9][0-9]*\\).*/\\1/p' | head -n 1; }`,
  `at ${pid} was`,
  posixLegacy([socket]),
  `f="${posixRegistry({ legacy: true })}/${legacyName(socket)}"; q=$(named "$f"); [ -z "$q" ] || at "$q" "is $q"`,
  // no entry there, only where the nearest folder that exists lets its names be looked up
  'd=$f; while [ -n "$d" ] && [ ! -e "$d" ] && [ ! -L "$d" ]; do d=${d%/*}; done; [ "$d" = "$f" ] || [ ! -x "$d" ] || echo absent',
  `echo "new $(named "${posixRegistry({})}/${legacyName(socket)}")"`,
].join("\n");
const windowsLook = ({ pid, socket }: LeftoverBridge): string => [
  "function At($i,$w) { try {",
  "  $o = Get-CimInstance Win32_Process -Filter \"ProcessId=$i\" -ErrorAction Stop",
  "  if ($o) { if ($o.CreationDate) { \"$w win32 R \" + ([DateTimeOffset]$o.CreationDate).ToUnixTimeMilliseconds() } }",
  "  elseif (-not (Get-Process -Id $i -ErrorAction SilentlyContinue)) { \"$w none\" }",
  "} catch {} }",
  "function Named($f) { try { (Get-Content -LiteralPath $f -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json).pid } catch {} }",
  `At ${pid} 'was'`,
  windowsLegacy([socket]),
  `$f = Join-Path "${WINDOWS_REGISTRY}" '${legacyName(socket)}'; $q = Named $f; if ($q) { At $q "is $q" }`,
  "try { [void][IO.File]::GetAttributes($f) } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { 'absent' } catch {}",
  `'new ' + (Named (Join-Path "${WINDOWS_BRIDGES}" '${legacyName(socket)}'))`,
].join("\n");
const LEFTOVER_ANSWER_MS = 20_000;

/** A process as a look's line tells it against a recorded birth: `gone` is nothing there, one ended but not yet reaped, or another process */
function toldOf(pid: number, birth: ProcessBirth | null, line: string | undefined): { state: "gone" | "unknown" } | { state: "runs"; birth: ProcessBirth } {
  if (line === "none") return { state: "gone" };
  const [, platform, state, value] = /^(linux|darwin|win32) (\S+) +(.+)$/.exec(line ?? "") ?? [];
  if (platform === undefined) return { state: "unknown" };
  if (state!.startsWith("Z")) return { state: "gone" };
  const now = parseBirth({ platform, value: platform === "darwin" ? parseLstart(value!) : value, ...(platform === "win32" ? { source: "cim" } : {}) });
  if (!now || (birth && birth.platform !== now.platform)) return { state: "unknown" };
  return birth && recordedBirthMatch(pid, birth, { state: "identified", birth: now }, null) === "other" ? { state: "gone" } : { state: "runs", birth: now };
}

/**
 * An older bridge left running, by that PC's own answer now: it runs, it is gone, or it came back as the process its
 * registration names. Whatever the PC cannot tell counts as running. One that recorded no birth is told from a later
 * process at its pid by the birth first read there.
 */
export async function leftoverNow(ssh: SshConnection, bridge: LeftoverBridge): Promise<"runs" | "gone" | LeftoverBridge> {
  const said = (bridge.kind === "windows" ? await ssh.runPowerShell(windowsLook(bridge), undefined, LEFTOVER_ANSWER_MS) : await ssh.run(posixLook(bridge), undefined, LEFTOVER_ANSWER_MS)).split("\n").map((line) => line.trim());
  const line = (name: string): string | undefined => said.find((text) => text.startsWith(`${name} `))?.slice(name.length + 1).trim();
  const was = toldOf(bridge.pid, bridge.birth, line("was"));
  if (was.state === "runs") bridge.birth ??= was.birth;
  // the last line there, or the read did not come to its end
  const last = said.filter((text) => text !== "").at(-1);
  if (was.state !== "gone" || last === undefined || !/^new( \d+)?$/.test(last)) return "runs";
  const entry = legacyEntry(said);
  // no entry sent: none is there only where the PC says so, and a folder it could not look into proves nothing
  if (!entry) return entry === undefined && said.includes("absent") ? "gone" : "runs";
  // the new bridge's own entry (only it names a channel, and this app's folder names it too), or none this app would take
  if (entry.bridge_key !== undefined || last === `new ${entry.pid}` || entry.socket_path !== bridge.socket || !Number.isSafeInteger(entry.pid) || entry.pid <= 0) return "gone";
  const back = leftoverBridge(entry, bridge.kind);
  // an entry with no birth left by the bridge that is gone, its pid now another process's
  if (!back.birth && back.pid === bridge.pid) return "gone";
  const is = toldOf(back.pid, back.birth, line(`is ${back.pid}`));
  if (is.state !== "runs") return is.state === "gone" ? "gone" : "runs";
  back.birth ??= is.birth;
  return back;
}

/**
 * Whether an older bridge this registration names can be stopped from here, with no other process put at risk: its birth is
 * pinned (pinnedBirth), and the PC has a handle bound to a process to stop it through (stopRegisteredBridge): Linux and
 * Windows. A Mac has none, and its bridge is left for the person to stop.
 */
export function stoppable(descriptor: Pick<BridgeDescriptor, "birth">, kind: RemoteHost["kind"], platform: string): boolean {
  return pinnedBirth(descriptor, kind) !== null && (kind === "windows" || platform.startsWith("linux-"));
}

/**
 * Stops the bridge a registration names, on that PC, through a handle bound to the process whose recorded birth it checked
 * on that handle: on Linux a pidfd, by the server of the bundle just installed (`remote --stop-pinned`,
 * platform/pinned-stop.ts); on Windows a process handle. A process that took the pid is never signalled. True once that
 * bridge is gone (stopped now, or already ended); false for a registration that is not `stoppable`, or another process at
 * its pid, and for one read from the folder older releases used, which this app only reads: a process known from there
 * alone is never stopped from here, nor anything in that folder removed. On Windows, where the bridge cannot withdraw its
 * own registration, the files in ~\.ovis\bridges naming that pid go too.
 */
export async function stopRegisteredBridge(ssh: SshConnection, kind: RemoteHost["kind"], descriptor: BridgeDescriptor, platform: string): Promise<boolean> {
  const { pid } = descriptor;
  const birth = pinnedBirth(descriptor, kind);
  if (descriptor.legacy || !Number.isSafeInteger(pid) || pid <= 0 || !birth || !stoppable(descriptor, kind, platform)) return false;
  if (kind === "posix") {
    const said = await ssh.run(`"$HOME/${BUNDLE_DIR}/ovis-server" remote --stop-pinned ${pid} ${shellQuote(birth.value)}`);
    return said.trim() === "gone" || said.trim() === "stopped";
  }
  const said = await ssh.runPowerShell([
    "Add-Type -TypeDefinition @'",
    "using System; using System.Runtime.InteropServices;",
    "public static class OvisPinnedStop {",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);",
    "  [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);",
    "  [DllImport(\"kernel32.dll\")] static extern bool CloseHandle(IntPtr handle);",
    "  public static string Stop(uint pid, long birth) {",
    // PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION: the handle the check and the stop both go through
    "    IntPtr process = OpenProcess(0x0001 | 0x1000, false, pid);",
    "    if (process == IntPtr.Zero) return Marshal.GetLastWin32Error() == 87 ? \"gone\" : \"another\";",
    "    try {",
    "      uint code; if (GetExitCodeProcess(process, out code) && code != 259) return \"gone\";",
    "      long creation, exit, kernel, user;",
    "      if (!GetProcessTimes(process, out creation, out exit, out kernel, out user)) return \"another\";",
    "      if (DateTimeOffset.FromFileTime(creation).ToUnixTimeMilliseconds() != birth) return \"another\";",
    "      return TerminateProcess(process, 1) ? \"stopped\" : \"another\";",
    "    } finally { CloseHandle(process); }",
    "  }",
    "}",
    "'@",
    `$said = [OvisPinnedStop]::Stop(${pid}, ${birth.value})`,
    `if ($said -ne 'another' -and (Test-Path -LiteralPath "${WINDOWS_BRIDGES}")) { Get-ChildItem -LiteralPath "${WINDOWS_BRIDGES}" -Filter *.json | ForEach-Object { try { if ((Get-Content -LiteralPath $_.FullName -Raw -Encoding UTF8 | ConvertFrom-Json).pid -eq ${pid}) { Remove-Item -LiteralPath $_.FullName -Force } } catch {} } }`,
    "Write-Output $said",
  ].join("\n"));
  return said.trim() === "gone" || said.trim() === "stopped";
}

/**
 * The registry file and live process must belong to the SSH uid, not merely be readable by it. The process is the one
 * registered by its recorded birth, or (an older registration, none recorded) by having started before its file was
 * written; the authenticated request through the tunnel (verify) proves the rest. The token is never in a command
 * here: another account on that PC can read a process's arguments.
 */
export async function ownedRegistration(ssh: SshConnection, descriptor: BridgeDescriptor): Promise<boolean> {
  if (!Number.isSafeInteger(descriptor.pid) || descriptor.pid <= 0 || typeof descriptor.socket_path !== "string" || !descriptor.socket_path.startsWith("/") || descriptor.socket_path.length > 4096
    || !Number.isInteger(descriptor.port) || descriptor.port < 1 || descriptor.port > 65535 || typeof descriptor.token !== "string" || !/^[a-f0-9]{64}$/.test(descriptor.token)) return false;
  const name = createHash("sha256").update(descriptor.socket_path).digest("hex") + ".json";
  const text = await ssh.run(`f="${posixRegistry(descriptor)}/${name}"; uid=$(id -u); test ! -L "$f" && test -f "$f" && test "$(stat -c %u "$f" 2>/dev/null || stat -f %u "$f")" = "$uid" && test "$(ps -o uid= -p ${descriptor.pid} | tr -d ' ')" = "$uid" && kill -0 ${descriptor.pid} 2>/dev/null && ${registeredIn(descriptor.pid, descriptor.birth)} && head -c 16384 "$f" || true`);
  try {
    const current: unknown = JSON.parse(text);
    return !!current && typeof current === "object" && "pid" in current && current.pid === descriptor.pid && "token" in current && current.token === descriptor.token
      && "socket_path" in current && current.socket_path === descriptor.socket_path && "port" in current && current.port === descriptor.port && "managed_remote" in current && current.managed_remote === false;
  } catch { return false; }
}

/**
 * Whether a chosen Ovis's herdr-core adapter socket is the SSH account's own, read on that PC: `herdr-core.sock`
 * (apps/host/herdr-core/pipe.ts adapterAddress) in a folder of the SSH uid's that no other account may enter (startRuntime
 * makes it 0700) and that no link leads to, the socket itself a socket of that uid's and no link; and the very socket the
 * server reported (bridge.ts socket_id, its device and inode).
 * That folder sits under a root of the account's (its home, or /run/user/<uid>: an XDG_RUNTIME_DIR anywhere else is no
 * root), and every folder from it up to `/`, those roots included, is the account's or root's and writable by no one
 * else (a sticky shared folder such as /tmp included), as sshd's StrictModes asks: no other account can rename or swap
 * any of them for a folder holding another socket between this check and the server's use of that path.
 */
export async function coreSocketConfined(ssh: SshConnection, socket: string, socketId: string): Promise<boolean> {
  if (!socket.startsWith("/") || socket.length > 4096 || /[\0\r\n]/.test(socket) || posix.normalize(socket) !== socket || !isCoreAdapterSocket(socket)) return false;
  const found = await ssh.run([
    `s=${shellQuote(socket)}; d=${shellQuote(posix.dirname(socket))}; uid=$(id -u)`,
    `owner() { stat -c %u "$1" 2>/dev/null || stat -f %u "$1"; }`,
    `mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }`,
    `confined() {`,
    `  test ! -L "$d" && test -d "$d" && test "$(cd -P "$d" 2>/dev/null && pwd -P)" = "$d" || return 1`,
    `  test "$(owner "$d")" = "$uid" && m=$(mode "$d") && test $((0$m & 077)) -eq 0 || return 1`,
    `  root=`,
    `  for r in "$HOME" "/run/user/$uid"; do`,
    `    test -n "$r" && test -d "$r" || continue`,
    `    p=$(cd -P "$r" 2>/dev/null && pwd -P) || continue`,
    `    case "$d" in "$p"/*) root=$p; break ;; esac`,
    `  done`,
    `  test -n "$root" && test "$root" != / || return 1`,
    `  a=$d`,
    `  while :; do`,
    `    o=$(owner "$a") && m=$(mode "$a") || return 1`,
    `    { test "$o" = "$uid" || test "$o" = 0; } && test $((0$m & 022)) -eq 0 || return 1`,
    `    test "$a" = / && return 0`,
    `    a=\${a%/*}`,
    `    test -n "$a" || a=/`,
    `  done`,
    `}`,
    `confined && test ! -L "$s" && test -S "$s" && test "$(owner "$s")" = "$uid" && { stat -c %d:%i "$s" 2>/dev/null || stat -f %d:%i "$s"; } || true`,
  ].join("\n"));
  return /^\d+:\d+$/.test(found.trim()) && found.trim() === socketId;
}

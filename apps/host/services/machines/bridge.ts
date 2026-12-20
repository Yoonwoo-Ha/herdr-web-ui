import { createHash, randomBytes } from "node:crypto";
import { closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readlinkSync, readSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { BRIDGE_PROTOCOL, REMOTE_BUNDLE_VERSION, type BridgeIdentity } from "../../../../packages/protocol/machines.ts";
import { HerdrError, herdrSocketPath, ping } from "../../herdr/client.ts";
import { OwnerGuardUnavailable, withOwnerGuard } from "../../platform/owner-guard.ts";
import { claimStateFolder, type StateFolderHold, StateFolderRefusal } from "../../platform/state-folder.ts";
import { writePrivateBytes } from "../../platform/private-state.ts";
import { HomeUnsafe, RegistryUnsafe, ToolMissing } from "./machine-setup.ts";
import { posixBridgesChecked, refuseUnsafe, windowsBridgesChecked } from "./remote-host.ts";
import { newOwnerRecord, ownerGone, probeProcess, type ProcessBirth } from "../../platform/process-owner.ts";
import type { Socket } from "bun";
import { MAX_IMAGE_BODY_BYTES } from "../files/paste.ts";
import { attachableIdentity, sidecarAvailable } from "../../herdr/terminal-select.ts";

/**
 * `generation` and `birth` identify the registering process beyond its PID; older bridges wrote neither.
 * `port` is on 127.0.0.1, the only address the app's SSH tunnel goes to (`loopbackRelay`).
 */
/**
 * `recover_socket`: the owner-only recovery socket of a PC's own Ovis (apps/host/account/recovery.ts), named only by an
 * independent server: another PC of its user reaches it over SSH to add it to an account (docs/account.md, "Adding a PC
 * over SSH"). Older servers and bridges this app started name none.
 */
/**
 * `bridge_key` and `channel_port`: the protected channel (bridge-channel.ts) this bridge answers on the PC's 127.0.0.1, and
 * the public half of its key, base64. A bridge registered before it names neither: a PC's bridge slot pinned to the
 * channel refuses it and sends it no token, and an unpinned one this app cannot update is reached as before, with its
 * token (bridge-proof.ts bridgeTransport).
 */
export interface BridgeDescriptor { managed_remote?: boolean; port: number; token: string; pid: number; generation?: string; birth?: ProcessBirth; socket_path: string; bridge_protocol: number; bundle_version: string; recover_socket?: string; bridge_key?: string; channel_port?: number;
  /** set by the app, never by a bridge: read from the folder older releases used (remote-host.ts legacyDescriptors) */
  legacy?: true }
/**
 * The bridges' folder, ~/.ovis/bridges: this app's own, which the bridge creates for its account alone
 * (ensureBridgeRegistry), so the app holds it and every folder above it up to the home folder to one strict rule
 * (remote-host.ts). The folder older releases used is legacyRegistry().
 */
export function bridgeRegistry(): string { return join(homedir(), ".ovis", "bridges"); }
/**
 * The folder older releases register bridges in, still written in full (writeLegacyRegistration) and read by this app
 * only as its fallback. On Windows, Ovis's state migration leaves a junction at it (to `.config\\ovis`), and a process
 * an SSH session started may not traverse it ("untrusted mount point"): the junction's target is used, read without
 * going through it (#3633).
 */
export function legacyRegistry(): string {
  const legacy = join(homedir(), ".config", "herdr-web-ui");
  if (process.platform !== "win32") return join(legacy, "bridges");
  let junction = false;
  try { junction = lstatSync(legacy).isSymbolicLink(); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return join(junction ? resolve(dirname(legacy), readlinkSync(legacy)) : legacy, "bridges");
}
export function socketPath(): string {
  const path = resolve(herdrSocketPath());
  try { return realpathSync(path); } catch { return path; }
}
export function descriptorPath(socket = socketPath()): string { return join(bridgeRegistry(), createHash("sha256").update(socket).digest("hex") + ".json"); }
export function legacyDescriptorPath(socket = socketPath()): string { return join(legacyRegistry(), createHash("sha256").update(socket).digest("hex") + ".json"); }

/** What rootOnlyFolder reads of each step, a link itself where it is one (lstat): its owner and its mode. */
type Lstat = (path: string) => { uid: number; mode: number };

/**
 * The folder `path` names on the PC whose "/" is `root`, followed link by link as the kernel follows it (an absolute link
 * from `root`, 40 links at most), when only root may change any step of it: `root` and every step on the way, each link
 * included, owned by root, and each folder writable by no group or other account, or sticky, where no other account may
 * rename or remove what root put there (NixOS's /nix/store is root:nixbld 1775). The folder itself is writable by root
 * alone, sticky or not. Null when a step is missing or does not hold.
 */
function rootOnlyFolder(path: string, root: string, lstat: Lstat): string | null {
  const top = resolve(root);
  const rootFolder = ({ uid, mode }: { uid: number; mode: number }, sticky: boolean) =>
    uid === 0 && (mode & constants.S_IFMT) === constants.S_IFDIR && ((mode & 0o022) === 0 || (sticky && (mode & 0o1000) !== 0));
  const steps = path.split("/");
  let at = top, links = 0;
  try {
    if (!rootFolder(lstat(top), true)) return null;
    while (steps.length > 0) {
      const name = steps.shift()!;
      if (name === "" || name === ".") continue;
      // `at` is a folder reached by name from `top`, so its parent was held to this rule before it
      if (name === "..") { if (at !== top) at = dirname(at); continue; }
      const next = join(at, name), step = lstat(next);
      if ((step.mode & constants.S_IFMT) === constants.S_IFLNK) {
        if (step.uid !== 0 || ++links > 40) return null;
        const target = readlinkSync(next);
        if (target.startsWith("/")) at = top;
        steps.unshift(...target.split("/"));
        continue;
      }
      if (!rootFolder(step, true)) return null;
      at = next;
    }
    return rootFolder(lstat(at), false) ? at : null;
  } catch { return null; }
}

const NIX_SYSTEM_TOOLS = "/run/current-system/sw/bin";

/**
 * The PATH the POSIX check of the bridges folder finds the commands it runs in (id, stat, awk, ls, mkdir), whatever this
 * server's PATH says: /usr/bin and /bin, then NixOS's system profile, /run/current-system/sw/bin, which has them where
 * those two hold only env and sh (#7044), only when rootOnlyFolder holds for it; exactly /usr/bin:/bin otherwise. It is
 * named by its link path, not the store folder that path leads to, as root alone decides where the link path leads when
 * the shell runs a command, while a store folder root later removes could be made again by an account in nixbld. It
 * comes last, so a PC with a command in /usr/bin or /bin keeps that one (nix-darwin makes this folder on a Mac too, GNU
 * tools in it). No folder an account may write is ever named: not this server's PATH, ~/.nix-profile/bin or
 * /usr/local/bin (Homebrew gives it to the account on an Intel Mac). `root` and `lstat` stand in for the PC's own in tests.
 */
export function systemTools(root = "/", lstat: Lstat = lstatSync): string {
  return rootOnlyFolder(NIX_SYSTEM_TOOLS, root, lstat) === null ? "/usr/bin:/bin" : `/usr/bin:/bin:${NIX_SYSTEM_TOOLS}`;
}

/** The folders a bridges folder was checked through, home folder first, each with the device and inode it was checked as. */
export interface CheckedRegistry { readonly folders: readonly { readonly path: string; readonly id: string }[] }

/**
 * Makes the bridges' folder (`<home>/.ovis/bridges`) this account's alone by the very check the app reads it with, run on
 * this PC before anything is created or written there (remote-host.ts posixBridgesChecked, windowsBridgesChecked): the
 * home folder, ~/.ovis and the bridges folder each this account's (or root's), no link, nothing another account may
 * change them through (mode, ACL, an NFSv4 mount); only a missing folder made (0700; on Windows the bridges folder gets
 * exactly the owner-only DACL, replacing any other entry). Throws the app's own refusal (HomeUnsafe, RegistryUnsafe, or
 * ToolMissing when the check could not find a command it runs) otherwise. Returns what it checked, so every write is
 * bound to it (stillChecked): on POSIX the device and inode the check itself read; on Windows those read right after it
 * (the check leaves no other account a right to change them). `tools`, the PATH of the POSIX check (systemTools), stands
 * in for the PC's own in tests.
 */
export function ensureBridgeRegistry(dir = bridgeRegistry(), tools?: string): CheckedRegistry {
  if (basename(dir) !== "bridges" || basename(dirname(dir)) !== ".ovis") throw new Error(`${dir} is not a bridges folder this app registers in`);
  const home = dirname(dirname(dir));
  const folders = [home, dirname(dir), dir];
  const windows = process.platform === "win32";
  // the check reads and sets ACLs through .NET alone; a PowerShell 7 parent's module path is left out all the same
  const { PSModulePath: _, ...env } = process.env;
  // run as a process of its own, its answer read whatever its exit (a refusal exits non-zero); on Windows encoded, as the
  // app sends its own reads: quotes in a plain -Command argument do not survive Windows' command line. On POSIX the
  // system's own shell and tools (systemTools), whatever this server's PATH says (a service may start it with none of
  // them; a Mac's PATH may put GNU tools, whose stat -f means another thing, first). A check that cannot run refuses, as
  // one that fails
  let said: string;
  try {
    said = (windows
      ? Bun.spawnSync(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(`$ProgressPreference = 'SilentlyContinue'\n${windowsBridgesChecked(WINDOWS_OWNER_ONLY)}`, "utf16le").toString("base64")], { env: { ...env, USERPROFILE: home }, stdin: "ignore", stderr: "ignore", windowsHide: true })
      : Bun.spawnSync(["/bin/sh", "-c", posixBridgesChecked(process.platform)], { env: { ...env, HOME: home, PATH: tools ?? systemTools() }, stdin: "ignore", stderr: "ignore" })).stdout.toString();
  } catch { throw new RegistryUnsafe(dir); }
  const lines = said.split(/\r?\n/);
  refuseUnsafe(lines);
  const ready = lines.find((line) => line.startsWith("READY"));
  if (ready === undefined) throw new RegistryUnsafe(dir);
  const ids = windows ? folders.map(identity) : ready.slice(5).trim().split(/\s+/);
  if (ids.length !== folders.length) throw new RegistryUnsafe(dir);
  const checked = { folders: folders.map((path, at) => ({ path, id: ids[at]! })) };
  stillChecked(checked);
  // ~/.ovis and the bridges folder made 0700 through a handle to the very folder checked (no link followed, its device and
  // inode the ones checked): a wider mode that passed (no one else may write it) is narrowed, nothing else is changed
  if (!windows) for (const { path, id } of checked.folders.slice(1)) {
    const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      const stats = fstatSync(fd, { bigint: true });
      if (`${stats.dev.toString()}:${stats.ino.toString()}` !== id) throw new RegistryUnsafe(path);
      fchmodSync(fd, 0o700);
    } finally { closeSync(fd); }
  }
  return checked;
}

/** A folder's device and inode, as the check prints them; a link is refused. */
function identity(path: string): string {
  const stats = lstatSync(path, { bigint: true });
  if (stats.isSymbolicLink()) throw new RegistryUnsafe(path);
  return `${stats.dev.toString()}:${stats.ino.toString()}`;
}

/** Throws (RegistryUnsafe, naming it) when a folder checked by ensureBridgeRegistry is no longer the one it checked. */
export function stillChecked(checked: CheckedRegistry): void {
  for (const { path, id } of checked.folders) {
    let now: string;
    try { now = identity(path); } catch (error) { if (error instanceof RegistryUnsafe) throw error; throw new RegistryUnsafe(path); }
    if (now !== id) throw new RegistryUnsafe(path);
  }
}

/**
 * Sets the protected DACL of this account, SYSTEM and Administrators (full control, inherited by what is put in the folder)
 * on $env:OVIS_BRIDGES, replacing every entry it had and the inheritance from above, then prints owner-only only when it
 * reads back exactly that. One line: the writer's check carries it as a quoted literal (psQuote takes no line break), and
 * runs it with that check's ACL helpers (remote-host.ts Get-OvisAcl, Set-OvisAcl), .NET alone, no module.
 */
const WINDOWS_OWNER_ONLY = [
  "$ErrorActionPreference = 'Stop'",
  "$p = $env:OVIS_BRIDGES; $t = [Security.Principal.SecurityIdentifier]",
  "$sids = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value, 'S-1-5-18', 'S-1-5-32-544')",
  "$acl = New-Object Security.AccessControl.DirectorySecurity; $acl.SetAccessRuleProtection($true, $false)",
  "foreach ($s in $sids) { $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $s), 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))) }",
  "$d = New-Object IO.DirectoryInfo $p; Set-OvisAcl $d $acl",
  "$now = Get-OvisAcl $d; $rules = @($now.GetAccessRules($true, $true, $t))",
  "$extra = @($rules | Where-Object { $_.AccessControlType -ne 'Allow' -or $sids -notcontains $_.IdentityReference.Value -or $_.IsInherited })",
  "if ($now.AreAccessRulesProtected -and $rules.Count -eq 3 -and $extra.Count -eq 0) { 'owner-only' } else { 'other entries: ' + (($rules | ForEach-Object { $_.IdentityReference.Value }) -join ',') }",
].join("; ");

/**
 * The old folder's bridges folder alone (writeLegacyRegistration), whose folders above stay as older releases left them:
 * makes `folder` (one level, when `create`) and checks it is a real folder of this account's own, never a link. On
 * POSIX it is opened with O_NOFOLLOW and O_DIRECTORY, its owner read and 0700 set and read back through that descriptor,
 * so nothing is changed through a path another account could swap; on Windows a link (a junction too) is refused.
 */
function ownFolder(folder: string, create: boolean): void {
  if (create) {
    try { mkdirSync(folder, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  if (process.platform === "win32") {
    const stats = lstatSync(folder);
    if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error(`${folder} is a link or not a folder, so no bridge registers there`);
    return;
  }
  let fd: number;
  try { fd = openSync(folder, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ELOOP" || code === "ENOTDIR") throw new Error(`${folder} is a link or not a folder, so no bridge registers there`, { cause: error });
    throw error;
  }
  try {
    if (fstatSync(fd).uid !== process.getuid?.()) throw new Error(`${folder} is not this account's own, so no bridge registers there`);
    fchmodSync(fd, 0o700);
    if ((fstatSync(fd).mode & 0o777) !== 0o700) throw new Error(`${folder} could not be made this account's alone`);
  } finally { closeSync(fd); }
}

/**
 * This socket's entry in the folder older releases used, as this bridge registers: a live one is an older bridge still
 * serving this socket, which this bridge runs beside (it registers in its own folder, on a port of its own) and leaves
 * alone, entry and process: the app never stops a process it knows only from that folder, which anyone the account trusts
 * less than itself could have planted. A stale one is replaced by this bridge's own (writeLegacyRegistration). Other
 * sockets' entries there belong to other bridges and stay where they are: one moved into the strict folder would pass
 * checks it was never written under.
 */
function migrateLegacyRegistrations(legacyPath: string): "live" | "replaceable" {
  return liveIn(readDescriptor(legacyPath)) ? "live" : "replaceable";
}

/**
 * The hold the entry for older apps is written and removed under, with that entry's path and how to name it when it is
 * used (at). See holdLegacyFolder.
 */
interface LegacyHold { readonly path: string; release(): void; at(): string | null }

/**
 * The hold the entry for older apps is written and removed under (registerBridge, for the local server and the SSH bridge
 * alike): the lease every server takes on a state folder (claimStateFolder, #6423) on the install's legacy state folder,
 * kept until close() has removed that entry, so no Ovis serving herdr-core takes the folder while it is there. None is
 * taken when the caller gives a lease it holds for its life on that very folder (ownHold: serve()'s own, or herdr-core's
 * hold), which already keeps such an Ovis out; a path naming the same folder proves no hold. Null when the path or the
 * hold cannot be had (the folder's lookup failed, another Ovis holds it, it is a link or another account's, or any file
 * system error): the entry for older apps is then skipped, said once, and nothing else changes; the registration in
 * ~/.ovis/bridges is made as always.
 */
function holdLegacyFolder(locate: () => string, ownHold: StateFolderHold | undefined): LegacyHold | null {
  let folder = "the folder older releases used";
  try {
    const path = locate();
    folder = dirname(dirname(path));
    if (ownHold !== undefined && holdsFolder(ownHold, folder)) return { path, release() {}, at: () => legacyAt(ownHold, folder, path) };
    const lease = claimStateFolder(folder, { heldHere: false });
    return { path, release: lease, at: () => legacyAt(lease, folder, path) };
  } catch (error) {
    if (!(error instanceof StateFolderRefusal || error instanceof OwnerGuardUnavailable || (error instanceof Error && "code" in error))) throw error;
    console.warn(`[bridges] this server's entry for older apps is not written in ${folder}: ${error.message}`);
    return null;
  }
}
/** whether a held lease is on `folder`: on Windows the pinned folder it names (heldAt), on POSIX the folder it opened, followed to */
function holdsFolder(hold: StateFolderHold, folder: string): boolean {
  if (process.platform === "win32") return hold.heldAt?.(folder) === true;
  if (hold.dev === undefined || hold.ino === undefined) return false;
  const seen = statSync(folder, { throwIfNoEntry: false });
  return seen !== undefined && seen.dev === hold.dev && seen.ino === hold.ino;
}
/**
 * The entry for older apps' path (`path`, in `folder`) as it is to be used now, in the very folder `hold` holds, or null
 * when that cannot be said:
 * - Linux: through the hold's own open of the folder (/proc/self/fd/<fd>/...), so a migration link retargeted while this
 *   bridge runs leads nothing anywhere else: the write, the guard and close()'s removal all reach the folder held.
 * - Windows: the path; the folder is pinned while held (holdInFolder), so it is not renamed or replaced meanwhile.
 * - macOS and other POSIX (no /proc): the path, only while the folder at it is still the one held (its device and inode,
 *   followed to as the hold's check did); null otherwise, and the write is skipped or the removal left undone. A swap in
 *   the moment between this check and the use that follows it is not caught: it needs this account (or root) changing
 *   the link while this bridge runs, and binding the use to the folder waits for openat in Bun.
 */
function legacyAt(hold: StateFolderHold, folder: string, path: string): string | null {
  if (process.platform === "win32") return path;
  if (process.platform === "linux" && hold.fd !== undefined) return join(`/proc/self/fd/${hold.fd}`, basename(dirname(path)), basename(path));
  return holdsFolder(hold, folder) ? path : null;
}
/** A hold let go of; a failure to is said and changes nothing for the registration already made (or refused). */
function letGo(hold: LegacyHold | null): void {
  try { hold?.release(); }
  catch (error) { console.error(`[bridges] the hold on the folder older releases used was not let go of cleanly: ${error instanceof Error ? error.message : String(error)}`); }
}

/**
 * The same registration in the folder older releases read, in full and as they wrote it (0600), so an older app keeps
 * reaching this bridge; this app reads it only as its fallback (remote-host.ts). Its removal is #6362. A live bridge's
 * entry there is never overwritten; a failure is logged and leaves the bridge registered where this app reads it.
 * Whether it was published: one written stays so (and is removed with the registration), whatever its guard's release did.
 */
function writeLegacyRegistration(legacy: LegacyHold, body: string): boolean {
  let published = false;
  try {
    // the folder above it is the one held (and made by the hold where missing); the bridges folder itself must be a real
    // one of this account's own. Each step names the entry anew (legacy.at): through the folder held, or not at all
    const at = legacy.at();
    if (at === null) throw new Error("the folder older releases used is no longer the one held");
    ownFolder(dirname(at), true);
    withOwnerGuard(at, () => {
      if (liveIn(readDescriptor(at))) return;
      const now = legacy.at();
      if (now === null) throw new Error("the folder older releases used is no longer the one held");
      writeRegistration(now, body);
      published = true;
    });
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    console.error(published ? `This bridge's entry for older apps was written (${legacy.path}), but its guard was not let go of cleanly: ${said}` : `This bridge's entry for older apps was not written (${legacy.path}): ${said}`);
  }
  return published;
}
export async function bridgeIdentity(sidecar = sidecarAvailable()): Promise<BridgeIdentity> {
  const socket = socketPath();
  let stat;
  try { stat = statSync(socket); } catch (error) {
    // A herdr that is not running leaves no socket (on Windows, no marker). Said by code and
    // without the path: the server that asked shows this to whoever is adding the PC.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new HerdrError("socket_missing", "herdr's socket is missing; herdr is not running for this session");
    throw error;
  }
  const info = attachableIdentity(await ping(), sidecar);
  return { pid: process.pid, managed_remote: process.env["OVIS_REMOTE"] === "1", bridge_protocol: BRIDGE_PROTOCOL, bundle_version: REMOTE_BUNDLE_VERSION, socket_path: socket, socket_id: `${stat.dev}:${stat.ino}`, herdr: info };
}
/**
 * Whether the bridge a descriptor names still runs: a PID now held by a process of another birth
 * does not count. Outside Windows neither does a PID this user may not signal (EPERM), whatever
 * birth was recorded: every bridge in this user's registry runs as this user, so that is someone
 * else's process. The app's own check (`kill -0`, remote-host.ts) takes it for gone too and starts
 * a bridge, which must not then find the old one live. On Windows a logon session of this same user
 * may refuse the probe, so there only the birth decides.
 */
export function descriptorLive(descriptor: Pick<BridgeDescriptor, "pid" | "birth">): boolean {
  if (!Number.isSafeInteger(descriptor.pid) || descriptor.pid <= 0) return false;
  if (process.platform !== "win32" && probeProcess(descriptor.pid) === "denied") return false;
  return !ownerGone(descriptor);
}

/** The most a registration is read of, as the app reads one on a PC (remote-host.ts): one larger is none. */
const ENTRY_MAX = 16 * 1024;
/**
 * A registration as this bridge reads it, in ~/.ovis/bridges and in the folder older releases used alike: opened once, no
 * link followed and no FIFO waited on (O_NOFOLLOW, O_NONBLOCK where the platform has them), a regular file by that open,
 * read through it, 16 KiB at most. Anything else (a link, a FIFO or device, a folder, one too large, one gone) is none: no
 * live bridge, and nothing close() removes. Windows has no O_NOFOLLOW: there the entry must be no link before the open,
 * and the file opened the very one seen then (its device and inode).
 */
function readDescriptor(path: string): { id: string; text: string } | null {
  let seen: ReturnType<typeof lstatSync> | undefined;
  if (process.platform === "win32") {
    try { seen = lstatSync(path); } catch { return null; }
    if (seen.isSymbolicLink() || !seen.isFile()) return null;
  }
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); }
  catch { return null; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > ENTRY_MAX || (seen !== undefined && (stat.dev !== seen.dev || stat.ino !== seen.ino))) return null;
    const bytes = Buffer.alloc(ENTRY_MAX + 1);
    const read = readSync(fd, bytes, 0, bytes.length, 0);
    if (read > ENTRY_MAX) return null;
    return { id: `${stat.dev}:${stat.ino}:${stat.mtimeMs}`, text: bytes.subarray(0, read).toString("utf8") };
  } catch { return null; }
  finally { closeSync(fd); }
}
function liveIn(reading: { text: string } | null): boolean {
  if (!reading) return false;
  try { return descriptorLive(JSON.parse(reading.text) as BridgeDescriptor); } catch { return false; }
}

/**
 * `registered` says whether this server's descriptor was written: it is not while another live
 * bridge holds the descriptor, when the descriptor changed while this one started, or when its
 * guard cannot be taken.
 */
/**
 * Writes a registration as this app's private records are written (private-state.ts): a temporary file of a random name
 * created exclusively beside it (O_EXCL, so neither a file nor a link planted there is written through), 0600, every byte
 * written and flushed through that one descriptor, then renamed over it. Compact JSON, as older apps and the phones read it.
 */
function writeRegistration(path: string, body: string): void {
  writePrivateBytes(path, Buffer.from(body, "utf8"));
}

export function registerBridge(port: number, token = randomBytes(32).toString("hex"), options: { path?: string; registry?: string; legacyPath?: string; stateHold?: StateFolderHold; sampled?(): void; recoverSocket?: string; channel?: { port: number; key: string } } = {}): { token: string; registered: boolean; close(): void } {
  const path = options.path ?? join(options.registry ?? bridgeRegistry(), basename(descriptorPath()));
  // the entry older apps read, beside this app's: by default where this app registers, never for a path a caller chose alone;
  // its path is looked up under its hold (holdLegacyFolder), where a failed lookup skips that entry alone
  const legacyFrom = options.legacyPath !== undefined ? () => options.legacyPath! : options.path || options.registry ? undefined : () => legacyDescriptorPath();
  const unregistered = { token, registered: false, close() {} };
  // a bridges folder the app would refuse is never written: this server runs unregistered, and says why
  const refused = (error: unknown): typeof unregistered => {
    if (!(error instanceof RegistryUnsafe || error instanceof HomeUnsafe || error instanceof ToolMissing)) throw error;
    console.error(`This bridge was not registered: ${error.message}`);
    return unregistered;
  };
  let checked: CheckedRegistry | undefined;
  if (options.path) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  else try { checked = ensureBridgeRegistry(dirname(path)); } catch (error) { return refused(error); }
  // Registration never overwrites a live bridge. Its credential remains reusable.
  const seen = readDescriptor(path);
  if (liveIn(seen)) return unregistered;
  // the legacy state folder held from here until close() removed the entry for older apps (holdLegacyFolder); every
  // step after it is inside the try, whose finally lets go of a hold no entry is kept under. A process killed outright
  // leaves that entry behind (the kernel drops the hold): the next bridge of its socket replaces it, as a stale one
  let legacy: LegacyHold | null = null;
  let legacyKept: LegacyHold | null = null;
  let record!: ReturnType<typeof newOwnerRecord>;
  let body = "";
  try {
    legacy = legacyFrom ? holdLegacyFolder(legacyFrom, options.stateHold) : null;
    const seenOld = legacy?.at() ?? null;
    const besideOlder = legacy !== null && (seenOld === null || migrateLegacyRegistrations(seenOld) === "live");
    options.sampled?.();
    record = newOwnerRecord();
    // every write into the folder (the guard's, the registration's) goes into the very folders checked, still unchanged.
    // Bound by that check, not by a handle: the guard's lock (withOwnerGuard), the registration's temporary file and its
    // rename (writePrivateBytes), and close()'s removal of the registration and its lock each open their path by name
    // again, so a folder swapped in the moment after stillChecked would take them. That window is accepted on one premise,
    // the one the read already makes (remote-host.ts, the comment on the strict read: "above it is trusted, as OpenSSH's
    // own path check stops there"): no other account can change the path above the home folder. The check does not prove that (a folder above it another
    // account may write to, or a Windows profile's parent granting delete-child, would let that account rename the home
    // folder). Within that premise, once the check passed, the home folder, ~/.ovis and the bridges folder are this
    // account's alone, none a link, and no other account may write to or delete in them (POSIX mode, macOS ACLs, the
    // exact owner-only DACL on Windows), so only this account or root could swap one, and either already owns all that
    // this folder protects. Binding each to a folder handle waits for openat and renameat in Bun.
    // Shared parents above the home folder: #6476.
    if (checked) stillChecked(checked);
    const registered = withOwnerGuard(path, () => {
      const now = readDescriptor(path);
      if (now?.id !== seen?.id || now?.text !== seen?.text || liveIn(now)) return false;
      const managed = process.env["OVIS_REMOTE"] === "1";
      body = JSON.stringify({ managed_remote: managed, port, token, pid: process.pid, generation: record.generation, ...(record.birth ? { birth: record.birth } : {}), socket_path: socketPath(), bridge_protocol: BRIDGE_PROTOCOL, bundle_version: REMOTE_BUNDLE_VERSION, ...(!managed && options.recoverSocket ? { recover_socket: options.recoverSocket } : {}), ...(options.channel ? { bridge_key: options.channel.key, channel_port: options.channel.port } : {}) } satisfies BridgeDescriptor);
      if (checked) stillChecked(checked);
      writeRegistration(path, body);
      return true;
    });
    if (!registered) return unregistered;
    if (legacy && !besideOlder && writeLegacyRegistration(legacy, body)) legacyKept = legacy;
  } catch (error) {
    if (error instanceof RegistryUnsafe) return refused(error);
    // a guard that could not be released (OwnerGuardReleaseFailed) fails the start: this process
    // must not keep serving on a guard it may still hold
    if (!(error instanceof OwnerGuardUnavailable)) throw error;
    // fails closed: this server runs unregistered and the descriptor is left as it was
    console.error(`This bridge was not registered (descriptor ${path}): ${error.message}`);
    return unregistered;
  } finally {
    // a hold no entry for older apps needs is let go of at once
    if (!legacyKept) letGo(legacy);
  }
  return {
    token,
    registered: true,
    close() {
      // this bridge's own entries, each named where it is now: the entry for older apps through the folder held (at),
      // or left in place when that folder is no longer the one held
      const kept = legacyKept;
      const entries = [{ shown: path, at: (): string | null => path }, ...(kept ? [{ shown: kept.path, at: () => kept.at() }] : [])];
      for (const { shown, at } of entries) {
        try {
          const first = at();
          if (first === null) throw new Error("the folder older releases used is no longer the one held");
          withOwnerGuard(first, () => {
            let current: Partial<BridgeDescriptor> | null;
            try { current = JSON.parse(readDescriptor(first)?.text ?? "null") as Partial<BridgeDescriptor> | null; }
            catch { return; }
            const now = at();
            if (now !== null && current?.pid === process.pid && current.generation === record.generation) unlinkSync(now);
          });
        } catch (error) {
          console.error(`The bridge descriptor ${shown} may have been left in place: ${error instanceof Error ? error.message : error}`);
        }
      }
      letGo(legacyKept);
      legacyKept = null;
    },
  };
}

/**
 * The address a loopback relay passes connections to for a server bound to `hostname`, or null when
 * it needs none (127.0.0.1 or a wildcard already answers on 127.0.0.1; 127.0.0.2 does not) or gets
 * none: a host name is not relayed, since by the next connection it may resolve to another machine
 * and take the bridge token there. Such a server gets the app's message to set HOST=127.0.0.1.
 */
export function relayTarget(hostname: string): string | null {
  const name = hostname.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1");
  if (name === "127.0.0.1" || name === "0.0.0.0" || name === "::" || isIP(name) === 0) return null;
  return name;
}

/**
 * How far a client may get ahead of a server that is not reading before the relay cuts both off: the
 * largest request body the server reads (a picture at the attachment limit), twice over.
 */
export const RELAY_CLIENT_AHEAD_BYTES = 2 * MAX_IMAGE_BODY_BYTES;
interface Relayed { peer?: Socket<Relayed>; queue: Uint8Array[]; queued: number; closed?: boolean; ending?: boolean }
function send(socket: Socket<Relayed>, chunk: Uint8Array): number {
  if (!socket.data.queue.length) {
    const written = Math.max(socket.write(chunk), 0);
    if (written === chunk.byteLength) return 0;
    chunk = chunk.subarray(written);
  }
  socket.data.queue.push(chunk);
  socket.data.queued += chunk.byteLength;
  return socket.data.queued;
}
function drain(socket: Socket<Relayed>): void {
  while (socket.data.queue.length) {
    const chunk = socket.data.queue[0]!;
    const written = Math.max(socket.write(chunk), 0);
    socket.data.queued -= written;
    if (written < chunk.byteLength) { socket.data.queue[0] = chunk.subarray(written); return; }
    socket.data.queue.shift();
  }
  if (socket.data.ending) socket.end();
  else socket.data.peer?.resume();
}
function endAfterQueue(socket: Socket<Relayed> | undefined): void {
  if (!socket) return;
  socket.data.ending = true;
  if (!socket.data.queue.length) socket.end();
}

/**
 * A port on 127.0.0.1 that passes each connection on to `target:port` (#1960), `target` an IP address (`relayTarget`). An Ovis whose HOST
 * is another address does not answer on the PC's loopback, where the app's SSH tunnel always goes:
 * it registers this port as its bridge instead. The tunnel then never reaches past the PC's loopback,
 * whatever a descriptor says, and a request through it still arrives from that address, not loopback.
 *
 * A client slow to read pauses the server's side, so the server feels it as its own backpressure (its
 * output-stall checks read it) instead of the relay holding it all. The client's side is never paused:
 * a paused socket would not see its client leave. A client more than RELAY_CLIENT_AHEAD_BYTES ahead of
 * a server that is not reading is cut off instead.
 */
export function loopbackRelay(target: string, port: number): { port: number; stop(): void } {
  const listener = Bun.listen<Relayed>({ hostname: "127.0.0.1", port: 0, socket: {
    open(client) {
      client.data = { queue: [], queued: 0 };
      client.pause();
      void Bun.connect<Relayed>({ hostname: target, port, data: { queue: [], queued: 0 }, socket: {
        open(peer) {
          if (client.data.closed) { peer.end(); return; }
          peer.data.peer = client;
          client.data.peer = peer;
          client.resume();
        },
        data(peer, chunk) { if (send(client, chunk)) peer.pause(); },
        drain,
        close() { endAfterQueue(client); },
        error() { endAfterQueue(client); },
      } }).catch(() => client.end());
    },
    data(client, chunk) {
      const peer = client.data.peer;
      if (peer && send(peer, chunk) > RELAY_CLIENT_AHEAD_BYTES) { client.terminate(); peer.terminate(); }
    },
    drain,
    // nothing a departed client sent still matters, and a server that reads nothing would hold the
    // queue forever: its side goes at once (a server's own close still lets the client read the rest)
    close(client) { client.data.closed = true; client.data.peer?.terminate(); },
    error(client) { client.data.closed = true; client.data.peer?.terminate(); },
  } });
  return { port: listener.port, stop: () => listener.stop(true) };
}

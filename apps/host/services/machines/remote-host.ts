/**
 * What setup does on a PC, in that PC's own shell. A Linux or macOS host runs sh; a
 * Windows host runs PowerShell (OpenSSH there defaults to cmd, which cannot even find
 * `sh`). Both keep the same contract: the bridge registry under ~/.config/herdr-web-ui,
 * one runtime directory per bundle version, and a descriptor per herdr socket.
 *
 * Windows differs in three places that are easy to get wrong:
 * - herdr's socket is a marker file plus a named pipe of the same path (herdr/client.ts).
 * - A process started inside the SSH session dies with it. The bridge is created through
 *   WMI (Win32_Process.Create), whose parent is the WMI host, so the bridge survives logout.
 * - An administrator's authorized keys live in %ProgramData%\ssh\administrators_authorized_keys
 *   with a fixed ACL; everyone else's in ~\.ssh\authorized_keys.
 */
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { win32 } from "node:path";
import { REMOTE_BUNDLE_VERSION, type FoundHerdrSession, type SshTarget } from "../../../../packages/protocol/machines.ts";
import { parseFoundHerdrSessions, validHerdrSocket } from "../../herdr-host/herdr-discovery.ts";
import type { BridgeDescriptor } from "./bridge.ts";
import { shellQuote } from "../access/machine-security.ts";
import { bundleFile, type InstallStage } from "./remote-bundle.ts";
import type { SshConnection } from "./ssh.ts";
import { psQuote } from "../../platform/powershell.ts";
import { WAITING_FOR_WINDOWS_LOGIN } from "../../herdr-host/windows-herdr-start.ts";
import { HomeUnsafe, RegistryUnsafe, ToolMissing } from "./machine-setup.ts";

export const REMOTE_PATH = 'export PATH="$HOME/.local/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; ';
export const BUNDLE_DIR = `.local/share/herdr-web-ui/remote-v${REMOTE_BUNDLE_VERSION}`;
/** the Windows runtime directory, under %LOCALAPPDATA%; `$base` in the scripts below */
export const WINDOWS_BUNDLE_BASE = "$env:LOCALAPPDATA\\herdr-web-ui";
export const UNSUPPORTED_HOST = "Only Linux, macOS (x64 or arm64) and Windows (x64) PCs are supported.";
export const HERDR_INSTALL_CMD = "https://herdr.dev/install.cmd";

/** the upload is cut off after this long on the PC, as a dead SSH link may never deliver EOF */
export const INSTALL_UPLOAD_TIMEOUT_S = 25 * 60;
const INSTALL_EXTRACT_TIMEOUT_MS = 10 * 60_000;
const INSTALL_LOCK_MAX_AGE_MINUTES = Math.ceil((INSTALL_UPLOAD_TIMEOUT_S * 1000 + INSTALL_EXTRACT_TIMEOUT_MS) / 60_000) + 5;
/**
 * A lock whose owner is
 * gone, or that outlived the longest possible install (the local SSH timeout is 30 minutes),
 * was left by an install that never reached its trap; it is reclaimed rather than blocking
 * every retry until someone deletes it by hand.
 *
 * Reclaiming happens under `install.lock.reclaim`, a second mkdir mutex, with the owner and
 * age read again inside it: two installers that both judged the lock stale cannot then
 * delete each other's fresh lock. A mutex left by a reclaimer that died is dropped after two
 * minutes, and that run reports "in progress"; the retry takes over.
 * The lock directory exists for an instant before its PID file is written. In that window
 * other installers see it as in progress, and if its creator dies there, only the age check
 * can reclaim it.
 */
export const POSIX_INSTALL_LOCK = `lock="$base/install.lock"; if ! mkdir "$lock" 2>/dev/null; then mkdir "$lock.reclaim" 2>/dev/null || { test -z "$(find "$lock.reclaim" -maxdepth 0 -mmin +2 2>/dev/null)" || rmdir "$lock.reclaim" 2>/dev/null; printf 'Another installation is in progress; retry shortly\\n' >&2; exit 1; }; owner=$(cat "$lock/pid" 2>/dev/null || true); if { test -n "$owner" && ! kill -0 "$owner" 2>/dev/null; } || test -n "$(find "$lock" -maxdepth 0 -mmin +${INSTALL_LOCK_MAX_AGE_MINUTES} 2>/dev/null)"; then rm -rf "$lock"; mkdir "$lock" 2>/dev/null || { rmdir "$lock.reclaim"; printf 'Another installation is in progress; retry shortly\\n' >&2; exit 1; }; printf '%s' "$$" > "$lock/pid"; rmdir "$lock.reclaim"; else rmdir "$lock.reclaim"; printf 'Another installation is in progress; retry shortly\\n' >&2; exit 1; fi; fi; printf '%s' "$$" > "$lock/pid";`;
/** the exit trap's release: only a lock this shell still owns, never a successor's */
export const POSIX_INSTALL_RELEASE = `test "$(cat "$lock/pid" 2>/dev/null)" != "$$" || rm -rf "$lock"`;

/**
 * Windows' mirror of {@link POSIX_INSTALL_LOCK}: the same directory mutex around the upload.
 *
 * The owner cannot be probed the way a POSIX shell's can. The PowerShell that stages the upload
 * exits before the upload runs, so a PID written here would look dead while the install is alive,
 * and every peer would reclaim a lock that is still in use. The lock therefore holds a unique
 * `$owner` attempt beneath this server and target's stable `$reclaim` prefix. This process admits
 * only one live attempt for that prefix, so a matching lock is its stopped predecessor; cleanup
 * still compares the whole unique owner and can never remove a successor's lock. A peer's lock is
 * reclaimed only after the bounded upload and extraction, plus a margin for the other SSH calls.
 *
 * Reclaiming happens under `install.lock.reclaim`, a second mutex, with the owner and age read
 * again inside it: two installers that both judged the lock stale cannot then delete each other's
 * fresh lock. A mutex left by a reclaimer that died is dropped after two minutes, and that run
 * reports "in progress"; the retry takes over. Paths go through `Join-Path` so the scripts also run
 * under `pwsh` off Windows, where the tests exercise them.
 * Expects `$base`, `$reclaim` and `$owner`; sets `$lock`.
 */
export const WINDOWS_INSTALL_LOCK = `$lock = Join-Path $base 'install.lock'; $mutex = "$lock.reclaim"; $created = $false; try { New-Item -ItemType Directory $lock -ErrorAction Stop | Out-Null; $created = $true } catch {}; if (-not $created) { try { New-Item -ItemType Directory $mutex -ErrorAction Stop | Out-Null } catch { $stale = Get-Item -LiteralPath $mutex -ErrorAction SilentlyContinue; if ($stale -and ((Get-Date).ToUniversalTime() - $stale.LastWriteTimeUtc).TotalMinutes -gt 2) { Remove-Item -Recurse -Force $mutex -ErrorAction SilentlyContinue }; throw 'Another installation is in progress; retry shortly' }; try { if (Test-Path -LiteralPath $lock) { $held = ([string](Get-Content -LiteralPath (Join-Path $lock 'owner') -Raw -ErrorAction SilentlyContinue)).Trim(); $age = ((Get-Date).ToUniversalTime() - (Get-Item -LiteralPath $lock).LastWriteTimeUtc).TotalMinutes; if ($held.StartsWith($reclaim + ':') -or ($age -gt ${INSTALL_LOCK_MAX_AGE_MINUTES})) { Remove-Item -Recurse -Force $lock -ErrorAction SilentlyContinue } }; New-Item -ItemType Directory $lock -ErrorAction Stop | Out-Null; $created = $true } catch { throw 'Another installation is in progress; retry shortly' } finally { Remove-Item -Recurse -Force $mutex -ErrorAction SilentlyContinue } }; if (-not $created) { throw 'Another installation is in progress; retry shortly' }; Set-Content -LiteralPath (Join-Path $lock 'owner') -Value $owner -NoNewline -Encoding ascii`;

/** the Windows release: only a lock this server still owns, never a successor's */
export const WINDOWS_INSTALL_RELEASE = `$target = Join-Path $base 'install.lock'; if ((Test-Path -LiteralPath $target) -and (([string](Get-Content -LiteralPath (Join-Path $target 'owner') -Raw -ErrorAction SilentlyContinue)).Trim() -eq $owner)) { Remove-Item -Recurse -Force $target -ErrorAction SilentlyContinue }`;

export interface HostInspection {
  platform: "linux-x64" | "linux-arm64" | "darwin-x64" | "darwin-arm64" | "win32-x64";
  home: string;
  herdrPath: string;
  expectedSocket: string;
  defaultSocket?: string;
  bundleReady: boolean;
  bundleOlder: boolean;
  descriptors: BridgeDescriptor[];
  runtimeDir: string;
  registryDir: string;
  startupResult?: string;
  /** the public host keys the PC's sshd answers with and the login, read over the authenticated session (bridge-pins.ts remoteIdentity) */
  hostKeys?: string[];
  login?: string;
}
export interface StartOptions { session?: string | undefined; herdrPath: string; inspection: HostInspection; headless?: boolean; herdr_socket?: string; start_new_herdr?: boolean }
export function installLockOwner(stateDir: string, target: Pick<SshTarget, "destination" | "port"> = { destination: "" }): string {
  return createHash("sha256").update(`${hostname()}\0${stateDir}\0${target.destination}\0${target.port ?? ""}`).digest("hex");
}

const activeWindowsInstalls = new Set<string>();
const INSTALL_BUSY = "Another installation is in progress; retry shortly";

export async function withWindowsInstallAttempt<T>(reclaim: string, run: (owner: string) => Promise<T>): Promise<T> {
  if (activeWindowsInstalls.has(reclaim)) throw new Error(INSTALL_BUSY);
  activeWindowsInstalls.add(reclaim);
  try { return await run(`${reclaim}:${randomUUID()}`); }
  finally { activeWindowsInstalls.delete(reclaim); }
}

export interface InstallOptions {
  cacheDir?: string;
  owner?: string;
  onProgress?(stage: InstallStage, done: number, total: number | null): void;
}

export interface RemoteHost {
  readonly kind: "posix" | "windows";
  readonly bundleDescription: string;
  readonly logHint: string;
  inspect(ssh: SshConnection, session?: string, socket?: string): Promise<HostInspection>;
  herdrVersion(ssh: SshConnection, herdrPath: string): Promise<string>;
  alive(ssh: SshConnection, pid: number): Promise<boolean>;
  authorizeKey(ssh: SshConnection, keyLine: string): Promise<void>;
  installBundle(ssh: SshConnection, platform: string, signal: AbortSignal, options?: InstallOptions): Promise<void>;
  /** Windows only: herdr's own installer, when the host has none (a bundle carries none there) */
  installHerdr?(ssh: SshConnection): Promise<string>;
  start(ssh: SshConnection, options: StartOptions): Promise<void>;
  /** A cold start needing desktop sign-in or consent after an interactive-launch failure. */
  startupNotice?(ssh: SshConnection, session?: string): Promise<string | null>;
  foundSessions?(ssh: SshConnection, inspection: HostInspection): Promise<{ gone: boolean; sessions: FoundHerdrSession[] } | null>;
  /** a chosen socket checked on the PC by the rule its bridge applies (apps/host/herdr-host/herdr-discovery.ts); null when it cannot be */
  chosenSocketStatus?(ssh: SshConnection, inspection: HostInspection, socket: string): Promise<"usable" | "gone" | "refused" | null>;
  discoverSessions?(ssh: SshConnection, inspection: HostInspection): Promise<FoundHerdrSession[]>;
  descriptors(ssh: SshConnection): Promise<BridgeDescriptor[]>;
  /**
   * The registrations in the folder older releases used (bridge.ts legacyRegistry) for `sockets` alone, each read from the
   * one file its socket names there (legacyName), with no more checks than they had (a file, not a link): read only as the
   * fallback (legacyRegistrations), each marked `legacy`. No other file there is read.
   */
  legacyDescriptors(ssh: SshConnection, sockets: readonly string[]): Promise<BridgeDescriptor[]>;
}

/**
 * The PC's bridge registrations in ~/.ovis/bridges (bridge.ts bridgeRegistry), read under one strict rule, in the same
 * command that reads them. The home folder (its real path; above it is trusted, as OpenSSH's own path check stops there),
 * ~/.ovis, the bridges folder and each registration must be no link, owned by the account or root, and writable by no
 * group or other account. On Linux that mode rule is the whole proof, since a POSIX ACL grants named accounts no more than
 * its mask, the group bits; an NFSv4 mount, whose ACLs follow no mode bits, is refused. On macOS, whose ACLs grant rights
 * whatever the mode, ls -led must answer and its ACL give no one but the owner a right that changes the path (MACOS_ACL;
 * an @ is extended attributes, not rights). A missing ~/.ovis or bridges folder is an empty registry only where the folder
 * above it can be listed and its listing has no such name (ovis_absent); a bridges folder that cannot be listed, a home
 * folder that is itself a link, and anything else that cannot be checked are refused. Each
 * registration is opened once (fd 3) under the resolved path, its open file's device, inode, mode and owner read the way
 * each platform reads an open file (ovis_fdstat), and read from it only while its path names that same file, its body
 * sent as BODY <path> <base64>, 16 KiB at most (one larger, or not a registration, is refused with its path). The first path refused is printed as \`UNSAFE <path>\` (\`HOMEUNSAFE <path>\` for
 * the home folder), and nothing after it is read.
 */
/**
 * Whether a macOS `ls -led` listing (its first line the file's, as ls -l prints it, then one line per ACL entry) shows no
 * right others may use to change the path: exit 0 only then. Every right named must be one macOS knows (man chmod), and an
 * allow entry for anyone but the owner may hold only those that change nothing (reading, listing, searching, executing,
 * and the inheritance flags). An allow entry, inherited or carrying inheritance flags, that gives anyone but the
 * file's owner a right that writes, appends, deletes, adds an entry, or changes attributes, permissions or the owner is
 * refused; a deny entry grants nothing (macOS puts `group:everyone deny delete` on every home folder); a line that is not
 * a well-formed entry, or no listing at all (ls failed), is refused.
 */
/**
 * The type of the file system `p` is on, read from /proc/self/mountinfo: the mount point that is the longest prefix of
 * `p` (the kernel writes a space, tab, newline or backslash in it as \\040, \\011, \\012, \\134, decoded here before
 * comparing), its type the field after the "-". Prints nothing when no mount point matches: the caller refuses then.
 */
export const LINUX_MOUNT_TYPE = "function oct(t) { return substr(t, 1, 1) * 64 + substr(t, 2, 1) * 8 + substr(t, 3, 1) } function dec(s, out) { out = \"\"; while (match(s, /\\\\[0-7][0-7][0-7]/)) { out = out substr(s, 1, RSTART - 1) sprintf(\"%c\", oct(substr(s, RSTART + 1, 3))); s = substr(s, RSTART + 4) } return out s } { t = \"\"; for (i = 7; i <= NF; i++) if ($i == \"-\") { t = $(i + 1); break } m = dec($5); if ((p == m || index(p, (m == \"/\" ? \"/\" : m \"/\")) == 1) && length(m) >= best) { best = length(m); ty = t } } END { print ty }";

export const MACOS_ACL = "NR == 1 { if ($0 !~ /^[-bcdlps][-rwxsStT]{9}[+@]* +[0-9]+ +[^ ]+ /) bad = 1; owner = $3; next } { if ($0 !~ /^ *[0-9]+: (user|group):[^ ]+ (inherited )?(allow|deny) [a-z_,]+$/) { bad = 1; next } who = $2; kind = ($3 == \"inherited\") ? $4 : $3; n = split($NF, rights, \",\"); for (i = 1; i <= n; i++) { r = rights[i]; harmless = r ~ /^(read|readattr|readextattr|readsecurity|list|search|execute|file_inherit|directory_inherit|limit_inherit|only_inherit)$/; known = harmless || r ~ /^(write|append|delete|delete_child|writeattr|writeextattr|writesecurity|chown|add_file|add_subdirectory)$/; if (!known || (kind == \"allow\" && who != \"user:\" owner && !harmless)) bad = 1 } } END { exit (NR >= 1 && !bad) ? 0 : 1 }";

/**
 * The checks both the registry read and the bridge's start make, as shell functions: a path's own stat line (no link
 * followed) and an open file's, the macOS ACL and Linux mount check, the strict rule (ovis_ok: the account's or root's,
 * no group or other write, nothing granted through an ACL), a confirmed absence, and the home folder (ovis_home_ok: not a
 * link, and itself held to the rule). One copy: whatever writes into ~/.ovis/bridges checks it as the read does. Each
 * user sets ovis_os (uname -s, or the platform the inspection read) before calling them.
 */
const POSIX_CHECKS = `ovis_uid=$(id -u); ovis_stop=
ovis_pathstat() { if test "$ovis_os" = Darwin; then stat -f '%d:%i %Lp %u' "$1" 2>/dev/null; else stat -c '%d:%i %a %u' "$1" 2>/dev/null; fi; }
ovis_fdstat() { if test "$ovis_os" = Darwin; then stat -f '%d:%i %Lp %u' <&3 2>/dev/null; else stat -L -c '%d:%i %a %u' /dev/fd/3 2>/dev/null; fi; }
ovis_acl() { if test "$ovis_os" = Darwin; then ovis_l=$(ls -led "$1" 2>/dev/null) || return 1; printf '%s\n' "$ovis_l" | awk '${MACOS_ACL}'; return $?; fi; ovis_t=$(awk -v p="$1" '${LINUX_MOUNT_TYPE}' /proc/self/mountinfo 2>/dev/null); test -n "$ovis_t" && test "$ovis_t" != nfs4; }
ovis_ok() { set -- $1 "$2"; test $# = 4 || return 1; case "$1" in [0-9]*:[0-9]*) ;; *) return 1;; esac; case "$1$2$3" in *[!0-9:]*) return 1;; esac; test "$3" = "$ovis_uid" || test "$3" = 0 || return 1; case "$2" in *[2367][0-7]|*[2367]) return 1;; esac; ovis_acl "$4"; }
ovis_absent() { ovis_l=$(ls -A "$1" 2>/dev/null) || return 1; ! printf '%s\n' "$ovis_l" | grep -qxF "$2"; }
ovis_unsafe() { printf 'UNSAFE %s\n' "$1"; ovis_stop=1; }
ovis_home_ok() { ovis_home=$(cd -P "$HOME" 2>/dev/null && pwd -P); if test -L "\${HOME%/}" || test -z "$ovis_home"; then ovis_unsafe "$HOME"; return 1; fi; ovis_s=$(ovis_pathstat "$ovis_home"); ovis_ids=\${ovis_s%% *}; ovis_ok "$ovis_s" "$ovis_home" && return 0; printf 'HOMEUNSAFE %s\n' "$ovis_home"; ovis_stop=1; return 1; }`;

export const POSIX_REGISTRATIONS = `${POSIX_CHECKS}
ovis_os=$(uname -s)
ovis_read() { ovis_b=$(ovis_fdstat); ovis_a=$(ovis_pathstat "$1"); test -n "$ovis_a" && test "$(printf '%s' "$ovis_a" | cut -d ' ' -f 1)" = "$(printf '%s' "$ovis_b" | cut -d ' ' -f 1)" || return 1; ovis_ok "$ovis_b" "$1" || return 1; printf 'BODY %s %s\n' "$1" "$(head -c 16385 <&3 | base64 | tr -d '\n')"; }
if ovis_home_ok; then ovis_p=$ovis_home; for ovis_c in .ovis bridges; do ovis_q="$ovis_p/$ovis_c"; if test -L "$ovis_q"; then ovis_unsafe "$ovis_q"; break; fi; if ! test -e "$ovis_q"; then ovis_absent "$ovis_p" "$ovis_c" || ovis_unsafe "$ovis_q"; ovis_stop=1; break; fi; if ! test -d "$ovis_q" || ! ovis_ok "$(ovis_pathstat "$ovis_q")" "$ovis_q"; then ovis_unsafe "$ovis_q"; break; fi; ovis_p=$ovis_q; done
  if test -z "$ovis_stop" && ! ls -A "$ovis_p" >/dev/null 2>&1; then ovis_unsafe "$ovis_p"; fi
  if test -z "$ovis_stop"; then for ovis_f in "$ovis_p/"*.json; do test -e "$ovis_f" || test -L "$ovis_f" || continue; if test -L "$ovis_f" || ! test -f "$ovis_f"; then ovis_unsafe "$ovis_f"; break; fi; ovis_read "$ovis_f" 3<"$ovis_f" || { ovis_unsafe "$ovis_f"; break; }; done; fi
fi`;

/**
 * `NOTOOL <command>` for each of `commands` this shell cannot find: only commands the check's verdict rests on, without
 * which it prints a false HOMEUNSAFE or UNSAFE (it cannot read a folder's owner, mode, mount, ACL or listing, or make a
 * missing one). When id, stat or awk is among them, its refusal is told as those missing (refuseUnsafe), not as a folder
 * others could change (#7044). Any other command a script runs is never named, so a refusal it cannot explain still names
 * the path to fix. It decides nothing itself.
 */
const posixTools = (commands: string): string => `for ovis_x in ${commands}; do command -v "$ovis_x" >/dev/null 2>&1 || printf 'NOTOOL %s\\n' "$ovis_x"; done`;

/**
 * The registrations read as this app sends it, naming a command its check rests on that the PC lacks (uname picks a Mac's
 * stat and ACL reads; ls lists a folder before it is taken for missing or empty). The phones carry POSIX_REGISTRATIONS
 * alone.
 */
const POSIX_READ = `${POSIX_REGISTRATIONS}\n${posixTools("id stat awk ls uname")}`;

/**
 * Before the bridge's start opens its log or the bridge writes anything: the home folder, ~/.ovis and the bridges folder
 * held to the same rule as the read (POSIX_CHECKS), only a missing folder made (0700, the umask of 077), never a link or a
 * folder another account could change. Prints the refusal as the read does, and nothing more, when one fails.
 */
const POSIX_BRIDGES_READY = (platform: string): string => `${POSIX_CHECKS}
${posixTools(platform.startsWith("darwin") ? "id stat awk ls mkdir" : "id stat awk mkdir")}
ovis_os=${platform.startsWith("darwin") ? "Darwin" : "Linux"}
if ovis_home_ok; then ovis_p=$ovis_home; for ovis_c in .ovis bridges; do ovis_q="$ovis_p/$ovis_c"; if test -L "$ovis_q"; then ovis_unsafe "$ovis_q"; break; fi; test -e "$ovis_q" || mkdir "$ovis_q" 2>/dev/null; ovis_s=$(ovis_pathstat "$ovis_q"); if test -L "$ovis_q" || ! test -d "$ovis_q" || ! ovis_ok "$ovis_s" "$ovis_q"; then ovis_unsafe "$ovis_q"; break; fi; ovis_ids="$ovis_ids \${ovis_s%% *}"; ovis_p=$ovis_q; done; fi
test -z "$ovis_stop"`;

/**
 * The same walk for the bridge's own writer (bridge.ts ensureBridgeRegistry), run on that PC before it creates or writes
 * anything in ~/.ovis/bridges: POSIX_BRIDGES_READY under a umask of 077, then, once every folder passed, the device and
 * inode it checked of each, home folder first, as `READY <home> <.ovis> <bridges>`, so each write can be bound to them.
 */
export const posixBridgesChecked = (platform: string): string => `umask 077
${POSIX_BRIDGES_READY(platform)} && printf 'READY %s\\n' "$ovis_ids"`;

/**
 * The writer's walk on Windows (bridge.ts ensureBridgeRegistry), by the read's own checks (WINDOWS_CHECKS): the profile
 * folder, then ~\\.ovis (made where missing) held to the rule for them, no other SID's right that changes them; then the
 * bridges folder, made where missing, refused when it is a link or not owned by this account, SYSTEM or Administrators,
 * given exactly the owner-only DACL (`ownerOnly`, bridge.ts) and held to the exact rule. READY once all passed.
 */
export const windowsBridgesChecked = (ownerOnly: string): string => `${WINDOWS_CHECKS}
function Set-OvisAcl($o,$a){if($ovisX){$ovisX::SetAccessControl($o,$a)}else{$o.SetAccessControl($a)}}
$ovisP=$env:USERPROFILE
foreach($c in @('','.ovis','bridges')){if($c){$ovisP=Join-Path $ovisP $c;if(-not(Test-Path -LiteralPath $ovisP)){New-Item -ItemType Directory -Path $ovisP | Out-Null}};if($c -eq 'bridges'){$i=Get-Item -LiteralPath $ovisP -Force;if((($i.Attributes -band 1040) -ne 16) -or ($ovisO -notcontains (Get-OvisAcl $i).GetOwner($ovisT).Value)){Write-Output "UNSAFE $ovisP";return};$env:OVIS_BRIDGES=$ovisP;if((& ([ScriptBlock]::Create(${psQuote(ownerOnly)}))) -ne 'owner-only'){Write-Output "UNSAFE $ovisP";return}};if((Get-OvisState $ovisP ($c -eq 'bridges')) -ne 'ok'){Write-Output "UNSAFE $ovisP";return}}
Write-Output 'READY'`;

/** The file a socket's registration has in the folder older releases used, as bridge.ts legacyDescriptorPath names it. */
export const legacyName = (socket: string): string => `${createHash("sha256").update(socket).digest("hex")}.json`;

/** the old folder's registrations of these sockets alone, with today's checks (a file, not a link), for the fallback alone */
export const posixLegacy = (sockets: readonly string[]): string =>
  `for n in ${sockets.map(legacyName).join(" ")}; do f="$HOME/.config/herdr-web-ui/bridges/$n"; test -f "$f" && test ! -L "$f" || continue; printf 'BODY %s %s\\n' "$f" "$(head -c 16385 "$f" | base64 | tr -d '\\n')"; done`;

const DISCOVERY_OUTPUT_BYTES = 256 * 1024;

/** the host keys and login an inspection printed (`hostkey <type> <key>`, `login <name>`) */
function identityLines(lines: string[]): Pick<HostInspection, "hostKeys" | "login"> {
  const login = lines.find((line) => line.startsWith("login "))?.slice(6).trim();
  return { hostKeys: lines.filter((line) => line.startsWith("hostkey ")).map((line) => line.slice(8).trim()), ...(login ? { login } : {}) };
}

/** the commands every verdict of POSIX_CHECKS is read through: a folder's owner and mode, the account, the mount or ACL */
const VERDICT_COMMANDS = ["id", "stat", "awk"];

/**
 * Throws the refusal a check printed (POSIX_CHECKS, or the Windows ones): a home folder others may change, or another path;
 * told as every command it could not find instead (posixTools) when id, stat or awk is among them, as it could not judge
 * the path then. Any other command missing leaves the path's own refusal.
 */
export function refuseUnsafe(lines: string[]): void {
  const home = lines.find((line) => line.startsWith("HOMEUNSAFE "))?.slice(11).trim();
  const unsafe = lines.find((line) => line.startsWith("UNSAFE "))?.slice(7).trim();
  const missing = lines.filter((line) => line.startsWith("NOTOOL ")).map((line) => line.slice(7).trim());
  if ((home || unsafe) && missing.some((command) => VERDICT_COMMANDS.includes(command))) throw new ToolMissing(missing);
  if (home) throw new HomeUnsafe(home);
  if (unsafe) throw new RegistryUnsafe(unsafe);
}

/** the most a registration's body may be (its JSON); one past it is dropped, never parsed */
const REGISTRATION_BYTES = 16 * 1024;

/**
 * The registrations a registry read sent (BODY <path> <base64>), or the refusal it printed: a home folder others may change
 * (HomeUnsafe), or a path that is a link, another account's or writable by one (RegistryUnsafe). Bodies only ever come
 * base64-encoded, so no line of one can pass for a status line.
 */
function parseDescriptors(lines: string[]): BridgeDescriptor[] {
  refuseUnsafe(lines);
  // one there that is too big or not a registration is refused with its path: an older one must never stand in for it.
  // A registration in the strict folder never passes for one of the old folder's.
  return bodies(lines).map(({ path, descriptor }) => {
    // and one that names no slot (no socket_path) would shadow nothing while passing for a registration
    if (!descriptor || typeof descriptor.socket_path !== "string" || descriptor.socket_path === "") throw new RegistryUnsafe(path);
    delete descriptor.legacy;
    return descriptor;
  });
}
/** The registrations of the old folder (legacyDescriptors), each marked as read from there; one that does not parse is left out, as before. */
function parseLegacy(lines: string[]): BridgeDescriptor[] {
  return bodies(lines).flatMap(({ descriptor }) => descriptor ? [{ ...descriptor, legacy: true as const }] : []);
}
/** The one registration a read of the old folder for one socket sent: undefined for none there, null for one that does not parse. */
export const legacyEntry = (lines: string[]): BridgeDescriptor | null | undefined => bodies(lines)[0]?.descriptor;
/** Each `BODY <path> <base64>` line: the registration it carries, or null for one too big or not a JSON object. */
function bodies(lines: string[]): { path: string; descriptor: BridgeDescriptor | null }[] {
  return lines.flatMap((line) => {
    if (!line.startsWith("BODY ")) return [];
    // the base64 is the last field, empty for an empty file: the space before it stays
    const rest = line.slice(5).replace(/\r$/, ""), at = rest.lastIndexOf(" ");
    const path = at < 0 ? "" : rest.slice(0, at);
    const bytes = Buffer.from(at < 0 ? rest : rest.slice(at + 1), "base64");
    if (bytes.byteLength > REGISTRATION_BYTES) return [{ path, descriptor: null }];
    try {
      const descriptor: unknown = JSON.parse(bytes.toString("utf8"));
      return [{ path, descriptor: descriptor && typeof descriptor === "object" && !Array.isArray(descriptor) ? descriptor as BridgeDescriptor : null }];
    } catch { return [{ path, descriptor: null }]; }
  });
}

/** sha256 asset upload, both-sides verification, extraction, atomic activation: shared by both hosts. */
async function fetchBundle(platform: string, signal: AbortSignal, options: InstallOptions) {
  const report = options.onProgress ?? (() => {});
  const asset = await bundleFile(platform, signal, { cacheDir: options.cacheDir, onProgress: (done, total) => report("download", done, total) });
  report("upload", 0, asset.size);
  return { asset, input: { path: asset.path, onProgress: (done: number) => report("upload", done, asset.size), onUploaded: () => report("install", 0, null) } };
}

export const posixHost: RemoteHost = {
  kind: "posix",
  bundleDescription: "Private web bridge bundle (the Ovis server and its PTY host; no build tools needed)",
  logHint: "~/.ovis/bridges/bridge.log",
  async inspect(ssh, session, socket) {
    const inspection = await ssh.run(REMOTE_PATH + `printf '%s\\n' "$(uname -s)" "$(uname -m)" "$(cd -P "$HOME" && pwd -P)" "\${XDG_CONFIG_HOME:-$HOME/.config}" "$(command -v herdr || true)"; test -x "$HOME/${BUNDLE_DIR}/ovis-server" && printf 'bundle-ready\\n' || true; for d in "$HOME/.local/share/herdr-web-ui/remote-v"*; do if test -x "$d/ovis-server" || test -x "$d/bin/bun"; then printf 'bundle-older\\n'; break; fi; done; for k in /etc/ssh/ssh_host_*_key.pub; do test -r "$k" && printf 'hostkey %s\\n' "$(cut -d ' ' -f 1-2 "$k")"; done; printf 'login %s\\n' "$(id -un)"; ${POSIX_READ}`);
    const [os, arch, home, xdgConfig, herdrPath, ...lines] = inspection.split("\n");
    if (!["Linux", "Darwin"].includes(os ?? "") || !["x86_64", "aarch64", "arm64"].includes(arch ?? "")) throw new Error(UNSUPPORTED_HOST);
    if (!home?.startsWith("/")) throw new Error("The SSH account's home directory ($HOME) could not be read on this PC");
    // the same XDG_CONFIG_HOME rule remote-entry.ts and herdr itself follow
    const herdrConfig = `${xdgConfig?.startsWith("/") ? xdgConfig : `${home}/.config`}/herdr`;
    if (socket !== undefined && !validHerdrSocket(socket)) throw new Error("Invalid herdr socket path");
    const sessionSocket = session ? `${herdrConfig}/sessions/${session}/herdr.sock` : `${herdrConfig}/herdr.sock`;
    const spelled = (nominal: string) => ssh.run(`socket=${shellQuote(nominal)}; if test -d "\${socket%/*}"; then cd -P "\${socket%/*}" && printf '%s/herdr.sock' "$PWD"; else printf '%s' "$socket"; fi`);
    const expectedSocket = await spelled(socket ?? sessionSocket);
    const defaultSocket = socket === undefined ? expectedSocket : await spelled(sessionSocket);
    return {
      platform: `${os === "Darwin" ? "darwin" : "linux"}-${arch === "x86_64" ? "x64" : "arm64"}`,
      home, herdrPath: herdrPath ?? "", expectedSocket, defaultSocket,
      bundleReady: lines.includes("bundle-ready"), bundleOlder: lines.includes("bundle-older"),
      descriptors: parseDescriptors(lines), ...identityLines(lines),
      runtimeDir: `${home}/${BUNDLE_DIR}`, registryDir: `${home}/.ovis/bridges`,
    };
  },
  herdrVersion: (ssh, herdrPath) => ssh.run(`${shellQuote(herdrPath)} --version`),
  alive: async (ssh, pid) => await ssh.run(`kill -0 ${pid} 2>/dev/null && printf live || true`) === "live",
  async authorizeKey(ssh, keyLine) {
    await ssh.run(`set -eu; umask 077; mkdir -p "$HOME/.ssh"; touch "$HOME/.ssh/authorized_keys"; key=${shellQuote(keyLine)}; grep -qxF "$key" "$HOME/.ssh/authorized_keys" || printf '\\n%s\\n' "$key" >> "$HOME/.ssh/authorized_keys"; chmod 600 "$HOME/.ssh/authorized_keys"`);
  },
  async installBundle(ssh, platform, signal, options = {}) {
    const { asset, input } = await fetchBundle(platform, signal, options);
    // Verify on BOTH hosts, extract into staging and atomically rename. No user-wide
    // Bun/herdr installation is changed; the complete runtime lives in this dir.
    await ssh.run(`set -eu; umask 077; base="$HOME/.local/share/herdr-web-ui"; mkdir -p "$base"; ${POSIX_INSTALL_LOCK} tmp=$(mktemp -d "$base/install.XXXXXX"); trap 'rm -rf "$tmp"; ${POSIX_INSTALL_RELEASE}' EXIT HUP INT TERM; if command -v timeout >/dev/null; then timeout ${INSTALL_UPLOAD_TIMEOUT_S} cat > "$tmp/bundle.tgz"; else cat > "$tmp/bundle.tgz"; fi; if command -v sha256sum >/dev/null; then actual=$(sha256sum "$tmp/bundle.tgz" | cut -d ' ' -f 1); else actual=$(shasum -a 256 "$tmp/bundle.tgz" | cut -d ' ' -f 1); fi; test "$actual" = ${shellQuote(asset.sha256)}; mkdir "$tmp/runtime"; tar xzf "$tmp/bundle.tgz" -C "$tmp/runtime"; test -x "$tmp/runtime/ovis-server"; h="$tmp/runtime/bin/ovis-pty-sidecar"; test -x "$h"; { "$h" 2>&1 >/dev/null || true; } | grep -q "^pty-sidecar: usage:"; test -x "$tmp/runtime/bin/herdr"; "$tmp/runtime/ovis-server" remote --help >/dev/null; "$tmp/runtime/bin/herdr" --version; "$h" 1 1 /bin/sh -c : </dev/null >/dev/null; release="$HOME/${BUNDLE_DIR}-${asset.sha256.slice(0, 16)}"; if test ! -d "$release"; then mv "$tmp/runtime" "$release"; fi; ln -s "$release" "$tmp/current"; if test -d "$HOME/${BUNDLE_DIR}" && test ! -L "$HOME/${BUNDLE_DIR}"; then mv "$HOME/${BUNDLE_DIR}" "$HOME/${BUNDLE_DIR}-legacy-$(date +%s)"; fi; BUN_BE_BUN=1 "$release/ovis-server" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$tmp/current" "$HOME/${BUNDLE_DIR}"`, input, 30 * 60_000);
  },
  async start(ssh, { session, herdrPath, inspection, herdr_socket, start_new_herdr }) {
    const remoteHerdr = shellQuote(herdrPath || `${inspection.home}/${BUNDLE_DIR}/bin/herdr`);
    if (herdr_socket !== undefined && !validHerdrSocket(herdr_socket)) throw new Error("Invalid herdr socket path");
    inspection.startupResult = `${inspection.registryDir}/startup-${randomUUID()}.result`;
    // the bridge and what it writes keep 077; the herdr it starts, and so every terminal, gets the account's own (remote-entry.ts)
    refuseUnsafe((await ssh.run(REMOTE_PATH + `ovis_umask=$(umask); umask 077; ${POSIX_BRIDGES_READY(inspection.platform)} || exit 0; HERDR_REMOTE_UMASK=$ovis_umask HERDR_REMOTE_SESSION=${shellQuote(session ?? "")} HERDR_REMOTE_SOCKET=${shellQuote(herdr_socket ?? "")} HERDR_REMOTE_START_NEW=${shellQuote(start_new_herdr ? "1" : "")} HERDR_REMOTE_RESULT=${shellQuote(inspection.startupResult)} OVIS_HERDR_BIN=${remoteHerdr} nohup "$HOME/${BUNDLE_DIR}/ovis-server" remote </dev/null >>"$ovis_p/bridge.log" 2>&1 &`)).split("\n"));
  },
  async foundSessions(ssh, inspection) {
    if (!inspection.startupResult) return null;
    const path = shellQuote(inspection.startupResult);
    const text = await ssh.run(`if test -f ${path}; then head -c 1048576 ${path}; rm -f ${path}; fi`);
    if (!text) return null;
    const result: unknown = JSON.parse(text);
    if (typeof result !== "object" || result === null || !("code" in result) || (result.code !== "herdr_sessions_found" && result.code !== "herdr_session_gone") || !("sessions" in result)) throw new Error("The PC returned an invalid startup result");
    const gone = result.code === "herdr_session_gone";
    return { gone, sessions: gone && Array.isArray(result.sessions) && result.sessions.length === 0 ? [] : parseFoundHerdrSessions(result.sessions, inspection.home) };
  },
  async discoverSessions(ssh, inspection) {
    const server = shellQuote(inspection.runtimeDir + "/ovis-server");
    // at most 256 sessions of a few hundred bytes each: an answer past the cap is stopped and refused, never parsed
    const text = await ssh.run(`if test -x ${server}; then ${server} remote --discover; else printf '[]'; fi`, undefined, undefined, DISCOVERY_OUTPUT_BYTES);
    const sessions: unknown = JSON.parse(text);
    return Array.isArray(sessions) && sessions.length === 0 ? [] : parseFoundHerdrSessions(sessions, inspection.home);
  },
  async chosenSocketStatus(ssh, inspection, socket) {
    // the installed bundle holds the rule; an older or missing one cannot say
    if (!inspection.bundleReady || !validHerdrSocket(socket)) return null;
    const status = (await ssh.run(REMOTE_PATH + `"$HOME/${BUNDLE_DIR}/ovis-server" remote --socket-status ${shellQuote(socket)} 2>/dev/null || true`)).trim();
    return status === "usable" || status === "gone" || status === "refused" ? status : null;
  },
  async descriptors(ssh) {
    return parseDescriptors((await ssh.run(POSIX_READ)).split("\n"));
  },
  async legacyDescriptors(ssh, sockets) {
    return sockets.length ? parseLegacy((await ssh.run(posixLegacy(sockets))).split("\n")) : [];
  },
};

export { psQuote };
/** A cmd.exe `set "NAME=value"` cannot hold a quote; nothing legitimate here has one. */
function cmdValue(value: string): string {
  if (/["\r\n\0%!]/.test(value)) throw new Error("Invalid characters for a remote path");
  return value;
}

/**
 * A bridge's log and launcher on Windows, one pair per herdr session. cmd holds the file it
 * redirects into, so a second bridge sent to the same log never starts: "The process cannot
 * access the file because it is being used by another process" (live-verified).
 */
export function windowsBridgeFiles(session?: string): { log: string; launcher: string; status: string } {
  const suffix = session ? `-${session}` : "";
  return { log: `bridge${suffix}.log`, launcher: `start-bridge${suffix}.cmd`, status: `bridge${suffix}.startup` };
}

const WINDOWS_BUNDLE = `${WINDOWS_BUNDLE_BASE}\\remote-v${REMOTE_BUNDLE_VERSION}`;
// Windows PowerShell's .NET file APIs can reject the migration junction as an untrusted mount point.
/** the bridges' folder on Windows (bridge.ts bridgeRegistry), a PowerShell string: where a bridge registers, logs and reports */
export const WINDOWS_BRIDGES = "$env:USERPROFILE\\.ovis\\bridges";
/** the folder older releases register bridges in on Windows (bridge.ts legacyRegistry), read only as the fallback */
export const WINDOWS_REGISTRY = `$(
  $registryRoot = "$env:USERPROFILE\\.config\\herdr-web-ui"
  $registryItem = Get-Item -LiteralPath $registryRoot -Force -ErrorAction SilentlyContinue
  if ($registryItem.LinkType -eq 'Junction') { $registryRoot = @($registryItem.Target)[0] }
  Join-Path $registryRoot 'bridges'
)`;
// the registrations in ~/.ovis/bridges on Windows (bridge.ts creates it with a DACL of this account, SYSTEM and
// Administrators alone), under one strict rule. The profile folder, ~\.ovis and the bridges folder must each be a folder,
// and they and each registration no link (reparse point), and pass Test-OvisOwnerOnly: owned by this account, SYSTEM or Administrators. The
// profile folder and ~\.ovis may hold no allow entry giving any other SID a right that changes them (0x500D0156: write
// data, append, extended attributes, delete child, attributes, delete, permissions, owner, generic all and write); a
// read-only one passes, as Windows gives every profile folder one, to an AppContainer capability, with traverse and
// synchronize alone. The bridges folder and each registration hold tokens, so there ($x) no other SID may have any allow
// entry at all, explicit or inherited: exactly the DACL the bridge sets (bridge.ts ensureBridgeRegistry). SIDs, so any
// system language. A missing ~\.ovis or bridges folder is an empty registry
// only when Get-Item says so (ItemNotFoundException) below a folder that passed; any other error reading an item, its ACL
// or the folder's list refuses that path. Each registration is opened once, without delete sharing so it cannot be
// swapped while open, its ACL checked and its bytes read through that handle, 16 KiB at most, sent as BODY <path> <base64>. The
// script stays short: it goes on cmd.exe's command line (8191 characters) when that is the account's shell.
// Every ACL is read (and the writer's set) through .NET alone (Get-OvisAcl, Set-OvisAcl: FileSystemAclExtensions where it
// exists, PowerShell 7; the object's own method in Windows PowerShell 5.1), never Get-Acl: Windows PowerShell started with
// PowerShell 7's modules first on PSModulePath (from a pwsh session) cannot load Get-Acl's module, and that check would refuse.
const WINDOWS_CHECKS = `$ovisMe=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;$ovisO=@($ovisMe,'S-1-5-18','S-1-5-32-544')
$ovisT=[Security.Principal.SecurityIdentifier];$ovisX='IO.FileSystemAclExtensions'-as[type]
function Get-OvisAcl($o){if($ovisX){$ovisX::GetAccessControl($o)}else{$o.GetAccessControl()}}
function Test-OvisOwnerOnly($a,$x){if($ovisO -notcontains $a.GetOwner($ovisT).Value){return $false};foreach($r in $a.GetAccessRules($true,$true,$ovisT)){if($r.AccessControlType -eq 'Allow' -and $ovisO -notcontains $r.IdentityReference.Value -and ($x -or ([int64]$r.FileSystemRights -band 0x500D0156))){return $false}};$true}
function Get-OvisState($p,$x){try{$i=Get-Item -LiteralPath $p -Force -ea Stop}catch [Management.Automation.ItemNotFoundException]{return 'absent'}catch{return 'unsafe'};try{if(($i.Attributes -band 1040) -ne 16){return 'unsafe'};if(Test-OvisOwnerOnly (Get-OvisAcl $i) $x){'ok'}else{'unsafe'}}catch{'unsafe'}}`;

const WINDOWS_DESCRIPTORS = `${WINDOWS_CHECKS}
$ovisP=$env:USERPROFILE;$ovisDir=$null
foreach($c in @('','.ovis','bridges')){if($c){$ovisP=Join-Path $ovisP $c};$s=Get-OvisState $ovisP ($c -eq 'bridges');if($s -eq 'absent' -and $c){break};if($s -ne 'ok'){"UNSAFE $ovisP";break};if($c -eq 'bridges'){$ovisDir=$ovisP}}
if($ovisDir){try{$fl=@(Get-ChildItem -LiteralPath $ovisDir -Filter *.json -Force -ea Stop)}catch{$fl=@();"UNSAFE $ovisDir"};foreach($f in $fl){$b=$null;$fs=$null;try{if(-not($f.Attributes -band [IO.FileAttributes]::ReparsePoint)){$fs=[IO.File]::Open($f.FullName,'Open','Read','Read');if(Test-OvisOwnerOnly (Get-OvisAcl $fs) 1){$n=[Math]::Min($fs.Length,16385);$b=New-Object byte[] $n;[void]$fs.Read($b,0,$n)}}}catch{$b=$null}finally{if($fs){$fs.Dispose()}};if($null -eq $b){"UNSAFE $($f.FullName)";break};'BODY '+$f.FullName+' '+[Convert]::ToBase64String($b)}};''`;

/**
 * The old folder's registrations of these sockets alone (legacyName), with today's checks, for the fallback alone: regular
 * files only (no reparse point), each read through one handle, 16 KiB and a byte at most, so the app tells one too big
 * without the PC reading all of it.
 */
export const windowsLegacy = (sockets: readonly string[]): string => `if (Test-Path -LiteralPath "${WINDOWS_REGISTRY}") { $ovisR = "${WINDOWS_REGISTRY}"; @(${sockets.map((socket) => `'${legacyName(socket)}'`).join(", ")}) | ForEach-Object { Get-Item -LiteralPath (Join-Path $ovisR $_) -Force -ErrorAction SilentlyContinue } | Where-Object { -not $_.PSIsContainer -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } | ForEach-Object { $fs = $null; try { $fs = [IO.File]::OpenRead($_.FullName); $n = [Math]::Min($fs.Length, 16385); $b = New-Object byte[] $n; [void]$fs.Read($b, 0, $n); Write-Output ('BODY ' + $_.FullName + ' ' + [Convert]::ToBase64String($b)) } catch {} finally { if ($fs) { $fs.Dispose() } } } }; Write-Output ''`;

/**
 * The registrations read from the folder older releases used, for the herdr sockets this connect is for (`targets`): the
 * fallback path, which promises no more and no less than before this app's own folder. Decided per target socket: one whose
 * bridge slot has advertised the protected channel (`pinned`), or that the strict folder (`strict`) already has an entry
 * for, takes nothing from the old folder, and the old folder is not read at all when no target is left. Only entries for
 * the targets left are kept, each marked `legacy`, so every later check looks for it in that folder and bridgeTransport
 * knows where it came from.
 */
export async function legacyRegistrations(ssh: SshConnection, host: Pick<RemoteHost, "legacyDescriptors">, strict: readonly BridgeDescriptor[], targets: readonly string[], pinned: (socket: string) => boolean): Promise<BridgeDescriptor[]> {
  const known = new Set(strict.map((descriptor) => descriptor.socket_path));
  const open = new Set(targets.filter((socket) => !known.has(socket) && !pinned(socket)));
  if (open.size === 0) return [];
  return (await host.legacyDescriptors(ssh, [...open])).filter((descriptor) => open.has(descriptor.socket_path));
}

/** Only a failure before the Windows profile answers can be the wrong shell. */
class WindowsProbeFailed extends Error {}

export const windowsHost: RemoteHost & Required<Pick<RemoteHost, "startupNotice">> = {
  kind: "windows",
  bundleDescription: "Private web bridge bundle (the Ovis server only: herdr owns every terminal on Windows)",
  logHint: "%USERPROFILE%\\.ovis\\bridges\\bridge.log (bridge-<session>.log for a named session)",
  async inspect(ssh, session) {
    // Keep the profile and registry reads separate: together their encoded command fills a Mac's
    // 8 KiB SSH control socket buffer before the mux client can pass its file descriptors.
    const inspection = await ssh.runPowerShell([
      "$ErrorActionPreference = 'Continue'",
      // herdr's installer keeps a stable alias here (PATH's herdr.exe is one versioned release,
      // which the next update replaces); a fresh sshd session may not have the PATH it added yet
      "$herdr = \"$env:LOCALAPPDATA\\Programs\\Herdr\\bin\\herdr.exe\"",
      "if (-not (Test-Path $herdr)) { $herdr = (Get-Command herdr.exe -ErrorAction SilentlyContinue).Source }",
      "Write-Output 'Windows'; Write-Output $env:PROCESSOR_ARCHITECTURE; Write-Output $env:USERPROFILE; Write-Output $env:APPDATA; if ($env:XDG_CONFIG_HOME) { Write-Output $env:XDG_CONFIG_HOME } else { Write-Output '' }; Write-Output $env:LOCALAPPDATA; Write-Output \"$herdr\"",
      `if (Test-Path "${WINDOWS_BUNDLE}\\ovis-server.exe") { Write-Output 'bundle-ready' }`,
      `if (Get-ChildItem "${WINDOWS_BUNDLE_BASE}" -Directory -Filter 'remote-v*' -ErrorAction SilentlyContinue | Where-Object { (Test-Path "$($_.FullName)\\ovis-server.exe") -or (Test-Path "$($_.FullName)\\bin\\bun.exe") }) { Write-Output 'bundle-older' }`,
      "Get-ChildItem -LiteralPath \"$env:ProgramData\\ssh\" -Filter 'ssh_host_*_key.pub' -ErrorAction SilentlyContinue | ForEach-Object { $key = ((Get-Content -LiteralPath $_.FullName -Raw).Trim() -split '\\s+'); Write-Output ('hostkey ' + $key[0] + ' ' + $key[1]) }",
      "Write-Output ('login ' + $env:USERDOMAIN + '\\' + $env:USERNAME)",
    ].join("\n")).catch((cause: unknown) => {
      throw new WindowsProbeFailed(cause instanceof Error ? cause.message : String(cause), { cause });
    });
    const [os, arch, home, appData, xdgConfigHome, localAppData, herdrPath, ...lines] = inspection.split("\n");
    if (os !== "Windows" || arch !== "AMD64") throw new Error(UNSUPPORTED_HOST);
    const drive = /^[A-Za-z]:[\\/]/;
    if (xdgConfigHome && !drive.test(xdgConfigHome)) throw new Error("The SSH account's XDG_CONFIG_HOME could not be read on this PC");
    if (!home || !drive.test(home) || !localAppData || !drive.test(localAppData)) throw new Error("The SSH account's profile directory (%USERPROFILE%) could not be read on this PC");
    const herdrConfig = xdgConfigHome || appData;
    if (!herdrConfig || !drive.test(herdrConfig)) throw new Error("The SSH account's herdr configuration directory could not be read on this PC");
    const herdrDir = win32.join(herdrConfig, "herdr");
    return {
      platform: "win32-x64", home, herdrPath: herdrPath ?? "",
      // the marker file's own path: the bridge's realpath of it is the same string (live-verified)
      expectedSocket: session ? win32.join(herdrDir, "sessions", session, "herdr.sock") : win32.join(herdrDir, "herdr.sock"),
      bundleReady: lines.includes("bundle-ready"), bundleOlder: lines.includes("bundle-older"),
      descriptors: await windowsHost.descriptors(ssh), ...identityLines(lines),
      runtimeDir: `${localAppData}\\herdr-web-ui\\remote-v${REMOTE_BUNDLE_VERSION}`, registryDir: `${home}\\.ovis\\bridges`,
    };
  },
  herdrVersion: (ssh, herdrPath) => ssh.runPowerShell(`& ${psQuote(herdrPath)} --version`),
  alive: async (ssh, pid) => (await ssh.runPowerShell(`if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { Write-Output 'live' }`)).trim() === "live",
  async authorizeKey(ssh, keyLine) {
    await ssh.runPowerShell([
      "$ErrorActionPreference = 'Stop'",
      `$key = ${psQuote(keyLine)}`,
      "$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
      // sshd reads an administrator's keys from one shared file with a fixed ACL; SIDs, since the group's name is localized
      "if ($admin) { $file = \"$env:ProgramData\\ssh\\administrators_authorized_keys\" } else { New-Item -ItemType Directory -Force \"$env:USERPROFILE\\.ssh\" | Out-Null; $file = \"$env:USERPROFILE\\.ssh\\authorized_keys\" }",
      "if (-not (Test-Path $file)) { New-Item -ItemType File $file | Out-Null }",
      // a last line without its newline would take the key onto itself (Add-Content only ends what it adds)
      "if (@(Get-Content $file) -notcontains $key) { $raw = [IO.File]::ReadAllText($file); if ($raw.Length -gt 0 -and -not $raw.EndsWith(\"`n\")) { Add-Content -Path $file -Value '' -Encoding ascii }; Add-Content -Path $file -Value $key -Encoding ascii }",
      // sshd refuses the file while anyone but Administrators and SYSTEM may write it: a grant
      // to Users, Authenticated Users or Everyone that the file already had goes too
      "if ($admin) { icacls $file /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' /remove:g '*S-1-5-32-545' '*S-1-5-11' '*S-1-1-0' | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'Could not set the permissions of administrators_authorized_keys' } }",
    ].join("\n"));
  },
  async installBundle(ssh, platform, signal, options = {}) {
    const { asset, input } = await fetchBundle(platform, signal, options);
    const release = `${WINDOWS_BUNDLE}-${asset.sha256.slice(0, 16)}`;
    const base = (await ssh.runPowerShell(`Write-Output "${WINDOWS_BUNDLE_BASE}"`)).trim();
    if (!/^[A-Za-z]:\\/.test(base)) throw new Error("%LOCALAPPDATA% could not be read on this PC");
    const reclaim = options.owner ?? installLockOwner("", ssh.target);
    await withWindowsInstallAttempt(reclaim, async (owner) => {
      // the same shape as the POSIX install: verify here and there, stage, then swap the
      // `remote-vN` junction (no privilege needed, unlike a symlink). The upload is its own
      // step (sftp, see SshConnection.upload), so the lock is taken around it by hand.
      const stage = `${base}\\install.${process.pid}`;
      await ssh.runPowerShell([
        "$ErrorActionPreference = 'Stop'",
        `New-Item -ItemType Directory -Force ${psQuote(base)} | Out-Null`,
        `$base = ${psQuote(base)}`,
        `$reclaim = ${psQuote(reclaim)}`,
        `$owner = ${psQuote(owner)}`,
        WINDOWS_INSTALL_LOCK,
        `New-Item -ItemType Directory -Force ${psQuote(stage)} | Out-Null`,
      ].join("\n"));
      const archive = `${stage}\\bundle.tgz`;
      const cleanup = () => ssh.runPowerShell(`Remove-Item -Recurse -Force ${psQuote(stage)} -ErrorAction SilentlyContinue; $base = ${psQuote(base)}; $owner = ${psQuote(owner)}; ${WINDOWS_INSTALL_RELEASE}`).catch(() => {});
      try {
        // sftp says nothing about how far it is: the file's size on the PC does
        const upload = ssh.upload(input.path, archive, INSTALL_UPLOAD_TIMEOUT_S * 1000);
        let settled = false;
        void upload.finally(() => { settled = true; });
        while (!settled) {
          await Promise.race([upload.catch(() => {}), Bun.sleep(2000)]);
          if (settled) break;
          const size = Number((await ssh.runPowerShell(`(Get-Item ${psQuote(archive)} -ErrorAction SilentlyContinue).Length`).catch(() => "")).trim());
          if (Number.isFinite(size) && size > 0) input.onProgress?.(size);
        }
        await upload;
        input.onProgress?.(asset.size);
        input.onUploaded?.();
      } catch (error) { await cleanup(); throw error; }
      await ssh.runPowerShell([
        "$ErrorActionPreference = 'Stop'",
        `$base = ${psQuote(base)}`,
        `$owner = ${psQuote(owner)}`,
        `$tmp = ${psQuote(stage)}`,
        "try {",
        `  if ((Get-FileHash -Algorithm SHA256 "$tmp\\bundle.tgz").Hash.ToLower() -ne '${asset.sha256}') { throw 'Remote bundle checksum mismatch' }`,
        "  New-Item -ItemType Directory \"$tmp\\runtime\" | Out-Null",
        // Git's GNU tar on PATH interprets a drive-letter archive as a remote host.
        "  & \"$env:SystemRoot\\System32\\tar.exe\" -xzf \"$tmp\\bundle.tgz\" -C \"$tmp\\runtime\"; if ($LASTEXITCODE -ne 0) { throw 'Bundle extraction failed' }",
        "  & \"$tmp\\runtime\\ovis-server.exe\" remote --help | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'The bundled Ovis server does not run on this PC' }",
        `  $release = "${release}"`,
        "  if (-not (Test-Path $release)) { Move-Item \"$tmp\\runtime\" $release }",
        `  $current = "${WINDOWS_BUNDLE}"`,
        "  if (Test-Path $current) { if ((Get-Item $current).Attributes -band [IO.FileAttributes]::ReparsePoint) { [IO.Directory]::Delete($current) } else { Move-Item $current \"$current-legacy-$([DateTimeOffset]::UtcNow.ToUnixTimeSeconds())\" } }",
        "  New-Item -ItemType Junction -Path $current -Target $release | Out-Null",
        `} finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue; ${WINDOWS_INSTALL_RELEASE} }`,
      ].join("\n"), undefined, INSTALL_EXTRACT_TIMEOUT_MS);
    });
  },
  async installHerdr(ssh) {
    // herdr's stable installer (the one its docs give for endpoint-security-blocked PowerShell)
    await ssh.runPowerShell([
      "$ErrorActionPreference = 'Stop'",
      "$tmp = Join-Path $env:TEMP \"herdr-install-$PID\"; New-Item -ItemType Directory -Force $tmp | Out-Null",
      `curl.exe -fsSLo "$tmp\\install.cmd" ${HERDR_INSTALL_CMD}; if ($LASTEXITCODE -ne 0) { throw 'Could not download the herdr installer' }`,
      "& cmd.exe /d /c \"$tmp\\install.cmd\"; if ($LASTEXITCODE -ne 0) { throw 'The herdr installer failed' }",
      "Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue",
    ].join("\n"), undefined, 10 * 60_000);
    const herdr = (await ssh.runPowerShell("Write-Output \"$env:LOCALAPPDATA\\Programs\\Herdr\\bin\\herdr.exe\"")).trim();
    if (!/^[A-Za-z]:\\/.test(herdr)) throw new Error("herdr's installer left no herdr.exe behind");
    return herdr;
  },
  async start(ssh, { session, herdrPath, inspection, headless }) {
    if (!herdrPath) throw new Error("herdr is not installed on this PC");
    const files = windowsBridgeFiles(session);
    // a launcher script: cmd can set the environment and redirect the log without any
    // quoting the WMI command line would have to survive
    const launcher = [
      "@echo off",
      // the paths below are UTF-8: a profile such as C:\Users\홍길동 is lost in an ANSI batch file
      "chcp 65001 >nul",
      `set "HERDR_REMOTE_SESSION=${cmdValue(session ?? "")}"`,
      `set "OVIS_WINDOWS_HEADLESS_START=${headless ? "1" : ""}"`,
      `set "OVIS_HERDR_BIN=${cmdValue(herdrPath)}"`,
      `cd /d "${cmdValue(inspection.home)}" || exit /b 1`,
      // the log beside this launcher (%~dp0, the folder it was started in): the bridges' folder (~\\.ovis\\bridges), never
      // the legacy path, whose migration junction cmd.exe refuses to traverse when an SSH session started it
      `"${cmdValue(`${inspection.runtimeDir}\\ovis-server.exe`)}" remote >> "%~dp0${cmdValue(files.log)}" 2>&1`,
    ];
    refuseUnsafe((await ssh.runPowerShell([
      "$ErrorActionPreference = 'Stop'",
      // the profile folder, ~\\.ovis and the bridges folder held to the read's rule (WINDOWS_CHECKS) before anything is written
      // there: a missing one made (a new bridges folder has no entry of its own, so removing inheritance and granting the three
      // leaves exactly the owner-only DACL), one that fails refused (#6427)
      WINDOWS_CHECKS,
      `$ovisP=$env:USERPROFILE;foreach($c in @('','.ovis','bridges')){if($c){$ovisP=Join-Path $ovisP $c};$st=Get-OvisState $ovisP ($c -eq 'bridges');if($st -eq 'absent' -and $c){New-Item -ItemType Directory -Path $ovisP | Out-Null;if($c -eq 'bridges'){icacls $ovisP /inheritance:r /grant:r "*$($ovisMe):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null};$st=Get-OvisState $ovisP ($c -eq 'bridges')};if($st -ne 'ok'){Write-Output "UNSAFE $ovisP";return}}`,
      "$dir = $ovisP",
      // one literal per line: WriteAllLines ends each with the CRLF cmd expects
      `[IO.File]::WriteAllLines("$dir\\${files.launcher}", [string[]]@(${launcher.map(psQuote).join(", ")}), (New-Object Text.UTF8Encoding $false))`,
      // the previous attempt's startup status must not answer for this one: the new bridge
      // clears it only once it has loaded, after the manager's first status read
      `Remove-Item -LiteralPath "$dir\\${files.status}" -Force -ErrorAction SilentlyContinue`,
      // not Start-Process: that child belongs to the SSH session's job and dies with it
      // Keep the resolved path out of cmd's command line: even quoted %NAME% would expand.
      `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${psQuote(`cmd.exe /d /c ".\\${files.launcher}"`)}; CurrentDirectory = $dir }`,
      "if ($r.ReturnValue -ne 0) { throw \"Could not start the bridge (Win32_Process.Create returned $($r.ReturnValue))\" }",
    ].join("\n"))).split("\n"));
  },
  async startupNotice(ssh, session) {
    const suffix = session ? `-${session}` : "";
    const name = psQuote(`bridge${suffix}.startup`);
    const result = await ssh.runPowerShell(`$status = Join-Path "${WINDOWS_BRIDGES}" ${name}; if (Test-Path -LiteralPath $status) { [IO.File]::ReadAllText($status) }`);
    const status = result.trim();
    if (status === "waiting_login") return WAITING_FOR_WINDOWS_LOGIN;
    if (status.startsWith("interactive_failed: ")) return status.slice("interactive_failed: ".length);
    return null;
  },
  async descriptors(ssh) {
    return parseDescriptors((await ssh.runPowerShell(WINDOWS_DESCRIPTORS)).split("\n"));
  },
  async legacyDescriptors(ssh, sockets) {
    return sockets.length ? parseLegacy((await ssh.runPowerShell(windowsLegacy(sockets))).split("\n")) : [];
  },
};

/**
 * Try sh first. If neither shell answers, keep the original connection error (a refused
 * connection, a wrong key). PowerShell's missing-sh diagnostic already identifies the login
 * shell by its error ID, even when its localized message wasn't UTF-8.
 */
export async function detectHost(ssh: SshConnection, session?: string, socket?: string): Promise<{ host: RemoteHost; inspection: HostInspection }> {
  let posixError: unknown;
  // a permission refusal on either kind of PC (its home folder, or a registry path) is that PC's answer, its path the one
  // to fix: final, never hidden behind the other shell's answer or error; so is a command a POSIX PC's check lacks
  try { return { host: posixHost, inspection: await posixHost.inspect(ssh, session, socket) }; }
  catch (error) {
    if (error instanceof RegistryUnsafe || error instanceof HomeUnsafe || error instanceof ToolMissing) throw error;
    posixError = error;
  }
  try { return { host: windowsHost, inspection: await windowsHost.inspect(ssh, session) }; }
  catch (error) {
    if (!(error instanceof WindowsProbeFailed)) throw error;
    if (posixError instanceof Error && /FullyQualifiedErrorId\s*:\s*CommandNotFoundException\b/.test(posixError.message)) throw error;
    throw posixError instanceof Error ? posixError : new Error(String(posixError));
  }
}

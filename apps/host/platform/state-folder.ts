import { accessSync, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { type HeldFolder, type HeldInFolder, holdFolderForLife, holdInFolder, OwnerGuardBusy, OwnerGuardMoved, OwnerGuardUnavailable } from "./owner-guard.ts";

/** on Windows, the file whose lock says which server serves herdr-core from a state folder */
const STATE_OWNER = "herdr-core.own";

/** A directory of its own at `dir`: not a link, a Windows junction, or anything else that is no directory. */
export function realStateDirectory(dir: string): boolean {
  return lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;
}

/** The state folder is not this server's to use: nothing may be written there. */
export class StateFolderRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StateFolderRefusal";
  }
}

/**
 * Refuses a `.` or `..` segment in `path`, the value of `setting`, rather than resolve it (as releaseIn in
 * update-state.ts refuses one): on POSIX a lookup follows a link before the `..` after it, where a `join` drops both
 * first, so the lease and the files written would be in two folders, and a trailing `/.` names the folder a link points
 * to. A symlinked ancestor without one stays allowed.
 */
export function refuseDotSegments(path: string, setting: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32" || !path.split("/").some((segment) => segment === "." || segment === "..")) return;
  throw new StateFolderRefusal(`${setting} ${path} has a "." or ".." in it, which names one folder to a lock and another to the files written there: set it without them`);
}

/**
 * With no OVIS_STATE_DIR, XDG_CONFIG_HOME names the state folder: its dot segments are refused (refuseDotSegments)
 * before defaultStateDir's join drops them. An XDG_CONFIG_HOME an OVIS_STATE_DIR leaves unused is not looked at.
 */
export function refuseStateSettings(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform): void {
  if (!env["OVIS_STATE_DIR"]) refuseDotSegments(env["XDG_CONFIG_HOME"] ?? "", "XDG_CONFIG_HOME", platform);
}

/**
 * The state folder's entry as every check and writer names it, its dot segments refused (refuseDotSegments). On POSIX a
 * trailing slash makes a path to a link name the folder it points to, so it is checked, held and written as written
 * without one. Nothing else of the spelling is changed.
 */
export function stateFolderEntry(given: string, platform: NodeJS.Platform = process.platform): string {
  refuseDotSegments(given, "the state directory", platform);
  return platform === "win32" ? given : given.replace(/\/+$/, "") || (given === "" ? "" : "/");
}

/**
 * A real directory (createServer's check: a link, a Windows junction, or anything else that is no directory of its own
 * is refused) that this account owns. Windows has no owner uid to check: the folder is in the user's own profile.
 */
export function refuseStateFolderEntry(stateDir: string, platform: NodeJS.Platform = process.platform): void {
  const entry = lstatSync(stateDir, { throwIfNoEntry: false });
  if (entry?.isSymbolicLink()) throw new StateFolderRefusal(`the state directory is a link: ${stateDir}. Set OVIS_STATE_DIR to a real folder of your own instead`);
  if (entry === undefined || !realStateDirectory(stateDir)) throw new StateFolderRefusal(`Not a real state directory: ${stateDir}. Set OVIS_STATE_DIR to a real folder of your own instead`);
  if (platform !== "win32" && entry.uid !== process.geteuid?.()) throw new StateFolderRefusal(`the state directory is not owned by this user: ${stateDir}. Run Ovis as the account that owns it, or set OVIS_STATE_DIR to a folder of your own`);
}

/**
 * The folder `name` in `parent`, a state folder this server checked: made 0700 where absent, one level at a time, and
 * checked as the state folder is (refuseStateFolderEntry), so nothing is made or written through a link planted there.
 */
export function stateSubfolder(parent: string, name: string, platform: NodeJS.Platform = process.platform): string {
  // one plain name: a separator or a dot segment would name a folder elsewhere, and `:` a drive or a file's stream on Windows
  if (name === "" || name === "." || name === ".." || /[\\/:]/.test(name)) throw new StateFolderRefusal(`${JSON.stringify(name)} is not a folder name this server makes in ${parent}`);
  const dir = join(parent, name);
  if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) mkdirSync(dir, { mode: 0o700 });
  refuseStateFolderEntry(dir, platform);
  return dir;
}

const busy = (held: string, error: unknown): unknown =>
  error instanceof OwnerGuardBusy ? new StateFolderRefusal(`Another Ovis owns this state directory: ${held} is held. Quit that Ovis first, or give this one its own OVIS_STATE_DIR`) : error;

/**
 * The lock one server serving herdr-core from a state folder holds for its life: a kernel lock (owner-guard.ts), which a
 * killed holder lets go of, and which another spelling of the folder reaches as the same one: on the folder itself on
 * POSIX, so a start that is refused afterwards leaves nothing in it, and on a file in it on Windows (LockFileEx), where
 * a folder cannot be locked: there the folder is pinned first (holdOnWindows).
 */
export function holdStateFolder(stateDir: string, platform: NodeJS.Platform = process.platform): StateFolderHold {
  if (platform === "win32") return holdOnWindows(stateDir, "exclusive");
  let folder: HeldFolder;
  try { folder = holdFolderForLife(stateDir); }
  catch (error) { throw busy(stateDir, error); }
  try { refuseUnlessHeld(stateDir, folder); }
  catch (error) { folder(); throw error; }
  return folder;
}

/** A hold on a state folder (holdStateFolder), called to let go of it: on POSIX the folder it holds (HeldFolder). */
export type StateFolderHold = (() => void) & Partial<HeldFolder> & Partial<Pick<HeldInFolder, "heldAt">>;

/**
 * Refuses unless the folder a POSIX hold opened is this account's and is the one at `stateDir` at the time of this
 * check: the path and the lock name the same folder then. A folder put in its place before the check (a link, another
 * real folder, another account's) is refused.
 */
function refuseUnlessHeld(stateDir: string, held: Pick<HeldFolder, "dev" | "ino" | "uid">): void {
  if (held.uid !== process.geteuid?.()) throw new StateFolderRefusal(`the state directory is not owned by this user: ${stateDir}. Run Ovis as the account that owns it, or set OVIS_STATE_DIR to a folder of your own`);
  const now = lstatSync(stateDir, { throwIfNoEntry: false });
  if (now?.isDirectory() !== true || now.dev !== held.dev || now.ino !== held.ino) {
    throw new StateFolderRefusal(`the state directory was moved or replaced while Ovis started (${stateDir}). Start Ovis again, and keep other programs from moving that folder`);
  }
}

/**
 * Only while the state folder is still the one held. On Linux open its entries through the descriptor itself,
 * so a move during the operation cannot redirect it. Keep the original spelling for other processes.
 */
export function heldStateFolderPath(stateDir: string, held: StateFolderHold, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") {
    if (held.heldAt?.(stateDir) !== true) throw new StateFolderRefusal(`the state directory was moved or replaced while Ovis started (${stateDir}). Start Ovis again, and keep other programs from moving that folder or the folders above it`);
    return stateDir;
  }
  if (held.dev === undefined || held.ino === undefined || held.uid === undefined) throw new StateFolderRefusal(`the state directory ${stateDir} has no hold of this server's to check it against`);
  refuseUnlessHeld(stateDir, { dev: held.dev, ino: held.ino, uid: held.uid });
  return platform === "linux" && held.fd !== undefined ? `/proc/self/fd/${held.fd}` : stateDir;
}

/**
 * A hold on `stateDir` on Windows (holdInFolder): the folder pinned (never a junction, and not to be renamed or replaced
 * by one while held), then its lock file STATE_OWNER opened or made through the folder's own handle and locked,
 * `exclusive` for herdr-core and `shared` for a server serving herdr, so the two keep each other out and servers
 * serving herdr share it.
 */
function holdOnWindows(stateDir: string, kind: "shared" | "exclusive"): HeldInFolder {
  const held = join(stateDir, STATE_OWNER);
  try { return holdInFolder(stateDir, STATE_OWNER, kind); }
  catch (error) {
    // a junction put in the folder's place since it was checked is refused as one
    refuseStateFolderEntry(stateDir, "win32");
    if (error instanceof OwnerGuardMoved) throw new StateFolderRefusal(`the state directory was moved or replaced while Ovis started (${stateDir}). Start Ovis again, and keep other programs from moving that folder or the folders above it`);
    throw busy(held, error);
  }
}

/**
 * What every server checks of its state folder, named by stateFolderEntry, before its first write there (telemetry.json
 * first of all), whichever runtime it serves: the folder, made only when there is none, is a real directory of this
 * account's. The server then holds a shared lease on it for its life, so herdr-core's hold and any other server's lease
 * keep each other out for as long as either runs, whichever started first, while servers serving herdr share it: on the
 * folder itself on POSIX, on its lock file in the pinned folder on Windows (holdOnWindows). A server serving herdr-core
 * already holds the folder (startRuntime): `heldHere` takes no second hold. Returns the lease's release.
 */
export function claimStateFolder(stateDir: string, { heldHere }: { heldHere: StateFolderHold | false }, platform: NodeJS.Platform = process.platform): StateFolderHold {
  // a folder this server holds already is not made again where it was moved away from: the check below refuses that
  if (heldHere === false && lstatSync(stateDir, { throwIfNoEntry: false }) === undefined) mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  if (lstatSync(stateDir, { throwIfNoEntry: false }) === undefined) throw new StateFolderRefusal(`the state directory changed while it was checked: ${stateDir} is no longer there. Start Ovis again, and keep other programs from moving that folder`);
  refuseStateFolderEntry(stateDir, platform);
  if (heldHere !== false) {
    heldStateFolderPath(stateDir, heldHere, platform);
    return () => {};
  }
  if (platform === "win32") return holdOnWindows(stateDir, "shared");
  let lease: HeldFolder;
  try { lease = holdFolderForLife(stateDir, "shared"); }
  catch (error) { throw busy(stateDir, error); }
  try { refuseUnlessHeld(stateDir, lease); }
  catch (error) { lease(); throw error; }
  return lease;
}

/**
 * The check of a folder named outright before the first write there, whoever writes (a parent that starts a server,
 * createServer, a machine bridge's parent): the server's own check (claimStateFolder) with its lease let go of at once.
 * A folder of this account's it may not read cannot be opened to try the lease: it is made the owner's alone first, on
 * that very folder (repairOwnMode), as the server's start makes it (startRuntime), and tried again. A lease it still
 * cannot try is no lease found. Throws a StateFolderRefusal that says what to change.
 */
export function checkStateFolder(stateDir: string, platform: NodeJS.Platform = process.platform): void {
  try { claimStateFolder(stateDir, { heldHere: false }, platform)(); }
  catch (error) {
    // claimStateFolder checked the folder is this account's own before it tried the lease
    if (!(error instanceof OwnerGuardUnavailable) || platform === "win32" || readable(stateDir) || !repairOwnMode(stateDir, platform)) throw unverified(error);
    try { claimStateFolder(stateDir, { heldHere: false }, platform)(); }
    catch (again) { throw unverified(again); }
  }
}

/** a lease that could not even be tried (claimStateFolder turns one held into a StateFolderRefusal already), as a refusal */
const unverified = (error: unknown): unknown => error instanceof OwnerGuardUnavailable
  ? new StateFolderRefusal(`whether another Ovis holds the state directory could not be checked (${error.message}). Check that the folder is yours and readable, or set OVIS_STATE_DIR to a folder of your own`)
  : error;

/**
 * What a process that starts a server checks of the app state folder before its first write there (the launch plan the
 * Rust launcher runs, the TypeScript supervisor), on `given` as defaultStateDir names it, before anything resolves it:
 * the settings and the spelling serve() refuses (refuseStateSettings, stateFolderEntry), then checkStateFolder. A parent
 * holds no lease for its life, as the server it starts may hold the folder for herdr-core. Returns why the folder
 * cannot be used, said as the server says it, or null.
 */
export function stateFolderRefusal(given: string, env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform): string | null {
  try {
    refuseStateSettings(env, platform);
    checkStateFolder(stateFolderEntry(given, platform), platform);
  } catch (error) {
    if (error instanceof StateFolderRefusal) return `Ovis cannot start: ${error.message}.`;
    throw error;
  }
  return null;
}

const readable = (dir: string): boolean => {
  try { accessSync(dir, constants.R_OK); return true; } catch { return false; }
};

/**
 * Makes an owner's folder it may not read readable, so its hold can open it, as main's start did: on Linux on that very
 * folder (repairOwnMode: an O_PATH handle, never through a link), elsewhere by path. Done before the hold, as a folder
 * that cannot be opened cannot be locked, so a start that another Ovis's hold then refuses leaves such a folder 0700.
 */
export function repairForHold(stateDir: string, platform: NodeJS.Platform): void {
  if (platform === "linux") repairOwnMode(stateDir, platform);
  else if (platform !== "win32") chmodSync(stateDir, 0o700);
}

/** Linux's O_PATH: a handle that names a file or folder without opening it for reading */
const O_PATH = 0o10000000;

/**
 * Makes the folder at `stateDir` its owner's alone (0700) on that folder itself, never on anything put in its place
 * after it was checked: on Linux through a handle that names the folder without reading it (O_PATH, never following a
 * link), checked to be a folder of this account's, and changed by its /proc entry. Elsewhere (macOS has no such handle
 * on a folder it may not read), or when it cannot, nothing is changed and the start is refused. Returns whether it was.
 */
function repairOwnMode(stateDir: string, platform: NodeJS.Platform): boolean {
  if (platform !== "linux") return false;
  let fd: number;
  try { fd = openSync(stateDir, O_PATH | constants.O_DIRECTORY | constants.O_NOFOLLOW); } catch { return false; }
  try {
    const seen = fstatSync(fd);
    if (!seen.isDirectory() || seen.uid !== process.geteuid?.()) return false;
    chmodSync(`/proc/self/fd/${fd}`, 0o700);
    return true;
  } catch { return false; }
  finally { closeSync(fd); }
}

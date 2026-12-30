import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

type SupervisorRelease = { readonly root: string; readonly port: number; readonly directory: string };

export function defaultStateDir(env: Record<string, string | undefined> = process.env, supervisor?: SupervisorRelease): string {
  const { legacy, next } = stateDirNames(env);
  const override = env["OVIS_STATE_DIR"];
  if (override) return override === legacy && movedHere(legacy, next) ? next : override;
  if (supervisor) {
    const directory = resolve(supervisor.directory);
    const stateDir = resolve(directory, "../../..");
    if (basename(directory).startsWith("release-") && dirname(directory) === updateStateDir(supervisor.root, supervisor.port, stateDir)) {
      // Bun runs a script from its real path, so a release reached through a symlinked $HOME or
      // ~/.config is found under the real one here, where the launcher and the source checkout's
      // supervisor name it through the link. The launcher's name is kept: a launcher from before
      // this fix takes only a release recorded under its own (#2029).
      return [next, legacy].find((dir) => sameDir(dir, stateDir)) ?? stateDir;
    }
  }
  return currentStateDir(legacy, next);
}

/**
 * The two are compared by real path, since one may be spelled through a symlink and the other not
 * (#2029). Only an absolute path with no `.` or `..` segment qualifies: the real path of
 * `<stateDir>/link/../release-x` drops the `..` first, where a process started there follows the
 * link first and runs somewhere else. The name returned is the one to check and run, so both reach
 * the directory that was compared.
 */
export function releaseIn(stateDir: string, directory: string): string | null {
  if (!isAbsolute(directory) || resolve(directory) !== directory) return null;
  try {
    const release = realpathSync(directory);
    return basename(release).startsWith("release-") && dirname(release) === realpathSync(stateDir) ? join(stateDir, basename(release)) : null;
  } catch { return null; }
}

/**
 * Whether `legacy` is the link the move of the state dir to its Ovis name left in its place (0.4.x-0.5.16's
 * moveLegacyStateDir wrote `symlinkSync(next, legacy)`). A launcher from before the rename still hands that link on as
 * OVIS_STATE_DIR, where every check of the state folder refuses a link (#5776); the folder it stands for is the one used
 * with no OVIS_STATE_DIR. Only that very link stands for `next`: one of this account's whose target is `next` as written,
 * where `next` is a real directory of this account's that no one else may write to (as the recovery socket wants it).
 * Any other link is kept as named, for those checks to refuse.
 */
function movedHere(legacy: string, next: string): boolean {
  if (process.platform === "win32") return false;
  const own = process.geteuid?.();
  const link = lstatSync(legacy, { throwIfNoEntry: false });
  if (link?.isSymbolicLink() !== true || link.uid !== own || readlinkSync(legacy) !== next) return false;
  const folder = lstatSync(next, { throwIfNoEntry: false });
  return folder?.isDirectory() === true && folder.uid === own && (folder.mode & 0o022) === 0;
}

export function stateDirNames(env: Record<string, string | undefined>): { legacy: string; next: string } {
  const config = env["XDG_CONFIG_HOME"] || join(homedir(), ".config");
  return { legacy: join(config, "herdr-web-ui"), next: join(config, "ovis") };
}

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
};

const BRIDGE_REGISTRY = "bridges";
const MERGE_COPIES = ["devices.json", "preferences.json", "muted-panes.json", "preferences-id.json", "state-merge.json", "state-merge-devices-incomplete.json"];
const MERGE_BACKUPS = "state-merge-backups";
/** The merge's record, which it keeps in both dirs. */
const MERGE_RECORD = "state-merge.json";
/** What else a start writes into the dir it does not use (createServer: mergeAccountState, the account move, mergeTailnetNodes). */
const MERGE_SHARED = ["account-pending.json", "account-move.json", "account-move-abort.json", "tailnet-nodes.json"];

const sameFile = (left: string, right: string): boolean => {
  try { return readFileSync(left).equals(readFileSync(right)); } catch { return false; }
};

/**
 * Once both dirs hold the merge's record, its files under the old name are copies whatever they say: a copied device is
 * marked `imported`, and the dir in use changes on its own until the next merge, so the two are seldom the same bytes. A
 * server that uses a dir always leaves more there than these.
 */
const isCopy = (legacy: string, next: string, entry: string, merged: boolean): boolean =>
  entry === BRIDGE_REGISTRY || entry === MERGE_BACKUPS
  || (merged ? [...MERGE_COPIES, ...MERGE_SHARED].some((name) => entry === name || entry.startsWith(`${name}.`) && entry.endsWith(".tmp")) || entry === "account-move.json.lock"
    : MERGE_COPIES.includes(entry) && sameFile(join(legacy, entry), join(next, entry)));

function legacyContents(legacy: string, next: string): "state" | "registry" | null {
  try {
    if (!isDir(legacy)) return null;
    const entries = readdirSync(legacy);
    if (entries.length === 0 || isDir(next) && realpathSync(legacy) === realpathSync(next)) return null;
    const merged = [legacy, next].every((dir) => existsSync(join(dir, MERGE_RECORD)));
    return entries.every((entry) => isCopy(legacy, next, entry, merged)) ? "registry" : "state";
  } catch (error) {
    if (["ENOENT", "EACCES", "EPERM", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

function holdsOwnState(legacy: string, next: string): boolean {
  return legacyContents(legacy, next) === "state";
}

/**
 * An install whose state never moved (the move refused or failed, or a checkout from before 0.4.14 that
 * was never started since) keeps using it: the move itself is gone. The old dir wins while it holds state of its own: the bridge registry
 * and what a merge wrote there are not, or an install would leave its state, its relay identity with it, at a restart.
 */
export function currentStateDir(legacy: string, next: string): string {
  return holdsOwnState(legacy, next) ? legacy : next;
}

export const sameDir = (left: string, right: string): boolean => {
  if (resolve(left) === resolve(right)) return true;
  try { return realpathSync(left) === realpathSync(right); } catch { return false; }
};

export function updateStateDir(root: string, port: number, stateDir = defaultStateDir()): string {
  return join(resolve(stateDir), "updates",
    createHash("sha256").update(`${resolve(root)}:${port}`).digest("hex").slice(0, 16));
}

/**
 * Whether a directory is a release this updater installed: `<state>/updates/<16 hex>/release-*`
 * (updateStateDir, and `release-` from the updater's install). Such a release is a detached checkout of
 * a tag, never a source checkout, so the branch guard's "switch to main" would send the user the
 * wrong way.
 */
export function isReleaseFolder(directory: string): boolean {
  const resolved = resolve(directory);
  const parent = dirname(resolved);
  return basename(resolved).startsWith("release-") && /^[0-9a-f]{16}$/.test(basename(parent)) && basename(dirname(parent)) === "updates";
}

/** A supervisor exits with this after an install: "start the supervisor of the release now active"
 * (EX_TEMPFAIL, never a crash code). */
export const HANDOVER_EXIT = 75;

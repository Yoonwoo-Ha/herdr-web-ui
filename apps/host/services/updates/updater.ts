import { spawn } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CHECKOUT_CHANGED_REASON, latestTag, noInstalledNotes, readUpdateChannel, tagVersion, type UpdateChannel, noUpdateNotes, unmanagedUpdateStatus, type InstalledNotes, type UpdateCommand, type UpdateNotes, type UpdateStatus } from "../../../../packages/protocol/update.ts";
import { BUN_GONE, bunRefusalText, readBunRefusal } from "../../../../packages/protocol/bun-requirement.ts";
import { hcUpdateFirst, readHcRefusal } from "../../../../packages/protocol/hc-version.ts";
import { bunRefusal } from "../../platform/bun-update.ts";
import { ShownFailure, stoppedAt } from "../../platform/shown-failure.ts";
import { compareVersions, releaseNotes, releaseSummaries, SUMMARIES_FILE } from "./release-notes.ts";
import { isReleaseFolder, releaseIn, sameDir } from "../../platform/update-state.ts";
import { builtVersion, packageVersion, releaseVersion } from "../../platform/build-version.ts";

export interface Release {
  directory: string; revision: string; source_revision: string;
  previous_version?: string | null; installed_at?: string;
}
/** A release's files are read whole: one larger than this is not notes (the bound `runCommand` puts on what Git prints). */
export const NOTES_FILE_LIMIT = 2_000_000;

/**
 * A release's own CHANGELOG.md or release-summaries.json, read from one descriptor: a regular
 * file within NOTES_FILE_LIMIT, or nothing. A file that grows between a look and the read, a
 * symlink, a FIFO or a device would otherwise make the supervisor's synchronous read unbounded.
 */
export function readNotesFile(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > NOTES_FILE_LIMIT) throw new Error(`${path} is not notes`);
    const buffer = Buffer.alloc(NOTES_FILE_LIMIT + 1);
    let read = 0;
    for (;;) {
      const bytes = readSync(fd, buffer, read, buffer.length - read, read);
      if (bytes === 0) break;
      read += bytes;
      if (read > NOTES_FILE_LIMIT) throw new Error(`${path} is too large to be notes`);
    }
    return buffer.toString("utf8", 0, read);
  } finally { closeSync(fd); }
}
const SHA = /^[0-9a-f]{40,64}$/;
const NOT_MAIN_REASON = "Switch the source checkout to main to update.";
export function pluginBinaryOf(checkout: string | undefined, compiled: boolean): { checkout: string; version: string } | undefined {
  if (!compiled || !checkout) return undefined;
  try { return { checkout, version: String((JSON.parse(readFileSync(join(checkout, "package.json"), "utf8")) as { version?: unknown }).version) }; }
  catch { return { checkout, version: "" }; }
}
/** herdr updates a plugin's compiled server, not this app */
export const PLUGIN_BINARY_REASON = "Ovis runs here as the herdr plugin's compiled server: update it with herdr (herdr plugin update devswha.ovis), then restart Ovis.";
/** Whether a compiled server runs from where install.sh or install.ps1 put it: `<home>/ovis/releases/<id>`, or on
 * Windows `<home>\\ovis\\bin` (its bin is the release folder itself); a herdr plugin's is under `.ovis/server` */
export function installedBinaryAt(root: string, compiled: boolean): boolean {
  return compiled && /[\\/]ovis[\\/](?:releases[\\/][^\\/]+|bin)[\\/]?$/i.test(root);
}
export const INSTALLED_BINARY_REASON = "Ovis runs here as an installed release: update it by running the installer again (curl -fsSL https://ovis.sh/install.sh | sh, or irm https://ovis.sh/install.ps1 | iex on Windows), then restart Ovis.";

/**
 * The updates of a compiled server install.sh put in place (apps/host/services/updates/binary-updates.ts): its releases are tags, each
 * named by its commit, whose signed ovis-server.json ships this platform's binary. An install downloads one beside the
 * release that runs and hands it to the launcher, which points the install's link at it once it answers.
 */
export interface BinaryUpdates {
  /** the release that runs: its folder, the version its manifest names, and the commit its client was built from */
  running: { directory: string; version: string | null; revision: string | null };
  /** the newest release tag and its commit; null when there is none */
  latest(signal: AbortSignal): Promise<{ version: string; revision: string } | null>;
  /** whether `version`'s signed manifest is published, with this platform's binary: a tag is pushed before its files */
  ships(version: string, signal: AbortSignal): Promise<boolean>;
  /** `version`, downloaded and checked into a release folder beside the one that runs, and built from `revision`;
   * `fresh` unless it is the release the install's link names already (an installer run since this server started) */
  stage(version: string, revision: string, signal: AbortSignal): Promise<{ directory: string; fresh: boolean }>;
}

export const RELEASE_FOLDER_REASON = "This server runs from an installed update's folder, not from its source checkout. Restart Ovis from its source checkout (the herdr plugin's Stop, then Start, or bun run start there) to update.";

/** A beta's notes are its release's: the changelog names no beta builds. Notes start after a package.json version,
 * the last release a build has, never after a beta's: the release that beta comes before is not out yet. */
const releaseBase = (version: string) => version.replace(/-beta\.\d+$/, "");

export const UPDATE_CHANNEL_FILE = "update-channel";

export function updateChannel(env: Record<string, string | undefined>, appStateDir: string): UpdateChannel {
  const set = readUpdateChannel(env["OVIS_UPDATE_CHANNEL"]);
  if (set) return set;
  try { return readUpdateChannel(readFileSync(join(appStateDir, UPDATE_CHANNEL_FILE), "utf8")) ?? "stable"; }
  catch { return "stable"; }
}

/**
 * The version of the signed ovis-server.json the installers keep beside an installed compiled server, when it is a
 * release's: read as a release's notes are (a bounded regular file, so a FIFO or a huge file cannot hold startup).
 */
export function manifestVersion(directory: string): string | null {
  try {
    return releaseVersion((JSON.parse(readNotesFile(join(directory, "ovis-server.json"))) as { version?: unknown }).version);
  } catch { return null; }
}

const KILL_GRACE_MS = 2_000;

/**
 * Commands use argv, bounded output/time, and a separate group for cancellation. A command that
 * times out or is cancelled is asked to end with SIGTERM and killed only once the grace period
 * has passed: that is what makes git release the lock files it holds (measured on git 2.54, a
 * SIGTERM lifts .git/shallow.lock; a SIGKILL leaves even that, and the next fetch fails with
 * "File exists"). The half-written tmp_pack_* files survive however the fetch ends; removing
 * them after a failed one is the updater's own job (fetchInto) — a slow unshallow fetch
 * leaked 17 GiB of them in three days (#1252).
 */
export function runCommand(cwd: string, argv: string[], signal?: AbortSignal, timeout = 30_000, grace = KILL_GRACE_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd, detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
    });
    let output = "", errors = "", failure: string | null = null;
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const killGroup = (sig: "SIGTERM" | "SIGKILL") => {
      if (child.pid) { try { process.kill(-child.pid, sig); } catch { child.kill(sig); } }
    };
    const cancel = (reason: string) => {
      failure = reason;
      killGroup("SIGTERM");
      killTimer ??= setTimeout(() => killGroup("SIGKILL"), grace);
    };
    const abort = () => cancel("Update cancelled");
    const timer = setTimeout(() => cancel(`${argv[0]} timed out`), timeout);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    child.stdout.on("data", data => { output += data; if (output.length > 2_000_000) cancel("Command output too large"); });
    child.stderr.on("data", data => { errors = (errors + data).slice(-8000); });
    const cleanup = () => { clearTimeout(timer); if (killTimer) clearTimeout(killTimer); signal?.removeEventListener("abort", abort); };
    child.on("error", error => { cleanup(); reject(error); });
    child.on("close", code => {
      // a group member that ignores SIGTERM and holds none of our pipes outlives the child: the
      // grace timer cleanup clears would have been its only end
      if (failure !== null) killGroup("SIGKILL");
      cleanup();
      if (code === 0 && !failure) resolve(output.trim());
      else reject(new Error(failure ?? `${argv.slice(0, 3).join(" ")} failed: ${errors.trim() || code}`));
    });
  });
}

/** The unshallow fetch downloads the whole missing history in one go: a slow link needs minutes,
 * not the 30 s bound of an ordinary command (#1252). */
const UNSHALLOW_TIMEOUT_MS = 10 * 60_000;
/** The tag fetch of a check: a shallow checkout's first one brings every newer release's objects,
 * past 30 s on a slow link (#5056). */
const TAG_FETCH_TIMEOUT_MS = 5 * 60_000;
/** After a failed unshallow fetch, the next attempt waits this long: retried on every 5-minute
 * check, the same history was re-downloaded for days on slow links (#1252). */
const UNSHALLOW_RETRY_MS = 6 * 60 * 60_000;

function tmpPacks(packDir: string | null): Set<string> {
  if (packDir === null) return new Set();
  try { return new Set(readdirSync(packDir).filter((name) => name.startsWith("tmp_pack_"))); }
  catch { return new Set(); }
}

/** A `tmp_pack_*` untouched this long belongs to no running fetch: index-pack keeps writing to
 * (and so updating the mtime of) the file it fills, and the updater's longest fetch, the
 * unshallow one, is bounded at 10 minutes. */
const STALE_TMP_PACK_MS = 60 * 60_000;

/** Removes the `tmp_pack_*` files that were not there before the fetch: the ones it wrote before
 * failing, never the ones that were already there and none of the directory's other files. A
 * removal that fails is swallowed, not to replace the fetch's own error. */
function cleanTmpPacks(packDir: string | null, before: Set<string>): void {
  if (packDir === null) return;
  for (const name of tmpPacks(packDir)) {
    if (!before.has(name)) { try { rmSync(join(packDir, name), { force: true }); } catch { } }
  }
}

/** Removes every `tmp_pack_*` file older than STALE_TMP_PACK_MS, whoever left it: the packs a
 * fetch leaked before this cleanup existed (#1252), or that a failed fetch's own cleanup never
 * reached (the process exited first, a crash, a delete Windows refused while the file was
 * open). Best effort and never recursive: a failure or a directory is left alone. */
function sweepStaleTmpPacks(packDir: string | null, now = Date.now()): void {
  if (packDir === null) return;
  for (const name of tmpPacks(packDir)) {
    const path = join(packDir, name);
    try {
      const stat = lstatSync(path);
      if (stat.isFile() && now - stat.mtimeMs > STALE_TMP_PACK_MS) rmSync(path, { force: true });
    } catch { }
  }
}

/** A fetch that failed because another git holds a lock in the checkout (a developer's own
 * `git pull` or an IDE's auto-fetch alongside `bun run start`) downloaded nothing; a
 * `tmp_pack_*` that appeared meanwhile is that git's own, still being written. */
function lockConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(".lock': File exists") || message.includes("cannot lock ref");
}

export class Updater {
  readonly controller = new AbortController();
  status: UpdateStatus = { ...unmanagedUpdateStatus(), managed: true, blocked_reason: null };
  release: Release | null = null;
  notes: UpdateNotes = noUpdateNotes();
  installed: InstalledNotes = noInstalledNotes();
  /** What the last failure said in full, for the console alone (whoever publishes the status logs it): status.error is read by every device. */
  failureDetail: string | null = null;
  private busy = false;
  private installing: AbortController | null = null;
  private fetching: AbortController | null = null;
  private cancelledRevision: string | null = null;
  private cancelPending = false;
  private runId: string | null = null;
  private timer?: ReturnType<typeof setInterval>;
  private initialTimer?: ReturnType<typeof setTimeout>;
  private sourceRevision = "";
  private failedRevision: string | null = null;
  private unshallowRetryAt = 0;

  constructor(readonly options: {
    root: string; stateDir: string; autoUpdate: boolean;
    /** herdr's `plugin install` checks out a shallow, detached commit it owns; that HEAD is
     * accepted when it is an ancestor of origin/main (a user's own detached checkout is not). */
    pluginCheckout?: boolean;
    /** The herdr plugin checkout whose launcher runs this compiled server, and its version: its updates come from
     * `herdr plugin update`, so the app offers none and says so (the binary's own updates are todo 7's). */
    pluginBinary?: { checkout: string; version: string } | undefined;
    /** an installed compiled server whose updates the installer alone brings (Windows, or no launcher that swaps it in) */
    installedBinary?: boolean;
    binary?: BinaryUpdates | undefined;
    /** the Bun a source install is built and started with: the one that runs this */
    bun?: string;
    afterInstall?: (release: Release) => void | Promise<void>;
    /** The release a launcher from before the rename runs this supervisor from (#6546): resumed whatever the checkout's
     * state, since it is the one running, so it is the release on record and the one kept for that launcher to fall back to. */
    runningRelease?: string | undefined;
    notice?: string | undefined;
    activate: (release: Release, commit: () => void) => Promise<void>;
    publish: (status: UpdateStatus) => void;
    channel?: () => UpdateChannel;
  }) {
    this.status.auto_update = options.autoUpdate; this.status.error = options.notice ?? null;
    this.status.install_cancellable = true;
    this.status.channel = this.channel();
  }

  private channel(): UpdateChannel { return this.options.channel?.() ?? "stable"; }

  private command(...argv: string[]) { return runCommand(this.options.root, argv, this.controller.signal); }
  protected git(...args: string[]) { return this.command("git", ...args); }
  private patch(patch: Partial<UpdateStatus>) {
    this.status = { ...this.status, ...patch };
    this.options.publish(this.status);
  }

  /** `resume` false: the checkout runs, and current.json stays as it is for the next start (the supervisor's start after
   * the saved release was slow to answer, #6980). */
  async initialize(resume = true): Promise<Release | null> {
    mkdirSync(this.options.stateDir, { recursive: true, mode: 0o700 });
    try {
      const failed = JSON.parse(readFileSync(join(this.options.stateDir, "failed.json"), "utf8")) as { revision?: string };
      if (failed.revision && SHA.test(failed.revision)) this.failedRevision = failed.revision;
    } catch { }
    if (this.options.pluginBinary) {
      this.patch({ managed: false, current_version: this.options.pluginBinary.version, blocked_reason: PLUGIN_BINARY_REASON });
      return this.release;
    }
    if (this.options.installedBinary) {
      this.patch({ managed: false, current_version: manifestVersion(this.options.root), blocked_reason: INSTALLED_BINARY_REASON });
      return this.release;
    }
    const binary = this.options.binary?.running;
    if (binary) {
      this.sourceRevision = binary.revision ?? "";
      this.release = { directory: binary.directory, revision: this.sourceRevision, source_revision: this.sourceRevision };
      this.patch({ current_revision: binary.revision, current_version: binary.version, blocked_reason: null });
      return this.release;
    }
    try {
      this.sourceRevision = await this.git("rev-parse", "HEAD");
      if (!SHA.test(this.sourceRevision)) throw new Error("Invalid source revision");
      this.release = { directory: this.options.root, revision: this.sourceRevision, source_revision: this.sourceRevision };
      const reason = await this.sourceBlock();
      const running = this.options.runningRelease;
      if (resume && (running !== undefined || !reason || (reason === NOT_MAIN_REASON && await this.detachedAndClean()))) {
        try {
          const saved = JSON.parse(readFileSync(join(this.options.stateDir, "current.json"), "utf8")) as Release;
          // Only directories created by this updater may be resumed, under this state dir's name for them. The release a
          // launcher from before the rename runs is resumed even when the checkout has local changes or moved since it was
          // installed: recording the checkout instead would let the next install remove the release that runs.
          const directory = (running !== undefined || saved.source_revision === this.sourceRevision) && SHA.test(saved.revision)
            ? releaseIn(this.options.stateDir, saved.directory) : null;
          if (directory !== null && (running === undefined || sameDir(directory, running))
            && await runCommand(directory, ["git", "rev-parse", "HEAD"]) === saved.revision) this.release = { ...saved, directory };
        } catch { }
      }
      const version = builtVersion(this.release.directory);
      this.installed = this.brought(this.release, version);
      this.patch({ current_revision: this.release.revision, current_version: version, blocked_reason: reason });
    } catch {
      this.patch({ managed: false, blocked_reason: "Updates require a Git checkout on the main branch." });
    }
    return this.release;
  }

  private brought(release: Release, version: string | null): InstalledNotes {
    const none = { ...noInstalledNotes(), revision: release.revision };
    if (release.directory === this.options.root) return none;
    if (!version) return none;
    let previous: string | null = null;
    if (release.installed_at !== undefined) previous = typeof release.previous_version === "string" ? release.previous_version : null;
    else {
      const builds = [this.options.root];
      try {
        for (const entry of readdirSync(this.options.stateDir, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name.startsWith("release-")) builds.push(join(this.options.stateDir, entry.name));
        }
      } catch { }
      for (const directory of builds) {
        const other = directory === release.directory ? null : packageVersion(directory);
        if (!other || !((compareVersions(releaseBase(version), other) ?? 0) > 0)) continue;
        if (previous === null || (compareVersions(other, previous) ?? 0) > 0) previous = other;
      }
    }
    if (previous === null || previous === version) return none;
    let installed_at: string | null = typeof release.installed_at === "string" ? release.installed_at : null;
    if (installed_at === null) {
      try { installed_at = statSync(join(this.options.stateDir, "current.json")).mtime.toISOString(); } catch { }
    }
    const read = (file: string) => readNotesFile(join(release.directory, file));
    let notes: Omit<UpdateNotes, "revision"> = { releases: [], omitted: 0 };
    try {
      const changelog = read("CHANGELOG.md");
      let summaries = "";
      try { summaries = read(SUMMARIES_FILE); } catch { }
      notes = releaseNotes(changelog, previous, releaseBase(version), undefined, releaseSummaries(summaries));
    } catch { }
    return { revision: release.revision, version, previous_version: previous, installed_at, ...notes };
  }

  private async sourceBlock(): Promise<string | null> {
    if (this.options.binary) return null;
    if (this.options.pluginBinary) return PLUGIN_BINARY_REASON;
    if (this.options.installedBinary) return INSTALLED_BINARY_REASON;
    if (isReleaseFolder(this.options.root)) return RELEASE_FOLDER_REASON;
    const branch = await this.git("branch", "--show-current");
    if (branch !== "main" && !(branch === "" && this.options.pluginCheckout)) return NOT_MAIN_REASON;
    if (await this.git("status", "--porcelain", "--untracked-files=all")) return "The source checkout has local changes. Commit or move them before updating.";
    if (await this.git("rev-parse", "HEAD") !== this.sourceRevision) return CHECKOUT_CHANGED_REASON;
    return null;
  }

  private async detachedAndClean(): Promise<boolean> {
    try {
      return await this.git("branch", "--show-current") === ""
        && !await this.git("status", "--porcelain", "--untracked-files=all")
        && await this.git("rev-parse", "HEAD") === this.sourceRevision;
    } catch {
      return false;
    }
  }

  start() {
    this.initialTimer = setTimeout(() => void this.request("check"), 10_000);
    this.timer = setInterval(() => void this.request("check"), 5 * 60_000);
  }
  stop() {
    clearTimeout(this.initialTimer); clearInterval(this.timer); this.controller.abort();
  }

  private async discover(byUser = false) {
    const channel = this.channel();
    // an offer already made stays up while this check runs, and changes only with its answer: the
    // page polls this status, and an offer withdrawn for the check's length blinks its line (#3325).
    const kept = channel === this.status.channel ? {} : { available: false };
    this.patch({ phase: "checking", error: this.options.notice ?? null, error_code: null, blocked_reason: null, channel, ...kept });
    const reason = await this.sourceBlock();
    if (reason) { this.patch({ blocked_reason: reason, checked_at: new Date().toISOString(), available: false }); return; }
    if (this.options.binary) return this.discoverBinary(this.options.binary);
    const betas = channel === "beta" ? ["+refs/tags/beta/*:refs/tags/beta/*"] : [];
    await this.fetchInto(() => this.tagFetch(betas));
    const tags = (await this.git("for-each-ref", "--format=%(refname:short)", "refs/tags/v*", "refs/tags/beta/")).split("\n");
    const checked_at = new Date().toISOString();
    const latest = latestTag(tags, channel);
    if (!latest) {
      this.notes = noUpdateNotes();
      this.patch({ latest_revision: null, latest_version: null, checked_at, blocked_reason: null, available: false });
      return;
    }
    // ^{commit} peels an annotated tag to the commit the build and the health check report
    const target = await this.git("rev-parse", `${latest}^{commit}`);
    if (!SHA.test(target)) throw new Error("Invalid update revision");
    const current = this.release!.revision;
    let block: string | null = null;
    let available = false;
    if (target !== current) {
      if (await this.ancestor(current, target, byUser)) available = true;
      else if (!await this.ancestor(target, current, byUser)) {
        block = "The running version is not part of the release history; automatic downgrade is disabled.";
      }
    }
    this.notes = available ? await this.changes(target, releaseBase(tagVersion(latest))) : noUpdateNotes();
    this.patch({ latest_revision: target, latest_version: tagVersion(latest), checked_at, blocked_reason: block, available });
  }

  /** An installed binary's offer: the newest stable release, once its files are published, when it is newer than this
   * one (a beta has no binary of its own, and no release is offered by ancestry: there is no history here). */
  private async discoverBinary(binary: BinaryUpdates): Promise<void> {
    // a cancelled install's check ends here too, as its tag fetch does (cancel)
    const fetching = this.fetching = new AbortController();
    // a cancel that came while the check began (before there was anything to abort) ends it at once
    if (this.cancelPending) fetching.abort(new Error("Update cancelled"));
    const signal = AbortSignal.any([this.controller.signal, fetching.signal]);
    const offer = async () => {
      const latest = await binary.latest(signal);
      const current = this.status.current_version;
      if (latest === null || current === null || !((compareVersions(latest.version, current) ?? 0) > 0)) return { latest, available: false };
      return { latest, available: await binary.ships(latest.version, signal) };
    };
    let found: Awaited<ReturnType<typeof offer>>;
    try { found = await offer(); } finally { this.fetching = null; }
    const { latest, available } = found;
    this.notes = available && latest ? { ...noUpdateNotes(), revision: latest.revision } : noUpdateNotes();
    this.patch({ latest_revision: latest?.revision ?? null, latest_version: latest?.version ?? null, checked_at: new Date().toISOString(), blocked_reason: null, available });
  }

  /**
   * The release's own CHANGELOG.md, as fetched with its tag: never the checkout's, which is older,
   * and never main's, whose unreleased entries the install does not bring. A release without one
   * (or with one that cannot be read) is offered without notes.
   */
  private async changes(revision: string, version: string): Promise<UpdateNotes> {
    try {
      const changelog = await this.git("show", `${revision}:CHANGELOG.md`);
      const summaries = await this.git("show", `${revision}:${SUMMARIES_FILE}`).catch(() => "");
      return { revision, ...releaseNotes(changelog, packageVersion(this.release!.directory), version, undefined, releaseSummaries(summaries)) };
    } catch { return { ...noUpdateNotes(), revision }; }
  }

  /** herdr's plugin checkout is shallow: fetch the missing history once before calling two commits unrelated. */
  private async ancestor(older: string, newer: string, byUser = false): Promise<boolean> {
    const test = () => this.git("merge-base", "--is-ancestor", older, newer).then(() => true, () => false);
    if (await test()) return true;
    if (await this.git("rev-parse", "--is-shallow-repository") !== "true") return false;
    if (!byUser && Date.now() < this.unshallowRetryAt) {
      throw new ShownFailure(`The checkout's history is not fully fetched; the unshallow fetch failed and the next attempt is at ${new Date(this.unshallowRetryAt).toISOString()}.`);
    }
    try { await this.fetchInto(() => this.unshallowFetch(UNSHALLOW_TIMEOUT_MS)); }
    catch (error) {
      this.unshallowRetryAt = Date.now() + UNSHALLOW_RETRY_MS;
      throw error;
    }
    return test();
  }

  private async packDir(): Promise<string | null> {
    const dir = await this.git("rev-parse", "--git-common-dir").catch(() => null);
    return dir === null ? null : join(resolve(this.options.root, dir), "objects", "pack");
  }

  /** Every fetch into the checkout goes through here, the tag fetch of each check and the
   * one-off unshallow fetch alike: a failed fetch leaves its half-written tmp_pack_* files
   * behind however it ends (measured on git 2.54: SIGTERM, SIGINT, SIGKILL, and git's own
   * exit after the connection dropped), so what it added to the pack directory is removed
   * here, on every OS — Windows cannot signal a process group at all, and any kill path can
   * be too late anyway (#1252). */
  private async fetchInto(fetch: () => Promise<string>): Promise<string> {
    const packDir = await this.packDir();
    sweepStaleTmpPacks(packDir);
    const held = tmpPacks(packDir);
    try { return await fetch(); }
    catch (error) {
      // another git's lock: its in-progress pack is not ours to remove; anything it abandons is
      // swept once stale
      if (!lockConflict(error)) cleanTmpPacks(packDir, held);
      throw error;
    }
  }

  /** A cancelled install's check waits for its tag fetch no longer than for an ordinary command: cancel() ends one in flight. */
  protected async tagFetch(betas: string[]): Promise<string> {
    const fetching = this.fetching = new AbortController();
    try {
      return await runCommand(this.options.root, ["git", "fetch", "--no-tags", "origin", "+refs/tags/v*:refs/tags/v*", ...betas],
        AbortSignal.any([this.controller.signal, fetching.signal]), this.cancelPending ? undefined : TAG_FETCH_TIMEOUT_MS);
    } finally {
      this.fetching = null;
    }
  }

  protected async unshallowFetch(timeout: number, run: typeof runCommand = runCommand): Promise<string> {
    return run(this.options.root, ["git", "fetch", "--no-tags", "--unshallow", "origin"], this.controller.signal, timeout);
  }

  /**
   * Stops the install running now, only when `installId` names it (the id its install request carried): true when it did.
   * Another's install (another device's, or this PC's own Settings') is never stopped. Once it restarts, false.
   */
  cancel(installId: string): boolean {
    if (!this.runId || installId !== this.runId) return false;
    if (this.installing && this.status.phase === "building") { this.installing.abort(new Error("Update cancelled")); return true; }
    if (this.busy && this.status.phase === "checking") { this.cancelPending = true; this.fetching?.abort(new Error("Update cancelled")); return true; }
    return false;
  }

  private get bun(): string { return this.options.bun ?? process.execPath; }

  /**
   * Why the PC's Bun cannot run `revision`, by that revision's own package.json (engines.bun). The Bun is asked now, not
   * taken from this process: `bun upgrade` replaces the file under a running Ovis, and the next try goes on with it.
   */
  private async bunBlock(revision: string): Promise<string | null> {
    if (!existsSync(this.bun)) return BUN_GONE;
    const manifest = await this.git("show", `${revision}:package.json`).catch(() => "");
    const refusal = bunRefusal(manifest, this.status.latest_version ?? "", await this.command(this.bun, "--version"), this.bun);
    return refusal === null ? null : bunRefusalText(refusal);
  }

  /** What the app says of a failure: its own words, what the release's type check step (scripts/typecheck.ts) says this PC is missing, or the step it ended. */
  private shown(error: unknown, full: string): string {
    if (error instanceof ShownFailure) return error.shown;
    const { step } = this.status;
    // said anew from what is read out of it: the command and its other output stay behind
    const bun = step === "typecheck" ? readBunRefusal(full) : null;
    if (bun !== null) return bunRefusalText(bun);
    const core = step === "typecheck" ? readHcRefusal(full) : null;
    return core === null ? stoppedAt(step) : hcUpdateFirst(core);
  }

  /** `expectedRevision`: the release a manual install was offered; the install goes ahead only
   * while the check it starts with still offers exactly that one. */
  async request(command: UpdateCommand, byUser = false, expectedRevision?: string, installId?: string): Promise<void> {
    if (this.busy || !this.status.managed || this.controller.signal.aborted) return;
    this.busy = true;
    this.failureDetail = null;
    // the id of the install this run is (its request's): what a cancel must name
    this.runId = command === "install" ? installId ?? null : null;
    let stage: string | null = null;
    let attempted: string | null = null;
    let checked = false;
    try {
      await this.discover(byUser);
      checked = true;
      // a release published since the person said yes is not the one they said yes to: nothing is
      // installed, the new offer stays to be read, and nothing tries again by itself
      if (command === "install" && expectedRevision !== undefined && !this.status.blocked_reason && this.status.latest_revision !== expectedRevision) {
        this.patch({ phase: "error", step: null, error_code: "update_offer_changed",
          error: "A different release is on offer than the one asked for, so nothing was installed. Review it, then update again." });
        return;
      }
      if ((command === "install" || this.options.autoUpdate) && this.status.available) {
        const revision = this.status.latest_revision!;
        if (command === "check" && revision === this.cancelledRevision) { this.patch({ phase: "idle", step: null }); return; }
        if (command === "install") this.cancelledRevision = null;
        // before anything is downloaded, and never recorded as a failure of this revision: it installs once the Bun is newer
        const bunReason = this.options.binary ? null : await this.bunBlock(revision);
        if (bunReason !== null) { this.patch({ phase: "error", step: null, error: bunReason }); return; }
        if (command === "check" && revision === this.failedRevision) {
          this.patch({ phase: "error", error: "Automatic installation of this revision previously failed. Use Update and restart to retry, or wait for a newer revision." });
          return;
        }
        attempted = revision;
        if (this.cancelPending) {
          this.cancelledRevision = revision;
          this.patch({ phase: "error", step: null, error_code: "update_cancelled", error: "The update was cancelled before it was installed." });
          return;
        }
        this.installing = new AbortController();
        const signal = AbortSignal.any([this.controller.signal, this.installing.signal]);
        this.patch({ phase: "building", step: "download" });
        let directory: string;
        if (this.options.binary) {
          // an installed binary's release is downloaded, checked and ready to run: nothing to build
          const staged = await this.options.binary.stage(this.status.latest_version!, revision, signal);
          directory = staged.directory;
          // the release the install's link names already is never removed when its start fails
          stage = staged.fresh ? directory : null;
        } else {
          directory = stage = mkdtempSync(join(this.options.stateDir, "release-"));
          // Network filesystems and low-memory builds can take minutes even without a network fetch.
          const run = (args: string[], timeout = 10 * 60_000) => runCommand(directory, args, signal, timeout);
          await run(["git", "clone", "--quiet", "--no-checkout", "--no-hardlinks", this.options.root, "."]);
          await run(["git", "fetch", "--quiet", this.options.root, revision]);
          await run(["git", "checkout", "--quiet", "--detach", revision]);
          await run(["git", "remote", "set-url", "origin", await this.git("remote", "get-url", "origin")]);
          this.patch({ step: "dependencies" });
          await run([this.bun, "install", "--frozen-lockfile"]);
          this.patch({ step: "typecheck" });
          // --bun: tsc's `#!/usr/bin/env node` would otherwise run on whatever node herdr's PATH has first, which
          // may be older than tsc supports now that install.sh no longer puts its own Node there (#596)
          await run([this.bun, "--bun", "run", "typecheck"]);
          this.patch({ step: "build" });
          await run([this.bun, "run", "build"]);
          // the release's Rust PTY host, checked against its manifest; without it the release mirrors herdr's terminals
          if (existsSync(join(directory, "scripts", "pty-sidecar.ts"))) {
            try { console.log((await run([process.execPath, "scripts/pty-sidecar.ts", "install"], 120_000))); }
            catch (error) { console.error("Rust PTY host install failed; the release mirrors herdr's terminals until it is installed", error); }
          }
        }
        const reason = await this.sourceBlock();
        if (reason) {
          this.patch({ blocked_reason: reason, available: false });
          throw new ShownFailure(reason);
        }
        signal.throwIfAborted();
        this.installing = null;
        const previous = this.release;
        const next: Release = { directory, revision, source_revision: this.sourceRevision,
          previous_version: this.options.binary ? this.status.current_version : previous ? packageVersion(previous.directory) : null, installed_at: new Date().toISOString() };
        this.patch({ phase: "restarting", step: "restart" });
        await this.options.activate(next, () => {
          const file = join(this.options.stateDir, "current.json");
          writeFileSync(`${file}.tmp`, JSON.stringify(next), { mode: 0o600 });
          renameSync(`${file}.tmp`, file);
        });
        this.release = next;
        stage = null;
        this.notes = noUpdateNotes();
        const version = builtVersion(next.directory);
        this.installed = this.brought(next, version);
        this.patch({ current_revision: revision, current_version: version, available: false });
        this.failedRevision = null;
        rmSync(join(this.options.stateDir, "failed.json"), { force: true });
        for (const entry of readdirSync(this.options.stateDir, { withFileTypes: true })) {
          const directory = join(this.options.stateDir, entry.name);
          if (entry.isDirectory() && entry.name.startsWith("release-") && directory !== next.directory && directory !== previous?.directory) {
            rmSync(directory, { recursive: true, force: true });
          }
        }
        try { await this.options.afterInstall?.(next); }
        catch (error) { console.error("afterInstall failed", error); }
      }
      this.patch({ phase: "idle", step: null });
    } catch (error) {
      if ((this.installing?.signal.aborted || this.cancelPending) && !this.controller.signal.aborted) {
        this.cancelledRevision = attempted ?? expectedRevision ?? null;
        this.patch({ phase: "error", step: null, error_code: "update_cancelled", error: "The update was cancelled before it was installed." });
        return;
      }
      if (attempted && !this.controller.signal.aborted) {
        this.failedRevision = attempted;
        try {
          writeFileSync(join(this.options.stateDir, "failed.json"), JSON.stringify({ revision: attempted }), { mode: 0o600 });
        } catch { }
      }
      this.failureDetail = error instanceof Error ? error.message : String(error);
      this.patch({ phase: "error", step: null, error: this.shown(error, this.failureDetail), ...(checked ? {} : { available: false }) });
    } finally {
      if (stage) rmSync(stage, { recursive: true, force: true });
      this.installing = null;
      this.cancelPending = false;
      this.runId = null;
      this.busy = false;
    }
  }
}

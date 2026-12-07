/**
 * Nothing in the install changes until the
 * manifest's signature by the committed key (RELEASE_PUBLIC_KEY), its version, and the size and SHA-256 of every file
 * it names have been checked; then one rename makes the new release the one that runs:
 *
 *   <home>/bin -> releases/<version>-<id>   the release that runs: ovis-server(.exe), dist/, the manifest and its
 *                                           signature as checked, and the optional native binaries and records in bin/
 *   <home>/releases/.stage-<id>             a download in progress; one an interrupted run left is removed first
 *
 * An in-app update (server/binary-updates.ts, `stage`) stops before the rename: the release waits in
 * releases/<version>-<id> for the launcher (crates/ovis-launcher) to point bin at it once it answers.
 */
import { createHash, randomBytes } from "node:crypto";
import { accessSync, constants, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checked, download, unpack } from "./server-release-files.ts";
import { installKeeper, installLauncher } from "./install-keeper.ts";
export { download } from "./server-release-files.ts";
import { PTY_HOST, runsHere } from "./pty-sidecar.ts";
import { binaryName, checkManifest, DIST_ARCHIVE, MANIFEST, oldShapeRelease, ptyAssetFor, RELEASE_PUBLIC_KEY, releaseFile, SERVER_PLATFORMS, type ReleaseAsset, type ServerPlatform, SIGNATURE } from "./server-manifest.ts";
import type { LauncherAsset } from "./release-assets.ts";

const launcherAssetFor = (platform: ServerPlatform): LauncherAsset => ptyAssetFor(platform) ?? "windows-x64";

export const DEFAULT_RELEASES = "https://github.com/ovis-sh/ovis/releases/download";
const MANIFEST_LIMIT = 64 * 1024;
const SIGNATURE_LIMIT = 1024;
const WINDOWS = process.platform === "win32";

export function releasesBase(value: string | undefined): string {
  const base = (value === undefined || value === "" ? DEFAULT_RELEASES : value).replace(/\/+$/, "");
  if (/^https:\/\/[^/]/.test(base) || base.startsWith("file:///")) return base;
  throw new Error(`OVIS_RELEASES_URL must be an https:// address or a file:// folder (file:///path); ${base} is neither`);
}

export function hostPlatform(): ServerPlatform | null {
  const platform = `${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
  return (SERVER_PLATFORMS as readonly string[]).includes(platform) ? platform as ServerPlatform : null;
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/**
 * The release of this version ships no compiled server: its ovis-server.json is not there (HTTP 404, or no such file in
 * a file:// folder). Only this, never a manifest that exists and fails a check, a server error or a network failure,
 * lets a caller fall back to building from source.
 */
export class NoBinaryRelease extends Error {}

/** Windows: a run cut off between its two renames left no bin; the release it moved aside is put back. */
function recover(home: string): void {
  const current = join(home, "bin");
  if (existsSync(current)) return;
  const aside = readdirSync(home).filter((name) => name.startsWith("bin.old-")).sort();
  if (aside.length > 0) renameSync(join(home, aside.at(-1)!), current);
}

function swap(home: string, name: string): void {
  const current = join(home, "bin");
  const release = join(home, "releases", name);
  // On Windows, where a link needs rights a user may not have, bin is the release folder itself, moved in by two
  // renames (the old one aside, the new one in); a run cut off between them finds the old one and moves it back.
  if (WINDOWS) {
    const aside = `${current}.old-${randomBytes(4).toString("hex")}`;
    if (existsSync(current)) renameSync(current, aside);
    try {
      renameSync(release, current);
    } catch (error) {
      if (existsSync(aside)) renameSync(aside, current);
      throw error;
    }
    rmSync(aside, { recursive: true, force: true });
    return;
  }
  if (existsSync(current) && !lstatSync(current).isSymbolicLink()) {
    throw new Error(`${current} is a folder this installer did not make, so it was left as it is; move it away and try again. Nothing was changed`);
  }
  const link = join(home, `.bin-${randomBytes(4).toString("hex")}`);
  symlinkSync(join("releases", name), link);
  try {
    renameSync(link, current);
  } catch (error) {
    rmSync(link, { force: true });
    throw error;
  }
}

export const LOCK_WAIT_MS = 600_000;
const UNCLAIMED_MS = 60_000;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};
const holderOf = (lock: string): number | null => {
  try {
    const pid = Number(readFileSync(join(lock, "pid"), "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
};
function stale(lock: string): boolean {
  const pid = holderOf(lock);
  if (pid !== null) return !alive(pid);
  try { return Date.now() - statSync(lock).mtimeMs > UNCLAIMED_MS; } catch { return false; }
}

/**
 * A lock found stale is broken under `.install.lock.break`, so two waiters
 * that both saw it stale cannot both remove it, and the one that comes second sees the new holder's pid and waits.
 */
export async function withInstallLock<T>(home: string, run: () => Promise<T>, waitMs = LOCK_WAIT_MS, onWait?: () => void): Promise<T> {
  mkdirSync(home, { recursive: true });
  const lock = join(home, ".install.lock");
  const breaker = `${lock}.break`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    let broke = false;
    try {
      mkdirSync(breaker);
      try {
        // removed only while it still holds the record judged stale: a fresh holder's lock is never taken
        const judged = holderOf(lock);
        if (stale(lock) && holderOf(lock) === judged) {
          rmSync(lock, { recursive: true, force: true });
          broke = true;
        }
      } finally {
        try { rmdirSync(breaker); } catch {}
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try { if (Date.now() - statSync(breaker).mtimeMs > UNCLAIMED_MS) rmdirSync(breaker); } catch {}
    }
    if (broke) continue;
    onWait?.();
    if (Date.now() >= deadline) throw new Error(`another install is running in ${home} (pid ${holderOf(lock) ?? "unknown"}); try again once it ends. Nothing was changed`);
    await Bun.sleep(200);
  }
  writeFileSync(join(lock, "pid"), `${process.pid}\n`);
  try {
    return await run();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/**
 * Whether `binary` has the SHA-256 `digest`. Hashing a whole binary costs about 100 ms, on every plugin command, so a
 * match is remembered in <home>/.verified.json with the file's size, mtime and inode: the hash is taken again whenever
 * any of them, or the digest asked for, differs.
 */
function binaryMatches(home: string, binary: string, digest: string): boolean {
  const { size, mtimeMs, ino } = statSync(binary);
  const seen = join(home, ".verified.json");
  const stamp = JSON.stringify({ digest, size, mtimeMs, ino });
  try { if (readFileSync(seen, "utf8") === stamp) return true; } catch {}
  if (sha256(readFileSync(binary)) !== digest) return false;
  remember(home, binary, digest);
  return true;
}

function remember(home: string, binary: string, digest: string): void {
  try {
    const { size, mtimeMs, ino } = statSync(binary);
    writeFileSync(join(home, ".verified.json"), JSON.stringify({ digest, size, mtimeMs, ino }));
  } catch {}
}

/**
 * The binary of the release installed in `home`, when it is `version`'s and still what its manifest vouches for: the
 * manifest kept beside it is signed by `publicKey` and names `version`, and the binary has its SHA-256. A folder that
 * fails any of these is never run.
 */
export function verifiedInstall(home: string, version: string, platform: ServerPlatform, publicKey = RELEASE_PUBLIC_KEY): string | null {
  return installedManifest(home, version, platform, publicKey) ? join(home, "bin", binaryName(platform)) : null;
}

function installedManifest(home: string, version: string, platform: ServerPlatform, publicKey: string) {
  const current = join(home, "bin");
  try {
    const manifest = checkManifest(readFileSync(join(current, MANIFEST)), readFileSync(join(current, SIGNATURE), "utf8"), publicKey, { version });
    const binary = join(current, binaryName(platform));
    if (typeof manifest !== "string" && binaryMatches(home, binary, manifest.assets[platform].sha256) && existsSync(join(current, "dist", "index.html"))) return manifest;
  } catch {}
  return null;
}

export interface InstallServerOptions {
  home: string;
  version: string;
  platform?: ServerPlatform;
  releases?: string;
  /** a test's own key; the launcher passes none, so only RELEASE_PUBLIC_KEY is trusted */
  publicKey?: string;
  repairKeeper?: boolean;
  ptyRuns?: (path: string) => boolean;
  inWindow?: () => Promise<void>;
  /** the git trees of the checkout that asks (scripts/plugin-launch.ts): its binary only when the manifest names them */
  sources?: { server: string; shared: string } | { error: string };
  lockWaitMs?: number;
  onLockWait?: () => void;
  fetchFile?: typeof fetch;
  /** an in-app update: the release is checked into releases/<name> and bin left as it is; the releases kept are bin's,
   * `keep` (the one that runs) and the new one */
  stage?: { keep: string[] };
}

/** `release`: the folder of the release installed (or, with `stage`, the one put beside bin, or bin's when it is that version already) */
export interface InstallResult { installed: boolean; message: string; binary: string; release: string }

export async function installServer(options: InstallServerOptions): Promise<InstallResult> {
  const platform = options.platform ?? hostPlatform();
  if (!platform) throw new Error(`no release has a server binary for ${process.platform}-${process.arch}`);
  const base = releasesBase(options.releases ?? process.env["OVIS_RELEASES_URL"]);
  const { home, version } = options;
  const publicKey = options.publicKey ?? RELEASE_PUBLIC_KEY;
  const current = join(home, "bin");
  const binary = join(current, binaryName(platform));
  if ((options.repairKeeper === false || (options.sources && "error" in options.sources)) && verifiedInstall(home, version, platform, publicKey)) return { installed: false, message: `Ovis ${version} is installed already in ${current}; nothing to do`, binary, release: realpathSync(current) };
  return await withInstallLock(home, () => installLocked(options, platform, base, publicKey), options.lockWaitMs, options.onLockWait);
}

/** Publish only a probed host and its matching record, including when this release is already serving terminals. */
async function installPty(bin: string, releases: string, at: string, asset: ReleaseAsset, options: InstallServerOptions, signal?: AbortSignal): Promise<string> {
  const target = join(bin, PTY_HOST.name);
  let stage: string | undefined;
  try {
    const local = await download(pathToFileURL(target).href, asset.size, asset.file).catch(() => null);
    const same = local !== null && local.length === asset.size && sha256(local) === asset.sha256;
    if (same) {
      try {
        const bytes = await download(pathToFileURL(target + ".json").href, 65536, "PTY host record");
        const record = bytes && JSON.parse(Buffer.from(bytes).toString());
        accessSync(target, constants.X_OK);
        if (record?.sha256 === asset.sha256 && record.version === options.version) return "verified Rust PTY host already installed";
      } catch { /* restore the executable and its record from the verified bytes */ }
    }
    const bytes = same ? local : await checked(at, asset, options.fetchFile, signal);
    stage = mkdtempSync(join(releases, ".stage-pty-"));
    const host = join(stage, PTY_HOST.name);
    writeFileSync(host, bytes, { mode: 0o755 });
    chmodSync(host, 0o755);
    if (!(options.ptyRuns ?? runsHere)(host)) throw new Error("not a runnable Rust PTY host");
    writeFileSync(host + ".json", JSON.stringify({ sha256: asset.sha256, version: options.version }) + "\n");
    mkdirSync(bin, { recursive: true });
    renameSync(host, target);
    renameSync(host + ".json", target + ".json");
    return "the Rust PTY host checked against " + MANIFEST;
  } catch (error) {
    return "the Rust PTY host was not taken (" + (error instanceof Error ? error.message : String(error)) + "); terminals are mirrored";
  } finally {
    if (stage) rmSync(stage, { recursive: true, force: true });
  }
}

async function installLocked(options: InstallServerOptions, platform: ServerPlatform, base: string, publicKey: string): Promise<InstallResult> {
  const { home, version } = options;
  const releases = join(home, "releases");
  mkdirSync(releases, { recursive: true });
  recover(home);
  for (const leftover of readdirSync(releases).filter((name) => name.startsWith(".stage-"))) rmSync(join(releases, leftover), { recursive: true, force: true });
  const current = join(home, "bin");
  const binary = join(current, binaryName(platform));
  const installed = installedManifest(home, version, platform, publicKey);
  if (installed) {
    const notes: string[] = [];
    if (options.repairKeeper !== false && !(options.sources && "error" in options.sources)) {
      const release = { releases, at: base + "/v" + version, version, publicKey, serverBytes: readFileSync(join(current, MANIFEST)), fetchFile: options.fetchFile };
      const build = ptyAssetFor(platform);
      if (build) {
        notes.push(await installPty(join(current, "bin"), releases, release.at, installed.pty[build], options, AbortSignal.timeout(12_000)));
        notes.push(await installKeeper(join(current, "bin"), build, release));
      }
      notes.push(await installLauncher(join(current, "bin"), launcherAssetFor(platform), release));
    }
    return { installed: false, message: "Ovis " + version + " is installed already; nothing to do for the server" + notes.map((note) => "; " + note).join(""), binary, release: realpathSync(current) };
  }
  // sources nothing ties to a release (no git, no checkout, changes not committed) take no binary whatever the release
  // holds: it is not asked, so one out of reach does not stop them
  const sources = options.sources;
  if (sources && "error" in sources) throw new NoBinaryRelease(`the release's binary is not taken for this checkout (${sources.error})`);

  const at = `${base}/v${version}`;
  const manifestBytes = await download(`${at}/${MANIFEST}`, MANIFEST_LIMIT, MANIFEST, options.fetchFile);
  if (!manifestBytes) throw new NoBinaryRelease(`the release v${version} ships no compiled server (${at}/${MANIFEST} does not exist)`);
  const signature = await download(`${at}/${SIGNATURE}`, SIGNATURE_LIMIT, SIGNATURE, options.fetchFile);
  if (!signature) throw new Error(`${at}/${SIGNATURE} does not exist; nothing was changed`);
  const manifest = checkManifest(Buffer.from(manifestBytes), new TextDecoder().decode(signature), publicKey, { version });
  if (typeof manifest === "string") {
    if (oldShapeRelease(Buffer.from(manifestBytes), new TextDecoder().decode(signature), publicKey, version)) {
      throw new NoBinaryRelease(`the release v${version} ships no compiled server this installer runs (its signed ${MANIFEST} has the shape from before schema 1)`);
    }
    throw new Error(`${manifest}; nothing was changed`);
  }
  if (sources && (sources.server !== manifest.sources.server || sources.shared !== manifest.sources.shared)) {
    throw new NoBinaryRelease(`this checkout's server/ and shared/ are not the ones v${version} was built from (other git trees)`);
  }

  const stage = mkdtempSync(join(releases, ".stage-"));
  const name = `${version}-${randomBytes(4).toString("hex")}`;
  const native: string[] = [];
  let previous: string | null = null;
  try {
    writeFileSync(join(stage, binaryName(platform)), await checked(at, manifest.assets[platform], options.fetchFile), { mode: 0o755 });
    chmodSync(join(stage, binaryName(platform)), 0o755);
    writeFileSync(join(stage, DIST_ARCHIVE), await checked(at, manifest.dist, options.fetchFile));
    unpack(join(stage, DIST_ARCHIVE), join(stage, "dist"));
    rmSync(join(stage, DIST_ARCHIVE));
    writeFileSync(join(stage, MANIFEST), manifestBytes);
    writeFileSync(join(stage, SIGNATURE), signature);
    const build = ptyAssetFor(platform);
    const bin = join(stage, "bin");
    const release = { releases, at, version, publicKey, serverBytes: manifestBytes, fetchFile: options.fetchFile };
    if (build) {
      native.push(await installPty(bin, releases, at, manifest.pty[build], options));
      native.push(await installKeeper(bin, build, release));
    } else native.push("no Rust PTY host or ACP keeper on this platform");
    native.push(await installLauncher(bin, launcherAssetFor(platform), release));
    await options.inWindow?.();
    // the release bin names now: a server started from it may still run, so it stays until the next install
    try { previous = WINDOWS ? null : realpathSync(join(home, "bin")).split(/[/\\]/).at(-1)!; } catch { previous = null; }
    renameSync(stage, join(releases, name));
    if (!options.stage) {
      try {
        swap(home, name);
        remember(home, join(home, "bin", binaryName(platform)), manifest.assets[platform].sha256);
      } catch (error) {
        rmSync(join(releases, name), { recursive: true, force: true });
        throw error;
      }
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  // the releases that no longer run, never the one bin names; on Linux and macOS a server still running from one keeps
  // its open files
  const kept = new Set([name, previous, ...(options.stage?.keep ?? [])]);
  for (const old of readdirSync(releases).filter((entry) => !kept.has(entry) && !entry.startsWith("."))) {
    try { rmSync(join(releases, old), { recursive: true, force: true }); } catch {}
  }
  const where = options.stage ? join(releases, name) : current;
  return { installed: true, message: `installed Ovis ${version} (${releaseFile(platform)}, sha256 ${manifest.assets[platform].sha256}) in ${where}; ${native.join("; ")}`, binary, release: join(releases, name) };
}

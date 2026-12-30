/**
 * On-demand Chrome for Testing management for PCs without a system browser.
 * The manager only uses Google's official Chrome for Testing metadata and
 * download URLs. Installed browsers live under Ovis's state directory and are
 * swapped into place atomically after the archive has been extracted.
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { arch, platform } from "node:process";
import { basename, join } from "node:path";
import { refuseStateFolderEntry, stateSubfolder } from "../../platform/state-folder.ts";

export const CFT_VERSIONS_URL = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";
export const MANAGED_BROWSER_DIR = "browsers/chrome";
const MAX_ARCHIVE_BYTES = 500 * 1024 * 1024;
const VERSION = /^\d+\.\d+\.\d+\.\d+$/u;

type PlatformName = "linux64" | "linux-arm64" | "mac-arm64" | "mac-x64" | "win32" | "win64";
interface Download { readonly platform: PlatformName; readonly url: string }
interface Channel { readonly version: string; readonly downloads?: { readonly chrome?: readonly Download[] } }
interface Versions { readonly channels?: { readonly Stable?: Channel } }

export interface ManagedChromeMetadata {
  readonly version: string;
  readonly platform: PlatformName;
  readonly executable: string;
  readonly installed_at: string;
}

export class ManagedChromeError extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); }
}

type Fetcher = (input: string | URL, init?: RequestInit) => Promise<Response>;

export interface ManagedChromeOptions {
  readonly fetch?: Fetcher;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
  readonly unzip?: (archive: string, destination: string) => Promise<void>;
}

export const managedChromeRoot = (stateDir: string): string => join(stateDir, MANAGED_BROWSER_DIR);
const metadataPath = (root: string): string => join(root, "installed.json");

function targetPlatform(os: NodeJS.Platform = platform, cpu: string = arch): PlatformName | null {
  if (os === "linux") return cpu === "arm64" ? "linux-arm64" : cpu === "x64" ? "linux64" : null;
  if (os === "darwin") return cpu === "arm64" ? "mac-arm64" : cpu === "x64" ? "mac-x64" : null;
  if (os === "win32") return cpu === "x64" ? "win64" : cpu === "ia32" ? "win32" : null;
  return null;
}

function executableName(target: PlatformName): string {
  return target.startsWith("win") ? "chrome.exe" : target.startsWith("mac") ? "Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" : "chrome";
}

function executablePath(root: string, version: string, target: PlatformName): string {
  return join(root, version, executableName(target));
}

function readMetadata(root: string): ManagedChromeMetadata | null {
  try {
    const value = JSON.parse(readFileSync(metadataPath(root), "utf8")) as Partial<ManagedChromeMetadata>;
    if (typeof value.version !== "string" || !VERSION.test(value.version) || typeof value.platform !== "string" || typeof value.executable !== "string" || typeof value.installed_at !== "string") return null;
    return value as ManagedChromeMetadata;
  } catch { return null; }
}

/** Check the computed location. Metadata never chooses a path to run, inspect or remove. */
export function managedChromeInfo(stateDir: string, options: ManagedChromeOptions = {}): ManagedChromeMetadata | null {
  const target = targetPlatform(options.platform ?? platform, options.arch ?? arch), root = managedChromeRoot(stateDir);
  for (const folder of [join(stateDir, "browsers"), root]) {
    if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return null;
  }
  const metadata = readMetadata(root);
  if (!target || metadata?.platform !== target || metadata.executable !== executablePath(root, metadata.version, target)) return null;
  if (!lstatSync(join(root, metadata.version), { throwIfNoEntry: false })?.isDirectory()
    || !lstatSync(metadata.executable, { throwIfNoEntry: false })?.isFile()) return null;
  return metadata;
}

export function installedManagedChrome(stateDir: string, options: ManagedChromeOptions = {}): string | null {
  return managedChromeInfo(stateDir, options)?.executable ?? null;
}

async function withInstallLock<T>(stateDir: string, run: () => Promise<T>): Promise<T> {
  refuseStateFolderEntry(stateDir);
  const root = stateSubfolder(stateSubfolder(stateDir, "browsers"), "chrome");
  const lock = join(root, ".install-lock");
  try { mkdirSync(lock, { mode: 0o700 }); }
  catch (error) { throw new ManagedChromeError("Another managed Chrome installation is already in progress", { cause: error }); }
  try { return await run(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

async function unzipArchive(archive: string, destination: string): Promise<void> {
  const child = Bun.spawn(["unzip", "-q", archive, "-d", destination], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const stderr = await new Response(child.stderr).text();
  const code = await child.exited;
  if (code !== 0) throw new ManagedChromeError(`Could not extract the managed Chrome archive${stderr.trim() ? `: ${stderr.trim().slice(0, 300)}` : ""}`);
}

function findExecutable(root: string, target: PlatformName): string | null {
  const wanted = basename(executableName(target));
  const stack = [root];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;
    try { entries = readdirSync(current, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) stack.push(path);
      else if (entry.isFile() && entry.name === wanted) return path;
    }
  }
  return null;
}

async function downloadArchive(url: string, destination: string, get: Fetcher): Promise<void> {
  const response = await get(url);
  if (!response.ok || response.body === null) throw new ManagedChromeError(`Chrome for Testing download failed (${response.status})`);
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > MAX_ARCHIVE_BYTES) throw new ManagedChromeError("Chrome for Testing archive is too large");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_ARCHIVE_BYTES) throw new ManagedChromeError("Chrome for Testing archive is too large");
  writeFileSync(destination, bytes, { mode: 0o600 });
}

function chooseDownload(value: Versions, target: PlatformName): { version: string; url: string } {
  const channel = value.channels?.Stable;
  if (!channel || typeof channel.version !== "string" || !VERSION.test(channel.version)) throw new ManagedChromeError("Chrome for Testing metadata has no usable Stable version");
  const download = channel.downloads?.chrome?.find((item) => item.platform === target && typeof item.url === "string");
  if (!download) throw new ManagedChromeError(`Chrome for Testing has no Stable download for ${target}`);
  return { version: channel.version, url: download.url };
}

function removeOldVersions(root: string, keep: string): void {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.name === keep || !entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (VERSION.test(entry.name)) rmSync(join(root, entry.name), { recursive: true, force: true });
  }
}

/** Only Ovis's version folders and its record. Profiles live outside this directory. */
export async function removeManagedChrome(stateDir: string): Promise<void> {
  const root = managedChromeRoot(stateDir);
  if (!existsSync(root)) return;
  await withInstallLock(stateDir, async () => {
    removeOldVersions(root, "");
    rmSync(metadataPath(root), { force: true });
  });
}

/** Return the cached build offline unless explicitly asked to look for a newer Stable. */
export async function ensureManagedChrome(stateDir: string, options: ManagedChromeOptions & { readonly update?: boolean } = {}): Promise<string> {
  const target = targetPlatform(options.platform ?? platform, options.arch ?? arch);
  if (!target) throw new ManagedChromeError(`Chrome for Testing is not available for ${options.platform ?? platform}/${options.arch ?? arch}`);
  const root = managedChromeRoot(stateDir), existing = installedManagedChrome(stateDir, options);
  if (existing && !options.update) return existing;
  return withInstallLock(stateDir, async () => {
    const already = managedChromeInfo(stateDir, options);
    if (already && !options.update) return already.executable;
    const get = options.fetch ?? fetch, response = await get(CFT_VERSIONS_URL);
    if (!response.ok) throw new ManagedChromeError(`Chrome for Testing metadata failed (${response.status})`);
    const selected = chooseDownload(await response.json() as Versions, target);
    if (already && selected.version === already.version) return already.executable;
    const temporary = join(root, `.download-${crypto.randomUUID()}`), archive = join(temporary, "chrome.zip"), extracted = join(temporary, "extracted"), final = join(root, selected.version), executable = executablePath(root, selected.version, target);
    mkdirSync(extracted, { recursive: true, mode: 0o700 });
    let staged: string | undefined;
    try {
      await downloadArchive(selected.url, archive, get);
      await (options.unzip ?? unzipArchive)(archive, extracted);
      const found = findExecutable(extracted, target);
      if (!found) throw new ManagedChromeError("Chrome for Testing archive did not contain its browser executable");
      const sourceRoot = found.slice(0, found.length - executableName(target).length).replace(/[/\\]$/u, "");
      staged = join(root, `.install-${crypto.randomUUID()}`);
      renameSync(sourceRoot, staged);
      rmSync(final, { recursive: true, force: true });
      renameSync(staged, final);
      staged = undefined;
      if (!existsSync(executable)) throw new ManagedChromeError("Chrome for Testing installed without its expected executable");
      if (!target.startsWith("win")) chmodSync(executable, 0o700);
      const metadata: ManagedChromeMetadata = { version: selected.version, platform: target, executable, installed_at: new Date().toISOString() };
      const metadataTemp = `${metadataPath(root)}.${crypto.randomUUID()}.tmp`;
      writeFileSync(metadataTemp, JSON.stringify(metadata) + "\n", { mode: 0o600 });
      renameSync(metadataTemp, metadataPath(root));
      removeOldVersions(root, selected.version);
      return executable;
    } finally {
      if (staged !== undefined) rmSync(staged, { recursive: true, force: true });
      rmSync(temporary, { recursive: true, force: true });
    }
  });
}

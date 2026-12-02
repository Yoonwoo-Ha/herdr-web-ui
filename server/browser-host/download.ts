/**
 * Chrome for Testing for a PC's server browser (server/browser-host/host.ts) where the PC has no Chrome or Edge of its
 * own: downloaded once, when its owner asks for it in Settings, into the server's state folder, apart from every
 * browser of the user's.
 *
 * What is installed is what Google published, or nothing: the newest Stable build named by Google's own list, from
 * Google's own storage address only, over HTTPS without redirects, at most MAX_DOWNLOAD bytes, matching the MD5 and
 * length Google's storage states for it (x-goog-hash). Chrome for Testing carries no signature of Google's to check
 * besides (its Windows chrome.exe is unsigned, its Mac app only ad-hoc signed: measured on 158.0.8127.88). A download
 * that fails any of these leaves no trace; one that passes replaces the earlier one.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ChromeDownloadState } from "../../shared/protocol.ts";

export type { ChromeDownloadState };

export const CFT_LIST = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json";
/** a Stable build is about 200 MB; far over that is not one */
export const MAX_DOWNLOAD = 512 * 1024 ** 2;
/** how long a download may send nothing before it fails */
export const STALL_MS = 60_000;

export type CftPlatform = "linux64" | "linux-arm64" | "mac-arm64" | "mac-x64" | "win64";

/** the build for this PC, by its system and processor; null where Google publishes none */
export function cftPlatform(platform: string, arch: string): CftPlatform | null {
  if (platform === "linux") return arch === "x64" ? "linux64" : arch === "arm64" ? "linux-arm64" : null;
  if (platform === "darwin") return arch === "arm64" ? "mac-arm64" : arch === "x64" ? "mac-x64" : null;
  if (platform === "win32") return arch === "x64" ? "win64" : null;
  return null;
}

/** the program in the build's folder, by the folder its archive unpacks into */
export function cftProgram(platform: CftPlatform): string {
  const root = `chrome-${platform}`;
  if (platform.startsWith("mac")) return join(root, "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing");
  return join(root, platform === "win64" ? "chrome.exe" : "chrome");
}

/** the Stable build Google's list names for `platform`: its version and its archive, which is at Google's storage address or refused */
export function cftBuild(list: unknown, platform: CftPlatform): { version: string; url: string } {
  const stable = (list as { channels?: { Stable?: { version?: unknown; downloads?: { chrome?: unknown } } } } | null)?.channels?.Stable;
  const version = stable?.version;
  if (typeof version !== "string" || !/^\d{1,4}(\.\d{1,6}){3}$/.test(version)) throw new Error("Google's list of Chrome for Testing builds names no Stable version.");
  const url = `https://storage.googleapis.com/chrome-for-testing-public/${version}/${platform}/chrome-${platform}.zip`;
  const listed = Array.isArray(stable?.downloads?.chrome) && stable.downloads.chrome.some((row: unknown) => (row as { platform?: unknown; url?: unknown })?.platform === platform && (row as { url?: unknown }).url === url);
  if (!listed) throw new Error(`Google's list names no Chrome for Testing ${version} for ${platform} at Google's storage address.`);
  return { version, url };
}

/** the MD5 Google's storage states for an object (`x-goog-hash: crc32c=…, md5=…`), as base64; null when it states none */
export function storedMd5(headers: Headers): string | null {
  return /(?:^|,)\s*md5=([A-Za-z0-9+/]{22}==)\s*(?:,|$)/.exec(headers.get("x-goog-hash") ?? "")?.[1] ?? null;
}

export interface ChromeDownloadTools {
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** unpacks `archive` into the empty folder `into` */
  unpack(archive: string, into: string): Promise<void>;
}

const run = promisify(execFile);

/** the system's own unpackers: tar on Windows (10 and later have it), ditto on a Mac (it keeps the app's signature whole), unzip on Linux */
export async function unpack(archive: string, into: string): Promise<void> {
  if (process.platform === "win32") await run(join(process.env["SystemRoot"] ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", archive, "-C", into]);
  else if (process.platform === "darwin") await run("/usr/bin/ditto", ["-x", "-k", archive, into]);
  else {
    try {
      await run("unzip", ["-q", archive, "-d", into]);
    } catch (error) {
      throw new Error((error as { code?: unknown }).code === "ENOENT" ? "Unpacking the browser needs unzip on this PC: install it (for example `sudo apt install unzip`) and try again." : `The browser did not unpack: ${(error as Error).message}`);
    }
  }
}

interface Installed {
  version: string;
  platform: CftPlatform;
}

/** Chrome for Testing in `dir` (the server browser's folder): the one installed, and downloading it */
export class ChromeDownload {
  private status: ChromeDownloadState = { state: "idle" };
  private running: Promise<string> | null = null;
  private readonly home: string;
  private readonly record: string;

  constructor(dir: string, readonly platform: CftPlatform, private tools: ChromeDownloadTools = { fetch: (url, init) => fetch(url, init), unpack }, private stallMs = STALL_MS) {
    this.home = join(dir, "chrome-for-testing");
    this.record = join(this.home, "installed.json");
  }

  /** the program of the build installed here, while it is all there; null otherwise */
  installed(): string | null {
    let record: Installed;
    try {
      record = JSON.parse(readFileSync(this.record, "utf8")) as Installed;
    } catch {
      return null;
    }
    if (record.platform !== this.platform || typeof record.version !== "string" || !/^[\d.]+$/.test(record.version)) return null;
    const program = join(this.home, record.version, cftProgram(this.platform));
    return existsSync(program) ? program : null;
  }

  get state(): ChromeDownloadState {
    return this.status;
  }

  /** downloads and installs the build, or joins the download already running; resolves to its program. One installed stays: it may be running */
  start(): Promise<string> {
    const installed = this.installed();
    if (installed !== null) return Promise.resolve(installed);
    this.running ??= this.download().then((program) => {
      this.status = { state: "idle" };
      return program;
    }, (error: unknown) => {
      this.status = { state: "failed", error: error instanceof Error ? error.message : String(error) };
      throw error;
    }).finally(() => { this.running = null; });
    return this.running;
  }

  private async download(): Promise<string> {
    this.status = { state: "downloading", received: 0, total: 0 };
    const listed = await this.tools.fetch(CFT_LIST, { redirect: "error", signal: AbortSignal.timeout(30_000) });
    if (!listed.ok) throw new Error(`Google's list of Chrome for Testing builds did not answer (${listed.status}).`);
    const { version, url } = cftBuild(await listed.json(), this.platform);
    mkdirSync(this.home, { recursive: true, mode: 0o700 });
    const partial = join(this.home, `.partial-${process.pid}-${Date.now()}`);
    mkdirSync(partial);
    try {
      const archive = join(partial, "chrome.zip");
      await this.fetchArchive(url, archive);
      this.status = { state: "installing" };
      const unpacked = join(partial, "unpacked");
      mkdirSync(unpacked);
      await this.tools.unpack(archive, unpacked);
      const program = join(unpacked, cftProgram(this.platform));
      if (!existsSync(program)) throw new Error("The downloaded archive holds no browser.");
      const target = join(this.home, version);
      rmSync(target, { recursive: true, force: true });
      renameSync(unpacked, target);
      writeFileSync(`${this.record}.tmp`, JSON.stringify({ version, platform: this.platform } satisfies Installed));
      renameSync(`${this.record}.tmp`, this.record);
      // an earlier build, and what an earlier server left half done, go
      for (const name of readdirSync(this.home)) if (name !== version && name !== "installed.json" && join(this.home, name) !== partial) rmSync(join(this.home, name), { recursive: true, force: true });
      return join(target, cftProgram(this.platform));
    } finally {
      rmSync(partial, { recursive: true, force: true });
    }
  }

  private async fetchArchive(url: string, file: string): Promise<void> {
    // a download that sends nothing for stallMs ends as failed, so the owner can start it again
    const stalled = new AbortController();
    let timer = setTimeout(() => stalled.abort(), this.stallMs);
    try {
      const response = await this.tools.fetch(url, { redirect: "error", signal: stalled.signal });
      if (!response.ok || response.body === null) throw new Error(`Google's storage did not give the browser (${response.status}).`);
      const md5 = storedMd5(response.headers);
      const total = Number(response.headers.get("content-length"));
      if (md5 === null || !Number.isSafeInteger(total) || total <= 0) throw new Error("Google's storage did not state the browser's checksum and size.");
      if (total > MAX_DOWNLOAD) throw new Error(`The browser is larger than ${MAX_DOWNLOAD / 1024 ** 2} MB.`);
      const hash = createHash("md5");
      let received = 0;
      const counted = new Transform({
        transform: (chunk: Buffer, _encoding, done) => {
          clearTimeout(timer);
          timer = setTimeout(() => stalled.abort(), this.stallMs);
          received += chunk.byteLength;
          if (received > total) return done(new Error("The browser came larger than Google's storage said."));
          hash.update(chunk);
          this.status = { state: "downloading", received, total };
          done(null, chunk);
        },
      });
      // a failed write (a full disk) fails the download, as a failed read does
      await pipeline(Readable.fromWeb(response.body as unknown as WebReadableStream), counted, createWriteStream(file, { mode: 0o600 }), { signal: stalled.signal });
      if (received !== total) throw new Error("The download of the browser ended early.");
      if (hash.digest("base64") !== md5) throw new Error("The browser's checksum does not match the one Google's storage states.");
    } catch (error) {
      throw stalled.signal.aborted ? new Error(`The download of the browser stopped: nothing came for ${Math.round(this.stallMs / 1000)} s.`) : error;
    } finally {
      clearTimeout(timer);
    }
  }
}

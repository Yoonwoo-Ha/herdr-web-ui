import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { CFT_LIST, cftBuild, cftPlatform, cftProgram, ChromeDownload, type ChromeDownloadTools, MAX_DOWNLOAD, storedMd5 } from "./download.ts";

const VERSION = "158.0.8127.88";
const URL = `https://storage.googleapis.com/chrome-for-testing-public/${VERSION}/linux64/chrome-linux64.zip`;
const list = (url = URL, version = VERSION) => ({ channels: { Stable: { version, downloads: { chrome: [{ platform: "linux64", url }] } } } });
const ARCHIVE = new TextEncoder().encode("the archive's bytes");
const md5 = (bytes: Uint8Array) => createHash("md5").update(bytes).digest("base64");

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "ovis-cft-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** Google's list and storage, as fetch answers them; `unpack` lays out the build's folder as its archive would */
function tools(storage: { body?: Uint8Array<ArrayBuffer>; headers?: Record<string, string>; listed?: unknown } = {}): ChromeDownloadTools & { asked: string[] } {
  const body = storage.body ?? ARCHIVE;
  const asked: string[] = [];
  return {
    asked,
    fetch: async (url) => {
      asked.push(url);
      if (url === CFT_LIST) return Response.json(storage.listed ?? list());
      return new Response(body, { headers: storage.headers ?? { "content-length": String(body.byteLength), "x-goog-hash": `crc32c=mhZZug==, md5=${md5(body)}` } });
    },
    unpack: async (_archive, into) => {
      const program = join(into, cftProgram("linux64"));
      mkdirSync(dirname(program), { recursive: true });
      writeFileSync(program, "#!/bin/sh\n");
    },
  };
}

describe("Chrome for Testing for a PC without Chrome or Edge", () => {
  it("names the build Google publishes for each PC, and none where there is none", () => {
    expect(cftPlatform("linux", "x64")).toBe("linux64");
    expect(cftPlatform("darwin", "arm64")).toBe("mac-arm64");
    expect(cftPlatform("darwin", "x64")).toBe("mac-x64");
    expect(cftPlatform("win32", "x64")).toBe("win64");
    expect(cftPlatform("win32", "arm64")).toBeNull();
    expect(cftPlatform("freebsd", "x64")).toBeNull();
  });

  it("takes an archive from Google's storage address only, for a version that is one", () => {
    expect(cftBuild(list(), "linux64")).toEqual({ version: VERSION, url: URL });
    expect(() => cftBuild(list("https://evil.example/chrome-linux64.zip"), "linux64")).toThrow();
    expect(() => cftBuild(list(URL.replace("storage.googleapis.com", "storage.googleapis.com.evil.example")), "linux64")).toThrow();
    expect(() => cftBuild(list(URL, "../../158"), "linux64")).toThrow();
    expect(() => cftBuild(list(), "win64")).toThrow();
    expect(() => cftBuild(null, "linux64")).toThrow();
  });

  it("reads the MD5 Google's storage states, and none from a header without one", () => {
    expect(storedMd5(new Headers({ "x-goog-hash": "crc32c=mhZZug==, md5=1NeRJyTrZYnJ6vXpRgCh1w==" }))).toBe("1NeRJyTrZYnJ6vXpRgCh1w==");
    expect(storedMd5(new Headers({ "x-goog-hash": "crc32c=mhZZug==" }))).toBeNull();
    expect(storedMd5(new Headers())).toBeNull();
  });

  it("installs the build that matches Google's checksum, and finds it again from a new server", async () => {
    const fake = tools();
    const download = new ChromeDownload(dir, "linux64", fake);
    expect(download.installed()).toBeNull();
    const program = await download.start();
    expect(program).toBe(join(dir, "chrome-for-testing", VERSION, cftProgram("linux64")));
    expect(fake.asked).toEqual([CFT_LIST, URL]);
    expect(download.state).toEqual({ state: "idle" });
    expect(new ChromeDownload(dir, "linux64", fake).installed()).toBe(program);
    expect(readdirSync(join(dir, "chrome-for-testing")).sort()).toEqual([VERSION, "installed.json"]);
  });

  it("joins the download already running instead of starting another", async () => {
    const fake = tools();
    const download = new ChromeDownload(dir, "linux64", fake);
    const [first, second] = [download.start(), download.start()];
    expect(await first).toBe(await second);
    expect(fake.asked.filter((url) => url === URL)).toHaveLength(1);
  });

  it.each([
    ["a checksum that does not match", { headers: { "content-length": String(ARCHIVE.byteLength), "x-goog-hash": `md5=${md5(new TextEncoder().encode("other"))}` } }],
    ["no checksum stated", { headers: { "content-length": String(ARCHIVE.byteLength), "x-goog-hash": "crc32c=mhZZug==" } }],
    ["fewer bytes than stated", { headers: { "content-length": String(ARCHIVE.byteLength + 1), "x-goog-hash": `md5=${md5(ARCHIVE)}` } }],
    ["more than a build can be", { headers: { "content-length": String(MAX_DOWNLOAD + 1), "x-goog-hash": `md5=${md5(ARCHIVE)}` } }],
    ["an address off Google's storage", { listed: list("https://mirror.example/chrome-linux64.zip") }],
  ])("installs nothing and leaves no trace for %s", async (_case, storage) => {
    const download = new ChromeDownload(dir, "linux64", tools(storage));
    await expect(download.start()).rejects.toThrow();
    expect(download.state.state).toBe("failed");
    expect(download.installed()).toBeNull();
    const home = join(dir, "chrome-for-testing");
    expect(existsSync(home) ? readdirSync(home) : []).toEqual([]);
  });

  it("keeps the build it has, which may be running, instead of downloading another over it", async () => {
    const program = await new ChromeDownload(dir, "linux64", tools()).start();
    const again = tools();
    expect(await new ChromeDownload(dir, "linux64", again).start()).toBe(program);
    expect(again.asked).toEqual([]);
    expect(existsSync(program)).toBe(true);
  });

  it("fails a download that stops sending, so it can be started again", async () => {
    const stalling: ChromeDownloadTools = {
      ...tools(),
      fetch: async (url, init) => url === CFT_LIST ? Response.json(list()) : new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(ARCHIVE.slice(0, 4));
          init.signal?.addEventListener("abort", () => controller.error(init.signal!.reason));
        },
      }), { headers: { "content-length": String(ARCHIVE.byteLength), "x-goog-hash": `md5=${md5(ARCHIVE)}` } }),
    };
    const download = new ChromeDownload(dir, "linux64", stalling, 50);
    await expect(download.start()).rejects.toThrow(/nothing came/);
    expect(download.state.state).toBe("failed");
    expect(await new ChromeDownload(dir, "linux64", tools()).start()).toBe(join(dir, "chrome-for-testing", VERSION, cftProgram("linux64")));
  });
});

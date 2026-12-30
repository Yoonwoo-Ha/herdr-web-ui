import { expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { ensureManagedChrome, installedManagedChrome, managedChromeRoot, removeManagedChrome } from "./managed-chrome.ts";

it("downloads and installs the Stable Chrome for Testing build atomically", () => withTempDir("ovis-managed-chrome-", async (stateDir) => {
  const version = "140.0.7339.0", calls: string[] = [];
  const fetch = async (input: string | URL): Promise<Response> => {
    const url = String(input);
    calls.push(url);
    if (url.includes("last-known-good-versions")) return Response.json({ channels: { Stable: { version, downloads: { chrome: [{ platform: "linux64", url: "https://download.example/chrome.zip" }] } } } });
    return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-length": "3" } });
  };
  const unzip = async (_archive: string, destination: string): Promise<void> => {
    const folder = join(destination, "chrome-linux64");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "chrome"), "#!/bin/sh\n");
  };
  const executable = await ensureManagedChrome(stateDir, { fetch, unzip, platform: "linux", arch: "x64" });
  expect([executable.endsWith(`/browsers/chrome/${version}/chrome`), existsSync(executable), readFileSync(join(managedChromeRoot(stateDir), "installed.json"), "utf8")]).toMatchObject([true, true, expect.stringContaining(version)]);
  expect(calls).toEqual(["https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json", "https://download.example/chrome.zip"]);
  expect(installedManagedChrome(stateDir, { platform: "linux", arch: "x64" })).toBe(executable);
  expect(await ensureManagedChrome(stateDir, { fetch: async () => { throw new Error("must not fetch an installed browser"); }, unzip, platform: "linux", arch: "x64" })).toBe(executable);
}));

it("keeps the managed executable private on POSIX systems", () => withTempDir("ovis-managed-chrome-", async (stateDir) => {
  const executable = await ensureManagedChrome(stateDir, {
    platform: "linux", arch: "x64",
    fetch: async (input) => String(input).includes("last-known")
      ? Response.json({ channels: { Stable: { version: "140.0.7339.0", downloads: { chrome: [{ platform: "linux64", url: "https://download.example/chrome.zip" }] } } } })
      : Response.json({}),
    unzip: async (_archive, destination) => { const folder = join(destination, "chrome-linux64"); mkdirSync(folder, { recursive: true }); writeFileSync(join(folder, "chrome"), "chrome"); },
  });
  chmodSync(executable, 0o700);
  expect(statSync(executable).mode & 0o777).toBe(0o700);
}));

it("updates only when Stable changes, preserves the previous build on failure and removes only managed files", () => withTempDir("ovis-managed-update-", async (stateDir) => {
  let version = "143.0.0.1", downloads = 0, fail = false;
  const options = {
    platform: "linux" as const, arch: "x64",
    fetch: async (input: string | URL) => String(input).includes("last-known")
      ? Response.json({ channels: { Stable: { version, downloads: { chrome: [{ platform: "linux64", url: "https://download.example/chrome.zip" }] } } } })
      : new Response("archive", { status: fail ? 500 : 200 }),
    unzip: async (_: string, dir: string) => { downloads++; writeFileSync(join(dir, "chrome"), "chrome"); },
  };
  const first = await ensureManagedChrome(stateDir, options);
  const update = () => ensureManagedChrome(stateDir, { ...options, update: true });
  expect(await update()).toBe(first);
  expect(downloads).toBe(1);
  version = "144.0.0.1";
  fail = true;
  await expect(update()).rejects.toThrow("500");
  expect(installedManagedChrome(stateDir, options)).toBe(first);
  fail = false;
  const next = await update();
  expect([existsSync(first), existsSync(next), downloads]).toEqual([false, true, 2]);
  const profile = join(stateDir, "agent-browser");
  mkdirSync(profile);
  const record = join(managedChromeRoot(stateDir), "installed.json");
  writeFileSync(record, JSON.stringify({ version, platform: "linux64", executable: profile, installed_at: "now" }));
  expect(installedManagedChrome(stateDir, options)).toBeNull();
  await removeManagedChrome(stateDir);
  await removeManagedChrome(stateDir);
  expect([existsSync(profile), existsSync(next), existsSync(record)]).toEqual([true, false, false]);
}));

import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installServer } from "../../../../scripts/server-install.ts";
import { generateKeyPair } from "../../../../scripts/server-manifest.ts";
import { release } from "../../../../scripts/server-release.test-helpers.ts";
import { binaryUpdates, installedBinaryUpdates, installedHome, tagCommits } from "./binary-updates.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const scratch = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "ovis-binary-updates-")));
  dirs.push(dir);
  return dir;
};
const commit = (n: number) => String(n).repeat(40);
const client = (revision: string) => ({ "index.html": "<!doctype html>", "build.json": JSON.stringify({ revision, dirty: false }) });

it("reads each release tag's commit, an annotated tag's from its peeled line whichever comes first", () => {
  const listed = [
    `${commit(1)}\trefs/tags/v0.5.13`,
    `${commit(2)}\trefs/tags/v0.5.14`,
    `${commit(3)}\trefs/tags/v0.5.14^{}`,
    `${commit(4)}\trefs/tags/v0.5.15^{}`,
    `${commit(5)}\trefs/tags/v0.5.15`,
    "not a line",
  ].join("\n");
  expect(Object.fromEntries(tagCommits(listed))).toEqual({ "v0.5.13": commit(1), "v0.5.14": commit(3), "v0.5.15": commit(4) });
});

describe.skipIf(process.platform === "win32")("an installed binary's updates", () => {
  // install.sh's layout, from a signed release in a file:// folder: <home>/releases/<id>, and bin naming it
  async function installed() {
    const root = scratch();
    const releases = join(root, "release");
    const home = join(root, "ovis");
    const key = generateKeyPair();
    release(releases, "1.2.3", key.privateKeyPem, client(commit(1)));
    const first = await installServer({ home, version: "1.2.3", platform: "linux-x64", releases: `file://${releases}`, publicKey: key.publicKey });
    const tags = [`${commit(1)}\trefs/tags/v1.2.3`];
    const updates = binaryUpdates({ home, running: first.release, releases: `file://${releases}`, publicKey: key.publicKey, listTags: async () => tags.join("\n") });
    return { home, releases, key, tags, updates, running: first.release };
  }
  const signal = new AbortController().signal;

  it("finds its home only where install.sh's link names the release", async () => {
    const { home, running } = await installed();
    expect(installedHome(running)).toBe(home);
    expect(installedHome(join(home, "bin"))).toBe(home);
    rmSync(join(home, "bin"));
    expect(installedHome(running)).toBeNull();
    const plugin = join(scratch(), ".ovis", "server", "releases", "0.5.4-abcd");
    mkdirSync(plugin, { recursive: true });
    expect(installedHome(plugin)).toBeNull();
  });

  it("tells the release that runs by its manifest's version and its client's commit", async () => {
    const { updates, running } = await installed();
    expect(updates.running).toEqual({ directory: running, version: "1.2.3", revision: commit(1) });
  });

  it("offers the newest stable tag, and says whether its signed files are published yet", async () => {
    const { updates, tags, releases, key } = await installed();
    tags.push(`${commit(2)}\trefs/tags/v1.2.4`, `${commit(9)}\trefs/tags/beta/1.3.0-beta.1`);
    expect(await updates.latest(signal)).toEqual({ version: "1.2.4", revision: commit(2) });
    // a tag is pushed before its release's files are uploaded
    expect(await updates.ships("1.2.4", signal)).toBe(false);
    release(releases, "1.2.4", key.privateKeyPem, client(commit(2)));
    expect(await updates.ships("1.2.4", signal)).toBe(true);
    // a manifest that is there and fails its signature is no release to offer, and says so
    const other = generateKeyPair();
    release(releases, "1.2.5", other.privateKeyPem, client(commit(3)));
    // what is wrong with it is the console's; the app says that it is not to be trusted
    await expect(updates.ships("1.2.5", signal)).rejects.toMatchObject({ message: expect.stringContaining("The release v1.2.5 cannot be trusted: "),
      shown: "The release v1.2.5 cannot be trusted. Ovis's console or log on the PC says why." });
  });

  it("downloads an update beside the release that runs, leaving bin to the launcher", async () => {
    const { updates, releases, key, home } = await installed();
    const before = readlinkSync(join(home, "bin"));
    release(releases, "1.2.4", key.privateKeyPem, client(commit(2)));
    const staged = await updates.stage("1.2.4", commit(2), signal);
    expect(staged.fresh).toBe(true);
    expect(existsSync(join(staged.directory, "ovis-server"))).toBe(true);
    expect(readlinkSync(join(home, "bin"))).toBe(before);
  });

  it("keeps the release a rollback would run while an update is on trial", async () => {
    const { home, releases, key, running } = await installed();
    const previous = join(home, "releases", "1.2.2-aa");
    mkdirSync(previous);
    const onTrial = binaryUpdates({ home, running, rollback: previous, releases: `file://${releases}`, publicKey: key.publicKey, listTags: async () => "" });
    release(releases, "1.2.4", key.privateKeyPem, client(commit(2)));
    await onTrial.stage("1.2.4", commit(2), signal);
    expect(existsSync(previous)).toBe(true);
  });

  it("refuses, and removes, a download whose client was not built from the commit its tag names", async () => {
    const { updates, releases, key, home } = await installed();
    release(releases, "1.2.4", key.privateKeyPem, client(commit(7)));
    await expect(updates.stage("1.2.4", commit(2), signal)).rejects.toThrow("was not built from the commit its tag names");
    expect(readdirSync(join(home, "releases")).filter((name) => !name.startsWith(".")).map((name) => name.split("-")[0])).toEqual(["1.2.3"]);
  });

  it("is on only for install.sh's layout, compiled, off Windows, under a launcher that points its link", async () => {
    const { running } = await installed();
    const env = { OVIS_LAUNCHER_PROTOCOL: "2" };
    expect(installedBinaryUpdates(env, true, "linux", running)?.running.directory).toBe(running);
    expect(installedBinaryUpdates({ OVIS_LAUNCHER_PROTOCOL: "1" }, true, "linux", running)).toBeUndefined();
    expect(installedBinaryUpdates({}, true, "linux", running)).toBeUndefined();
    expect(installedBinaryUpdates(env, false, "linux", running)).toBeUndefined();
    expect(installedBinaryUpdates(env, true, "win32", running)).toBeUndefined();
    const notInstalled = join(scratch(), "server");
    mkdirSync(notInstalled);
    writeFileSync(join(notInstalled, "ovis-server"), "");
    expect(installedBinaryUpdates(env, true, "linux", notInstalled)).toBeUndefined();
  });
});

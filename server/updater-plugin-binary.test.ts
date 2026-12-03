import { afterEach, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { layout } from "../app/electron/src/children.ts";
import { BUNDLE_DIR, WINDOWS_BUNDLE_BASE } from "./remote-host.ts";
import { type BinaryUpdates, INSTALLED_BINARY_REASON, installedBinaryAt, PLUGIN_BINARY_REASON, pluginBinaryOf, type Release, Updater } from "./updater.ts";

// A herdr plugin checkout that scripts/plugin-launch.ts runs as the release's binary: the server's root is the release
// folder inside the checkout's .ovis/server, where git still finds the checkout. Settings must say the update runs
// through herdr, never that the source checkout should switch to main (following that builds a release the binary
// never runs), and nothing may be installed from the app.
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function pluginCheckout(): { checkout: string; root: string; stateDir: string } {
  const scratch = mkdtempSync(join(tmpdir(), "ovis-plugin-binary-"));
  dirs.push(scratch);
  const checkout = join(scratch, "checkout");
  mkdirSync(checkout);
  writeFileSync(join(checkout, "package.json"), '{"version":"0.5.4"}\n');
  const git = (...args: string[]) => Bun.spawnSync(["git", "-C", checkout, "-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { stdout: "ignore", stderr: "ignore" });
  git("init", "-q"); git("add", "-A"); git("commit", "-qm", "release"); git("checkout", "-q", "--detach");
  const root = join(checkout, ".ovis", "server", "releases", "0.5.4-abcd");
  mkdirSync(root, { recursive: true });
  return { checkout, root, stateDir: join(scratch, "state") };
}

it("marks only a compiled server under the plugin's launcher as the plugin's binary", () => {
  const { checkout } = pluginCheckout();
  expect(pluginBinaryOf(checkout, true)).toEqual({ checkout, version: "0.5.4" });
  expect(pluginBinaryOf(checkout, false)).toBeUndefined();
  expect(pluginBinaryOf(undefined, true)).toBeUndefined();
});

it("tells a plugin's compiled server to update through herdr, and offers no in-app update", async () => {
  const { checkout, root, stateDir } = pluginCheckout();
  const updater = new Updater({ root, stateDir, autoUpdate: false, pluginBinary: { checkout, version: "0.5.4" }, publish() {}, activate: async () => {} });
  await updater.initialize();
  expect(updater.status.managed).toBe(false);
  expect(updater.status.current_version).toBe("0.5.4");
  expect(updater.status.blocked_reason).toBe(PLUGIN_BINARY_REASON);
  expect(PLUGIN_BINARY_REASON).toContain("herdr plugin update");
  expect(updater.status.blocked_reason).not.toContain("main");
});

it("tells a compiled server the installers put in place to run the installer again, never to switch to a Git checkout", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "ovis-installed-binary-"));
  dirs.push(scratch);
  const root = join(scratch, ".local", "share", "ovis", "releases", "0.5.4-abcd");
  mkdirSync(root, { recursive: true });
  // the signed manifest the installer checked the binary against stays beside it, and names the version
  writeFileSync(join(root, "ovis-server.json"), '{\n  "schema": 1,\n  "version": "0.5.4"\n}\n');
  const updater = new Updater({ root, stateDir: join(scratch, "state"), autoUpdate: false, installedBinary: installedBinaryAt(root, true), publish() {}, activate: async () => {} });
  await updater.initialize();
  expect(updater.status.managed).toBe(false);
  expect(updater.status.current_version).toBe("0.5.4");
  expect(updater.status.blocked_reason).toBe(INSTALLED_BINARY_REASON);
  expect(INSTALLED_BINARY_REASON).toContain("curl -fsSL https://ovis.sh/install.sh | sh");
  expect(INSTALLED_BINARY_REASON).toContain("irm https://ovis.sh/install.ps1 | iex");
});

it("takes an installed server's version only from a small regular ovis-server.json that names a release's", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "ovis-installed-manifest-"));
  dirs.push(scratch);
  const valid = '{"schema":1,"version":"0.5.4"}\n';
  const versionOf = async (name: string, place: (manifest: string) => void) => {
    const root = join(scratch, name, ".local", "share", "ovis", "releases", "0.5.4-abcd");
    mkdirSync(root, { recursive: true });
    place(join(root, "ovis-server.json"));
    const updater = new Updater({ root, stateDir: join(scratch, name, "state"), autoUpdate: false, installedBinary: installedBinaryAt(root, true), publish() {}, activate: async () => {} });
    await updater.initialize();
    return updater.status.current_version;
  };
  // larger than any manifest: read whole, it would bloat the server at every start
  expect(await versionOf("huge", (manifest) => writeFileSync(manifest, `{"schema":1,"version":"0.5.4","pad":"${"x".repeat(3_000_000)}"}`))).toBeNull();
  // whatever string the file holds would otherwise be reported as the version
  expect(await versionOf("garbage", (manifest) => writeFileSync(manifest, '{"schema":1,"version":"<img src=x onerror=alert(1)>"}'))).toBeNull();
  // a FIFO holds a synchronous read until a writer comes: this one has a writer, so a read that waits takes its version
  const writers: ReturnType<typeof Bun.spawn>[] = [];
  try {
    const fifo = await versionOf("fifo", (manifest) => {
      if (spawnSync("mkfifo", [manifest]).status === 0) writers.push(Bun.spawn(["sh", "-c", 'printf "%s" "$1" > "$2"', "sh", valid, manifest], { stdout: "ignore", stderr: "ignore" }));
    });
    if (writers.length > 0) expect(fifo).toBeNull();
  } finally { for (const writer of writers) writer.kill(); }
  expect(await versionOf("release", (manifest) => writeFileSync(manifest, valid))).toBe("0.5.4");
});

// An installed binary under a launcher that points its link (server/binary-updates.ts): its releases come from tags, and
// an install hands the downloaded release to the launcher.
function installedUpdates(latest: { version: string; revision: string } | null, options: { ships?: boolean; fresh?: boolean } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "ovis-binary-updater-"));
  dirs.push(scratch);
  const staged = join(scratch, "ovis", "releases", "0.5.15-ab");
  const binary: BinaryUpdates = {
    running: { directory: join(scratch, "ovis", "releases", "0.5.14-ab"), version: "0.5.14", revision: "1".repeat(40) },
    latest: async () => latest,
    ships: async () => options.ships ?? true,
    stage: async () => { mkdirSync(staged, { recursive: true }); return { directory: staged, fresh: options.fresh ?? true }; },
  };
  const handed: Release[] = [];
  const make = (activate: (release: Release) => Promise<void>) =>
    new Updater({ root: join(scratch, "ovis", "bin"), stateDir: join(scratch, "state"), autoUpdate: false, binary, publish() {}, activate: (release) => { handed.push(release); return activate(release); } });
  return { scratch, staged, handed, make };
}

it("offers an installed binary's newer release once its files are published, and hands the download to the launcher", async () => {
  const { staged, handed, make } = installedUpdates({ version: "0.5.15", revision: "2".repeat(40) });
  const updater = make(async () => {});
  await updater.initialize();
  expect(updater.status).toMatchObject({ managed: true, current_version: "0.5.14", current_revision: "1".repeat(40), blocked_reason: null });
  await updater.request("check");
  expect(updater.status).toMatchObject({ available: true, latest_version: "0.5.15", latest_revision: "2".repeat(40), error: null });
  await updater.request("install", true, "2".repeat(40));
  expect(handed).toEqual([expect.objectContaining({ directory: staged, revision: "2".repeat(40), previous_version: "0.5.14" })]);
});

it("offers an installed binary no release that is not newer, nor one whose files are not published yet", async () => {
  for (const [latest, ships] of [[{ version: "0.5.14", revision: "1".repeat(40) }, true], [{ version: "0.5.13", revision: "3".repeat(40) }, true], [{ version: "0.5.15", revision: "2".repeat(40) }, false], [null, true]] as const) {
    const updater = installedUpdates(latest, { ships }).make(async () => {});
    await updater.initialize();
    await updater.request("check");
    expect(updater.status.available).toBe(false);
    expect(updater.status.error).toBeNull();
  }
});

it("ends an installed binary's check when the install it started is cancelled", async () => {
  const { make } = installedUpdates({ version: "0.5.15", revision: "2".repeat(40) });
  const updater = make(async () => {});
  // a listing that answers only when it is aborted, as a git ls-remote held up by the network
  updater.options.binary!.latest = (signal) => new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  await updater.initialize();
  const install = updater.request("install", true, "2".repeat(40), "install-1");
  expect(updater.status.phase).toBe("checking");
  expect(updater.cancel("install-1")).toBe(true);
  await install;
  expect(updater.status).toMatchObject({ phase: "error", error_code: "update_cancelled" });
});

it("removes and remembers a download the launcher did not start, but never the release the install's link names", async () => {
  for (const fresh of [true, false]) {
    const { scratch, staged, make } = installedUpdates({ version: "0.5.15", revision: "2".repeat(40) }, { fresh });
    const updater = make(async () => { throw new Error("The launcher did not start the update: no"); });
    await updater.initialize();
    await updater.request("check");
    await updater.request("install", true, "2".repeat(40));
    expect(updater.status.phase).toBe("error");
    expect(existsSync(staged)).toBe(!fresh);
    expect(JSON.parse(readFileSync(join(scratch, "state", "failed.json"), "utf8"))).toEqual({ revision: "2".repeat(40) });
  }
});

it("knows where the installers put a compiled server, and nothing else for one", () => {
  expect(installedBinaryAt("/home/me/.local/share/ovis/releases/0.5.4-abcd", true)).toBe(true);
  expect(installedBinaryAt("C:\\Users\\me\\AppData\\Local\\ovis\\bin", true)).toBe(true);
  expect(installedBinaryAt("/home/me/.local/share/ovis/releases/0.5.4-abcd", false)).toBe(false);
  expect(installedBinaryAt("/home/me/plugins/checkout/.ovis/server/releases/0.5.4-abcd", true)).toBe(false);
  expect(installedBinaryAt("/Applications/Ovis.app/Contents/Resources/server", true)).toBe(false);
  // the desktop app runs <resources>/server/ovis-server (app/electron/src/children.ts layout), on every platform
  for (const resources of ["/opt/Ovis/resources", "C:\\Users\\me\\AppData\\Local\\Programs\\Ovis\\resources", "/tmp/.mount_OvisAb12/resources"]) {
    expect(installedBinaryAt(layout(resources).server, true)).toBe(false);
  }
  // a remote bundle runs from ~/<BUNDLE_DIR>, or %LOCALAPPDATA%\herdr-web-ui\remote-v<N> on Windows (server/remote-host.ts)
  expect(installedBinaryAt(join("/home/me", BUNDLE_DIR), true)).toBe(false);
  expect(installedBinaryAt(`${WINDOWS_BUNDLE_BASE.replace("$env:LOCALAPPDATA", "C:\\Users\\me\\AppData\\Local")}\\remote-v47`, true)).toBe(false);
});

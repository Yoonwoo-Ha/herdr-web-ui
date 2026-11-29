import { afterAll, describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { previousInstallers } from "./keeper-compat.test-helpers.ts";
import { LAUNCHER_ASSETS, launcherFile } from "./release-assets.ts";
import { installServer } from "./server-install.ts";
import { DIST_ARCHIVE, generateKeyPair, PTY_ASSETS, RELEASE_PUBLIC_KEY, releaseFile, SERVER_PLATFORMS, signManifest, writeManifest } from "./server-manifest.ts";

const scratch = mkdtempSync(join(tmpdir(), "ovis-launcher-install-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const key = generateKeyPair();
const host = '#!/bin/sh\n[ "$#" != 0 ] && exit 0\necho "pty-sidecar: usage: fixture" >&2\nexit 2\n';
const keeper = '#!/bin/sh\necho "Usage: ovis-acp-keeper ROOT" >&2\nexit 2\n';
const version = "1.2.3";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const shellFrom = (checkout: string) => readFileSync(join(checkout, "install.sh"), "utf8")
  .replace(`RELEASE_PUBLIC_KEY="${RELEASE_PUBLIC_KEY}"`, `RELEASE_PUBLIC_KEY="${key.publicKey}"`)
  .replace(/\nmain "\$@"\n$/, "\n");
const installer = shellFrom(join(import.meta.dir, ".."));
const pinned = await previousInstallers(scratch);

const STATES = ["good", "repair", "old release", "missing", "wrong hash", "wrong program", "edited manifest", "bad signature", "missing signature", "wrong version", "wrong server", "noncanonical", "wrong platform file"] as const;
type State = typeof STATES[number];

function release(root: string, launcher: string, state: State): string {
  const dir = join(root, `v${version}`);
  mkdirSync(dir);
  for (const platform of SERVER_PLATFORMS) writeFileSync(join(dir, releaseFile(platform)), "#!/bin/sh\necho running\n");
  for (const build of PTY_ASSETS) {
    writeFileSync(join(dir, `ovis-pty-sidecar-${build}`), host);
    writeFileSync(join(dir, `ovis-acp-keeper-${build}`), keeper);
  }
  if (state !== "old release") for (const build of LAUNCHER_ASSETS) writeFileSync(join(dir, launcherFile(build)), state === "wrong program" ? keeper : launcher);
  writeFileSync(join(root, "index.html"), "<title>Ovis</title>");
  expect(Bun.spawnSync(["tar", "-czf", join(dir, DIST_ARCHIVE), "-C", root, "index.html"]).exitCode).toBe(0);
  writeManifest(dir, { version, sources: { server: "a".repeat(40), shared: "b".repeat(40) } });
  signManifest(dir, key.privateKeyPem);
  const side = join(dir, "ovis-launcher-server.json");
  if (state === "edited manifest") writeFileSync(side, `${readFileSync(side, "utf8")} `);
  if (state === "bad signature") writeFileSync(`${side}.sig`, readFileSync(join(dir, "ovis-server.json.sig")));
  if (state === "missing signature") rmSync(`${side}.sig`);
  if (["wrong version", "wrong server", "noncanonical", "wrong platform file"].includes(state)) {
    const raw = readFileSync(side, "utf8");
    writeFileSync(side, state === "wrong version" ? raw.replace(version, "1.2.2")
      : state === "wrong server" ? raw.replace(/"serverSha256": "[a-f0-9]{64}"/, `"serverSha256": "${"0".repeat(64)}"`)
      : state === "wrong platform file" ? raw.replace('ovis-launcher-linux-arm64"', 'ovis-launcher-linux-x64"') : `${raw}\n`);
    signManifest(dir, key.privateKeyPem);
  }
  if (state === "missing") rmSync(join(dir, "ovis-launcher-linux-x64"));
  if (state === "wrong hash") writeFileSync(join(dir, "ovis-launcher-linux-x64"), launcher.replace("PLAN", "FAKE"));
  return dir;
}

describe.skipIf(process.platform === "win32")("optional Ovis launcher in a signed server installation", () => {
  for (const [via, shell, install, old] of [
    ["shell", installer, installServer, null], ["plugin", null, installServer, null],
    ...pinned.flatMap((previous) => [
      [`${previous.tag} shell reading a new release`, shellFrom(previous.dir), previous.install, previous],
      [`${previous.tag} plugin reading a new release`, null, previous.install, previous],
    ] as const),
  ] as const) {
    it.each<State>(old ? ["good"] : [...STATES])(`${via}: %s launcher never takes down the server, PTY host or keeper`, async (state) => {
      const root = mkdtempSync(join(scratch, "pc-"));
      const launcher = `#!/bin/sh\n: > "${join(root, "ran")}"\necho "Usage: ovis-launcher PLAN-COMMAND" >&2\nexit 2\n`;
      const dir = release(root, launcher, state);
      const releases = pathToFileURL(root).href;
      const home = join(root, ".local/share/ovis");
      const perform = async (fresh: boolean) => {
        if (shell) {
          if (!Bun.which("node") && !existsSync(join(root, "node"))) fs.symlinkSync(process.execPath, join(root, "node"));
          const result = Bun.spawnSync(["sh", "-c", `${shell}\nos=linux; arch=x64; platform=linux-x64; install_binary ${version}`],
            { env: { HOME: root, PATH: `${root}:${process.env["PATH"]}`, TMPDIR: tmpdir(), OVIS_RELEASES_URL: releases } });
          expect(result.exitCode, result.stderr.toString()).toBe(0);
        } else {
          expect((await install({ home, releases, version, publicKey: key.publicKey, platform: "linux-x64" })).installed).toBe(fresh);
        }
      };
      await perform(true);
      const bin = join(home, "bin");
      expect(Bun.spawnSync([join(bin, "ovis-server")]).stdout.toString()).toBe("running\n");
      expect(readFileSync(join(bin, "bin/ovis-pty-sidecar"), "utf8")).toBe(host);
      if (!old) expect(readFileSync(join(bin, "bin/ovis-acp-keeper"), "utf8")).toBe(keeper);
      const installed = join(bin, "bin/ovis-launcher");
      const wanted = !old && (state === "good" || state === "repair");
      expect(existsSync(join(root, "ran"))).toBe(wanted);
      if (wanted) {
        expect(JSON.parse(readFileSync(`${installed}.json`, "utf8"))).toEqual({ sha256: sha256(launcher), version });
      } else {
        expect(existsSync(installed)).toBe(false);
        expect(existsSync(`${installed}.json`)).toBe(false);
      }
      expect(fs.readdirSync(join(home, "releases")).filter((name) => name.startsWith("."))).toEqual([]);
      if (state === "repair") {
        const serverInode = fs.statSync(join(bin, "ovis-server")).ino;
        rmSync(join(dir, releaseFile("linux-x64"))); // a launcher repair cannot download the server again
        for (const damage of ["missing", "bad bytes", "bad record"]) {
          if (damage === "missing") rmSync(installed);
          else if (damage === "bad bytes") writeFileSync(installed, "wrong");
          else writeFileSync(`${installed}.json`, "{}");
          await perform(false);
          expect(readFileSync(installed, "utf8")).toBe(launcher);
          expect(JSON.parse(readFileSync(`${installed}.json`, "utf8")).sha256).toBe(sha256(launcher));
          expect(fs.statSync(join(bin, "ovis-server")).ino).toBe(serverInode);
        }
      }
    });
  }

  it.each([["shell", installer], ["plugin", null]] as const)("%s reading a release from before the launcher (no companion) installs the server, PTY host and keeper as before", async (_via, shell) => {
    const root = mkdtempSync(join(scratch, "old-"));
    const launcher = '#!/bin/sh\necho "Usage: ovis-launcher X" >&2\nexit 2\n';
    release(root, launcher, "old release");
    const home = join(root, ".local/share/ovis");
    if (shell) {
      const result = Bun.spawnSync(["sh", "-c", `${shell}\nos=linux; arch=x64; platform=linux-x64; install_binary ${version}`],
        { env: { HOME: root, PATH: process.env["PATH"], TMPDIR: tmpdir(), OVIS_RELEASES_URL: pathToFileURL(root).href } });
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      expect(result.stdout.toString()).toContain("no verified ovis-launcher-server.json for this release");
    } else {
      const result = await installServer({ home, releases: pathToFileURL(root).href, version, publicKey: key.publicKey, platform: "linux-x64" });
      expect(result.message).toContain("no ovis-launcher-server.json in this release");
    }
    expect(Bun.spawnSync([join(home, "bin/ovis-server")]).stdout.toString()).toBe("running\n");
    expect(readFileSync(join(home, "bin/bin/ovis-acp-keeper"), "utf8")).toBe(keeper);
    expect(existsSync(join(home, "bin/bin/ovis-launcher"))).toBe(false);
  });

  it("a Windows install takes ovis-launcher-windows-x64.exe as bin/ovis-launcher.exe with its record", async () => {
    const root = mkdtempSync(join(scratch, "windows-"));
    const launcher = '#!/bin/sh\necho "Usage: ovis-launcher PLAN-COMMAND" >&2\nexit 2\n';
    release(root, launcher, "good");
    const home = join(root, "ovis");
    const result = await installServer({ home, releases: pathToFileURL(root).href, version, publicKey: key.publicKey, platform: "windows-x64" });
    expect(result.message).toContain("the Ovis launcher checked against ovis-launcher-server.json");
    expect(result.message).toContain("no Rust PTY host or ACP keeper on this platform");
    expect(readFileSync(join(home, "bin/bin/ovis-launcher.exe"), "utf8")).toBe(launcher);
    expect(JSON.parse(readFileSync(join(home, "bin/bin/ovis-launcher.exe.json"), "utf8"))).toEqual({ sha256: sha256(launcher), version });
    expect(existsSync(join(home, "bin/bin/ovis-pty-sidecar"))).toBe(false);
  });
});

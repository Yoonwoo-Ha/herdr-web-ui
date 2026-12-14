import { afterEach, describe, expect, it } from "bun:test";

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateKeyPair, DIST_ARCHIVE, PTY_ASSETS, ptyFile, releaseFile, signManifest } from "./server-manifest.ts";
import { cleanDirs, oldShape, pc, PLATFORM, release, sha256, snapshot } from "./install-binary.fixture.ts";

afterEach(cleanDirs);

describe.skipIf(process.platform === "win32")("install.sh binary install PTY & fallbacks", () => {
  it("takes releases only from https:// or a file:// folder", () => {
    const { run } = pc();
    for (const url of ["http://mirror.example/ovis", "ftp://mirror.example", "/srv/release"]) {
      const result = run("install_binary 1.2.3", { OVIS_RELEASES_URL: url });
      expect(result.code).not.toBe(0);
      expect(result.out).toContain("OVIS_RELEASES_URL");
    }
  });

  it("leaves a working install when it is killed between the download and the rename, and the next run finishes", () => {
    const { releases, key, run, standIn, dropStandIn, binary, ovis } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    expect(run("install_binary 1.2.3").code).toBe(0);
    const kept = sha256(binary);
    release(releases, "1.2.4", key.privateKeyPem);
    // tar unpacks the client once both downloads have been checked: killed there, nothing has been renamed yet
    standIn("tar", 'kill -9 "$INSTALLER_PID"; exit 1');
    const killed = run("INSTALLER_PID=$$; export INSTALLER_PID; install_binary 1.2.4");
    expect(killed.signal).toBe("SIGKILL");
    expect(sha256(binary)).toBe(kept);
    expect(Bun.spawnSync([binary, "plugin", "status"]).stdout.toString()).toContain("ovis-server 1.2.3 plugin status");
    dropStandIn("tar");
    const next = run("install_binary 1.2.4");
    expect(next.code).toBe(0);
    expect(Bun.spawnSync([binary]).stdout.toString()).toContain("ovis-server 1.2.4");
    expect(readdirSync(join(ovis, "releases")).filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("does not take an openssl that verifies anything: it checks a signature that must fail too, then uses node", () => {
    const { releases, key, run, standIn } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    standIn("openssl", 'case "$1" in pkeyutl) echo "Signature Verified Successfully"; exit 0 ;; *) exec /usr/bin/openssl "$@" ;; esac');
    const result = run("install_binary 1.2.3");
    expect(result.code).toBe(0);
    // node on the PATH, or (a PC with none, such as macOS out of the box) the official Node build fetched for the check
    expect(result.out).toMatch(/checked the signature with (node|Node v\d)/);
    const corrupt = pc();
    const dir = release(corrupt.releases, "1.2.3", corrupt.key.privateKeyPem);
    signManifest(dir, generateKeyPair().privateKeyPem);
    corrupt.standIn("openssl", 'case "$1" in pkeyutl) echo "Signature Verified Successfully"; exit 0 ;; *) exec /usr/bin/openssl "$@" ;; esac');
    expect(corrupt.run("install_binary 1.2.3").code).not.toBe(0);
  });

  it("picks the binary for a release that ships it, the newest in a file:// folder, and the source path otherwise", () => {
    const { releases, key, run, home } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    release(releases, "1.10.0", key.privateKeyPem);
    mkdirSync(join(releases, "v1.9.9"));
    const pick = (env: Record<string, string> = {}) => run('pick_install; echo "PICKED binary=$binary version=${version:-} ref=$ref"', { PATH: `${join(home, "no-herdr")}:/usr/bin:/bin`, ...env }).out;
    expect(pick()).toContain("PICKED binary=1 version=1.10.0 ref=v1.10.0");
    expect(pick({ OVIS_REF: "v1.2.3" })).toContain("PICKED binary=1 version=1.2.3");
    const old = pick({ OVIS_REF: "v1.9.9" });
    expect(old).toContain("ships no compiled server, so it is installed from source");
    expect(old).toContain("PICKED binary=0");
    expect(pick({ OVIS_REF: "main" })).toContain("PICKED binary=0");
    expect(pick({ OVIS_FROM_SOURCE: "1" })).toContain("PICKED binary=0");
    expect(pick({ OVIS_RELEASES_URL: "http://mirror.example" })).toContain("OVIS_RELEASES_URL must be");
  });

  it("writes an ovis command that runs the installed binary with no Bun on the PATH", () => {
    const { releases, key, run, home, ovis } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    expect(run("install_binary 1.2.3").code).toBe(0);
    const launcher = join(home, "ovis");
    expect(run(`launcher_text > "${launcher}" && chmod 755 "${launcher}"`).code).toBe(0);
    const result = Bun.spawnSync([launcher, "status", "--json"], { env: { HOME: home, PATH: "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" });
    expect(result.stdout.toString()).toBe("ovis-server 1.2.3 plugin status --json\n");
    expect(result.exitCode).toBe(0);
    expect(Bun.spawnSync(["find", ovis, "-name", "*.ts"]).stdout.toString()).toBe("");
  });

  it("installs again a release whose client went missing, and brings the client back", () => {
    const { releases, key, run, ovis } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    expect(run("install_binary 1.2.3").code).toBe(0);
    rmSync(join(ovis, "bin", "dist", "index.html"));
    const again = run("install_binary 1.2.3");
    expect(again.code).toBe(0);
    expect(again.out).toContain("installed Ovis 1.2.3");
    expect(readFileSync(join(ovis, "bin", "dist", "index.html"), "utf8")).toContain("1.2.3");
  });

  it("gives the installed binary a PATH with ~/.local/bin, where the installer puts herdr", () => {
    const { releases, key, run, home, ovis } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    expect(run("install_binary 1.2.3").code).toBe(0);
    mkdirSync(join(home, ".local", "bin"), { recursive: true });
    writeFileSync(join(home, ".local", "bin", "herdr"), "#!/bin/sh\n", { mode: 0o755 });
    const binary = realpathSync(join(ovis, "bin", "ovis-server"));
    rmSync(binary);
    writeFileSync(binary, "#!/bin/sh\ncommand -v herdr || echo none\n", { mode: 0o755 });
    const launcher = join(home, "ovis");
    expect(run(`launcher_text > "${launcher}" && chmod 755 "${launcher}"`).code).toBe(0);
    const result = Bun.spawnSync([launcher, "status"], { env: { HOME: home, PATH: "/usr/bin:/bin" }, stdout: "pipe", stderr: "pipe" });
    expect(result.stdout.toString().trim()).toBe(join(home, ".local", "bin", "herdr"));
  });

  it("runs only the PTY host the signed manifest names, whatever ovis-pty-sidecar.json says", () => {
    const { releases, key, run, ovis, home } = pc();
    const ranAt = join(home, "host-ran");
    const dir = release(releases, "1.2.3", key.privateKeyPem, `#!/bin/sh\n: > "${ranAt}"\n[ $# -gt 0 ] && exit 0\necho "pty-sidecar: usage: ovis-pty-sidecar" >&2\nexit 2\n`);
    const host = join(dir, ptyFile(PLATFORM.startsWith("darwin") ? "darwin-universal" : PLATFORM as "linux-x64"));
    // the unsigned manifest of the hosts names another file's hash: it is not read
    writeFileSync(join(dir, "ovis-pty-sidecar.json"), JSON.stringify({ version: "1.2.3", crate: "c".repeat(40), assets: {} }));
    const result = run("install_binary 1.2.3");
    expect(result.code, result.out).toBe(0);
    expect(existsSync(ranAt), result.out).toBe(true);
    expect(sha256(join(ovis, "bin", "bin", "ovis-pty-sidecar"))).toBe(sha256(host));
    expect(JSON.parse(readFileSync(join(ovis, "bin", "bin", "ovis-pty-sidecar.json"), "utf8"))).toEqual({ sha256: sha256(host), version: "1.2.3" });
  });

  it("repairs an incomplete PTY host on a same-version install without replacing the server or client", () => {
    const { releases, key, run, ovis, binary } = pc();
    const dir = release(releases, "1.2.3", key.privateKeyPem, '#!/bin/sh\n[ "$#" -gt 0 ] && exit 0\necho "pty-sidecar: usage:" >&2\nexit 2\n');
    const asset = join(dir, ptyFile(PLATFORM.startsWith("darwin") ? "darwin-universal" : PLATFORM as "linux-x64"));
    const bytes = readFileSync(asset);
    rmSync(asset);
    const install = () => run("install_binary 1.2.3");
    expect(install().code).toBe(0);
    const server = realpathSync(binary), ino = lstatSync(binary).ino;
    const host = join(ovis, "bin", "bin", "ovis-pty-sidecar");
    expect(existsSync(host)).toBe(false);
    rmSync(join(dir, releaseFile(PLATFORM)));
    rmSync(join(dir, DIST_ARCHIVE));
    writeFileSync(asset, Buffer.alloc(bytes.length));
    expect(install().code).toBe(0);
    expect(existsSync(host)).toBe(false);
    expect(existsSync(host + ".json")).toBe(false);
    writeFileSync(asset, bytes);
    const signature = join(ovis, "bin", "ovis-server.json.sig");
    const signed = readFileSync(signature);
    writeFileSync(signature, Buffer.alloc(64).toString("base64") + "\n");
    expect(install().code).toBe(0);
    expect(existsSync(host)).toBe(false);
    writeFileSync(signature, signed);
    const fixed = install();
    expect(fixed.code, fixed.out).toBe(0);
    expect(readFileSync(host)).toEqual(bytes);
    rmSync(asset);
    rmSync(host + ".json");
    const offline = install();
    expect(offline.code, offline.out).toBe(0);
    expect(JSON.parse(readFileSync(host + ".json", "utf8"))).toEqual({ sha256: sha256(host), version: "1.2.3" });
    expect(realpathSync(binary)).toBe(server);
    expect(lstatSync(binary).ino).toBe(ino);
    expect(readFileSync(join(ovis, "bin/dist/index.html"), "utf8")).toContain("1.2.3");
    expect(readdirSync(join(ovis, "releases")).filter(name => name.startsWith("."))).toEqual([]);
  });

  it("never runs a PTY host other than the one the signed manifest names, and installs the server without it", () => {
    const { releases, key, run, ovis, home } = pc();
    const ranAt = join(home, "host-ran");
    const signed = (marker: string) => `#!/bin/sh\n: > "${marker}"\n[ $# -gt 0 ] && exit 0\necho "pty-sidecar: usage: ovis-pty-sidecar" >&2\nexit 2\n`;
    const dir = release(releases, "1.2.3", key.privateKeyPem, signed(join(home, "host-RAN")));
    // a mirror's host of the very same size: it would run, and say so, were it taken
    for (const build of PTY_ASSETS) writeFileSync(join(dir, ptyFile(build)), signed(ranAt), { mode: 0o755 });
    expect(signed(ranAt).length).toBe(signed(join(home, "host-RAN")).length);
    const result = run("install_binary 1.2.3");
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain("does not match its SHA-256 and size in ovis-server.json, so it is not run");
    expect(existsSync(ranAt)).toBe(false);
    expect(existsSync(join(ovis, "bin", "bin", "ovis-pty-sidecar"))).toBe(false);
    expect(existsSync(join(ovis, "bin", "ovis-server"))).toBe(true);
  });

  it("installs from source a release whose signed manifest has the shape from before schema 1, and refuses one badly signed or of an unknown schema", () => {
    const { releases, key, run, ovis } = pc();
    oldShape(releases, "0.5.4", key.privateKeyPem);
    oldShape(releases, "0.5.5", generateKeyPair().privateKeyPem);
    oldShape(releases, "0.5.6", key.privateKeyPem, (manifest) => { manifest["schema"] = 2; });
    const old = run('pick_install; echo "binary=$binary"', { OVIS_REF: "v0.5.4" });
    expect(old.code, old.out).toBe(0);
    expect(old.out).toContain("v0.5.4's signed ovis-server.json has the shape from before this installer");
    expect(old.out).toContain("ships no compiled server, so it is installed from source");
    expect(old.out).toContain("binary=0");
    const bad = run('pick_install; echo "binary=$binary"', { OVIS_REF: "v0.5.5" });
    expect(bad.code).not.toBe(0);
    expect(bad.out).toContain("is not signed by the key");
    const newer = run('pick_install && install_binary "$version"', { OVIS_REF: "v0.5.6" });
    expect(newer.code).not.toBe(0);
    expect(newer.out).toContain("of a schema this installer does not know");
    expect(existsSync(join(ovis, "bin"))).toBe(false);
  });

  it("refuses a source install over the release's binary before installing anything, and says how to move", () => {
    const { releases, key, run, ovis } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    expect(run("install_binary 1.2.3").code).toBe(0);
    const before = snapshot(ovis);
    for (const env of [{ OVIS_FROM_SOURCE: "1" }, { OVIS_REF: "feature/x" }, { OVIS_REF: "v1.2.2" }]) {
      if (env.OVIS_REF === "v1.2.2") mkdirSync(join(releases, "v1.2.2"), { recursive: true });
      const result = run("pick_install; echo picked", env);
      expect(result.code, result.out).not.toBe(0);
      expect(result.out).toContain("installed here as the release's binary");
      expect(result.out).toContain("herdr plugin uninstall devswha.ovis");
      expect(result.out).not.toContain("picked");
    }
    expect(snapshot(ovis)).toEqual(before);
  });

  it("keeps a binary install as it is when the latest release cannot be checked", () => {
    const { releases, key, run, ovis } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    expect(run("install_binary 1.2.3").code).toBe(0);
    const before = snapshot(ovis);
    // the newest release folder answers no manifest: a failed probe, not a request for source
    mkdirSync(join(releases, "v1.2.9"), { recursive: true });
    const result = run("pick_install; echo picked");
    expect(result.code, result.out).toBe(0);
    expect(result.out).toContain("the installed Ovis stays as it is, nothing was changed");
    expect(result.out).not.toContain("picked");
    expect(snapshot(ovis)).toEqual(before);
  });

  it("replaces nothing that is not its own: a bin folder someone made stays", () => {
    const { releases, key, run, ovis } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    mkdirSync(join(ovis, "bin"), { recursive: true });
    writeFileSync(join(ovis, "bin", "mine"), "x");
    const result = run("install_binary 1.2.3");
    expect(result.code).not.toBe(0);
    expect(readFileSync(join(ovis, "bin", "mine"), "utf8")).toBe("x");
  });
});

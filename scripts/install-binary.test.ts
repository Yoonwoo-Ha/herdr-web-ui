import { afterEach, describe, expect, it } from "bun:test";

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIST_ARCHIVE, generateKeyPair, releaseFile, signManifest, writeManifest } from "./server-manifest.ts";
import { cleanDirs, pc, PLATFORM, release, sha256, snapshot, sources } from "./install-binary.fixture.ts";

afterEach(cleanDirs);

describe.skipIf(process.platform === "win32")("install.sh installs the release's verified binary", () => {
  it("checks the signature and every SHA-256, then swaps bin in one rename; a second run has nothing to do", () => {
    const { releases, key, run, binary, ovis } = pc();
    const dir = release(releases, "1.2.3", key.privateKeyPem);
    const first = run("install_binary 1.2.3");
    expect(first.out).toContain("installed Ovis 1.2.3");
    expect(first.code).toBe(0);
    expect(sha256(binary)).toBe(sha256(join(dir, releaseFile(PLATFORM))));
    expect(lstatSync(join(ovis, "bin")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(ovis, "bin/dist/index.html"), "utf8")).toContain("1.2.3");
    const before = snapshot(ovis);
    const again = run("install_binary 1.2.3");
    expect(again.code).toBe(0);
    expect(again.out).toContain("nothing to do");
    expect(snapshot(ovis)).toEqual(before);
  });

  const spoilers: [string, (dir: string, privateKeyPem: string) => void, string][] = [
    ["a corrupt binary", (dir) => writeFileSync(join(dir, releaseFile(PLATFORM)), readFileSync(join(dir, releaseFile(PLATFORM))).map((byte, index) => (index === 12 ? byte ^ 1 : byte))), "does not match its SHA-256"],
    ["a truncated binary", (dir) => writeFileSync(join(dir, releaseFile(PLATFORM)), "#!/bin"), "bytes, not the"],
    ["a binary larger than the manifest says", (dir) => writeFileSync(join(dir, releaseFile(PLATFORM)), Buffer.concat([readFileSync(join(dir, releaseFile(PLATFORM))), Buffer.alloc(8192)])), "larger than"],
    ["a corrupt client archive", (dir) => writeFileSync(join(dir, DIST_ARCHIVE), "x"), DIST_ARCHIVE],
    ["a manifest signed by another key", (dir) => signManifest(dir, generateKeyPair().privateKeyPem), "signature"],
    ["a manifest for another version", (dir, privateKeyPem) => {
      writeManifest(dir, { version: "1.2.2", sources });
      signManifest(dir, privateKeyPem);
    }, "is for version 1.2.2, not 1.2.4"],
    ["a manifest edited after it was signed", (dir) => writeFileSync(join(dir, "ovis-server.json"), readFileSync(join(dir, "ovis-server.json"), "utf8").replace('"version": "1.2.4"', '"version": "1.2.5"')), "signature"],
  ];
  for (const [what, spoil, says] of spoilers) {
    it(`refuses ${what} and leaves the previous install byte for byte as it was`, () => {
      const { releases, key, run, binary, ovis } = pc();
      release(releases, "1.2.3", key.privateKeyPem);
      expect(run("install_binary 1.2.3").code).toBe(0);
      const before = snapshot(ovis);
      const kept = sha256(binary);
      spoil(release(releases, "1.2.4", key.privateKeyPem), key.privateKeyPem);
      const result = run("install_binary 1.2.4");
      expect(result.code).not.toBe(0);
      expect(result.out).toContain(says);
      expect(result.out).toContain("nothing was changed");
      expect(sha256(binary)).toBe(kept);
      expect(snapshot(ovis)).toEqual(before);
    });
  }

  it("keeps the release bin named before an install, for a server still running from it, and drops it at the next", () => {
    const { releases, key, run, ovis } = pc();
    const kept = () => readdirSync(join(ovis, "releases")).sort().map((name) => name.split("-")[0]);
    for (const version of ["1.2.3", "1.2.4", "1.2.5"]) release(releases, version, key.privateKeyPem);
    expect(run("install_binary 1.2.3").code).toBe(0);
    expect(run("install_binary 1.2.4").code).toBe(0);
    expect(kept()).toEqual(["1.2.3", "1.2.4"]);
    expect(run("install_binary 1.2.5").code).toBe(0);
    expect(kept()).toEqual(["1.2.4", "1.2.5"]);
  });

  it("refuses a client archive with a member outside its folder, though the right key signed it", () => {
    const { releases, key, run, ovis } = pc();
    const dir = release(releases, "1.2.3", key.privateKeyPem);
    const evil = join(releases, "evil", "inner");
    mkdirSync(evil, { recursive: true });
    writeFileSync(join(evil, "..", "escaped"), "x");
    expect(Bun.spawnSync(["tar", "-czPf", join(dir, DIST_ARCHIVE), "-C", evil, "../escaped"]).exitCode).toBe(0);
    writeManifest(dir, { version: "1.2.3", sources });
    signManifest(dir, key.privateKeyPem);
    const result = run("install_binary 1.2.3");
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("outside");
    expect(existsSync(join(ovis, "bin"))).toBe(false);
    expect(existsSync(join(ovis, "escaped"))).toBe(false);
  });

  it("refuses a client archive holding a link, though the right key signed it, and leaves the install as it was", () => {
    const { releases, key, run, ovis } = pc();
    release(releases, "1.2.3", key.privateKeyPem);
    expect(run("install_binary 1.2.3").code).toBe(0);
    const before = snapshot(ovis);
    const dir = release(releases, "1.2.4", key.privateKeyPem);
    const client = join(releases, "linked-client");
    mkdirSync(client);
    writeFileSync(join(client, "index.html"), "<!doctype html>");
    symlinkSync("/etc/passwd", join(client, "passwd"));
    expect(Bun.spawnSync(["tar", "-czf", join(dir, DIST_ARCHIVE), "-C", client, "."]).exitCode).toBe(0);
    writeManifest(dir, { version: "1.2.4", sources });
    signManifest(dir, key.privateKeyPem);
    const result = run("install_binary 1.2.4");
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("something other than files and folders");
    expect(snapshot(ovis)).toEqual(before);
  });

  it("refuses a manifest of a schema it does not know, though the right key signed it", () => {
    const { releases, key, run, ovis } = pc();
    const dir = release(releases, "1.2.3", key.privateKeyPem);
    writeFileSync(join(dir, "ovis-server.json"), readFileSync(join(dir, "ovis-server.json"), "utf8").replace('"schema": 1,', '"schema": 2,'));
    signManifest(dir, key.privateKeyPem);
    const result = run("install_binary 1.2.3");
    expect(result.code).not.toBe(0);
    expect(result.out).toContain("schema");
    expect(existsSync(join(ovis, "bin"))).toBe(false);
  });
});

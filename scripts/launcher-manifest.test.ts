import { afterAll, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LAUNCHER_ASSETS, launcherFile } from "./release-assets.ts";
import { DIST_ARCHIVE, generateKeyPair, PTY_ASSETS, ptyFile, releaseFile, SERVER_PLATFORMS, signManifest, SUMS, verifyRelease, writeManifest } from "./server-manifest.ts";

const dir = mkdtempSync(join(tmpdir(), "ovis-launcher-manifest-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("signs the launchers, Windows' included, in their own companion and leaves ovis-server.json and the keeper's unchanged", () => {
  const { publicKey, privateKeyPem } = generateKeyPair();
  const sources = { server: "a".repeat(40), shared: "b".repeat(40) };
  for (const file of [...SERVER_PLATFORMS.map(releaseFile), DIST_ARCHIVE, ...PTY_ASSETS.map(ptyFile), ...PTY_ASSETS.map((build) => `ovis-acp-keeper-${build}`)]) writeFileSync(join(dir, file), file);
  writeManifest(dir, { version: "1.2.3", sources });
  signManifest(dir, privateKeyPem);
  const signed = ["ovis-server.json", "ovis-server.json.sig", SUMS, "ovis-acp-keeper-server.json", "ovis-acp-keeper-server.json.sig"];
  const before = signed.map((file) => readFileSync(join(dir, file)));

  for (const build of LAUNCHER_ASSETS) writeFileSync(join(dir, launcherFile(build)), `launcher for ${build}`);
  expect(verifyRelease(dir, publicKey).ok).toBe(false);
  writeManifest(dir, { version: "1.2.3", sources });
  signManifest(dir, privateKeyPem);
  expect(signed.map((file) => readFileSync(join(dir, file)))).toEqual(before);
  const companion = JSON.parse(readFileSync(join(dir, "ovis-launcher-server.json"), "utf8"));
  expect(Object.keys(companion)).toEqual(["schema", "version", "serverSha256", "assets"]);
  expect(companion.serverSha256).toBe(createHash("sha256").update(readFileSync(join(dir, "ovis-server.json"))).digest("hex"));
  expect(Object.keys(companion.assets)).toEqual(["linux-x64", "linux-arm64", "darwin-universal", "windows-x64"]);
  for (const build of LAUNCHER_ASSETS) {
    const file = launcherFile(build);
    expect(companion.assets[build]).toEqual({ file, sha256: createHash("sha256").update(readFileSync(join(dir, file))).digest("hex"), size: statSync(join(dir, file)).size });
  }
  expect(companion.assets["windows-x64"].file).toBe("ovis-launcher-windows-x64.exe");
  expect(verifyRelease(dir, publicKey)).toEqual({ ok: true, problems: [] });

  writeFileSync(join(dir, "ovis-launcher-windows-x64.exe"), "changed launcher");
  expect(verifyRelease(dir, publicKey).problems).toEqual([expect.stringContaining("ovis-launcher-windows-x64.exe does not match its SHA-256 and size in ovis-launcher-server.json")]);
  writeFileSync(join(dir, "ovis-launcher-server.json"), readFileSync(join(dir, "ovis-launcher-server.json"), "utf8").replace("1.2.3", "1.2.2"));
  expect(verifyRelease(dir, publicKey).ok).toBe(false);
  rmSync(join(dir, "ovis-launcher-linux-arm64"));
  expect(() => writeManifest(dir, { version: "1.2.3", sources })).toThrow("ovis-launcher-linux-arm64");
});

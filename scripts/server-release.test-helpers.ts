import { expect } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DIST_ARCHIVE, PTY_ASSETS, ptyFile, releaseFile, SERVER_PLATFORMS, signManifest, writeManifest } from "./server-manifest.ts";

export const SOURCES = { server: "a".repeat(40), shared: "b".repeat(40) };

export function release(base: string, version: string, privateKeyPem: string, client: Record<string, string> = { "index.html": "<!doctype html>" }, host?: string): string {
  const dir = join(base, `v${version}`);
  mkdirSync(dir, { recursive: true });
  for (const platform of SERVER_PLATFORMS) writeFileSync(join(dir, releaseFile(platform)), `#!/bin/sh\necho ovis-server ${version} ${platform}\n`);
  for (const build of PTY_ASSETS) writeFileSync(join(dir, ptyFile(build)), host ?? `pty host ${build}\n`);
  const tree = join(base, `client-${version}`);
  mkdirSync(tree, { recursive: true });
  for (const [name, text] of Object.entries(client)) writeFileSync(join(tree, name), text);
  const tar = Bun.spawnSync(["tar", "-czf", join(dir, DIST_ARCHIVE), "-C", tree, "."]);
  expect(tar.exitCode).toBe(0);
  rmSync(tree, { recursive: true });
  writeManifest(dir, { version, sources: SOURCES });
  signManifest(dir, privateKeyPem);
  return dir;
}

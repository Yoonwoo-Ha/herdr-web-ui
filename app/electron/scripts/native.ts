import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PTY_HOST, runsHere } from "../../../scripts/pty-sidecar.ts";
import { checked, signedHelpers } from "../../../scripts/server-release-files.ts";
import { ptyAssetFor, type ServerPlatform } from "../../../scripts/server-manifest.ts";
import type { ArtifactOptions } from "../../../scripts/server-artifact.ts";
import { installedBinaryDigest } from "../../../server/native-binary.ts";

export function installedHelpers(bin: string): Pick<ArtifactOptions, "ptySidecar"> {
  const binary = join(bin, "ovis-pty-sidecar");
  const sha256 = installedBinaryDigest(binary);
  return sha256 ? { ptySidecar: { binary, sha256, record: `${binary}.json` } } : {};
}

export async function releaseHelpers(cache: string, platform: ServerPlatform, release: { at: string; version: string }) {
  const build = ptyAssetFor(platform);
  if (!build) return {};
  const { hosts } = await signedHelpers(release.at, release.version);
  const dir = mkdtempSync(join(cache, "signed-"));
  const asset = hosts[build];
  const binary = join(dir, PTY_HOST.name);
  writeFileSync(binary, await checked(release.at, asset), { mode: 0o755 });
  if (!runsHere(binary, PTY_HOST)) throw new Error("Signed release helper failed its identity check: " + PTY_HOST.name);
  return { ptySidecar: { binary, sha256: asset.sha256 } };
}

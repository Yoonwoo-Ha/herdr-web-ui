import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ReleaseAsset } from "./server-manifest.ts";

export const PTY_ASSETS = ["linux-x64", "linux-arm64", "darwin-universal"] as const;
export type PtyAsset = typeof PTY_ASSETS[number];
/** the launcher also runs on Windows, where neither the PTY host nor the ACP keeper does */
export const LAUNCHER_ASSETS = [...PTY_ASSETS, "windows-x64"] as const;
export type LauncherAsset = typeof LAUNCHER_ASSETS[number];
export const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
export const sameKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && JSON.stringify(Object.keys(value)) === JSON.stringify(keys);

export const isAsset = (entry: unknown, file: string): entry is ReleaseAsset =>
  sameKeys(entry, ["file", "sha256", "size"]) && entry["file"] === file && typeof entry["sha256"] === "string" && /^[0-9a-f]{64}$/.test(entry["sha256"])
  && typeof entry["size"] === "number" && Number.isSafeInteger(entry["size"]) && entry["size"] >= 0;

export type NativeAssets = Record<PtyAsset, ReleaseAsset>;
export const nativeAssets = (asset: (build: PtyAsset) => ReleaseAsset): NativeAssets => ({
  "linux-x64": asset("linux-x64"), "linux-arm64": asset("linux-arm64"), "darwin-universal": asset("darwin-universal"),
});

/**
 * A native binary signed beside the server but outside ovis-server.json, which stays byte-identical for every older
 * reader: its own document (`schema: 1, version, serverSha256, assets`) and `.sig`, by the same key.
 */
export interface Companion<B extends string = string> { manifest: string; label: string; builds: readonly B[]; file(build: B): string }
export const KEEPER: Companion<PtyAsset> = {
  manifest: "ovis-acp-keeper-server.json", label: "keeper", builds: PTY_ASSETS, file: (build) => `ovis-acp-keeper-${build}`,
};
export const LAUNCHER: Companion<LauncherAsset> = {
  manifest: "ovis-launcher-server.json", label: "launcher", builds: LAUNCHER_ASSETS,
  file: (build) => `ovis-launcher-${build}${build === "windows-x64" ? ".exe" : ""}`,
};
export const KEEPER_MANIFEST = KEEPER.manifest;
export const LAUNCHER_MANIFEST = LAUNCHER.manifest;
export const keeperFile = KEEPER.file;
export const launcherFile = LAUNCHER.file;

/** The bytes signed before release, reproduced from the actual upload's files before publication. */
export function companionManifestText<B extends string>(companion: Companion<B>, dir: string, version: string, serverBytes: Uint8Array): string {
  const assets = Object.fromEntries(companion.builds.map((build) => {
    const file = companion.file(build);
    const bytes = readFileSync(join(dir, file));
    return [build, { file, sha256: sha256(bytes), size: bytes.length }];
  }));
  return `${JSON.stringify({ schema: 1, version, serverSha256: sha256(serverBytes), assets }, null, 2)}\n`;
}
export const keeperManifestText = (dir: string, version: string, serverBytes: Uint8Array): string => companionManifestText(KEEPER, dir, version, serverBytes);

/** Only called after the companion's signature is checked. Bind it to the exact server release, not just its version. */
export function companionAssets<B extends string>(companion: Companion<B>, bytes: Buffer, version: string, serverBytes: Uint8Array): Record<B, ReleaseAsset> | string {
  const name = companion.manifest;
  let parsed: unknown;
  try { parsed = JSON.parse(bytes.toString("utf8")); } catch { return `${name} is not JSON`; }
  if (!sameKeys(parsed, ["schema", "version", "serverSha256", "assets"]) || parsed["schema"] !== 1 ||
      parsed["version"] !== version || parsed["serverSha256"] !== sha256(serverBytes)) return `${name} does not name this server manifest and version`;
  const assets = parsed["assets"];
  if (!sameKeys(assets, companion.builds)) return `${name} must name exactly ${companion.builds.join(", ")}`;
  if (!companion.builds.every((build) => isAsset(assets[build], companion.file(build)))) return `${name} has an invalid ${companion.label} asset`;
  if (!bytes.equals(Buffer.from(`${JSON.stringify(parsed, null, 2)}\n`))) return `${name} is not in its canonical form`;
  return assets as Record<B, ReleaseAsset>;
}
export const keeperAssets = (bytes: Buffer, version: string, serverBytes: Uint8Array): NativeAssets | string => companionAssets(KEEPER, bytes, version, serverBytes);

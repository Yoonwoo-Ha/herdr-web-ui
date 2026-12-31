/**
 * What the app carries of a release for the PC it is built for, in `carried/`: `release/`, the server's own files as they
 * are on GitHub, and `hc/`, the pinned herdr-core. The server unpacks and checks them where it sets Ovis up
 * (apps/cli/setup); nothing in the app runs from here, so the app has no program inside but Electron.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { HC_RELEASE } from "../../host/herdr-core/install.ts";
import { LAUNCHER_ASSETS, LAUNCHER_MANIFEST, launcherFile } from "../../../scripts/release-assets.ts";
import { buildServerBinary } from "../../../scripts/server-artifact.ts";
import { DIST_ARCHIVE, generateKeyPair, MANIFEST, PTY_ASSETS, ptyAssetFor, ptyFile, RELEASE_PUBLIC_KEY, releaseFile, type ServerPlatform, SERVER_PLATFORMS, SIGNATURE, signManifest, sourceTrees, verifyRelease, writeManifest } from "../../../scripts/server-manifest.ts";
import { download, hostTarget, type Pinned, sha256, WINDOWS_CORE } from "./runtimes.ts";

const repo = resolve(import.meta.dir, "..", "..", "..");
/** 78 of the server's 181 MB in 2 s; the best there is takes 15 s for 6 MB less. */
const LEVEL = 9;

/** What `carried.json` says. `server`: the file with the server for this PC; `key`: whose signature the files have, where that is not the release's (`ownRelease`). */
export interface Carried { readonly version: string; readonly server: string; readonly key?: string }

/** `from`: a folder with a whole release. */
export function carryRelease(from: string, to: string, platform: ServerPlatform, key: string = RELEASE_PUBLIC_KEY): Carried {
  const checked = verifyRelease(from, key);
  if (!checked.ok) throw new Error(`${from} is no release to carry: ${checked.problems.join("; ")}`);
  mkdirSync(to, { recursive: true });
  const host = ptyAssetFor(platform), launcher = launcherFile(host ?? "windows-x64");
  for (const name of [MANIFEST, SIGNATURE, LAUNCHER_MANIFEST, `${LAUNCHER_MANIFEST}.sig`, DIST_ARCHIVE]) copyFileSync(join(from, name), join(to, name));
  for (const name of [releaseFile(platform), launcher, ...host ? [ptyFile(host)] : []]) writeFileSync(join(to, `${name}.zst`), Bun.zstdCompressSync(readFileSync(join(from, name)), { level: LEVEL }));
  const { version } = JSON.parse(readFileSync(join(from, MANIFEST), "utf8")) as { version: string };
  return { version, server: `${releaseFile(platform)}.zst`, ...key !== RELEASE_PUBLIC_KEY && { key } };
}

/** A release of this checkout for the PC it is built on, signed by a key that nobody else has: only an app built with it takes it. */
export async function ownRelease(into: string, platform: ServerPlatform, programs: string): Promise<string> {
  mkdirSync(into, { recursive: true });
  await buildServerBinary(platform, join(into, releaseFile(platform)));
  const host = ptyAssetFor(platform);
  for (const other of SERVER_PLATFORMS) if (other !== platform) writeFileSync(join(into, releaseFile(other)), "not in this build\n");
  // the terminals' host and the launcher come from the release of their crates (scripts/pty-sidecar.ts); Ovis runs without them too
  for (const [assets, file, name] of [[PTY_ASSETS, ptyFile, "ovis-pty-sidecar"], [LAUNCHER_ASSETS, launcherFile, "ovis-launcher"]] as const) for (const asset of assets) {
    const program = join(programs, `${name}${asset === "windows-x64" ? ".exe" : ""}`), wanted = asset === (host ?? "windows-x64") && existsSync(program);
    if (wanted) copyFileSync(program, join(into, (file as (asset: string) => string)(asset))); else writeFileSync(join(into, (file as (asset: string) => string)(asset)), "not in this build\n");
  }
  const dist = join(repo, "dist");
  await Bun.Archive.write(join(into, DIST_ARCHIVE), Object.fromEntries(readdirSync(dist, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => { const path = join(entry.parentPath, entry.name); return [relative(dist, path).replaceAll("\\", "/"), Bun.file(path)] as const; })), { compress: "gzip" });
  const sources = sourceTrees(), { version } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { version: string };
  writeManifest(into, { version, sources: "error" in sources ? { server: "0".repeat(40), shared: "0".repeat(40) } : sources });
  return signManifest(into, generateKeyPair().privateKeyPem);
}

/** The archive as herdr-core has it, which the server checks once more; on Windows, where it unpacks none, what is in it. */
export async function carryCore(to: string, cache: string): Promise<void> {
  const target = hostTarget(), windows = target === "win32-x64", pin: Pinned | undefined = windows ? WINDOWS_CORE : HC_RELEASE.targets[target];
  if (!pin) throw new Error(`herdr-core has no build for ${target}`);
  mkdirSync(cache, { recursive: true });
  mkdirSync(to, { recursive: true });
  const kept = join(cache, basename(pin.url));
  if (!existsSync(kept) || sha256(readFileSync(kept)) !== pin.sha256) writeFileSync(kept, await download(pin));
  const unpacked = mkdtempSync(join(tmpdir(), "ovis-core-"));
  try {
    await new Bun.Archive(new Uint8Array(readFileSync(kept))).extract(unpacked, windows ? {} : { glob: ["LICENSE", "THIRD-PARTY-NOTICES", "THIRD-PARTY-NOTICES/**"] });
    if (!windows) copyFileSync(kept, join(to, basename(kept)));
    for (const entry of readdirSync(unpacked, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name), name = relative(unpacked, path), into = /^(?:LICENSE|THIRD-PARTY-NOTICES)/.test(name) ? join(to, "licenses", name) : join(to, "windows", name);
      mkdirSync(dirname(into), { recursive: true });
      copyFileSync(path, into);
    }
  } finally { rmSync(unpacked, { recursive: true, force: true }); }
}

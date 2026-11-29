import fs, { chmodSync, mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ACP_KEEPER, OVIS_LAUNCHER, type Part, runsHere } from "./pty-sidecar.ts";
import { type Companion, KEEPER, LAUNCHER, type LauncherAsset, type PtyAsset, sha256 } from "./release-assets.ts";
import { checkCompanionManifest } from "./server-manifest.ts";
import { checked, download } from "./server-release-files.ts";

const BUDGET_MS = 12_000;
const MAX_BINARY = 32 * 1024 * 1024;
interface SignedRelease { releases: string; at: string; version: string; publicKey: string; serverBytes: Uint8Array; fetchFile?: typeof fetch }

/**
 * An optional native binary of the release into `bin`, only when its own signed companion names it for this exact
 * ovis-server.json and version: any problem leaves it out and says why, never the server beside it.
 */
async function installCompanion<B extends string>(companion: Companion<B>, part: Part, work: string, bin: string, build: B, release: SignedRelease): Promise<string> {
  const { at, version, fetchFile } = release;
  const name = companion.manifest;
  const end = performance.now() + BUDGET_MS;
  const signal = AbortSignal.timeout(BUDGET_MS);
  const remaining = () => {
    const ms = Math.floor(end - performance.now());
    if (ms < 1) throw new Error(part.label + " deadline exceeded");
    return ms;
  };
  let folder: string | undefined;
  try {
    const document = await download(at + "/" + name, 65536, name, fetchFile, signal);
    if (!document) return "no " + name + " in this release";
    const signature = await download(at + "/" + name + ".sig", 1024, name + ".sig", fetchFile, signal);
    if (!signature) return "no signature for " + name;
    const assets = checkCompanionManifest(companion, Buffer.from(document), Buffer.from(signature).toString(), release);
    if (typeof assets === "string") return "no " + part.label + ": " + assets;
    const asset = assets[build];
    if (asset.size > MAX_BINARY) return part.label + " exceeds the 32 MiB limit";
    const file = part.name + (build === "windows-x64" ? ".exe" : "");
    const installed = join(bin, file);
    try {
      const record = await download(pathToFileURL(installed + ".json").href, 65536, part.label + " record", fetchFile, signal);
      const saved = record && JSON.parse(Buffer.from(record).toString());
      if (saved?.version === version && saved.sha256 === asset.sha256) {
        fs.accessSync(installed, fs.constants.X_OK);
        const current = await download(pathToFileURL(installed).href, asset.size, asset.file, fetchFile, signal);
        if (current && sha256(current) === asset.sha256) return "verified " + part.label + " already installed";
      }
    } catch { /* a missing or unusable local record is repaired only from the signed release */ }
    const bytes = await checked(at, asset, fetchFile, signal);
    remaining();
    folder = mkdtempSync(join(release.releases, work));
    const target = join(folder, file);
    writeFileSync(target, bytes, { mode: 0o755 });
    chmodSync(target, 0o755);
    if (!runsHere(target, part, Math.min(5000, remaining()))) throw new Error("not a runnable " + part.label);
    remaining();
    writeFileSync(target + ".json", JSON.stringify({ sha256: asset.sha256, version }) + "\n");
    mkdirSync(bin, { recursive: true });
    renameSync(target + ".json", installed + ".json");
    renameSync(target, installed);
    return "the " + part.label + " checked against " + name;
  } catch (error) {
    return "the " + part.label + " was not taken: " + (error instanceof Error ? error.message : String(error));
  } finally {
    if (folder) try { fs.rmSync(folder, { recursive: true, force: true }); }
    catch (error) { console.warn("Could not clean optional " + companion.label + " files:", error instanceof Error ? error.message : String(error)); }
  }
}

export const installKeeper = (bin: string, build: PtyAsset, release: SignedRelease): Promise<string> =>
  installCompanion(KEEPER, ACP_KEEPER, ".keeper-", bin, build, release);
export const installLauncher = (bin: string, build: LauncherAsset, release: SignedRelease): Promise<string> =>
  installCompanion(LAUNCHER, OVIS_LAUNCHER, ".launcher-", bin, build, release);

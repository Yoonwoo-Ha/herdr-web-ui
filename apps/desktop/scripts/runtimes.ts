import { createHash } from "node:crypto";
import { HC_RELEASE } from "../../host/herdr-core/install.ts";
import type { ServerPlatform } from "../../../scripts/server-manifest.ts";

export type Target = "linux-x64" | "linux-arm64" | "darwin-x64" | "darwin-arm64" | "win32-x64";
export const TARGETS: readonly Target[] = ["linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64", "win32-x64"];
/** Checked against the hash written here before it is used, so that a build never takes whatever a server hands out that day. */
export interface Pinned { readonly url: string; readonly sha256: string }

/** herdr-core.exe with the ConPTY it runs its terminals on. The server installs that of the other systems itself, and has their pins (HC_RELEASE). */
export const WINDOWS_CORE: Pinned = { url: `https://releases.herdr.dev/core/${HC_RELEASE.version}/herdr-core-windows-x86_64.zip`, sha256: "453e31fdb4827b087ae0e8e596e73882fe66be0d6c9e9d27afe4a90f8b31d723" };

export function hostTarget(platform: string = process.platform, arch: string = process.arch): Target {
  const target = TARGETS.find((one) => one === `${platform}-${arch}`);
  if (!target) throw new Error(`The desktop app is built for ${TARGETS.join(", ")}, not ${platform}-${arch}`);
  return target;
}
export const serverPlatform = (target: Target): ServerPlatform => target === "win32-x64" ? "windows-x64" : target;

export const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

export async function download({ url, sha256: wanted }: Pinned, fetcher: typeof fetch = fetch): Promise<Uint8Array> {
  const response = await fetcher(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`Download failed (HTTP ${response.status}): ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer()), got = sha256(bytes);
  if (got !== wanted) throw new Error(`Checksum mismatch for ${url}: expected ${wanted}, got ${got}`);
  return bytes;
}

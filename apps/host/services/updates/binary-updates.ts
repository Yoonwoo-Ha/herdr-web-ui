/**
 * The updates of a compiled server install.sh put in place: `<home>/releases/<version>-<id>`, with `<home>/bin` the link
 * naming the one that runs (scripts/server-install.ts). A release is a tag (found as install.sh finds it, with
 * `git ls-remote`) whose signed ovis-server.json ships this platform's binary; an install downloads and checks it into a
 * folder beside the one that runs, and never touches bin: the launcher (crates/ovis-launcher) points bin at the new
 * release once it answers, and back when it keeps stopping. Windows keeps the installer: its installed folder is the
 * release itself, held open while the server runs, so there is nothing to point.
 *
 * The installer's code (scripts/) is imported only when it runs: the remote PC bundle carries server/ and shared/ alone.
 */
import { lstatSync, realpathSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { latestTag, REVISION } from "../../../../packages/protocol/update.ts";
import { stampedRevision } from "../../platform/build-version.ts";
import { COMPILED, ROOT } from "../../platform/entries.ts";
import { ShownFailure, WHERE_TO_LOOK } from "../../platform/shown-failure.ts";
import { manifestVersion, runCommand, type BinaryUpdates } from "./updater.ts";

/** where install.sh lists the releases (its latest_release) */
export const RELEASES_REPOSITORY = "https://github.com/ovis-sh/ovis.git";
/** the launcher protocol that runs an installed binary's release and points its link (crates/ovis-launcher PROTOCOL) */
export const BINARY_LAUNCHER_PROTOCOL = 2;
const LIST_TIMEOUT_MS = 60_000;

/** The home install.sh installed the compiled server in `root` to, while its bin is the installer's link; null otherwise. */
export function installedHome(root: string): string | null {
  let real: string;
  try { real = realpathSync(root); } catch { return null; }
  if (!/[\\/]ovis[\\/]releases[\\/][^\\/]+$/.test(real)) return null;
  const home = dirname(dirname(real));
  try { return lstatSync(join(home, "bin")).isSymbolicLink() ? home : null; } catch { return null; }
}

/** The release tags `git ls-remote --tags` lists, each with its commit: an annotated tag's own object is peeled (`^{}`). */
export function tagCommits(listed: string): Map<string, string> {
  const commits = new Map<string, string>();
  for (const line of listed.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!sha || !ref?.startsWith("refs/tags/") || !REVISION.test(sha)) continue;
    const tag = ref.slice("refs/tags/".length);
    if (tag.endsWith("^{}")) commits.set(tag.slice(0, -3), sha);
    else if (!commits.has(tag)) commits.set(tag, sha);
  }
  return commits;
}

export interface BinaryUpdateOptions {
  home: string;
  /** the folder of the release that runs (apps/host/platform/entries.ts ROOT, its real path) */
  running: string;
  /** the release the launcher would go back to while an update is on trial (OVIS_ROLLBACK_RELEASE): kept by a download */
  rollback?: string | undefined;
  remote?: string;
  releases?: string;
  /** a test's own key; a server passes none, so only RELEASE_PUBLIC_KEY is trusted */
  publicKey?: string;
  fetchFile?: typeof fetch;
  listTags?: (signal: AbortSignal) => Promise<string>;
}

export function binaryUpdates(options: BinaryUpdateOptions): BinaryUpdates {
  const { home, running } = options;
  const remote = options.remote ?? RELEASES_REPOSITORY;
  const listTags = options.listTags ?? ((signal: AbortSignal) => runCommand(home, ["git", "ls-remote", "--tags", remote, "refs/tags/v*"], signal, LIST_TIMEOUT_MS));
  // the installer's own deadline for each file (its init's signal) holds, and the caller's cancel ends it too
  const fetchWith = (signal: AbortSignal): typeof fetch => ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
    (options.fetchFile ?? fetch)(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal })) as typeof fetch;
  return {
    running: { directory: running, version: manifestVersion(running), revision: stampedRevision(running) },
    async latest(signal) {
      const commits = tagCommits(await listTags(signal));
      const tag = latestTag([...commits.keys()], "stable");
      return tag === undefined ? null : { version: tag.slice(1), revision: commits.get(tag)! };
    },
    async ships(version, signal) {
      const { download, hostPlatform, releasesBase } = await import("../../../../scripts/server-install.ts");
      const { checkManifest, MANIFEST, RELEASE_PUBLIC_KEY, SIGNATURE } = await import("../../../../scripts/server-manifest.ts");
      const platform = hostPlatform();
      const at = `${releasesBase(options.releases ?? process.env["OVIS_RELEASES_URL"])}/v${version}`;
      const manifest = await download(`${at}/${MANIFEST}`, 64 * 1024, MANIFEST, fetchWith(signal));
      if (!manifest || !platform) return false;
      const signature = await download(`${at}/${SIGNATURE}`, 1024, SIGNATURE, fetchWith(signal));
      if (!signature) return false;
      const checked = checkManifest(Buffer.from(manifest), new TextDecoder().decode(signature), options.publicKey ?? RELEASE_PUBLIC_KEY, { version });
      if (typeof checked === "string") throw new ShownFailure(`The release v${version} cannot be trusted: ${checked}`, `The release v${version} cannot be trusted. ${WHERE_TO_LOOK}`);
      return platform in checked.assets;
    },
    async stage(version, revision, signal) {
      const { installServer } = await import("../../../../scripts/server-install.ts");
      const result = await installServer({ home, version, releases: options.releases, publicKey: options.publicKey, repairKeeper: false,
        fetchFile: fetchWith(signal), stage: { keep: [basename(running), ...(options.rollback ? [basename(options.rollback)] : [])] } });
      // the manifest names the binaries' sources, not their commit: the client built with them does
      if (stampedRevision(result.release) !== revision) {
        if (result.installed) rmSync(result.release, { recursive: true, force: true });
        throw new ShownFailure(`The downloaded v${version} was not built from the commit its tag names (${revision.slice(0, 12)}), so it was not installed.`);
      }
      return { directory: result.release, fresh: result.installed };
    },
  };
}

/**
 * The updates of the compiled server that runs, where the app installs them: install.sh's layout, on Linux or macOS,
 * under a launcher that swaps its link (OVIS_LAUNCHER_PROTOCOL). Undefined anywhere else.
 */
export function installedBinaryUpdates(env: Record<string, string | undefined>, compiled = COMPILED, platform: NodeJS.Platform = process.platform, root = ROOT): BinaryUpdates | undefined {
  if (!compiled || platform === "win32" || !(Number(env["OVIS_LAUNCHER_PROTOCOL"]) >= BINARY_LAUNCHER_PROTOCOL)) return undefined;
  const home = installedHome(root);
  return home === null ? undefined : binaryUpdates({ home, running: realpathSync(root), rollback: env["OVIS_ROLLBACK_RELEASE"] || undefined });
}

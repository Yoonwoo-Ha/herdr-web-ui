/**
 * A remote PC's runtime: the compiled server and what runs beside it (scripts/server-artifact.ts), its Rust PTY host
 * (HERDR_BUNDLE_PTY_SIDECAR, required on Linux and macOS) and checksum-pinned herdr. Every platform's bundle is assembled
 * from the compile and verified downloads on any OS; only one built for this PC runs its PTY smoke test here. A Windows
 * bundle is the server alone: herdr has no `terminal attach` there (no PTY), and herdr itself comes from its own
 * installer, which setup runs (apps/host/services/machines/remote-host.ts).
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { REMOTE_BUNDLE_VERSION } from "../packages/protocol/machines.ts";
import { architectures, runsHere } from "./pty-sidecar.ts";
import { BUNDLE_HERDR_VERSION, bundleHerdr } from "./remote-bundle-assets.ts";
import { binaryName, stageServerArtifact } from "./server-artifact.ts";
import type { ServerPlatform } from "./server-manifest.ts";

const root = resolve(import.meta.dir, "..");
const hostPlatform = `${process.platform}-${process.arch}`;
const args = process.argv.slice(2).filter((arg) => arg !== "--");
if (args.length > 1) throw new Error("Usage: bun run build:remote [linux-x64|linux-arm64|darwin-x64|darwin-arm64|win32-x64]");
const platform = args[0] ?? hostPlatform;
const windows = platform === "win32-x64";
const mac = platform.startsWith("darwin-");
const serverPlatform: ServerPlatform = windows ? "windows-x64" : platform as ServerPlatform;
if (!existsSync(join(root, "dist/index.html"))) throw new Error("Run bun run build before building remote bundles");
const herdr = windows ? null : await bundleHerdr(platform, "build");

const output = resolve(process.env["HERDR_BUNDLE_OUTPUT"] ?? join(root, "remote-bundles"));
const stage = join(output, `stage-${platform}`);
rmSync(stage, { recursive: true, force: true });
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function command(argv: string[], cwd = root): void {
  const result = Bun.spawnSync(argv, { cwd, env: process.env, timeout: 120_000 });
  if (result.exitCode !== 0) throw new Error(`${argv[0]} failed: ${result.stderr.toString()}`);
}
async function archive(): Promise<void> {
  const filename = `herdr-web-ui-${platform}.tgz`;
  const archive = join(output, filename);
  const temporaryArchive = archive + ".tmp";
  const entries = Object.fromEntries(
    readdirSync(stage, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const full = join(entry.parentPath, entry.name);
        return [relative(stage, full).replaceAll("\\", "/"), Bun.file(full)] as const;
      })
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  await Bun.Archive.write(temporaryArchive, entries, { compress: "gzip" });
  const sha256 = digest(readFileSync(temporaryArchive));
  renameSync(temporaryArchive, archive);
  const manifest = join(output, `manifest-${platform}.json`);
  writeFileSync(manifest + ".tmp", JSON.stringify({ version: REMOTE_BUNDLE_VERSION, assets: { [platform]: { url: filename, sha256 } }, bridge_channel: true }, null, 2));
  renameSync(manifest + ".tmp", manifest);
  console.log(`${filename} sha256:${sha256}`);
}
function verifyMachO(path: string): void {
  const bytes = readFileSync(path);
  const cpu = platform === "darwin-arm64" ? 0x0100000c : 0x01000007;
  if (bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== cpu) throw new Error(`Wrong macOS architecture: ${path}`);
}

try {
  const ptySidecar = windows ? undefined : process.env["HERDR_BUNDLE_PTY_SIDECAR"];
  const want = `${mac ? "macho" : "elf"}-${platform.endsWith("arm64") ? "aarch64" : "x86_64"}`;
  if (ptySidecar && !architectures(ptySidecar).includes(want)) throw new Error(`${ptySidecar} has no ${want} code: ${architectures(ptySidecar).join(", ")}`);
  // the bundle's only PTY host: without it no terminal of the PC could attach
  if (!ptySidecar && !windows) throw new Error(`${platform}: set HERDR_BUNDLE_PTY_SIDECAR to the Rust PTY host for it (bun scripts/pty-sidecar.ts build <asset> <dir> builds one, or take ovis-pty-sidecar-<asset> from a release)`);
  // nothing native on Windows: without a PTY host the server mirrors panes (apps/host/herdr/legacy/sidecar.ts)
  await stageServerArtifact({
    platform: serverPlatform, dir: stage,
    ...(ptySidecar ? { ptySidecar: { binary: ptySidecar } } : {}),
  });
  const bundle = { version: REMOTE_BUNDLE_VERSION, platform, server: (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version, bun: Bun.version };
  if (!herdr) {
    writeFileSync(join(stage, "bundle.json"), JSON.stringify({ ...bundle, herdr: null, native_smoke_tested: false }));
  } else {
    writeFileSync(join(stage, "bin/herdr"), herdr, { mode: 0o755 });
    chmodSync(join(stage, "bin/herdr"), 0o755);
    if (mac) for (const file of ["bin/herdr", binaryName(serverPlatform)]) verifyMachO(join(stage, file));
    writeFileSync(join(stage, "bundle.json"), JSON.stringify({ ...bundle, herdr: BUNDLE_HERDR_VERSION, pty_sidecar: true, native_smoke_tested: platform === hostPlatform }));
    // the host says it is the host, opens a pty and runs a command on it, as every attach will
    if (platform === hostPlatform) {
      if (!runsHere(join(stage, "bin/ovis-pty-sidecar"))) throw new Error(`${ptySidecar} does not answer as the Rust PTY host`);
      command([join(stage, "bin/ovis-pty-sidecar"), "1", "1", "/bin/sh", "-c", ":"], stage);
    }
    else console.log(`${platform}: verified binary architecture and checksums; PTY execution is checked on the destination before activation`);
  }
  await archive();
} finally {
  rmSync(stage, { recursive: true, force: true });
}

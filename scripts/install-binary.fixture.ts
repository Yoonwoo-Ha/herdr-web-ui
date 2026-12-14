import { expect } from "bun:test";
import { createHash, createPrivateKey, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DIST_ARCHIVE, generateKeyPair, RELEASE_PUBLIC_KEY, releaseFile, PTY_ASSETS, ptyFile, SERVER_PLATFORMS, signManifest, writeManifest } from "./server-manifest.ts";

/**
 * install.sh's binary install (install_binary), run under /bin/sh from a copy of the script whose one pinned key line
 * names a key made for the test: the shipped script reads no key from anywhere else, so only a copy can trust another.
 * The release is a file:// folder laid out as GitHub's downloads are (<base>/v<version>/<file>).
 */
const ROOT = join(import.meta.dir, "..");
const INSTALLER = readFileSync(join(ROOT, "install.sh"), "utf8");
const KEY_LINE = `\nRELEASE_PUBLIC_KEY="${RELEASE_PUBLIC_KEY}"\n`;
export const PLATFORM = `${process.platform === "darwin" ? "darwin" : "linux"}-${process.arch === "arm64" ? "arm64" : "x64"}` as const;
export const sources = { server: "a".repeat(40), shared: "b".repeat(40) };

export const dirs: string[] = [];
export function cleanDirs(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}
export const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** install.sh with its key line naming `publicKey`, and without the last line that runs main */
function testCopy(publicKey: string): string {
  expect(INSTALLER).toContain(KEY_LINE);
  expect(INSTALLER.endsWith('\nmain "$@"\n')).toBe(true);
  return INSTALLER.replace(KEY_LINE, `\nRELEASE_PUBLIC_KEY="${publicKey}"\n`).slice(0, -'main "$@"\n'.length);
}

export function release(base: string, version: string, privateKeyPem: string, host?: string): string {
  const dir = join(base, `v${version}`);
  mkdirSync(dir, { recursive: true });
  for (const platform of SERVER_PLATFORMS) writeFileSync(join(dir, releaseFile(platform)), `#!/bin/sh\necho ovis-server ${version} "$@"\n`);
  for (const build of PTY_ASSETS) writeFileSync(join(dir, ptyFile(build)), host ?? `pty host ${build}\n`, { mode: 0o755 });
  const client = join(base, `client-${version}`);
  mkdirSync(client, { recursive: true });
  writeFileSync(join(client, "index.html"), `<!doctype html><title>${version}</title>`);
  expect(Bun.spawnSync(["tar", "-czf", join(dir, DIST_ARCHIVE), "-C", client, "."]).exitCode).toBe(0);
  rmSync(client, { recursive: true });
  writeManifest(dir, { version, sources });
  signManifest(dir, privateKeyPem);
  return dir;
}

/** `<base>/v<version>/` as main's release step (todo 5) writes it: ovis-server.json holds only version, sources and
 * assets, signed by `privateKeyPem`; `edit` changes the manifest before it is signed */
export function oldShape(base: string, version: string, privateKeyPem: string, edit: (manifest: Record<string, unknown>) => void = () => {}): string {
  const dir = join(base, `v${version}`);
  mkdirSync(dir, { recursive: true });
  const assets: Record<string, { file: string; sha256: string }> = {};
  for (const platform of SERVER_PLATFORMS) {
    writeFileSync(join(dir, releaseFile(platform)), `old binary ${platform}\n`);
    assets[platform] = { file: releaseFile(platform), sha256: createHash("sha256").update(`old binary ${platform}\n`).digest("hex") };
  }
  const manifest: Record<string, unknown> = { version, sources: { server: "a".repeat(40), shared: "b".repeat(40) }, assets };
  edit(manifest);
  const bytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(dir, "ovis-server.json"), bytes);
  writeFileSync(join(dir, "ovis-server.json.sig"), `${sign(null, bytes, createPrivateKey(privateKeyPem)).toString("base64")}\n`);
  return dir;
}

export function pc({ lockWait }: { lockWait?: number } = {}) {
  const scratch = mkdtempSync(join(tmpdir(), "ovis-install-binary-"));
  dirs.push(scratch);
  const home = join(scratch, "home");
  const releases = join(scratch, "release");
  const stand = join(scratch, "stand-ins");
  mkdirSync(home);
  mkdirSync(stand);
  const key = generateKeyPair();
  const copy = lockWait === undefined ? testCopy(key.publicKey) : testCopy(key.publicKey).replace("\nINSTALL_LOCK_WAIT_SECONDS=600\n", `\nINSTALL_LOCK_WAIT_SECONDS=${lockWait}\n`);
  if (lockWait !== undefined) expect(copy).toContain(`\nINSTALL_LOCK_WAIT_SECONDS=${lockWait}\n`);
  const argv = (call: string) => ["/bin/sh", "-c", `set -eu\nos=${PLATFORM.split("-")[0]}; arch=${PLATFORM.split("-")[1]}; platform=${PLATFORM}\n${copy}\n${call}`];
  const environment = (env: Record<string, string>) => ({ HOME: home, PATH: `${stand}:${process.env["PATH"]}`, OVIS_RELEASES_URL: `file://${releases}`, ...env });
  const run = (call: string, env: Record<string, string> = {}) => {
    const result = Bun.spawnSync(argv(call), { env: environment(env), stdout: "pipe", stderr: "pipe", timeout: 60_000 });
    return { code: result.exitCode, signal: result.signalCode, out: result.stdout.toString() + result.stderr.toString() };
  };
  const start = async (call: string, env: Record<string, string> = {}) => {
    const child = Bun.spawn(argv(call), { env: environment(env), stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { code, out: out + err };
  };
  const standIn = (name: string, script: string) => writeFileSync(join(stand, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  // a PC without node (macOS out of the box, whose openssl is LibreSSL) would fetch the official Node build for every
  // check: Bun's node:crypto stands in, so these tests never reach the network
  if (!Bun.which("node")) standIn("node", `exec "${process.execPath}" "$@"`);
  const dropStandIn = (name: string) => rmSync(join(stand, name));
  return { home, releases, key, run, start, standIn, dropStandIn, binary: join(home, ".local/share/ovis/bin/ovis-server"), ovis: join(home, ".local/share/ovis") };
}

export function snapshot(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isSymbolicLink()) files[path] = `-> ${readlinkSync(path)}`;
    else if (entry.isFile()) files[path] = sha256(path);
  }
  return files;
}

import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { CODEX_SHELL_HOST } from "../herdr-core/codex-shell-hook.ts";
import { projectSafeCommand } from "../platform/entries.ts";
import { LAUNCH_PREFIX, launcherScript, PLAIN_PATH, privateFolder, serverArgs, SOCKET_NAME, supportsCodexServer } from "./codex-server-wire.ts";

/** The host checks the marker by name and ownership alone, without reading a file supplied by a foreground command. */
function marker(dir: string, host: string): string {
  return join(dir, createHash("sha256").update(host).update("\0").update(dir).digest("hex"));
}

export function isCodexShellLaunch(dir: string): boolean {
  try {
    const file = lstatSync(marker(dir, CODEX_SHELL_HOST));
    return file.isFile() && file.size === 0 && file.uid === process.getuid?.() && (file.mode & 0o777) === 0o600;
  } catch { return false; }
}

/** A private launcher for a managed pane or, with a host marker, an interactive shell. */
export function writeCodexLauncher(args: readonly string[], tmp: string, shellHost?: string): string | null {
  const split = serverArgs(args);
  if (split === null) return null;
  // Create the directory under the exact path checked, never through a link to it.
  const parent = privateFolder(tmp);
  if (parent === null) return null;
  let dir: string | undefined;
  try {
    dir = mkdtempSync(join(parent, LAUNCH_PREFIX));
    const socket = join(dir, SOCKET_NAME);
    if (!PLAIN_PATH.test(socket)) throw new Error(`${socket} is not a plain path`);
    const program = join(dir, "launch");
    const viewer = shellHost || process.env["OVIS_CODEX_SHELL"] === "1" ? projectSafeCommand("codex-view") : undefined;
    writeFileSync(program, launcherScript(dir, split.server, split.tui, args, viewer), { mode: 0o700 });
    if (shellHost !== undefined) writeFileSync(marker(dir, shellHost), "", { mode: 0o600, flag: "wx" });
    return program;
  } catch (error) {
    console.error(`codex server: ${error instanceof Error ? error.message : String(error)}`);
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    return null;
  }
}

export function prepareCodexShellLaunch(args: readonly string[], version: string, tmp = tmpdir(), host: string = CODEX_SHELL_HOST): string | null {
  return supportsCodexServer(version) ? writeCodexLauncher(args, tmp, host) : null;
}

/** The hook runs the path we print, or invokes the original command itself if there is none. */
export function runCodexShell(): void {
  const { OVIS_CODEX_HOST: host, ...env } = process.env;
  const [bin, ...args] = process.argv.slice(2);
  if (!host || !bin || !isAbsolute(bin) || bin !== Bun.which("codex") || serverArgs(args) === null) return;
  const probe = Bun.spawnSync([bin, "--version"], { env, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 5000, killSignal: "SIGKILL" });
  if (!probe.success) return;
  const version = /^codex-cli (\S+)$/.exec(probe.stdout.toString().trim())?.[1];
  if (!version) return;
  const launcher = prepareCodexShellLaunch(args, version, tmpdir(), host);
  if (launcher !== null) process.stdout.write(launcher);
}

if (import.meta.main) runCodexShell();

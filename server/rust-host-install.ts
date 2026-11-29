import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "./updater.ts";

const RUST_HOST_RETRY_MS = 6 * 60 * 60_000;
/**
 * How long a stop waits for its Rust PTY host try to end: the try's 2 s SIGTERM grace, then 5 s after
 * its group's SIGKILL. A descendant that left the group, or one the kernel cannot kill yet (D state), may
 * keep the try's pipes open for good; the stop still goes on, or the plugin could never start Ovis again.
 */
const RUST_HOST_STOP_MS = 7_000;

/**
 * Installs the Rust PTY host of a release the source updater checked out, when it has none yet (one
 * installed by an updater from before the host): at most once per RUST_HOST_RETRY_MS. Run by whoever runs
 * that release, server/supervisor.ts or, under the Rust launcher, the server itself (server/launcher-updates.ts).
 */
export function installMissingRustHost(directory: string, signal: AbortSignal): Promise<void> | null {
  const bin = join(directory, "bin");
  if (process.platform === "win32" || !existsSync(join(directory, "scripts", "pty-sidecar.ts"))
    || existsSync(join(bin, "ovis-pty-sidecar.json"))) return null;
  const attempt = join(bin, "ovis-pty-sidecar.attempt");
  try {
    if (Date.now() - statSync(attempt).mtimeMs < RUST_HOST_RETRY_MS) return null;
  } catch {}
  try {
    mkdirSync(bin, { recursive: true });
    writeFileSync(attempt, `${new Date().toISOString()}\n`);
  } catch (error) {
    console.error("Rust PTY host install not tried: its attempt could not be marked", error);
    return null;
  }
  return runCommand(directory, [process.execPath, "scripts/pty-sidecar.ts", "install"], signal, 120_000).then(
    (output) => console.log(output),
    (error: unknown) => console.error("Rust PTY host install failed; herdr's terminals are mirrored until it is installed", error),
  );
}

export async function boundedStop(try_: Promise<void>, directory: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), RUST_HOST_STOP_MS); });
  const outcome = await Promise.race([try_.then(() => "ended" as const), late]);
  clearTimeout(timer);
  if (outcome === "late") console.warn(`Rust PTY host install in ${directory} did not end ${RUST_HOST_STOP_MS / 1000} s after it was stopped; exiting anyway. A process of it may still run.`);
}

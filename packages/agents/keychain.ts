import { mkdtempSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** So long a program there may take, and so much of what it says is read. */
const WAIT_MS = 5_000, MOST = 1024 * 1024;

const xml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Each job needs a name of its own: two may begin in the same millisecond. */
let jobs = 0;

async function launchctl(...args: string[]): Promise<number> {
  const child = Bun.spawn(["launchctl", ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }), late = setTimeout(() => child.kill(), WAIT_MS);
  try { return await child.exited; } finally { clearTimeout(late); }
}

/**
 * The first line that `command` says in the desktop session of the person, whose login keychain macOS opens to nobody outside of it: that is
 * where Ovis runs when it was started over SSH, or by a multiplexer that was. A job of launchd that runs once says it into a pipe, so
 * that it never lies on the disk. null where nobody is signed in there, no pipe can be made, or it says nothing; "silent" where it was begun and has not
 * said anything in time, as while macOS asks the person whether it may.
 */
export async function inLoginSession(command: readonly string[]): Promise<{ line: string } | "silent" | null> {
  if (process.platform !== "darwin" || typeof process.getuid !== "function") return null;
  const domain = `gui/${process.getuid()}`, label = `dev.ovis.keychain.${process.pid}.${Date.now()}.${++jobs}`;
  let folder: string, pipe: FileHandle | undefined;
  // on a full disk, say: whoever asked has other places to look in
  try { folder = mkdtempSync(join(tmpdir(), "ovis-keychain-")); } catch { return null; }
  const out = join(folder, "out"), plist = join(folder, "job.plist");
  try {
    // awaited, and not waited for: one that hangs must not hold up all else that Ovis does
    if (await Bun.spawn(["mkfifo", "-m", "600", out], { stdin: "ignore", stdout: "ignore", stderr: "ignore", timeout: WAIT_MS, killSignal: "SIGKILL" }).exited !== 0) return null;
    writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${xml(label)}</string><key>ProgramArguments</key><array>${command.map((word) => `<string>${xml(word)}</string>`).join("")}</array><key>StandardOutPath</key><string>${xml(out)}</string><key>StandardErrorPath</key><string>/dev/null</string><key>RunAtLoad</key><true/></dict></plist>
`, { mode: 0o600 });
    // open to read and to write it waits for nobody. What is read from a pipe cannot be called off, so a line of our own ends that
    const handle = pipe = await open(out, "r+");
    let ended: "failed" | "late" | undefined;
    const end = (why: "failed" | "late"): void => { ended ??= why; try { writeSync(handle.fd, "\n"); } catch { /* it is closed by now */ } };
    const said = (async () => {
      const all = Buffer.alloc(MOST);
      for (let size = 0; size < MOST;) {
        const { bytesRead } = await handle.read(all, size, MOST - size, null), line = all.subarray(0, size += bytesRead).indexOf(10);
        if (line >= 0) return all.toString("utf8", 0, line).trim();
        if (bytesRead === 0) break;
      }
      return "";
    })().catch(() => "");
    const late = setTimeout(() => end("late"), WAIT_MS);
    try {
      if (await launchctl("bootstrap", domain, plist).catch(() => -1) !== 0) end("failed");
      const line = await said;
      return line && !ended ? { line } : ended === "late" ? "silent" : null;
    } finally { clearTimeout(late); }
  } catch { return null; } finally {
    await launchctl("bootout", `${domain}/${label}`).catch(() => undefined);
    await pipe?.close().catch(() => undefined);
    rmSync(folder, { recursive: true, force: true });
  }
}

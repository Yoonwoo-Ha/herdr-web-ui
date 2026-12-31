import { readlinkSync } from "node:fs";

/** The program that `pid` runs, by its path, or null where there is none or it cannot be told. */
export function programOf(pid: number): string | null {
  try {
    if (process.platform === "linux") return readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, "");
    const asks = process.platform === "win32"
      ? ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').ExecutablePath`]
      : ["/bin/ps", "-o", "comm=", "-p", String(pid)];
    return Bun.spawnSync(asks, { stdin: "ignore", stdout: "pipe", stderr: "ignore", windowsHide: true, timeout: 15_000 }).stdout.toString().trim() || null;
  } catch { return null; }
}

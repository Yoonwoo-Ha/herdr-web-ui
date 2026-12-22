/**
 * Which program starts Claude Code on Windows: its name `claude` wherever herdr-core's PATH finds it (an npm global or any
 * other install wins), else the native installer's own file, `<home>\\.local\\bin\\claude.exe`, whose folder that PATH often
 * lacks. A PowerShell pane looks for the name once more itself, as its profile can add to the PATH (`startLine`). Linux and macOS always start the name: a pane's shell there can have a `claude` (nvm, a function) that no look from
 * here finds. The one place the launch (agent-launch.ts), a move (runtime-move-service.ts) and Ovis's own `claude -p`
 * (pane-models/claude-model.ts) read it from.
 */
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import { coreConnection, hcMachine } from "../../herdr-core/runtime.ts";
import { isExecutableFile } from "../../platform/login-shell.ts";
import type { HcConnection } from "../../../../packages/hc/connection.ts";

type Core = Pick<HcConnection, "call">;

/** how long what herdr-core said about its PATH is kept: an install or a PATH change shows within it */
const KEPT_MS = 60_000;

/** The native installer's file for `home`, where it is a file that can be run; null elsewhere, and on Linux and macOS. */
export function nativeClaude(home: string = userHome() || homedir(), platform: string = process.platform): string | null {
  if (platform !== "win32" || !isAbsolute(home)) return null;
  const file = join(home, ".local", "bin", "claude.exe");
  return isExecutableFile(file) ? file : null;
}

/**
 * Whether `claude` is on the PATH of `core`, asked of the core itself, as Ovis's own PATH may differ. Null where it did not
 * answer. `$PATH:` keeps `where` from looking in the folder it runs in first.
 */
async function onCorePath(core: Core): Promise<boolean | null> {
  const where = join(process.env["SystemRoot"] || process.env["windir"] || "C:\\Windows", "System32", "where.exe");
  const ran = await Promise.resolve().then(() => core.call("machine.exec", { argv: [where, "$PATH:claude"], cwd: userHome() || homedir(), timeout: 5 }, 10_000)).catch(() => null);
  return ran && !ran.timed_out ? ran.code === 0 : null;
}

/** Whether `claude` is on this server's own PATH. A relative or empty entry names whatever folder it runs in: never looked in. */
function onOwnPath(): boolean {
  const path = (process.env["PATH"] ?? "").split(delimiter).filter((entry) => isAbsolute(entry)).join(delimiter);
  return path !== "" && Bun.which("claude", { PATH: path }) !== null;
}

let kept: { at: number; core: Core; found: Promise<boolean | null> } | null = null;

/** onCorePath, asked at most once per KEPT_MS of one core. No answer is not kept: the next start asks again. */
function keptOnCorePath(core: Core): Promise<boolean | null> {
  if (kept !== null && kept.core === core && Date.now() - kept.at < KEPT_MS) return kept.found;
  const entry = { at: Date.now(), core, found: onCorePath(core) };
  kept = entry;
  void entry.found.then((found) => { if (found === null && kept === entry) kept = null; });
  return entry.found;
}

/**
 * The native installer's file to start Claude Code with, or null to start it by its name: where `claude` is on the PATH of
 * `core` (by default the one this server is on), where there is no such file, and for another machine of the core (its home
 * is not this PC's).
 */
export async function claudeProgram(options: { platform?: string; home?: string; core?: Core } = {}): Promise<string | null> {
  if (hcMachine() !== null) return null;
  const file = nativeClaude(options.home, options.platform);
  if (file === null) return null;
  // the core gave no answer: this server's own PATH is the next best
  return await keptOnCorePath(options.core ?? coreConnection()) ?? onOwnPath() ? null : file;
}

/** Forgets what herdr-core said about its PATH (tests). */
export function forgetClaudePath(): void { kept = null; }

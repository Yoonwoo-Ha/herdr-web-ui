/** Local Codex startup argv classification and Linux procfs foreground job discovery. */
import { readdirSync, readFileSync } from "node:fs";
import { linuxForegroundJob } from "../platform/foreground-job.ts";
import { plainPosixShell } from "../platform/shell-quote.ts";
import { codexAppServerSocket, codexArgsAt, codexConversationMode, isCodexExecutable, isCodexInterpreter } from "./codex-executable.ts";

export const CODEX_SINGLE_VALUE_FLAGS = new Set([
  "-c", "--config", "--enable", "--disable", "--env", "-m", "--model",
  "--local-provider", "-p", "--profile", "-s", "--sandbox", "-C", "--cd", "--add-dir",
  "-a", "--ask-for-approval", "--remote", "--remote-auth-token-env",
]);
export const CODEX_MULTI_VALUE_FLAGS = new Set(["-i", "--image"]);
const CODEX_ROOT_BOOL_FLAGS = new Set([
  "--yolo", "--full-auto", "--dangerously-bypass-approvals-and-sandbox",
  "--no-daemon", "--oss", "--search", "--no-alt-screen",
]);
const CODEX_RESUME_ONLY_BOOL_FLAGS = new Set(["--all", "--include-non-interactive"]);
const OTHER_COMMANDS = new Set([
  "review", "login", "logout", "mcp", "mcp-server", "plugin", "remote-control",
  "completion", "update", "doctor", "sandbox", "debug", "queue", "archive", "delete", "unarchive",
  "migrate-rollouts", "migrate-nfs-db", "exec-server", "features", "help", "apply", "a", "cloud",
]);
const NOT_STARTUP_TUI = new Set(["agents", "proto", "responses-api-proxy", "stdio-to-uds", "generate-ts"]);

/** Advance past one known Codex CLI option at `argv[i]`, or null on an unknown/terminator flag. */
export function skipCodexOption(argv: readonly string[], i: number, inResume: boolean): number | null {
  const arg = argv[i]!;
  if (arg === "--" || (inResume && (arg === "--last" || arg === "-l"))) return null;
  if (CODEX_SINGLE_VALUE_FLAGS.has(arg)) return i + 2;
  if (CODEX_MULTI_VALUE_FLAGS.has(arg)) {
    // clap declares `-i`/`--image` with `num_args = 1..`, consuming all non-flag tokens until the next option.
    let next = i + 1;
    while (next < argv.length && !argv[next]!.startsWith("-")) next++;
    return next === i + 1 ? null : next;
  }
  if (!inResume && arg.length > 2) {
    const short = arg.slice(0, 2);
    if (CODEX_SINGLE_VALUE_FLAGS.has(short) || CODEX_MULTI_VALUE_FLAGS.has(short)) return i + 1;
  }
  const eq = arg.indexOf("=");
  if (eq > 0) {
    const flag = arg.slice(0, eq);
    if (CODEX_SINGLE_VALUE_FLAGS.has(flag) || CODEX_MULTI_VALUE_FLAGS.has(flag)) return i + 1;
    return null;
  }
  if (CODEX_ROOT_BOOL_FLAGS.has(arg) || (inResume && CODEX_RESUME_ONLY_BOOL_FLAGS.has(arg))) return i + 1;
  return null;
}

/** A root prompt can precede a command, but "exec" after resume can itself be the prompt. */
export function localCodexCommand(argv: readonly string[] | undefined, startupOnly = false): "interactive" | "app-server" | "exec" | null {
  if (!argv || codexConversationMode(argv) !== "local") return null;
  for (let i = codexArgsAt(argv)!; i < argv.length;) {
    const arg = argv[i]!;
    if (startupOnly && NOT_STARTUP_TUI.has(arg)) return null;
    if (arg === "--" || arg === "resume" || arg === "fork" || arg === "agents") return "interactive";
    if (arg === "exec" || arg === "e") return "exec";
    if (arg === "app-server") return "app-server";
    if (OTHER_COMMANDS.has(arg)) return null;
    if (!arg.startsWith("-") || ["--strict-config", "--approve-for-me", "--dangerously-bypass-hook-trust", "--worktree"].includes(arg)) {
      i++;
      continue;
    }
    const next = skipCodexOption(argv, i, false);
    if (next === null || next > argv.length) return null;
    i = next;
  }
  return "interactive";
}

/** The local conversation TUI, not its utilities, overview, or a help page. */
export function isLocalCodexStartup(argv: readonly string[]): boolean {
  const end = argv.indexOf("--");
  const options = end === -1 ? argv : argv.slice(0, end);
  return !options.some((arg) => /^(?:-[hV]$|--(?:help|version)$|--remote-auth-token-env(?:=|$))/u.test(arg))
    && localCodexCommand(argv, true) === "interactive";
}

export interface LinuxProcReader {
  readFile(path: string): string;
  readdir(path: string): string[];
}

const defaultLinuxProc: LinuxProcReader = {
  readFile: (path) => readFileSync(path, "utf8"),
  readdir: (path) => readdirSync(path),
};

interface LinuxProcessStat {
  readonly name: string;
  readonly state: string;
  readonly parent: number;
  readonly group: number;
  readonly session: number;
  readonly tty: number;
  readonly front: number;
  readonly birth: number;
}

const LINUX_JOB_SCAN_LIMIT = 64;

/** Parse /proc/<pid>/stat safely even when comm contains spaces or parentheses. */
function readLinuxStat(pid: number, proc: LinuxProcReader): LinuxProcessStat | null {
  let text: string;
  try { text = proc.readFile(`/proc/${pid}/stat`); } catch { return null; }
  const open = text.indexOf("(");
  const close = text.lastIndexOf(") ");
  if (open < 0 || close <= open) return null;
  const fields = text.slice(close + 2).trimEnd().split(" ");
  if (fields.length <= 19) return null;
  const state = fields[0] ?? "";
  const parent = Number(fields[1]);
  const group = Number(fields[2]);
  const session = Number(fields[3]);
  const tty = Number(fields[4]);
  const front = Number(fields[5]);
  const birth = Number(fields[19]);
  if (state.length !== 1 || ![parent, group, session, tty, front, birth].every(Number.isSafeInteger)) return null;
  return { name: text.slice(open + 1, close), state, parent, group, session, tty, front, birth };
}

function readLinuxCmdline(pid: number, proc: LinuxProcReader): string[] | null {
  let raw: string;
  try { raw = proc.readFile(`/proc/${pid}/cmdline`); } catch { return null; }
  if (raw === "") return null;
  const argv = raw.split("\0");
  if (argv.at(-1) === "") argv.pop();
  return argv.length > 0 && argv[0] !== "" ? argv : null;
}

function readLinuxChildren(pid: number, proc: LinuxProcReader): number[] | null {
  const readOnce = (): number[] => {
    const tasks = proc.readdir(`/proc/${pid}/task`);
    const children: number[] = [];
    for (const task of tasks) {
      const text = proc.readFile(`/proc/${pid}/task/${task}/children`).trim();
      if (!text) continue;
      for (const word of text.split(/\s+/)) {
        const child = Number(word);
        if (Number.isSafeInteger(child) && child > 1) children.push(child);
      }
    }
    return children;
  };
  try { return readOnce(); }
  catch {
    try { return readOnce(); } catch { return null; }
  }
}

function sameLinuxProcess(before: LinuxProcessStat, after: LinuxProcessStat | null): boolean {
  return after !== null
    && after.state !== "Z"
    && after.parent === before.parent
    && after.group === before.group
    && after.front === before.front
    && after.session === before.session
    && after.tty === before.tty
    && after.birth === before.birth
    && after.name === before.name;
}

function sameLinuxShell(owner: LinuxProcessStat, after: LinuxProcessStat | null): boolean {
  return after !== null
    && after.state !== "Z"
    && after.birth === owner.birth
    && after.front === owner.front
    && after.tty === owner.tty
    && after.session === owner.session;
}

interface LinuxCodexCandidate {
  readonly pid: number;
  readonly argv: string[];
  readonly stat: LinuxProcessStat;
}

function isCodexForegroundCandidate(argv: readonly string[]): boolean {
  return isCodexExecutable(argv) && codexAppServerSocket(argv) === null;
}

/**
 * Accept either a single Codex process in the foreground group, or the recognized npm-launcher +
 * native-child pair (`isCodexInterpreter` parent with its single native Codex child). Any other
 * combination of multiple Codex processes in the same foreground group is ambiguous and rejected.
 */
function resolveUniqueLinuxCodex(candidates: readonly LinuxCodexCandidate[]): {
  readonly primary: LinuxCodexCandidate;
  readonly verify: readonly LinuxCodexCandidate[];
} | null {
  if (candidates.length === 1) return { primary: candidates[0]!, verify: candidates };
  if (candidates.length !== 2) return null;
  const [first, second] = candidates;
  const firstIsInterpreter = isCodexInterpreter(first!.argv[0] ?? "");
  const secondIsInterpreter = isCodexInterpreter(second!.argv[0] ?? "");
  if (firstIsInterpreter === secondIsInterpreter) return null;
  const launcher = firstIsInterpreter ? first! : second!;
  const native = firstIsInterpreter ? second! : first!;
  return native.stat.parent === launcher.pid ? { primary: launcher, verify: [launcher, native] } : null;
}

/**
 * On Linux, herdr-core can report `shell_pid` with an empty `foreground_processes` list when
 * Codex disables dumpability (`PR_SET_DUMPABLE=0`). Recover either a directly launched Codex
 * (`shell_pid` leads its own foreground process group) or a unique Codex in the shell's active
 * terminal foreground process group (`tpgid`), verifying session, TTY, process group, parent,
 * start time, foreground uniqueness, and stability across reads. Fail closed on ambiguity or
 * unreadable procfs.
 */
export function linuxShellCodex(
  shellPid: number,
  proc: LinuxProcReader = defaultLinuxProc,
): { pid: number; argv: string[] }[] {
  return linuxCodexInJob(shellPid, proc).map(({ pid, argv }) => ({ pid, argv }));
}

export function linuxCodexInJob(shellPid: number, proc: LinuxProcReader = defaultLinuxProc, startup = false): { pid: number; argv: string[]; identity: string }[] {
  if (!Number.isSafeInteger(shellPid) || shellPid <= 1) return [];
  const owner = readLinuxStat(shellPid, proc);
  if (owner === null || owner.state === "Z" || owner.tty === 0 || owner.birth <= 0 || owner.session !== shellPid) return [];
  const tpgid = owner.front;
  if (!Number.isSafeInteger(tpgid) || tpgid <= 1) return [];

  const matchesForegroundMember = (stat: LinuxProcessStat | null): stat is LinuxProcessStat =>
    stat !== null
    && stat.state !== "Z"
    && stat.group === tpgid
    && stat.front === tpgid
    && stat.session === shellPid
    && stat.tty === owner.tty
    && stat.birth >= owner.birth;

  const visited = new Set<number>([shellPid]);
  const queue: number[] = [shellPid];
  const candidates: LinuxCodexCandidate[] = [];

  if (tpgid === shellPid) {
    if (owner.group !== shellPid) return [];
    const argv = readLinuxCmdline(shellPid, proc);
    if (argv === null) return [];
    if (isCodexForegroundCandidate(argv)) candidates.push({ pid: shellPid, argv, stat: owner });
    else if (!startup) return [];
  } else {
    const leader = readLinuxStat(tpgid, proc);
    if (leader !== null) {
      if (!matchesForegroundMember(leader)) return [];
      const argv = readLinuxCmdline(tpgid, proc);
      if (argv === null) return [];
      visited.add(tpgid);
      queue.push(tpgid);
      if (isCodexForegroundCandidate(argv)) candidates.push({ pid: tpgid, argv, stat: leader });
    }
  }

  let scanned = 0;

  while (queue.length > 0) {
    const parent = queue.shift()!;
    const children = readLinuxChildren(parent, proc);
    if (children === null) return [];
    for (const childPid of children) {
      if (visited.has(childPid)) continue;
      visited.add(childPid);
      if (++scanned > LINUX_JOB_SCAN_LIMIT) return [];
      const stat = readLinuxStat(childPid, proc);
      if (stat === null) continue;
      if (stat.parent !== parent || !matchesForegroundMember(stat)) continue;
      const argv = readLinuxCmdline(childPid, proc);
      if (argv === null) return [];
      if (isCodexForegroundCandidate(argv)) {
        candidates.push({ pid: childPid, argv, stat });
        if (candidates.length > 2) return [];
      }
      queue.push(childPid);
    }
  }

  const resolved = resolveUniqueLinuxCodex(candidates);
  if (resolved === null || (startup && !resolved.verify.every(({ argv }) => isLocalCodexStartup(argv)))) return [];
  if (!resolved.verify.every((entry) => sameLinuxProcess(entry.stat, readLinuxStat(entry.pid, proc)))
    || !sameLinuxShell(owner, readLinuxStat(shellPid, proc))) return [];
  const { pid, argv } = resolved.primary;
  return [{ pid, argv, identity: resolved.verify.map((entry) => `${entry.pid}:${entry.stat.birth}`).join("/") }];
}

/** Display/startup evidence only: never a conversation or input target. */
export function linuxCodexStartup(shellPid: number): string | null {
  const front = linuxForegroundJob(shellPid);
  if (!front) return null;
  const codex = isCodexExecutable(front.argv);
  if (codex && !isLocalCodexStartup(front.argv)) return null;
  if (!isCodexInterpreter(front.argv[0] ?? "")) return codex ? front.identity : null;
  // Only look below a launcher/interpreter, not an idle shell or an unrelated foreground job.
  if (!codex && plainPosixShell(front.argv)) return null;
  const child = linuxCodexInJob(shellPid, defaultLinuxProc, true)[0];
  if (!child) return null;
  const after = linuxForegroundJob(shellPid);
  if (after?.identity !== front.identity || after.argv.join("\0") !== front.argv.join("\0")) return null;
  return `${front.identity}/${child.identity}`;
}

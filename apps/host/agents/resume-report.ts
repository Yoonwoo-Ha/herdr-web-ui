/**
 * OSC 7577, the Program Resume Protocol (https://www.superlogical.com/rex/docs/build/program-resume): from 0.1.23 hc
 * brings a kept terminal it lost (its holder killed by the OOM killer, a reboot, `hc server stop`) back in place running
 * the command a program there reported, or a shell when none did. OmO, pi and local Codex own their reports.
 *
 * On Linux and macOS, Ovis reports the command that reopens the current conversation for Claude,
 * Codex with --remote and Agy. It writes to the terminal's own pty with the token hc gave it.
 * hc drops a report when its process ends and consumes it once on recovery. On Windows hc
 * brings back a PowerShell session without an Ovis report.
 */
import { createHash } from "node:crypto";
import { closeSync, constants, openSync, realpathSync, statSync, writeSync } from "node:fs";
import { readlink } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, posix } from "node:path";
import { claudeResumeArgv } from "./claude/claude-argv.ts";
import { claudeForegroundSession, isClaudeProcess } from "./claude/claude-sessions.ts";
import { codexShownRollout, codexTranscriptPath, defaultCodexHome, rolloutThread } from "./codex/codex.ts";
import { codexRolloutPath } from "./codex/codex-rollout-paths.ts";
import { lastLine } from "./codex/codex-steering.ts";
import { codexDisplayStatus, statusConfigured } from "./codex/codex-display-status.ts";
import { codexColumns } from "./codex/codex-display-screen.ts";
import { UUID } from "./codex/codex-transcript-parser.ts";
import { paneRead } from "../herdr/client.ts";
import { arg0LockedHome, runningStoreServers } from "./codex/codex-home.ts";
import { codexProcessesOf } from "./codex/codex-processes.ts";
import { codexLaunchOptions, isDefaultCodexHome, listedTeamHomes, teamAutoResumeRefusal } from "./codex/codex-launch-options.ts";
import { codexResumeArgv } from "../approvals/codex-server-wire.ts";
import { codexConversationMode } from "../herdr-core/codex-executable.ts";
import { isAgyProcessName, readAgyStore } from "./agy/agy-store.ts";
import { darwinProcess, darwinTerminal } from "../platform/darwin-process.ts";
import { envEntry, readLinuxEnviron } from "../platform/process-env.ts";
import type { HcConnection } from "../../../packages/hc/connection.ts";
import { openEventStream } from "../../../packages/hc/event-stream.ts";
import type { Foreground, Terminal } from "../../../packages/hc/hc-api.generated.ts";
import { onOtherMachine } from "../../../packages/hc/snapshot.ts";
import { processStartedAt, processStartIdentity } from "../platform/process-start.ts";
import { reportDigest, type ResumeLedger } from "./resume-ledger.ts";
import type { SelfReportSource } from "./codex/codex-self-report.ts";
import type { CandidateLaunch } from "./resume-candidates.ts";

/** How often the terminals are looked at again: an agent's conversation changes with its /clear or /resume. */
export const RESUME_SWEEP_MS = 10_000;
/** local patch 26B: how long after hc tells a front changed the look runs, so one change of several events is one look */
const FRONT_SETTLE_MS = 300;

/** The protocol's own token shape; hc's is 32 hex digits. */
const TOKEN = /^[A-Za-z0-9_-]{22,64}$/;
/** C0, DEL and C1 controls make the terminal reject the whole report. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
/** The longest report every terminal must take, the whole sequence counted. */
const MAX_REPORT_BYTES = 2048;
const MAX_ARGV = 64;

export type ResumeReport = { pid: number; time: number } & ({ argv: readonly string[]; cwd: string } | { clear: true });

/**
 * The OSC 7577 sequence of `report`, signed with `token` (SHA-256 of the body, `:`, the token; the token itself is
 * never sent), or null when the token or the command cannot be reported as the protocol says.
 */
export function resumeReport(report: ResumeReport, token: string): string | null {
  if (!TOKEN.test(token) || !Number.isSafeInteger(report.pid) || report.pid <= 0) return null;
  const pairs = [`pid=${report.pid}`, `time=${report.time}`];
  if ("clear" in report) pairs.push("clear=1");
  else {
    const [program] = report.argv;
    if (program === undefined || program === "" || program.startsWith("-") || (program.includes("/") && !program.startsWith("/"))) return null;
    if (report.argv.length > MAX_ARGV || report.argv.some((arg) => CONTROL.test(arg))) return null;
    if (!report.cwd.startsWith("/") || CONTROL.test(report.cwd)) return null;
    const base64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
    pairs.push(`argv=${report.argv.map(base64).join(",")}`, `cwd=${base64(report.cwd)}`);
  }
  const body = pairs.join(":");
  const mac = createHash("sha256").update(`${body}:${token}`, "utf8").digest("hex");
  const sequence = `\x1b]7577;${body}:mac=${mac}\x1b\\`;
  return Buffer.byteLength(sequence, "utf8") > MAX_REPORT_BYTES ? null : sequence;
}

/** A terminal with a program in front of it. */
export type FrontedTerminal = Terminal & { foreground: Foreground };

/**
 * The conversation an agent in front of a terminal shows (`key`, one per conversation) and the command that opens it again;
 * "unknown" for a Claude, Codex or Agy whose conversation cannot be told now (or that keeps none to open), whose earlier report
 * is taken back rather than left to open what it showed before.
 */
export type AgentResume = { key: string; argv: string[] } | "unknown" | "withdraw";

export interface ConversationReaders {
  /** the session a Claude process shows now, from its own PID record (claudeForegroundSession) */
  claude: (front: Foreground) => Promise<string | null>;
  /** the thread the Codex in front of a terminal shows now, in the store `home`, where that is a fact (codexShownRollout) */
  codex: (terminal: FrontedTerminal, home: string | undefined) => Promise<string | null>;
  /** the conversation the Agy in front of a terminal shows now and the store folder it lies in, by the lock it holds (readAgyStore) */
  agy: (terminal: FrontedTerminal) => Promise<{ conversation: string; root: string } | null>;
  /**
   * local patch 26: the CODEX_HOME a local Codex process runs with, told by the folder it locks there (arg0LockedHome)
   * among the default store and those of the app servers running now; null where none or more than one is.
   */
  codexHome?: (pid: number) => Promise<string | null>;
  /**
   * local patch 26: the thread a local Codex shows: the one Codex names in its own status line when the user's config
   * puts its thread id there (a /new or /resume shows at once), else Chat's answer for the pane (codexTranscriptPath,
   * local patch 15's binding included); none where the status line names more than one of this store's threads.
   */
  codexLocal?: (terminal: FrontedTerminal, home: string) => Promise<string | null>;
  /** local patch 26: whether Ovis may resume the team Codex in front of `terminal` by itself (teamAutoResumeRefusal); absent: never */
  codexAutoResume?: (home: string, terminal: FrontedTerminal) => Promise<boolean>;
}

async function localCodexThread(terminal: FrontedTerminal, home: string): Promise<string | null> {
  const transcript = await codexTranscriptPath(terminal.address, terminal.foreground.cwd, home).catch(() => null);
  const thread = transcript === null ? null : rolloutThread(transcript.path);
  const told = thread === null ? null : { thread, proven: transcript!.how !== "inferred" };
  // the thread Codex itself shows in its status line: after a /new or /resume it is the one shown, which the thread its
  // command line resumed no longer is; the two naming different threads tell neither
  const shown = await shownThread(terminal.address, home, terminal.foreground.argv.slice(1));
  return agreedThread(told, shown.kind === "shown" ? shown : null);
}

/**
 * local patch 26, 27: the thread the Codex in front of a pane names in its status line, read as Chat reads it
 * (codexDisplayStatus: only the rows between its empty editor and its shortcuts, a wrapped id joined; a draft, an
 * answer, a tool's output or a quote never counts) and only where the user put `thread-id` there (statusConfigured).
 * "shown": one thread, `held` whether `home`'s store holds its rollout. "absent": the screen shows no id where a status
 * line could (none configured, or nothing under an editor at all: an open queue covers it), `screen` as read.
 * "unknown": something is there that cannot be told (a draft over it, two ids, a side thread, an id the user did not
 * configure, an unread screen); never a reason to keep an earlier reading.
 */
export type ShownThread = { kind: "shown"; thread: string; held: boolean } | { kind: "absent"; screen: string } | { kind: "unknown" };

export async function shownThread(paneId: string, home: string, args: readonly string[]): Promise<ShownThread> {
  const screen = await paneRead({ paneId, source: "visible", stripAnsi: true }).then((read) => read.text, () => null);
  if (screen === null) return { kind: "unknown" };
  const status = codexDisplayStatus(screen, codexColumns(screen));
  if (status === undefined) return { kind: "absent", screen };
  if (status === null || status.focus !== "single" || !UUID.test(status.main) || !statusConfigured(home, args, status)) return { kind: "unknown" };
  // Upstream accepts drafts and the shortcuts overlay for display. Neither chooses a queue or a resume target.
  const rows = screen.trimEnd().split("\n");
  const editor = rows[lastLine(rows, row => /^[›»]/.test(row))];
  if (editor === undefined || !/^[›»] Ask Codex to do anything$/.test(editor.trimEnd()) || rows.at(-1)?.trim() === "? / esc close") return { kind: "unknown" };
  return { kind: "shown", thread: status.main, held: threadRollout(home, status.main) !== null };
}

/**
 * local patch 26, 27: the thread of a pane from Chat's reading (`told`; `proven` where the process holds that rollout
 * or Codex itself named it, not where it was inferred) and its status line (`shown`). The status line telling nothing
 * leaves Chat's; a thread it shows that the store does not hold is none. Where the two differ, a proven reading and the
 * status line are both evidence, so neither; an inferred one gives way to what Codex itself shows (a /new, a /resume).
 */
export function agreedThread(told: { thread: string; proven: boolean } | null, shown: { thread: string; held: boolean } | null): string | null {
  if (shown === null) return told?.thread ?? null;
  if (!shown.held) return null;
  return told === null || told.thread === shown.thread || !told.proven ? shown.thread : null;
}

/** local patch 26, 27: the one rollout of thread `id` in `home`'s store, as that store names it (codexRolloutPath); null for none or more */
export function threadRollout(home: string, id: string): string | null {
  const found: string[] = [];
  try {
    for (const path of new Bun.Glob(`**/rollout-*-${id}.jsonl`).scanSync({ cwd: join(home, "sessions"), onlyFiles: true, followSymlinks: true })) {
      const canonical = codexRolloutPath(join(home, "sessions", path), home);
      if (canonical !== null && !found.includes(canonical)) found.push(canonical);
    }
  } catch {}
  return found.length === 1 ? found[0]! : null;
}

/** local patch 26: the stores a local Codex may run with: the default one and each running app server's. */
export async function codexHomeOf(pid: number): Promise<string | null> {
  const homes = new Set([defaultCodexHome(), ...listedTeamHomes(), ...((await runningStoreServers()) ?? []).flatMap((server) => server.home === null ? [] : [server.home])]);
  return arg0LockedHome(pid, [...homes]);
}

/**
 * local patch 27: the local Codex in front of a pane, the first as paneCodexHomePlaced weighs it: its arguments and
 * the CODEX_HOME the folder it locks there tells (codexHomeOf), where neither its environment nor a database lock tells
 * it (a TUI with a home of its own that joined a daemon another TUI started, `codex --team`); null for none.
 */
export async function paneLocalCodex(paneId: string): Promise<{ pid: number; home: string | null; args: string[] } | null> {
  const [first] = (await codexProcessesOf(paneId)).list;
  if (first === undefined || codexConversationMode(first.argv) !== "local") return null;
  return { pid: first.pid, home: await codexHomeOf(first.pid), args: (first.argv ?? []).slice(1) };
}

export const conversationReaders: ConversationReaders = {
  claude: (front) => claudeForegroundSession([{ pid: front.pid, name: front.name, argv0: front.argv[0] ?? null, argv: front.argv }]),
  codex: async (terminal, home) => {
    const rollout = await codexShownRollout(terminal.address, home);
    return rollout === null ? null : rolloutThread(rollout);
  },
  agy: async (terminal) => {
    // read, not resolved: a look for a report is no visit of Chat's (agyVisit), which would turn away a send Chat waits on
    const store = await readAgyStore({ pane_id: terminal.address, agent: "agy" });
    // the store of the process in front now, not one an earlier Agy there held
    return store !== null && store.pid === terminal.foreground.pid ? { conversation: store.session, root: store.root } : null;
  },
  codexHome: codexHomeOf,
  codexLocal: localCodexThread,
  codexAutoResume: async (home, terminal) => terminal.pid != null
    && teamAutoResumeRefusal(home, terminal.foreground.argv[0] ?? "", terminal.foreground.cwd, await readLinuxEnviron(terminal.pid)) === null,
};

/**
 * How each of Agy's options (agy 1.5.30, Go's flag package: `-name` and `--name`, a value after `=` or as the next word)
 * is carried into the command that reopens it. `oneShot`: a prompt printed, then exit, nothing to come back to.
 * `dropped`: which conversation it opens, replaced by the one it shows now, and an initial prompt (`-i`), already sent.
 * `kept`: how it runs, the same again; a value only where it means the same wherever and whenever it is read (a known
 * mode or effort, a name, an absolute path). Anything else withholds the resume, and the terminal comes back as a shell
 * rather than as an Agy that runs differently: a remote agent, a remote control, a new project, print-mode options,
 * inline settings (the report would hold them whole), settings that are no file of their own now (one gone since, or a
 * descriptor of that process's own such as `--settings <(...)`'s /dev/fd/63: agy would not start without them),
 * permissions skipped (`--dangerously-skip-permissions`: an Agy hc starts with no one there would approve every tool by
 * itself; Codex's `--yolo` withholds its resume alike), an option not listed, a word that is no option.
 */
const AGY_ONE_SHOT = new Set(["p", "print", "prompt"]);
const AGY_DROPPED_FLAGS = new Set(["c", "continue"]);
const AGY_DROPPED_VALUES = new Set(["conversation", "r", "resume", "i", "prompt-interactive"]);
const AGY_KEPT_FLAGS = new Set(["sandbox"]);
const named = (value: string) => value !== "" && !value.startsWith("-");
const AGY_KEPT_VALUES: Readonly<Record<string, (value: string) => boolean>> = {
  mode: (value) => ["accept-edits", "auto", "plan"].includes(value),
  effort: (value) => ["none", "low", "medium", "high", "xhigh", "max"].includes(value),
  model: named,
  agent: named,
  project: named,
  "add-dir": isAbsolute,
  "log-file": isAbsolute,
  // /dev and /proc name what the process itself holds (/dev/fd/N, /proc/self/fd/N, /dev/stdin): nothing another reads,
  // also when spelled with `..` or doubled slashes (/tmp/../proc/self/fd/3)
  settings: (value) => isAbsolute(value) && !/^\/(?:dev|proc)\//.test(posix.normalize(value)),
};
/** A settings file agy can read now: a regular file, through any links. */
function regularFile(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}
/** A boolean set with `=`, as Go's flag package reads it (strconv.ParseBool): written back as `true` or `false`. */
const GO_BOOL: ReadonlyMap<string, boolean> = new Map([
  ...["1", "t", "T", "TRUE", "true", "True"].map((word) => [word, true] as const),
  ...["0", "f", "F", "FALSE", "false", "False"].map((word) => [word, false] as const),
]);
const AGY_CONVERSATION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Agy reports no resume of its own (no OSC 7577 in agy 1.5), so its pane came back as a bare shell. It reopens on the
 * conversation it shows with `--conversation <id>` and the options it ran with that can be carried (AGY_KEPT_*); null
 * for a one-shot run, and where an option cannot be carried as it was.
 */
export function agyResumeArgv(argv: readonly string[], conversation: string, isFile: (path: string) => boolean = regularFile): string[] | null {
  const [program, ...args] = argv;
  if (program === undefined || !AGY_CONVERSATION.test(conversation)) return null;
  const kept: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    // a word that is no option (a prompt, or anything after `--`): not one Agy reads the same way again
    if (!arg.startsWith("-") || arg === "-" || arg === "--") return null;
    const body = arg.replace(/^--?/, "");
    const equals = body.indexOf("=");
    const name = equals < 0 ? body : body.slice(0, equals);
    const inline = equals < 0 ? undefined : body.slice(equals + 1);
    if (AGY_ONE_SHOT.has(name)) return null;
    if (AGY_DROPPED_FLAGS.has(name) || AGY_KEPT_FLAGS.has(name)) {
      const set = inline === undefined ? true : GO_BOOL.get(inline);
      if (set === undefined) return null;
      if (AGY_KEPT_FLAGS.has(name)) kept.push(inline === undefined ? `--${name}` : `--${name}=${set}`);
      continue;
    }
    const keep = Object.hasOwn(AGY_KEPT_VALUES, name) ? AGY_KEPT_VALUES[name]! : null;
    if (keep === null && !AGY_DROPPED_VALUES.has(name)) return null;
    const value = inline ?? args[++index];
    // a value read as the next option: an empty one the process table dropped (hc's argv keeps no empty word), and that
    // option with it, such as `-i '' --sandbox` read as `-i --sandbox`
    if (value === undefined || (inline === undefined && value.startsWith("-"))) return null;
    if (keep === null) continue;
    if (!keep(value) || (name === "settings" && !isFile(value))) return null;
    kept.push(`--${name}`, value);
  }
  return [program, ...kept, "--conversation", conversation];
}

/**
 * The store a process names in its own environment, which the terminal hc brings back may not have (a `CLAUDE_CONFIG_DIR=…
 * claude` typed there): carried in front of the command as `/usr/bin/env NAME=value`. Undefined: none of its own; null:
 * one that cannot be carried (relative, or holding a control character).
 */
function ownStore(environ: readonly string[] | null, name: string): string | null | undefined {
  const value = environ === null ? null : envEntry(environ, name);
  if (value === null) return undefined;
  return value.startsWith("/") && !CONTROL.test(value) ? value : null;
}

/**
 * Whether `root`, a store folder as a held lock's real path names it, is the one agy opens for this user: agy 1.5.30 keeps
 * its conversations in $HOME/.gemini/antigravity-cli, and ANTIGRAVITY_APP_DATA_DIR does not move them.
 */
export function agyHomeStore(root: string, home: string): boolean {
  const store = join(home, ".gemini", "antigravity-cli");
  if (root === store) return true;
  try {
    return root === realpathSync(store);
  } catch {
    return false;
  }
}

/**
 * How the Claude, Codex or Agy in front of `terminal` comes back on the conversation it shows, its environment `environ` read
 * for the store it uses, `userHome` this user's own. Null leaves the program's report alone.
 */
export async function agentResume(terminal: FrontedTerminal, environ: readonly string[] | null, read: ConversationReaders = conversationReaders, userHome = homedir()): Promise<AgentResume | null> {
  const front = terminal.foreground;
  const store = (name: string, argv: string[] | null) => {
    const dir = ownStore(environ, name);
    return argv === null || dir === null ? null : dir === undefined ? argv : ["/usr/bin/env", `${name}=${dir}`, ...argv];
  };
  if (isClaudeProcess({ name: front.name, argv0: front.argv[0], argv: front.argv })) {
    const session = await read.claude(front);
    const argv = store("CLAUDE_CONFIG_DIR", session === null ? null : claudeResumeArgv(front.argv, session));
    return argv === null ? "unknown" : { key: `claude:${session}`, argv };
  }
  // Local Codex can publish and clear OSC 7577 itself. An "unknown" here would erase its report
  // when the shared daemon owns the rollout. Codex disables its reporter for --remote.
  const codex = codexConversationMode(front.argv);
  if (codex === "local") return await teamCodexResume(terminal, read, userHome);
  if (codex === "remote") {
    const home = ownStore(environ, "CODEX_HOME");
    const thread = home === null ? null : await read.codex(terminal, home);
    const argv = store("CODEX_HOME", thread === null ? null : codexResumeArgv(front.argv, thread));
    return argv === null ? "unknown" : { key: `codex:${thread}`, argv };
  }
  if (isAgyProcessName(front.name)) {
    const shown = await read.agy(terminal);
    // a conversation kept in another store (an Agy started with a HOME of its own) is not found by the agy a terminal
    // brought back starts, in this user's HOME
    const argv = shown !== null && agyHomeStore(shown.root, userHome) ? agyResumeArgv(front.argv, shown.conversation) : null;
    return shown === null || argv === null ? "unknown" : { key: `agy:${shown.conversation}`, argv };
  }
  return null;
}

/**
 * local patch 26: a local Codex run with a CODEX_HOME other than `~/.codex` (`codex --team`), reopened in that store.
 * Codex keeps its own report back for any other home, as a restored shell may not have the variable; Ovis carries it in
 * the command as `/usr/bin/env CODEX_HOME=…`, the home's path only: its auth.json, config.toml (proxy, web search) stay
 * where they are. Only where the home is the one reason Codex withheld its report: a command line with any other option
 * (`--yolo` included: a person resumes that, resume-candidates.ts) is left alone, as is the default store, whose Codex
 * reports itself.
 */
async function teamCodexResume(terminal: FrontedTerminal, read: ConversationReaders, userHome: string): Promise<AgentResume | null> {
  const front = terminal.foreground;
  const options = codexLaunchOptions(front.argv);
  const executable = front.argv[0];
  if (options === null || options.yolo || read.codexHome === undefined || executable === undefined || !isAbsolute(executable)) return null;
  const home = await read.codexHome(front.pid);
  if (home === null || isDefaultCodexHome(home, userHome)) return null;
  // not listed, or a condition gone since (its config, its environment): a report Ovis wrote for it is taken back, and
  // a person resumes it instead (resume-candidates.ts); never a word of Codex's own (ResumeReports.report)
  if (read.codexAutoResume === undefined || !await read.codexAutoResume(home, terminal)) return "withdraw";
  const thread = await (read.codexLocal ?? read.codex)(terminal, home);
  return thread === null ? "unknown" : { key: `codex:${thread}`, argv: ["/usr/bin/env", `CODEX_HOME=${home}`, executable, "resume", thread] };
}

/** What a report needs of the PC: a process's environment (its token among it) and terminal, and a write to that terminal. */
export interface ResumeProcesses {
  environ: (pid: number) => Promise<string[] | null>;
  /** the terminal device the process reads, null for none */
  tty: (pid: number) => Promise<string | null>;
  /**
   * local patch 26: the terminal a process reads, as the kernel numbers it (`/proc/<pid>/stat` tty_nr), told even for a
   * process that hides its descriptors and environment (Codex marks itself not dumpable); null where it cannot be read
   */
  ttyNumber?: (pid: number) => Promise<number | null>;
  /**
   * local patch 26: the program in front of a shell's terminal, where hc tells none: hc reads it from the process,
   * which a Codex hides (not dumpable), while the kernel still names the terminal's foreground group (`tpgid`) and its
   * command line. Only a direct child of the shell counts; its folder, which it hides too, is null.
   */
  foreground?: (shellPid: number) => Promise<{ pid: number; name: string; argv: string[]; cwd: string | null } | null>;
  write: (tty: string, text: string) => boolean;
}

/** local patch 26: `terminal` with the program in front of it, told by hc or else by the kernel (ResumeProcesses.foreground) */
export async function withForeground(terminal: Terminal, processes: Pick<ResumeProcesses, "foreground">): Promise<FrontedTerminal | null> {
  if (typeof terminal.pid !== "number") return null;
  if (terminal.foreground != null && terminal.foreground.pid > 0) return terminal as FrontedTerminal;
  const front = await processes.foreground?.(terminal.pid).catch(() => null);
  return front ? { ...terminal, foreground: { ...front, cwd: front.cwd ?? terminal.cwd } } as FrontedTerminal : null;
}

/** The fields of `/proc/<pid>/stat` after the command name: state, ppid, pgrp, session, tty_nr, tpgid, … (null where unreadable) */
async function procStat(pid: number): Promise<string[] | null> {
  try {
    const stat = await Bun.file(`/proc/${pid}/stat`).text();
    return stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  } catch { return null; }
}

/** A write to a pty's terminal end: hc reads it as its program's own output. */
function writeTty(tty: string, text: string): boolean {
  try {
    // never this server's controlling terminal, and never waiting on a pty nobody reads
    const fd = openSync(tty, constants.O_WRONLY | constants.O_NOCTTY | constants.O_NONBLOCK);
    try {
      if (writeSync(fd, text) === Buffer.byteLength(text)) return true;
      // a pty that took only part of it: the sequence is ended, so the agent's next output is not read as part of it
      // (the cut report fails its check and is ignored)
      try { writeSync(fd, "\x1b\\"); } catch {}
      return false;
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
}

/** Linux: /proc says both. */
export const linuxProcesses: ResumeProcesses = {
  environ: readLinuxEnviron,
  tty: async (pid) => {
    for (const fd of [0, 1, 2]) {
      const target = await readlink(`/proc/${pid}/fd/${fd}`).catch(() => null);
      if (target !== null && /^\/dev\/pts\/\d+$/.test(target)) return target;
    }
    return null;
  },
  ttyNumber: async (pid) => {
    const fields = await procStat(pid);
    const number = Number(fields?.[4]);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  },
  foreground: async (shellPid) => {
    const shell = await procStat(shellPid);
    const group = Number(shell?.[5]);
    if (!Number.isSafeInteger(group) || group <= 1 || group === shellPid) return null;
    const leader = await procStat(group);
    if (leader === null || Number(leader[1]) !== shellPid) return null;
    try {
      const argv = (await Bun.file(`/proc/${group}/cmdline`).text()).split("\0").filter(Boolean);
      const name = (await Bun.file(`/proc/${group}/comm`).text()).trim();
      if (argv.length === 0) return null;
      const cwd = await readlink(`/proc/${group}/cwd`).catch(() => null);
      return { pid: group, name, argv, cwd };
    } catch { return null; }
  },
  write: writeTty,
};

/** macOS: both from the kernel's process records (`ps -E` shows no environment on macOS 27), this user's processes only. */
export const darwinProcesses: ResumeProcesses = {
  environ: async (pid) => darwinProcess.environment(pid)?.split("\0") ?? null,
  tty: async (pid) => {
    const tty = darwinTerminal(pid)?.tty;
    return tty !== undefined && /^ttys\d+$/.test(tty) ? `/dev/${tty}` : null;
  },
  write: writeTty,
};

/** How this PC's processes are read for a report, null where they cannot be (Windows: resume runs through PowerShell there). */
export function platformProcesses(platform: NodeJS.Platform = process.platform): ResumeProcesses | null {
  return platform === "linux" ? linuxProcesses : platform === "darwin" ? darwinProcesses : null;
}

/** How long one terminal's conversation is looked up: one that takes longer is told as unknown, never holding up the rest. */
const LOOKUP_MS = 5_000;

export interface ResumeReportsOptions {
  hc: Pick<HcConnection, "call">;
  resumeOf?: (terminal: FrontedTerminal, environ: readonly string[] | null) => Promise<AgentResume | null>;
  processes: ResumeProcesses;
  now?: () => number;
  /**
   * local patch 15: the ledger of the reports Ovis writes itself (runtime.ts), so the self-report binding
   * (codex-self-report.ts) never takes one of them for a Codex's own, after a restart of this server too.
   */
  own?: SelfReportSource & { ledger: ResumeLedger };
  /** a process's start in ticks and on the wall clock (process-start.ts) */
  started?: (pid: number) => { ticks: number | null; ms: number | null };
  /**
   * local patch 26: the conversations no report brings back, each sweep: `classify` tells the one in front of a terminal
   * (null: none), `observe` keeps them (resume-candidates.ts)
   */
  candidates?: {
    classify: (terminal: FrontedTerminal) => Promise<CandidateLaunch | null>;
    observe: (listed: readonly Terminal[], found: readonly { terminal: FrontedTerminal; launch: CandidateLaunch }[], screens: ReadonlyMap<string, string>, reported: ReadonlySet<string>) => void;
    /** the terminals whose screen tells whether their agent was ended by a person or died */
    awaiting: (found: readonly { terminal: FrontedTerminal; launch: CandidateLaunch }[]) => string[];
    /** local patch 26B: what follows a sweep's look: the resumes after a reboot a person let Ovis make (resume-auto.ts) */
    settle?: () => Promise<void>;
  };
}

/** What was last reported into a terminal: for which process, and the conversation (null: taken back). */
type Reported = { pid: number; key: string | null; sent: string };

/**
 * Reports, for each kept terminal of a local core at 0.1.23 or later, how the agent in front of it comes back
 * (agentResume), whenever that command, its process or its folder changes. One sweep at a time.
 */
export class ResumeReports {
  private readonly reported = new Map<string, Reported>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping: Promise<void> | null = null;
  private failed: string | null = null;
  private stopped = false;
  private closeFronts: (() => void) | null = null;
  private readonly resumeOf: (terminal: FrontedTerminal, environ: readonly string[] | null) => Promise<AgentResume | null>;
  private readonly processes: ResumeProcesses;
  private readonly now: () => number;

  constructor(private readonly options: ResumeReportsOptions) {
    this.resumeOf = options.resumeOf ?? ((terminal, environ) => agentResume(terminal, environ));
    this.processes = options.processes;
    this.now = options.now ?? Date.now;
  }

  start(everyMs = RESUME_SWEEP_MS): void {
    if (this.timer !== null) return;
    void this.sweep();
    this.timer = setInterval(() => void this.sweep(), everyMs);
    this.timer.unref?.();
    void this.watchFronts();
  }

  /**
   * local patch 26B: a look as soon as hc tells a program in front of a terminal changed, not up to a sweep later: an
   * agent a person ends just before the PC shuts down is then told from one the shutdown took (resume-candidates.ts).
   * Only where candidates are kept and the core streams its events; the sweeps go on as before without it.
   */
  private async watchFronts(): Promise<void> {
    const hc = this.options.hc as Partial<Pick<HcConnection, "open">>;
    if (this.options.candidates === undefined || hc.open === undefined) return;
    let soon: ReturnType<typeof setTimeout> | null = null;
    try {
      const { channel } = await openEventStream(hc as Pick<HcConnection, "open">, {
        event: (event) => {
          if (event.type !== "foreground" || soon !== null || this.stopped) return;
          soon = setTimeout(() => { soon = null; void this.sweep(); }, FRONT_SETTLE_MS);
          soon.unref?.();
        },
        resync: () => {}, tooLong: () => {},
      });
      if (this.stopped) { void channel.close(); return; }
      this.closeFronts = () => { if (soon !== null) clearTimeout(soon); void channel.close(); };
    } catch { /* the sweeps still run every RESUME_SWEEP_MS */ }
  }

  /** No report is written after this, a sweep still running included; settled once that sweep asks the core nothing more. */
  stop(): Promise<void> {
    this.stopped = true;
    this.closeFronts?.();
    this.closeFronts = null;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    return this.sweeping ?? Promise.resolve();
  }

  /**
   * One look at the terminals; a sweep asked for while one runs is that one. A failure is told once until a sweep
   * succeeds, and not at all once stopped: its server is ending, and the failure is its line's going.
   */
  sweep(): Promise<void> {
    this.sweeping ??= this.look().then(() => { this.failed = null; }, (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (message !== this.failed && !this.stopped) console.warn(`[herdr-core] resume reports: ${message}`);
      this.failed = message;
    }).finally(() => { this.sweeping = null; });
    return this.sweeping;
  }

  private async lookUp(terminal: FrontedTerminal): Promise<{ environ: string[] | null; resume: AgentResume | null }> {
    const environ = await this.processes.environ(terminal.foreground.pid);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"unknown">((resolve) => { timer = setTimeout(() => resolve("unknown"), LOOKUP_MS); });
    try {
      // a lookup that fails or runs late is a conversation not told: never one left as it was
      const resume = await Promise.race([this.resumeOf(terminal, environ).catch((): "unknown" => "unknown"), late]);
      return { environ, resume };
    } finally {
      clearTimeout(timer);
    }
  }

  private async look(): Promise<void> {
    const { terminals } = await this.options.hc.call("terminal.list", {});
    // another machine's terminals are listed by this core too: their pids are not this PC's
    // local patch 26: a program hc cannot read (a Codex) is told by the kernel instead (withForeground)
    const local = await Promise.all(terminals.filter((terminal) => !onOtherMachine(terminal.address)).map(async (terminal) =>
      terminal.state === "live" ? await withForeground(terminal, this.processes) ?? terminal : terminal));
    const fronted = local.filter((terminal): terminal is FrontedTerminal => terminal.keep === true
      && terminal.state === "live" && typeof terminal.pid === "number" && terminal.foreground != null && terminal.foreground.pid > 0);
    const found = await Promise.all(fronted.map(async (terminal) => ({ terminal, ...await this.lookUp(terminal) })));
    const shown = new Map<string, number>();
    for (const { resume } of found) if (resume !== null && resume !== "unknown" && resume !== "withdraw") shown.set(resume.key, (shown.get(resume.key) ?? 0) + 1);
    // a report's process that ended took its report with it (hc drops it): only the one in front now holds one
    for (const [address, last] of this.reported) if (!fronted.some((terminal) => terminal.address === address && terminal.foreground.pid === last.pid)) this.reported.delete(address);
    // what is taken back goes first, so a conversation that moved to another terminal is never armed in both
    const order = (resume: AgentResume | null) => resume === "unknown" || resume === "withdraw" || (resume !== null && shown.get(resume.key)! > 1) ? 0 : 1;
    const waiting: typeof found = [];
    for (const entry of found.sort((left, right) => order(left.resume) - order(right.resume))) if (await this.report(entry, shown) === "held") waiting.push(entry);
    // a conversation another terminal let go of later in the same sweep
    for (const entry of waiting) await this.report(entry, shown);
    const lookups = found;
    const candidates = this.options.candidates;
    if (candidates !== undefined && !this.stopped) {
      const launches = await Promise.all(fronted.map(async (terminal) => ({ terminal, launch: await candidates.classify(terminal).catch(() => null) })));
      const found = launches.flatMap(({ terminal, launch }) => launch === null ? [] : [{ terminal, launch }]);
      const screens = new Map<string, string>();
      for (const address of candidates.awaiting(found)) {
        const read = await this.options.hc.call("terminal.read", { terminal: address, lines: 400 }).catch(() => null) as { text?: unknown } | null;
        if (typeof read?.text === "string") screens.set(address, read.text);
      }
      // a terminal whose agent a report brings back now holds no candidate (one Ovis turned to report again)
      const reported = new Set(lookups.flatMap(({ terminal, resume }) => resume !== null && typeof resume === "object" ? [terminal.address] : []));
      candidates.observe(local, found, screens, reported);
      if (!this.stopped) await candidates.settle?.().catch((error: unknown) => console.warn(`[herdr-core] resume after reboot: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  /** One terminal's report, or "held" while another terminal still holds the report of its conversation. */
  private async report({ terminal, environ, resume }: { terminal: FrontedTerminal; environ: string[] | null; resume: AgentResume | null }, shown: ReadonlyMap<string, number>): Promise<"held" | void> {
    if (resume === null) return;
    const pid = terminal.foreground.pid;
    const last = this.reported.get(terminal.address);
    // local patch 26: one Ovis may no longer report: only a report this server wrote for this process is taken back,
    // as this run or its ledger (an earlier run's) tells it; a word not known to be Ovis's is left as it is
    if (resume === "withdraw") {
      const ours = last?.pid === pid ? last.key !== null : this.ownArmed(terminal.address, pid);
      if (ours && await this.send(terminal, environ, { pid, time: this.seconds(), clear: true })) this.reported.set(terminal.address, { pid, key: null, sent: "clear" });
      return;
    }
    // a conversation that cannot be told now, or one two terminals show: whatever was reported for this process, by
    // this run or an earlier one of this server, is taken back, once
    if (resume === "unknown" || shown.get(resume.key)! > 1) {
      if (!(last?.pid === pid && last.key === null) && await this.send(terminal, environ, { pid, time: this.seconds(), clear: true })) this.reported.set(terminal.address, { pid, key: null, sent: "clear" });
      return;
    }
    const sent = JSON.stringify([resume.argv, terminal.foreground.cwd]);
    if (last?.pid === pid && last.sent === sent) return;
    // another terminal still holds this conversation's report (its change did not get through): not a second one
    if ([...this.reported].some(([address, other]) => address !== terminal.address && other.key === resume.key)) return "held";
    if (await this.send(terminal, environ, { pid, time: this.seconds(), argv: resume.argv, cwd: terminal.foreground.cwd })) this.reported.set(terminal.address, { pid, key: resume.key, sent });
  }

  private ownArmed(address: string, pid: number): boolean {
    const start = (this.options.started ?? ((of: number) => ({ ticks: processStartIdentity(of), ms: processStartedAt(of) })))(pid).ticks;
    return this.options.own?.ledger.armed(address, pid, start) === true;
  }

  private seconds(): number {
    return Math.floor(this.now() / 1000);
  }

  /**
   * Written only into the terminal's own pty, the one its first process and the agent both read, and a command only
   * while the process it was read from is still the one in front.
   */
  private async send(terminal: FrontedTerminal, environ: string[] | null, report: ResumeReport): Promise<boolean> {
    // local patch 26: a Codex hides its environment and descriptors (not dumpable) and drops the token from its own;
    // the terminal's first process, its shell, holds the token hc gave the terminal, and the kernel still tells which
    // terminal the agent reads
    const own = await this.processes.tty(terminal.pid!);
    let token = environ === null ? null : envEntry(environ, "OSC7577_TOKEN");
    let tty = await this.processes.tty(report.pid);
    if (environ === null && tty === null && own !== null && this.processes.ttyNumber !== undefined) {
      const [agent, shell] = await Promise.all([this.processes.ttyNumber(report.pid), this.processes.ttyNumber(terminal.pid!)]);
      if (agent !== null && agent === shell) {
        tty = own;
        const rootEnviron = await this.processes.environ(terminal.pid!);
        token = rootEnviron === null ? null : envEntry(rootEnviron, "OSC7577_TOKEN");
      }
    }
    if (this.stopped || token === null || tty === null || tty !== own) return false;
    if (!("clear" in report)) {
      const now = await this.options.hc.call("terminal.get", { terminal: terminal.address }).catch(() => null);
      const front = now === null ? null : await withForeground(now, this.processes);
      if (front?.foreground.pid !== report.pid || this.stopped) return false;
    }
    const text = resumeReport(report, token);
    if (text === null || !this.processes.write(tty, text)) return false;
    // local patch 15: this server's own word, told from a program's after a restart too (resume-ledger.ts)
    const started = (this.options.started ?? ((of: number) => ({ ticks: processStartIdentity(of), ms: processStartedAt(of) })))(report.pid);
    this.options.own?.ledger.record({ address: terminal.address, pid: report.pid, start: started.ticks, time: report.time, clear: "clear" in report,
      digest: reportDigest("clear" in report ? null : { argv: report.argv, cwd: report.cwd }) });
    return true;
  }
}

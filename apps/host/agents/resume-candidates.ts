/**
 * local patch 26: conversations hc cannot bring back by itself after a restart, kept so a person can bring them back.
 *
 * hc resumes a lost terminal from the OSC 7577 report of the program that ran there (resume-report.ts). Some agents
 * withhold that report on purpose: Codex with `--yolo` (its own reporter is off, as an approval-less session must not
 * start unattended) and Agy with `--dangerously-skip-permissions` (agyResumeArgv refuses it for the same reason). Their
 * conversation is not lost: this keeps, for each kept terminal running one, which conversation, where, in which store
 * (CODEX_HOME) and with which permissions, so the terminal hc brings back as a plain shell can offer it again. Nothing
 * starts on its own: a person resumes or discards each one (resume-candidate-routes.ts).
 *
 * A candidate is told from an agent a person ended by its terminal: the same shell still in front once the agent is
 * gone (twice, ten seconds apart) is an end, so it is dropped; a terminal whose shell is another process now (hc brought
 * it back after a reboot, a core restart or a loss) is a restart, so it is kept for resume. What cannot be told keeps it.
 * The executable and config a resume would run are fingerprinted, so a changed one asks again. No token, key or
 * environment is kept: only paths, ids and the flags the agent ran with.
 */
import { createHash, randomUUID } from "node:crypto";
import { Database } from "bun:sqlite";
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readlinkSync, readSync, realpathSync, statSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { Terminal } from "../../../packages/hc/hc-api.generated.ts";
import { readStateDocument, writeStateDocument } from "../platform/state-document.ts";
import { processStartIdentity } from "../platform/process-start.ts";
import { codexIndexedNames } from "./codex/codex-session-labels.ts";
import { codexLaunchOptions, isDefaultCodexHome } from "./codex/codex-launch-options.ts";
import { agyHomeStore, agyResumeArgv, codexHomeOf, conversationReaders, type ConversationReaders, type FrontedTerminal } from "./resume-report.ts";

export type CandidateAgent = "codex" | "agy";
/** The permissions an agent ran with that keep its report back: Codex `--yolo`, Agy `--dangerously-skip-permissions`. */
export type CandidatePermission = "yolo" | "skip-permissions" | "default";

/** A file a resume would run or read, as it was when the conversation ran: a changed one asks the person again. */
export interface Fingerprint { path: string; size: number; mtimeMs: number; ino: number; digest: string | null }

export interface CandidateLaunch {
  agent: CandidateAgent;
  conversation: string;
  cwd: string;
  /** the CODEX_HOME it ran with, carried into the resume; null: the default store */
  home: string | null;
  permission: CandidatePermission;
  /** the agent's own arguments that open the conversation again with the same permissions */
  args: string[];
  /** the program that ran (absolute) */
  executable: string;
  /** the config that decides where and how it runs (Codex: the home's config.toml; Agy: settings.json) */
  config: string | null;
  /** local patch 26B: the hooks file it runs (Codex: the home's hooks.json), checked as its config is */
  hooks?: string | null;
}

/** One running process, told from a later one with its pid by the boot it ran in and its start. */
export interface ProcessMark { boot: string; pid: number; start: number | null }

export type CandidateState = "running" | "restorable";

export interface ResumeCandidate extends CandidateLaunch {
  id: string;
  title: string | null;
  team: boolean;
  executablePrint: Fingerprint | null;
  configPrint: Fingerprint | null;
  /** the hc terminal it ran in: its address and when hc made it (an address used again by another terminal is not it) */
  terminal: { address: string; created: number | null };
  /** the agent and the terminal's own shell, when last seen running */
  owner: ProcessMark;
  shell: ProcessMark | null;
  seenMs: number;
  recordedMs: number;
  state: CandidateState;
  /** sweeps in a row that saw its shell alive with the agent gone */
  gone: number;
  /** local patch 26B: the hooks file's print, as it was when the process was first seen */
  hooksPrint?: Fingerprint | null;
  /** local patch 26B: the store folder it ran in (CODEX_HOME), as the file system told it when the process was first seen */
  homeIdentity?: string | null;
  /**
   * local patch 26B: its terminal came back in another boot than the one it ran in: which boots, when it was last seen
   * running and how many sweeps had seen it gone before (resume-auto.ts decides from these whether it ran until a reboot)
   */
  reboot?: { from: string; to: string; seenMs: number; gone: number };
  /** local patch 26B: what Ovis did with it by itself in this boot: started, or held for a person with the reason */
  auto?: { boot: string; outcome: "starting" | "started" | "held"; code: string | null };
}

/** How long a kept conversation is offered: older ones can only be discarded. */
export const CANDIDATE_STALE_MS = 14 * 24 * 60 * 60 * 1000;
/**
 * local patch 26B: how often a running candidate's last-seen time is saved when nothing else of it changed: every sweep
 * (10 s), so a reboot is told from an older record by it (resume-auto.ts LIVE_MS)
 */
const HEARTBEAT_MS = 9_000;
/** Sweeps in a row that must see the same shell without the agent before that counts as an end. */
const ENDED_AFTER = 2;
const MAX_CANDIDATES = 64;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AGY_SKIP = /^--?dangerously-skip-permissions(?:=(?:true|1|t|T|TRUE|True))?$/;

/**
 * The Codex in front of `terminal` no report brings back, as a candidate: one run with `--yolo`, or one in a home other
 * than the default that Ovis may not report for (`autoResumes`); null for any other or one whose home cannot be told.
 */
export async function codexCandidate(terminal: FrontedTerminal, read: Pick<ConversationReaders, "codex" | "codexLocal">, homeOf: (pid: number) => Promise<string | null>,
  autoResumes: (home: string, terminal: FrontedTerminal) => Promise<boolean> = async () => false): Promise<CandidateLaunch | null> {
  const front = terminal.foreground;
  const options = codexLaunchOptions(front.argv);
  const executable = front.argv[0];
  if (options === null || executable === undefined || !isAbsolute(executable)) return null;
  // a home not told is held, never taken for the default store: the two may share one conversation store
  const home = await homeOf(front.pid);
  if (home === null) return null;
  const team = !isDefaultCodexHome(home);
  // without --yolo only a Codex no report brings back: a team home Ovis may not report for (resume-report.ts)
  if (!options.yolo && (!team || await autoResumes(home, terminal))) return null;
  const thread = await (read.codexLocal ?? read.codex)(terminal, home);
  if (thread === null || !UUID.test(thread)) return null;
  const id = thread.toLowerCase();
  return {
    agent: "codex", conversation: id, cwd: front.cwd, home: team ? home : null, permission: options.yolo ? "yolo" : "default",
    args: options.yolo ? ["resume", id, "--yolo"] : ["resume", id], executable, config: join(home, "config.toml"), hooks: join(home, "hooks.json"),
  };
}

/** The Agy in front of `terminal` run with `--dangerously-skip-permissions`, as a candidate; null for any other. */
export async function agyCandidate(terminal: FrontedTerminal, read: Pick<ConversationReaders, "agy">, executableOf: (pid: number) => string | null, user = homedir()): Promise<CandidateLaunch | null> {
  const front = terminal.foreground;
  if (!front.argv.slice(1).some((word) => AGY_SKIP.test(word))) return null;
  const shown = await read.agy(terminal);
  if (shown === null || !agyHomeStore(shown.root, user)) return null;
  const rest = front.argv.filter((word, index) => index === 0 || !AGY_SKIP.test(word));
  const base = agyResumeArgv(rest, shown.conversation);
  const executable = executableOf(front.pid) ?? (isAbsolute(front.argv[0] ?? "") ? front.argv[0]! : null);
  if (base === null || executable === null) return null;
  return {
    agent: "agy", conversation: shown.conversation, cwd: front.cwd, home: null, permission: "skip-permissions",
    args: [...base.slice(1), "--dangerously-skip-permissions"], executable, config: join(user, ".gemini", "antigravity-cli", "settings.json"),
  };
}

/** The executable a process runs, where the kernel tells it (an Agy is dumpable; a Codex is not, and names its own path). */
function processExecutable(pid: number): string | null {
  try { return readlinkSync(`/proc/${pid}/exe`); } catch { return null; }
}

/** The candidate the agent in front of `terminal` is, if any: a `--yolo` Codex, a `--dangerously-skip-permissions` Agy. */
export async function classifyCandidate(terminal: FrontedTerminal): Promise<CandidateLaunch | null> {
  return await codexCandidate(terminal, conversationReaders, codexHomeOf, conversationReaders.codexAutoResume) ?? await agyCandidate(terminal, conversationReaders, processExecutable);
}

const digests = new Map<string, string>();

/** A file's identity and SHA-256, the digest read again only when its size, time or inode changed. */
export function fingerprint(path: string | null): Fingerprint | null {
  if (path === null) return null;
  try {
    const real = realpathSync(path);
    const file = statSync(real);
    if (!file.isFile()) return null;
    const key = `${real}\0${file.ino}\0${file.size}\0${file.mtimeMs}`;
    let digest = digests.get(key) ?? null;
    if (digest === null) {
      const hash = createHash("sha256");
      const fd = openSync(real, "r");
      try {
        const buffer = Buffer.allocUnsafe(1 << 20);
        for (let read; (read = readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, read));
      } finally { closeSync(fd); }
      digest = hash.digest("hex");
      digests.set(key, digest);
      if (digests.size > 256) digests.delete(digests.keys().next().value!);
    }
    return { path: real, size: file.size, mtimeMs: file.mtimeMs, ino: file.ino, digest };
  } catch { return null; }
}

/** What changed since the conversation ran: its executable or its config (path, content). */
export function changedPrints(candidate: Pick<ResumeCandidate, "executable" | "config" | "executablePrint" | "configPrint" | "hooks" | "hooksPrint">, print = fingerprint): ("executable" | "config")[] {
  const changed: ("executable" | "config")[] = [];
  const executable = print(candidate.executable);
  if (executable === null || candidate.executablePrint === null || executable.path !== candidate.executablePrint.path || executable.digest !== candidate.executablePrint.digest) changed.push("executable");
  const config = print(candidate.config);
  const hooks = candidate.hooks === undefined ? undefined : print(candidate.hooks);
  const differs = (now: Fingerprint | null | undefined, then: Fingerprint | null | undefined) => (now?.digest ?? null) !== (then?.digest ?? null) || (now?.path ?? null) !== (then?.path ?? null);
  if (differs(config, candidate.configPrint) || (hooks !== undefined && differs(hooks, candidate.hooksPrint))) changed.push("config");
  return changed;
}

/** The conversation's title where its agent keeps one: Codex's session index, Agy's summaries. */
export function conversationTitle(launch: Pick<CandidateLaunch, "agent" | "conversation" | "home">, user = homedir()): string | null {
  try {
    if (launch.agent === "codex") {
      const index = join(launch.home ?? join(user, ".codex"), "session_index.jsonl");
      if (!existsSync(index)) return null;
      return codexIndexedNames(readFileSync(index, "utf8").split("\n")).get(launch.conversation) ?? null;
    }
    const db = new Database(join(user, ".gemini", "antigravity-cli", "conversation_summaries.db"), { readonly: true });
    try {
      return db.query<{ title: string }, [string]>("SELECT substr(title, 1, 200) AS title FROM conversation_summaries WHERE conversation_id = ?").get(launch.conversation)?.title || null;
    } finally { db.close(); }
  } catch { return null; }
}

/** Whether the conversation is still there to open: Codex's rollout in its store, Agy's folder. */
export function conversationKept(launch: Pick<CandidateLaunch, "agent" | "conversation" | "home">, user = homedir()): boolean {
  if (launch.agent === "agy") return existsSync(join(user, ".gemini", "antigravity-cli", "brain", launch.conversation));
  const sessions = join(launch.home ?? join(user, ".codex"), "sessions");
  try {
    for (const path of new Bun.Glob(`**/rollout-*-${launch.conversation}.jsonl`).scanSync({ cwd: sessions, onlyFiles: true, followSymlinks: true })) if (path) return true;
  } catch {}
  return false;
}

/** local patch 26B: a folder's identity, the device and inode of its real path; null where it cannot be read */
export function folderIdentity(path: string): string | null {
  try { const real = statSync(realpathSync(path)); return real.isDirectory() ? `${real.dev}:${real.ino}` : null; } catch { return null; }
}

/**
 * local patch 26B: whether this PC or this user's session is shutting down (systemd: "stopping"). Asked only when an
 * agent a record holds is no longer seen; unknown is no.
 */
export function shuttingDown(): boolean {
  for (const scope of [[], ["--user"]]) {
    try {
      const answer = Bun.spawnSync(["systemctl", ...scope, "is-system-running"], { stdout: "pipe", stderr: "ignore", timeout: 2000 });
      if (answer.stdout.toString().trim() === "stopping") return true;
    } catch {}
  }
  return false;
}

/** This boot's id: a pid and start of another boot is another process. */
export function bootId(): string {
  try { return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim(); } catch { return "unknown"; }
}

export interface CandidateDeps {
  /** local patch 26B: a folder's identity (device and inode of its real path); null where it cannot be read */
  identity?: (path: string) => string | null;
  /** local patch 26B: whether this PC or this user's session is shutting down now: what the shutdown takes is no end */
  stopping?: () => boolean;
  now: () => number;
  boot: () => string;
  started: (pid: number) => number | null;
  print: (path: string | null) => Fingerprint | null;
  title: (launch: CandidateLaunch) => string | null;
}

const realDeps: CandidateDeps = { now: Date.now, boot: bootId, started: processStartIdentity, print: fingerprint, title: (launch) => conversationTitle(launch), identity: folderIdentity, stopping: shuttingDown };

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[A-Za-z]`, "g");
/** what Codex prints above "To reconnect, run:" when a person ended it (codex-rs tui/src/app/exit_summary.rs); "Work may still be running." is an error's */
const CODEX_USER_ENDS = new Set(["Disconnected. No turn is running.", "Disconnected from this task. Any running work continues.", "Disconnected from this task. The current turn was stopped."]);

/**
 * Whether the screen of a terminal whose agent is gone ends with the lines that agent prints when a person ends it,
 * right above the shell's one prompt line, for this conversation. Codex 0.178 (exit_summary.rs): on its shared daemon
 * the reason, "To reconnect, run:", "  codex resume <id>", then an optional stop hint and token usage; on its own, an
 * optional token usage, "To continue this session, run:", "  codex resume <id>" and an optional "Or run …". An error
 * exit prints "ERROR: …" first, or "Work may still be running." as its reason. Agy 1.5: "Resume with -c (or command
 * below):" and "agy --conversation=<id>". A command line typed, a shell's "killed", or anything printed below the
 * lines (an earlier exit, a later command) is no end: the candidate is kept.
 */
export function endedByPerson(entry: Pick<ResumeCandidate, "agent" | "conversation">, screen: string): boolean {
  const lines = screen.replace(ANSI, "").split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() !== "");
  const id = entry.conversation.toLowerCase();
  // the last line must be the shell's own prompt: one it printed before, ahead of the command typed there; a kill, a
  // fault or any other output is not, and a prompt not seen before cannot be told from them
  const prompt = lines.at(-1);
  if (prompt === undefined || prompt.toLowerCase().includes(id) || !lines.slice(0, -1).some((line) => line.startsWith(`${prompt} `))) return false;
  const body = lines.slice(0, -1);
  if (entry.agent === "agy") {
    const [head, command] = body.slice(-2);
    return head?.trim() === "Resume with -c (or command below):" && command !== undefined
      && /^agy(?: \S+)*$/.test(command.trim()) && command.trim().split(" ").includes(`--conversation=${id}`);
  }
  let at = body.length - 1;
  while (at >= 0 && body[at]!.trim() !== "To continue this session, run:" && body[at]!.trim() !== "To reconnect, run:") at--;
  if (at < 0) return false;
  const daemon = body[at]!.trim() === "To reconnect, run:";
  const command = body[at + 1];
  if (command === undefined || !command.startsWith("  ") || !new RegExp(`^codex resume ${id}$`, "i").test(command.trim())) return false;
  const after = body.slice(at + 2);
  const trailing = daemon ? after.every((line) => line.startsWith("Stop the current turn: ") || line.startsWith("Token usage")) && after.length <= 2
    : after.every((line) => line.startsWith("Or run ")) && after.length <= 1;
  if (!trailing) return false;
  const before = body.slice(Math.max(0, at - 2), at).map((line) => line.trim());
  if (before.some((line) => line.startsWith("ERROR:"))) return false;
  return !daemon || CODEX_USER_ENDS.has(before.at(-1) ?? "");
}

const sameMark = (a: ProcessMark | null, b: ProcessMark | null): boolean | null =>
  a === null || b === null || a.start === null || b.start === null ? null : a.boot === b.boot && a.pid === b.pid && a.start === b.start;

/**
 * The kept candidates (`resume-candidates.json` in the state folder, 0600), updated by each resume-report sweep. Saved at
 * each change, so a reboot, an Ovis restart or a core restart between sweeps loses none.
 */
export class ResumeCandidates {
  private candidates: ResumeCandidate[] = [];
  private readonly resuming = new Set<string>();
  private savedMs = 0;
  private readonly deps: CandidateDeps;

  constructor(private readonly path: string | null, deps: Partial<CandidateDeps> = {}) {
    this.deps = { ...realDeps, ...deps };
    if (path === null) return;
    const disk = readStateDocument(path);
    if (disk.kind === "json" && Array.isArray(disk.value)) this.candidates = (disk.value as ResumeCandidate[]).filter((entry) => entry && typeof entry.id === "string" && typeof entry.conversation === "string");
  }

  list(): readonly ResumeCandidate[] { return this.candidates; }

  get(id: string): ResumeCandidate | undefined { return this.candidates.find((entry) => entry.id === id); }

  /**
   * One sweep: `listed`, every terminal of this PC's core; `found`, the candidates the agents in front of them are now.
   * Each found one is recorded running; a running one not found again is an end when its shell is the same process,
   * a restart (kept, restorable) when its shell is another; a restorable one whose conversation runs again is done.
   */
  /** The terminals whose running candidate was not found this sweep: their screens tell an end from a crash (observe). */
  awaiting(found: readonly { terminal: FrontedTerminal; launch: CandidateLaunch }[]): string[] {
    const running = new Set(found.map(({ launch }) => `${launch.agent}\0${launch.conversation}`));
    return this.candidates.filter((entry) => entry.state === "running" && !running.has(`${entry.agent}\0${entry.conversation}`)).map((entry) => entry.terminal.address);
  }

  observe(listed: readonly Terminal[], found: readonly { terminal: FrontedTerminal; launch: CandidateLaunch }[], screens: ReadonlyMap<string, string> = new Map(),
    reported: ReadonlySet<string> = new Set()): void {
    const now = this.deps.now();
    const boot = this.deps.boot();
    let changed = false;
    const mark = (pid: number | null | undefined): ProcessMark | null => typeof pid === "number" && pid > 0 ? { boot, pid, start: this.deps.started(pid) } : null;
    const running = new Set(found.map(({ launch }) => `${launch.agent}\0${launch.conversation}`));
    for (const { terminal, launch } of found) {
      const owner = mark(terminal.foreground.pid)!;
      const existing = this.candidates.find((entry) => entry.agent === launch.agent && entry.conversation === launch.conversation);
      // the terminal moved on to another conversation: the one it ran before ended there
      const before = this.candidates.find((entry) => entry.terminal.address === terminal.address && entry !== existing && entry.state === "running");
      if (before !== undefined) { this.candidates.splice(this.candidates.indexOf(before), 1); changed = true; }
      // the same process as before keeps what its first look found: a later look that read another home (the stores
      // are shared) or a program replaced while it runs never moves the mode or the prints a resume is checked against
      // the process, not the conversation, is what a home and prints belong to: a /new or /resume in it keeps them
      const origin = [existing, before].find((entry) => entry !== undefined && sameMark(entry.owner, owner) === true);
      const same = origin !== undefined;
      const kept = origin !== undefined ? { home: origin.home, config: origin.config, executable: origin.executable, ...(origin.hooks === undefined ? {} : { hooks: origin.hooks }) } : {};
      const next: ResumeCandidate = {
        ...launch,
        ...kept,
        id: existing?.id ?? randomUUID(),
        title: this.deps.title(launch) ?? existing?.title ?? null,
        team: (origin?.home ?? (same ? null : launch.home)) !== null,
        executablePrint: origin !== undefined ? origin.executablePrint : this.deps.print(launch.executable),
        configPrint: origin !== undefined ? origin.configPrint : this.deps.print(launch.config),
        ...((origin?.home ?? launch.home) === null ? {} : { homeIdentity: origin !== undefined ? origin.homeIdentity ?? null : (this.deps.identity ?? folderIdentity)(launch.home!) }),
        ...((origin?.hooks ?? launch.hooks) === undefined ? {} : { hooksPrint: origin !== undefined ? origin.hooksPrint ?? null : this.deps.print(launch.hooks ?? null) }),
        terminal: { address: terminal.address, created: typeof terminal.created_ms === "number" ? terminal.created_ms : null },
        owner,
        shell: mark(terminal.pid),
        seenMs: now,
        recordedMs: existing?.recordedMs ?? now,
        state: "running",
        gone: 0,
      };
      if (existing === undefined) this.candidates.push(next);
      else this.candidates.splice(this.candidates.indexOf(existing), 1, next);
      changed ||= existing === undefined || JSON.stringify({ ...existing, seenMs: 0 }) !== JSON.stringify({ ...next, seenMs: 0 });
    }
    for (const entry of [...this.candidates]) {
      if (entry.state === "running" && reported.has(entry.terminal.address) && !running.has(`${entry.agent}\0${entry.conversation}`)) { this.drop(entry); changed = true; continue; }
      if (running.has(`${entry.agent}\0${entry.conversation}`)) continue;
      const terminal = listed.find((one) => one.address === entry.terminal.address);
      const sameTerminal = terminal !== undefined && (entry.terminal.created === null || terminal.created_ms === entry.terminal.created);
      if (entry.state === "restorable") continue;
      // its own process still in front: a lookup that failed this sweep, not an end
      if (sameTerminal && terminal.state === "live" && sameMark(entry.owner, mark(terminal.foreground?.pid)) === true) continue;
      // local patch 26B: a terminal of another boot not listed yet (the core is still bringing them back): kept as it was
      if (terminal === undefined && entry.owner.boot !== boot) continue;
      // local patch 26B: while this PC shuts down, an agent, a shell or a terminal going is the shutdown's doing, never a
      // person's end or a crash: the record stays as it was last seen running (a person's exit lines still drop it)
      const shuttingDown = this.deps.stopping?.() === true;
      if (!sameTerminal || terminal.state !== "live") {
        if (shuttingDown) continue;
        // closed, or its address now names another terminal: what ran there is not coming back to it
        if (++entry.gone >= ENDED_AFTER) this.drop(entry);
        changed = true;
        continue;
      }
      const same = sameMark(entry.shell, mark(terminal.pid));
      if (same === false) {
        // local patch 26B: another boot brought its terminal back: what is known of its last running moments, for resume-auto.ts
        if (entry.shell !== null && entry.shell.boot !== boot) entry.reboot = { from: entry.owner.boot, to: boot, seenMs: entry.seenMs, gone: entry.gone };
        entry.state = "restorable"; entry.gone = 0; changed = true; continue;
      }
      // the same shell is back in front: an end a person made shows its agent's resume line; a crash or a kill shows
      // none, and neither does a screen that could not be read: kept for a person to resume
      const screen = screens.get(entry.terminal.address);
      if (same === true && screen !== undefined && endedByPerson(entry, screen)) this.drop(entry);
      else if (shuttingDown) continue;
      else if (++entry.gone >= ENDED_AFTER) { entry.state = "restorable"; entry.gone = 0; }
      changed = true;
    }
    if (this.candidates.length > MAX_CANDIDATES) { this.candidates.sort((a, b) => b.seenMs - a.seenMs).length = MAX_CANDIDATES; changed = true; }
    // local patch 26B: a running one's last-seen time, saved at least once a minute
    if (changed || (found.length > 0 && now - this.savedMs >= HEARTBEAT_MS)) this.save();
  }

  /** local patch 26B: this boot, as the records name it */
  bootNow(): string { return this.deps.boot(); }

  /** local patch 26B: what Ovis did by itself with a candidate in this boot, saved before and after it starts; false: not saved */
  setAuto(id: string, auto: NonNullable<ResumeCandidate["auto"]>): boolean {
    const entry = this.get(id);
    if (entry === undefined) return false;
    entry.auto = auto;
    return this.save();
  }

  /**
   * local patch 26B: whether the file these records were read from can be trusted for a resume no one confirms: a
   * regular file (no link) of this user that no one else can write, in a folder of this user no one else can write
   */
  trusted(uid = process.getuid?.() ?? -1): boolean {
    if (this.path === null) return true;
    try {
      const unsafe = (stat: Stats) => stat.uid !== uid || (stat.mode & 0o022) !== 0;
      const folder = lstatSync(dirname(this.path));
      const file = lstatSync(this.path);
      return folder.isDirectory() && !unsafe(folder) && file.isFile() && !unsafe(file);
    } catch { return false; }
  }

  /** Taken out by a person (discarded) or once resumed. */
  discard(id: string): boolean {
    const entry = this.get(id);
    if (entry === undefined) return false;
    this.drop(entry);
    this.save();
    return true;
  }

  /** Held while one resume of it runs: a second click is refused. */
  hold(id: string): (Disposable & { held: true }) | null {
    if (this.resuming.has(id)) return null;
    this.resuming.add(id);
    return { held: true, [Symbol.dispose]: () => { this.resuming.delete(id); } };
  }

  stale(entry: ResumeCandidate): boolean { return this.deps.now() - entry.seenMs > CANDIDATE_STALE_MS; }

  private drop(entry: ResumeCandidate): void {
    const index = this.candidates.indexOf(entry);
    if (index >= 0) this.candidates.splice(index, 1);
  }

  /** false where the records could not be written (local patch 26B: a resume Ovis makes by itself needs its try saved first) */
  private save(): boolean {
    this.savedMs = this.deps.now();
    if (this.path === null) return true;
    try { writeStateDocument(this.path, `${JSON.stringify(this.candidates, null, 1)}\n`, false); return true; }
    catch (error) { console.error(`resume candidates: cannot save ${this.path}: ${error instanceof Error ? error.message : String(error)}`); return false; }
  }
}

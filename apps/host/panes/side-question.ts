/**
 * POST /api/pane/side-question: the chat's `/btw`. A question about the pane's conversation that never
 * enters it, asked while its agent may still be working, and its follow-ups while the card is open.
 *
 * - Claude Code, Codex and OmO: the agent's own CLI copies the conversation's saved session and asks it headless
 *   (`claude -p --resume <session> --fork-session --session-id <new>`, `codex exec fork`, `omo -p --fork` into a
 *   folder of its own). The session file itself is only read. A follow-up goes to that copy (`claude --resume <new>`,
 *   `codex exec resume`, `omo --session`). Tools are narrowed to reading where the CLI can (Claude's `--tools`,
 *   Codex's read-only sandbox, OmO's `--tools`), Claude's copy saves nothing to the project's auto memory, and the
 *   model is told it is a side question. The prompt goes on standard input.
 * - agy has no copy it can make from outside. Its own `/btw` is typed into its terminal, on the person's send,
 *   through herdr's agent.prompt, as a chat message to agy is; its answer is read from agy's files
 *   (`annotations/<conversation>.pbtxt` names the side conversation, whose transcript holds the answer), never
 *   the screen. Where the terminal cannot take it now (it waits on a person, herdr refuses), a new `agy -p`
 *   conversation is asked with a short summary of this one instead, and a follow-up continues that conversation.
 *   A follow-up on agy's own side question continues it (`agy -p --conversation <side>`) while its card is open in
 *   the terminal, which leaves the conversation and the card's screen as they are; with the card closed, a new
 *   conversation is asked with the summary and the side answer.
 * - Any other agent: 422 side_question_unsupported.
 *
 * agy itself notes an open side card in `annotations/<conversation>.pbtxt` and drops the note when the card is dismissed,
 * as for a /btw typed in its terminal; the conversation's transcript and database are not changed.
 *
 * A copy is kept while its card is open, for its follow-ups (`thread` in the answer), and thrown away when the card
 * closes (POST /api/pane/side-question/close; a follow-up still asked is stopped first), after 30 minutes without a
 * question, when more than eight are kept (the one asked longest ago goes), and at the next start of this server for
 * any it could not throw away before (every copy on disk is listed in the state folder, `side-questions.json`, from
 * before its run where its place is known, and leaves the list only once it is gone). Throwing away: the copy's
 * session file (Claude), `codex delete --force` (Codex), its folder (OmO), `agy conversations clean` and its brain
 * folder (agy), and only a copy's own: its file or folder where that kind of copy is kept, under its id, made after
 * its run started, never the conversation asked about; a list entry that names anything else is dropped untouched.
 *
 * Hard caps: at most four asked at once on this server, a question of at most 4,000 characters, two and a half
 * minutes per answer, 16 MiB of output read, an answer of at most 32,000 characters, eight kept copies.
 */
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, sep } from "node:path";
import { AGENT_CATALOG, catalogPlatform } from "../../../packages/protocol/agent-catalog.ts";
import type { ConversationTurn, HerdrPane, SideQuestionAnswer } from "../../../packages/protocol/protocol.ts";
import { parseAgyTranscript } from "../agents/agy/agy.ts";
import { captureAgentCommand, type AgentDetector, type VersionRun } from "./agent-catalog-detect.ts";
import type { AgyStore } from "../agents/agy/agy-store.ts";
import type { NativeTranscript } from "./transcript-paths.ts";
import { badRequest, jsonResponse, readJsonObject, setRequestRoute } from "../platform/http.ts";
import { errorResponse } from "../herdr/worded-errors.ts";

export const SIDE_QUESTION_PATH = "/api/pane/side-question";
export const SIDE_QUESTION_CLOSE_PATH = "/api/pane/side-question/close";
export const MAX_QUESTION_CHARS = 4000;
const MAX_ASKING = 4;
/** under the 165 s another PC's request is waited for (machine-routing.ts slowMachinePath) */
const ANSWER_MS = 150_000;
const OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_ANSWER_CHARS = 32_000;
/** how long agy has to name the side conversation it opened for the typed /btw */
const AGY_OPEN_MS = 20_000;
const AGY_POLL_MS = 250;
const AGY_PRINT_S = 140;
const AGY_SUMMARY_CHARS = 8000;
const AGY_SUMMARY_TURNS = 12;
const AGY_TRANSCRIPT_TAIL = 4 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ASKED = "The user asks a side question (/btw) while the main task may still be running.";
const IN_COPY = "You are answering in a copy of the conversation that is thrown away after your answer: nothing here reaches the main task.";
const IN_NEW = "You are answering in a separate conversation that is thrown away after your answer; the end of the main conversation is below.";
const RULES = "Answer the question briefly and directly from what the conversation knows; you may read files to check, but do not edit"
  + " files, run commands that change anything, or carry on with the main task.";

export const sidePrompt = (question: string): string => `${ASKED} ${IN_COPY} ${RULES}\n\nSide question: ${question}`;
export const summaryPrompt = (summary: string, question: string): string =>
  `${ASKED} ${IN_NEW} ${RULES}\n\n<main-conversation>\n${summary}\n</main-conversation>\n\nSide question: ${question}`;
export const followPrompt = (question: string): string => `Follow-up side question (same side conversation, same rules): ${question}`;

export class SideQuestionError extends Error {
  constructor(readonly code: string, message: string, readonly status: number) { super(message); }
}

const unsupported = (): SideQuestionError => new SideQuestionError("side_question_unsupported", "This agent cannot take a side question.", 422);
const noAnswer = (): SideQuestionError => new SideQuestionError("side_question_failed", "The agent gave no answer.", 502);
const tooLate = (): SideQuestionError => new SideQuestionError("side_question_timeout", "The agent did not answer in time.", 504);
const cancelled = (): SideQuestionError => new SideQuestionError("side_question_cancelled", "The side question was cancelled.", 499);
const busy = (): SideQuestionError => new SideQuestionError("side_question_busy", "Too many side questions are being asked right now.", 409);

/**
 * The copy's own file or folder, and a time before its run started: a file there made before it is not the copy's,
 * and is never thrown away for it.
 */
export interface Proof {
  path: string;
  since: number;
}

/** What a kept copy leaves on disk until it is thrown away. */
export type Leftover =
  | { kind: "claude"; config: string; id: string; proof: Proof }
  | { kind: "codex"; id: string; home?: string; proof: Proof }
  | { kind: "omo"; dir: string; proof: Proof }
  | { kind: "agy"; id: string; root: string; proof: Proof }
  /** agy's own side conversation, which its terminal's card keeps: nothing of Ovis's to throw away */
  | { kind: "none" };

/**
 * A copy of the conversation the agent's CLI asks headless: its first run, how the answer and the copy it kept are
 * read from what it prints, and the run that asks the copy a follow-up.
 */
export interface Copy extends Ask {
  binary: string;
  cwd: string;
  env?: Record<string, string>;
  answer: (stdout: string) => string | null;
  /** what this run keeps on disk, from what it printed; `since`: a time before the run, where not the copy's own */
  kept: (stdout: string, since?: number) => Leftover | null;
  /** `seconds`: what is left of the answer's deadline, for a CLI that ends a run itself */
  next: (left: Leftover, question: string, seconds?: number) => Ask | null;
}

/**
 * One run's arguments, and the prompt it reads on its standard input: a prompt in the arguments would not reach an
 * agent that a Windows `.cmd` shim starts (cmd.exe takes no line break, `"` or `%` there).
 */
export interface Ask {
  args: string[];
  stdin?: string;
}

const lines = (stdout: string): Record<string, unknown>[] => stdout.split("\n").flatMap((line) => {
  try { const value: unknown = JSON.parse(line); return typeof value === "object" && value !== null && !Array.isArray(value) ? [value as Record<string, unknown>] : []; } catch { return []; }
});
const row = (value: unknown): Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};

/** `claude -p --output-format json`: one object, its `result` the answer unless it says it failed. */
export function claudeAnswer(stdout: string): string | null {
  const [result] = lines(stdout.trim().replace(/\n/g, " "));
  if (!result || result["is_error"] === true || typeof result["result"] !== "string") return null;
  return result["result"];
}

/** `codex exec --json`: the last agent message of the turn, none when the turn failed. */
export function codexAnswer(stdout: string): string | null {
  let answer: string | null = null;
  for (const event of lines(stdout)) {
    if (event["type"] === "turn.failed" || event["type"] === "error") return null;
    const item = row(event["item"]);
    if (event["type"] === "item.completed" && item["type"] === "agent_message" && typeof item["text"] === "string") answer = item["text"];
  }
  return answer;
}

/** `omo -p --mode json`: the text of the last assistant message that ended. */
export function omoAnswer(stdout: string): string | null {
  let answer: string | null = null;
  for (const event of lines(stdout)) {
    const message = row(event["message"]);
    if (event["type"] !== "message_end" || message["role"] !== "assistant" || !Array.isArray(message["content"])) continue;
    // a message that calls a tool, or that stopped on an error, is not the answer
    if (message["content"].some((part) => row(part)["type"] === "toolCall") || ["toolUse", "error", "aborted"].includes(String(message["stopReason"]))) continue;
    const text = message["content"].map(row).filter((part) => part["type"] === "text" && typeof part["text"] === "string").map((part) => part["text"] as string).join("").trim();
    if (text) answer = text;
  }
  return answer;
}

/** The folder a Claude Code session ran in, as its own records say: `--resume` finds a session by that folder. */
export function claudeSessionCwd(path: string): string | null {
  let fd: number;
  try { fd = openSync(path, "r"); } catch { return null; }
  try {
    const buffer = Buffer.alloc(Math.min(fstatSync(fd).size, 512 * 1024));
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    for (const record of lines(buffer.toString("utf8", 0, read))) if (typeof record["cwd"] === "string" && record["cwd"]) return record["cwd"];
    return null;
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

const READ_TOOLS = { claude: "Read,Grep,Glob", omo: "read,grep,find,ls" };

/** how far a file's birth time may read before the clock that started its run */
const CLOCK_SLACK_MS = 1000;

const codexDefaultHome = (): string => process.env["CODEX_HOME"] || join(homedir(), ".codex");

/** The session file a Claude Code config folder keeps under `id`, in any project's folder. */
function claudeFile(config: string, id: string): string | null {
  const projects = join(config, "projects");
  try {
    for (const folder of readdirSync(projects)) {
      const path = join(projects, folder, `${id}.jsonl`);
      if (existsSync(path)) return path;
    }
  } catch {
    // no projects folder: no session
  }
  return null;
}

/**
 * The rollout Codex wrote for `id`: in a date folder of today or yesterday (`sessions/YYYY/MM/DD`, local or UTC), or
 * in `sessions` itself.
 */
function codexRollout(sessions: string, id: string): string | null {
  const now = new Date();
  const days = [now, new Date(now.getTime() - 86_400_000)].flatMap((day) => [
    [day.getFullYear(), day.getMonth() + 1, day.getDate()], [day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate()],
  ]).map(([year, month, date]) => join(sessions, String(year), String(month).padStart(2, "0"), String(date).padStart(2, "0")));
  for (const folder of [...new Set(days), sessions]) {
    try {
      const name = readdirSync(folder).find((entry) => entry.startsWith("rollout-") && entry.endsWith(`-${id}.jsonl`));
      if (name) return join(folder, name);
    } catch {
      // no such day
    }
  }
  return null;
}

/** The session file OmO wrote its copy to, in the copy's own folder. */
function omoCopyFile(dir: string): string | null {
  try { return readdirSync(dir).filter((name) => name.endsWith(".jsonl")).map((name) => join(dir, name))[0] ?? null; } catch { return null; }
}

/**
 * The copy that asks `question` of the conversation `transcript` names, or null for an agent that has no such copy.
 * `cwd` is the pane's folder; `scratch` makes the copy's own folder where one is needed.
 */
export function forkCopy(transcript: NativeTranscript, question: string, { cwd, codexHome, home = homedir(), scratch, newId = randomUUID }: {
  cwd: string; codexHome?: string | undefined; home?: string; scratch: () => string; newId?: () => string;
}): Copy | null {
  const prompt = sidePrompt(question);
  if (transcript.source === "claude-transcript") {
    const session = basename(transcript.path, ".jsonl");
    const projects = dirname(dirname(transcript.path));
    if (!UUID.test(session) || basename(projects) !== "projects") return null;
    const config = dirname(projects);
    // the copy's id is chosen here, so a run stopped before it says it still names what to throw away; never one a
    // session already has
    let id = newId();
    while (claudeFile(config, id) !== null) id = newId();
    const since = Date.now() - CLOCK_SLACK_MS;
    const read = (to: string, ask: string): Ask => ({ args: ["-p", "--resume", to, ...(to === session ? ["--fork-session", "--session-id", id] : []), "--output-format", "json", "--tools", READ_TOOLS.claude], stdin: ask });
    return {
      binary: "claude",
      ...read(session, prompt),
      cwd: claudeSessionCwd(transcript.path) ?? cwd,
      // the copy saves nothing to the project's auto memory, which the next real session would read
      env: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", ...(config === join(home, ".claude") ? {} : { CLAUDE_CONFIG_DIR: config }) },
      answer: claudeAnswer,
      kept: () => ({ kind: "claude", config, id, proof: { path: claudeFile(config, id) ?? join(dirname(transcript.path), `${id}.jsonl`), since } }),
      next: (left, ask) => left.kind === "claude" ? read(left.id, followPrompt(ask)) : null,
    };
  }
  if (transcript.source === "codex-transcript") {
    const thread = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(basename(transcript.path))?.[1];
    if (!thread) return null;
    const own = "codexHome" in transcript ? transcript.codexHome : undefined;
    const store = own ?? codexHome;
    const exec = ["exec", "--json", "--skip-git-repo-check", "-s", "read-only"];
    const since = Date.now() - CLOCK_SLACK_MS;
    const sessions = join(store ?? codexDefaultHome(), "sessions");
    return {
      binary: "codex",
      args: [...exec, "fork", thread, "-"],
      stdin: prompt,
      cwd,
      ...(store ? { env: { CODEX_HOME: store } } : {}),
      answer: codexAnswer,
      kept: (stdout) => {
        const id = lines(stdout).find((event) => event["type"] === "thread.started")?.["thread_id"];
        // the thread it forked from is never the copy
        const rollout = typeof id === "string" && UUID.test(id) && id !== thread ? codexRollout(sessions, id) : null;
        return rollout && typeof id === "string" ? { kind: "codex", id, ...(store ? { home: store } : {}), proof: { path: rollout, since } } : null;
      },
      next: (left, ask) => left.kind === "codex" ? { args: [...exec, "resume", left.id, "-"], stdin: followPrompt(ask) } : null,
    };
  }
  if (transcript.source === "omo-transcript") {
    // `<agent dir>/sessions/<folder>/<session>.jsonl`: a pane's OmO on another agent dir keeps its models and settings there
    const sessions = dirname(dirname(transcript.path));
    const agentDir = dirname(sessions);
    const own = basename(sessions) === "sessions" && agentDir !== join(home, ".omo", "agent");
    const since = Date.now() - CLOCK_SLACK_MS;
    const folder = scratch();
    const tail = ["--mode", "json", "--tools", READ_TOOLS.omo];
    return {
      binary: "omo",
      args: ["-p", "--fork", transcript.path, "--session-dir", folder, ...tail, "-"],
      stdin: prompt,
      cwd,
      ...(own ? { env: { OMO_CODING_AGENT_DIR: agentDir } } : {}),
      answer: omoAnswer,
      kept: () => ({ kind: "omo", dir: folder, proof: { path: folder, since } }),
      next: (left, ask) => {
        const file = left.kind === "omo" ? omoCopyFile(left.dir) : null;
        return file && left.kind === "omo" ? { args: ["-p", "--session", file, "--session-dir", left.dir, ...tail, "-"], stdin: followPrompt(ask) } : null;
      },
    };
  }
  return null;
}

export type CommandRunner = (executable: string, args: readonly string[], options: { timeoutMs: number; signal?: AbortSignal; stdoutBytes: number; env?: Record<string, string>; cwd?: string; path?: string; stdin?: string }) => Promise<VersionRun>;

/** Where an agent's CLI is, and the PATH it runs with (its own folder first), as the agents list finds it; null where it is not installed. */
export type Locate = (binary: string) => Promise<{ executable: string; path?: string } | null>;

const finished = (answer: string): string => answer.length > MAX_ANSWER_CHARS ? `${answer.slice(0, MAX_ANSWER_CHARS)}\n…` : answer;

const defaultLocate: Locate = async (binary) => {
  const executable = Bun.which(binary, { PATH: process.env["PATH"] ?? "" });
  return executable === null ? null : { executable };
};

/** As the agents list finds a CLI: this server's PATH, the login shell's, then the installer's folder; for a question and the start's cleanup alike. */
export function catalogLocate(detector: AgentDetector): Locate {
  return async (binary) => {
    const platform = catalogPlatform(process.platform);
    const dirs = platform === null ? [] : AGENT_CATALOG.find((entry) => entry.detect.binaries.includes(binary))?.detect.install_dirs?.[platform] ?? [];
    const executable = await detector.executable(binary, dirs, platform);
    return executable === null ? null : { executable, path: detector.commandPath(executable).split(delimiter).filter(isAbsolute).join(delimiter) };
  };
}

/** One run of `binary`; null when it could not start (a pane whose folder was removed since). */
async function run(binary: string, ask: Ask, options: { cwd: string; env?: Record<string, string> | undefined; signal?: AbortSignal; timeoutMs?: number }, locate: Locate, runner: CommandRunner): Promise<VersionRun | null> {
  const found = await locate(binary);
  if (found === null) throw unsupported();
  return await runner(found.executable, ask.args, {
    timeoutMs: options.timeoutMs ?? ANSWER_MS, stdoutBytes: OUTPUT_BYTES, cwd: options.cwd,
    ...(options.signal ? { signal: options.signal } : {}), ...(options.env ? { env: options.env } : {}), ...(found.path ? { path: found.path } : {}), ...(ask.stdin === undefined ? {} : { stdin: ask.stdin }),
  }).catch((error: unknown) => { console.error(`side question: ${binary} did not start`, error); return null; });
}

/** The answer `out` holds, or the error that says why there is none. */
function answered(binary: string, out: VersionRun | null, signal: AbortSignal, answer: (stdout: string) => string | null): string {
  if (signal.aborted) throw cancelled();
  if (out === null) throw noAnswer();
  if (out.timedOut) throw tooLate();
  const text = out.exitCode === 0 ? answer(out.stdout)?.trim() : null;
  if (!text) {
    console.error(`side question: ${binary} answered nothing (exit ${out.exitCode})`);
    throw noAnswer();
  }
  return finished(text);
}

const agyEnv = (root: string): Record<string, string> | undefined => root === join(homedir(), ".gemini", "antigravity-cli") ? undefined : { ANTIGRAVITY_APP_DATA_DIR: root };

/**
 * Whether `left`'s file or folder is the copy's own: at the place that kind of copy is kept, under its id, not a link,
 * and made after its run started. "gone": nothing is there any more.
 */
export function ownership(left: Leftover): "ours" | "gone" | "not ours" {
  if (left.kind === "none") return "gone";
  const { path, since } = left.proof;
  const placed = left.kind === "claude" ? UUID.test(left.id) && basename(path) === `${left.id}.jsonl` && dirname(dirname(path)) === join(left.config, "projects")
    : left.kind === "codex" ? UUID.test(left.id) && basename(path).startsWith("rollout-") && basename(path).endsWith(`-${left.id}.jsonl`)
      && path.startsWith(join(left.home ?? codexDefaultHome(), "sessions") + sep)
    : left.kind === "omo" ? path === left.dir && basename(path).startsWith(SCRATCH_PREFIX)
    : UUID.test(left.id) && path === join(left.root, "brain", left.id);
  if (!placed || typeof since !== "number") return "not ours";
  let born: number;
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return "not ours";
    born = stat.birthtimeMs;
  } catch {
    return "gone";
  }
  return born > 0 && born >= since ? "ours" : "not ours";
}

/**
 * Throws a kept copy away, as the agent's own CLI does where it can, and only when it is the copy's own (ownership):
 * true once nothing of it is left to throw away, false when that failed and is worth another try.
 */
export async function discard(left: Leftover, locate: Locate = defaultLocate, runner: CommandRunner = captureAgentCommand): Promise<boolean> {
  const owned = ownership(left);
  if (owned === "gone") return true;
  if (owned === "not ours") {
    console.error(`side question: kept ${left.kind} copy is not this server's to throw away; left as it is`);
    return true;
  }
  const quiet = { cwd: homedir(), timeoutMs: 30_000 };
  try {
    switch (left.kind) {
      case "claude":
        // the proof goes last: a folder that would not go is tried again at the next start
        rmSync(join(dirname(left.proof.path), left.id), { recursive: true, force: true });
        rmSync(left.proof.path, { force: true });
        return true;
      case "codex": {
        const out = await run("codex", { args: ["delete", "--force", left.id] }, { ...quiet, env: left.home ? { CODEX_HOME: left.home } : undefined }, locate, runner);
        return out?.exitCode === 0 || ownership(left) === "gone";
      }
      case "omo":
        rmSync(left.dir, { recursive: true, force: true });
        return true;
      case "agy": {
        const out = await run("agy", { args: ["conversations", "clean", "-y", left.id] }, { ...quiet, env: agyEnv(left.root) }, locate, runner);
        if (out?.exitCode !== 0) return false;
        rmSync(left.proof.path, { recursive: true, force: true });
        return true;
      }
      case "none":
        return true;
    }
  } catch (error) {
    console.error(`side question: a ${left.kind} copy was not thrown away`, error);
    return false;
  }
}

/** A copy kept for its card's follow-ups. */
interface Kept {
  pane: string;
  left: Leftover;
  binary: string;
  cwd: string;
  env?: Record<string, string> | undefined;
  answer: (stdout: string) => string | null;
  next: (question: string, seconds: number) => Ask | null;
  via: SideQuestionAnswer["via"];
  /**
   * where a follow-up goes when `next` gives no answer (agy's own side conversation, gone with its card): a new copy,
   * which the next follow-ups continue
   */
  fallback?: { next: (question: string, seconds: number) => Ask; copy: Pick<Copy, "kept" | "next">; via: SideQuestionAnswer["via"] } | undefined;
  used: number;
  /** the follow-up asked now: Close stops it before the copy goes */
  running?: { controller: AbortController; done: Promise<unknown> } | undefined;
  timer: ReturnType<typeof setTimeout>;
  locate: Locate;
  runner: CommandRunner;
}

const SCRATCH_PREFIX = "ovis-side-";
const IDLE_MS = 30 * 60_000;
const MAX_KEPT = 8;
const kept = new Map<string, Kept>();
/** every copy on disk this server has not thrown away yet, kept or not: the list a later start finishes */
const owned = new Map<string, Leftover>();
let ledger: string | null = null;

const keyOf = (left: Leftover): string => left.kind === "none" ? "none" : `${left.kind}:${left.proof.path}`;

function save(): void {
  if (ledger === null) return;
  try {
    const temporary = `${ledger}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify([...owned.values()]));
    renameSync(temporary, ledger);
  } catch (error) {
    console.error("side question: the list of kept copies was not saved", error);
  }
}

/** Notes a copy on disk before it can be lost track of. */
function own(left: Leftover): void {
  if (left.kind === "none") return;
  owned.set(keyOf(left), left);
  save();
}

/** Throws `left` away; it leaves the list only once that is done. */
async function release(left: Leftover, locate: Locate, runner: CommandRunner): Promise<void> {
  if (await discard(left, locate, runner) && owned.delete(keyOf(left))) save();
}

/** Throws away the kept copy `thread`, if this server keeps it, once the follow-up it asks now (if any) has stopped. */
export async function closeThread(thread: string): Promise<void> {
  const entry = kept.get(thread);
  if (!entry) return;
  kept.delete(thread);
  clearTimeout(entry.timer);
  if (entry.running) {
    entry.running.controller.abort();
    await entry.running.done.catch(() => undefined);
  }
  await release(entry.left, entry.locate, entry.runner);
}

const idle = (thread: string): ReturnType<typeof setTimeout> => {
  const timer = setTimeout(() => { void closeThread(thread); }, IDLE_MS);
  timer.unref?.();
  return timer;
};

function keep(entry: Omit<Kept, "used" | "timer">): string {
  const thread = randomUUID();
  kept.set(thread, { ...entry, used: Date.now(), timer: idle(thread) });
  own(entry.left);
  while (kept.size > MAX_KEPT) {
    const oldest = [...kept.entries()].filter(([, other]) => !other.running).sort(([, a], [, b]) => a.used - b.used)[0];
    if (!oldest) break;
    void closeThread(oldest[0]);
  }
  return thread;
}

/**
 * Where this server lists its copies on disk: any listed there from a run that ended before it could throw them away
 * goes now, if it is still the copy's own. Called once at start.
 */
export async function startSideQuestions(path: string, locate: Locate = defaultLocate, runner: CommandRunner = captureAgentCommand): Promise<void> {
  ledger = path;
  let listed: unknown = [];
  try { listed = JSON.parse(readFileSync(path, "utf8")); } catch { listed = []; }
  if (!Array.isArray(listed)) return;
  for (const entry of listed) if (typeof entry === "object" && entry !== null && "proof" in entry) owned.set(keyOf(entry as Leftover), entry as Leftover);
  for (const left of [...owned.values()]) await release(left, locate, runner);
  save();
}

/** Asks the first question of `copy`, and keeps the copy for its follow-ups when it answered; a run that failed or was stopped keeps nothing. */
async function askCopy(paneId: string, copy: Copy, signal: AbortSignal, locate: Locate, runner: CommandRunner, via: SideQuestionAnswer["via"] = "fork"): Promise<SideQuestionAnswer> {
  // a copy whose place is known before it runs is listed first, so a server stopped meanwhile still finds it
  const early = copy.kept("");
  if (early) own(early);
  let out: VersionRun | null;
  try {
    out = await run(copy.binary, copy, { cwd: copy.cwd, env: copy.env, signal }, locate, runner);
  } catch (error) {
    if (early) void release(early, locate, runner);
    throw error;
  }
  const left = copy.kept(out?.stdout ?? "") ?? early;
  if (left && left !== early) {
    // where the copy really is now that it ran
    if (early && keyOf(early) !== keyOf(left)) owned.delete(keyOf(early));
    own(left);
  }
  let text: string;
  try {
    text = answered(copy.binary, out, signal, copy.answer);
  } catch (error) {
    // thrown away after the answer: the request is not held past its deadline for it
    if (left) void release(left, locate, runner);
    throw error;
  }
  if (left === null) return { answer: text, via, thread: null };
  const thread = keep({ pane: paneId, left, binary: copy.binary, cwd: copy.cwd, env: copy.env, answer: copy.answer, next: (question, seconds) => copy.next(left, question, seconds), via, locate, runner });
  return { answer: text, via, thread };
}

const gone = (): SideQuestionError => new SideQuestionError("side_question_gone", "This side conversation was closed. Ask again with /btw.", 410);
/** what a run that opens a copy needs at least of the answer's deadline */
const FALLBACK_MIN_MS = 15_000;

/** A follow-up in the kept copy `thread`, under one deadline for everything it runs. */
async function askThread(paneId: string, thread: string, question: string, signal: AbortSignal): Promise<SideQuestionAnswer> {
  const entry = kept.get(thread);
  if (!entry || entry.pane !== paneId) throw gone();
  if (entry.running) throw busy();
  // a request stopped before it got here is never heard by the listener below: nothing runs for it
  if (signal.aborted) throw cancelled();
  const end = Date.now() + ANSWER_MS;
  const seconds = (): number => Math.floor((end - Date.now() - 5000) / 1000);
  const ask = entry.next(question, seconds());
  if (ask === null) throw gone();
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  signal.addEventListener("abort", stop, { once: true });
  clearTimeout(entry.timer);
  const work = (async (): Promise<SideQuestionAnswer> => {
    const quiet = { cwd: entry.cwd, env: entry.env, signal: controller.signal };
    const out = await run(entry.binary, ask, { ...quiet, timeoutMs: end - Date.now() }, entry.locate, entry.runner);
    const { fallback } = entry;
    if (fallback === undefined || controller.signal.aborted || out?.timedOut || entry.answer(out?.stdout ?? "")?.trim()) {
      return { answer: answered(entry.binary, out, controller.signal, entry.answer), via: entry.via, thread };
    }
    if (end - Date.now() < FALLBACK_MIN_MS) throw tooLate();
    const since = Date.now() - CLOCK_SLACK_MS;
    const opened = await run(entry.binary, fallback.next(question, seconds()), { ...quiet, timeoutMs: end - Date.now() }, entry.locate, entry.runner);
    const left = fallback.copy.kept(opened?.stdout ?? "", since);
    if (left) own(left);
    let text: string;
    try {
      text = answered(entry.binary, opened, controller.signal, entry.answer);
    } catch (error) {
      if (left) void release(left, entry.locate, entry.runner);
      throw error;
    }
    if (left) {
      const previous = entry.left;
      Object.assign(entry, { left, next: (next: string, more: number) => fallback.copy.next(left, next, more), via: fallback.via, fallback: undefined });
      void release(previous, entry.locate, entry.runner);
    }
    return { answer: text, via: fallback.via, thread };
  })();
  entry.running = { controller, done: work };
  try {
    const answer = await work;
    // closed while it was asked: the answer is for a card that is gone
    if (kept.get(thread) !== entry) throw gone();
    return answer;
  } finally {
    signal.removeEventListener("abort", stop);
    entry.running = undefined;
    entry.used = Date.now();
    if (kept.get(thread) === entry) entry.timer = idle(thread);
  }
}

/** The side conversations agy names under a conversation while their cards are open. */
export function agySideIds(annotations: string): string[] {
  return [...annotations.matchAll(/side_question_cascade_ids:\s*"([0-9a-f-]{36})"/gi)].map((match) => match[1]!).filter((id) => UUID.test(id));
}

const readText = (path: string): string => { try { return readFileSync(path, "utf8"); } catch { return ""; } };

function readTail(path: string, bytes: number): string {
  let fd: number;
  try { fd = openSync(path, "r"); } catch { return ""; }
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString("utf8", 0, read);
    // a cut first line is not a record
    return length < size ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return "";
  } finally {
    closeSync(fd);
  }
}

const finalText = (turn: ConversationTurn | undefined): string | null => {
  if (turn?.role !== "assistant") return null;
  const text = turn.parts.flatMap((part) => part.kind === "text" && part.phase === "final_answer" ? [part.text] : []).join("\n\n").trim();
  return text || null;
};

/** The answer agy's side conversation finished with, or null while it has none. */
export function agySideAnswer(transcript: string): string | null {
  try {
    return finalText(parseAgyTranscript(readTail(transcript, AGY_TRANSCRIPT_TAIL)).at(-1));
  } catch {
    // a line agy is still writing does not read yet: the answer is asked for again on the next poll
    return null;
  }
}

/** `text` without a last line agy is still writing; a whole last record without its line break is kept. */
function wholeRecords(text: string): string {
  const cut = text.lastIndexOf("\n");
  const last = text.slice(cut + 1);
  if (!last.trim()) return text;
  try { JSON.parse(last); return text; } catch { return text.slice(0, cut + 1); }
}

/** The end of an agy conversation in a few lines, the newest kept, for a new conversation asked about it. */
export function agySummary(transcript: string): string {
  const said = parseAgyTranscript(wholeRecords(readTail(transcript, AGY_TRANSCRIPT_TAIL))).slice(-AGY_SUMMARY_TURNS).flatMap((turn) => {
    const text = turn.parts.flatMap((part) => part.kind === "text" ? [part.text] : []).join("\n").trim();
    return text ? [`${turn.role === "user" ? "User" : "Assistant"}: ${text.length > 1500 ? `${text.slice(0, 1500)}…` : text}`] : [];
  });
  let summary = "";
  for (const line of said.reverse()) {
    if (summary.length + line.length > AGY_SUMMARY_CHARS) break;
    summary = summary ? `${line}\n\n${summary}` : line;
  }
  return summary;
}

const brainTranscript = (root: string, id: string): string => join(root, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");

/** What the agy path needs of the pane's terminal: agy's own prompt through herdr. */
export interface AgyTerminal {
  /**
   * herdr's agent.prompt, which refuses while the agent waits on a person; refuses as well unless the pane still runs
   * agy on the conversation `session` (another program, or another conversation, may have taken the pane since)
   */
  prompt: (paneId: string, text: string, session: string) => Promise<void>;
}

const wait = (ms: number, signal: AbortSignal): Promise<void> => new Promise((resolve) => {
  const timer = setTimeout(done, ms);
  function done(): void { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
  signal.addEventListener("abort", done, { once: true });
});

async function until<T>(read: () => T | null, ms: number, signal: AbortSignal, poll: number): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    if (signal.aborted) throw cancelled();
    const found = read();
    if (found !== null) return found;
    if (Date.now() >= end) return null;
    await wait(poll, signal);
  }
}

const oneLine = (question: string): string => question.replace(/\s+/g, " ").trim();

export interface AgyOptions {
  terminal: AgyTerminal;
  locate: Locate;
  runner: CommandRunner;
  /** ms between two reads of agy's files */
  pollMs?: number;
  openMs?: number;
}

/** `agy -p --output-format json`: its `response`, when it says it succeeded. */
export function agyAnswer(stdout: string): string | null {
  const [result] = lines(stdout.trim().replace(/\n/g, " "));
  return result?.["status"] === "SUCCESS" && typeof result["response"] === "string" ? result["response"] : null;
}

/**
 * A run of `agy -p` on the conversation `conversation`, or a new one. agy ends the run itself before this server would,
 * so it still prints the conversation's id.
 */
const agyArgs = (prompt: string, conversation?: string, seconds = AGY_PRINT_S): Ask =>
  ({ args: ["--output-format", "json", "--disable-slash-commands", "--print-timeout", `${Math.max(5, Math.min(AGY_PRINT_S, seconds))}s`, ...(conversation ? ["--conversation", conversation] : []), "-p", prompt] });

/**
 * A new `agy -p` conversation (`conversation_id` in what it prints names it), asked `prompt` and kept for follow-ups;
 * thrown away with `agy conversations clean` and its brain folder, which that leaves (agy 1.5.21).
 */
function agyCopy(root: string, parent: string, prompt: string, cwd: string): Copy {
  const env = agyEnv(root);
  const made = Date.now() - CLOCK_SLACK_MS;
  return {
    binary: "agy",
    ...agyArgs(prompt),
    cwd,
    ...(env ? { env } : {}),
    answer: agyAnswerIn(root),
    kept: (stdout, since = made) => {
      const id = agyConversation(stdout);
      // the conversation asked about is never the copy
      return id === null || id === parent ? null : { kind: "agy", id, root, proof: { path: join(root, "brain", id), since } };
    },
    next: (left, question, seconds) => left.kind === "agy" ? agyArgs(followPrompt(question), left.id, seconds) : null,
  };
}

/**
 * The answer an `agy -p` run gave, read from its conversation's transcript where it can be: a run that continues a
 * conversation says in `response` every answer of that conversation (agy 1.5.21), the last one being this run's.
 */
const agyAnswerIn = (root: string) => (stdout: string): string | null => {
  const said = agyAnswer(stdout);
  const id = said === null ? null : agyConversation(stdout);
  return said === null ? null : (id === null ? null : agySideAnswer(brainTranscript(root, id))) ?? said;
};

/** The conversation an `agy -p` run names. */
function agyConversation(stdout: string): string | null {
  const [result] = lines(stdout.trim().replace(/\n/g, " "));
  const id = result?.["conversation_id"];
  return typeof id === "string" && UUID.test(id) ? id : null;
}

const turns = new Map<string, Promise<unknown>>();

/** Runs `work` after the work queued for `pane` before it. */
function inTurn<T>(pane: string, work: () => Promise<T>): Promise<T> {
  const mine = (turns.get(pane) ?? Promise.resolve()).catch(() => undefined).then(work);
  const tail = mine.catch(() => undefined);
  turns.set(pane, tail);
  void tail.then(() => { if (turns.get(pane) === tail) turns.delete(pane); });
  return mine;
}

/**
 * agy's own /btw where its terminal takes it now, else a new conversation asked with a summary. A follow-up on agy's
 * own side question continues its side conversation while the card is open, else a new conversation with the summary
 * and that side question's answer, which the next follow-ups continue.
 */
export async function askAgy(paneId: string, pane: Pick<HerdrPane, "agent_status">, store: Pick<AgyStore, "root" | "session" | "path">, question: string, cwd: string, signal: AbortSignal, options: AgyOptions): Promise<SideQuestionAnswer> {
  const poll = options.pollMs ?? AGY_POLL_MS;
  // one deadline for the whole answer, the card's opening included
  const end = Date.now() + ANSWER_MS;
  const annotations = join(store.root, "annotations", `${store.session}.pbtxt`);
  // agy 1.5.21 takes a typed line under an open side card as the next prompt, and /btw as one more card
  if (pane.agent_status !== "blocked") {
    // one /btw at a time per pane, until agy named its card: the next one's look before typing sees this card
    const side = await inTurn(paneId, async () => {
      const before = agySideIds(readText(annotations));
      try {
        if (signal.aborted) throw cancelled();
        await options.terminal.prompt(paneId, `/btw ${oneLine(question)}`, store.session);
      } catch (error) {
        if (error instanceof SideQuestionError) throw error;
        return undefined;
      }
      return await until(() => agySideIds(readText(annotations)).find((id) => !before.includes(id)) ?? null, Math.min(options.openMs ?? AGY_OPEN_MS, end - Date.now()), signal, poll);
    });
    if (side === null) throw noAnswer();
    if (side !== undefined) {
      // a card closed before its answer takes its files with it
      const answer = await until(() => agySideAnswer(brainTranscript(store.root, side)) ?? (agySideIds(readText(annotations)).includes(side) ? null : ""), end - Date.now(), signal, poll);
      if (answer === null) throw tooLate();
      if (!answer) throw noAnswer();
      const text = finished(answer);
      const copy = agyCopy(store.root, store.session, "", cwd);
      const asked = `${agySummary(store.path)}\n\nSide question: ${question}\nSide answer: ${text}`;
      // a follow-up continues agy's side conversation while its card is open (agy 1.5.21 leaves the conversation and the
      // card's screen as they are); the card closed takes it away, and the follow-up is asked with a summary
      const thread = keep({
        pane: paneId, left: { kind: "none" }, binary: "agy", cwd, env: copy.env, answer: copy.answer, via: "agent", locate: options.locate, runner: options.runner,
        next: (ask, seconds) => agyArgs(followPrompt(ask), side, seconds),
        fallback: { next: (ask, seconds) => agyArgs(summaryPrompt(asked, ask), undefined, seconds), copy, via: "summary" },
      });
      return { answer: text, via: "agent", thread };
    }
  }
  return await askCopy(paneId, agyCopy(store.root, store.session, summaryPrompt(agySummary(store.path), question), cwd), signal, options.locate, options.runner, "summary");
}

export interface SideQuestionSources {
  pane: (paneId: string) => Promise<{ pane: HerdrPane; cwd: string }>;
  /** the pane's conversation, null when none is saved for it yet */
  transcript: (paneId: string) => Promise<NativeTranscript | null>;
  codexHome?: string | undefined;
  terminal: AgyTerminal;
  locate?: Locate;
  runner?: CommandRunner;
  /** keeps the request open past the server's idle timeout for this many seconds */
  holdOpen?: (seconds: number) => void;
  /** the folder a run's own scratch folders go in */
  scratchRoot?: string;
  agyPollMs?: number;
}

let asking = 0;

const failure = (error: unknown): Response => error instanceof SideQuestionError
  ? jsonResponse({ error: { code: error.code, message: error.message } }, error.status) : errorResponse(error);

export async function handleSideQuestionRequest(request: Request, pathname: string, sources: SideQuestionSources): Promise<Response | null> {
  if (pathname === SIDE_QUESTION_CLOSE_PATH) {
    setRequestRoute(pathname);
    if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
    const payload = await readJsonObject<{ thread?: unknown }>(request);
    if (payload instanceof Response) return payload;
    if (typeof payload.thread !== "string" || !payload.thread) return badRequest("missing_thread", "thread is required");
    await closeThread(payload.thread);
    return jsonResponse({ ok: true });
  }
  if (pathname !== SIDE_QUESTION_PATH) return null;
  setRequestRoute(pathname);
  if (request.method !== "POST") return badRequest("method_not_allowed", "use POST");
  const payload = await readJsonObject<{ pane_id?: unknown; question?: unknown; thread?: unknown }>(request);
  if (payload instanceof Response) return payload;
  if (typeof payload.pane_id !== "string" || !payload.pane_id.trim()) return badRequest("missing_pane_id", "pane_id is required");
  if (typeof payload.question !== "string" || !payload.question.trim()) return badRequest("missing_question", "question is required");
  if (payload.question.length > MAX_QUESTION_CHARS) return badRequest("question_too_long", `a side question is at most ${MAX_QUESTION_CHARS} characters`);
  if (payload.thread !== undefined && (typeof payload.thread !== "string" || !payload.thread)) return badRequest("invalid_thread", "thread must be the one an answer named");
  if (asking >= MAX_ASKING) return failure(busy());
  const paneId = payload.pane_id;
  const question = payload.question.trim();
  asking++;
  try {
    sources.holdOpen?.(ANSWER_MS / 1000 + 30);
    if (typeof payload.thread === "string") return jsonResponse(await askThread(paneId, payload.thread, question, request.signal) satisfies SideQuestionAnswer);
    const locate = sources.locate ?? defaultLocate;
    const runner: CommandRunner = sources.runner ?? captureAgentCommand;
    const [{ pane, cwd }, transcript] = await Promise.all([sources.pane(paneId), sources.transcript(paneId)]);
    if (transcript === null) return jsonResponse({ error: { code: "side_question_no_conversation", message: "This pane has no saved conversation to ask about yet." } }, 409);
    if (transcript.source === "agy-transcript" && "agy" in transcript && transcript.agy) {
      // `/btw` is typed into the terminal, which a conversation known only for reading does not allow
      if (transcript.agy.readOnly) throw unsupported();
      return jsonResponse(await askAgy(paneId, pane, transcript.agy, question, cwd, request.signal, { terminal: sources.terminal, locate, runner, ...(sources.agyPollMs ? { pollMs: sources.agyPollMs } : {}) }) satisfies SideQuestionAnswer);
    }
    const scratchRoot = sources.scratchRoot ?? tmpdir();
    const copy = forkCopy(transcript, question, { cwd, codexHome: sources.codexHome, scratch: () => { mkdirSync(scratchRoot, { recursive: true }); return mkdtempSync(join(scratchRoot, SCRATCH_PREFIX)); } });
    if (copy === null) throw unsupported();
    return jsonResponse(await askCopy(paneId, copy, request.signal, locate, runner) satisfies SideQuestionAnswer);
  } catch (error) {
    return failure(error);
  } finally {
    asking--;
  }
}

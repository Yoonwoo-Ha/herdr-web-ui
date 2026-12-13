import type { OmoTask } from "../../../../packages/protocol/protocol.ts";
import { DETACHED, notificationText } from "./omo-detached.ts";

/**
 * The background commands, monitors and detached eval cells of one OmO session, read from its
 * transcript, for the status line's count and list, as a Claude Code pane's background commands
 * are (claude-subagents.ts). OmO keeps no record file for them: a start is told only by the
 * answer of the call that started it.
 *
 * Starts, in the runtime's own words: `Command running in background with ID: bash_N` (a `bash`
 * call with `run_in_background`), `... auto-detached to background with ID: bash_N` (a command that
 * ran past the foreground window), `Monitor started with ID: mon_X`. Inside eval the calls and their
 * answers are listed in the result's `details.toolCalls` (with the command and the monitor's
 * description); a direct call's answer is its text. A cell's detach is omo-detached.ts's notice.
 * OmO gives an id again (bash_N restarts), so each start is a job of its own (`seq`).
 *
 * Ends, by how surely the evidence names one job:
 * 1. bound: a bash_output result (`completed exit_code: N`, `killed`, `timed_out`) and `Killed <id>.`, each for the job
 *    its call named when it was made (a direct call: the newest job of that id at the call's own time; a call in a cell:
 *    at its place among the cell's calls); a monitor summary naming its `mon_` id; a cell's own notice.
 * 2. id: a terminal notice `Background terminal session bash_N finished: <state>`, a monitor summary naming its
 *    command's process id (matched by description, or the one monitor started with none), and a bash_output or kill
 *    whose call was not read. These name an id or a description, not a job: one counts only while exactly one job ever
 *    had it (`given`, kept whole however many jobs are trimmed); otherwise it is held and changes nothing.
 * 3. OmO's live lists (`session-lifecycle` snapshots, `waitingOn.background`): a job bound to its listing `(id,
 *    startedAt)` that a later complete list of its source lacks has ended, with no result (`ended`). A list is complete
 *    when its `items` are all there (`activeCount` of them, each with an id and startedAt, none omitted); a snapshot with
 *    no background list, a restoring one, or one not persisted is no evidence. A job is bound to the listing of its id
 *    whose startedAt lies within LOOKBACK before its answer (an auto-detached command started a minute earlier) and
 *    SKEW after it, before or after the answer comes; a job that already ended, only to one that started by its end.
 * A job ends at its first evidence; its result is the best-ranked one (a bound result replaces an id result).
 * A start a detached cell's notice tells (its output, or a start it repeats within LOOKBACK of the same id) is
 * unconfirmed until a listing no other job holds binds it: text a cell printed, or a start told twice, is no new job.
 * Only tool answers, runtime notices and lifecycle snapshots are read: a message that quotes these words is not.
 */
type Ended = Exclude<OmoTask["status"], "running" | "lost">;
/** how surely the evidence of a result names its job: a call's own job, or only an id (or a description) */
type Rank = "bound" | "id";

export interface OmoJob {
  id: string;
  kind: "command" | "monitor" | "cell";
  title: string;
  at: number;
  /** one per job the transcript told, in order: two jobs OmO gave the same id are two */
  seq: number;
  /** its start as OmO's live lists name it (`items[].startedAt`), once a complete list binds it */
  startedAt?: number;
  persistent?: boolean;
  description?: string;
  /** local patch 2: the command, read whole before its title was cut, serves (serverCommandLine): listed, not counted */
  server?: true;
  ended?: { at: number; status: Ended; rank?: Rank };
}

export interface OmoJobs {
  running: readonly OmoJob[];
  ended: readonly OmoJob[];
  monitorCalls?: readonly { id: string; title: string; description?: string; persistent: boolean }[] | undefined;
  /** starts a detached cell's notice told, not jobs until a listing binds them */
  unconfirmed?: readonly OmoJob[];
  /** the seq the next job takes */
  next?: number;
  /** how many jobs had each command id, monitor description (`desc\0<it>`) or no description (`desc\0`): never trimmed */
  given?: Given;
  /** complete-list sightings no job holds yet, kept LOOKBACK */
  loose?: readonly { id: string; startedAt: number; at: number }[];
  /** a direct bash_output or kill_bash call's id, and the job its bash_id named when it was made */
  calls?: readonly { id: string; seq: number | null }[];
}

export const NO_JOBS: OmoJobs = { running: [], ended: [] };

const RUNNING_LIMIT = 200;
const ENDED_LIMIT = 20;
const TITLE_LENGTH = 160;
export const LOOKBACK_MS = 120_000;
const SKEW_MS = 5_000;
const SOURCES = { "terminal-background-sessions": "command", "terminal-monitors": "monitor" } as const;
const STARTS: ReadonlyArray<[RegExp, OmoJob["kind"]]> = [
  [/^Command running in background with ID: (bash_\d+)/, "command"],
  [/^Command is still running; auto-detached to background with ID: (bash_\d+)/, "command"],
  [/^Monitor started with ID: (mon_[A-Za-z0-9]+)/, "monitor"],
];
const LEFT_RUNNING = /(?:^|\n|")Command is still running; auto-detached to background with ID: (bash_\d+)/;
const CELL_STARTS = /(?:^|\n|")(?:Command running in background with ID: (bash_\d+)|Monitor started with ID: (mon_[A-Za-z0-9]+))/g;
const TERMINAL_END = /Background terminal session (bash_\d+) finished: ([A-Za-z_]+)/g;
const KILLED = /^Killed (\S+?)\.?$/m;
const WATCHER = /watcher ([A-Za-z_]+)/;
const CELL_END = /Detached eval cell (\S+) \((?:js|py)\) (completed|failed|cancelled|was killed)/g;

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Row : null;
const words = (value: unknown): string | null => typeof value === "string" && value.trim().length > 0 ? value.trim().replace(/\s+/g, " ").slice(0, TITLE_LENGTH) : null;
const descKey = (description: string | undefined) => `desc\0${description ?? ""}`;

function endStatus(word: string): Exclude<Ended, "ended"> {
  if (word === "completed") return "completed";
  if (word === "killed" || word === "cancelled" || word.startsWith("signal_")) return "cancelled";
  return "failed";
}

/** bash_output's status line, only the ends it is known to tell; null for running or anything else */
function outputStatus(text: string): Exclude<Ended, "ended"> | null {
  const line = text.split("\n")[0]!.trim();
  const done = line.match(/^status: completed exit_code: (-?\d+)$/);
  if (done) return done[1] === "0" ? "completed" : "failed";
  if (line === "status: killed") return "cancelled";
  if (line === "status: timed_out") return "failed";
  return null;
}

const jobsOf = (jobs: OmoJobs) => [...jobs.running, ...jobs.ended];
/** the newest job told with `id` (a confirmed one), running or ended */
function newest(jobs: OmoJobs, id: string): OmoJob | undefined {
  let found: OmoJob | undefined;
  for (const job of jobsOf(jobs)) if (job.id === id && (!found || job.seq > found.seq)) found = job;
  return found;
}
const bySeq = (jobs: OmoJobs, seq: number | null) => (seq === null ? undefined : jobsOf(jobs).find((job) => job.seq === seq));
/**
 * What was given, kept whole for a session's life (one entry per command or monitor started): a log the states built on
 * one another share and only append to, each reading the first `length` entries of it, so a start costs no copy of what
 * came before and an earlier state reads as it did. A state that is not the log's latest copies its part first.
 */
export interface Given { readonly log: string[]; readonly at: Map<string, number[]>; readonly length: number }

/** how many jobs had `key` in this state */
export function timesGiven(jobs: OmoJobs, key: string): number {
  const given = jobs.given;
  let times = 0;
  for (const index of given?.at.get(key) ?? []) if (index < given!.length) times++;
  return times;
}

function gave(given: Given | undefined, keys: readonly string[]): Given {
  let log: string[] = given?.log ?? [];
  let at: Map<string, number[]> = given?.at ?? new Map();
  if (given !== undefined && given.length !== log.length) {
    log = log.slice(0, given.length);
    at = new Map();
    log.forEach((key, index) => { at.set(key, [...(at.get(key) ?? []), index]); });
  }
  for (const key of keys) { at.set(key, [...(at.get(key) ?? []).filter((index) => index < log.length), log.length]); log.push(key); }
  return { log, at, length: log.length };
}
// a monitor's own id is never given twice and no id-only result reads it: its description tells it there
const givenKeys = (job: OmoJob) => (job.kind === "monitor" ? [descKey(job.description)] : [job.id]);

function replaced(jobs: OmoJobs, job: OmoJob): OmoJobs {
  const running = jobs.running.findIndex((each) => each.seq === job.seq);
  if (running !== -1) return { ...jobs, running: jobs.running.map((each, i) => (i === running ? job : each)) };
  return { ...jobs, ended: jobs.ended.map((each) => (each.seq === job.seq ? job : each)) };
}

/**
 * A result for `job`: it ends a running one; it fills in an ended one's unknown result, or takes over a told id-only
 * one, raising it to the bound rank even when it agrees, so a later answer of the same rank changes nothing. The first
 * end time stays.
 */
function result(jobs: OmoJobs, job: OmoJob | undefined, at: number, status: Ended, rank?: Rank): OmoJobs {
  if (!job) return jobs;
  if (job.ended === undefined) {
    if (!jobs.running.some((each) => each.seq === job.seq)) return jobs;
    return {
      ...jobs,
      running: jobs.running.filter((each) => each.seq !== job.seq),
      ended: [...jobs.ended, { ...job, ended: { at, status, ...(rank ? { rank } : {}) } }].slice(-ENDED_LIMIT),
    };
  }
  if (status === "ended" || rank === undefined) return jobs;
  if (job.ended.status !== "ended" && !(rank === "bound" && job.ended.rank === "id")) return jobs;
  return replaced(jobs, { ...job, ended: { ...job.ended, status, rank } });
}

/** An id-only result: for the one job that ever had `key`, else held (nothing changes). */
function idResult(jobs: OmoJobs, key: string, pick: () => OmoJob | undefined, at: number, status: Ended): OmoJobs {
  return timesGiven(jobs, key) === 1 ? result(jobs, pick(), at, status, "id") : jobs;
}

function near(job: OmoJob, startedAt: number): boolean {
  return startedAt >= job.at - LOOKBACK_MS && startedAt <= job.at + SKEW_MS;
}

/** Binds `job` to the unique loose listing of its id near its answer, if any. */
function bindLoose(jobs: OmoJobs, job: OmoJob): { jobs: OmoJobs; job: OmoJob } {
  const matches = (jobs.loose ?? []).filter((seen) => seen.id === job.id && near(job, seen.startedAt));
  const best = matches.length === 1 ? matches[0] : undefined;
  if (!best) return { jobs, job };
  return { jobs: { ...jobs, loose: jobs.loose!.filter((seen) => seen !== best) }, job: { ...job, startedAt: best.startedAt } };
}

type StartFrom = "answer" | "cell" | "cell-output";
function started(jobs: OmoJobs, fields: Omit<OmoJob, "seq">, from: StartFrom = "answer"): OmoJobs {
  const before = newest(jobs, fields.id);
  if (from === "answer" && before && before.at === fields.at) return jobs;
  const seq = jobs.next ?? jobsOf(jobs).length + (jobs.unconfirmed?.length ?? 0);
  let next: OmoJobs = { ...jobs, next: seq + 1 };
  let job: OmoJob = { ...fields, seq };
  ({ jobs: next, job } = bindLoose(next, job));
  // a cell's notice tells what a cell printed, or repeats a start just told: a job only once a listing of its own binds it
  if (from === "cell-output" || (from === "cell" && before && fields.at - before.at <= LOOKBACK_MS)) {
    if (job.startedAt === undefined || jobsOf(next).some((each) => each.id === job.id && each.startedAt === job.startedAt)) {
      const { startedAt: _unbound, ...waiting } = job;
      return { ...next, unconfirmed: [...(next.unconfirmed ?? []), waiting].slice(-RUNNING_LIMIT) };
    }
  }
  // an earlier job of this id the lists cannot tell from this one has ended, its result unknown
  if (before && before.ended === undefined && before.startedAt === undefined) next = result(next, before, fields.at, "ended");
  return { ...next, running: [...next.running, job].slice(-RUNNING_LIMIT), given: gave(next.given, givenKeys(job)) };
}

function lifecycle(jobs: OmoJobs, data: Row, at: number): OmoJobs {
  if (data["restoring"] === true || data["persisted"] === false) return jobs;
  const background = row(data["waitingOn"])?.["background"];
  if (!Array.isArray(background)) return jobs;
  let next = jobs;
  for (const [source, kind] of Object.entries(SOURCES)) {
    const found = background.map(row).find((item) => item?.["source"] === source);
    let listed: { id: string; startedAt: number }[];
    if (found === undefined) listed = [];
    else {
      const items = found?.["items"];
      if (!Array.isArray(items) || items.length !== found?.["activeCount"] || (typeof found?.["omittedItems"] === "number" && found["omittedItems"] > 0)) continue;
      listed = items.map((item) => {
        const startedAt = row(item)?.["startedAt"];
        return { id: row(item)?.["id"] as string, startedAt: typeof startedAt === "string" ? Date.parse(startedAt) : NaN };
      });
      if (listed.some((item) => typeof item.id !== "string" || !Number.isFinite(item.startedAt))) continue;
    }
    // each id's new starts are matched as a whole (never item by item, whose order would decide a reused id's)
    const fresh = listed.filter((item) => !jobsOf(next).some((job) => job.id === item.id && job.startedAt === item.startedAt));
    for (const id of new Set(fresh.map((item) => item.id))) next = bindListed(next, fresh.filter((item) => item.id === id), at);
    const keys = new Set(listed.map((item) => `${item.id}\0${item.startedAt}`));
    for (const job of next.running) {
      if (job.kind === kind && job.startedAt !== undefined && job.at <= at && !keys.has(`${job.id}\0${job.startedAt}`)) next = result(next, job, at, "ended");
    }
  }
  const old = at - LOOKBACK_MS;
  if ((next.loose ?? []).some((seen) => seen.at < old)) next = { ...next, loose: next.loose!.filter((seen) => seen.at >= old) };
  if ((next.unconfirmed ?? []).some((job) => job.at < old)) next = { ...next, unconfirmed: next.unconfirmed!.filter((job) => job.at >= old) };
  return next;
}

/**
 * The one largest matching of `items` (starts of one id) to `jobs` that `fits` allows, as pairs; null when there
 * are several (which job is which is not told) or too many to weigh. A matching of none is [].
 */
function onlyMatching<J>(items: readonly { startedAt: number }[], jobs: readonly J[], fits: (job: J, startedAt: number) => boolean): [number, J][] | null {
  if (items.length > MATCH_LIMIT || jobs.length > MATCH_LIMIT) return null;
  let best: [number, J][] = [];
  let count = 0;
  const walk = (index: number, used: Set<J>, pairs: [number, J][]) => {
    if (index === items.length) {
      if (pairs.length > best.length) { best = [...pairs]; count = 1; } else if (pairs.length === best.length) count++;
      return;
    }
    for (const job of jobs) {
      if (used.has(job) || !fits(job, items[index]!.startedAt)) continue;
      used.add(job); pairs.push([index, job]);
      walk(index + 1, used, pairs);
      pairs.pop(); used.delete(job);
    }
    walk(index + 1, used, pairs);
  };
  walk(0, new Set(), []);
  return count === 1 ? best : null;
}
const MATCH_LIMIT = 6;

/**
 * Binds the new starts `items` of one id a complete list names. The jobs told with that id and no start yet, running
 * or ended before their first listing (one that started by its end), are matched to them as a whole; then cells'
 * starts waiting near them (which may only repeat a job's start); what is left waits loose for an answer to come.
 * A match that is not the only one binds nothing of that id, and leaves nothing loose: a list cannot end a job it
 * could not tell from another.
 */
function bindListed(jobs: OmoJobs, items: readonly { id: string; startedAt: number }[], at: number): OmoJobs {
  let next = jobs;
  const told = jobsOf(next).filter((job) => job.id === items[0]!.id && job.startedAt === undefined);
  const owned = onlyMatching(items, told, (job, startedAt) => near(job, startedAt) && (job.ended === undefined || startedAt <= job.ended.at));
  if (owned === null) return next;
  for (const [index, job] of owned) {
    const startedAt = items[index]!.startedAt;
    if (job.ended?.status === "ended" && job.ended.rank === undefined) {
      // ended speculatively when a same-id start arrived before any list; this complete list still shows it running
      const { ended: _speculative, ...reopened } = job;
      next = {
        ...next,
        ended: next.ended.filter((each) => each.seq !== job.seq),
        running: [...next.running, { ...reopened, startedAt }].slice(-RUNNING_LIMIT),
      };
    } else {
      next = replaced(next, { ...job, startedAt });
    }
  }
  let rest = items.filter((_, index) => !owned.some(([taken]) => taken === index));
  const waiting = (next.unconfirmed ?? []).filter((job) => job.id === items[0]!.id && job.startedAt === undefined);
  const confirmed = onlyMatching(rest, waiting, (job, startedAt) => near(job, startedAt));
  if (confirmed === null) return next;
  for (const [index, waited] of confirmed) {
    const job = { ...waited, startedAt: rest[index]!.startedAt };
    next = { ...next, unconfirmed: next.unconfirmed!.filter((each) => each !== waited), running: [...next.running, job].slice(-RUNNING_LIMIT), given: gave(next.given, givenKeys(job)) };
  }
  rest = rest.filter((_, index) => !confirmed.some(([taken]) => taken === index));
  for (const item of rest) {
    if (!(next.loose ?? []).some((seen) => seen.id === item.id && seen.startedAt === item.startedAt)) next = { ...next, loose: [...(next.loose ?? []), { ...item, at }] };
  }
  return next;
}

/** One answer of a call: a start, a kill or a bash_output result, for the job its call named when it was made. */
function fromAnswer(jobs: OmoJobs, text: string, at: number, tool: string, named: { seq: number | null } | undefined, bashId: string | null,
  title: (kind: OmoJob["kind"]) => string, extra: Partial<OmoJob> = {}, serves = false): OmoJobs {
  let next = jobs;
  if (tool !== "kill_bash" && tool !== "bash_output") for (const [pattern, kind] of STARTS) {
    const id = text.match(pattern)?.[1];
    if (id) next = started(next, { id, kind, title: title(kind), at, ...(kind === "monitor" ? extra : {}), ...(kind === "command" && serves ? { server: true as const } : {}) });
  }
  const killed = tool === "kill_bash" ? text.match(KILLED)?.[1] : undefined;
  if (killed) {
    // the job the call named, also one the lists ended meanwhile: its unknown result is the kill's
    if (named) { const job = bySeq(next, named.seq); if (job?.id === killed) next = result(next, job, at, "cancelled", "bound"); }
    else next = idResult(next, killed, () => newest(next, killed), at, "cancelled");
  }
  const status = tool === "bash_output" ? outputStatus(text) : null;
  if (status) {
    if (named) next = result(next, bySeq(next, named.seq), at, status, "bound");
    else if (bashId) next = idResult(next, bashId, () => newest(next, bashId), at, status);
  }
  return next;
}

const fallbackTitle = (kind: OmoJob["kind"]): string => kind === "monitor" ? "Monitor" : kind === "cell" ? "Eval cell" : "Background command";

export function omoJobsAfter(jobs: OmoJobs, entry: unknown): OmoJobs {
  const record = row(entry);
  if (record === null) return jobs;
  const at = typeof record["timestamp"] === "string" ? Date.parse(record["timestamp"]) : NaN;
  if (!Number.isFinite(at)) return jobs;
  if (record["type"] === "custom") {
    const data = row(record["data"]);
    return record["customType"] === "session-lifecycle" && data !== null ? lifecycle(jobs, data, at) : jobs;
  }
  if (record["type"] === "custom_message") {
    const kind = record["customType"];
    const text = notificationText(record["content"]);
    let next = jobs;
    if (kind === "senpi-terminal:notification") {
      for (const match of text.matchAll(TERMINAL_END)) next = idResult(next, match[1]!, () => newest(next, match[1]!), at, endStatus(match[2]!));
    } else if (kind === "senpi-monitor:notification") {
      const monitors = row(record["details"])?.["monitors"];
      const word = text.match(WATCHER)?.[1];
      const status: Ended = word === undefined ? "ended" : endStatus(word);
      for (const monitor of Array.isArray(monitors) ? monitors : []) {
        const found = row(monitor);
        const kinds = found?.["kinds"];
        if (!Array.isArray(kinds) || !kinds.includes("summary")) continue;
        const id = found?.["id"];
        const description = typeof found?.["description"] === "string" ? found["description"] as string : undefined;
        const mine = typeof id === "string" ? newest(next, id) : undefined;
        if (mine?.kind === "monitor") { next = result(next, mine, at, status, "bound"); continue; }
        // a command-backed monitor's notice names its process id (bash_N), not the start's mon_X: its description, or
        // the one monitor started with none, tells it
        const monitorWith = (key: string) => jobsOf(next).filter((job) => job.kind === "monitor" && descKey(job.description) === key).at(-1);
        const key = description !== undefined && timesGiven(next, descKey(description)) > 0 ? descKey(description) : descKey(undefined);
        next = idResult(next, key, () => monitorWith(key), at, status);
      }
    } else if (kind === "senpi-codemode:notification") {
      for (const match of text.matchAll(CELL_END)) {
        const cell = jobsOf(next).find((job) => job.kind === "cell" && job.id === match[1]);
        next = result(next, cell, at, match[2] === "was killed" ? "failed" : endStatus(match[2]!), "bound");
      }
      const left = text.match(LEFT_RUNNING)?.[1];
      if (left) next = started(next, { id: left, kind: "command", title: fallbackTitle("command"), at }, "cell");
      for (const told of text.matchAll(CELL_STARTS)) {
        const id = told[1] ?? told[2]!;
        if (id !== left) next = started(next, { id, kind: told[1] ? "command" : "monitor", title: fallbackTitle(told[1] ? "command" : "monitor"), at }, "cell-output");
      }
    }
    return next;
  }
  if (record["type"] !== "message") return jobs;
  const message = row(record["message"]);
  if (message === null) return jobs;
  if (message["role"] === "assistant" && Array.isArray(message["content"])) {
    let next = jobs;
    for (const block of message["content"]) {
      const call = row(block);
      if (call?.["type"] !== "toolCall" || typeof call["id"] !== "string") continue;
      const args = row(call["arguments"]);
      if ((call["name"] === "bash_output" || call["name"] === "kill_bash") && typeof args?.["bash_id"] === "string") {
        next = { ...next, calls: [...(next.calls ?? []).filter((each) => each.id !== call["id"]), { id: call["id"], seq: newest(next, args["bash_id"])?.seq ?? null }].slice(-RUNNING_LIMIT) };
      }
      if (call["name"] !== "monitor") continue;
      const description = args?.["description"];
      next = { ...next, monitorCalls: [
        ...(next.monitorCalls ?? []).filter((pending) => pending.id !== call["id"]),
        { id: call["id"], title: words(description) ?? words(args?.["command"]) ?? fallbackTitle("monitor"),
          ...(typeof description === "string" ? { description } : {}), persistent: args?.["persistent"] === true },
      ].slice(-RUNNING_LIMIT) };
    }
    return next;
  }
  if (message["role"] !== "toolResult") return jobs;
  const tool = message["toolName"];
  const content = notificationText(message["content"]);
  let next = jobs;
  if (tool === "eval") {
    const details = row(message["details"]);
    const cell = content.match(DETACHED)?.[1];
    if (cell) next = started(next, { id: cell, kind: "cell", title: words(details?.["summary"]) ?? fallbackTitle("cell"), at });
    const calls = details?.["toolCalls"];
    if (Array.isArray(calls) && calls.length > 0) {
      // the cell's calls in their order: a bash_output or kill names the newest job of its id at its place
      for (const call of calls) {
        const found = row(call);
        const preview = found?.["resultPreview"];
        if (found === null || typeof preview !== "string") continue;
        const args = row(found["args"]);
        const description = words(args?.["description"]);
        const bashId = typeof args?.["bash_id"] === "string" ? args["bash_id"] as string : null;
        const command = args?.["command"];
        next = fromAnswer(next, preview, at, (typeof found["name"] === "string" ? found["name"] : ""), bashId === null ? undefined : { seq: newest(next, bashId)?.seq ?? null }, bashId,
          (kind) => (kind === "monitor" ? description : words(command)) ?? fallbackTitle(kind),
          { ...(description ? { description: args?.["description"] as string } : {}), ...(args?.["persistent"] === true ? { persistent: true } : {}) },
          typeof command === "string" && serverCommandLine(command));
      }
    }
  } else if (tool === "monitor") {
    const call = jobs.monitorCalls?.find((pending) => pending.id === message["toolCallId"]);
    if (call) next = { ...next, monitorCalls: jobs.monitorCalls?.filter((pending) => pending !== call) };
    next = fromAnswer(next, content, at, tool, undefined, null, (kind) => call?.title ?? fallbackTitle(kind),
      { ...(call?.description !== undefined ? { description: call.description } : {}), ...(call?.persistent ? { persistent: true } : {}) });
  } else if (tool === "bash" || tool === "kill_bash" || tool === "bash_output") {
    const call = jobs.calls?.find((each) => each.id === message["toolCallId"]);
    if (call) next = { ...next, calls: jobs.calls!.filter((each) => each !== call) };
    const widget = row(row(message["details"])?.["jobWidget"])?.["id"];
    next = fromAnswer(next, content, at, tool, call, typeof widget === "string" ? widget : null, fallbackTitle);
  }
  return next;
}

/**
 * One written before the OmO process now holding the session started (`since`) was the
 * previous process's: it is lost, as OmO's own tasks of a dead host are.
 */
export function omoJobTasks(jobs: OmoJobs | undefined, since: number | null): OmoTask[] {
  if (!jobs) return [];
  const task = (job: OmoJob, status: OmoTask["status"], endedAt: number | null): OmoTask => ({
    id: job.id,
    title: job.title,
    category: job.kind === "command" ? "bash" : job.kind === "monitor" ? "monitor" : "eval",
    model: null,
    status,
    started_at: new Date(job.at).toISOString(),
    ended_at: endedAt === null ? null : new Date(endedAt).toISOString(),
    turns: null,
    tool_calls: null,
    tokens: null,
    detail_kind: null,
  });
  const old = (job: OmoJob) => since !== null && job.at < since;
  const running = jobs.running.filter((job) => !old(job)).map((job) => task(job, "running", null));
  const lost = jobs.running.filter(old).map((job) => task(job, "lost", job.at));
  const done = jobs.ended.map((job) => task(job, job.ended!.status, job.ended!.at));
  return [...running, ...[...done, ...lost].sort((a, b) => Date.parse(b.ended_at!) - Date.parse(a.ended_at!))];
}

// Local patch 2: a command that serves (an HTTP server, a dev server, a viewer on a port) runs until it is stopped, so it
// is listed but never counted as work the pane is waiting on. Judged on the whole command as OmO ran it, before its
// title is cut; a command that cannot be told (none recorded, a shape not known here) counts as work.

/** Shell words and the operators between them (`&&`, `||`, `;`, `|`, `&`, a newline), quotes and escapes honoured. */
function shellWords(command: string): (string | { op: string })[] {
  const out: (string | { op: string })[] = [];
  let word = "";
  let started = false;
  const push = () => { if (started) out.push(word); word = ""; started = false; };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      word += end < 0 ? command.slice(i + 1) : command.slice(i + 1, end);
      started = true;
      i = end < 0 ? command.length : end;
    } else if (ch === '"') {
      started = true;
      for (i++; i < command.length && command[i] !== '"'; i++) word += command[i] === "\\" && i + 1 < command.length ? command[++i] : command[i];
    } else if (ch === "\\") {
      if (i + 1 < command.length && command[i + 1] !== "\n") { word += command[++i]; started = true; } else i++;
    } else if (ch === "&" && (/[<>]$/.test(word) || command[i + 1] === ">")) {
      // a redirection's & (2>&1, >&2, &>log), not a background or a list
      word += ch;
      started = true;
    } else if (ch === "\n" || ch === ";" || ch === "&" || ch === "|") {
      push();
      const two = command.slice(i, i + 2);
      const op = two === "&&" || two === "||" ? two : ch;
      out.push({ op });
      i += op.length - 1;
    } else if (/\s/.test(ch)) push();
    else { word += ch; started = true; }
  }
  push();
  return out;
}

/** Words that only prepare what runs (a folder, an exported setting): neither work nor a server. */
const SETUP = new Set(["cd", "pushd", "popd", "export", "source", ".", "set", "unset", "true"]);
/** Programs that run the command after them: nohup python …, env PORT=1 vite. */
const WRAPPERS = new Set(["nohup", "env", "exec", "setsid", "command"]);
const PACKAGE_RUNNERS = new Set(["npm", "pnpm", "yarn", "bun"]);
const SERVE_SCRIPTS = new Set(["dev", "serve", "server", "start", "preview"]);
const SERVER_MODULES = new Set(["http.server", "uvicorn", "gunicorn", "tensorboard"]);
const SERVER_SCRIPT = /(?:^|[_-])(?:server|serve)\.(?:py|m?js|ts)$/;
const base = (word: string): string => word.slice(word.lastIndexOf("/") + 1);

/** What one simple command is: setup, a server, or work (anything else, what cannot be told included). */
function commandKind(raw: readonly string[]): "setup" | "server" | "work" {
  // redirections go with the words they name (> log, 2>&1, <in)
  const words: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const word = raw[i]!;
    if (/^\d*[<>]{1,2}&?$/.test(word)) { i++; continue; }
    if (/^\d*[<>]/.test(word)) continue;
    words.push(word);
  }
  let at = 0;
  for (;;) {
    while (at < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at]!)) at++;
    const head = words[at];
    if (head === undefined) return "setup";
    if (!WRAPPERS.has(base(head))) break;
    at++;
    while (at < words.length && words[at]!.startsWith("-")) at++;
  }
  const [program = "", ...args] = words.slice(at);
  const name = base(program);
  if (SETUP.has(name)) return "setup";
  if (name === "npx" || name === "pnpx" || name === "bunx") return commandKind(args.filter((arg, index) => index > 0 || !arg.startsWith("-")));
  if (/^python(?:\d+(?:\.\d+)?)?$/.test(name)) {
    const module = args.indexOf("-m");
    if (module >= 0) {
      const which = args[module + 1] ?? "";
      const next = args[module + 2];
      return SERVER_MODULES.has(which) || ((which === "streamlit" || which === "flask") && next === "run") || (which === "jupyter" && (next === "lab" || next === "notebook")) ? "server" : "work";
    }
    const script = args.find((arg) => !arg.startsWith("-"));
    return script !== undefined && SERVER_SCRIPT.test(base(script)) ? "server" : "work";
  }
  if (["node", "deno", "tsx", "ts-node"].includes(name) || (name === "bun" && args[0] !== "run" && args[0]?.includes("."))) {
    const script = args.find((arg) => !arg.startsWith("-") && arg !== "run");
    return script !== undefined && SERVER_SCRIPT.test(base(script)) ? "server" : "work";
  }
  if (["uvicorn", "gunicorn", "tensorboard", "http-server", "serve", "live-server", "jupyter-lab", "jupyter-notebook"].includes(name)) return "server";
  if ((name === "streamlit" || name === "flask") && args[0] === "run") return "server";
  if (name === "jupyter" && (args[0] === "lab" || args[0] === "notebook")) return "server";
  if (PACKAGE_RUNNERS.has(name)) {
    const script = args[0] === "run" ? args[1] : name === "npm" ? (args[0] === "start" ? "start" : undefined) : args[0];
    return script !== undefined && SERVE_SCRIPTS.has(script) ? "server" : "work";
  }
  if (name === "vite") {
    // a help or version request answers and exits
    if (args.some((arg) => ["-h", "--help", "-v", "--version"].includes(arg))) return "work";
    return args.length === 0 || args[0] === "dev" || args[0] === "preview" || args[0] === "serve" || args[0]!.startsWith("-") ? "server" : "work";
  }
  if ((name === "next" || name === "nuxt") && (args[0] === "dev" || args[0] === "start")) return "server";
  if (["hugo", "mkdocs", "jekyll"].includes(name) && (args[0] === "serve" || args[0] === "server")) return "server";
  return "work";
}

/** Whether a whole command line only serves: each of its commands a server or setup, at least one a server. */
export function serverCommandLine(command: string): boolean {
  const parts: string[][] = [[]];
  for (const item of shellWords(command)) {
    if (typeof item === "string") parts.at(-1)!.push(item);
    else parts.push([]);
  }
  const kinds = parts.filter((words) => words.length > 0).map(commandKind);
  return kinds.includes("server") && !kinds.includes("work");
}

export function serverCommand(job: OmoJob): boolean {
  return job.kind === "command" && job.server === true;
}

export function omoJobCount(jobs: OmoJobs | undefined, since: number | null): number {
  return jobs?.running.filter((job) => job.kind !== "cell" && job.persistent !== true && !serverCommand(job) && (since === null || job.at >= since)).length ?? 0;
}

/**
 * Formal TLA-ts model of a Chat send while Claude Code moves the conversation to a background job
 * (`apps/host/agents/claude/claude-shown-job.ts`, used by `claudeForegroundSession`).
 *
 * Imports and drives the production `movedConversation`, with the `shownJob` in it: from Claude's files they tell which
 * conversation the pane's own one goes on as, and whether the pane shows it. Every file is read at a moment of its own and
 * the write is one more, so between any two of them the person at the terminal can leave the conversation for the list of
 * agents, open the job or another one and leave again, say /clear in the job, or start Claude again on the old conversation
 * and move that to a job of its own; a second terminal can open and leave a job; a job's worker can be killed; and a
 * worker's late flag can follow.
 *
 * Verifies
 * - `onlyTheOneItWasWrittenFor`: a write lands only while the pane shows the conversation the message was written for.
 * - `staysWithItsConversation`: after a move, and after any more leaving, opening and /clear, what Chat is told to show is
 *   the pane's own job's, never the conversation it began as nor another job's.
 *
 * Bounds: 1 write, which stands for the paste as for the Enter, since each asks anew; 2 jobs, the second one either another
 * conversation's or the pane's own after it resumed the old one, which it does once; 1 /clear; 1 killed worker, which is not started again; 1 other terminal. Comings
 * and goings, and requests to try a refused write again, are not bounded. The other job's worker may still be starting,
 * with no record yet, for as long as it likes.
 * Assumes, as measured on 2.1.345 to 2.1.355: a terminal's journal comes and goes as it opens and leaves a job, a worker's
 * flag is right within ATTACH_SETTLE_MS (13 ms measured), a worker's first record is not flagged `unwatched`, which it is
 * within WORKER_SETTLE_MS where no terminal shows it (625 ms measured), the PID
 * record names the job as the conversation moves and goes on naming it until Claude is started again, and a worker's
 * record names its new session as /clear is done.
 * The comparison `claudeWriteTarget` makes before a write, and its guard at the write itself, are written out here;
 * `claude-selection.test.ts` runs the real ones, with the queue that uses them. What becomes of a refused message, which is
 * neither lost nor sent twice, is `pending-turn-gate.tla.ts`'s.
 * Left out: the moment between that guard and the bytes, as for `/resume`; how each file is read and looked at again, the
 * old transcript's link to the job among them (`continuedInJob`), which the tests check, as they do that a job shown
 * alone is found; and a terminal of a Claude Code that keeps no journal while the other job is still starting, the one
 * case no file tells.
 *
 * Traceability: `apps/host/agents/claude/claude-shown-job.ts`, `apps/host/agents/claude/claude-sessions.ts`
 * (`claudeForegroundSession`, `claudeMovedSession`), `apps/host/agents/claude/claude-selection.ts` (`claudeWriteTarget`)
 */
import { ATTACH_SETTLE_MS, type AttachedTerminals, type JobWorker, movedConversation, WORKER_SETTLE_MS } from "../apps/host/agents/claude/claude-shown-job.ts";
import { FULL } from "./bounds.ts";

type Job = "job" | "other";
type Conversation = "old" | Job | "cleared";

/** what the pane shows, and the second terminal; `older`: it shows the job too, in a Claude Code that keeps no journal */
let pane: "old" | "list" | Job = "old";
let second: "none" | "older" | Job = "none";
/** the job the pane's PID record names; `resumed`: that Claude was started again, on the old conversation */
let parked: Job | "none" = "none";
let resumed = false;
/** the job's worker: in the session /clear began, or killed, which leaves its record and its terminal as they were */
let worker: "running" | "cleared" | "killed" = "running";
let otherStarting = false;
/** the other job's worker wrote its first record less than WORKER_SETTLE_MS ago */
let otherNew = false;
/** no terminal came or left for a second */
let quiet = true;
/** each worker's flag as its record has it: the truth, or what it was before */
let jobWatched = false;
let otherWatched = false;
/** the files the send under way has read, which its write is guarded by */
type Seen = "not read" | "same" | "changed";
let ownRecord: Seen = "not read";
let journals: Seen = "not read";
let workerRecord: Seen = "not read";

/** the conversation the message was written for */
let written: "old" | Job | "not yet" = "not yet";
let state: "waiting" | "sending" | "sent" = "waiting";
let misplaced: string | null = null;
let strayed: string | null = null;
/** the next read, or the write, of the send under way, for `goOn` to let happen */
let next: (() => void) | null = null;

const step = (): Promise<void> => new Promise((resolve) => { next = resolve; });
/**
 * What is searched, by the conversation the message is for: the old one, with the pane's Claude started again on it, but no
 * job opened, as none is that conversation; the job, with either a second terminal or /clear and a killed worker; or the
 * second job, which that Claude moves the old conversation to, with the first job's worker killed. The larger bounds put
 * all but the second terminal together.
 */
const may = {
  open: (job: Job): boolean => written !== "old" && (FULL || (written === "job" ? job === "job" || worker === "running" : resumed)),
  second: (): boolean => written === "job" && worker === "running" && !resumed,
  clear: (): boolean => second === "none" && (FULL || written === "job"),
  kill: (): boolean => second === "none" && written !== "old" && (FULL || written === "job" || pane === "job"),
  resume: (): boolean => second === "none" && (FULL || written !== "job"),
};
const showsJob = (): boolean => pane === "job" || second === "job" || second === "older";
const showsOther = (): boolean => pane === "other" || second === "other";
const shown = (): Conversation | "none" => pane === "list" || (pane === "job" && worker === "killed") ? "none" : pane === "job" && worker === "cleared" ? "cleared" : pane;
/** the message was written, or the conversation it was for has gone for good: nothing that follows tells more */
const over = (): boolean => written === "not yet" || state === "sent" || (state === "waiting" && (
  written === "old" ? pane !== "old" && resumed : written === "job" ? worker !== "running" || resumed : false));

async function terminals(): Promise<AttachedTerminals> {
  await step();
  journals = "same";
  return {
    own: pane === "job" || pane === "other", others: second === "job" || second === "other" ? 1 : 0,
    quietFor: quiet ? ATTACH_SETTLE_MS : 0, unchanged: () => journals === "same",
  };
}

/** Each record is read by itself: what the first says may be over once the second is read. */
async function workers(mine: Job): Promise<JobWorker[]> {
  const found: JobWorker[] = [];
  const read = (job: Job): void => {
    if (job === "job" ? worker === "killed" : otherStarting) return;
    if (job === mine) workerRecord = "same";
    found.push({
      job, sessionId: job === "job" && worker === "cleared" ? "cleared" : job, waitingFor: null, unwatched: !(job === "job" ? jobWatched : otherWatched),
      age: job === "other" && otherNew ? 0 : WORKER_SETTLE_MS,
      unchanged: () => job !== mine || workerRecord === "same", runs: () => job === "other" || worker !== "killed",
    });
  };
  await step();
  read("job");
  await step();
  read("other");
  return found;
}

/**
 * `claudeWriteTarget`: the session is read again before each write (`claudeForegroundSession`: the PID record names the old
 * conversation until it moved, and its job from then on), and the files it was read from are looked at in the write.
 */
async function admitted(): Promise<boolean> {
  ownRecord = "same";
  const job = parked;
  if (job === "none") {
    await step();
    return written === "old" && ownRecord === "same";
  }
  const moved = await movedConversation(job, {
    link: async () => { await step(); return { first: job }; }, terminals, workers: () => workers(job), state: () => Promise.resolve(job),
  });
  if (moved === null || !(moved.session === job || (job === "job" && moved.session === "cleared"))) strayed = `shows ${moved?.session ?? "old"}, not ${job}`;
  if (moved?.shown.shows !== "job" || moved.session !== written) return false;
  const { unchanged } = moved.shown;
  await step();
  return ownRecord === "same" && unchanged();
}

export const write = (conversation: "old" | Job): void => { if (written === "not yet") written = conversation; };

/** The queue's own turn, or the person's Send now after a refusal. */
export const send = (): void => {
  if (over() || state !== "waiting") return;
  state = "sending";
  void admitted().then((may) => {
    state = may ? "sent" : "waiting";
    ownRecord = journals = workerRecord = "not read";
    if (may && shown() !== written) misplaced = `wrote into ${shown()}, not ${written}`;
  });
};

export const goOn = (): void => {
  const go = next;
  next = null;
  go?.();
};

function terminalChanged(): void {
  quiet = false;
  if (journals === "same") journals = "changed";
}
const workerSays = (job: Job): void => { if (job === parked && workerRecord === "same") workerRecord = "changed"; };

export const moveToJob = (starting: boolean): void => {
  if (over() || pane !== "old" || (starting && (!resumed || showsOther()))) return;
  pane = "list";
  parked = resumed ? "other" : "job";
  if (starting) { otherStarting = true; otherWatched = otherNew = false; }
  if (ownRecord === "same") ownRecord = "changed";
};
export const resumeOld = (): void => {
  if (over() || pane !== "list" || resumed || !may.resume()) return;
  pane = "old";
  parked = "none";
  resumed = true;
  if (ownRecord === "same") ownRecord = "changed";
};
export const open = (job: Job, starting: boolean): void => {
  if (over() || pane !== "list" || !may.open(job) || (job === "job" && worker === "killed") || (starting && (job === "job" || parked === "other" || second === "other" || second === "older"))) return;
  pane = job;
  if (job === "other" && parked !== "other") { otherStarting = starting; otherWatched &&= !starting; otherNew &&= !starting; }
  terminalChanged();
};
export const leave = (): void => { if (!over() && (pane === "job" || pane === "other")) { pane = "list"; terminalChanged(); } };
export const clear = (): void => { if (!over() && pane === "job" && worker === "running" && may.clear()) { worker = "cleared"; workerSays("job"); } };
export const kill = (): void => { if (!over() && (pane === "job" || parked === "job") && worker !== "killed" && may.kill()) worker = "killed"; };
export const secondOpens = (as: "older" | Job): void => {
  if (over() || pane === "old" || second !== "none" || (otherStarting && as !== "job") || (worker === "killed" && as !== "other") || !may.second()) return;
  second = as;
  if (as !== "older") terminalChanged();
};
export const secondLeaves = (): void => {
  if (over() || second === "none") return;
  if (second !== "older") terminalChanged();
  second = "none";
};
/** Its first record carries no flag, and so reads as watched. */
export const workerStarted = (): void => { if (!over() && otherStarting) { otherStarting = false; otherWatched = true; otherNew = FULL || written === "other"; } };
export const flagFollows = (job: Job): void => {
  if (over()) return;
  if (job === "other") {
    if (!otherStarting && otherWatched !== showsOther()) { otherWatched = showsOther(); workerSays(job); }
  } else if (worker !== "killed" && jobWatched !== showsJob()) { jobWatched = showsJob(); workerSays(job); }
};
/** A second passes with no terminal coming or leaving, by which every flag is right, but for the one a new worker still leaves out. */
export const secondPasses = (): void => { if (!over() && (worker === "killed" || jobWatched === showsJob()) && (otherStarting || (otherNew && otherWatched) || otherWatched === showsOther())) quiet = true; };
/** The new worker is no longer new: its flag is right, or as late as any after a terminal came or left. */
export const workerSettles = (): void => { if (!over() && otherNew && (!quiet || otherWatched === showsOther())) otherNew = false; };

export const onlyTheOneItWasWrittenFor = (): boolean => misplaced === null;
export const staysWithItsConversation = (): boolean => strayed === null;

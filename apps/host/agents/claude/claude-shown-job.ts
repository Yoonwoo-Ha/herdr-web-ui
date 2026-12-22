/**
 * Whether a Claude that moved its conversation to a background job shows that job now (shownJob).
 *
 * `←` moves a conversation to a background job and leaves the pane at Claude's list of agents, from which the same process
 * opens that job, or any other. The PID record goes on naming the job the conversation moved to (`parkedJobId`), whatever
 * the pane shows, and nothing Claude Code writes names the job a terminal is attached to. Two kinds of files tell it
 * together: each attached terminal keeps a journal, with its process, for as long as it shows a job; and each job's worker
 * has `unwatched` in its PID record while no terminal shows it. So the only attached terminal shows the only watched job.
 * Measured on Claude Code 2.1.345, 2.1.354 and 2.1.355, where the two follow each other within 13 ms, but a new worker's
 * first record says nothing of it for up to 625 ms (#6943).
 */

/**
 * How long ago a moment was that a file tells (ms), and no further back than the wall clock was last set: one set forward
 * would make a file just written look old. `steady` never is set, and stands still with the PC, as do the processes whose
 * files these are.
 */
export class WallClock {
  private ahead: number;
  private looked: number;
  private set = -Infinity;
  constructor(private readonly wall: () => number = Date.now, private readonly steady: () => number = () => performance.now()) {
    this.looked = steady();
    this.ahead = wall() - this.looked;
  }
  since(moment: number): number {
    const now = this.wall(), steady = this.steady(), ahead = now - steady;
    // more than the two drift apart by themselves
    if (Math.abs(ahead - this.ahead) > 100 + (steady - this.looked) / 1000) this.set = steady;
    this.ahead = ahead;
    this.looked = steady;
    return Math.min(now - moment, steady - this.set);
  }
}

/** The terminals attached to a job now, by their journals. */
export interface AttachedTerminals {
  /** whether the pane's own Claude is one of them */
  readonly own: boolean;
  readonly others: number;
  /** how long ago one last came or left (ms) */
  readonly quietFor: number;
  /** none came or left since, and no journal says anything else */
  readonly unchanged: () => boolean;
}

/** A live background worker's PID record. */
export interface JobWorker {
  readonly job: string | null;
  readonly sessionId: string;
  readonly waitingFor: string | null;
  readonly unwatched: boolean;
  /** how long ago its first record was (ms) */
  readonly age: number;
  /** its record still says so */
  readonly unchanged: () => boolean;
  /** the very process still runs: one that was killed leaves its record as it was */
  readonly runs: () => boolean;
}

/** Null where a file that could tell otherwise cannot be read. */
export interface AttachFiles {
  readonly terminals: () => Promise<AttachedTerminals | null>;
  /** at least the watched ones and those of the job asked about */
  readonly workers: () => Promise<readonly JobWorker[] | null>;
}

/** How long after a terminal came or left a worker's flag may still be the old one: far past what was measured. */
export const ATTACH_SETTLE_MS = 1000;
/** How long after its first record a worker may still leave out that no terminal shows it. */
export const WORKER_SETTLE_MS = 3000;

/**
 * `job`: the pane shows `job`, whose `worker` this is, for as long as `unchanged`. `another`: it shows a job, and not this
 * one. `unknown`: at the list of agents, or not to be told: another terminal is attached too, one came or left or the worker
 * started just now, or a Claude Code that keeps no such files.
 */
export type ShownJob =
  | { readonly shows: "job"; readonly worker: JobWorker; readonly unchanged: () => boolean }
  | { readonly shows: "another" | "unknown" };

export async function shownJob(job: string, files: AttachFiles): Promise<ShownJob> {
  // the terminals first, and settled: every flag read after them is then right, unless one leaves meanwhile
  const terminals = await files.terminals();
  if (!terminals?.own || terminals.quietFor < ATTACH_SETTLE_MS) return { shows: "unknown" };
  const workers = await files.workers();
  const mine = workers?.filter((one) => one.job === job) ?? [];
  const worker = mine[0];
  if (workers === null || mine.length !== 1 || worker === undefined || !terminals.unchanged()) return { shows: "unknown" };
  if (worker.unwatched) return { shows: "another" };
  if (worker.age < WORKER_SETTLE_MS || terminals.others > 0 || workers.some((one) => one !== worker && !one.unwatched)) return { shows: "unknown" };
  return { shows: "job", worker, unchanged: () => terminals.unchanged() && worker.unchanged() && worker.runs() };
}

/**
 * A conversation that moved to a background job: the session it is in now, whether that is the one the job began with, so
 * that the old transcript holds everything until the job writes its own, and whether the pane shows it.
 */
export interface ClaudeMoved { readonly session: string; readonly begun: boolean; readonly shown: ShownJob }

export interface MoveFiles extends AttachFiles {
  /**
   * The session `job` began with, where the transcript of the session the pane's PID record names says that it continues
   * in it: `other` where it does not. `empty`: that session has no transcript, as nothing was said in it.
   */
  readonly link: () => Promise<{ readonly first: string } | "empty" | "other">;
  /** the session the job's own state names */
  readonly state: () => Promise<string | null>;
}

/**
 * Where the conversation of a Claude goes on whose PID record says it moved to `job`; null where nothing else says so. The
 * record alone is enough for a conversation still empty: there is no transcript to say it, and nothing to mistake.
 */
export async function movedConversation(job: string, files: MoveFiles): Promise<ClaudeMoved | null> {
  const link = await files.link();
  if (link === "other") return null;
  const shown = await shownJob(job, files);
  const first = link === "empty" ? null : link.first;
  const session = shown.shows === "job" ? shown.worker.sessionId : await files.state() ?? first;
  return session === null ? null : { session, begun: session === first, shown };
}

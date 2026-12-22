/**
 * Pure relay resume policy helpers (attempt progression, relay PC-online hint merging, and
 * provisional-carrier queued key release). Kept crypto-free so both browser/Bun bundles and
 * formal TLA-ts models can import it directly without pulling in WebCrypto/@noble modules.
 */
import type { ResumeRefusalCode } from "../crypto/resume-keys.ts";

/** Refusal code 4011 (mirrors `RESUME_UNKNOWN_SESSION` in `packages/crypto/resume-keys.ts`). */
export const RESUME_UNKNOWN_SESSION_CODE: ResumeRefusalCode = 4011;

/** How far a direct lane got: the factory was asked, the app named the socket, it read the carrier's `assigned`, or it failed. */
export type DirectLaneState = "asked" | "dialled" | "open" | "failed";

/** How one lane of an attempt ended. */
export type LaneEnd =
  | { readonly kind: "proven" }
  | { readonly kind: "answered" }
  | { readonly kind: "refused"; readonly code: ResumeRefusalCode }
  | { readonly kind: "closed" };

export interface LaneReport {
  readonly route: "relay" | "direct";
  readonly end: LaneEnd;
  /** A direct lane's furthest state. */
  readonly direct?: DirectLaneState;
}

/** What one attempt saw, as the attempt rule reads it. */
export interface AttemptReport {
  /** On every lane, or the recovery attempt on the direct lanes alone. */
  readonly kind: "every" | "direct";
  readonly lanes: readonly LaneReport[];
  /** A relay's `assigned` said `pc_online: true` on a lane of this attempt. */
  readonly pcOnline: boolean;
  readonly proven: boolean;
}

/** What a suspension has used so far. */
export interface SuspensionUse {
  readonly misses: number;
  /** The suspension made its one recovery attempt. */
  readonly recovery: boolean;
}

export type ResumeStep = "every" | "direct" | "hello";

/** What a relay's `assigned` said of the PC: there, absent, or nothing (an older relay gives no `pc_online`). */
export type RelayHint = "online" | "absent" | "unknown";

/**
 * What the relays said of the PC so far (`was`), with one more `assigned`: a relay that has the PC outweighs one that has
 * not, and a relay that has not outweighs an older relay's silence.
 */
export function relayHintOf(was: RelayHint | undefined, pcOnline: boolean | undefined): RelayHint {
  const said: RelayHint = pcOnline === true ? "online" : pcOnline === false ? "absent" : "unknown";
  const weight = { unknown: 0, absent: 1, online: 2 } as const;
  return was !== undefined && weight[was] >= weight[said] ? was : said;
}

const answered = (lane: LaneReport): boolean => lane.end.kind === "answered" || lane.end.kind === "proven";
const opened = (report: AttemptReport): boolean => report.lanes.some((lane) => lane.route === "direct" && lane.direct === "open");
/** A lane the PC heard on: its answer, its refusal, or a direct carrier's `assigned`. */
const reachedPc = (lane: LaneReport): boolean => answered(lane) || lane.end.kind === "refused" || lane.route === "direct" && lane.direct === "open";
/**
 * Every lane that reached the PC got 4011, and one did: the PC knows no such session, and step 1 gives the hello. A lane
 * that never reached it says nothing. The transport's pause after an attempt that reached nothing is skipped only for this.
 */
export const unknownSession = (report: AttemptReport): boolean => {
  const reached = report.lanes.filter(reachedPc);
  return reached.length > 0 && reached.every((lane) => lane.end.kind === "refused" && lane.end.code === RESUME_UNKNOWN_SESSION_CODE);
};

/** The attempt reached the PC: the relay's hint, a direct lane that read its `assigned`, or an answer that passed its checks. */
export function attemptReached(report: AttemptReport): boolean {
  return report.pcOnline || opened(report) || report.lanes.some(answered);
}

/** The attempt reached the PC and did not resume the session. */
export function attemptMissed(report: AttemptReport): boolean {
  return !report.proven && attemptReached(report);
}

/** A miss in which a direct lane was asked for or dialled and had neither opened nor failed when the attempt ended. */
export function attemptCut(report: AttemptReport): boolean {
  return attemptMissed(report) && report.lanes.some((lane) => lane.route === "direct" && (lane.direct === "asked" || lane.direct === "dialled"));
}

/**
 * The rule the client runs before every attempt, its seven steps in order: what comes after `last` (none before a
 * suspension's first attempt), given what the suspension used and the three facts of step 2. Returns the step and what
 * the suspension has used once that step is taken.
 */
export function nextResumeStep(input: {
  readonly last?: AttemptReport;
  readonly used: SuspensionUse;
  readonly windowOver: boolean;
  readonly genLeft: boolean;
  readonly mayResume: boolean;
}): { readonly step: ResumeStep; readonly used: SuspensionUse } {
  const { last } = input;
  const missed = last !== undefined && attemptMissed(last);
  const misses = input.used.misses + (missed ? 1 : 0);
  const hello = { step: "hello" as const, used: { misses, recovery: input.used.recovery } };
  const recover = { step: "direct" as const, used: { misses, recovery: true } };
  // 1. every lane that reached the PC said 4011, and at least one did: the PC knows no such session on any path
  if (last !== undefined && unknownSession(last)) return hello;
  // 2. the window is over, no generation is left, or the application says no
  if (input.windowOver || !input.genLeft || !input.mayResume) return hello;
  // 3. the recovery attempt is a suspension's last
  if (last?.kind === "direct") return hello;
  // 4. a miss in which a direct lane opened
  if (missed && opened(last) && !input.used.recovery) return recover;
  // 5. the second miss, and it cut a direct open
  if (misses >= 2 && last !== undefined && attemptCut(last) && !input.used.recovery) return recover;
  // 6. two misses
  if (misses >= 2) return hello;
  // 7. an attempt on every lane
  return { step: "every", used: { misses, recovery: input.used.recovery } };
}

/**
 * Whether the keys a pane held while a carrier was provisional go out: only in the one flush that the proof of the
 * list's own attempt starts, while the input gate is open, at a reading of the attempt's clock before its deadline.
 * Anything else holds, and the pane puts the keys in its held draft.
 */
export function releaseQueuedKeys(input: {
  /** The attempt the list waited for, and whether its one flush already ran. */
  readonly list: { readonly attempt: number; readonly flushed: boolean };
  /** The attempt whose proof starts this flush, and that attempt's deadline. */
  readonly proven: { readonly attempt: number; readonly deadline: number };
  readonly gateOpen: boolean;
  /** A reading of the clock the deadline was set on, taken before anything is sent. */
  readonly now: number;
}): "go" | "hold" {
  return !input.list.flushed && input.list.attempt === input.proven.attempt && input.gateOpen && input.now < input.proven.deadline
    ? "go" : "hold";
}

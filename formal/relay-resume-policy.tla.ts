/**
 * Formal TLA-ts model of relay resume policy (`packages/mux/relay-resume-policy.ts`).
 *
 * Imports and exhaustively verifies the production pure policy functions directly:
 * - `nextResumeStep` (7-step attempt progression & recovery rules)
 * - `releaseQueuedKeys` (provisional carrier queued-key flush gate)
 * - `relayHintOf` (PC-online hint precedence lattice)
 *
 * Verifies:
 * - `atMostOneDirectRecoveryPerSuspension`: a suspension performs at most one `"direct"` recovery attempt.
 * - `unknownSession4011ImmediatelyFallsBackToHello`: every-lane 4011 immediately terminates to `"hello"`.
 * - `noResumePastWindowOrNoGenOrDisallowed`: closed window, exhausted generation, or `!mayResume` never retries.
 * - `queuedKeysFlushAtMostOnceAndOnlyValid`: `releaseQueuedKeys` returns `"go"` only on matching attempt,
 *   unflushed list, open gate, and `now < deadline`.
 * - `relayHintMonotonic`: `relayHintOf` never downgrades `online -> absent/unknown` or `absent -> unknown`.
 * - Temporal (`TLA.eventually`): `suspensionAlwaysTerminates` — under fair attempt steps that eventually
 *   reach the PC or hit window expiry, every suspension terminates in `"proven"` or `"hello"` (no infinite loop!).
 *
 * Bounds: up to 4 attempts per suspension, at most one of which reaches nobody (proves termination within 4 steps).
 *
 * Traceability: `packages/mux/relay-resume-policy.ts`, `packages/mux/relay-resume.ts`
 */
import {
  nextResumeStep,
  relayHintOf,
  releaseQueuedKeys,
  type AttemptReport,
  type RelayHint,
  type SuspensionUse,
} from "../packages/mux/relay-resume-policy.ts";
import { TLA } from "tla";

type Outcome = "4011" | "4010" | "direct-open-miss" | "direct-cut-miss" | "relay-miss" | "unreached" | "proven";

let phase: "suspended" | "attempting" | "hello" | "proven" = "suspended";
let attemptKind: "every" | "direct" = "every";
let used: SuspensionUse = { misses: 0, recovery: false };
let attempts = 0;
/** an attempt that reached nobody is no miss and is made again; once is enough to see what follows it, and keeps the attempts bounded */
let unreached = false;
let recoveries = 0;
let hint: RelayHint = "unknown";
let keysFlushed = false;
let keyFlushCount = 0;
let violationMsg: string | null = null;

function buildReport(kind: "every" | "direct", outcome: Outcome): AttemptReport {
  if (outcome === "proven") {
    return { kind, lanes: [{ route: "relay", end: { kind: "proven" } }], pcOnline: true, proven: true };
  }
  if (outcome === "4011") {
    return { kind, lanes: [{ route: "relay", end: { kind: "refused", code: 4011 } }], pcOnline: true, proven: false };
  }
  if (outcome === "4010") {
    return { kind, lanes: [{ route: "relay", end: { kind: "refused", code: 4010 } }], pcOnline: true, proven: false };
  }
  if (outcome === "unreached") {
    const direct = { route: "direct", direct: "failed", end: { kind: "closed" } } as const;
    // the recovery attempt runs the direct lanes alone
    return { kind, lanes: kind === "direct" ? [direct] : [direct, { route: "relay", end: { kind: "closed" } }], pcOnline: false, proven: false };
  }
  if (outcome === "direct-open-miss") {
    return { kind, lanes: [{ route: "direct", direct: "open", end: { kind: "closed" } }], pcOnline: false, proven: false };
  }
  if (outcome === "direct-cut-miss") {
    return {
      kind,
      lanes: [
        { route: "direct", direct: "dialled", end: { kind: "closed" } },
        { route: "relay", end: { kind: "answered" } },
      ],
      pcOnline: true,
      proven: false,
    };
  }
  return { kind, lanes: [{ route: "relay", end: { kind: "answered" } }], pcOnline: true, proven: false };
}

export const stepAttempt = (
  windowOver: boolean,
  genLeft: boolean,
  mayResume: boolean,
  outcome: Outcome,
): void => {
  if (phase === "hello" || phase === "proven") return;
  let last: AttemptReport | undefined;
  if (phase === "attempting") {
    if (outcome === "proven") {
      phase = "proven";
      return;
    }
    if (outcome === "unreached") {
      if (unreached) return;
      unreached = true;
    }
    last = buildReport(attemptKind, outcome);
  }
  const prevKind = attemptKind;
  const wasAttempting = phase === "attempting";
  const next = nextResumeStep({
    ...(last !== undefined ? { last } : {}),
    used,
    windowOver,
    genLeft,
    mayResume,
  });
  used = next.used;
  if (next.step === "hello") {
    phase = "hello";
    return;
  }
  if (wasAttempting && outcome === "4011") {
    violationMsg = "Did not immediately fall back to hello on 4011 unknown_session";
  }
  if (windowOver || !genLeft || !mayResume) {
    violationMsg = "Continued resume despite windowOver / !genLeft / !mayResume";
  }
  if (wasAttempting && prevKind === "direct") {
    violationMsg = "Did not terminate to hello after direct recovery attempt";
  }
  if (next.step === "direct") recoveries += 1;
  if (recoveries > 1) violationMsg = "More than one direct recovery attempt in a suspension";
  if (used.misses >= 2 && next.step === "every") {
    violationMsg = "Scheduled 'every' attempt after >= 2 misses";
  }
  phase = "attempting";
  attemptKind = next.step;
  attempts += 1;
  if (attempts > 4) violationMsg = "Resume loop exceeded bounded attempt ceiling (4)";
};
TLA.fair(stepAttempt);

export const observeRelayHint = (pcOnline: "true" | "false" | "none"): void => {
  const val = pcOnline === "true" ? true : pcOnline === "false" ? false : undefined;
  const next = relayHintOf(hint, val);
  const weight = { unknown: 0, absent: 1, online: 2 } as const;
  if (weight[next] < weight[hint]) {
    violationMsg = `relayHintOf downgraded ${hint} -> ${next}`;
  }
  hint = next;
};

export const checkKeyFlush = (sameAttempt: boolean, gateOpen: boolean, beforeDeadline: boolean): void => {
  const decision = releaseQueuedKeys({
    list: { attempt: 1, flushed: keysFlushed },
    proven: { attempt: sameAttempt ? 1 : 2, deadline: 5_000 },
    gateOpen,
    now: beforeDeadline ? 4_999 : 5_000,
  });
  if (decision === "go") {
    if (keysFlushed || !sameAttempt || !gateOpen || !beforeDeadline) {
      violationMsg = "releaseQueuedKeys allowed illegal flush";
    }
    keysFlushed = true;
    keyFlushCount += 1;
  }
};

export const policySafetyHolds = (): boolean =>
  violationMsg === null && recoveries <= 1 && keyFlushCount <= 1 && attempts <= 4;

export const suspensionAlwaysTerminates = TLA.eventually(() => phase === "hello" || phase === "proven");

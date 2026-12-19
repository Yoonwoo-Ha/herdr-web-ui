/**
 * Formal TLA-ts model of `OutputWindow` terminal backpressure & ACK hysteresis
 * (`apps/host/terminal/output-window.ts`).
 *
 * Imports and exhaustively drives the production `OutputWindow` class directly using its
 * deterministic `id` constructor parameter (zero crypto dependency, zero duplicated logic).
 *
 * Verifies:
 * - `monotonicAckAndPendingNonNegative`: `acknowledged` is monotonic and `0 <= pending <= sent`.
 * - `blockedHysteresis`: crossing `OUTPUT_HIGH_BYTES` sets `blocked = true`; draining past
 *   `OUTPUT_LOW_BYTES` clears `blocked`, while remaining `> OUTPUT_LOW_BYTES` keeps `blocked`.
 * - `hardWatermarkAlwaysStops`: `buffered >= OUTPUT_HARD_BYTES` always yields `"stop"`.
 * - `invalidAckRejected`: wrong stream id, `offset > sent`, or negative offset returns `false`
 *   without mutating `acknowledged` or `blocked` (checked from every reachable state).
 * - `verdictBoundsHonored`: `joinUntil` grace yields `"flow"`, unblocked + low-buffered yields
 *   `"flow"`, and stall/pause/alone timeout constants remain ordered.
 *
 * Bounds: up to 2 writes (128 KiB / 256 KiB), 1 ACK progress step (`aboveLow`/`toLow`/`full`) +
 * stateless invalid ACK probe, 1 join grace, 1 pre-clock probe + 1 clock advance (2.5s / 10s / 60s)
 * + 1 post-clock probe.
 *
 * Traceability: `apps/host/terminal/output-window.ts`
 */
import {
  OUTPUT_HARD_BYTES,
  OUTPUT_HIGH_BYTES,
  OUTPUT_LOW_BYTES,
  OUTPUT_PAUSE_ALONE_MAX_MS,
  OUTPUT_PAUSE_MAX_MS,
  OUTPUT_STALL_MS,
  OutputWindow,
} from "../apps/host/terminal/output-window.ts";

const STREAM_ID = "win-1";
const win = new OutputWindow(undefined, STREAM_ID);

let nowMs = 1_000;
let prevAck = 0;
let writes = 0;
let acks = 0;
let joined = false;
let timeSteps = 0;
let probes = 0;
let violationMsg: string | null = null;

export const writeChunk = (size: 131072 | 262144): void => {
  if (writes >= 2 || probes > 0) return;
  writes += 1;
  const beforeSent = win.sent;
  const after = win.write(size, 64);
  if (after !== beforeSent + size) violationMsg = "write() return value mismatch";
  if (win.pending >= OUTPUT_HIGH_BYTES && !win.blocked) {
    violationMsg = "write() crossed OUTPUT_HIGH_BYTES without setting blocked=true";
  }
};

export const joinReplay = (): void => {
  if (joined || probes > 0) return;
  joined = true;
  win.join("hello-replay", 0, nowMs, 0);
};

export const ackProgress = (mode: "aboveLow" | "toLow" | "full" | "invalid"): void => {
  const beforeAck = win.acknowledged;
  const beforeBlocked = win.blocked;
  if (mode === "invalid") {
    // Purely checks rejection without mutating state when OutputWindow honors its contract
    const badId = win.acknowledge("wrong-id", win.sent);
    const pastSent = win.acknowledge(STREAM_ID, win.sent + 1);
    const neg = win.acknowledge(STREAM_ID, -1);
    if (badId || pastSent || neg || win.acknowledged !== beforeAck || win.blocked !== beforeBlocked) {
      violationMsg = "acknowledge() accepted invalid stream id or out-of-bounds offset";
    }
    return;
  }
  if (acks >= 1 || win.pending === 0) return;
  let target: number;
  if (mode === "full") {
    target = win.sent;
  } else if (mode === "toLow") {
    if (win.pending <= OUTPUT_LOW_BYTES) return;
    target = win.sent - OUTPUT_LOW_BYTES;
  } else {
    if (win.pending <= OUTPUT_LOW_BYTES + 1024) return;
    target = win.sent - (OUTPUT_LOW_BYTES + 1024);
  }
  if (target <= win.acknowledged) return;
  acks += 1;
  const ok = win.acknowledge(STREAM_ID, target);
  if (!ok) violationMsg = "acknowledge() rejected valid offset";
  if (win.acknowledged < prevAck) violationMsg = "acknowledged moved backwards";
  prevAck = win.acknowledged;
  if (win.pending <= OUTPUT_LOW_BYTES && win.blocked) {
    violationMsg = "acknowledge() drained <= OUTPUT_LOW_BYTES without clearing blocked";
  }
  if (beforeBlocked && win.pending > OUTPUT_LOW_BYTES && !win.blocked) {
    violationMsg = "acknowledge() cleared blocked while pending remained > OUTPUT_LOW_BYTES";
  }
};

export const advanceClock = (delta: 2500 | 10000 | 60000): void => {
  if (timeSteps >= 1 || probes !== 1) return;
  timeSteps += 1;
  nowMs += delta;
};

export const probeVerdict = (buffered: 0 | 262144 | 1048576, alone: boolean): void => {
  // Allow one initial probe (setting stalledSince/pausingSince) and one post-clock-advance probe
  if (probes >= 2) return;
  if (probes === 1 && timeSteps === 0) return;
  probes += 1;
  const joinActive = win.joinUntil !== undefined && nowMs < win.joinUntil;
  const verdict = win.check(buffered, nowMs, 0, alone);
  if (buffered >= OUTPUT_HARD_BYTES && verdict !== "stop") {
    violationMsg = `check(HARD) returned ${verdict} instead of stop`;
  }
  if (buffered < OUTPUT_HARD_BYTES && !win.blocked && (buffered < OUTPUT_HIGH_BYTES || win.pending <= OUTPUT_LOW_BYTES) && verdict !== "flow") {
    violationMsg = `check(unblocked, low buffered/pending) returned ${verdict} instead of flow`;
  }
  if (buffered < OUTPUT_HARD_BYTES && joinActive && verdict !== "flow") {
    violationMsg = `check(within joinUntil grace) returned ${verdict} instead of flow`;
  }
  if (OUTPUT_PAUSE_ALONE_MAX_MS < OUTPUT_PAUSE_MAX_MS || OUTPUT_PAUSE_MAX_MS < OUTPUT_STALL_MS) {
    violationMsg = "Invalid constant ordering";
  }
};

export const monotonicAckAndPendingNonNegative = (): boolean =>
  win.acknowledged >= prevAck && win.acknowledged <= win.sent && win.pending === win.sent - win.acknowledged && win.pending >= 0;

export const noVerdictOrHysteresisViolation = (): boolean => violationMsg === null;

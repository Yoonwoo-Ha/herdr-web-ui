import { PC_RECHECK_MS } from "./pcHub.ts";
import type { PcFinding } from "./pcStatus.ts";

export const CHECK_PCS = 8;
export const CHECK_AT_ONCE = 2;
const KEY = "ovis-pc-check-opened";
const CURSOR = "ovis-pc-check-cursor";
const storage = () => globalThis.window?.localStorage ?? globalThis.localStorage;

function storedRows(text: string | null): unknown[] {
  try {
    const rows: unknown = JSON.parse(text ?? "[]");
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}

/** Only pacing metadata, never evidence that a PC answered. Storage that cannot be read throws (no automatic check);
 * a value that does not parse, a malformed row, or a row dated after now (the clock was set back) counts as no start,
 * and the next charge rewrites the value without it. */
export function recentStarts(): [string, number][] {
  const now = Date.now();
  return storedRows(storage().getItem(KEY)).flatMap((row): [string, number][] =>
    Array.isArray(row) && typeof row[0] === "string" && typeof row[1] === "number" && row[1] > now - PC_RECHECK_MS && row[1] <= now
      ? [[row[0], row[1]]] : []);
}

export function sweepCursor(): number {
  const value = Number(storage().getItem(CURSOR));
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function advanceCursor(): void { storage().setItem(CURSOR, String(sweepCursor() + 1)); }

let waitingSlot = 0;

interface Start {
  readonly id: string;
  readonly rotate: boolean;
  /** A launch or a changed route needs a fresh result even if this PC was checked recently. Still charge it. */
  readonly allowRecent: boolean;
  readonly live: () => boolean;
  readonly signal: AbortSignal;
  readonly direct?: () => Promise<PcFinding | undefined>;
  readonly relay: (dial: <T>(open: () => T) => T) => Promise<PcFinding>;
}

/** The slot lives exactly as long as this PC's check. A separate short lock serializes the read/charge/start across
 * both slots and all tabs. Neither a hidden drawer nor a pending directory read owns a slot. Navigation releases it.
 * Without shared storage or locks, skip the automatic check; the person's explicit Check again is unaffected.
 * Sweeps and automatic saved-PC launches share the budget. An explicit Check again can still run.
 * It assumes a write under the lock is what the next holder reads; Chromium spreads localStorage between renderer
 * processes within milliseconds, so two processes racing in that window could each charge once more. */
export async function budgetedProbe(start: Start): Promise<PcFinding | undefined> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return undefined;
  const run = async () => {
    if (start.signal.aborted || !start.live()) return;
    const direct = start.direct ? await start.direct() : undefined;
    if (direct) {
      if (start.rotate) await locks.request(KEY, advanceCursor);
      return direct;
    }
    const left = Promise.withResolvers<undefined>();
    const cancel = () => left.resolve(undefined);
    start.signal.addEventListener("abort", cancel);
    try {
      const running = await locks.request(KEY, async () => {
        if (start.signal.aborted || !start.live()) return;
        const starts = recentStarts();
        if (starts.length >= CHECK_PCS || (!start.allowRecent && starts.some(([id]) => id === start.id))) return;
        const opened = Promise.withResolvers<void>();
        const unrecorded = Promise.withResolvers<void>();
        let charged = false;
        let recorded = true;
        const dial = <T>(open: () => T): T => {
          start.signal.throwIfAborted();
          if (charged) return open(); // a regional fallback is still the same PC check
          // A start this browser cannot record is a start the other tabs cannot see: open nothing, now or by a fallback.
          if (!recorded) throw new Error("PC check start not recorded");
          try { storage().setItem(KEY, JSON.stringify([...starts, [start.id, Date.now()]])); }
          catch (error) { recorded = false; unrecorded.resolve(); throw error; }
          let socket: T;
          try { socket = open(); }
          catch (error) { storage().setItem(KEY, JSON.stringify(starts)); throw error; }
          charged = true;
          opened.resolve();
          if (start.rotate) advanceCursor();
          return socket;
        };
        const answer = start.relay(dial);
        // Keep accounting exclusive until the first socket, not until its handshake completes. No socket, no debit.
        await Promise.race([opened.promise, answer, left.promise, unrecorded.promise]);
        // the answer of a check that could not be recorded is the storage's failure, not the PC's: skip it
        return recorded ? { answer } : undefined;
      });
      return running && await Promise.race([running.answer, left.promise]);
    } finally { start.signal.removeEventListener("abort", cancel); }
  };
  for (let slot = 0; slot < CHECK_AT_ONCE; slot++) {
    const result = await locks.request(`${KEY}:${slot}`, { ifAvailable: true }, lock => lock ? run() : false as const);
    if (result !== false) return result;
  }
  // Both slots were busy. A page still in sight uses what remains as soon as a slot opens, not a minute later.
  return locks.request(`${KEY}:${waitingSlot++ % CHECK_AT_ONCE}`, { signal: start.signal }, run);
}

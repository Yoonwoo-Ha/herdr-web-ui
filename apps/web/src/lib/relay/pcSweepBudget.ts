import { PC_RECHECK_MS } from "../../../../../next/bridge/lib/relay/pcHub.ts";
import type { PcFinding } from "../../../../../next/bridge/lib/relay/pcStatus.ts";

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

const slots = Array.from({ length: CHECK_AT_ONCE }, (_, i) => `${KEY}:${i}`);
let waitingSlot = 0;

/** A press queues for both seats and takes the first grant. Automatic waiters only ask to be woken:
 * they must try a non-blocking grant again, so they cannot take a seat ahead of a waiting press. */
export async function inCheckSlot(pressed: boolean, signal: AbortSignal, run: (shared: boolean) => Promise<void>): Promise<void> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return run(false);
  let entered = false;
  const enter = () => { entered = true; return run(true); };
  try {
    if (pressed) {
      const claimed = new AbortController();
      const waiting = AbortSignal.any([signal, claimed.signal]);
      await Promise.any(slots.map(name => locks.request(name, { signal: waiting }, () => {
        waiting.throwIfAborted();
        claimed.abort(); // release the other reservation, never a running check
        return enter();
      })));
      return;
    }
    while (!signal.aborted) {
      for (const name of slots) {
        if (await locks.request(name, { ifAvailable: true }, async lock => {
          if (!lock) return false;
          if (!signal.aborted) await enter();
          return true;
        })) return;
      }
      await locks.request(slots[waitingSlot++ % slots.length]!, { signal }, () => {});
    }
  } catch (error) {
    if (entered) throw error;
    if (!signal.aborted) await run(false); // locks denied: skip automatic checks, not the person's
  }
}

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
export async function budgetedProbe(start: Start): Promise<PcFinding | { readonly retry: Promise<void> } | undefined> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return undefined;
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
    const charge = async () => {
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
    };
    // A relay check waiting for accounting hasn't started. Give its seat back and wake its worker
    // when accounting is available. A direct attempt, on the other hand, already started.
    const running = await locks.request(KEY, start.direct ? { signal: start.signal } : { ifAvailable: true }, async lock => lock ? await charge()
      : { retry: locks.request(KEY, { signal: start.signal }, () => {}).catch(() => {}) });
    if (running && "retry" in running) return running;
    return running && await Promise.race([running.answer, left.promise]);
  } finally { start.signal.removeEventListener("abort", cancel); }
}

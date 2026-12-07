import { useSyncExternalStore } from "react";

/**
 * Whether the PC the hosted app opened on this page is inside its 24 hours in the account (new_until), as the relay shell
 * read it when it opened the app (shell.tsx enterApp). Security-triage C3, pin 1 (#16): while it is, nothing of that PC is
 * selected or opened without a tap on that exact session. `"unknown"` until the account's PCs are read, which holds the
 * same way (fails closed); null everywhere else, a PC's own window included.
 *
 * Only the account service ends a window: it stops sending `new_until` once its own clock passes it. This device's clock
 * never releases a hold (it may run fast or slow); `until` only says when to ask the account again.
 */
export type PcNewness = { readonly until: number } | "unknown" | null;

/** The soonest a held PC asks the account again, so a clock already past `until` asks once a minute, not in a loop. */
export const NEWNESS_RECHECK_MS = 60_000;
/** The directory only issues a 24-hour window: a timer never longer than that. */
const NEWNESS_RECHECK_MAX_MS = 86_400_000;

let current: PcNewness = null;
let recheckTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

/**
 * `recheck`: asks the account's PCs again (and sets the newness they say); called once when a known window ends on this
 * device's clock, never sooner than NEWNESS_RECHECK_MS, or NEWNESS_RECHECK_MS on while it is not known yet. Each call
 * replaces the one before; null (nothing held, or the app gone) asks nothing.
 */
export function setPcNewness(next: PcNewness, recheck?: () => void): void {
  clearTimeout(recheckTimer);
  recheckTimer = undefined;
  if (recheck !== undefined && next !== null) {
    const left = next === "unknown" ? NEWNESS_RECHECK_MS : next.until - Date.now();
    recheckTimer = setTimeout(recheck, Number.isFinite(left) ? Math.min(Math.max(left, NEWNESS_RECHECK_MS), NEWNESS_RECHECK_MAX_MS) : NEWNESS_RECHECK_MAX_MS);
  }
  if (next === current || (next !== null && current !== null && next !== "unknown" && current !== "unknown" && next.until === current.until)) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

/** Held now: new in the account as it last said, or not known yet. */
export function pcHeld(): boolean {
  return current !== null;
}

/** As pcHeld, and drawn again when the shell learns more. */
export function usePcNewness(): { readonly held: boolean } {
  const known = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => current);
  return { held: known !== null };
}

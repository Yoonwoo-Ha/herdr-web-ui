/** Device-plane decisions only. No key, clock, timer, session or roster belongs to the hub. */
import { AccountOpenUnsupportedError } from "../../../shared/relay-channel.ts";
import type { Machine } from "../../../shared/machines.ts";
import { keyRefused } from "../../../shared/relay-mux.ts";
export { keyRefused } from "../../../shared/relay-mux.ts";
import type { MyPc } from "../account/myPcs.ts";
import { pcOpenability, type AccountTarget, type PcOpenHere } from "./pcOpenability.ts";
import type { RelayFailure } from "./shellState.ts";

export const PC_RECHECK_MS = 60_000;
/** A directory read may qualify another credential, but must never hold an open indefinitely. */
export const ACCOUNT_READ_WAIT_MS = 8_000;
export const PAGE_SLOTS = 3;
export const PAGE_RETRIES = [2_000, 6_000] as const;
export const WINDOW_RETRY_MS = 10_000;
/**
 * How long an open PC has to bring a good roster (rosterUsable) before it has failed as `pc-unresponsive`, on either
 * adapter: the page waits one more of it on each of its tries (otherPcs), the window once, and only Check again opens
 * it anew.
 */
export const NO_ROSTER_MS = 10_000;

export function probeInSight(shown: boolean, hidden: boolean): boolean {
  return shown && !hidden;
}

/** The page supplies its cross-tab stamp; the desktop supplies this target's last probe. A forced check bypasses both. */
export function pcProbeWait(now: number, last: number): number {
  return PC_RECHECK_MS - (now - last);
}

type Identified = { readonly server_id: string };
/**
 * One row per PC for the lists (display and launch): a saved row wins over the account's, since its PC's own page opens
 * it. Opening goes the other way (change 8): the account key first, the finished pairing as the fallback
 * (otherPcsShell, the PC's own page in shell.tsx).
 */
export function pcOpenOrder<S extends Identified, A extends Identified>(saved: readonly S[], account: readonly A[]): (S | A)[] {
  const seen = new Set<string>();
  return [...saved, ...account].filter(({ server_id }) => {
    if (seen.has(server_id)) return false;
    seen.add(server_id);
    return true;
  });
}

/**
 * change 8: whether a finished pairing here takes over an open the account key made first, once: the PC turned the account
 * key down (an old PC without the account's way, or a refusal at sign-in), so it opens the way it opened before. A PC
 * that could not be reached, or a session that failed, is not that: the account key's own retry goes on.
 */
export function pairingTakesOver(error: unknown): boolean {
  return error instanceof AccountOpenUnsupportedError || keyRefused(error);
}

export function accountOpenablePcs(pcs: readonly MyPc[], here: Omit<PcOpenHere, "keyed"> & { readonly account: string }): AccountTarget[] {
  return pcs.flatMap((pc) => {
    const way = pcOpenability(pc, { ...here, keyed: true });
    return way.open ? [way.target] : [];
  });
}

type Demand<T> =
  | { readonly adapter: "page"; readonly active: T | null; readonly unfolded: readonly T[] }
  | { readonly adapter: "desktop"; readonly directory: readonly T[] };

/** Page-held slots are scarce. The window offers every eligible PC in directory order; the server owns those sessions. */
export function pcOpenSlots<T>(demand: Demand<T>, eligible: (pc: T) => boolean): Set<T> {
  const page = demand.adapter === "page";
  const order = page ? [...(demand.active === null ? [] : [demand.active]), ...[...demand.unfolded].reverse()] : demand.directory;
  const slots = new Set<T>();
  for (const pc of order) {
    if (eligible(pc)) slots.add(pc);
    if (page && slots.size === PAGE_SLOTS) break;
  }
  return slots;
}

/**
 * Whether a PC's roster lets it be shown as a tree: its own entry (`local`) is connected. A PC whose herdr is away or hung
 * still sends its roster, its own entry carrying the error: that is no roster, and it fails at the roster deadline as one
 * that sends none (no-roster deadline: otherPcs NO_ROSTER_MS, the window's in windowPcTunnels).
 */
export function rosterUsable(self: Pick<Machine, "state"> | null | undefined): boolean {
  return self?.state === "connected";
}

/** A page PC that exhausted its roster/admission deadlines answers probes all the same; only a press re-offers it.
 * A window open deadline is not a roster deadline: a newer answered check may get past the PC's join hold. */
export function reofferOnEvidence(adapter: "page" | "desktop", reason: RelayFailure | undefined, newer: boolean): boolean {
  return newer && (adapter === "desktop" || reason !== "pc-unresponsive");
}

/**
 * A window's "already listed" is a roster fact, not a relay refusal. An ordinary failure needs a new answered check; one
 * that opened and brought no good roster in time (`roster`) answers its checks all the same, so only Check again.
 */
export type WindowOffer =
  | { readonly state: "pending" }
  | { readonly state: "opened" }
  | { readonly state: "failed"; readonly answered: number; readonly reason: RelayFailure | undefined; readonly roster?: true }
  | { readonly state: "refused"; readonly roster: string };

export function windowCanOffer(last: WindowOffer | undefined, facts: { readonly answered: number; readonly roster: string; readonly reached: boolean }): boolean {
  if (!facts.reached) return false;
  switch (last?.state) {
    case undefined: return true;
    case "opened": case "pending": return false;
    case "failed": return last.roster !== true && reofferOnEvidence("desktop", last.reason, facts.answered > last.answered);
    case "refused": return facts.roster !== last.roster;
  }
}

/** After a page failure retry the open; after a window failure retry the probe (the PC may enforce its join hold). */
export function pcRetryDelay(adapter: "desktop", previous: number): number;
export function pcRetryDelay(adapter: "page", previous: number): number | undefined;
export function pcRetryDelay(adapter: "page" | "desktop", previous: number): number | undefined {
  return adapter === "page" ? PAGE_RETRIES[previous] : Math.min(PC_RECHECK_MS, WINDOW_RETRY_MS * 2 ** previous);
}

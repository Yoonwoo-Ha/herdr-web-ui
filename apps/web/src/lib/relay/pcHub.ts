/** Device-plane decisions only. No key, clock, timer, session or roster belongs to the hub. */
import { AccountOpenUnsupportedError } from "../../../../../packages/mux/relay-channel.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { keyRefused } from "../../../../../packages/mux/relay-mux.ts";
export { keyRefused } from "../../../../../packages/mux/relay-mux.ts";
import type { MyPc } from "../account/myPcs.ts";
import { pcOpenability, type AccountTarget } from "./pcOpenability.ts";
import type { RelayFailure } from "./shellState.ts";

export const PC_RECHECK_MS = 60_000;
/** A directory read may qualify another credential, but must never hold an open indefinitely. */
export const ACCOUNT_READ_WAIT_MS = 8_000;
export const PAGE_SLOTS = 3;
export const PAGE_RETRIES = [2_000, 6_000] as const;
export { NO_ROSTER_MS } from "../../../../../packages/protocol/ssh-failure.ts";

export function probeInSight(shown: boolean, hidden: boolean): boolean {
  return shown && !hidden;
}

/** The page supplies its cross-tab stamp. A forced check bypasses it. */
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

export function accountOpenablePcs(pcs: readonly MyPc[]): AccountTarget[] {
  return pcs.flatMap((pc) => {
    const way = pcOpenability(pc, { keyed: true });
    return way.open ? [way.target] : [];
  });
}

type Demand<T> = { readonly adapter: "page"; readonly active: T | null; readonly unfolded: readonly T[] };

/** Page-held slots are scarce: active PC first, then most recently unfolded up to PAGE_SLOTS. */
export function pcOpenSlots<T>(demand: Demand<T>, eligible: (pc: T) => boolean): Set<T> {
  const order = [...(demand.active === null ? [] : [demand.active]), ...[...demand.unfolded].reverse()];
  const slots = new Set<T>();
  for (const pc of order) {
    if (eligible(pc)) slots.add(pc);
    if (slots.size === PAGE_SLOTS) break;
  }
  return slots;
}

/**
 * Whether a PC's roster lets it be shown as a tree: its own entry (`local`) is connected. A PC whose herdr is away or hung
 * still sends its roster, its own entry carrying the error: that is no roster, and it fails at the roster deadline as one
 * that sends none (no-roster deadline: otherPcs NO_ROSTER_MS).
 */
export function rosterUsable(self: Pick<Machine, "state"> | null | undefined): boolean {
  return self?.state === "connected";
}

/** A page PC that exhausted its roster/admission deadlines answers probes all the same; only a press re-offers it. */
export function reofferOnEvidence(reason: RelayFailure | undefined, newer: boolean): boolean {
  return newer && reason !== "pc-unresponsive";
}

/** After a page failure retry the open with bounded backoff. */
export function pcRetryDelay(previous: number): number | undefined {
  return PAGE_RETRIES[previous];
}

/** Device-plane decisions only. No key, clock, timer, session or roster belongs to the hub. */
import type { MyPc } from "../account/myPcs.ts";
import { pcOpenability, type AccountTarget, type PcOpenHere } from "./pcOpenability.ts";
import type { RelayFailure } from "./shellState.ts";

export const PC_RECHECK_MS = 60_000;
export const PAGE_SLOTS = 3;
export const PAGE_RETRIES = [2_000, 6_000] as const;
export const WINDOW_RETRY_MS = 10_000;

export function probeInSight(shown: boolean, hidden: boolean): boolean {
  return shown && !hidden;
}

/** The page supplies its cross-tab stamp; the desktop supplies this target's last probe. A forced check bypasses both. */
export function pcProbeWait(now: number, last: number): number {
  return PC_RECHECK_MS - (now - last);
}

type Identified = { readonly server_id: string };
/** Only eligible routes enter an open decision. A saved row also wins in display lists containing links. */
export function pcOpenOrder<S extends Identified, A extends Identified>(saved: readonly S[], account: readonly A[]): (S | A)[] {
  const seen = new Set<string>();
  return [...saved, ...account].filter(({ server_id }) => {
    if (seen.has(server_id)) return false;
    seen.add(server_id);
    return true;
  });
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

/** A page PC that exhausted its roster/admission deadlines answers probes all the same; only a press re-offers it.
 * A window open deadline is not a roster deadline: a newer answered check may get past the PC's join hold. */
export function reofferOnEvidence(adapter: "page" | "desktop", reason: RelayFailure | undefined, newer: boolean): boolean {
  return newer && (adapter === "desktop" || reason !== "pc-unresponsive");
}

/** A window's "already listed" is a roster fact, not a relay refusal. An ordinary failure needs a new answered check. */
export type WindowOffer =
  | { readonly state: "pending" }
  | { readonly state: "opened" }
  | { readonly state: "failed"; readonly answered: number; readonly reason: RelayFailure | undefined }
  | { readonly state: "refused"; readonly roster: string };

export function windowCanOffer(last: WindowOffer | undefined, facts: { readonly answered: number; readonly roster: string; readonly reached: boolean }): boolean {
  if (!facts.reached) return false;
  switch (last?.state) {
    case undefined: return true;
    case "opened": case "pending": return false;
    case "failed": return reofferOnEvidence("desktop", last.reason, facts.answered > last.answered);
    case "refused": return facts.roster !== last.roster;
  }
}

/** After a page failure retry the open; after a window failure retry the probe (the PC may enforce its join hold). */
export function pcRetryDelay(adapter: "desktop", previous: number): number;
export function pcRetryDelay(adapter: "page", previous: number): number | undefined;
export function pcRetryDelay(adapter: "page" | "desktop", previous: number): number | undefined {
  return adapter === "page" ? PAGE_RETRIES[previous] : Math.min(PC_RECHECK_MS, WINDOW_RETRY_MS * 2 ** previous);
}

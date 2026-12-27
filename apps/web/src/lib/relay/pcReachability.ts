/**
 * Whether a PC can be reached from this device, as every list of PCs says it: one word over two facts, what this device's
 * own check last found of the PC and whether the account has not heard from it lately. Display only: what opens a PC is
 * decided by accountOpenablePcs and openablePcs (pcPick.ts), never by this.
 */
import type { DeviceRoute } from "../../../../../packages/protocol/access.ts";
import type { PcFinding, PcStatus } from "../../../../../next/bridge/lib/relay/pcStatus.ts";

export type PcReach =
  | { readonly kind: "on"; readonly route: DeviceRoute }
  /** `pc`: a check found the relay with nobody there for it; `account`: no check found the PC, and the account has not heard from it lately */
  | { readonly kind: "off"; readonly reason: "pc" | "account" }
  /** `unchecked`: no check has finished; `relay` and `refused`: this device's own way failed, which says nothing of the PC */
  | { readonly kind: "unknown"; readonly reason: "unchecked" | "relay" | "refused" };

export interface PcReachFacts {
  /** this device's check of the PC: its finding, or the one under way with the finding it keeps showing meanwhile */
  readonly probe: PcStatus | undefined;
  /** the account has not heard from the PC lately (myPcs `offline`, the PC's 15 minutes without a mailbox pull) */
  readonly accountOff: boolean;
}

export interface PcReachability {
  readonly reach: PcReach;
  /** a check of the PC is under way */
  readonly checking: boolean;
}

const OFF_BY_ACCOUNT: PcReach = { kind: "off", reason: "account" };

/** A finding of the PC itself outweighs the account's word; a check that found nothing of it leaves the account's word. */
function reachOf(found: PcFinding | undefined, accountOff: boolean): PcReach {
  if (found === undefined) return accountOff ? OFF_BY_ACCOUNT : { kind: "unknown", reason: "unchecked" };
  switch (found.kind) {
    case "answered": return { kind: "on", route: found.route };
    case "offline":
      switch (found.reason) {
        case "pc": return { kind: "off", reason: "pc" };
        case "relay":
        case "refused": return accountOff ? OFF_BY_ACCOUNT : { kind: "unknown", reason: found.reason };
        default: return found.reason satisfies never;
      }
    default: return found satisfies never;
  }
}

export function pcReachability({ probe, accountOff }: PcReachFacts): PcReachability {
  const checking = probe?.kind === "checking";
  return { reach: reachOf(probe?.kind === "checking" ? probe.previous : probe, accountOff), checking };
}

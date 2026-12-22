import type { Translate } from "../lib/i18n.ts";
import { lastSeen } from "../lib/lastSeen.ts";
import { pcWayWord, type PcWay } from "../lib/pcWay.ts";
import { pcRow, type PcRow, type PcRowWord } from "../lib/relay/pcRow.ts";
import type { Unreached } from "../lib/transport.ts";

export function pcWordText(word: PcRowWord | "in-use", t: Translate): string {
  switch (word) {
    case "on": return t("On|pc state");
    case "disconnected": return t("Disconnected");
    case "off": return t("Off|pc state");
    case "seen": return t("Seen recently|pc state");
    case "checking": return t("Checking…");
    case "unknown": return t("Unknown|pc state");
    case "update": return t("Update needed|pc state");
    case "removed": return t("Removed|pc state");
    case "connecting": return t("Connecting…");
    case "reconnecting": return t("Reconnecting…");
    case "failed": return t("Could not reach this machine");
    case "pairing-refused": return t("Pairing refused");
    case "approval": return t("Waiting for your approval|pc state");
    case "in-use": return t("In use now|pc state");
  }
}

/**
 * A route of this host's to a PC, where it says other than the PC (PcRow `route`): its way, then its own word, which for
 * a route that failed says only that it could not connect (the PC itself may well be on).
 */
export function pcRouteText(route: PcRowWord | undefined, way: PcWay | null, t: Translate): string | null {
  if (route === undefined || way === null) return null;
  const named = pcWayWord(way, t);
  return route === "failed" ? t("{way}: could not connect", { way: named }) : t("{way}: {state}", { way: named, state: pcWordText(route, t) });
}

/** Why a Removed row is removed, where that is known beyond the word: one sentence on every surface that gives a reason. */
export function pcRemovalReason(row: Pick<PcRow, "removedBy">, t: Translate): string | null {
  return row.removedBy === "account" ? t("This device was removed from your account. Sign in again to connect to your other PCs.") : null;
}

function checkedAt(at: number | undefined, t: Translate, now?: number): string | null {
  return at === undefined ? null : t("Checked {when}.", { when: lastSeen(new Date(at).toISOString(), now) });
}

/** Tell only what was observed: why the row is off or unknown, and when this device checked. */
export function outOfReachReason(row: Pick<PcRow, "reach" | "checkedAt">, seen: string | null, t: Translate, now?: number): string | null {
  const { reach } = row;
  const checked = checkedAt(row.checkedAt, t, now);
  const said = (...parts: (string | null)[]) => parts.filter((part) => part !== null).join(" ") || null;
  switch (reach.kind) {
    case "off": return said(reach.reason === "pc" ? t("The relay answered, but the PC did not.") : null, checked,
      seen === null ? null : t("Last seen {when}.", { when: lastSeen(seen, now) }));
    case "unknown": {
      const reason = reach.reason;
      switch (reason) {
        case "unchecked": return checked;
        case "refused": return said(t("The relay turned this device away. Wait a minute, then check again."), checked);
        case "relay": return said(t("This device could not reach the relay. Check this device's network."), checked);
        default: return reason satisfies never;
      }
    }
    case "on": return null;
    default: return reach satisfies never;
  }
}

/** An established carrier's reconnect is a transport observation, not a directory or sweep finding. */
export function carrierLostWords(found: Unreached | undefined, at: number, t: Translate, now?: number): { word: string; reason: string | null } {
  if (found === "places") return { word: t("Open in too many windows"), reason: null };
  const reach = found === "pc" ? { kind: "off", reason: "pc" } as const : { kind: "unknown", reason: found ?? "unchecked" } as const;
  return { word: pcWordText(pcRow({ failure: found === "pc" ? "pc-offline" : "relay-unreachable" }).word, t), reason: outOfReachReason({ reach, checkedAt: at }, null, t, now) };
}

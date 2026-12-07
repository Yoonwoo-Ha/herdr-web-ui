import type { Translate } from "../lib/i18n.ts";
import { lastSeen } from "../lib/lastSeen.ts";
import type { PcRow } from "../lib/relay/pcRow.ts";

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
export function carrierLostWords(found: "pc" | "relay" | undefined, at: number, t: Translate, now?: number): { word: string; reason: string | null } {
  const reach = found === "pc" ? { kind: "off", reason: "pc" } as const : { kind: "unknown", reason: found ?? "unchecked" } as const;
  return { word: found === "pc" ? t("The PC is not answering") : t("Could not reach this machine"), reason: outOfReachReason({ reach, checkedAt: at }, null, t, now) };
}

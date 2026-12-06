import type { Machine } from "../../shared/machines.ts";
import { useT, type Translate } from "./i18n.ts";

export type PcWay = "relay" | "tailscale" | "lan" | "ssh" | "address";

/**
 * A relay PC's way is the route it is on now (straight on Tailscale or its own network, or through the relay);
 * another PC's is how it was added. None for this PC and a herdr-core machine, which herdr-core reaches.
 */
export function pcWay(machine: Pick<Machine, "kind" | "route" | "direct_via">): PcWay | null {
  switch (machine.kind) {
    // an older server says only "direct": which network carries it is not known, so no word is said for it
    case "relay": return machine.route !== "direct" ? "relay" : machine.direct_via ?? null;
    case "ssh": return "ssh";
    case "address": return "address";
    case "local":
    case "hc": return null;
  }
}

/** The short word a PC's row says its way with: Relay, Tailscale, Same Wi-Fi, SSH or Address. */
export function pcWayWord(way: PcWay, t: Translate): string {
  return way === "relay" ? t("Relay") : way === "tailscale" ? "Tailscale" : way === "lan" ? t("Same Wi-Fi") : way === "ssh" ? "SSH" : t("Address");
}

export function usePcWayWord(): (way: PcWay) => string {
  const t = useT();
  return (way) => pcWayWord(way, t);
}

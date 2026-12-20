export const GLOBAL_RELAY = "wss://relay.ovis.sh";

export const SEOUL_RELAY = "wss://relay-ap.ovis.sh";

export const REGIONAL_RELAYS: readonly string[] = [SEOUL_RELAY];

/** Ovis-owned fallback relays for `relay`: global <-> regional, never trading a self-hosted relay for Ovis's. */
export function relayFallbacks(relay: string, regional: readonly string[] = REGIONAL_RELAYS): readonly string[] {
  if (relay === GLOBAL_RELAY) return [...regional];
  if (regional.includes(relay)) return [GLOBAL_RELAY, ...regional.filter((candidate) => candidate !== relay)];
  return [];
}

export const GLOBAL_APP = "https://app.ovis.sh";

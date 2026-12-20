import { expect, it } from "bun:test";
import { GLOBAL_APP, GLOBAL_RELAY, REGIONAL_RELAYS, relayFallbacks, SEOUL_RELAY } from "./relay-regions.ts";

it("discovers Ovis-owned relays in both directions and leaves self-hosted relays alone", () => {
  expect(GLOBAL_APP).toBe("https://app.ovis.sh");
  expect(REGIONAL_RELAYS).toEqual([SEOUL_RELAY]);
  expect(relayFallbacks(SEOUL_RELAY)).toEqual([GLOBAL_RELAY]);
  expect(relayFallbacks(GLOBAL_RELAY)).toEqual([SEOUL_RELAY]);
  expect(relayFallbacks(SEOUL_RELAY, [SEOUL_RELAY, "wss://relay-eu.ovis.sh"])).toEqual([GLOBAL_RELAY, "wss://relay-eu.ovis.sh"]);
  expect(relayFallbacks(GLOBAL_RELAY, [SEOUL_RELAY, "wss://relay-eu.ovis.sh"])).toEqual([SEOUL_RELAY, "wss://relay-eu.ovis.sh"]);
  expect(relayFallbacks("wss://relay.example")).toEqual([]);
});

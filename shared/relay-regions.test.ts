import { expect, it } from "bun:test";
import { GLOBAL_APP, GLOBAL_RELAY, hintedRelays, regionalAppReady, regionalAppUrl, relayCandidates, SEOUL_RELAY } from "./relay-regions.ts";

const ID = "0123456789abcdef".repeat(2);
const link = (offer: unknown) => `#offer=${btoa(JSON.stringify(offer)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
const at = (hash: string, origin = "https://app.ovis.sh", pathname = `/s/${ID}/`) => ({ origin, pathname, hash });
const pairing = { v: 1, server_id: ID, server_public_key: "k", relay: "wss://relay-ap.ovis.sh", code: "123456" };

it("opens a pairing link for a regional relay on the app's copy beside it, the fragment kept", () => {
  const hash = link(pairing);
  expect(regionalAppUrl(at(hash), false)).toBe(`https://app-ap.ovis.sh/s/${ID}/${hash}`);
});

it("leaves every other page where it is", () => {
  for (const [location, native] of [
    [at(link(pairing)), true],
    [at(link({ ...pairing, relay: "wss://relay.ovis.sh" })), false],
    [at(link({ ...pairing, code: undefined })), false],
    [at(link(pairing), "https://app-ap.ovis.sh"), false],
    [at(link(pairing), "https://pc.example.ts.net"), false],
    [at(link(pairing), "https://app.ovis.sh", "/"), false],
    [at(""), false],
    [at("#offer=not*base64"), false],
    [at(link([1])), false],
  ] as const) expect([location, regionalAppUrl(location, native)]).toEqual([location, null]);
});

it("races only Ovis's relays a PC can be on, the first one asked for first", () => {
  // no relay named yet: a regional relay with the global one it falls back to, the global one alone
  expect(relayCandidates([SEOUL_RELAY], undefined)).toEqual([SEOUL_RELAY, GLOBAL_RELAY]);
  expect(relayCandidates([GLOBAL_RELAY], undefined)).toEqual([GLOBAL_RELAY]);
  expect(relayCandidates([GLOBAL_RELAY, SEOUL_RELAY], undefined)).toEqual([GLOBAL_RELAY, SEOUL_RELAY]);
  // the relays the PC named, Ovis's own only
  expect(relayCandidates([GLOBAL_RELAY], [SEOUL_RELAY, GLOBAL_RELAY])).toEqual([GLOBAL_RELAY, SEOUL_RELAY]);
  expect(relayCandidates([GLOBAL_RELAY], ["wss://relay.attacker.example", GLOBAL_RELAY])).toEqual([GLOBAL_RELAY]);
  // a staging PC on the regional relay alone names only that one: the global relay is not raced
  expect(relayCandidates([SEOUL_RELAY], [SEOUL_RELAY])).toEqual([SEOUL_RELAY]);
  // a relay the PC no longer names is not raced, though the offer named it
  expect(relayCandidates([SEOUL_RELAY, GLOBAL_RELAY], [GLOBAL_RELAY])).toEqual([GLOBAL_RELAY]);
  // a self-hosted relay is never raced against Ovis's, whatever is named
  expect(relayCandidates(["wss://relay.example", SEOUL_RELAY], [SEOUL_RELAY, GLOBAL_RELAY])).toEqual(["wss://relay.example"]);
  expect(relayCandidates([], undefined)).toEqual([]);
});

it("keeps the relays a PC named only for a PC saved with one of Ovis's relays, and only Ovis's", () => {
  expect(hintedRelays(GLOBAL_RELAY, [SEOUL_RELAY, GLOBAL_RELAY, SEOUL_RELAY])).toEqual([SEOUL_RELAY, GLOBAL_RELAY]);
  expect(hintedRelays(GLOBAL_RELAY, ["wss://relay.attacker.example"])).toBeUndefined();
  expect(hintedRelays("wss://relay.example", [SEOUL_RELAY, GLOBAL_RELAY])).toBeUndefined();
  expect(hintedRelays(GLOBAL_RELAY, undefined)).toBeUndefined();
});

it("moves only to a copy that answers with the build app.ovis.sh serves", async () => {
  const builds = (here: unknown, there: unknown) => (async (input: string | URL | Request) => {
    const body = String(input).startsWith(GLOBAL_APP) ? here : there;
    if (body instanceof Error) throw body;
    return body === null ? new Response("", { status: 503 }) : Response.json(body);
  }) as typeof fetch;
  const copy = "https://app-ap.ovis.sh";
  expect(await regionalAppReady(copy, builds({ revision: "a" }, { revision: "a" }))).toBe(true);
  expect(await regionalAppReady(copy, builds({ revision: "a" }, { revision: "b" }))).toBe(false);
  expect(await regionalAppReady(copy, builds({ revision: "a" }, null))).toBe(false);
  expect(await regionalAppReady(copy, builds({ revision: "a" }, new TypeError("Failed to fetch")))).toBe(false);
  expect(await regionalAppReady(copy, builds({}, {}))).toBe(false);
});

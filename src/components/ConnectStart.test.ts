import { expect, it } from "bun:test";
import { pcsShown, relayTabPcs } from "./ConnectStart.tsx";
import { openPage } from "../lib/page.fixture.ts";
import { keepFinding } from "../lib/relay/keptPcFacts.ts";

it("keeps under On only the PCs a check found on, and a PC only Seen recently under All", () => {
  const rows = [{ name: "desk", word: "on" }, { name: "lab", word: "seen" }, { name: "nuc", word: "off" }, { name: "here", word: "in-use" }, { name: "new" }];
  expect(pcsShown(rows, "", "on").map((row) => row.name)).toEqual(["desk", "here"]);
  expect(pcsShown(rows, "", "off").map((row) => row.name)).toEqual(["nuc"]);
  expect(pcsShown(rows, "", "all").map((row) => row.name)).toEqual(["desk", "lab", "nuc", "here", "new"]);
});

it("says Removed for this phone's own pairing with a PC that removed it, as the drawer and the PC switch do, whatever a check found", () => {
  const pairing = { server_id: "b".repeat(32), name: "Rm", outdated: false };
  // the PC still answers the relay (a check found it on), and has turned this phone away
  const on = new Map([[pairing.server_id, { kind: "answered" as const, route: "relay" as const, rttMs: 40 }]]);
  expect(relayTabPcs([pairing], null, { [pairing.server_id]: "removed" }, on).map((row) => [row.server_id, row.saved, row.display.word]))
    .toEqual([[pairing.server_id, true, "removed"]]);
  expect(relayTabPcs([pairing], null, {}, on)[0]!.display.word).toBe("on");
});

it("a cached dismissal can hide an offline placeholder, never a PC in the current account list", () => {
  const pc = { server_id: "a".repeat(32), name: "Desk", offline: false, outdated: false, last_seen_at: null, added_at: null, new_until: null, listed: true, joined: true as const, paired: false, linked: false,
    join: { server_public_key: "key", relay: "wss://relay.ovis.sh" } };
  const hidden = { [pc.server_id]: "hidden" } as const;
  expect(relayTabPcs([], [], hidden, new Map(), { known: [pc] })).toEqual([]);
  expect(relayTabPcs([], [pc], hidden).map((row) => row.server_id)).toEqual([pc.server_id]);
});

it("uses the Connect list's current answer even when a route-less absence was kept", async () => {
  const page = openPage();
  try {
    const pc = { server_id: "a".repeat(32), name: "Desk", outdated: false };
    keepFinding(pc.server_id, { kind: "offline", reason: "pc", at: Date.now() }, null);
    expect(relayTabPcs([pc], null)[0]?.display.word).toBe("off");
    const checked = new Map([[pc.server_id, { kind: "answered", route: "lan", rttMs: 1 } as const]]);
    expect(relayTabPcs([pc], null, {}, checked)[0]?.display.word).toBe("on");
  } finally { await page.close(); }
});

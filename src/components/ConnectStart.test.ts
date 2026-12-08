import { expect, it } from "bun:test";
import { pcsShown, relayTabPcs } from "./ConnectStart.tsx";

it("keeps under On only the PCs a check found on, and a PC only Seen recently under All", () => {
  const rows = [{ name: "desk", word: "on" }, { name: "lab", word: "seen" }, { name: "nuc", word: "off" }, { name: "here", word: "in-use" }, { name: "new" }];
  expect(pcsShown(rows, "", "on").map((row) => row.name)).toEqual(["desk", "here"]);
  expect(pcsShown(rows, "", "off").map((row) => row.name)).toEqual(["nuc"]);
  expect(pcsShown(rows, "", "all").map((row) => row.name)).toEqual(["desk", "lab", "nuc", "here", "new"]);
});

it("a cached dismissal can hide an offline placeholder, never a PC in the current account list", () => {
  const pc = { server_id: "a".repeat(32), name: "Desk", offline: false, outdated: false, last_seen_at: null, added_at: null, new_until: null, listed: true, joined: true as const, paired: false, linked: false,
    join: { server_public_key: "key", relay: "wss://relay.ovis.sh" } };
  const hidden = { [pc.server_id]: "hidden" } as const;
  expect(relayTabPcs([], [], hidden, new Map(), { known: [pc] })).toEqual([]);
  expect(relayTabPcs([], [pc], hidden).map((row) => row.server_id)).toEqual([pc.server_id]);
});

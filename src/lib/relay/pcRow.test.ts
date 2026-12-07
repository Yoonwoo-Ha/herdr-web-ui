import { expect, it } from "bun:test";
import type { MyPc } from "../account/myPcs.ts";
import { pcRow } from "./pcRow.ts";

it("keeps a live answer on screen during recheck without admitting a newly listed PC", () => {
  const pc: MyPc = {
    server_id: "desk", name: "Desk", paired: false, offline: true, outdated: false,
    linked: false, listed: true, joined: true, accountOpen: true, last_seen_at: "2026-12-01",
    added_at: null, new_until: "2026-12-02", join: { relay: "wss://relay.example", server_public_key: "key" },
  };
  const row = pcRow({ pc, probe: { kind: "checking", previous: { kind: "answered", route: "lan", rttMs: 8 } },
    here: { devices: [], fresh: true, keyed: true } });
  expect(row.word).toBe("on");
  expect(row.dot).toBe("ready");
  expect(row.checking).toBe(true);
  expect(row.open).toEqual({ open: false, reason: "new_pc" });
});

it("never presents a removed or outdated PC as online even with a recent answer", () => {
  const probe = { kind: "answered", route: "relay", rttMs: 10 } as const;
  expect(pcRow({ probe, removed: true, pc: { outdated: true } }).word).toBe("removed");
  expect(pcRow({ probe, pc: { outdated: true } }).word).toBe("update");
  expect(pcRow({ pc: { outdated: true, offline: true } })).toMatchObject({ word: "update", off: true });
});

it("prefers this pairing's version and check to its older directory row", () => {
  const pc = { outdated: true };
  const probe = { kind: "answered", route: "lan", rttMs: 8 } as const;
  expect(pcRow({ pc, savedOutdated: false, probe }).word).toBe("on");
  expect(pcRow({ pc, savedOutdated: true, probe }).word).toBe("update");
  expect(pcRow({ pc, savedOutdated: false, probe: { kind: "offline", reason: "relay" } }).word).toBe("update");
});

it("keeps a paired PC this device saw too old on Update though a check answers, while no newer pairing observation says otherwise", () => {
  const pc = { paired: true, outdated: true };
  const probe = { kind: "answered", route: "lan", rttMs: 8 } as const;
  expect(pcRow({ pc, probe })).toMatchObject({ word: "update", dot: "needs-you", off: false });
  expect(pcRow({ pc, probe: { kind: "offline", reason: "pc" } }).word).toBe("update");
  expect(pcRow({ pc, savedOutdated: false, probe }).word).toBe("on");
});

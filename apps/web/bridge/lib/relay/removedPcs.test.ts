import { afterEach, beforeEach, expect, it } from "bun:test";
import { clearPcRemoved, markPcRemoved, pcRemoval, readRemovals, REMOVED_PCS_KEY, REMOVED_PCS_MAX, removedPairingPcs, supersededBy } from "./removedPcs.ts";

const PC = "a".repeat(32), OTHER = "b".repeat(32), OLDER = "ovis-removed-pcs";
const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
let kept: Map<string, string>;
beforeEach(() => {
  kept = new Map();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } } });
});
afterEach(() => { if (before) Object.defineProperty(globalThis, "localStorage", before); else Reflect.deleteProperty(globalThis, "localStorage"); });
const stored = (): unknown => JSON.parse(kept.get(REMOVED_PCS_KEY) ?? "null");

it("keeps a PC that somebody took out for their account alone, and one that ended a pairing for that alone", () => {
  markPcRemoved({ server_id: PC, account: "ana", why: "here", at: 1 });
  markPcRemoved({ server_id: OTHER, account: null, why: "revoked", at: 2, name: "Attic" });
  expect([pcRemoval(readRemovals(), PC, "ana")?.why, pcRemoval(readRemovals(), PC, "ben"), pcRemoval(readRemovals(), PC, null)]).toEqual(["here", undefined, undefined]);
  expect([pcRemoval(readRemovals(), OTHER, "ben"), pcRemoval(readRemovals(), OTHER, null)]).toMatchObject([undefined, { why: "revoked", name: "Attic" }]);
  // once more for the same account takes the place of the first
  markPcRemoved({ server_id: PC, account: "ana", why: "here", at: 5 });
  expect(readRemovals().filter(({ server_id }) => server_id === PC).map(({ at }) => at)).toEqual([5]);
  clearPcRemoved(PC);
  expect(readRemovals().map(({ server_id }) => server_id)).toEqual([OTHER]);
});

it("takes over what an older page wrote, and leaves that page its own marks", () => {
  kept.set(OLDER, JSON.stringify({ [PC]: "removed", [OTHER]: "hidden", nonsense: "removed" }));
  // a field of a page to come is not lost by it
  kept.set(REMOVED_PCS_KEY, JSON.stringify([{ server_id: "c".repeat(32), account: "ana", why: "here", at: 3, later: true }]));
  expect(readRemovals().map(({ server_id, why, at }) => [server_id[0], why, at])).toEqual([["c", "here", 3], ["a", "revoked", 0]]);
  expect(stored()).toEqual([{ server_id: "c".repeat(32), account: "ana", why: "here", at: 3, later: true }, { server_id: PC, account: null, why: "revoked", at: 0 }]);
  expect(readRemovals()).toHaveLength(2);
  clearPcRemoved(PC);
  expect(JSON.parse(kept.get(OLDER)!)).toEqual({ [OTHER]: "hidden", nonsense: "removed" });
  expect(readRemovals().map(({ server_id }) => server_id[0])).toEqual(["c"]);
});

it("reads nothing from a record that is broken, and does not write over it", () => {
  kept.set(OLDER, JSON.stringify({ [PC]: "removed" }));
  for (const broken of ["{", '{"a":1}']) {
    kept.set(REMOVED_PCS_KEY, broken);
    // the older page's mark holds all the same
    expect(readRemovals().map(({ server_id }) => server_id)).toEqual([PC]);
    expect(kept.get(REMOVED_PCS_KEY)).toBe(broken);
  }
  kept.set(REMOVED_PCS_KEY, JSON.stringify([null, { server_id: OTHER }, { server_id: OTHER, account: null, why: "else", at: 1 }, { server_id: "", account: null, why: "here", at: 1 }]));
  expect(readRemovals().map(({ server_id }) => server_id)).toEqual([PC]);
});

it("keeps the newest where there are too many", () => {
  for (let at = 0; at < REMOVED_PCS_MAX + 3; at++) markPcRemoved({ server_id: `pc-${at}`, account: "ana", why: "here", at });
  expect(readRemovals()).toHaveLength(REMOVED_PCS_MAX);
  expect([readRemovals()[0]!.at, readRemovals().at(-1)!.at]).toEqual([3, REMOVED_PCS_MAX + 2]);
});

it("ends where the account took the PC in again after that, and not before", () => {
  const removal = { server_id: PC, account: "ana", why: "here", at: Date.parse("2026-12-10T00:00:00Z") } as const;
  expect(supersededBy(removal, { added_at: "2026-12-11T00:00:00Z" })).toBe(true);
  expect(supersededBy(removal, { added_at: "2026-12-01T00:00:00Z", invited_at: "2026-12-11T00:00:00Z" })).toBe(true);
  for (const pc of [{}, { added_at: null }, { added_at: "2026-12-09T00:00:00Z" }, { added_at: "never" }]) expect(supersededBy(removal, pc)).toBe(false);
});

it("still names a PC that turned this device away where no list has it, but not one that somebody forgot", () => {
  kept.set(OLDER, JSON.stringify({ [OTHER]: "hidden" }));
  for (const [server_id, name] of [[PC, "Attic"], [OTHER, "Cellar"]] as const) markPcRemoved({ server_id, account: null, why: "revoked", at: 1, name });
  markPcRemoved({ server_id: "c".repeat(32), account: "ana", why: "here", at: 1 });
  expect(removedPairingPcs(readRemovals(), () => false)).toEqual([{ server_id: PC, name: "Attic" }]);
  expect(removedPairingPcs(readRemovals(), (id) => id === PC)).toEqual([]);
});

import { expect, it } from "bun:test";
import { pcOpenOrder, pcOpenSlots, pcRetryDelay, reofferOnEvidence, rosterUsable } from "./pcHub.ts";

it("selects the saved way for a PC with both eligible routes and preserves directory order for account-only PCs", () => {
  const saved = { server_id: "desk", key: "pairing" };
  const work = { server_id: "work", key: "account" }, home = { server_id: "home", key: "account" };
  expect(pcOpenOrder([saved], [work, { server_id: "desk", key: "account" }, home])).toEqual([saved, work, home]);
});

it("takes only a connected own entry for a roster, and re-offers on newer evidence unless pc-unresponsive", () => {
  expect(["connected", "connecting", "reconnecting", "error", "disconnected"].map((state) => rosterUsable({ state: state as "connected" }))).toEqual([true, false, false, false, false]);
  expect(rosterUsable(null)).toBe(false);
  expect(reofferOnEvidence("pc-unresponsive", true)).toBe(false);
  expect(reofferOnEvidence("too-many-windows", true)).toBe(false);
  expect(reofferOnEvidence("pc-offline", true)).toBe(true);
  expect(reofferOnEvidence(undefined, true)).toBe(true);
  expect(reofferOnEvidence(undefined, false)).toBe(false);
  expect([pcRetryDelay(0), pcRetryDelay(1), pcRetryDelay(2)]).toEqual([2_000, 6_000, undefined]);
});

it("keeps the active page PC before the most recently unfolded, without spending slots on duplicates or unavailable PCs", () => {
  expect([...pcOpenSlots({ adapter: "page", active: "old", unfolded: ["old", "next", "third", "recent", "gone"] }, (id) => id !== "gone")])
    .toEqual(["old", "recent", "third"]);
});

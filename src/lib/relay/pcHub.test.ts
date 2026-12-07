import { expect, it } from "bun:test";
import { pcOpenOrder, pcOpenSlots, rosterUsable, windowCanOffer } from "./pcHub.ts";

it("selects the saved way for a PC with both eligible routes and preserves directory order for account-only PCs", () => {
  const saved = { server_id: "desk", key: "pairing" };
  const work = { server_id: "work", key: "account" }, home = { server_id: "home", key: "account" };
  expect(pcOpenOrder([saved], [work, { server_id: "desk", key: "account" }, home])).toEqual([saved, work, home]);
});

it("takes only a connected own entry for a roster, and offers a window PC whose roster failed again only on Check again", () => {
  expect(["connected", "connecting", "reconnecting", "error", "disconnected"].map((state) => rosterUsable({ state: state as "connected" }))).toEqual([true, false, false, false, false]);
  expect(rosterUsable(null)).toBe(false);
  const facts = { answered: 5, roster: "r", reached: true };
  expect(windowCanOffer({ state: "failed", answered: 1, reason: "pc-unresponsive", roster: true }, facts)).toBe(false);
  // an open that timed out is a deadline of the open, not of the roster: a newer answered check offers it again
  expect(windowCanOffer({ state: "failed", answered: 1, reason: "pc-unresponsive" }, facts)).toBe(true);
});

it("keeps the active page PC before the most recently unfolded, without spending slots on duplicates or unavailable PCs", () => {
  expect([...pcOpenSlots({ adapter: "page", active: "old", unfolded: ["old", "next", "third", "recent", "gone"] }, (id) => id !== "gone")])
    .toEqual(["old", "recent", "third"]);
  expect([...pcOpenSlots({ adapter: "desktop", directory: ["one", "off", "two", "three", "four"] }, (id) => id !== "off")])
    .toEqual(["one", "two", "three", "four"]);
});

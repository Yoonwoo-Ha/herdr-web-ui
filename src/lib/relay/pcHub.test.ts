import { expect, it } from "bun:test";
import { pcOpenOrder, pcOpenSlots } from "./pcHub.ts";

it("selects the saved way for a PC with both eligible routes and preserves directory order for account-only PCs", () => {
  const saved = { server_id: "desk", key: "pairing" };
  const work = { server_id: "work", key: "account" }, home = { server_id: "home", key: "account" };
  expect(pcOpenOrder([saved], [work, { server_id: "desk", key: "account" }, home])).toEqual([saved, work, home]);
});

it("keeps the active page PC before the most recently unfolded, without spending slots on duplicates or unavailable PCs", () => {
  expect([...pcOpenSlots({ adapter: "page", active: "old", unfolded: ["old", "next", "third", "recent", "gone"] }, (id) => id !== "gone")])
    .toEqual(["old", "recent", "third"]);
  expect([...pcOpenSlots({ adapter: "desktop", directory: ["one", "off", "two", "three", "four"] }, (id) => id !== "off")])
    .toEqual(["one", "two", "three", "four"]);
});

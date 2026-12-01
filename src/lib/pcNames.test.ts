import { expect, it } from "bun:test";
import { nameTails } from "./pcNames.ts";

it("tells two PCs of one name apart by the start of their relay IDs, and leaves every other name as it is", () => {
  const tails = nameTails([
    { key: "a", name: "cursor", serverId: "0105aaaa" },
    { key: "b", name: "Cursor ", serverId: "77f2bbbb" },
    { key: "c", name: "desk", serverId: "0105cccc" },
  ]);
  expect([...tails]).toEqual([["a", "0105"], ["b", "77f2"]]);
});

it("takes more of the ID where four characters do not tell them apart", () => {
  const tails = nameTails([
    { key: "a", name: "cursor", serverId: "0105a1" },
    { key: "b", name: "cursor", serverId: "0105b2" },
  ]);
  expect([...tails.values()]).toEqual(["0105a", "0105b"]);
});

it("counts one PC drawn twice as one: no tail for it alone", () => {
  expect([...nameTails([{ key: "watched", name: "cursor", serverId: "0105aaaa" }, { key: "pc:0105aaaa", name: "cursor", serverId: "0105aaaa" }])]).toEqual([]);
});

it("gives no tail to a PC without an ID, and none to a name only one PC has", () => {
  const tails = nameTails([
    { key: "a", name: "lab", serverId: null },
    { key: "b", name: "lab", serverId: "9f00" },
    { key: "c", name: "solo", serverId: "1234" },
  ]);
  expect([...tails]).toEqual([["b", "9f00"]]);
});

import { expect, it } from "bun:test";
import { pcsShown } from "./ConnectStart.tsx";

it("keeps under On only the PCs a check found on, and a PC only Seen recently under All", () => {
  const rows = [{ name: "desk", word: "online" }, { name: "lab", word: "seen" }, { name: "nuc", word: "off" }, { name: "here", word: "in-use" }, { name: "new" }];
  expect(pcsShown(rows, "", "on").map((row) => row.name)).toEqual(["desk", "here"]);
  expect(pcsShown(rows, "", "off").map((row) => row.name)).toEqual(["nuc"]);
  expect(pcsShown(rows, "", "all").map((row) => row.name)).toEqual(["desk", "lab", "nuc", "here", "new"]);
});

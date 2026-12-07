import { expect, it } from "bun:test";

import { pcName } from "./pcNames.ts";

const serverId = "d8b129c9d33db24bc9dbf721ca255f3f";

it.each<[string, Parameters<typeof pcName>[0], string]>([
  ["a paired PC by the name it was paired under, never the account's label", { serverId, pairingName: "desk", accountLabel: "renamed by anyone" }, "desk"],
  ["a paired PC whose pairing has no name by the start of its id, still never the label", { serverId, pairingName: null, accountLabel: "renamed by anyone" }, "d8b129c9"],
  ["an account PC with no pairing here by its label", { serverId, accountLabel: "Studio" }, "Studio"],
  ["an account PC with an empty label by the start of its id", { serverId, accountLabel: " " }, "d8b129c9"],
  ["a PC nothing names by the start of its id", { serverId }, "d8b129c9"],
])("names %s", (_, pc, name) => {
  expect(pcName(pc)).toBe(name);
});

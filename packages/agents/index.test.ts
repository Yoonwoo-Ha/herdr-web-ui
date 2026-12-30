import { expect, it } from "bun:test";
import type { Agent } from "./agent.ts";
import { signs } from "./gjc/signs.ts";
import { asWords, mayRun } from "./index.ts";

it("makes words of every sign that has an agent run a message itself, and sends none to one of which nobody knows how", () => {
  const plain: Agent = { id: "a", name: "A", shell: " " }, python: Agent = { ...plain, signs }, { shell: _, ...unknown } = python;
  expect(["!ls", "  !ls", "$5 is a price", "${name} is empty", "wow!"].map((text) => asWords(python, text))).toEqual([" !ls", " !ls", " $5 is a price", " ${name} is empty", "wow!"]);
  expect(asWords(plain, "$5 is a price")).toBe("$5 is a price");
  expect(["!ls", "$5", "${name}", "five"].map((text) => mayRun(unknown, text))).toEqual([true, true, true, false]);
  expect([mayRun(python, "$5"), mayRun(null, "!ls"), mayRun(undefined, "$5")]).toEqual([false, true, false]);
});

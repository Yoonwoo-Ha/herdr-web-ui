import { expect, it } from "bun:test";
import { inBreaths } from "./together.ts";

it("has some told at once, and of many in one breath the rest later in one", async () => {
  const done = Promise.withResolvers<void>();
  let later = 0;
  const may = inBreaths(3, () => { later += 1; done.resolve(); });
  expect([may(), may(), may(), may(), may()]).toEqual([true, true, true, false, false]);
  expect(later).toBe(0);
  await done.promise;
  // that one begins a breath of its own, in which nothing is held
  expect([may(), later]).toEqual([true, 1]);
  await new Promise((resolve) => { setTimeout(resolve); });
  expect([may(), later]).toEqual([true, 1]);
});

import { expect, it } from "bun:test";
import { Load } from "../wire/v1.ts";
import { load } from "./load.ts";

it("tells what this PC has to do, each part of it possible", async () => {
  const { cpu, memory, disks, since } = Load.parse(await load());
  expect(cpu).toBeWithin(0, 1.001);
  expect(memory!.used).toBeWithin(1, memory!.size);
  expect(disks.length).toBeGreaterThan(0);
  for (const { used, size } of disks) expect(used).toBeWithin(0, size + 1);
  expect(since).toBeLessThan(Date.now());
});

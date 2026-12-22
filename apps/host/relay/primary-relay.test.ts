import { expect, it } from "bun:test";
import { PrimaryRelay, REGIONAL_FAILOVER_ATTEMPTS, REGIONAL_RETURN_MS } from "./primary-relay.ts";
import { TestClock } from "./test-helpers.ts";

function setUp(globalOnline = true) {
  const clock = new TestClock();
  const changes: string[] = [];
  const primary: PrimaryRelay = new PrimaryRelay(clock, () => changes.push(primary.relay), globalOnline);
  const fail = (times = 1): void => { for (let time = 0; time < times; time++) { primary.regionalIs("error", true); primary.regionalIs("connecting"); } };
  return { clock, changes, primary, fail };
}

it("leaves the regional relay after three failures in a row, and no sooner", () => {
  const { changes, primary, fail } = setUp();
  fail(REGIONAL_FAILOVER_ATTEMPTS - 1);
  primary.regionalIs("online");
  fail(REGIONAL_FAILOVER_ATTEMPTS - 1);
  expect(changes).toEqual([]);
  fail();
  expect(changes).toEqual(["global"]);
  // it goes on failing in the background
  fail(20);
  expect(changes).toEqual(["global"]);
});

it("counts no failure while the global relay is away too, nor one the relay refused the PC with", () => {
  const { changes, primary, fail } = setUp(false);
  fail(10);
  primary.globalIs("online");
  fail(REGIONAL_FAILOVER_ATTEMPTS - 1);
  primary.globalIs("error");
  primary.globalIs("online");
  fail(REGIONAL_FAILOVER_ATTEMPTS - 1);
  for (let time = 0; time < 10; time++) primary.regionalIs("error");
  expect(changes).toEqual([]);
  fail();
  expect(changes).toEqual(["global"]);
});

it("takes the regional relay back once it was online for a minute without a break", () => {
  const { clock, changes, primary, fail } = setUp();
  fail(REGIONAL_FAILOVER_ATTEMPTS);
  primary.regionalIs("online");
  clock.advance(REGIONAL_RETURN_MS - 1);
  fail();
  primary.regionalIs("online");
  clock.advance(REGIONAL_RETURN_MS - 1);
  expect(changes).toEqual(["global"]);
  clock.advance(1);
  expect(changes).toEqual(["global", "regional"]);
  expect(clock.tasks.size).toBe(0);
});

it("takes the regional relay back at once when the global one goes away, and has nothing due once stopped", () => {
  const { clock, changes, primary, fail } = setUp();
  fail(REGIONAL_FAILOVER_ATTEMPTS);
  primary.regionalIs("online");
  primary.globalIs("error");
  expect([changes, clock.tasks.size]).toEqual([["global", "regional"], 0]);
  primary.globalIs("online");
  fail(REGIONAL_FAILOVER_ATTEMPTS);
  primary.regionalIs("online");
  primary.stop();
  expect(clock.tasks.size).toBe(0);
});

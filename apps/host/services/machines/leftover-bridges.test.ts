/** Which older bridges a check keeps when the answers of one turn speak of the same process (leftover-bridges.ts). */
import { expect, it } from "bun:test";
import { LeftoverBridges } from "./leftover-bridges.ts";

interface Bridge { readonly pid: number; readonly birth: { readonly value: string } | null }
/** two older bridges found on one PC, after a check in which it said `said` of each, by pid */
async function after(said: Record<number, "runs" | "gone" | Bridge>, second: Bridge): Promise<Bridge | undefined> {
  const bridges = new LeftoverBridges<Bridge, object>(async (_link, { pid }) => said[pid]!, () => {});
  bridges.found({ pid: 1, birth: { value: "a" } });
  bridges.found(second);
  await bridges.check({}, () => true);
  return bridges.shown();
}

it("does not put back a bridge that the same turn found gone, though another's answer still named it", async () => {
  const second = { pid: 2, birth: { value: "b" } };
  expect(await after({ 1: { ...second }, 2: "gone" }, second)).toBeUndefined();
});

it("names the one started again at the pid of a bridge that is gone", async () => {
  const again = { pid: 2, birth: { value: "c" } };
  expect(await after({ 1: again, 2: "gone" }, { pid: 2, birth: { value: "b" } })).toEqual(again);
  // a birth nobody read tells no two processes apart
  expect(await after({ 1: again, 2: "gone" }, { pid: 2, birth: null })).toEqual(again);
});

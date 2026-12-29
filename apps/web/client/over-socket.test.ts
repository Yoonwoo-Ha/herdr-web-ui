import { expect, it } from "bun:test";
import { inItsPlace, withRoom } from "./over-socket.ts";

/** `count` requests in the place of a WebSocket, and something that somebody waits for until one of them has ended. */
async function waitsBehind(count: number, ms: number): Promise<number> {
  const left = new AbortController(), stand = Array.from({ length: count }, () => inItsPlace(left.signal)), ended = (): number => stand.filter(({ aborted }) => aborted).length;
  await withRoom(() => new Promise<void>((done) => { const over = setTimeout(done, ms); for (const one of stand) one.addEventListener("abort", () => { clearTimeout(over); done(); }); }));
  const now = ended();
  left.abort();
  return now;
}

it("ends one of six such requests for what waits behind them", async () => {
  expect(await waitsBehind(6, 2_000)).toBe(1);
});

it("ends one of five as well once something has waited long, as the sixth connection may be gone to what no window knows of", async () => {
  expect(await waitsBehind(5, 1_500)).toBe(0);
  expect(await waitsBehind(5, 5_500)).toBe(1);
}, 10_000);

it("ends none of a few, however long an answer takes", async () => {
  expect(await waitsBehind(2, 4_500)).toBe(0);
}, 10_000);

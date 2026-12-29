import { expect, it } from "bun:test";
import { breathe } from "./breathe.ts";

const busy = (ms: number): void => { for (const end = performance.now() + ms; performance.now() < end;); };

it("lets all that read share the time, and whoever waits for something else have a turn in between", async () => {
  let turns = 0, over = false;
  const look = (): void => { turns += 1; if (!over) setImmediate(look); };
  setImmediate(look);
  const ended: number[] = [];
  const read = async (reader: number, parts: number): Promise<void> => {
    for (let n = 0; n < parts; n++) { await breathe(); busy(1); }
    ended.push(reader);
  };
  // 381 ms of work, of which one alone would do 20 in one go
  await Promise.all([...Array.from({ length: 19 }, (_, reader) => read(reader, 20)), read(19, 1)]);
  over = true;
  // none has more than its 8 ms and the part that it is in, however slow this machine is
  expect(turns).toBeGreaterThanOrEqual(Math.floor(381 / 9));
  // who has little to read does not wait until the others are through
  expect(ended[0]).toBe(19);
});

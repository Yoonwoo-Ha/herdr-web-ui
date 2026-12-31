import { spyOn } from "bun:test";
import type { Pane } from "../wire/v1.ts";
import type { Chats } from "./chats.ts";
import { Rests } from "./rests.ts";
import type { Runtime } from "./runtime.ts";

/**
 * What the list tells of a pane once it was looked at. The first list waits half a second for that at most, and a record of
 * some megabytes takes a busy PC longer: then the next one tells it, so that is the one that counts here.
 */
export async function looked(runtime: Runtime, chats: Chats, pane: Pane): Promise<Pane> {
  using last = spyOn(chats, "last");
  const rests = new Rests(runtime, chats), list = (): Promise<Pane[]> => rests.of([pane], new Map([[pane.id, "1"]]));
  const over = async (): Promise<void> => {
    await Promise.allSettled(last.mock.results.map(({ value }) => value));
    // what follows in the look itself waits for nothing outside
    await new Promise((done) => { setImmediate(done); });
  };
  await list();
  await over();
  const [row] = await list();
  await over();
  return row!;
}

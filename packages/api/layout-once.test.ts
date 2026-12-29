import { expect, it } from "bun:test";
import type { Host } from "./index.ts";
import { createNext } from "./index.ts";
import type { Runtime } from "./runtime.ts";

const PUT = { do: "put", pane: "a", beside: "b", side: "left", from: "t1", in: "t1" };
/** A runtime that does each change once it is let go on, and says how many it did. */
function pc(run?: () => string) {
  const done: string[] = [], held: (() => void)[] = [];
  const next = createNext({ kind: "herdr", read: async () => ({ version: "1", marks: new Map(), tabs: [], workspaces: [], panes: [] }), change: async ({ do: what }: { do: string }, access?: AbortSignal) => {
    await new Promise<void>((go) => { held.push(go); });
    if (access?.aborted) throw new Error("This device may no longer");
    done.push(what);
    if (what === "alone") throw new Error("It cannot be");
    return null;
  } } as unknown as Runtime, null, run && { run, server: () => "here", others: () => [], usage: () => false } as unknown as Host);
  const send = async (body: object, signal?: AbortSignal): Promise<[number, unknown]> => { const answer = (await next.fetch(new Request("http://pc/v1/layout", { method: "POST", body: JSON.stringify(body), ...signal && { signal } })))!; return [answer.status, await answer.json()]; };
  /** Lets the next one go on, once it has begun. */
  const go = async (): Promise<void> => { while (held.length === 0) await Bun.sleep(1); held.shift()!(); };
  return { next, done, held, send, go, async [Symbol.asyncDispose]() { for (const one of held) one(); await next.stop(); } };
}

it("does a change with a number once, however often it is sent, and answers each as the first", async () => {
  await using here = pc();
  const { done, send, go } = here, swap = { request: crypto.randomUUID(), do: "swap", pane: "a", with: "b" }, two = [send(swap), send(swap)];
  await go();
  expect([...await Promise.all(two), await send(swap)]).toEqual(Array.from({ length: 3 }, () => [200, { pane: null }]));
  expect(done).toEqual(["swap"]);
  // the same change in another order of its words is the same one
  const { request, ...rest } = swap;
  expect(await send({ with: rest.with, pane: rest.pane, do: rest.do, request })).toEqual([200, { pane: null }]);
  expect(done).toEqual(["swap"]);
  // also that it was refused
  const no = { request: crypto.randomUUID(), do: "alone", pane: "a", on: true }, first = send(no);
  await go();
  expect(await send(no)).toEqual(await first);
  expect([(await first)[0], done]).toEqual([409, ["swap", "alone"]]);
  // without one, with another, or of something else, it is another change
  for (const other of [{ request: undefined }, { request: crypto.randomUUID() }, { with: "c" }]) { const again = send({ ...swap, ...other }); await go(); await again; }
  expect(done).toHaveLength(5);
});

it("does not move a pane once whoever asked has gone before its turn, and does where they ask again", async () => {
  await using here = pc();
  const { done, held, send, go } = here, before = send({ do: "swap", pane: "a", with: "b" }), page = new AbortController(), put = { request: crypto.randomUUID(), ...PUT }, given = send(put, page.signal);
  while (held.length === 0) await Bun.sleep(1);
  page.abort();
  const again = send(put);
  await go();
  expect([(await before)[0], (await given)[0]]).toEqual([200, 409]);
  await go();
  expect([await again, done]).toEqual([[200, { pane: null }], ["swap", "put"]]);
});

it("moves nothing that was seen while another run of the runtime was there", async () => {
  await using here = pc(() => "2");
  const { done, send, go } = here;
  expect(await send({ ...PUT, run: "1" })).toMatchObject([409, { error: { message: "The terminals began anew" } }]);
  const now = send({ ...PUT, run: "2" });
  await go();
  expect([(await now)[0], done]).toEqual([200, ["put"]]);
});

it("does nothing for a device that lost its right while its words were still coming", async () => {
  await using here = pc();
  const { next, done, held } = here, words = new TransformStream<Uint8Array, Uint8Array>(), writer = words.writable.getWriter();
  let end = (): void => {};
  const answer = next.fetch(new Request("http://pc/v1/layout", { method: "POST", body: words.readable }), (over) => { end = over; return () => {}; });
  await Bun.sleep(5);
  end();
  await writer.write(new TextEncoder().encode(JSON.stringify({ request: crypto.randomUUID(), ...PUT })));
  await writer.close();
  expect([(await answer)!.status, done, held.length]).toEqual([403, [], 0]);
});

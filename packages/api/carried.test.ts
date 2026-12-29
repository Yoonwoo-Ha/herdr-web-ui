import { expect, it } from "bun:test";
import { carried } from "./carried.ts";
import { AGAIN } from "./terminals.ts";

/** A stream over a socket, and what became of it. */
function over(pull: (stream: ReadableStreamDefaultController<Uint8Array>) => void) {
  const did = { sent: [] as string[], closed: undefined as number | undefined, stopped: false };
  const one = carried(() => new Response(new ReadableStream({ pull, cancel() { did.stopped = true; } }, { highWaterMark: 0 })));
  one.bind({ send: (part) => { did.sent.push(new TextDecoder().decode(part as Uint8Array)); }, close: (code) => { did.closed = code; } });
  return { one, did };
}

it("writes a few parts ahead, and then one for each that the page has read", async () => {
  let part = 0;
  const { one, did } = over((stream) => stream.enqueue(new TextEncoder().encode(String(part++))));
  await Bun.sleep(20);
  expect(did.sent).toEqual(["0", "1", "2", "3"]);
  one.message("more");
  await Bun.sleep(20);
  expect(did.sent).toEqual(["0", "1", "2", "3", "4"]);
  one.close();
  await Bun.sleep(20);
  expect(did).toMatchObject({ closed: undefined, stopped: true });
});

it("has the page come again where a part cannot be told, and ends nothing else", async () => {
  const { one, did } = over(() => { throw new Error("no such part"); });
  await Bun.sleep(20);
  expect(did).toMatchObject({ sent: [], closed: AGAIN });
  // the socket is told to be closed after that; what fails then would end the whole server
  one.close();
  await Bun.sleep(20);
});

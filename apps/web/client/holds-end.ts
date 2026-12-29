import { type Held, KEPT, type Message, read } from "./holds.ts";
import { atOnce } from "./kept.ts";
import { uuid } from "./outbox.ts";

// How a message is held no longer: holds.ts comes with the first picture of the page, and this with the chat.

const TAKES_MS = 10_000;
/** Those that somebody here is throwing away or taking into the box, from the press on: a store that is slow may still have one before that which would send them. */
const away = new Set<string>();
const rests = (one: unknown): boolean => one !== undefined && Date.now() - ((one as Held).taken ?? 0) > TAKES_MS;
/** Whether it can go: it is there, and nobody takes it into a box or throws it away. */
export const isFree = (one: unknown): boolean => rests(one) && !away.has((one as Held).request);
/** Has `into` take one, in this window alone. It is held until that says that it is kept there. */
export async function takeOut(request: string, into: (what: Message) => Promise<boolean>): Promise<void> {
  const key = KEPT + request;
  const by = uuid();
  let item: Held | undefined;
  away.add(request);
  const done = await atOnce([key], (now) => { const one = now.get(key); item = rests(one) ? one as Held : undefined; return new Map(item ? [[key, { ...item, taken: Date.now(), by }]] : []); });
  away.delete(request);
  if (done && item) {
    const kept = await into(item.what);
    // where that took so long that another window has it by now, it is that one's
    await atOnce([key], (now) => new Map((now.get(key) as Held | undefined)?.by === by ? [[key, kept ? undefined : item]] : []));
  }
  await read();
}
/** Throws one away for good. Where the store does not do that it is held still. */
export async function discard(request: string): Promise<void> {
  away.add(request);
  await atOnce([KEPT + request], (now) => new Map([...now.keys()].map((key) => [key, undefined])));
  away.delete(request);
  await read();
}

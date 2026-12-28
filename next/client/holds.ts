import { atOnce, inTime, keptUnder, onKept, write } from "./kept.ts";
import { type Sent, uuid } from "./outbox.ts";

type Message = Extract<Sent["what"], { kind: "message" }>;
/** A message that stays in its chat until somebody sends it from there. `run`: that of its PC then, as its panes get their ids anew in the next. */
export interface Held { request: string; address: string; pane: string; made: number; run: string | undefined; what: Message; /** Since when somebody takes it into the box: no window sends it meanwhile. */ taken?: number; /** And which taking that is. */ by?: string }

/** Under a name of their own: an older page in another window would take one for a message that found no connection, and send it as such. */
export const KEPT = "held:";
let all: ReadonlyMap<string, Held> = new Map(), reads = 0;
const changed = new Set<() => void>();
const set = (next: ReadonlyMap<string, Held>): void => { all = next; for (const tell of changed) tell(); };
/** Looks what is held now. */
export async function read(): Promise<void> {
  const mine = ++reads, now = await keptUnder<Held>(KEPT);
  if (mine === reads) set(now);
}
void read();
onKept((key) => { if (key.startsWith(KEPT)) void read(); });

export const subscribe = (tell: () => void): (() => void) => { changed.add(tell); return () => { changed.delete(tell); }; };
export const held = (): ReadonlyMap<string, Held> => all;
/** Whether one is held for a pane, by `address|pane`. */
export const isHeldFor = (key: string): boolean => [...all.values()].some(({ address, pane }) => `${address}|${pane}` === key);

/** Whether it is kept: where that is not said in time, or is refused, it is not held, and its words stay where they are. */
export async function hold(item: Held): Promise<boolean> {
  const key = KEPT + item.request, writes = write(key, item), kept = await inTime(writes);
  if (kept) set(new Map([...all, [item.request, item]]));
  // it may come there after all
  else void writes.then((late) => { if (late) void write(key, undefined); });
  return kept === true;
}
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

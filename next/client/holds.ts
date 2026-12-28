import { inTime, keptUnder, onKept, write } from "./kept.ts";
import type { Sent } from "./outbox.ts";

export type Message = Extract<Sent["what"], { kind: "message" }>;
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

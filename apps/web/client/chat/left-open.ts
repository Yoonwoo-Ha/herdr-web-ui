import { createContext, useContext, useState } from "react";

/** The answer that this stands in, by its PC, its pane and its name in the record, or the one it has while it is written, and that as `hashOf` has it: no word of a chat is written down here. "": nobody comes back to it. */
export const Answer = createContext("");
/** Whether more of the text is still being written. */
export const Grows = createContext(false);

/** So many are kept of what somebody opened, the ones they came to last. */
const MOST = 300;
/** Keeps the last ones of these. */
export function keepLast<T>(all: Map<string, T>, name: string, one: T, most = MOST): void {
  all.delete(name);
  all.set(name, one);
  if (all.size > most) all.delete(all.keys().next().value!);
}

/** A text by its length and 53 bits made of all of it: whole files are not kept to know them again. */
export function hashOf(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const sign = text.charCodeAt(i);
    a = Math.imul(a ^ sign, 2_654_435_761);
    b = Math.imul(b ^ sign, 1_597_334_677);
  }
  a = Math.imul(a ^ (a >>> 16), 2_246_822_507) ^ Math.imul(b ^ (b >>> 13), 3_266_489_909);
  b = Math.imul(b ^ (b >>> 16), 2_246_822_507) ^ Math.imul(a ^ (a >>> 13), 3_266_489_909);
  return `${text.length}:${(b & 0x1fffff) * 2 ** 32 + (a >>> 0)}`;
}
/** The request, a UUID, of a message made of what has this `mark`: the same in each window that sends the same, and another where a letter, a comment or a file of it is another. */
export function requestFor(mark: string, text: string, files: readonly File[]): string {
  const all = JSON.stringify([mark, text, ...files.map(({ name, size, lastModified }) => [name, size, lastModified])]);
  const [a, b, c] = [0, 1, 2].map((turn) => (Number(hashOf(turn + all).split(":")[1]) % 2 ** 48).toString(16).padStart(12, "0")) as [string, string, string];
  return `${a.slice(0, 8)}-${a.slice(8)}-4${b.slice(0, 3)}-8${b.slice(3, 6)}-${c}`;
}

/** What somebody opened or folded, also over a reload of this window: a phone drops a page that is out of sight. */
const KEPT = "ovis:next-opened";
function kept(): [string, boolean][] {
  try {
    const all = JSON.parse(sessionStorage.getItem(KEPT) ?? "[]") as [string, boolean][];
    return all.filter(([name, open]) => typeof name === "string" && typeof open === "boolean");
  } catch { return []; /* what is there is not from here */ }
}
export const pressed = new Map<string, boolean>(kept());
let isNew = false;
export function press(name: string, open: boolean): void {
  if (pressed.get(name) !== open) isNew = true;
  keepLast(pressed, name, open);
}
const down = new Set<string>();
/** The answer that was written as `was` is in the record, where a page that is loaded anew finds it as `now`: what was opened in it goes along. */
export function putDown(was: string, now: string): void {
  if (down.has(was)) return;
  down.add(was);
  for (const [name, open] of [...pressed]) if (name.startsWith(`${was}|`)) { pressed.delete(name); press(`${now}${name.slice(was.length)}`, open); }
}
function save(): void {
  if (!isNew) return;
  isNew = false;
  try { sessionStorage.setItem(KEPT, JSON.stringify([...pressed])); } catch { /* until the page is closed */ }
}
for (const over of ["pagehide", "visibilitychange"]) globalThis.window?.addEventListener(over, save, true);
/** Whether this is open, as it was left for whoever comes back to its chat; `first` until somebody presses it. `name`: what it is called in its answer, or all of it. */
export function useOpened(name: string, first = false): [open: boolean, setOpen: (open: boolean) => void] {
  const answer = useContext(Answer), own = (): string => `${answer}|${hashOf(name)}`, [open, setOpen] = useState(() => answer ? pressed.get(own()) : undefined);
  return [open ?? first, (open) => { setOpen(open); if (answer) press(own(), open); }];
}

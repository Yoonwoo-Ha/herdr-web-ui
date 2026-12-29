import { afterAll, beforeEach, expect, it, spyOn } from "bun:test";

/**
 * As much of an IndexedDB as apps/web/client/kept.ts asks for: one that writes has the store alone, in the order of their
 * beginning, and what is asked in one is answered in a task of its own. The test does those tasks (`settles`), and no clock
 * has a part in it. `full`: a key for which there is no room. What a real browser does with a page that stands still is in
 * apps/web/ways/ways.ts.
 */
const kept = new Map<string, unknown>(), tasks: (() => void)[] = [];
let full: string | undefined, isHeld = false, open: Transaction[] = [];
class Transaction {
  oncomplete?: () => void;
  onabort?: () => void;
  readonly error = null;
  #asked: (() => void)[] = [];
  #changes = new Map<string, unknown>();
  #over = false;
  constructor(readonly mode: string) { open.push(this); tasks.push(this.goOn); }
  objectStore = () => ({ transaction: this, get: (key: string) => this.#ask(() => this.#changes.has(key) ? this.#changes.get(key) : kept.get(key)), put: (value: unknown, key: string) => this.#ask(() => { if (key === full) this.#end(false); else this.#changes.set(key, value); }), delete: (key: string) => this.#ask(() => { this.#changes.set(key, undefined); }) });
  commit = (): void => {};
  abort = (): void => { if (this.#over) throw new Error("InvalidStateError"); this.#end(false); };
  #ask(does: () => unknown): { result?: unknown; onsuccess?: () => void; onerror?: () => void } {
    const request: { result?: unknown; onsuccess?: () => void } = {};
    this.#asked.push(() => { request.result = does(); if (!this.#over) request.onsuccess?.(); });
    return request;
  }
  goOn = (): void => {
    if (this.#over || (open[0] !== this && (this.mode === "readwrite" || open.slice(0, open.indexOf(this)).some(({ mode }) => mode === "readwrite")))) return;
    if (isHeld && this.mode === "readwrite") return;
    const next = this.#asked.shift();
    if (next) next(); else this.#end(true);
    if (!this.#over) tasks.push(this.goOn);
  };
  #end(isDone: boolean): void {
    this.#over = true;
    if (isDone) for (const [key, value] of this.#changes) if (value === undefined) kept.delete(key); else kept.set(key, value);
    open = open.filter((one) => one !== this);
    tasks.push(() => { (isDone ? this.oncomplete : this.onabort)?.(); for (const one of open) one.goOn(); });
  }
}
/** Until nothing is left to be done, by the store or by whoever waits for it. */
async function settles(): Promise<void> {
  for (let isIdle = false; !isIdle;) {
    await new Promise((done) => setImmediate(done));
    isIdle = tasks.length === 0;
    tasks.shift()?.();
  }
}
const page = new EventTarget(), { addEventListener, indexedDB, BroadcastChannel } = globalThis;
globalThis.addEventListener = page.addEventListener.bind(page) as typeof addEventListener;
globalThis.BroadcastChannel = undefined!;
globalThis.indexedDB = { open: () => { const asked: { result: object; onsuccess?: () => void } = { result: { transaction: (_: string, mode: string) => new Transaction(mode) } }; tasks.push(() => asked.onsuccess?.()); return asked; } } as unknown as IDBFactory;
// what waits too long for the store goes on without it: here that is never so, however slow the machine is
const clock = spyOn(globalThis, "setTimeout").mockImplementation((() => 0) as unknown as typeof setTimeout);
const { write, writeAll } = await import("./kept.ts");
afterAll(() => { clock.mockRestore(); Object.assign(globalThis, { addEventListener, indexedDB, BroadcastChannel }); });
const leaves = (): void => { page.dispatchEvent(Object.assign(new Event("pagehide"), { persisted: true })); }, comesBack = (): void => { page.dispatchEvent(new Event("pageshow")); };
/** Whatever writes stands still in the store from here on, until it is let go. */
const holds = (): void => { isHeld = true; }, letsGo = (): void => { isHeld = false; for (const one of open) tasks.push(one.goOn); };
/** What it gives once all is done. */
const ends = async <T>(all: Promise<T>): Promise<T> => { await settles(); return all; };
const newer = (seen: Record<string, number>) => (key: string, now: unknown): boolean => ((now as { seen?: number } | undefined)?.seen ?? 0) <= seen[key]!;

beforeEach(() => { kept.clear(); full = undefined; isHeld = false; });

it("asks again in its old place for what a page that was left had to give up, and nothing older goes over what is newer", async () => {
  holds();
  const older = write("chat", "older", () => true);
  await settles();
  const later = write("chat", "newer", () => true);
  await settles();
  // the older one stands in the store, and the newer one waits behind it
  expect(open.length).toBe(1);
  leaves();
  await settles();
  letsGo();
  comesBack();
  expect([...await ends(Promise.all([older, later])), kept.get("chat")]).toEqual([true, true, "newer"]);
});

it("writes nothing of the PCs behind another thing as the page is left, and once somebody is back only what no other page knows better by then", async () => {
  kept.set("pc:gone", { seen: 5 });
  holds();
  const chat = write("chat", "read", () => true);
  await settles();
  const pcs = writeAll(new Map([["pc:", { seen: 7 }], ["pc:mini", { seen: 7 }], ["pc:gone", undefined]]), newer({ "pc:": 7, "pc:mini": 7, "pc:gone": 5 }));
  await settles();
  expect(open.length).toBe(1);
  leaves();
  letsGo();
  await settles();
  expect(kept.has("pc:")).toBe(false);
  // another page has heard from one of them, and has the other in its list again
  kept.set("pc:mini", { seen: 9 }).set("pc:gone", { seen: 8 });
  comesBack();
  expect(await ends(Promise.all([chat, pcs]))).toEqual([true, true]);
  expect(Object.fromEntries(kept)).toEqual({ "chat": "read", "pc:": { seen: 7 }, "pc:mini": { seen: 9 }, "pc:gone": { seen: 8 } });
});

it("forgets a PC that was removed and keeps the others though there is no room for one of them", async () => {
  kept.set("pc:gone", { seen: 5 });
  full = "pc:large";
  expect(await ends(writeAll(new Map<string, unknown>([["pc:large", { seen: 7 }], ["pc:", { seen: 7 }], ["pc:gone", undefined]]), newer({ "pc:large": 7, "pc:": 7, "pc:gone": 5 })))).toBe(false);
  expect(Object.fromEntries(kept)).toEqual({ "pc:": { seen: 7 } });
});

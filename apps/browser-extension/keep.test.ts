import { afterEach, expect, test } from "bun:test";
import { forgetsKey, has, keyFor, left } from "./keep.ts";

const globals = globalThis as Record<string, unknown>, before = ["indexedDB", "chrome"].map((name) => [name, globals[name]] as const);
afterEach(() => { for (const [name, was] of before) globals[name] = was; });

/** What stands on the disk, where `is.full` keeps nothing that was asked in the end. */
function disk() {
  const kept = new Map<string, unknown>(), is = { full: false };
  const done = <T>(result: T): object => { const asks: { result: T; onsuccess?: () => void } = { result }; queueMicrotask(() => asks.onsuccess?.()); return asks; };
  globals["indexedDB"] = { open: () => done({
    createObjectStore: () => undefined, close: () => undefined,
    transaction() {
      const later: (() => void)[] = [], one: { error?: Error; objectStore: () => object; oncomplete?: () => void; onabort?: () => void } = { objectStore: () => ({
        get: (name: string) => done(kept.get(name)),
        put: (key: unknown, name: string) => { later.push(() => { kept.set(name, key); }); return done(name); },
        delete: (name: string) => { later.push(() => { kept.delete(name); }); return done(undefined); },
      }) };
      setImmediate(() => {
        if (is.full && later.length > 0) { one.error = new Error("no space left"); one.onabort?.(); return; }
        for (const does of later) does();
        one.oncomplete?.();
      });
      return one;
    },
  }) };
  return { kept, is };
}

test("a key is one that is kept: where that came to nothing there is none, and the next one is another", async () => {
  const { kept, is } = disk();
  is.full = true;
  expect(await keyFor("home").then(() => "it did", (error: Error) => error.message)).toBe("no space left");
  is.full = false;
  const [one, same] = await Promise.all([keyFor("home"), keyFor("home")]);
  expect([one.key, kept.size, one.own.extractable]).toEqual([same.key, 1, false]);
  is.full = true;
  expect(await forgetsKey("home").then(() => "it did", (error: Error) => error.message)).toBe("no space left");
  // it stands there still, and is the same one
  expect((await keyFor("home")).key).toBe(one.key);
  is.full = false;
  await forgetsKey("home");
  expect([kept.size, (await keyFor("home")).key === one.key]).toEqual([0, false]);
});

test("a key that is forgotten while it is still being made is gone, and one that is asked for after that is the one that stays", async () => {
  const { kept } = disk();
  const late = keyFor("away");
  await forgetsKey("away");
  await late;
  expect(kept.size).toBe(0);
  const [one, , next] = await Promise.all([keyFor("away"), forgetsKey("away"), keyFor("away")]);
  expect([one.key === next.key, kept.get("away") === next]).toEqual([false, true]);
});

test("the next worker reads of each tab what the one before knew of it, and nothing of what nobody has written so", async () => {
  const all: Record<string, unknown> = {};
  globals["chrome"] = { storage: { session: { get: async (name: string) => ({ [name]: all[name] }), set: async (what: object) => { Object.assign(all, structuredClone(what)); } } } };
  expect(await left()).toEqual([]);
  const tabs = [{ id: 1, group: 5 }, { id: 2 }, { id: 3, group: 5, keeps: true as const }];
  await has(tabs);
  expect(await left()).toEqual(tabs);
  all["tabs"] = [1, 2];
  expect(await left()).toEqual([]);
});

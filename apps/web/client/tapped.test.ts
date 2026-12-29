import { afterEach, beforeEach, expect, it, setSystemTime } from "bun:test";
import { tapped } from "./tapped.ts";

const before = Object.getOwnPropertyDescriptor(globalThis, "caches"), files = new Map<string, string>();
beforeEach(() => {
  files.clear();
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: async () => ({ match: async (at: string) => files.has(at) ? new Response(files.get(at)) : undefined, delete: async (at: string) => files.delete(at) }) } });
});
afterEach(() => { setSystemTime(); if (before) Object.defineProperty(globalThis, "caches", before); else Reflect.deleteProperty(globalThis, "caches"); });
const taps = (): void => { files.set("/~tapped", JSON.stringify({ open: "/pane/a", at: Date.now() })); };

it("leads one of two windows that start at once to the alert, and nobody a while after the tap", async () => {
  taps();
  expect((await Promise.all([tapped(), tapped()])).filter(Boolean)).toEqual(["/pane/a"]);
  expect(await tapped()).toBeUndefined();
  taps();
  setSystemTime(Date.now() + 60_000);
  expect([await tapped(), files.size]).toEqual([undefined, 0]);
});

it("knows of no alert where the browser keeps nothing", async () => {
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { open: async () => { throw new DOMException("Not here", "SecurityError"); } } });
  expect(await tapped()).toBeUndefined();
});

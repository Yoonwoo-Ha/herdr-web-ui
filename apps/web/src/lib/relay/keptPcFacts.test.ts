import { afterEach, beforeEach, expect, it } from "bun:test";
import { OFFLINE_AFTER_MS } from "../../../../../next/bridge/lib/account/myPcs.ts";
import { dropKnownPcs } from "../account/knownPcs.ts";
import { dropKeptPcFacts, forgetOpenFailure, keepFinding, keepOpenFailure, keptFinding, keptOpenFailure } from "./keptPcFacts.ts";

const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() { return storage.size; },
  } });
});
afterEach(() => {
  if (descriptor) Object.defineProperty(globalThis, "localStorage", descriptor);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

const pc = "a".repeat(32);
const route = { server_public_key: "key", relay: "wss://relay.ovis.sh" };

it("forgets every PC's cached map when account facts are dropped, not other storage", () => {
  const first = `ovis:pc-links:${pc}`, second = `ovis:pc-links:${"b".repeat(32)}`;
  for (const key of [first, second, "other-setting"]) localStorage.setItem(key, "kept");
  dropKeptPcFacts();
  expect([first, second, "other-setting"].map(key => localStorage.getItem(key))).toEqual([null, null, "kept"]);
});

it("says a kept check only for the route it checked, a live session's for any, and neither once 15 minutes passed", () => {
  const at = Date.now();
  keepFinding(pc, { kind: "offline", reason: "pc", at }, route, at);
  expect(keptFinding(pc, route, at + 1)).toEqual({ kind: "offline", reason: "pc", at });
  expect(keptFinding(pc, { ...route, relay: "wss://relay-ap.ovis.sh" }, at + 1)).toBeUndefined();
  expect(keptFinding(pc, route, at + OFFLINE_AFTER_MS)).toBeUndefined();
  keepFinding(pc, { kind: "answered", route: "relay", relay: "wss://relay.ovis.sh", rttMs: 0 }, null, at);
  // the relay a check answered on stays the page's own: only what the row says is kept
  expect(keptFinding(pc, { ...route, relay: "wss://relay-ap.ovis.sh" }, at + 1)).toEqual({ kind: "answered", route: "relay", rttMs: 0 });
});

it("keeps a failed open until an open succeeds, and drops every kept fact with the account's PCs at sign-out", () => {
  const at = Date.now();
  keepOpenFailure(pc, "pc-unresponsive", at);
  expect(keptOpenFailure(pc, at + 1)).toBe("pc-unresponsive");
  forgetOpenFailure(pc);
  expect(keptOpenFailure(pc, at + 1)).toBeUndefined();
  keepOpenFailure(pc, "pc-unresponsive", at);
  keepFinding(pc, { kind: "answered", route: "relay", rttMs: 0 }, null, at);
  dropKnownPcs();
  expect([keptOpenFailure(pc, at + 1), keptFinding(pc, null, at + 1)]).toEqual([undefined, undefined]);
});

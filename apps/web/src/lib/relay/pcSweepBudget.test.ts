import { afterEach, beforeEach, expect, it } from "bun:test";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { checkPc, type ProbeTarget } from "../../../../../next/bridge/lib/relay/pcStatus.ts";
import { budgetedProbe } from "./pcSweepBudget.ts";
import { sweepLocks } from "./pcSweepLocks.fixture.ts";

const locks = Object.getOwnPropertyDescriptor(navigator, "locks");
const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
  Object.defineProperty(navigator, "locks", { configurable: true, value: sweepLocks() });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: () => null, removeItem() {}, setItem: () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); },
  } });
});
afterEach(() => {
  if (locks) Object.defineProperty(navigator, "locks", locks);
  else Reflect.deleteProperty(navigator, "locks");
  if (storage) Object.defineProperty(globalThis, "localStorage", storage);
  else Reflect.deleteProperty(globalThis, "localStorage");
});

it("skips a check whose start this browser cannot record, rather than calling the PC unreachable", async () => {
  const pair = generateKeyPair();
  const pc: ProbeTarget = { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay: "wss://relay.ovis.sh" };
  const sockets: string[] = [];
  const found = await budgetedProbe({ id: pc.server_id, rotate: true, allowRecent: false, live: () => true, signal: new AbortController().signal,
    relay: dial => checkPc(pc, { relay: url => dial(() => { sockets.push(url); throw new Error("no relay in this test"); }) }) });
  expect(found).toBeUndefined();
  expect(sockets).toEqual([]);
});

import { afterEach, expect, it, jest } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startBunRelay } from "../../../relay/bun.ts";
import { exportPublicKey, generateKeyPair, importPublicKey } from "../../../../packages/mux/relay-e2ee.ts";
import type { RelaySocket } from "../../../../packages/mux/relay-channel.ts";
import { PC_ANSWER_MS } from "../../../../packages/mux/relay-channel.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import type { CompletionTracker } from "../../panes/completion.ts";
import { handleMachineRequest } from "../../routes/machine-api.ts";
import { ACCOUNT_PC_CHECK_WINDOW_MS, ACCOUNT_PC_CHECKS_PER_WINDOW, MachineManager } from "./machines.ts";
import type { PushService } from "../notify/push-payload.ts";
import { loadRelayIdentity } from "../../relay/identity.ts";
import { RelayService } from "../../relay/service.ts";
import { bounded, deferred, relayFixture } from "../../relay/test-helpers.ts";

const ends: (() => void | Promise<void>)[] = [];
afterEach(async () => { jest.useRealTimers(); for (const end of ends.splice(0).reverse()) await end(); });

/** A relay that assigns the connection at once and never brings a PC: what a PC that does not answer looks like. */
class SilentRelay {
  binaryType: BinaryType = "arraybuffer";
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onopen: ((event: Event) => void) | null = null;
  closed: number | null = null;
  get readyState(): number { return this.closed === null ? 1 : 3; }
  send(): void {}
  close(code = 1000): void { if (this.closed === null) this.closed = code; }
}

it("waits as long for another PC of the account to answer as a device does, before it says nothing answered", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-account-pc-check-"));
  let assigned = false;
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("local offline"); }, { relaySocket: () => {
    const socket = new SilentRelay();
    queueMicrotask(() => { socket.onopen?.(new Event("open")); socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16) }) })); assigned = true; });
    return socket as unknown as RelaySocket;
  } });
  ends.push(async () => { await manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const key = generateKeyPair().publicKey;
  const pc = { server_id: deriveServerId(importPublicKey(exportPublicKey(key))), server_public_key: exportPublicKey(key), relay: "wss://relay.example", name: "Desk" };
  jest.useFakeTimers();
  let answer: unknown = null;
  void manager.checkAccountPcs([pc]).then((found) => { answer = found; });
  const deadline = Date.now() + 10_000;
  while (!assigned) { if (Date.now() > deadline) throw new Error("the relay was never asked"); await Promise.resolve(); jest.advanceTimersByTime(0); await new Promise((resolve) => setImmediate(resolve)); }
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  // past the 10 s it waited before, and short of what a device waits: still waiting
  jest.advanceTimersByTime(PC_ANSWER_MS - 1_000);
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
  expect(answer).toBeNull();
  jest.advanceTimersByTime(2_000);
  for (let turn = 0; turn < 50 && answer === null; turn++) await new Promise((resolve) => setImmediate(resolve));
  expect(answer).toEqual([{ server_id: pc.server_id, state: "offline" }]);
});

for (const action of ["status check after one second", "manual Add immediately"] as const) {
  it(`recovers an offline account PC through ${action}`, async () => {
    const source = mkdtempSync(join(tmpdir(), "ovis-account-pc-source-"));
    const target = mkdtempSync(join(tmpdir(), "ovis-account-pc-target-"));
    const relay = startBunRelay({ port: 0 });
    const origin = "wss://relay.test";
    const dial = (url: string): WebSocket => {
      const endpoint = new URL(url);
      return new WebSocket(`ws://127.0.0.1:${relay.port}${endpoint.pathname}${endpoint.search}`);
    };
    const synced = deferred<void>();
    const service = new RelayService({ stateDir: target, relay: origin, connect: (url) => {
      const socket = dial(url);
      socket.addEventListener("message", (event) => {
        if (typeof event.data === "string" && JSON.parse(event.data).type === "sync") synced.resolve();
      });
      return socket;
    }, direct: { addresses: () => [] } });
    const fixture = relayFixture(false, { stateDir: target, relay: service, accountOpensAll: true });
    const { server_id, public_key: server_public_key } = loadRelayIdentity(target);
    const pc = { server_id, server_public_key, relay: origin, name: "Desk" };
    const assigned = deferred<void>();
    let online = false;
    let now = 1_000_000;
    const manager = new MachineManager(source, {} as PushService, {} as CompletionTracker, async () => { throw new Error("local offline"); }, {
      now: () => now,
      relaySocket(url) {
        if (online) return dial(url);
        const socket: RelaySocket = {
          binaryType: "arraybuffer", readyState: 1, onclose: null, onerror: null, onmessage: null, close() {}, send() {},
        };
        queueMicrotask(() => {
          socket.onmessage?.(new MessageEvent("message", { data: JSON.stringify({ type: "assigned", connection_id: "ef".repeat(16) }) }));
          assigned.resolve();
        });
        return socket;
      },
    });
    ends.push(async () => {
      await manager.stop();
      await service.shutdown();
      await fixture.close();
      await relay.stop();
      rmSync(source, { recursive: true, force: true });
    });

    jest.useFakeTimers();
    const coldCheck = manager.checkAccountPcs([pc]);
    await assigned.promise;
    jest.advanceTimersByTime(PC_ANSWER_MS + 1);
    expect(await coldCheck).toEqual([{ server_id, state: "offline" }]);
    jest.useRealTimers();
    service.start();
    await bounded(synced.promise);
    online = true;

    if (action === "status check after one second") {
      now += 1_000;
      expect(await manager.checkAccountPcs([pc])).toEqual([{ server_id, state: "ready" }]);
    } else {
      expect(await manager.startAccountPc(pc)).toMatchObject({ ticket: expect.any(String) });
    }
  });
}

it("coalesces concurrent checks across tabs, reuses cached states within a minute, and caps relay probes per minute", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-account-pc-budget-"));
  let now = 1_000_000;
  const opened: string[] = [];
  const held: (() => void)[] = [];
  let holdNext = true;
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("local offline"); }, {
    now: () => now,
    relaySocket: (url) => {
      opened.push(url);
      const socket = new SilentRelay();
      const finish = () => { socket.onclose?.(new CloseEvent("close", { code: 1006 })); };
      if (holdNext) held.push(finish);
      else queueMicrotask(finish);
      return socket as unknown as RelaySocket;
    },
  });
  ends.push(async () => { await manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const makePc = (index: number) => {
    const key = generateKeyPair().publicKey;
    return { server_id: deriveServerId(importPublicKey(exportPublicKey(key))), server_public_key: exportPublicKey(key), relay: "wss://relay.example", name: `PC ${index}` };
  };
  const pcs = Array.from({ length: ACCOUNT_PC_CHECKS_PER_WINDOW + 4 }, (_, index) => makePc(index));

  // 4 concurrent tabs asking for the same PC open exactly 1 relay socket
  const concurrent = Promise.all([
    manager.checkAccountPcs([pcs[0]!]),
    manager.checkAccountPcs([pcs[0]!]),
    manager.checkAccountPcs([pcs[0]!]),
    manager.checkAccountPcs([pcs[0]!]),
  ]);
  for (let turn = 0; turn < 20 && held.length === 0; turn++) await Promise.resolve();
  expect(opened).toHaveLength(1);
  held.splice(0).forEach((resolve) => resolve());
  const results = await concurrent;
  for (const result of results) expect(result).toEqual([{ server_id: pcs[0]!.server_id, state: "unreachable" }]);

  // immediately repeating the same PC returns the cached result without opening a relay socket
  holdNext = false;
  const cached = await manager.checkAccountPcs([pcs[0]!]);
  expect(cached).toEqual([{ server_id: pcs[0]!.server_id, state: "unreachable" }]);
  expect(opened).toHaveLength(1);

  // asking for all remaining PCs across multiple tabs stays capped at ACCOUNT_PC_CHECKS_PER_WINDOW probes in the window
  await Promise.all([
    manager.checkAccountPcs(pcs.slice(1)),
    manager.checkAccountPcs(pcs.slice(1)),
  ]);
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);

  // once the minute window elapses, previously throttled PCs can probe fresh
  now += ACCOUNT_PC_CHECK_WINDOW_MS;
  await manager.checkAccountPcs([pcs[ACCOUNT_PC_CHECKS_PER_WINDOW]!]);
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW + 1);
});

it("keeps the probe budget and in-flight coalescing across window signer changes, reuses cached support in startAccountPc, and never returns expired states when throttled", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ovis-account-pc-r3-"));
  let now = 2_000_000;
  const opened: string[] = [];
  const held: (() => void)[] = [];
  let holdNext = true;
  const manager = new MachineManager(dir, {} as PushService, {} as CompletionTracker, async () => { throw new Error("local offline"); }, {
    now: () => now,
    relaySocket: (url) => {
      opened.push(url);
      const socket = new SilentRelay();
      const finish = () => { socket.onclose?.(new CloseEvent("close", { code: 1006 })); };
      if (holdNext) held.push(finish);
      else queueMicrotask(finish);
      return socket as unknown as RelaySocket;
    },
  });
  ends.push(async () => { await manager.stop(); rmSync(dir, { recursive: true, force: true }); });
  const makePc = (index: number) => {
    const key = generateKeyPair().publicKey;
    return { server_id: deriveServerId(importPublicKey(exportPublicKey(key))), server_public_key: exportPublicKey(key), relay: "wss://relay.example", name: `PC ${index}` };
  };
  const batch = Array.from({ length: ACCOUNT_PC_CHECKS_PER_WINDOW }, (_, index) => makePc(index));

  // 1. Start 8 in-flight checks, then switch the window signer: must NOT clear in-flight coalescing or rolling budget
  const firstSigner = manager.watchWindowSigns({ send() {}, close() {} }, "a".repeat(122));
  const pendingFirst = manager.checkAccountPcs(batch);
  for (let turn = 0; turn < 20 && held.length < ACCOUNT_PC_CHECKS_PER_WINDOW; turn++) await Promise.resolve();
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);
  // Switching signer triggers dropWindowPcs(); requesting the same 8 PCs again must open 0 new sockets
  const secondSigner = manager.watchWindowSigns({ send() {}, close() {} }, "b".repeat(122));
  const pendingSecond = manager.checkAccountPcs(batch);
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);
  held.splice(0).forEach((resolve) => resolve());
  await Promise.all([pendingFirst, pendingSecond]);
  firstSigner();
  secondSigner();

  // 2. A cached failure must not hide the exhausted budget from concurrent manual Adds.
  holdNext = false;
  const add = () => handleMachineRequest(new Request("https://app.example/api/machines/relay/account/start", {
    method: "POST", headers: { origin: "https://app.example", "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
    body: JSON.stringify({ pc: batch[0] }),
  }), manager, { readOnly: false, owner: true });
  for (const response of await Promise.all([add(), add(), add(), add()])) {
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(await response.json()).toMatchObject({ error: { code: "account_pc_throttled" } });
  }
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);

  // 3. Expired cache entry ("outdated") must NOT be returned as fresh when budget is exhausted,
  // and deferred responses include retry_after_ms so clients schedule automatic recovery when capacity returns.
  const outdatedPc = makePc(99);
  const outdatedKey = `${outdatedPc.server_id}\n${outdatedPc.server_public_key}\n${outdatedPc.relay}`;
  (manager as unknown as { accountPcCheckCache: Map<string, { state: string; at: number }> }).accountPcCheckCache.set(outdatedKey, { state: "outdated", at: now - ACCOUNT_PC_CHECK_WINDOW_MS - 1_000 });
  const throttled = await manager.checkAccountPcs([outdatedPc]);
  expect(throttled).toEqual([{ server_id: outdatedPc.server_id, state: "unreachable", retry_after_ms: ACCOUNT_PC_CHECK_WINDOW_MS }]);
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);

  // 4. An expired "ready" entry hitting a full probe budget in startAccountPc must throw `throttled` with retryAfterMs
  //    rather than falsely reporting an online PC as `offline`.
  const readyPc = makePc(100);
  const readyKey = `${readyPc.server_id}\n${readyPc.server_public_key}\n${readyPc.relay}`;
  (manager as unknown as { accountPcCheckCache: Map<string, { state: string; at: number }> }).accountPcCheckCache.set(readyKey, { state: "ready", at: now - ACCOUNT_PC_CHECK_WINDOW_MS - 1_000 });
  const startErr = await manager.startAccountPc(readyPc).then(() => null, (error: unknown) => error);
  expect(startErr).toMatchObject({ name: "AccountPcError", failure: "throttled", retryAfterMs: ACCOUNT_PC_CHECK_WINDOW_MS });
  expect(opened).toHaveLength(ACCOUNT_PC_CHECKS_PER_WINDOW);
});

import { expect, it, jest } from "bun:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { act, createElement, useEffect } from "react";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { RelayAdmissionTimeoutError } from "../../../../../packages/mux/relay-channel.ts";
import { useShellPcs, type ShellPcsDeps } from "../../components/ShellPcs.tsx";
import { openPage } from "../page.fixture.ts";
import { nativeTransport } from "../../../../../next/bridge/lib/transport.ts";
import { OtherPcs, otherPcId } from "./otherPcs.ts";
import type { PcFinding, ProbeTarget } from "../../../../../next/bridge/lib/relay/pcStatus.ts";
import { sweepLocks } from "./pcSweepLocks.fixture.ts";
import { createPcSweep } from "./pcSweepOpen.ts";
import type { RelayFailure } from "../../../../../next/bridge/lib/relay/shellState.ts";

function target(name: string) {
  const { publicKey } = generateKeyPair();
  return { name, server_id: deriveServerId(publicKey), public_key: bytesToHex(publicKey), server_public_key: exportPublicKey(publicKey), relay: "wss://relay.example" };
}

it("page: probes only in sight, opens the wanted PC, retries on schedule and reports the failed route", async () => {
  const delays = [2_000, 6_000];
  const desk = target("Desk"), away = target("Studio"), targets = [desk, away];
  const page = openPage();
  Object.defineProperty(page.window.navigator, "locks", { configurable: true, value: sweepLocks() });
  let hidden = true;
  Object.defineProperty(page.window.document, "hidden", { get: () => hidden });
  Object.defineProperty(page.window.document, "visibilityState", { get: () => hidden ? "hidden" : "visible" });
  const probes: string[] = [], opens: string[] = [];
  let answering = false;
  const probe = async (pc: ProbeTarget): Promise<PcFinding> => {
    probes.push(pc.server_id);
    return pc.server_id === desk.server_id ? { kind: "answered", route: "relay", rttMs: 1 } : { kind: "offline", reason: "pc" };
  };
  const cleanup: (() => void)[] = [];
  try {
    const pcs = new OtherPcs({
      open: async (id) => {
        opens.push(id);
        if (!answering) throw new RelayAdmissionTimeoutError("auth");
        return { ...nativeTransport, close: () => {}, fetch: async () => Response.json({}) };
      },
      events: (_id, _transport, events) => {
        events.machines([{ id: "local", kind: "local", name: "Desk", enabled: true, state: "connected", error: null, snapshot: null }]);
        return () => {};
      }, hidden: () => document.hidden,
      onVisibility: (fn) => { document.addEventListener("visibilitychange", fn); return () => document.removeEventListener("visibilitychange", fn); },
      setTimeout: (fn, ms) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
      storage: null, foldKey: (id) => id,
    });
    cleanup.push(() => pcs.dispose());
    const load = async (): Promise<ShellPcsDeps> => ({
      store: { list: async () => [], get: async () => undefined, remove: async () => {}, update: async () => { throw new Error("unexpected write"); } },
      keyIdOf: () => null, createPcSweep: (store, view, options) => createPcSweep(store, view, { ...options, probe }),
    });
    const directory = targets.map((pc) => ({ ...pc, open: true, off: false }));
    function PageList() {
      const view = useShellPcs(true, true, load, directory);
      useEffect(() => {
        pcs.setCandidates(view.pcs.map((pc) => ({ ...pc, relay: desk.relay, check: view.status.get(pc.server_id) })));
      });
      return null;
    }
    pcs.setInUse(otherPcId(desk.server_id));
    const failure = (): RelayFailure | undefined => pcs.failure(desk.server_id);
    const recheck = (): void => pcs.retry(desk.server_id);
    jest.useFakeTimers();
    await page.render(createElement(PageList));
    expect(probes).toEqual([]);
    expect(opens).toEqual([]);
    await act(async () => { hidden = false; page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    expect(probes).toEqual([desk.server_id, away.server_id]);
    expect(opens).toEqual([desk.server_id]);
    for (const [i, delay] of delays.entries()) {
      await act(async () => { jest.advanceTimersByTime(delay - 1); });
      expect(opens).toHaveLength(i + 1);
      await act(async () => { jest.advanceTimersByTime(1); });
      expect(opens).toEqual(Array<string>(i + 2).fill(desk.server_id));
    }
    expect(probes).toEqual([desk.server_id, away.server_id]);
    expect(failure()).toBe("pc-unresponsive");
    answering = true;
    await act(async () => { recheck(); });
    expect(opens).toEqual(Array<string>(4).fill(desk.server_id));
    expect(failure()).toBeUndefined();
  } finally {
    jest.useRealTimers();
    for (const stop of cleanup) stop();
    await page.close();
  }
});

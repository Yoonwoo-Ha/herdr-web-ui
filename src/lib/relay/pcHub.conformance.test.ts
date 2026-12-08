import { expect, it, jest, spyOn } from "bun:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { act, createElement, useEffect } from "react";
import { exportPublicKey, generateKeyPair } from "../../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../../shared/relay-server-proof.ts";
import { RelayAdmissionTimeoutError } from "../../../shared/relay-channel.ts";
import { useShellPcs, type ShellPcsDeps } from "../../components/ShellPcs.tsx";
import { readKeyPcs, useDesktopKeyPcs, type DesktopKeyPcs } from "../account/desktopPcs.ts";
import { desktopSignedIn } from "../account/desktopSignedIn.test-helpers.ts";
import { openPage } from "../page.fixture.ts";
import { nativeTransport } from "../transport.ts";
import { OtherPcs, otherPcId } from "./otherPcs.ts";
import { accountOpenablePcs } from "./pcPick.ts";
import type { PcFinding, ProbeTarget } from "./pcStatus.ts";
import { sweepLocks } from "./pcSweepLocks.fixture.ts";
import { createPcSweep } from "./pcSweep.ts";
import type { RelayFailure } from "./shellState.ts";

function target(name: string) {
  const { publicKey } = generateKeyPair();
  return { name, server_id: deriveServerId(publicKey), public_key: bytesToHex(publicKey), server_public_key: exportPublicKey(publicKey), relay: "wss://relay.example" };
}

// Same directory, handshake answers and unavailable transport. Only the transport's retry schedule differs.
it.each([
  { adapter: "page", delays: [2_000, 6_000] },
  { adapter: "desktop", delays: [10_000, 20_000] },
])("$adapter: probes only in sight, opens the wanted PC, retries on schedule and reports the failed route", async ({ adapter, delays }) => {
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
  let failure: () => RelayFailure | undefined;
  let recheck: () => void;
  const cleanup: (() => void)[] = [];
  try {
    if (adapter === "page") {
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
      failure = () => pcs.failure(desk.server_id);
      recheck = () => pcs.retry(desk.server_id);
      jest.useFakeTimers();
      await page.render(createElement(PageList));
    } else {
      const ago = new Date(Date.now() - 3 * 864e5).toISOString();
      const { deps } = await desktopSignedIn("hub-window", "fresh", () => targets.map((pc) => ({
        ...pc, label: pc.name, added_at: ago, admitted_at: ago, last_seen_at: new Date().toISOString(), new_until: null,
      })));
      await readKeyPcs(deps, "Desktop");
      const load = async () => ({ ...deps, openable: accountOpenablePcs, check: probe });
      const server = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = String(input).split("?")[0];
        if (path?.endsWith("/signs")) return new Response(new ReadableStream({ start(controller) {
          controller.enqueue(new TextEncoder().encode('{"ready":true}\n'));
        } }));
        if (path?.endsWith("/open")) {
          opens.push(JSON.parse(String(init?.body)).pc.server_id);
          if (answering) return Response.json({ machine: { id: `account-${desk.server_id}` } });
          throw new DOMException("open deadline", "TimeoutError");
        }
        throw new Error(`unexpected route ${path}`);
      }, { preconnect: globalThis.fetch.preconnect }));
      cleanup.push(() => server.mockRestore());
      let view: DesktopKeyPcs | undefined;
      function DesktopList() { view = useDesktopKeyPcs(true, true, load); return null; }
      failure = () => view?.failures.get(desk.server_id);
      recheck = () => view?.recheck(desk.server_id);
      jest.useFakeTimers();
      await page.render(createElement(DesktopList));
      expect(view?.pcs.map((pc) => pc.server_id)).toEqual([desk.server_id, away.server_id]);
    }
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
    // The page retries the session directly; the window first asks for a fresh answer, only from the failed PC.
    expect(probes).toEqual([desk.server_id, away.server_id, ...(adapter === "desktop" ? [desk.server_id, desk.server_id] : [])]);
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

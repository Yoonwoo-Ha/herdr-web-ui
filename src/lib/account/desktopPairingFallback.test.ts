import { expect, it, jest, spyOn } from "bun:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { act, createElement, useEffect } from "react";
import { bounded } from "../../../server/relay/test-helpers.ts";
import { windowPcId } from "../../../shared/machines.ts";
import { generateKeyPair } from "../../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../../shared/relay-server-proof.ts";
import { openPage } from "../page.fixture.ts";
import { ACCOUNT_READ_WAIT_MS } from "../relay/pcHub.ts";
import { accountOpenablePcs } from "../relay/pcPick.ts";
import { readKeyPcs, useDesktopKeyPcs, type KeyPcsDeps } from "./desktopPcs.ts";
import { desktopSignedIn } from "./desktopSignedIn.test-helpers.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "./myPcs.ts";

it.each([
  "open", "key refused", "old new-PC window", "before first heartbeat", "not_trusted", "directory read failed", "unlisted",
  "rejected read then refresh", "timed-out read then refresh", "unlisted then refresh",
] as const)(
  "desktop pairing fallback: %s uses only the post-refusal directory, at most once", async (result) => {
    const pair = generateKeyPair();
    const row = { server_id: deriveServerId(pair.publicKey), label: "Saved", public_key: bytesToHex(pair.publicKey),
      relay: "wss://relay.example", last_seen_at: new Date().toISOString(), added_at: new Date(0).toISOString() };
    const saved = { id: crypto.randomUUID(), relay: { server_id: row.server_id, relay: row.relay } };
    const retries = result === "rejected read then refresh" || result === "timed-out read then refresh";
    let refresh: { label: string; displayed: () => void } | undefined;
    let refreshLabel: string | undefined;
    let refused = false, reads = 0;
    const read = Promise.withResolvers<void>(), stream = Promise.withResolvers<void>(), offered = Promise.withResolvers<void>();
    const heldDevices = Promise.withResolvers<[]>();
    const verdict = Promise.withResolvers<void>(), refusalVisible = Promise.withResolvers<void>();
    const holdOpen = result === "open" || result === "key refused";
    let fallback = false, awaitRefusal = false;
    // every render's answer while the account's try is pending: the refusal must not show for even one of them
    const pendingRenders: boolean[] = [];
    const { deps } = await desktopSignedIn("pairing", "fresh", () => {
      if (!refused) return result === "open" ? [] : [row];
      if (refreshLabel !== undefined) {
        const label = refreshLabel;
        refreshLabel = undefined;
        return [{ ...row, label }];
      }
      reads++;
      read.resolve();
      switch (result) {
        case "unlisted then refresh":
        case "unlisted": return [];
        case "rejected read then refresh":
          if (reads === 1) throw new Error("read failed");
          return [{ ...row, relay: "wss://fresh.example" }];
        case "directory read failed": throw new Error("read failed");
        case "old new-PC window": return [{ ...row, new_until: new Date(Date.now() + 3_600_000).toISOString(), relay: "wss://fresh.example" }];
        case "before first heartbeat": return [{ ...row, last_seen_at: null, relay: "wss://fresh.example" }];
        case "not_trusted": return [{ ...row, public_key: null }];
        default: return [{ ...row, relay: "wss://fresh.example" }];
      }
    });
    const load = async (): Promise<KeyPcsDeps> => ({
      ...deps, openable: accountOpenablePcs,
      devices: () => result === "timed-out read then refresh" && refused && reads === 0 ? heldDevices.promise : deps.devices(),
      check: async () => ({ kind: "answered", route: "relay", rttMs: 1 }),
    });
    await readKeyPcs(deps, "Desktop");
    const opens: unknown[] = [];
    const fetched = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/signs?")) {
        stream.resolve();
        return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"ready":true}\n')); } }));
      }
      if (String(input).endsWith("/open")) {
        const body = JSON.parse(String(init?.body));
        opens.push([body.refused_pairing, body.pc.relay]);
        offered.resolve();
        if (holdOpen) await verdict.promise;
        return result === "open" || retries ? Response.json({ machine: { id: `account-${row.server_id}` } })
          : Response.json({ error: { code: "machine_unavailable", message: "second credential" } }, { status: 502 });
      }
      return new Response(null, { status: 404 });
    }, { preconnect: globalThis.fetch.preconnect }));
    const page = openPage();
    let recheck = () => {};
    // `opened`: the window PC the account-key open made, as the server lists it (absent once that connection ends)
    function Probe({ refusal, opened }: { refusal: boolean; opened?: "connecting" }) {
      const machine = { ...saved, state: refusal ? "error" as const : "connected" as const, ...(refusal ? { pairing_refused: true as const } : {}) };
      const openedRow = opened === undefined ? [] : [{ id: windowPcId(row.server_id), relay: saved.relay, state: opened }];
      const view = useDesktopKeyPcs(true, true, load, [machine, ...openedRow]);
      recheck = () => view.recheck(row.server_id);
      const replacing = view.fallbackFor(saved.id);
      fallback = replacing;
      if (refusal && holdOpen && !awaitRefusal && opened === undefined) pendingRenders.push(replacing);
      useEffect(() => {
        if (refusal && awaitRefusal && !replacing) refusalVisible.resolve();
      }, [refusal, opened, replacing]);
      useEffect(() => {
        if (refresh !== undefined && view.pcs.some(pc => pc.name === refresh?.label)) refresh.displayed();
      }, [view.pcs]);
      return null;
    }
    const refreshDirectory = async (label: string): Promise<void> => {
      const displayed = Promise.withResolvers<void>();
      refresh = { label, displayed: displayed.resolve };
      refreshLabel = label;
      await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_PCS_CHANGED_EVENT)); });
      await bounded(displayed.promise);
      await act(async () => {});
    };
    try {
      await page.render(createElement(Probe, { refusal: false }));
      await bounded(stream.promise);
      await act(async () => recheck());
      expect(opens).toEqual([]);
      refused = true;
      if (result === "timed-out read then refresh") jest.useFakeTimers();
      await page.render(createElement(Probe, { refusal: refused }));
      await bounded(read.promise);
      if (result === "timed-out read then refresh") {
        await act(async () => { jest.advanceTimersByTime(ACCOUNT_READ_WAIT_MS); });
        jest.useRealTimers();
      }
      const triesKey = result === "open" || result === "key refused" || result === "old new-PC window" || result === "before first heartbeat";
      if (triesKey) await bounded(offered.promise);
      if (holdOpen) {
        expect(fallback).toBe(true);
        expect(pendingRenders.length).toBeGreaterThan(0);
        expect(pendingRenders.every(Boolean)).toBe(true);
        awaitRefusal = result === "key refused";
        await act(async () => verdict.resolve());
        if (result === "open") {
          // the open answered before the server lists its window PC: still the account's try
          expect(fallback).toBe(true);
          await page.render(createElement(Probe, { refusal: true, opened: "connecting" }));
          expect(fallback).toBe(true);
          // that connection ends (the PC left the account): the saved pairing's refusal is what is true again
          awaitRefusal = true;
          await page.render(createElement(Probe, { refusal: true }));
        }
        await bounded(refusalVisible.promise);
        expect(fallback).toBe(false);
      }
      await act(async () => recheck());
      expect(reads).toBe(1);
      expect(opens).toEqual(triesKey ? [[saved.id, "wss://fresh.example"]] : []);
      if (retries || result === "unlisted then refresh") {
        await refreshDirectory("Refreshed");
        expect(reads).toBe(retries ? 2 : 1);
        if (retries) await bounded(offered.promise);
        await refreshDirectory("Refreshed again");
        await act(async () => recheck());
        expect(reads).toBe(retries ? 2 : 1);
        expect(opens).toEqual(retries ? [[saved.id, "wss://fresh.example"]] : []);
      }
    } finally {
      if (result === "timed-out read then refresh") jest.useRealTimers();
      heldDevices.resolve([]);
      verdict.resolve();
      await page.close();
      fetched.mockRestore();
    }
  },
);

import { expect, it, jest, spyOn } from "bun:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { act, createElement, useEffect } from "react";
import { bounded } from "../../../server/relay/test-helpers.ts";
import { generateKeyPair } from "../../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../../shared/relay-server-proof.ts";
import { openPage } from "../page.fixture.ts";
import { ACCOUNT_READ_WAIT_MS } from "../relay/pcHub.ts";
import { accountOpenablePcs } from "../relay/pcPick.ts";
import { readKeyPcs, useDesktopKeyPcs, type KeyPcsDeps } from "./desktopPcs.ts";
import { desktopSignedIn } from "./desktopSignedIn.test-helpers.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "./myPcs.ts";

it.each([
  "open", "key refused", "new_pc", "unconfirmed", "not_trusted", "stale_read", "unlisted",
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
    const { deps } = await desktopSignedIn("pairing", "fresh", () => {
      if (!refused) return [row];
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
        case "stale_read": throw new Error("read failed");
        case "new_pc": return [{ ...row, new_until: row.last_seen_at }];
        case "unconfirmed": return [{ ...row, last_seen_at: null }];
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
        return result === "open" || retries ? Response.json({ machine: { id: `account-${row.server_id}` } })
          : Response.json({ error: { code: "machine_unavailable", message: "second credential" } }, { status: 502 });
      }
      return new Response(null, { status: 404 });
    }, { preconnect: globalThis.fetch.preconnect }));
    const page = openPage();
    let recheck = () => {};
    function Probe({ refusal }: { refusal: boolean }) {
      const machine = { ...saved, state: "connected" as const, ...(refusal ? { pairing_refused: true as const } : {}) };
      const view = useDesktopKeyPcs(true, true, load, [machine]);
      recheck = () => view.recheck(row.server_id);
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
      const triesKey = result === "open" || result === "key refused";
      if (triesKey) await bounded(offered.promise);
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
      await page.close();
      fetched.mockRestore();
    }
  },
);

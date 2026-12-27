import { afterEach, expect, it, jest } from "bun:test";
import { heldPcCheck, sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { act, createElement } from "react";

import { within } from "../../../../packages/mux/relay-carrier.test-helpers.ts";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import type { RelayDevice, RelayDeviceStore } from "../../../../next/bridge/lib/relay/device.ts";
import type { AccountOtherPc } from "../lib/relay/otherPcs.ts";
import type { PcFinding, ProbeTarget } from "../../../../next/bridge/lib/relay/pcStatus.ts";
import { createPcSweep } from "../lib/relay/pcSweepOpen.ts";
import { keyIdOf } from "../../../../next/bridge/lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ACCOUNT_WAIT_MS, ShellPcs, useShellPcs, type ShellPcsDeps } from "./ShellPcs.tsx";

const pair = generateKeyPair();
const office = { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay: "wss://relay.ovis.sh", name: "Office" };

let page: Page | null = null;
let locks: ReturnType<typeof sweepLocks>;
function startPage(url?: string) {
  const opened = openPage(url);
  locks = sweepLocks();
  Object.defineProperty(opened.window.navigator, "locks", { configurable: true, value: locks });
  return opened;
}
afterEach(async () => { await page?.close(); page = null; });

type Held = ReturnType<typeof heldPcCheck>;

function hostedLoad(check: (target: ProbeTarget) => Promise<PcFinding>, devices: RelayDevice[] = [], onSweep?: () => void): () => Promise<ShellPcsDeps> {
  const saved: RelayDeviceStore = {
    list: async () => devices, get: async (id) => devices.find(pc => pc.server_id === id),
    remove: async () => {}, update: async () => { throw new Error("the list cannot change pairings"); },
  };
  return async () => ({
    store: saved, keyIdOf,
    createPcSweep: (store, view, options) => {
      const sweep = createPcSweep(store, view, { ...options, probe: check });
      const start = sweep.check;
      sweep.check = () => { onSweep?.(); return start(); };
      return sweep;
    },
  });
}

const accountRow = (pc: typeof office, off: boolean): AccountOtherPc => ({ server_id: pc.server_id, server_public_key: pc.server_public_key, name: pc.name, relay: pc.relay, open: false, off });

// Keep the same hook mounted when the account list arrives after the saved pairings.
function Hosted({ load, rows }: { load: () => Promise<ShellPcsDeps>; rows: readonly AccountOtherPc[] | null }) {
  return <ShellPcs {...useShellPcs(true, true, load, rows)} />;
}

function renderHosted(load: () => Promise<ShellPcsDeps>, rows: readonly AccountOtherPc[] | null): Promise<void> {
  return page!.render(<SettingsProvider><Hosted load={load} rows={rows} /></SettingsProvider>);
}

async function hostedList(held: Held, off: boolean): Promise<void> {
  await renderHosted(hostedLoad(async (target) => held.check(target)), [accountRow(office, off)]);
}

const row = () => page!.container.querySelector(`a[href="/s/${office.server_id}/"]`)?.closest("li") ?? null;
const said = () => ({ state: row()?.getAttribute("data-pc-state") ?? null, checkAgain: row()?.querySelector("button.shell-pc-check") !== null && row() !== null });

const cases: readonly (readonly [string, PcFinding, boolean, { readonly state: string; readonly checkAgain: boolean }])[] = [
  ["the PC answered", { kind: "answered", route: "relay", rttMs: 3 }, false, { state: "on", checkAgain: false }],
  ["the PC answered though the account has not heard from it lately", { kind: "answered", route: "relay", rttMs: 3 }, true, { state: "on", checkAgain: false }],
  ["the relay had nobody for it", { kind: "offline", reason: "pc", at: 1 }, false, { state: "off", checkAgain: true }],
  ["this device's relay failed while the account calls it off", { kind: "offline", reason: "relay", at: 1 }, true, { state: "off", checkAgain: true }],
  ["this device's relay failed", { kind: "offline", reason: "relay", at: 1 }, false, { state: "failed", checkAgain: true }],
  ["the relay turned this device away", { kind: "offline", reason: "refused", at: 1 }, false, { state: "failed", checkAgain: true }],
];

it.each(cases)("the hosted list says what every list says of an account PC when %s", async (_, found, off, expected) => {
  page = startPage();
  const held = heldPcCheck(office.server_id);
  await hostedList(held, off);
  await within(held.asked, "the hosted list to check the PC", 3_000);
  await act(async () => { held.answer(found); });
  // The hosted sweep retains no negative finding on the first path failure. Its next one publishes the failure.
  if (expected.state === "failed") {
    expect(said()).toEqual({ state: "unknown", checkAgain: true });
    await act(async () => { row()!.querySelector<HTMLButtonElement>(".shell-pc-check")!.click(); });
    expect(held.checks()).toBe(2);
    await act(async () => { held.answer(found); });
  }
  expect(said()).toEqual(expected);
});

it("the hosted list checks an account PC again on Check again, and keeps its row", async () => {
  page = startPage();
  const held = heldPcCheck(office.server_id);
  await hostedList(held, false);
  await within(held.asked, "the hosted list to check the PC", 3_000);
  await act(async () => { held.answer({ kind: "offline", reason: "relay", at: 1 }); });
  await act(async () => { row()!.querySelector<HTMLButtonElement>("button.shell-pc-check")!.click(); });
  expect(held.checks()).toBe(2);
  await act(async () => { held.answer({ kind: "answered", route: "relay", rttMs: 3 }); });
  expect(said()).toEqual({ state: "on", checkAgain: false });
});

it("says why a PC that answers its checks could not be opened in the sidebar, and opens it again on Check again", async () => {
  page = startPage();
  const asked: string[] = [];
  const view = (failures: ReadonlyMap<string, "pc-unresponsive">) => createElement(SettingsProvider, null, createElement(ShellPcs, {
    pcs: [{ server_id: office.server_id, name: office.name }], status: new Map([[office.server_id, { kind: "answered", route: "relay", rttMs: 3 } as const]]),
    accountOff: new Set<string>(), failures, recheck: (serverId: string) => { asked.push(serverId); },
  }));
  await page.render(view(new Map([[office.server_id, "pc-unresponsive"]])));
  expect({ ...said(), reason: row()?.querySelector(".shell-pc-reason")?.textContent ?? null }).toEqual({ state: "failed", checkAgain: true, reason: "Could not reach this machine" });
  expect(row()?.querySelector(".shell-pc-off")?.textContent).toBe("Could not reach this machineCheck again");
  await act(async () => { row()!.querySelector<HTMLButtonElement>("button.shell-pc-check")!.click(); });
  expect(asked).toEqual([office.server_id]);
  // with nothing failed, the same check reads as on
  await page.render(view(new Map()));
  expect({ ...said(), reason: row()?.querySelector(".shell-pc-reason") ?? null }).toEqual({ state: "on", checkAgain: false, reason: null });
});

it("says why an account PC does not open by the account key, over a session failure", async () => {
  page = startPage();
  const view = (reason: "not_trusted" | "no_key") => createElement(SettingsProvider, null, createElement(ShellPcs, {
    pcs: [{ server_id: office.server_id, name: office.name }], status: new Map([[office.server_id, { kind: "answered", route: "relay", rttMs: 3 } as const]]),
    accountOff: new Set<string>(), failures: new Map([[office.server_id, "pc-unresponsive" as const]]), recheck: () => {},
    reasons: new Map([[office.server_id, reason]]),
  }));
  const shown = () => ({ reason: row()?.getAttribute("data-pc-reason") ?? null, says: row()?.querySelector(".shell-pc-reason")?.textContent ?? null,
    checkAgain: [...row()?.querySelectorAll("button.shell-pc-check") ?? []].some((button) => button.textContent === "Check again") });
  await page.render(view("not_trusted"));
  // no session is tried for it, so the session failure is not its word; it answers its check, so no Check again
  expect(shown()).toEqual({ reason: "not_trusted", says: "Not approved for this device", checkAgain: false });
  await page.render(view("no_key"));
  expect(shown()).toEqual({ reason: "no_key", says: "Sign in again", checkAgain: false });
});

it("never checks the PC whose page this is, which the page is connecting to", async () => {
  const other = generateKeyPair();
  const studio = { server_id: deriveServerId(other.publicKey), server_public_key: exportPublicKey(other.publicKey), relay: office.relay, name: "Studio" };
  page = startPage(`http://localhost/s/${office.server_id}/`);
  const checked: string[] = [];
  const asked = Promise.withResolvers<void>();
  await renderHosted(hostedLoad(async (target) => { checked.push(target.server_id); asked.resolve(); return { kind: "answered", route: "relay", rttMs: 3 }; }), [accountRow(office, false), accountRow(studio, false)]);
  await within(asked.promise, "the other PC to be checked", 3_000);
  await act(async () => { await locks.released(); });
  expect(checked).toEqual([studio.server_id]);
});

it.each([["arrives before the deadline", true], ["never answers", false]] as const)(
  "checks saved pairings once when the account %s", async (_when, arrives) => {
    page = startPage();
    const own = generateKeyPair();
    const signing = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    const home: RelayDevice = { server_id: deriveServerId(own.publicKey), device_id: "1", private_key: signing.privateKey, public_spki: "fixture", label: "Phone", server_public_key: exportPublicKey(own.publicKey), relay: office.relay, name: "Home" };
    const checked: string[] = [];
    const expected = arrives ? [home.server_id, office.server_id] : [home.server_id];
    let loads = 0;
    let sweeps = 0;
    const deps = hostedLoad(async ({ server_id }) => {
      checked.push(server_id);
      return { kind: "answered", route: "relay", rttMs: 3 };
    }, [home], () => { sweeps++; });
    const load = () => { loads++; return deps(); };
    jest.useFakeTimers();
    try {
      await renderHosted(load, null);
      expect(loads).toBe(1);
      await act(async () => { jest.advanceTimersByTime(ACCOUNT_WAIT_MS - 1); });
      expect(sweeps).toBe(0);
      expect(checked).toEqual([]);
      if (arrives) await renderHosted(load, [accountRow(office, false)]);
      else await act(async () => { jest.advanceTimersByTime(1); });
      await act(async () => { await locks.released(); });
      expect([...checked].sort()).toEqual([...expected].sort());
      // A second sweep can skip both recent probes, so count starts even when the network stays quiet.
      if (arrives) {
        await act(async () => { jest.advanceTimersByTime(1); });
        expect(checked).toHaveLength(2);
      }
      expect(sweeps).toBe(1);
      expect(loads).toBe(1);
    } finally { jest.useRealTimers(); }
  },
);

const sessionLink = (status: PcFinding, failure: "pc-unresponsive" | "needs-update") => page!.render(createElement(SettingsProvider, null, createElement(ShellPcs, {
    pcs: [office], status: new Map([[office.server_id, status]]), failures: new Map([[office.server_id, failure]]), accountOff: new Set<string>(), recheck: () => {},
  })));
it("shows a definitive off check instead of a kept session failure", async () => {
  page = startPage();
  await sessionLink({ kind: "offline", reason: "pc", at: 1 }, "pc-unresponsive");
  expect([said(), row()?.querySelector(".shell-pc-reason")?.textContent]).toEqual([{ state: "off", checkAgain: true }, undefined]);
});
it("can recheck a version failure on a link that answered its probe", async () => {
  page = startPage();
  await sessionLink({ kind: "answered", route: "relay", rttMs: 3 }, "needs-update");
  expect(said()).toEqual({ state: "update", checkAgain: true });
});

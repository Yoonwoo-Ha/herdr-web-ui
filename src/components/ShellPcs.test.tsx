import { afterEach, expect, it, jest } from "bun:test";
import { sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { act, createElement } from "react";

import { bounded } from "../../server/relay/test-helpers.ts";
import { exportPublicKey, generateKeyPair } from "../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../shared/relay-server-proof.ts";
import { useDesktopKeyPcs, type KeyPcsDeps } from "../lib/account/desktopPcs.ts";
import { desktopSignedIn } from "../lib/account/desktopSignedIn.test-helpers.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import type { RelayDevice, RelayDeviceStore } from "../lib/relay/device.ts";
import type { AccountOtherPc } from "../lib/relay/otherPcs.ts";
import type { PcFinding, ProbeTarget } from "../lib/relay/pcStatus.ts";
import { createPcSweep } from "../lib/relay/pcSweep.ts";
import { keyIdOf } from "../lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { ACCOUNT_WAIT_MS, ShellPcs, useShellPcs, type ShellPcsDeps } from "./ShellPcs.tsx";

const pair = generateKeyPair();
const office = { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), relay: "wss://relay.ovis.sh", name: "Office" };

let page: Page | null = null;
afterEach(async () => { await page?.close(); page = null; });

/** One check of `office`, held until the test answers it. */
function heldCheck() {
  const asked = Promise.withResolvers<void>();
  const unanswered: ((found: PcFinding) => void)[] = [];
  let checks = 0;
  return {
    // a list that never checks the PC fails here, inside the test's own time
    asked: bounded(asked.promise, 3_000),
    checks: () => checks,
    answer: (found: PcFinding) => { const reply = unanswered.shift(); if (reply === undefined) throw new Error("no check is waiting"); reply(found); },
    check: (target: Pick<ProbeTarget, "server_id">): Promise<PcFinding> => {
      if (target.server_id !== office.server_id) throw new Error(`checked ${target.server_id}`);
      checks += 1;
      asked.resolve();
      const reply = Promise.withResolvers<PcFinding>();
      unanswered.push(reply.resolve);
      return reply.promise;
    },
  };
}

type Held = ReturnType<typeof heldCheck>;

/** The desktop app's list: the account read through its own sign-in key, as useDesktopKeyPcs lists and checks it. */
async function desktopList(held: Held, off: boolean): Promise<void> {
  const { deps } = await desktopSignedIn("parity-desk", "fresh");
  const load = async (): Promise<KeyPcsDeps> => ({ ...deps, openable: () => [{ ...office, ...(off ? { off: true as const } : {}) }], check: held.check });
  function Desktop() { return createElement(ShellPcs, useDesktopKeyPcs("links", true, load)); }
  await page!.render(createElement(SettingsProvider, null, createElement(Desktop)));
}

/** The sidebar's own pairings (none here) and sweep, its checks answered by `check`. */
function hostedLoad(check: (target: ProbeTarget) => Promise<PcFinding>): () => Promise<ShellPcsDeps> {
  const nothingSaved: RelayDeviceStore = {
    list: async () => [], get: async () => undefined,
    remove: async () => {}, update: async () => { throw new Error("the list cannot change pairings"); },
  };
  return async () => ({ store: nothingSaved, createPcSweep: (store, view, options) => createPcSweep(store, view, { ...options, probe: check }), keyIdOf });
}

const accountRow = (pc: typeof office, off: boolean): AccountOtherPc => ({ server_id: pc.server_id, server_public_key: pc.server_public_key, name: pc.name, relay: pc.relay, open: false, off });

/** The hosted app's list on a PC's page: the account's rows as OtherPcs read them (null: not read yet), checked by the sidebar's own sweep. */
async function renderHosted(load: () => Promise<ShellPcsDeps>, rows: readonly AccountOtherPc[] | null): Promise<void> {
  Object.defineProperty(page!.window.navigator, "locks", { configurable: true, value: sweepLocks() });
  function Hosted() { return createElement(ShellPcs, useShellPcs(true, true, load, rows)); }
  await page!.render(createElement(SettingsProvider, null, createElement(Hosted)));
}

async function hostedList(held: Held, off: boolean): Promise<void> {
  await renderHosted(hostedLoad(async (target) => held.check(target)), [accountRow(office, off)]);
}

const surfaces = { desktop: desktopList, hosted: hostedList } as const;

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

for (const [name, list] of Object.entries(surfaces)) {
  it.each(cases)(`the ${name} list says what every list says of an account PC when %s`, async (_, found, off, expected) => {
    page = openPage();
    const held = heldCheck();
    await list(held, off);
    await held.asked;
    await act(async () => { held.answer(found); });
    await act(async () => {});
    // The hosted sweep retains no negative finding on the first path failure. Its next one publishes the failure.
    if (name === "hosted" && expected.state === "failed") {
      expect(said()).toEqual({ state: "unknown", checkAgain: true });
      await act(async () => { row()!.querySelector<HTMLButtonElement>(".shell-pc-check")!.click(); });
      expect(held.checks()).toBe(2);
      await act(async () => { held.answer(found); });
    }
    expect(said()).toEqual(expected);
  });
}

it.each(Object.entries(surfaces))("the %s list checks an account PC again on Check again, and keeps its row", async (_, list) => {
  page = openPage();
  const held = heldCheck();
  await list(held, false);
  await held.asked;
  await act(async () => { held.answer({ kind: "offline", reason: "relay", at: 1 }); });
  await act(async () => {});
  await act(async () => { row()!.querySelector<HTMLButtonElement>("button.shell-pc-check")!.click(); });
  expect(held.checks()).toBe(2);
  await act(async () => { held.answer({ kind: "answered", route: "relay", rttMs: 3 }); });
  await act(async () => {});
  expect(said()).toEqual({ state: "on", checkAgain: false });
});

it("says why a PC that answers its checks could not be opened in the sidebar, and opens it again on Check again", async () => {
  page = openPage();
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
  page = openPage();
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
  page = openPage(`http://localhost/s/${office.server_id}/`);
  const checked: string[] = [];
  const asked = Promise.withResolvers<void>();
  await renderHosted(hostedLoad(async (target) => { checked.push(target.server_id); asked.resolve(); return { kind: "answered", route: "relay", rttMs: 3 }; }), [accountRow(office, false), accountRow(studio, false)]);
  await bounded(asked.promise, 3_000);
  await act(async () => {});
  expect(checked).toEqual([studio.server_id]);
});

it("starts its first sweep once the account's PCs are read, so they share its minute with this device's pairings", async () => {
  page = openPage();
  const own = generateKeyPair();
  const signing = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const home: RelayDevice = { server_id: deriveServerId(own.publicKey), device_id: "1", private_key: signing.privateKey, public_spki: "fixture", label: "Phone", server_public_key: exportPublicKey(own.publicKey), relay: office.relay, name: "Home" };
  const store: RelayDeviceStore = {
    list: async () => [home], get: async (id) => (id === home.server_id ? home : undefined),
    remove: async () => {}, update: async () => { throw new Error("the list cannot change pairings"); },
  };
  const checked: string[] = [];
  const both = Promise.withResolvers<void>();
  const loaded = Promise.withResolvers<void>();
  const load = async (): Promise<ShellPcsDeps> => {
    loaded.resolve();
    return { store, keyIdOf, createPcSweep: (s, view, options) => createPcSweep(s, view, { ...options, probe: async (target) => {
      checked.push(target.server_id);
      if (checked.includes(home.server_id) && checked.includes(office.server_id)) both.resolve();
      return { kind: "answered", route: "relay", rttMs: 3 };
    } }) };
  };
  await renderHosted(load, null);
  await bounded(loaded.promise, 3_000);
  await act(async () => {});
  expect(checked).toEqual([]);
  await renderHosted(load, [accountRow(office, false)]);
  await bounded(both.promise, 3_000);
  await act(async () => {});
  expect([...checked].sort()).toEqual([home.server_id, office.server_id].sort());
});

it("checks this device's own pairings after a while even when the account's read never ends", async () => {
  page = openPage();
  const own = generateKeyPair();
  const signing = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const home: RelayDevice = { server_id: deriveServerId(own.publicKey), device_id: "1", private_key: signing.privateKey, public_spki: "fixture", label: "Phone", server_public_key: exportPublicKey(own.publicKey), relay: office.relay, name: "Home" };
  const store: RelayDeviceStore = {
    list: async () => [home], get: async (id) => (id === home.server_id ? home : undefined),
    remove: async () => {}, update: async () => { throw new Error("the list cannot change pairings"); },
  };
  const checked: string[] = [];
  const asked = Promise.withResolvers<void>();
  const loaded = Promise.withResolvers<void>();
  const load = async (): Promise<ShellPcsDeps> => {
    loaded.resolve();
    return { store, keyIdOf, createPcSweep: (s, view, options) => createPcSweep(s, view, { ...options, probe: async (target) => { checked.push(target.server_id); asked.resolve(); return { kind: "answered", route: "relay", rttMs: 3 }; } }) };
  };
  jest.useFakeTimers();
  try {
    await renderHosted(load, null);
    await loaded.promise;
    await act(async () => {});
    await act(async () => { jest.advanceTimersByTime(ACCOUNT_WAIT_MS - 1); });
    expect(checked).toEqual([]);
    await act(async () => { jest.advanceTimersByTime(1); });
    await asked.promise;
    expect(checked).toEqual([home.server_id]);
  } finally { jest.useRealTimers(); }
});

const sessionLink = (status: PcFinding, failure: "pc-unresponsive" | "needs-update") => page!.render(createElement(SettingsProvider, null, createElement(ShellPcs, {
    pcs: [office], status: new Map([[office.server_id, status]]), failures: new Map([[office.server_id, failure]]), accountOff: new Set<string>(), recheck: () => {},
  })));
it("shows a definitive off check instead of a kept session failure", async () => {
  page = openPage();
  await sessionLink({ kind: "offline", reason: "pc", at: 1 }, "pc-unresponsive");
  expect([said(), row()?.querySelector(".shell-pc-reason")?.textContent]).toEqual([{ state: "off", checkAgain: true }, undefined]);
});
it("can recheck a version failure on a link that answered its probe", async () => {
  page = openPage();
  await sessionLink({ kind: "answered", route: "relay", rttMs: 3 }, "needs-update");
  expect(said()).toEqual({ state: "update", checkAgain: true });
});

import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, useSyncExternalStore } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { RelayDevice } from "../../../../packages/mux/relay-device.ts";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { MuxProtocolError } from "../../../../packages/mux/relay-mux.ts";
import type { AppActions } from "../lib/actions.ts";
import { sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { indexedDeviceStore } from "../../../../next/bridge/lib/relay/device.ts";
import { installOtherPcs, otherPcId, OtherPcs, type OtherPcTransport } from "../lib/relay/otherPcs.ts";
import * as probes from "../../../../next/bridge/lib/relay/pcStatus.ts";
import type { PcFinding } from "../../../../next/bridge/lib/relay/pcStatus.ts";
import { readRemovals } from "../../../../next/bridge/lib/relay/removedPcs.ts";
import { keyIdOf } from "../../../../next/bridge/lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineSidebar } from "./MachineSidebar.tsx";
import { PagePcs, useMachineRow } from "./PagePcs.tsx";

const noop = () => {};
const actions = new Proxy({}, { get: () => noop }) as AppActions;
let page: Page;
beforeEach(() => { page = openPage(); Object.defineProperty(page.window.navigator, "locks", { configurable: true, value: sweepLocks() }); });
afterEach(() => page.close());

async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`still not so after 4 s: ${what}`);
    await act(() => Bun.sleep(25));
  }
}

/** Every word the sidebar says of the paired PC `Desk`, as a tree's header or as its link row. */
const deskWords = () => [...page.container.querySelectorAll('[aria-label="PC Desk"] .machine-state-word, .shell-pc')]
  .filter((el) => el.matches(".machine-state-word") || el.querySelector(".shell-pc-name")?.textContent === "Desk")
  .map((el) => el.matches(".shell-pc") ? el.querySelector(".shell-pc-off > span:first-child")?.textContent : el.textContent);

/**
 * The hosted page of a PC with one other PC paired, `Desk`, whose tree was left open on an earlier page (its kept fold),
 * as a phone app's page loads after an update: the page's check of Desk answers, as a PC that runs does.
 */
async function hosted(open: () => Promise<OtherPcTransport>, kept: (pc: string) => void = noop) {
  const key = exportPublicKey(generateKeyPair().publicKey);
  const pc = keyIdOf(key)!;
  kept(pc);
  const desk = { server_id: pc, device_id: "dev", server_public_key: key, relay: "wss://relay.example", name: "Desk", label: "this device" } as unknown as RelayDevice;
  page.window.history.replaceState({}, "", `/s/${"c".repeat(32)}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const list = spyOn(indexedDeviceStore, "list").mockResolvedValue([desk]);
  const get = spyOn(indexedDeviceStore, "get").mockImplementation(async (id) => id === pc ? desk : undefined);
  const state = { checks: 0, opens: 0 };
  const answered: PcFinding = { kind: "answered", route: "relay", rttMs: 9 };
  const check = spyOn(probes, "checkPc").mockImplementation(async () => { state.checks += 1; return answered; });
  const folds = new Map([[otherPcId(pc), "0"]]);
  let others: OtherPcs | null = null;
  const load = async () => {
    others?.dispose();
    others = new OtherPcs({
      open: () => { state.opens += 1; return open(); },
      events: () => noop,
      hidden: () => false, onVisibility: () => noop, setTimeout: (run) => { queueMicrotask(run); return noop; },
      storage: { getItem: (name) => folds.get(name) ?? null, setItem: (name, value) => { folds.set(name, value); } }, foldKey: (id) => id,
    });
    installOtherPcs(others);
    const current = others;
    function Hosted() {
      const rows = useSyncExternalStore(current.subscribe, current.rows);
      return <PagePcs shown><MachineSidebar machines={[...rows]} actions={actions} selectedMachineId="local" selectedPaneId={null}
        activity={{ seqs: () => new Map(), status: () => undefined }} onSelect={noop} onNew={noop} onUsageLogin={noop} /></PagePcs>;
    }
    await page.render(null);
    await page.render(<SettingsProvider><Hosted /></SettingsProvider>);
  };
  await load();
  return {
    pc, state, load, others: () => others!,
    done: async () => { await page.render(null); others?.dispose(); installOtherPcs(null); check.mockRestore(); get.mockRestore(); list.mockRestore(); },
  };
}

const refused = () => Promise.reject(new MuxProtocolError("auth_failed", "this device is not paired"));

it("a PC that removed this device on an older version reads Removed after the update, and nothing opens it by itself", async () => {
  // what the front page of an older version kept when the PC turned this device away (shellState.markRemovedPc)
  const fixture = await hosted(refused, (pc) => window.localStorage.setItem("ovis-removed-pcs", JSON.stringify({ [pc]: "removed" })));
  try {
    await until(() => fixture.state.checks > 0 && deskWords().includes("Removed"), "Desk reads Removed once its check answered");
    expect(deskWords()).not.toContain("On");
    expect(fixture.state.opens).toBe(0);
  } finally { await fixture.done(); }
});

it("a PC this device opens again is no longer removed: a pressed Check again that gets in ends the removal", async () => {
  const transport = { route: "relay", close: noop, fetch: async () => Response.json({}) } as unknown as OtherPcTransport;
  const fixture = await hosted(async () => transport, (pc) => window.localStorage.setItem("ovis:removed-pcs", JSON.stringify([{ server_id: pc, account: null, why: "revoked", at: 1 }])));
  try {
    await until(() => fixture.state.checks > 0 && deskWords().includes("Removed"), "Desk reads Removed once its check answered");
    expect(fixture.state.opens).toBe(0);
    // what the link row's Check again or its page does: this device opens the PC itself, and the PC lets it in
    await act(async () => { fixture.others().retry(fixture.pc); });
    await until(() => readRemovals().length === 0, "the removal ended once the PC let this device in");
    expect(fixture.state.opens).toBeGreaterThan(0);
  } finally { await fixture.done(); }
});

it("a tree another PC's server holds to a PC that removed this device says what its session says, not Removed", async () => {
  const pc = "d".repeat(32);
  window.localStorage.setItem("ovis:removed-pcs", JSON.stringify([{ server_id: pc, account: null, why: "revoked", at: 1 }]));
  const served = { id: "m1", name: "Desk", kind: "relay", relay: { server_id: pc, relay: "wss://relay.example" }, server_id: pc, state: "connected", enabled: true, error: null, snapshot: null } as unknown as Machine;
  let words: string[] = [];
  function Probe() {
    const rowOf = useMachineRow();
    words = [rowOf(served).word, rowOf({ ...served, id: otherPcId(pc) }).word];
    return null;
  }
  await page.render(<SettingsProvider><PagePcs shown={false}><Probe /></PagePcs></SettingsProvider>);
  expect(words).toEqual(["on", "removed"]);
});

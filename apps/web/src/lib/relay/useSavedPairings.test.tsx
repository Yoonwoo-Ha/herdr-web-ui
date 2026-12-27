/**
 * This browser's saved pairings as a mounted page follows them. Two surfaces read them, Settings' PC rows (Remove PC) and
 * the trees of the other PCs (browserPcs), and both hold to the same rules: every case here runs on each.
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { act } from "react";

import { MyPcRows } from "../../components/SettingsDevicesPage.tsx";
import { resetLegacyRelayMigration, useBrowserTrees } from "../account/browserPcs.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "../../../../../next/bridge/lib/account/myPcs.ts";
import { openPage, type Page } from "../page.fixture.ts";
import { SettingsProvider } from "../settings.ts";
import { until } from "../test-helpers.ts";
import { nativeTransport, setTransport } from "../../../../../next/bridge/lib/transport.ts";
import { ACCOUNT_SIGN_OUT_EVENT } from "../../../../../packages/account/service.ts";
import { ACCOUNT_SESSION_EVENT } from "../../../../../packages/account/store.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { indexedDeviceStore, notifySavedDeviceWrite, SAVED_PCS_CHANGED_EVENT, type RelayDevice } from "../../../../../next/bridge/lib/relay/device.ts";
import { otherPcId, OtherPcs, type OtherPcCandidate } from "./otherPcs.ts";

const PC = "b".repeat(32);
const paired: RelayDevice = {
  server_id: PC, server_public_key: "key", relay: "wss://relay.example", name: "Den", label: "Browser",
  device_id: "device-1", public_spki: "spki-1", private_key: {} as CryptoKey,
};
const noop = (): void => {};

/** One read of the saved pairings, answered by the test. */
interface Read { answer(rows: readonly RelayDevice[]): Promise<void>; fail(): Promise<void> }

let page: Page;
let reads: Read[];
let hidden: boolean;
let undo: (() => void)[];

beforeEach(() => {
  page = openPage();
  reads = [];
  hidden = false;
  undo = [];
  Object.defineProperty(page.window.document, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
  const list = spyOn(indexedDeviceStore, "list").mockImplementation(() => {
    const read = Promise.withResolvers<RelayDevice[]>();
    reads.push({
      answer: (rows) => act(async () => { read.resolve([...rows]); }),
      fail: () => act(async () => { read.reject(new Error("IndexedDB is unavailable")); }),
    });
    return read.promise;
  });
  resetLegacyRelayMigration();
  setTransport({ ...nativeTransport, fetch: async () => Response.json({ pcs: [], complete: true }) });
  undo.push(() => list.mockRestore(), () => setTransport(nativeTransport), resetLegacyRelayMigration);
});

afterEach(async () => {
  await page.close();
  for (const back of undo.reverse()) back();
});

const fire = (name: string) => act(async () => { page.window.dispatchEvent(new page.window.Event(name)); });
const visibility = (now: "hidden" | "visible") => act(async () => {
  hidden = now === "hidden";
  page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
});
/** the reads asked for since the last call */
const taken = (): Read[] => reads.splice(0);

/** Settings' row of that PC, which offers Remove PC only for a saved pairing. */
async function rows(): Promise<() => boolean> {
  const machine = { id: otherPcId(PC), kind: "relay", name: "Den", enabled: true, state: "connected", snapshot: null, error: null, server_id: PC } as unknown as Machine;
  await page.render(<SettingsProvider><MyPcRows machines={[machine]} accountPcs={null} onAccountChanged={noop} relayKey="" watching={false} /></SettingsProvider>);
  return () => page.container.querySelector(".devices-row-menu") !== null;
}

const given: OtherPcCandidate[][] = [];
const noMachines: Machine[] = [];
const noRemovals: never[] = [];

/** The other PCs' trees, which list that PC only for a saved pairing: no account is signed in. */
async function trees(): Promise<() => boolean> {
  const others = new OtherPcs({ open: async () => { throw new Error("a folded tree opens nothing"); }, events: () => noop,
    hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (key) => key });
  undo.push(() => others.dispose());
  given.length = 0;
  const setCandidates = others.setCandidates.bind(others);
  others.setCandidates = (next) => { given.push([...next]); setCandidates(next); };
  function Trees() {
    useBrowserTrees(others, null, noMachines, "own-pc", noRemovals, true, noop);
    return null;
  }
  await page.render(<Trees />);
  return () => others.rows().some((row) => row.id === otherPcId(PC));
}

describe.each([["Settings' PC rows", rows], ["the other PCs' trees", trees]] as const)("the saved pairings, as %s follow them", (_who, mount) => {
  it("are read on mount, on a saved change, on focus and as the page is seen again, and on nothing else", async () => {
    await mount();
    expect(taken()).toHaveLength(1);
    const asked: Record<string, number> = {};
    for (const name of [SAVED_PCS_CHANGED_EVENT, "focus", "blur", ACCOUNT_SESSION_EVENT, ACCOUNT_SIGN_OUT_EVENT, ACCOUNT_PCS_CHANGED_EVENT]) {
      await fire(name);
      asked[name] = taken().length;
    }
    for (const now of ["hidden", "visible"] as const) {
      await visibility(now);
      asked[now] = taken().length;
    }
    expect(asked).toEqual({
      [SAVED_PCS_CHANGED_EVENT]: 1, focus: 1, blur: 0,
      [ACCOUNT_SESSION_EVENT]: 0, [ACCOUNT_SIGN_OUT_EVENT]: 0, [ACCOUNT_PCS_CHANGED_EVENT]: 0,
      hidden: 0, visible: 1,
    });
    // a saved change and a focus are heard by a hidden page too
    hidden = true;
    await fire(SAVED_PCS_CHANGED_EVENT);
    await fire("focus");
    expect(taken()).toHaveLength(2);
  });

  it("are read when another window saves or forgets a pairing, with no focus on this one", async () => {
    await mount();
    taken();
    // another window's write reaches this one over the channel alone: its own event is dispatched on that window
    notifySavedDeviceWrite(new EventTarget() as unknown as Window);
    const deadline = Date.now() + 10_000;
    while (reads.length === 0 && Date.now() < deadline) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1)); });
    expect(taken()).toHaveLength(1);
  });

  it("count once the PC took them: a pairing that never finished is none", async () => {
    const shown = await mount();
    await taken()[0]!.answer([{ ...paired, device_id: null }]);
    expect(shown()).toBe(false);
    await fire(SAVED_PCS_CHANGED_EVENT);
    await taken()[0]!.answer([paired]);
    expect(shown()).toBe(true);
    await fire(SAVED_PCS_CHANGED_EVENT);
    await taken()[0]!.answer([]);
    expect(shown()).toBe(false);
  });

  it("are the last read's: an older one that answers late changes nothing", async () => {
    const shown = await mount();
    const first = taken()[0]!;
    await fire(SAVED_PCS_CHANGED_EVENT);
    const second = taken()[0]!;
    await second.answer([]);
    await first.answer([paired]);
    expect(shown()).toBe(false);
  });

  it("stay as they were when a read fails", async () => {
    const shown = await mount();
    await taken()[0]!.answer([paired]);
    await fire("focus");
    await taken()[0]!.fail();
    expect(shown()).toBe(true);
  });

  it("are no longer read once the page is gone", async () => {
    await mount();
    taken();
    await page.render(null);
    await fire(SAVED_PCS_CHANGED_EVENT);
    await fire("focus");
    await visibility("visible");
    expect(taken()).toHaveLength(0);
  });
});

describe("the other PCs' trees over the saved pairings", () => {
  /** how often the trees were given their PCs again for `next`, read after `paired` */
  const givenFor = async (next: RelayDevice): Promise<number> => {
    await trees();
    await taken()[0]!.answer([{ ...paired, direct: ["10.0.0.2"] }]);
    await until(() => given.at(-1)?.length === 1, "the saved PC to be listed");
    given.length = 0;
    await fire(SAVED_PCS_CHANGED_EVENT);
    await taken()[0]!.answer([next]);
    return given.length;
  };

  it.each([
    ["server_public_key", { server_public_key: "key-2" }], ["relay", { relay: "wss://relay-2.example" }], ["name", { name: "Attic" }],
    ["device_id", { device_id: "device-2" }], ["public_spki", { public_spki: "spki-2" }],
    ["direct", { direct: ["10.0.0.3"] }], ["direct, now none", { direct: [] }],
  ] as const)("are given again when a pairing's %s changed", async (_field, change) => {
    expect(await givenFor({ ...paired, direct: ["10.0.0.2"], ...change })).toBe(1);
  });

  it.each([["the same rows", {}], ["another label alone", { label: "Phone" }]] as const)("are left alone by a read of %s", async (_what, change) => {
    expect(await givenFor({ ...paired, direct: ["10.0.0.2"], ...change })).toBe(0);
  });
});

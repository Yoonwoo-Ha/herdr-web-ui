import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, useSyncExternalStore } from "react";
import type { Machine } from "../../shared/machines.ts";
import type { RelayDevice } from "../../shared/relay-device.ts";
import { exportPublicKey, generateKeyPair } from "../../shared/relay-e2ee.ts";
import type { AppActions } from "../lib/actions.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { installOtherPcs, otherPcId, OtherPcs, type OtherPcEvents, type OtherPcTransport } from "../lib/relay/otherPcs.ts";
import * as probes from "../lib/relay/pcStatus.ts";
import type { PcFinding } from "../lib/relay/pcStatus.ts";
import { keyIdOf } from "../lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineSidebar } from "./MachineSidebar.tsx";
import { PagePcs } from "./PagePcs.tsx";

const noop = () => {};
const actions = new Proxy({}, { get: () => noop }) as AppActions;
let page: Page;
beforeEach(() => { page = openPage(); });
afterEach(() => page.close());

/** settles until `done` holds, within a deadline: the page's check runs as many turns as the machine's load makes it */
async function until(done: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`still not so after 4 s: ${what}`);
    await act(() => Bun.sleep(25));
  }
}

it("checks a PC at once when its open tree loses its session, and reads it Off with Check again when the check finds no PC", async () => {
  const key = exportPublicKey(generateKeyPair().publicKey);
  const pc = keyIdOf(key)!;
  const desk = { server_id: pc, device_id: "dev", server_public_key: key, relay: "wss://relay.example", name: "Desk", label: "this device" } as unknown as RelayDevice;
  page.window.history.replaceState({}, "", `/s/${"c".repeat(32)}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const list = spyOn(indexedDeviceStore, "list").mockResolvedValue([desk]);
  const get = spyOn(indexedDeviceStore, "get").mockImplementation(async (id) => id === pc ? desk : undefined);
  let found: PcFinding = { kind: "answered", route: "relay", rttMs: 9 };
  const checks: PcFinding["kind"][] = [];
  const check = spyOn(probes, "checkPc").mockImplementation(async () => { checks.push(found.kind); return found; });
  let session: OtherPcEvents | null = null;
  let closed = 0;
  const others = new OtherPcs({
    open: async () => ({ route: "relay", close: () => { closed += 1; }, fetch: async () => Response.json({}) }) as unknown as OtherPcTransport,
    events: (_id, _transport, events) => { session = events; return noop; },
    hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (id) => id,
  });
  others.setFolded(otherPcId(pc), false);
  installOtherPcs(others);
  function Hosted() {
    const rows = useSyncExternalStore(others.subscribe, others.rows);
    return <PagePcs shown><MachineSidebar machines={[...rows]} actions={actions} selectedMachineId="local" selectedPaneId={null}
      activity={{ seqs: () => new Map(), status: () => undefined }} onSelect={noop} onNew={noop} onSetup={noop} onUsageLogin={noop} /></PagePcs>;
  }
  try {
    await page.render(<SettingsProvider><Hosted /></SettingsProvider>);
    await until(() => session !== null, "the tree's session opened after the first check answered");
    const self: Machine = { id: "local", name: "Desk", kind: "local", state: "connected", enabled: true, error: null, snapshot: null };
    await act(async () => { session!.live(true); session!.machines([self]); });
    await until(() => others.rows()[0]?.state === "connected", "the tree connected");
    const before = checks.length;
    // the PC goes off: its session is lost, and nothing but a new check can tell that from a reconnect
    found = { kind: "offline", reason: "pc", at: Date.now() };
    await act(async () => { session!.live(false); });
    const word = () => [...page.container.querySelectorAll(".machine-state-word, .shell-pc-off > span:first-child")].map((el) => el.textContent);
    await until(() => word().includes("Off"), "the PC reads Off");
    expect(checks.slice(before)).toEqual(["offline"]);
    expect([...page.container.querySelectorAll("button")].some((button) => button.textContent === "Check again")).toBe(true);
    // a PC that only restarted comes back on the same tree: its session was kept, so it reads On again by itself
    found = { kind: "answered", route: "relay", rttMs: 9 };
    await act(async () => { session!.live(true); session!.machines([self]); });
    await until(() => others.rows()[0]?.state === "connected", "the tree connected again");
    expect({ closed, off: word().includes("Off") }).toEqual({ closed: 0, off: false });
  } finally {
    await page.render(null);
    installOtherPcs(null);
    check.mockRestore(); get.mockRestore(); list.mockRestore();
  }
});

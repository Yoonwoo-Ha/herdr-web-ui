/**
 * Settings → PCs & devices on a PC's page of the relay shell: a pairing code is offered only to a device the PC lets
 * start one (/api/devices/pair/start answers 403 account_required to any other of a PC in an account).
 */
import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { PairedDevice } from "../../../../packages/protocol/access.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { until } from "../lib/test-helpers.ts";
import { PagePcs } from "./PagePcs.tsx";
import { DevicesPage } from "./SettingsDevicesPage.tsx";

const noop = () => {};
const here = "d".repeat(32);
const host: Machine = { id: "local", server_id: here, name: "Host", kind: "local", enabled: true, state: "connected", error: null, snapshot: null };

let page: Page;
let undo: (() => void)[];
let answers: Record<string, unknown>;

beforeEach(() => {
  page = openPage();
  Object.defineProperty(page.window.navigator, "locks", { configurable: true, value: sweepLocks() });
  page.setGlobals({
    ResizeObserver: page.window.ResizeObserver, MutationObserver: page.window.MutationObserver,
    CSS: page.window.CSS, __HERDR_TEST_HOOKS__: false, __APP_VERSION__: "0.5.19",
  });
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const path = new URL(input instanceof Request ? input.url : String(input), "https://app.ovis.sh").pathname;
    return path in answers ? Response.json(answers[path]) : new Response(null, { status: 404 });
  }, { preconnect: globalThis.fetch.preconnect }));
  const pairings = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  undo = [() => fetch.mockRestore(), () => pairings.mockRestore()];
  page.window.history.replaceState({}, "", `/s/${here}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
});

afterEach(async () => {
  try { await page.close(); } finally { for (const put of undo.reverse()) put(); }
});

const mine = (over: Partial<PairedDevice>): PairedDevice =>
  ({ id: "me", label: "Phone", role: "drive", created_at: new Date().toISOString(), last_seen_at: null, current: true, via_relay: true, ...over });
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((found) => found.textContent === label);

it.each([
  ["a phone the account's list let in", { through_account: true }, "acct", false],
  ["a phone paired there and never linked", {}, "acct", false],
  ["a phone linked to the PC's account", { account: "acct" }, "acct", true],
  ["a phone of a PC in no account", {}, null, true],
] as const)("offers a pairing code through the relay to %s as the PC would answer it", async (_who, own, account, offered) => {
  answers = {
    "/api/devices": { devices: [mine(own)] },
    "/api/account/status": { account, members: 0, unlinked: [], own_word: [], removals: [], adds: [], blocked: [] },
  };
  await page.render(
    <SettingsProvider><PagePcs machines={[host]} shown>
      <div className="settings-dialog">
        <DevicesPage auth={{ required: true, authenticated: true, via: "relay", role: "drive" }} security={{ state: "unknown" } as never} onSignOut={null} onRevokedAll={noop} machines={[host]} pcSettings={null}
          pcSettingsError={null} onPcSettings={noop} openAddPc={noop} connectPc={noop} onHome={noop} onShowDevicesFromSearch={noop} />
      </div>
    </PagePcs></SettingsProvider>,
  );
  await act(async () => { button("Add a connection")!.click(); });
  await act(async () => { await until(() => (button("Get a pairing code") !== undefined) === offered, `the code ${offered ? "offered" : "not offered"}`); });
  expect(button("Get a pairing code") !== undefined).toBe(offered);
  if (!offered) expect(document.body.textContent).toContain("Open Ovis on the PC itself to add a connection.");
});

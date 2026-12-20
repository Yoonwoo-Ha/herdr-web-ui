/**
 * Settings → PCs & devices on a PC's page of the relay shell (`/s/<id>/`): Forget this PC deletes this device's saved
 * pairing with that PC through the saved PCs' own module (lib/relay/savedPcs.ts), then leaves for the start page.
 */
import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";

import type { SecuritySummary } from "../../../../packages/protocol/access.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import { PagePcs } from "./PagePcs.tsx";
import { DevicesPage } from "./SettingsDevicesPage.tsx";

const noop = () => {};
const here = "d".repeat(32);
const host: Machine = { id: "local", server_id: here, name: "Host", kind: "local", enabled: true, state: "connected", error: null, snapshot: null };
const closed: SecurityFacts = { state: "known", summary: { token_configured: false, pairing_gate: "closed" as SecuritySummary["pairing_gate"], bind_scope: "other", observed_ingress: "direct", public_exposure: "unknown" } };

let page: Page;
let undo: (() => void)[];

beforeEach(() => {
  page = openPage();
  Object.defineProperty(page.window.navigator, "locks", { configurable: true, value: sweepLocks() });
  page.setGlobals({
    ResizeObserver: page.window.ResizeObserver, MutationObserver: page.window.MutationObserver,
    CSS: page.window.CSS, __HERDR_TEST_HOOKS__: false, __APP_VERSION__: "0.5.15",
  });
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response(null, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
  const pairings = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  undo = [() => fetch.mockRestore(), () => pairings.mockRestore()];
  page.window.history.replaceState({}, "", `/s/${here}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
});

afterEach(async () => {
  try {
    await page.close();
  } finally {
    for (const put of undo.reverse()) put();
  }
});

const button = (label: string) => [...page.container.ownerDocument.querySelectorAll<HTMLButtonElement>("button")].find((found) => found.textContent === label);

it("forgets this device's saved pairing with the PC whose page it is, and goes to the start page only once it is gone", async () => {
  const other = "e".repeat(32);
  const pairings = new Set([here, other]);
  const removing = Promise.withResolvers<void>();
  const removal = Promise.withResolvers<void>();
  const gone: string[] = [];
  // the real forgetSavedPc runs against the store; its removal is held until the test lets it finish
  const remove = spyOn(indexedDeviceStore, "remove").mockImplementation(async (serverId) => {
    removing.resolve();
    await removal.promise;
    pairings.delete(serverId);
    gone.push(serverId);
  });
  const went: string[] = [];
  const left = Promise.withResolvers<void>();
  const assign = spyOn(page.window.location, "assign").mockImplementation((url) => { went.push(String(url)); left.resolve(); });
  undo.push(() => { remove.mockRestore(); assign.mockRestore(); });
  await page.render(
    <SettingsProvider><PagePcs machines={[host]} shown>
      <div className="settings-dialog">
        <DevicesPage auth={null} security={closed} onSignOut={null} onRevokedAll={noop} machines={[host]} pcSettings={null} pcSettingsError={null}
          onPcSettings={noop} openAddPc={noop} connectPc={noop} onHome={noop} onShowDevicesFromSearch={noop} />
      </div>
    </PagePcs></SettingsProvider>,
  );
  await act(async () => { button("Forget this PC")!.click(); });
  await act(async () => { button("Forget")!.click(); await removing.promise; });
  expect(went).toEqual([]);
  await act(async () => { removal.resolve(); await left.promise; });
  expect([gone, [...pairings], went]).toEqual([[here], [other], ["/"]]);
});

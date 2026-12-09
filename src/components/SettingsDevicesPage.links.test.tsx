import { expect, it, spyOn } from "bun:test";
import { act } from "react";
import type { Machine } from "../../shared/machines.ts";
import * as Api from "../lib/api.ts";
import type { MyPc } from "../lib/account/myPcs.ts";
import type { DesktopKeyPcs } from "../lib/account/desktopPcs.ts";
import { openPage } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PagePcs } from "./PagePcs.tsx";
import { MyPcRows } from "./SettingsDevicesPage.tsx";

const noop = () => {};
const host: Machine = { id: "local", server_id: "a".repeat(32), name: "Host", kind: "local", enabled: true, state: "connected", error: null, snapshot: null };
const machines = [host];

it.each([
  ["failed", "Hung", "Could not reach this machine", "Check again"],
  ["removed", "Spare", "Removed", "Add back"],
] as const)("Settings lists the %s PC when only a desktop link represents it", async (state, name, word, action) => {
  const page = openPage();
  const fetchMachines = spyOn(Api, "fetchMachines").mockResolvedValue(machines);
  try {
    const id = "b".repeat(32);
    const account = "acct";
    const pc: MyPc = { server_id: id, name, listed: true, joined: true, paired: false, linked: false, offline: false, outdated: false, added_at: null, last_seen_at: null };
    const actions: string[] = [];
    const desktop: DesktopKeyPcs = {
      account, pcs: [pc], signInAgain: null, accountOff: new Set(), fallbackFor: () => false,
      status: new Map([[id, { kind: "answered", route: "relay", rttMs: 3 }]]),
      failures: state === "failed" ? new Map([[id, "pc-unresponsive"]]) : new Map(),
      remove: noop, restore: (key) => actions.push(`restore:${key}`), recheck: (key) => actions.push(`recheck:${key}`),
    };
    if (state === "removed") page.window.localStorage.setItem("ovis:removed-pcs", JSON.stringify([{ server_id: id, account, why: "here", at: 1 }]));
    await page.render(<SettingsProvider><PagePcs machines={machines} desktop={desktop} shown>
      <MyPcRows machines={machines} accountPcs={[pc]} accountReachable onAccountChanged={noop} relayKey="" watching={false} onSetup={noop} />
    </PagePcs></SettingsProvider>);

    const rows = [...page.container.querySelectorAll(".my-pcs li.devices-row")];
    expect(rows.map((row) => ({
      name: row.querySelector(".settings-label")?.firstChild?.textContent,
      word: row.querySelector(".settings-description")?.textContent,
      actions: [...row.querySelectorAll("button")].map((button) => button.textContent),
    }))).toEqual([{ name, word, actions: [action] }]);
    await act(async () => { page.one<HTMLButtonElement>(".my-pcs li.devices-row button").click(); });
    expect(actions).toEqual([`${state === "removed" ? "restore" : "recheck"}:${id}`]);
  } finally {
    fetchMachines.mockRestore();
    await page.close();
  }
});

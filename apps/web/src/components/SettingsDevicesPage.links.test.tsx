import { expect, it, spyOn } from "bun:test";
import { act } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { memoryAccountStore } from "../../../../packages/account/store.ts";
import * as Api from "../lib/api.ts";
import type { MyPc } from "../lib/account/myPcs.ts";
import type { AccountPcsSource } from "../lib/account/useAccountPcs.ts";
import { openPage } from "../lib/page.fixture.ts";
import { dropKeptPcFacts, keepOpenFailure } from "../lib/relay/keptPcFacts.ts";
import { installOtherPcs, otherPcId, OtherPcs } from "../lib/relay/otherPcs.ts";
import { readRemovals, REMOVED_PCS_KEY } from "../lib/relay/removedPcs.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PagePcs } from "./PagePcs.tsx";
import { MyPcRows } from "./SettingsDevicesPage.tsx";

const noop = () => {};
const host: Machine = { id: "local", server_id: "a".repeat(32), name: "Host", kind: "local", enabled: true, state: "connected", error: null, snapshot: null };
const machines = [host];

it.each([
  ["failed", "Hung", "Could not reach this machine", "Check again"],
  ["removed", "Spare", "Removed", "Add back"],
] as const)("Settings lists the %s PC when only an account row represents it", async (state, name, word, action) => {
  const page = openPage();
  const fetchMachines = spyOn(Api, "fetchMachines").mockResolvedValue(machines);
  const opened: string[] = [];
  const others = new OtherPcs({
    hidden: () => false,
    onVisibility: () => noop,
    setTimeout: () => noop,
    storage: null,
    foldKey: (key) => key,
    open: (key) => { opened.push(key); return new Promise(() => {}); },
    events: () => noop,
  });
  Object.assign(page.window, { ovisAccount: { service: "https://account.test", start: noop, open: noop } });
  installOtherPcs(others);
  try {
    const id = "b".repeat(32);
    const account = "acct";
    const pc: MyPc = {
      server_id: id, name, listed: true, joined: true, paired: false, linked: false, offline: false, outdated: false,
      added_at: null, last_seen_at: null, accountOpen: true, join: { server_public_key: "key", relay: "wss://relay.example" },
    };
    const source: AccountPcsSource = {
      store: memoryAccountStore(),
      account: async () => account,
      list: async () => ({ account, pcs: [pc], browserSignInId: "signin-1" }),
    };
    if (state === "failed") keepOpenFailure(id, "pc-unresponsive");
    if (state === "removed") page.window.localStorage.setItem(REMOVED_PCS_KEY, JSON.stringify([{ server_id: id, account, why: "here", at: 1 }]));
    await page.render(<SettingsProvider><PagePcs browserDrive machines={machines} accountSource={source} shown>
      <MyPcRows machines={machines} accountPcs={[pc]} accountReachable onAccountChanged={noop} relayKey="" watching={false} onSetup={noop} />
    </PagePcs></SettingsProvider>);

    const rows = [...page.container.querySelectorAll(".my-pcs li.devices-row")];
    expect(rows.map((row) => ({
      name: row.querySelector(".settings-label")?.firstChild?.textContent,
      word: row.querySelector(".settings-description")?.textContent,
      actions: [...row.querySelectorAll("button")].map((button) => button.textContent),
    }))).toEqual([{ name, word, actions: [action] }]);
    await act(async () => { page.one<HTMLButtonElement>(".my-pcs li.devices-row button").click(); });
    if (state === "removed") {
      expect(readRemovals()).toEqual([]);
      expect(others.rows().map((row) => row.id)).toEqual([otherPcId(id)]);
    } else {
      expect(opened).toEqual([id]);
    }
  } finally {
    await page.render(null);
    installOtherPcs(null);
    dropKeptPcFacts();
    Reflect.deleteProperty(page.window, "ovisAccount");
    fetchMachines.mockRestore();
    // Refresh the SSR snapshot from the restored storage, not the test page's removal.
    try { await page.close(); } finally { readRemovals(); }
  }
});

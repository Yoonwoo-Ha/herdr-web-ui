import { expect, it } from "bun:test";
import { act, createElement } from "react";
import { openPage } from "../page.fixture.ts";
import type { RegisteredDevice } from "./registeredDevices.ts";
import { unlistedAccountKeys, useAccountDevices, type AccountDevices } from "./removeDevice.ts";
import type { AccountSession } from "./store.ts";

const registered = (key: string, no: number): RegisteredDevice => ({ key, no, label: "", os: null, lastUse: null, current: false });

// staging QA of the removal fix: Settings open on PC A before the phone signed in kept saying "last seen never",
// as the account's list read at opening did not name the phone's key yet
// staging QA of the fold: a phone's dialog opened 180 ms before the account's first read landed and said this page
// manages no account; the dialog now opens once the read under way has landed
it("settles only once the account's read under way has landed, with what it read", async () => {
  const answer = Promise.withResolvers<AccountDevices | null>();
  const read: AccountDevices = { session: { account: "acct" } as AccountSession, rows: [registered("phone", 3)], olderRemoval: false, signerNo: 2 };
  let hook: ReturnType<typeof useAccountDevices> | undefined;
  function Probe() { hook = useAccountDevices(true, () => answer.promise); return null; }
  const page = openPage();
  try {
    await page.render(createElement(Probe));
    let settled = false;
    const waiting = hook!.settled().then(() => { settled = true; });
    await act(async () => { await Promise.resolve(); });
    expect({ settled, devices: hook!.devices }).toEqual({ settled: false, devices: null });
    await act(async () => { answer.resolve(read); await waiting; });
    expect({ settled, signerNo: hook!.devices?.signerNo }).toEqual({ settled: true, signerNo: 2 });
  } finally { await page.close(); }
});

it("names the keys of account rows the account's list as read does not name yet, and nothing once it does", () => {
  const rows = [{ through_account: true as const, account_device_key: "phone" }, { through_account: true as const, account_device_key: "desk" }, { account_device_key: "paired" }];
  expect(unlistedAccountKeys(rows, [registered("desk", 1)])).toBe("phone");
  expect(unlistedAccountKeys(rows, [registered("desk", 1), registered("phone", 2)])).toBe("");
  expect(unlistedAccountKeys([...rows, { through_account: true as const, account_device_key: "beta" }], [registered("desk", 1)])).toBe("beta phone");
});

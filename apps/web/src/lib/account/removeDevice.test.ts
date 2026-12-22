import { expect, it } from "bun:test";
import type { RegisteredDevice } from "../../../../../packages/account/registeredDevices.ts";
import { unlistedAccountKeys } from "./removeDevice.ts";

const registered = (key: string, no: number): RegisteredDevice => ({ key, no, label: "", os: null, lastUse: null, current: false });

// staging QA of the removal fix: Settings open on PC A before the phone signed in kept saying "last seen never",
// as the account's list read at opening did not name the phone's key yet
it("names the keys of account rows the account's list as read does not name yet, and nothing once it does", () => {
  const rows = [{ through_account: true as const, account_device_key: "phone" }, { through_account: true as const, account_device_key: "desk" }, { account_device_key: "paired" }];
  expect(unlistedAccountKeys(rows, [registered("desk", 1)])).toBe("phone");
  expect(unlistedAccountKeys(rows, [registered("desk", 1), registered("phone", 2)])).toBe("");
  expect(unlistedAccountKeys([...rows, { through_account: true as const, account_device_key: "beta" }], [registered("desk", 1)])).toBe("beta phone");
});

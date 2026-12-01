import { expect, test } from "bun:test";
import { deviceSignins, type DeviceSignin } from "./deviceSignins.ts";
import { canBlockSignin } from "./signinBlock.ts";
import { newKey, type AccountSession } from "./store.ts";

const target = await newKey();
const row: DeviceSignin = { no: 2, key: target.public_spki, provider: "github", at: "2026-11-20T04:00:00.000Z", label: "Phone", os: "ios", city: "Seoul", country: "KR", revoked: false };

test("reads optional registration metadata; a bad row invalidates the entire feed, not only that row", () => {
  const { revoked, ...olderRow } = row;
  expect(deviceSignins({ device_signins: [olderRow, { ...row, revoked: true }] })).toEqual([row, { ...row, revoked: true }]);
  // a way in this app does not know (a newer service's, a staging test sign-in) is still that row, shown without its method
  expect(deviceSignins({ device_signins: [row, { ...row, provider: "test" }] })).toEqual([row, { ...row, provider: null }]);
  for (const bad of [{ key: "wrong" }, { no: 0 }, { provider: 7 }, { at: "yesterday" }, { revoked: "no" }]) {
    expect(deviceSignins({ device_signins: [row, { ...row, ...bad }] })).toBeNull();
  }
  expect(deviceSignins({ admissions: [] })).toBeUndefined();
  expect(deviceSignins({})).toBeNull();
  expect(deviceSignins({ device_signins: [] })).toEqual([]);
});

test("only this sign-in's older, different key may block a live registration", async () => {
  const session: AccountSession = { account: "a", sign_in_id: "s", service: "https://account.example", provider: "github", access_token: "fixture", refresh_token: "fixture", expires_at: 0 };
  const own = { account: session.account, sign_in_id: "s", no: 1, key: await newKey() };
  expect(canBlockSignin(row, own, session)).toBe(true);
  for (const invalid of [undefined, { ...own, account: "b" }, { ...own, sign_in_id: "another" },
    { ...own, no: null }, { ...own, no: 2 }, { ...own, no: 3 }, { ...own, key: target }]) {
    expect(canBlockSignin(row, invalid, session)).toBe(false);
  }
  expect(canBlockSignin({ ...row, revoked: true }, own, session)).toBe(false);
});

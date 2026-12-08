import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";

import type { PairedDevice } from "../../shared/protocol.ts";
import { indexedAccountService } from "../lib/account/service.ts";
import * as Api from "../lib/api.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { DEVICES_CHANGED_EVENT } from "../lib/useRelay.ts";
import { DevicesPanel } from "./DevicesPanel.tsx";

let page: Page;
let htmlElement: PropertyDescriptor | undefined;
const spies: { mockRestore(): void }[] = [];

beforeEach(() => {
  page = openPage();
  htmlElement = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement");
  Object.defineProperty(globalThis, "HTMLElement", { configurable: true, value: page.window.HTMLElement });
  // this browser is signed in to no account: the account's own removal is not on offer, only this PC's
  spies.push(spyOn(indexedAccountService, "session").mockResolvedValue(undefined));
});

afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await page.close();
  if (htmlElement) Object.defineProperty(globalThis, "HTMLElement", htmlElement);
  else Reflect.deleteProperty(globalThis, "HTMLElement");
});

const device = (id: string, label: string, over: Partial<PairedDevice> = {}): PairedDevice =>
  ({ id: id.repeat(16), label, role: "drive", created_at: "2026-11-01T00:00:00.000Z", last_seen_at: null, current: false, ...over });
/** a phone that joined the PC last, as the PC lists its devices to it: its verdict on removing each (server/devices.ts remoteRevoke) */
const phone = device("a", "Ovis app (Android)", { current: true, through_account: true, remote_revoke: "allowed" });

const open = async (devices: PairedDevice[]) => {
  const read = spyOn(Api, "fetchDevices").mockResolvedValue(devices);
  spies.push(read);
  await page.render(createElement(SettingsProvider, null, createElement(DevicesPanel, { auth: null })));
  await act(async () => {});
  /** the PC lists its devices again, as it does when they change */
  return async (again: PairedDevice[]) => {
    read.mockResolvedValue(again);
    await act(async () => { window.dispatchEvent(new page.window.Event(DEVICES_CHANGED_EVENT) as unknown as Event); });
  };
};
const press = (label: string) => act(async () => { page.one<HTMLButtonElement>(`button[aria-label="${label}"]`).click(); });
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const buttons = () => [...dialog()!.querySelectorAll("button")].map((button) => button.textContent);

it("offers no removal the PC refuses: a device older than this one is removed on that PC, or from a device added before it", async () => {
  const revoke = spyOn(Api, "revokeDevice").mockResolvedValue(undefined);
  spies.push(revoke);
  const desktop = device("b", "Ovis Desktop (Windows)", { through_account: true, remote_revoke: "older" });
  const browser = device("c", "Chrome (Linux)", { remote_revoke: "older" });
  await open([phone, desktop, browser]);

  await press("Remove Ovis Desktop (Windows)");
  expect(buttons()).toEqual(["Close"]);
  expect(dialog()!.textContent).toContain("Remove it on that PC, or from a device that was added to that PC before it.");
  await act(async () => { dialog()!.querySelector("button")!.click(); });
  expect(dialog()).toBeNull();

  // a device paired with a code here is held to the same order: its press tells, and arms no removal
  await press("Remove Chrome (Linux) from this PC");
  expect(buttons()).toEqual(["Close"]);
  expect(revoke).not.toHaveBeenCalled();
});

it("removes a device the PC lets this one remove, and tells a refusal it has no words for in the app's own", async () => {
  const revoke = spyOn(Api, "revokeDevice").mockRejectedValueOnce(new Api.ApiError("/api/devices/x", 403, "the PC's own English", "made_up_refusal"));
  spies.push(revoke);
  const newer = device("d", "Ovis Desktop (macOS)", { through_account: true, remote_revoke: "allowed" });
  await open([phone, newer]);

  await press("Remove Ovis Desktop (macOS)");
  expect(buttons()).toEqual(["Cancel", "Remove from this PC"]);
  const confirm = () => act(async () => { [...dialog()!.querySelectorAll("button")].at(-1)!.click(); });
  await confirm();
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("Ovis Desktop (macOS) could not be removed. Try again.");

  revoke.mockResolvedValue(undefined);
  await confirm();
  expect(revoke.mock.calls).toEqual([[newer.id], [newer.id]]);
  expect(dialog()).toBeNull();
});

it("follows the PC's verdict as the list reads it now, under a dialog already open", async () => {
  const revoke = spyOn(Api, "revokeDevice").mockResolvedValue(undefined);
  spies.push(revoke);
  const desktop = device("d", "Ovis Desktop (macOS)", { through_account: true, remote_revoke: "allowed" });
  const listAgain = await open([phone, desktop]);
  await press("Remove Ovis Desktop (macOS)");
  expect(buttons()).toEqual(["Cancel", "Remove from this PC"]);

  await listAgain([phone, { ...desktop, remote_revoke: "older" }]);
  expect(buttons()).toEqual(["Close"]);
  expect(revoke).not.toHaveBeenCalled();
});

it("offers Remove older sign-ins only when the PC lets this device remove each of them, and its open dialog follows the PC's verdict", async () => {
  const older = (first: "older" | "allowed") => [
    device("b", "Ovis Desktop (Windows)", { through_account: true, remote_revoke: first }),
    device("e", "Ovis Desktop (Windows)", { through_account: true, created_at: "2026-11-05T00:00:00.000Z", remote_revoke: "allowed" }),
  ];
  const newest = device("c", "Ovis Desktop (Windows)", { through_account: true, created_at: "2026-11-20T00:00:00.000Z", remote_revoke: "allowed" });
  const launcher = () => [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Remove older sign-ins");
  // one of the two the PC refuses: the press that would remove both is not offered
  const listAgain = await open([phone, ...older("older"), newest]);
  expect(document.querySelector("[data-older-of]")!.textContent).toContain("2 older sign-ins of this device");
  expect(launcher()).toBeUndefined();

  await listAgain([phone, ...older("allowed"), newest]);
  await act(async () => { launcher()!.click(); });
  expect(buttons()).toEqual(["Cancel", "Remove"]);
  await listAgain([phone, ...older("older"), newest]);
  expect(buttons()).toEqual(["Close"]);
  expect(dialog()!.textContent).toContain("Remove them on that PC, or from a device that was added to that PC before them.");
});

it.each([
  ["an unknown refusal", new Api.ApiError("/api/devices/revoke-all", 401, "token required", "unauthorized"), "Nothing was revoked. Try again."],
  // a gateway's words in parentheses are no log reference: only the PC's own internal error names one
  ["a gateway's failure", new Api.ApiError("/api/devices/revoke-all", 503, "backend did not respond (gateway)", null), "Nothing was revoked. Try again."],
  ["the PC's internal error", new Api.ApiError("/api/devices/revoke-all", 500, "internal error (4f2a)", "internal_error"),
    "Nothing was revoked: the PC could not save the change. Try again; if it keeps failing, look up 4f2a in the server's log on the PC."],
] as const)("tells a Revoke all the PC refused with %s in the app's own words", async (_case, refusal, shown) => {
  spies.push(spyOn(Api, "revokeAllDevices").mockRejectedValue(refusal));
  await open([phone, device("e", "Chrome (Linux)")]);
  await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Revoke all")!.click(); });
  await act(async () => { [...dialog()!.querySelectorAll("button")].at(-1)!.click(); });
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe(shown);
});

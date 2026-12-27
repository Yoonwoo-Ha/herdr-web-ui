import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act, createElement } from "react";

import type { PairedDevice } from "../../../../packages/protocol/protocol.ts";
import { keepShellAccount } from "../lib/account/hostedSignIn.ts";
import * as RemoveDevice from "../lib/account/removeDevice.ts";
import type { RegisteredDevice } from "../../../../packages/account/registeredDevices.ts";
import { AccountService } from "../../../../packages/account/service.ts";
import { AccountServiceError } from "../../../../packages/account/service-wire.ts";
import * as SignInKey from "../../../../next/bridge/lib/account/signInKey.ts";
import { indexedAccountStore, type AccountSession, type SignInKey as Key } from "../../../../packages/account/store.ts";
import { ApiError } from "@ovis/sdk/host";
import * as Api from "../lib/api.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { DEVICES_CHANGED_EVENT } from "../lib/useRelay.ts";
import { DevicesPanel } from "./DevicesPanel.tsx";
import * as signInAgainHere from "./useSignInAgainHere.ts";
import { RegisteredDevices } from "./RegisteredDevices.tsx";

let page: Page;
const spies: { mockRestore(): void }[] = [];
let signedInHere: ReturnType<typeof spyOn<AccountService, "session">>;

beforeEach(() => {
  page = openPage();
  // this browser is signed in to no account: the account's own removal is not on offer, only this PC's. On the prototype,
  // so it answers every AccountService's read of the stored sign-in (on these paths only the shared client reads it)
  signedInHere = spyOn(AccountService.prototype, "session").mockResolvedValue(undefined);
  spies.push(signedInHere);
});

afterEach(async () => {
  extraRows = [];
  for (const spy of spies.splice(0)) spy.mockRestore();
  await page.close();
});

const device = (id: string, label: string, over: Partial<PairedDevice> = {}): PairedDevice =>
  ({ id: id.repeat(16), label, role: "drive", created_at: "2026-11-01T00:00:00.000Z", last_seen_at: null, current: false, ...over });
/** a phone that joined the PC last, as the PC lists its devices to it: its verdict on removing each (apps/host/services/access/devices.ts remoteRevoke) */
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
  const revoke = spyOn(Api, "revokeDevice").mockRejectedValueOnce(new ApiError("/api/devices/x", 403, "the PC's own English", "made_up_refusal"));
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
  ["an unknown refusal", new ApiError("/api/devices/revoke-all", 401, "token required", "unauthorized"), "Nothing was revoked. Try again."],
  // a gateway's words in parentheses are no log reference: only the PC's own internal error names one
  ["a gateway's failure", new ApiError("/api/devices/revoke-all", 503, "backend did not respond (gateway)", null), "Nothing was revoked. Try again."],
  ["the PC's internal error", new ApiError("/api/devices/revoke-all", 500, "internal error (4f2a)", "internal_error"),
    "Nothing was revoked: the PC could not save the change. Try again; if it keeps failing, look up 4f2a in the server's log on the PC."],
] as const)("tells a Revoke all the PC refused with %s in the app's own words", async (_case, refusal, shown) => {
  spies.push(spyOn(Api, "revokeAllDevices").mockRejectedValue(refusal));
  await open([phone, device("e", "Chrome (Linux)")]);
  await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Revoke all")!.click(); });
  await act(async () => { [...dialog()!.querySelectorAll("button")].at(-1)!.click(); });
  expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe(shown);
});

/**
 * A device of the account added before this one (account device 2, this one 5): the account removes it only for a fresh
 * sign-in of this device's own when the old service demands one (it answers reauth_required), which Remove handles in place, then
 * with the key that sign-in registers (7).
 */
const SIGNED_IN = { account: "acct", provider: "github", service: "https://account.example", sign_in_id: "s", access_token: "a", refresh_token: "r", expires_at: Date.now() + 3_600_000 } satisfies AccountSession;
let extraRows: RegisteredDevice[] = [];
const accountRows = (me: { no: number; key: string }): RegisteredDevice[] => [
  { key: "k-old", no: 2, label: "Ovis Desktop (Windows)", os: "windows", lastUse: null, current: false }, ...extraRows,
  { key: me.key, no: me.no, label: "Ovis app (Android)", os: "android", lastUse: null, current: true },
];
const keyOf = (sign_in_id: string, no: number, spki: string): Key => ({ account: "acct", sign_in_id, no, key: { public_spki: spki, private_key: {} as CryptoKey } } as Key);
const SHELL = { signOut() {}, signOutEverywhere: async () => null, leave: async () => ({ left: true, message: null }), deleteAccount: async () => null };
function signedInAccount(options: { readonly fresh?: boolean; readonly signIn?: ((from: AccountSession) => Promise<AccountSession | null>) | null } = {}) {
  let me = { session: SIGNED_IN as AccountSession, key: keyOf("s", 5, "k-me") };
  const signInsAgain: unknown[][] = [];
  signedInHere.mockImplementation(async () => me.session);
  spies.push(spyOn(AccountService.prototype, "registeredDevices").mockImplementation(async () => ({ rows: accountRows({ no: me.key.no!, key: me.key.key.public_spki }) })));
  spies.push(spyOn(indexedAccountStore, "get").mockImplementation((async (name: string) => name === "signin_key" ? me.key : name === "session" ? me.session : undefined) as typeof indexedAccountStore.get));
  // the fresh sign-in's key, registered with the account as its newest device
  spies.push(spyOn(SignInKey, "signInKey").mockImplementation(async (_store, _service, fresh) => { me = { session: fresh!, key: keyOf(fresh!.sign_in_id!, 7, "k-new") }; return me.key as Key & { no: number }; }));
  // the account removes an older device only with a sign-in made just now: this device's first one is not
  const block = spyOn(RemoveDevice, "blockAccountDevice").mockImplementation(async (_service, _account, _row, key) => {
    if (!options.fresh && key.no === 5) throw new AccountServiceError(403, "reauth_required", "Sign in again on this device first");
  });
  spies.push(block);
  if (options.signIn !== null) keepShellAccount({ ...SHELL, freshSignIn: async (...args) => { signInsAgain.push(args); return options.signIn ? await options.signIn(args[0]) : { ...SIGNED_IN, sign_in_id: "fresh" }; } });
  else keepShellAccount(SHELL);
  /** another account's sign-in is stored, with a key of its own */
  const replaced = () => { me = { session: { ...SIGNED_IN, account: "other", sign_in_id: "o" }, key: { ...keyOf("o", 5, "k-me"), account: "other" } }; };
  return { signInsAgain, block, replaced };
}
const signers = (block: ReturnType<typeof signedInAccount>["block"]) => block.mock.calls.map(([, account, row, key]) => [account, row.key, row.no, key.no]);
const confirmButton = () => [...dialog()!.querySelectorAll("button")].at(-1)!;
const olderDesktop = () => device("b", "Ovis Desktop (Windows)", { through_account: true, account_device_key: "k-old", remote_revoke: "older" });
const openWithAccount = async () => { await open([{ ...phone, account_device_key: "k-me" }, olderDesktop()]); await act(async () => {}); };

it("offers Remove for an older device and signs in again only when the old account service requires it", async () => {
  const { signInsAgain, block } = signedInAccount();
  const revoke = spyOn(Api, "revokeDevice").mockResolvedValue(undefined);
  spies.push(revoke);
  try {
    await openWithAccount();
    await press("Remove Ovis Desktop (Windows)");
    expect(dialog()!.querySelector("h2")!.textContent).toBe("Remove Ovis Desktop (Windows) from your account and every PC?");
    expect(buttons()).toEqual(["Cancel", "Remove"]);
    await act(async () => { confirmButton().click(); });
    expect(signInsAgain.map((args) => [(args[0] as AccountSession).sign_in_id, args[2]])).toEqual([["s", "remove-older-device"]]);
    // refused with this device's first sign-in, then removed with the fresh one's key
    expect(signers(block)).toEqual([["acct", "k-old", 2, 5], ["acct", "k-old", 2, 7]]);
    expect(revoke.mock.calls).toEqual([[olderDesktop().id]]);
    expect(dialog()).toBeNull();
  } finally { keepShellAccount(null); }
});

it("removes it at once with a sign-in already made just now, as after the hosted app's return from signing in", async () => {
  const { signInsAgain, block } = signedInAccount({ fresh: true });
  spies.push(spyOn(Api, "revokeDevice").mockResolvedValue(undefined));
  try {
    await openWithAccount();
    await press("Remove Ovis Desktop (Windows)");
    await act(async () => { confirmButton().click(); });
    expect([signInsAgain.length, signers(block)]).toEqual([0, [["acct", "k-old", 2, 5]]]);
    expect(dialog()).toBeNull();
  } finally { keepShellAccount(null); }
});

it("signs nothing for another account that took the place of the one whose list showed the device", async () => {
  const { block, replaced } = signedInAccount({ fresh: true });
  try {
    await openWithAccount();
    await press("Remove Ovis Desktop (Windows)");
    replaced();
    await act(async () => { confirmButton().click(); });
    expect(signers(block)).toEqual([]);
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("Ovis Desktop (Windows) could not be removed. Try again.");
  } finally { keepShellAccount(null); }
});

it("removes nothing once the panel is gone before the sign-in again ends", async () => {
  let finish: (session: AccountSession) => void = () => {};
  const { block } = signedInAccount({ signIn: () => new Promise<AccountSession>((resolve) => { finish = resolve; }) });
  const revoke = spyOn(Api, "revokeDevice").mockResolvedValue(undefined);
  spies.push(revoke);
  try {
    await openWithAccount();
    await press("Remove Ovis Desktop (Windows)");
    await act(async () => { confirmButton().click(); });
    await page.render(null);
    await act(async () => { finish({ ...SIGNED_IN, sign_in_id: "fresh" }); });
    expect([signers(block), revoke.mock.calls.length]).toEqual([[["acct", "k-old", 2, 5]], 0]);
  } finally { keepShellAccount(null); }
});

it("says a sign-in again that failed in the app's words, never the provider's", async () => {
  signedInAccount({ signIn: () => Promise.reject(new Error("upstream said: access_denied")) });
  try {
    await openWithAccount();
    await press("Remove Ovis Desktop (Windows)");
    await act(async () => { confirmButton().click(); });
    expect(dialog()!.querySelector('[role="alert"]')!.textContent).toBe("The sign-in did not finish. Try again.");
  } finally { keepShellAccount(null); }
});

it("offers the same Remove action in My devices and handles an old service's reauthentication request", async () => {
  const { signInsAgain, block } = signedInAccount();
  try {
    await page.render(createElement(SettingsProvider, null, createElement(RegisteredDevices, { account: "acct", pcHere: false, settling: false, legacy: null })));
    await act(async () => {});
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Remove")!.click(); });
    expect(buttons()).toEqual(["Cancel", "Remove"]);
    await act(async () => { confirmButton().click(); });
    expect(signInsAgain.map((args) => args[2])).toEqual(["remove-older-device"]);
    expect(signers(block)).toEqual([["acct", "k-old", 2, 5], ["acct", "k-old", 2, 7]]);
    expect(dialog()).toBeNull();
  } finally { keepShellAccount(null); }
});

it.each([
  ["reauth_required", "To remove an older device, sign in again on this device."],
  ["session_not_fresh", "To remove an older device, sign in again on this device."],
  ["older_device_removal_disabled", "This service refused the removal."],
])("My devices keeps the dialog open on an old service's %s, in the app's words where it has them", async (code, shown) => {
  const { block } = signedInAccount({ fresh: true, signIn: null });
  spies.push(spyOn(signInAgainHere, "useSignInAgainHere").mockReturnValue(undefined));
  block.mockRejectedValue(new AccountServiceError(403, code, "This service refused the removal."));
  try {
    await page.render(createElement(SettingsProvider, null, createElement(RegisteredDevices, { account: "acct", pcHere: false, settling: false, legacy: null })));
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Remove")!.click(); });
    await act(async () => { confirmButton().click(); });
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(shown);
    expect(confirmButton().disabled).toBe(false);
  } finally { keepShellAccount(null); }
});

it("a PC's device list points to My devices in the app's words when an old service asks for a sign-in again", async () => {
  const { block } = signedInAccount({ fresh: true, signIn: null });
  spies.push(spyOn(signInAgainHere, "useSignInAgainHere").mockReturnValue(undefined));
  block.mockRejectedValue(new AccountServiceError(403, "reauth_required", "This service refused the removal."));
  try {
    await openWithAccount();
    await press("Remove Ovis Desktop (Windows)");
    await act(async () => { confirmButton().click(); });
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe("To remove it from your account, sign in again in Settings → Account → Manage account → My devices.");
  } finally { keepShellAccount(null); }
});

it("removes an older account device from either surface without a sign-in-again handler when the service permits it", async () => {
  const { block } = signedInAccount({ fresh: true, signIn: null });
  spies.push(spyOn(Api, "revokeDevice").mockResolvedValue(undefined));
  // neither the shell nor this window signs in again
  spies.push(spyOn(signInAgainHere, "useSignInAgainHere").mockReturnValue(undefined));
  try {
    await page.render(createElement(SettingsProvider, null, createElement(RegisteredDevices, { account: "acct", pcHere: false, settling: false, legacy: null })));
    await act(async () => {});
    const olderRow = [...document.querySelectorAll("li")].find((item) => item.textContent?.includes("Ovis Desktop (Windows)"));
    const remove = olderRow?.querySelector("button");
    expect(remove?.textContent).toBe("Remove");
    await act(async () => { remove?.click(); });
    await act(async () => { confirmButton().click(); });
    expect(dialog()).toBeNull();
    await page.render(null);
    await openWithAccount();
    await press("Remove Ovis Desktop (Windows)");
    expect(buttons()).toEqual(["Cancel", "Remove"]);
    await act(async () => { confirmButton().click(); });
    expect(signers(block)).toEqual([["acct", "k-old", 2, 5], ["acct", "k-old", 2, 5]]);
  } finally { keepShellAccount(null); }
});

it("removes no more of Remove older sign-ins once the panel is gone", async () => {
  extraRows = [{ key: "k-old2", no: 3, label: "Ovis Desktop (Windows)", os: "windows", lastUse: null, current: false },
    { key: "k-desk", no: 4, label: "Ovis Desktop (Windows)", os: "windows", lastUse: null, current: false }];
  const { block } = signedInAccount({ fresh: true });
  const revoke = spyOn(Api, "revokeDevice").mockResolvedValue(undefined);
  spies.push(revoke);
  let release: () => void = () => {};
  block.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
  const desk = (id: string, key: string) => device(id, "Ovis Desktop (Windows)", { through_account: true, account_device_key: key, remote_revoke: "older" });
  await open([{ ...phone, account_device_key: "k-me" }, desk("b", "k-old"), desk("e", "k-old2"), desk("f", "k-desk")]);
  await act(async () => {});
  try {
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Remove older sign-ins")!.click(); });
    await act(async () => { confirmButton().click(); });
    await page.render(null);
    await act(async () => { release(); });
    // the account's answer for the row in flight stands; nothing more is started, on the account or on this PC
    expect([signers(block).length, revoke.mock.calls.length]).toEqual([1, 0]);
  } finally { keepShellAccount(null); }
});

it("asks for no sign-in again once the panel is gone before the account answers", async () => {
  const { signInsAgain, block } = signedInAccount();
  let refuse: (error: unknown) => void = () => {};
  block.mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { refuse = reject; }));
  try {
    await openWithAccount();
    await press("Remove Ovis Desktop (Windows)");
    await act(async () => { confirmButton().click(); });
    await page.render(null);
    await act(async () => { refuse(new AccountServiceError(403, "reauth_required", "Sign in again on this device first")); });
    expect([signInsAgain.length, signers(block).length]).toEqual([0, 1]);
  } finally { keepShellAccount(null); }
});

it("removes nothing from My devices once it is gone while this device's sign-in is read", async () => {
  const { block } = signedInAccount({ fresh: true });
  try {
    await page.render(createElement(SettingsProvider, null, createElement(RegisteredDevices, { account: "acct", pcHere: false, settling: false, legacy: null })));
    await act(async () => {});
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Remove")!.click(); });
    let answer: (session: AccountSession) => void = () => {};
    signedInHere.mockImplementationOnce(() => new Promise<AccountSession | undefined>((resolve) => { answer = resolve; }));
    await act(async () => { confirmButton().click(); });
    await page.render(null);
    await act(async () => { answer(SIGNED_IN); });
    expect(block).not.toHaveBeenCalled();
  } finally { keepShellAccount(null); }
});

it("closes My devices' question without the service's words when this sign-in ended meanwhile", async () => {
  const { block } = signedInAccount();
  try {
    await page.render(createElement(SettingsProvider, null, createElement(RegisteredDevices, { account: "acct", pcHere: false, settling: false, legacy: null })));
    await act(async () => {});
    await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Remove")!.click(); });
    signedInHere.mockResolvedValue(undefined);
    await act(async () => { confirmButton().click(); });
    expect(dialog()).toBeNull();
    expect(document.body.textContent).not.toContain("Sign in to your account again");
    expect(block).not.toHaveBeenCalled();
  } finally { keepShellAccount(null); }
});

it("starts nothing more on this PC or the account's other PCs once the screen is gone before the account answers", async () => {
  const { block } = signedInAccount({ fresh: true });
  const revoke = spyOn(Api, "revokeDevice").mockResolvedValue(undefined);
  spies.push(revoke);
  let release: () => void = () => {};
  block.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
  try {
    await openWithAccount();
    await press("Remove Ovis Desktop (Windows)");
    await act(async () => { confirmButton().click(); });
    await page.render(null);
    await act(async () => { release(); });
    expect(revoke).not.toHaveBeenCalled();

  } finally { keepShellAccount(null); }
});

/** My devices with a pairings step after the account's removal, as AccountManage wires it. */
const myDevicesWithPairings = async (pairings: string[]) => {
  await page.render(createElement(SettingsProvider, null, createElement(RegisteredDevices, { account: "acct", pcHere: false, settling: false, legacy: null,
    revokePairings: async (key: string) => { pairings.push(key); } })));
  await act(async () => {});
  await act(async () => { [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Remove")!.click(); });
};

it("reads no sign-in for the pairings step once My devices is gone before the account answers", async () => {
  const { block } = signedInAccount({ fresh: true });
  let release: () => void = () => {};
  block.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
  const pairings: string[] = [];
  try {
    await myDevicesWithPairings(pairings);
    await act(async () => { confirmButton().click(); });
    const reads = signedInHere.mock.calls.length;
    await page.render(null);
    await act(async () => { release(); });
    expect([signedInHere.mock.calls.length - reads, pairings]).toEqual([0, []]);
  } finally { keepShellAccount(null); }
});

it("starts no pairings step once My devices is gone while that step reads the sign-in", async () => {
  signedInAccount({ fresh: true });
  const pairings: string[] = [];
  try {
    await myDevicesWithPairings(pairings);
    // the removal's own reads answer at once; the one after the account's answer waits
    let answer: (session: AccountSession) => void = () => {};
    let sessionReads = 0;
    const answered = signedInHere.getMockImplementation()!;
    signedInHere.mockImplementation(() => ++sessionReads < 3 ? answered() : new Promise<AccountSession | undefined>((resolve) => { answer = resolve; }));
    await act(async () => { confirmButton().click(); });
    expect(sessionReads).toBe(3);
    await page.render(null);
    await act(async () => { answer(SIGNED_IN); });
    expect(pairings).toEqual([]);
  } finally { keepShellAccount(null); }
});

it("keeps an accepted removal accepted when the sign-in for the pairings step has ended", async () => {
  const { block } = signedInAccount({ fresh: true });
  const pairings: string[] = [];
  try {
    await myDevicesWithPairings(pairings);
    const answered = signedInHere.getMockImplementation()!;
    let sessionReads = 0;
    // only the pairings step's read finds the sign-in ended; the list's reads still answer
    signedInHere.mockImplementation(() => ++sessionReads === 3 ? Promise.resolve(undefined) : answered());
    await act(async () => { confirmButton().click(); });
    expect([signers(block).length, pairings, dialog() === null]).toEqual([1, [], true]);
  } finally { keepShellAccount(null); }
});

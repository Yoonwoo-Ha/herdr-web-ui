import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { PairedDevice } from "../../../../packages/protocol/protocol.ts";
import * as Api from "../lib/api.ts";
import * as Leave from "../lib/account/leave.ts";
import { registeredDevices } from "../../../../packages/account/registeredDevices.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "../lib/account/myPcs.ts";
import { AccountService } from "../../../../packages/account/service.ts";
import { AccountServiceError, type DirectoryPc } from "../../../../packages/account/service-wire.ts";
import * as Store from "../../../../packages/account/store.ts";
import { SettingsProvider } from "../lib/settings.ts";
import * as SavedPcs from "../lib/relay/updateFlow.ts";
import * as SavedPcsLoader from "../lib/relay/savedPcs.ts";
import * as UseRelay from "../lib/useRelay.ts";
import { AccountManageLists } from "./AccountManage.tsx";
import { DEVICES_REREAD_MS } from "./RegisteredDevices.tsx";
import { HostedAccountGroup } from "./AccountHead.tsx";
import { RelayShell } from "./RelayShell.tsx";
import { keepShellAccount } from "../lib/account/hostedSignIn.ts";
import { reportRead } from "../lib/relay/pcLinksReach.ts";
import { pcLinksDeviceKey } from "../../../../packages/protocol/pc-links.ts";

const NOW = Date.now();
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();
const device = (id: string, extra: Partial<PairedDevice> = {}): PairedDevice => ({ id, label: id, role: "drive", created_at: "", last_seen_at: "", current: false, ...extra });

let devices: PairedDevice[] = [];
let pcs: DirectoryPc[] = [];
/** PCL-1: the PCs a sign-in code listed and no one added, which only an app's own sign-in (`own`) is given */
let waiting: DirectoryPc[] = [];
let own = true;
const calls: string[] = [];
let deleteFails = false;
/** PCR-1: the service wants a fresh sign-in for a removal, which only the sign-in again below ("fresh") has */
let refuseStale = false;
let readsFail = false;
let pcWait: Promise<void> | undefined, accountWait: Promise<void> | undefined;
let deviceReads = 0;
const SESSION = { account: "acct", provider: "github", service: "https://account.example", sign_in_id: "s", access_token: "a", refresh_token: "r", expires_at: NOW + 3_600_000 } satisfies Store.AccountSession;
let registered: import("../../../../packages/account/registeredDevices.ts").RegisteredDevice[] | null = null;
let signedOutHere = false, accountUnavailable = false;
let inShell = false;

function stubAccount(store: Store.AccountStore, myKey: string) {
  const service = AccountService.prototype;
  const forSignIn = service.forSignIn;
  return [
    spyOn(Api, "fetchDevices").mockImplementation(async () => { deviceReads++; await pcWait; if (readsFail) throw new Error("503 from the PC"); return devices; }),
    spyOn(Leave, "removeFromAccount").mockImplementation(async ({ account, key }) => {
      calls.push(`disconnect ${key}`);
      return { remove: { v: 1, kind: "remove", account, key, issued_at: ago(0), id: "remove", signer: myKey, signature: "test" }, unconfirmed: [], queued: [] };
    }),
    spyOn(Store.indexedAccountStore, "key").mockImplementation(() => store.key()),
    spyOn(Store.indexedAccountStore, "get").mockImplementation((name) => store.get(name)),
    spyOn(service, "listPcs").mockImplementation(async () => { if (readsFail) throw new Error("503 from the service"); return pcs; }),
    spyOn(service, "ownSignIn").mockImplementation(async () => own),
    spyOn(service, "listUnconfirmedPcs").mockImplementation(async () => waiting),
    spyOn(service, "session").mockImplementation(async () => signedOutHere ? undefined : SESSION),
    spyOn(service, "registeredDevices").mockImplementation(async () => {
      await accountWait;
      if (accountUnavailable) throw new Error("503 from the account");
      return registered === null ? null : { rows: registered };
    }),
    spyOn(service, "forSignIn").mockImplementation(function (this: AccountService, signIn: Store.AccountSession) {
      const bound = forSignIn.call(this, signIn);
      bound.deletePc = async (id, listing) => {
        if (deleteFails) throw new Error("502 from the service");
        if (refuseStale && signIn.sign_in_id !== "fresh") throw new AccountServiceError(403, "reauth_required", "Sign in again first");
        calls.push(`remove ${id}${listing === undefined ? "" : ` listing ${listing}`}`);
      };
      return bound;
    }),
    spyOn(UseRelay, "inRelayShell").mockImplementation(() => inShell),
    spyOn(SavedPcs, "forgetSavedPc").mockImplementation(async (id) => { calls.push(`forget pairing ${id}`); }),
  ];
}

const textOf = (node: Element): string => node.textContent ?? "";

describe("Manage account's devices and PCs", () => {
  let page: Page;
  let warn: typeof console.warn;
  let store: Store.AccountStore, ownKey: Store.AccountKey, MY_KEY: string;
  let spies: ReturnType<typeof stubAccount> = [];

  beforeEach(async () => {
    warn = console.warn;
    console.warn = () => {};
    calls.length = 0;
    deleteFails = false;
    refuseStale = false;
    readsFail = false;
    pcWait = accountWait = undefined;
    registered = null;
    signedOutHere = false;
    accountUnavailable = false;
    deviceReads = 0;
    store = Store.memoryAccountStore();
    ownKey = await store.key();
    MY_KEY = ownKey.public_spki;
    await store.set("session", SESSION);
    spies = stubAccount(store, MY_KEY);
    waiting = [];
    own = true;
    devices = [
      device("me", { current: true, account: "acct", account_key: MY_KEY, connection: { route: "relay", rtt_ms: 9 } as NonNullable<PairedDevice["connection"]> }),
      device("Lost phone", { account: "acct", account_key: "phone-key" }),
      device("Other account", { account: "other", account_key: "x-key" }),
      device("Cookie browser"),
    ];
    pcs = [
      { server_id: "a".repeat(32), label: "Desk", public_key: null, relay: null, added_at: ago(60 * 24 * 300), last_seen_at: ago(2) },
      { server_id: "b".repeat(32), label: "Dead box", public_key: null, relay: null, added_at: ago(60), last_seen_at: ago(30) },
    ] as DirectoryPc[];
    page = openPage("https://pc.example/");
    page.setGlobals({ Event: page.window.Event });
    Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
    page.window.cancelAnimationFrame = () => {};
    page.window.innerWidth = 1440;
    page.window.innerHeight = 900;
  });

  afterEach(async () => {
    try {
      await page.close();
    } finally {
      for (const spy of spies) spy.mockRestore();
      spies = [];
      console.warn = warn;
    }
  });

  // The account sheet and confirmation are portals into the page body.
  const body = () => document.body;
  const mount = async (props: { watching?: boolean; onLeave?: () => Promise<void> } = {}): Promise<HTMLElement> => {
    await page.render(createElement(SettingsProvider, { children: createElement(AccountManageLists, { account: "acct", watching: props.watching ?? false, ...(props.onLeave ? { onLeave: props.onLeave } : {}) }) }));
    return body();
  };
  const one = <E extends Element = HTMLElement,>(root: Element, selector: string): E => {
    const matches = root.querySelectorAll<E>(selector);
    if (matches.length !== 1) throw new Error(`Expected 1 element matching ${selector}, found ${matches.length}`);
    return matches[0]!;
  };
  const rows = (root: HTMLElement, list: string) => [...one(root, `[data-testid="${list}"]`).querySelectorAll("li")].map(textOf);
  const action = (root: HTMLElement, name: string) => one(root, `button[data-action="${name}"]`);
  const dialog = (root: HTMLElement) => one(root, '[role="alertdialog"]');
  const press = (root: HTMLElement, label: string) => {
    const button = [...dialog(root).querySelectorAll("button")].find((node) => textOf(node) === label);
    if (!button) throw new Error(`Missing confirmation button: ${label}`);
    button.click();
  };

  it("lists the account's other devices on this PC, one line each, and disconnects one after a single confirm", async () => {
    const root = await mount();
    expect(rows(root, "account-devices")).toEqual(["OfflineLost phoneDisconnect"]);
    await act(async () => { action(root, "disconnect-device").click(); });
    expect(textOf(dialog(root))).toContain("Disconnect Lost phone?");
    expect(calls).toEqual([]);
    await act(async () => { press(root, "Disconnect"); });
    expect(calls).toEqual(["disconnect phone-key"]);
    expect([...root.querySelectorAll('[role="alertdialog"]')]).toHaveLength(0);
  });

  it("shows registered devices from the account even when no PC is open, marking this sign-in rather than a same-named device", async () => {
    registered = [
      { key: "old", no: 1, label: "Tablet", os: "android", lastUse: null, current: false },
      { key: "new", no: 2, label: "Tablet", os: "android", lastUse: "2026-11-30", current: true },
    ];
    await page.render(createElement(SettingsProvider, { children: createElement(AccountManageLists, { account: "acct", pcHere: false, watching: false }) }));
    const shown = rows(body(), "account-devices");
    expect(shown).toHaveLength(2);
    expect(shown[0]).toContain("Last use unknown");
    expect(shown[0]).not.toContain("This device");
    expect(shown[1]).toContain("This device");
    expect(shown[1]).toContain("In use now");
    expect(deviceReads).toBe(0);
  });

  it("shows the current Mac in use even when the account has no last-used day", async () => {
    const response = registeredDevices({ device_removal: true, devices: [{ key: MY_KEY, no: 1, label: "Ovis Desktop (Mac)",
      os: "macos", last_used_day: null, current: true, removed: false }] });
    if (!response) throw new Error("Expected a device-management response");
    registered = [...response.rows, { key: "phone", no: 2, label: "Phone", os: "android", lastUse: "2026-12-09", current: false }];
    const root = await mount();
    const names = [...one(root, '[data-testid="account-devices"]').querySelectorAll(".account-manage-name")];
    expect(names.map(el => el.querySelector(".account-device-meta")?.textContent)).toEqual(["macOS · In use now", "Android · Last used 2026-12-09"]);
    expect(names[0]?.textContent).toContain("Ovis Desktop (Mac) · This device");
  });

  it("dates a device from any source that has its day, the newest, when the account's own list has none", async () => {
    // the account's list has no day for the phone yet; this PC's row of it and another PC's answer do
    registered = [{ key: MY_KEY, no: 1, label: "Desk", os: "linux", lastUse: null, current: true },
      { key: "phone-key", no: 2, label: "Phone", os: "android", lastUse: null, current: false },
      { key: "tablet-key", no: 3, label: "Tablet", os: "android", lastUse: "2026-12-01", current: false }];
    devices = [...devices.filter(d => d.account_key !== "phone-key"), device("Lost phone", { account: "acct", account_key: "phone-key", through_account: true, last_seen_at: "2026-12-07T00:00:00.000Z" })];
    reportRead({ byPc: new Map(), connectedDevices: new Set(), deviceDays: new Map([[pcLinksDeviceKey("tablet-key"), "2026-12-08"], [pcLinksDeviceKey("phone-key"), "2026-12-06"]]) });
    try {
      const root = await mount();
      const metas = [...one(root, '[data-testid="account-devices"]').querySelectorAll(".account-device-meta")].map(el => el.textContent);
      expect(metas).toEqual(["Linux · In use now", "Android · Last used 2026-12-07", "Android · Last used 2026-12-08"]);
    } finally { reportRead(null); }
  });

  describe("a My devices list left open", () => {
    // the minute's timer, run by the test; every other timer runs as it would
    const minute = new Map<number, () => void>();
    let set: ReturnType<typeof spyOn>, clear: ReturnType<typeof spyOn>;
    let hidden = false, timers = 0;
    beforeEach(() => {
      minute.clear();
      hidden = false;
      Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
      const originalSet = globalThis.setInterval, originalClear = globalThis.clearInterval;
      set = spyOn(globalThis, "setInterval").mockImplementation(((callback: () => void, ms?: number, ...rest: unknown[]) => {
        if (ms !== DEVICES_REREAD_MS) return originalSet(callback, ms, ...rest);
        const id = 1e9 + ++timers;
        minute.set(id, callback);
        return id;
      }) as unknown as typeof setInterval);
      clear = spyOn(globalThis, "clearInterval").mockImplementation(((id?: number) => { if (!minute.delete(id!)) originalClear(id); }) as typeof clearInterval);
    });
    afterEach(() => { set.mockRestore(); clear.mockRestore(); });
    const tick = () => act(async () => { for (const callback of [...minute.values()]) callback(); });
    const names = () => rows(body(), "account-devices").map((row) => row.split("Linux")[0]);
    const show = (shown: boolean) => act(async () => { hidden = !shown; document.dispatchEvent(new Event("visibilitychange")); });

    it("drops a device removed from another one within a minute while shown, waits while hidden and reads at once on return, and stops once closed", async () => {
      const me = { key: MY_KEY, no: 1, label: "Desk", os: "linux" as const, lastUse: null, current: true };
      const phone = { key: "phone", no: 2, label: "Phone", os: "linux" as const, lastUse: null, current: false };
      const tablet = { key: "tablet", no: 3, label: "Tablet", os: "linux" as const, lastUse: null, current: false };
      registered = [me, phone, tablet];
      await page.render(<SettingsProvider><AccountManageLists account="acct" pcHere={false} watching={false} /></SettingsProvider>);
      expect(names()).toEqual(["Desk · This device", "Phone", "Tablet"]);
      expect(minute.size).toBe(1);
      // removed on another device of the account: no focus, no reload
      registered = [me, tablet];
      await tick();
      expect(names()).toEqual(["Desk · This device", "Tablet"]);
      // a hidden page keeps no timer, and reads at once when it shows again
      await show(false);
      expect(minute.size).toBe(0);
      registered = [me];
      expect(names()).toEqual(["Desk · This device", "Tablet"]);
      await show(true);
      expect(names()).toEqual(["Desk · This device"]);
      expect(minute.size).toBe(1);
      await page.render(null);
      expect(minute.size).toBe(0);
    });

    it("keeps the list it read last, and an open Remove, through a minute's read that failed", async () => {
      keepShellAccount({ signOut: () => {}, leave: async () => ({ left: true, message: null }), deleteAccount: async () => null, signOutEverywhere: async () => null });
      try {
        const me = { key: MY_KEY, no: 1, label: "Desk", os: "linux" as const, lastUse: null, current: true };
        await store.set("signin_key", { account: "acct", sign_in_id: "s", key: ownKey, no: 1 });
        registered = [me, { key: "phone", no: 2, label: "Phone", os: "linux" as const, lastUse: null, current: false }];
        await page.render(<SettingsProvider><AccountManageLists account="acct" pcHere={false} watching={false} /></SettingsProvider>);
        expect(names()).toEqual(["Desk · This device", "Phone"]);
        const phoneRow = [...one(body(), '[data-testid="account-devices"]').querySelectorAll("li")].find((li) => textOf(li).startsWith("Phone"))!;
        await act(async () => { one(phoneRow, "button").click(); });
        expect(textOf(dialog(body()))).toContain("Remove Phone from your account?");
        accountUnavailable = true;
        await tick();
        expect(names()).toEqual(["Desk · This device", "Phone"]);
        expect(textOf(dialog(body()))).toContain("Remove Phone from your account?");
      } finally {
        keepShellAccount(null);
      }
    });

    it("hands an ended sign-in (this device removed from the account) to the page at the next minute's read", async () => {
      registered = [{ key: MY_KEY, no: 1, label: "Desk", os: "linux", lastUse: null, current: true }];
      const signedOut = mock(() => {});
      await page.render(<SettingsProvider><AccountManageLists account="acct" watching={false} onSignedOut={signedOut} /></SettingsProvider>);
      expect(signedOut).not.toHaveBeenCalled();
      signedOutHere = true;
      await tick();
      expect(signedOut).toHaveBeenCalledTimes(1);
    });
  });

  it.each(["signed-out", "unreachable"])("keeps this PC's paired-device list when the account is %s", async (reason) => {
    signedOutHere = reason === "signed-out";
    accountUnavailable = reason === "unreachable";
    const root = await mount();
    expect(rows(root, "account-devices")).toEqual(["OfflineLost phoneDisconnect"]);
  });

  it("keeps the PC section through a slow and then failed read, and retries only that list", async () => {
    registered = [{ no: 1, key: "registered", current: false, label: "Tablet", os: null, lastUse: null }];
    const gate = Promise.withResolvers<void>();
    pcWait = gate.promise;
    const root = await mount();
    expect(rows(root, "account-devices")[0]).toContain("Tablet");
    expect(rows(root, "account-pairings")).toEqual(["Loading…"]);
    readsFail = true;
    await act(async () => gate.resolve());
    expect(rows(root, "account-pairings")[0]).toContain("Devices could not be loaded.");
    readsFail = false;
    await act(async () => one(root, '[data-testid="account-pairings"] button').click());
    expect(rows(root, "account-pairings")).toEqual(["OfflineLost phoneDisconnect"]);
    expect(deviceReads).toBe(2);
  });

  it("lists a PC a sign-in code listed and no one added, whose card may be closed, and removes that listing after one confirm, forgetting no pairing", async () => {
    inShell = true;
    waiting = [{ server_id: "c".repeat(32), label: "Stranger", public_key: null, relay: null, added_at: ago(60 * 24), last_seen_at: null, unconfirmed: true, listing_id: "l1" }] as DirectoryPc[];
    try {
      const root = await mount();
      expect(rows(root, "account-pcs")).toEqual(["Seen recentlyDesk", "OffDead boxRemove", "Stranger · Not added: listed with a sign-in codeRemove"]);
      await act(async () => { one(one(root, "[data-unconfirmed-pc-row]"), "button").click(); });
      expect(textOf(dialog(root))).toContain("Stranger was listed in your account with a sign-in code and never added.");
      await act(async () => { press(root, "Remove"); });
      expect(calls).toEqual([`remove ${"c".repeat(32)} listing l1`]);
    } finally { inShell = false; }
  });

  it("offers no Remove for a waiting PC the account service names no listing of, which only a removal of the whole PC could end", async () => {
    waiting = [{ server_id: "c".repeat(32), label: "Stranger", public_key: null, relay: null, added_at: ago(60), last_seen_at: null, unconfirmed: true }] as DirectoryPc[];
    const root = await mount();
    expect(rows(root, "account-pcs").at(-1)).toBe("Stranger · Not added: listed with a sign-in code");
  });

  it("lists no unconfirmed PC for a device code's sign-in, which removes none", async () => {
    own = false;
    waiting = [{ server_id: "c".repeat(32), label: "Stranger", public_key: null, relay: null, added_at: ago(5), last_seen_at: null, unconfirmed: true }] as DirectoryPc[];
    const root = await mount();
    expect(rows(root, "account-pcs")).toEqual(["Seen recentlyDesk", "OffDead boxRemove"]);
  });

  it("offers Remove on an offline PC whatever its age, never on one heard from lately, and removes it after one confirm", async () => {
    const root = await mount();
    expect(rows(root, "account-pcs")).toEqual(["Seen recentlyDesk", "OffDead boxRemove"]);
    await act(async () => { action(root, "remove-pc").click(); });
    expect(textOf(dialog(root))).toContain("Remove Dead box from your account?");
    await act(async () => { press(root, "Remove"); });
    expect(calls).toEqual([`remove ${"b".repeat(32)}`]);
  });

  it("forgets this device's own pairing with a PC it removes in the relay shell, once the account let the PC go", async () => {
    inShell = true;
    try {
      const root = await mount();
      await act(async () => { action(root, "remove-pc").click(); });
      await act(async () => { press(root, "Remove"); });
      expect(calls).toEqual([`remove ${"b".repeat(32)}`, `forget pairing ${"b".repeat(32)}`]);
    } finally { inShell = false; }
  });

  it("still removes a PC from the account when the saved PCs' module cannot load, and keeps this device's pairing", async () => {
    inShell = true;
    const failed = spyOn(SavedPcsLoader, "loadSavedPcs").mockImplementation(() => Promise.reject(new Error("chunk gone")));
    try {
      const root = await mount();
      await act(async () => { action(root, "remove-pc").click(); });
      await act(async () => { press(root, "Remove"); });
      // the account let the PC go; the pairing is untouched, and the confirm stays open with the load's failure in it
      expect(calls).toEqual([`remove ${"b".repeat(32)}`]);
      expect(failed).toHaveBeenCalledTimes(1);
      expect(textOf(one(dialog(root), '[role="alert"]'))).not.toBe("");
    } finally { failed.mockRestore(); inShell = false; }
  });

  it("tells two PCs of one name apart by the start of their relay IDs, in their rows and in Remove's confirm", async () => {
    pcs = [
      { server_id: `0105${"a".repeat(28)}`, label: "Desk", public_key: null, relay: null, added_at: ago(60), last_seen_at: ago(2) },
      { server_id: `29c6${"b".repeat(28)}`, label: "Desk", public_key: null, relay: null, added_at: ago(60), last_seen_at: ago(30) },
      { server_id: "c".repeat(32), label: "Laptop", public_key: null, relay: null, added_at: ago(60), last_seen_at: ago(2) },
    ] as DirectoryPc[];
    const root = await mount();
    expect(rows(root, "account-pcs")).toEqual(["Seen recentlyDesk · 0105", "OffDesk · 29c6Remove", "Seen recentlyLaptop"]);
    await act(async () => { action(root, "remove-pc").click(); });
    expect(textOf(dialog(root))).toContain("Remove Desk · 29c6 from your account?");
    // a list read while the confirm is up, with that PC renamed, does not change the PC the confirm names
    pcs = [pcs[0]!, { ...pcs[1]!, label: "Lab" }, pcs[2]!];
    await act(async () => { window.dispatchEvent(new Event(ACCOUNT_PCS_CHANGED_EVENT)); });
    expect(rows(root, "account-pcs")).toEqual(["Seen recentlyDesk", "OffLabRemove", "Seen recentlyLaptop"]);
    expect(textOf(dialog(root))).toContain("Remove Desk · 29c6 from your account?");
  });

  it("keeps the confirm up with a retry line when the removal fails", async () => {
    deleteFails = true;
    const root = await mount();
    await act(async () => { action(root, "remove-pc").click(); });
    await act(async () => { press(root, "Remove"); });
    expect(textOf(one(dialog(root), '[role="alert"]'))).toBe("Dead box could not be removed. Try again.");
  });

it("PCR-1: a removal that wants a fresh sign-in closes the confirm, shows Sign in again inline on that PC's row, and removes that PC with the fresh sign-in", async () => {
    refuseStale = true;
    const signInsAgain: string[] = [];
    const scrolled: string[] = [];
    const savedScroll = page.window.HTMLElement.prototype.scrollIntoView;
    page.window.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this.getAttribute("data-pc-removal") ?? ""); };
    keepShellAccount({ signOut() {}, signOutEverywhere: async () => null, leave: async () => ({ left: true, message: null }), deleteAccount: async () => null,
      freshSignIn: async (from) => { signInsAgain.push(from.account); return { ...SESSION, sign_in_id: "fresh" } as Store.AccountSession; } });
    try {
      const root = await mount();
      await act(async () => { action(root, "remove-pc").click(); });
      await act(async () => { press(root, "Remove"); });
      expect([...root.querySelectorAll('[role="alertdialog"]')]).toHaveLength(0);
      const pcRow = one(root, `li[data-pc-id="${"b".repeat(32)}"]`);
      const prompt = one(pcRow, `[data-pc-removal="${"b".repeat(32)}"]`);
      expect(textOf(prompt)).toContain("Sign in again to remove it: your sign-in is more than ten minutes old.");
      expect(scrolled).toContain("b".repeat(32));
      expect(calls).toEqual([]);
      const again = [...pcRow.querySelectorAll("button")].find((node) => textOf(node) === "Sign in again")!;
      await act(async () => { again.click(); });
      expect(signInsAgain).toEqual(["acct"]);
      expect(calls).toEqual([`remove ${"b".repeat(32)}`]);
      expect(root.querySelectorAll('[data-pc-removal]')).toHaveLength(0);
    } finally {
      page.window.HTMLElement.prototype.scrollIntoView = savedScroll;
      keepShellAccount(null);
    }
  });

  it("says the lists could not be read rather than show an empty account", async () => {
    readsFail = true;
    const root = await mount();
    expect(rows(root, "account-devices")).toEqual(["Devices could not be loaded. Try again"]);
    expect(rows(root, "account-pcs")).toEqual(["PCs could not be loaded."]);
  });

  it("offers a watching device no PC removal", async () => {
    const root = await mount({ watching: true });
    expect([...root.querySelectorAll<HTMLButtonElement>('button[data-action="remove-pc"]')]).toHaveLength(0);
  });

  it("lets this device leave the account from its own row, after a confirm, where the page offers it", async () => {
    let left = 0;
    const root = await mount({ onLeave: async () => { left++; } });
    expect(rows(root, "account-devices")[0]).toBe("This deviceDisconnect");
    await act(async () => { action(root, "leave-account").click(); });
    expect(left).toBe(0);
    await act(async () => { press(root, "Disconnect"); });
    expect(left).toBe(1);
  });

  type Leave = (shown?: unknown) => Promise<{ readonly left: boolean; readonly message: string | null }>;
  type Everywhere = (asked?: unknown) => Promise<string | null>;
  const hosted = (leave: Leave, signOutEverywhere: Everywhere = async () => null) => ({
    provider: "github" as const, account: "acct", signOut() {}, leave, deleteAccount: async () => null, signOutEverywhere,
    session: { provider: "github" as const, account: "acct", service: "https://account.example", sign_in_id: "s", access_token: "a", refresh_token: "r", expires_at: Date.now() + 3_600_000 },
  });
  const group = (signIn: ReturnType<typeof hosted> | null) => createElement(SettingsProvider, { children: createElement(HostedAccountGroup, { signIn }) });
  const openSheet = async (signIn: ReturnType<typeof hosted>): Promise<HTMLElement> => {
    await page.render(group(signIn));
    await act(async () => { action(body(), "manage-account").click(); });
    return body();
  };

  it("names the account by the start of its ID, as ovis status does, for ovis add --account", async () => {
    const root = await openSheet({ ...hosted(async () => ({ left: true, message: null })), account: "acct_0123456789abcdef" });
    expect(textOf(one(root, 'div[data-account-id="true"]'))).toBe("Account IDacct_0123456");
  });

  it("offers a sign-in whose own way in still settles no PC Remove, sign-out of every device or account deletion", async () => {
    const until = new Date(Date.now() + 5 * 3_600_000).toISOString();
    const root = await openSheet({ ...hosted(async () => ({ left: true, message: null })), offered: async () => [],
      methods: async () => ({ identities: [{ provider: "google", added_at: ago(60 * 24 * 30) }, { provider: "github", added_at: ago(60), how: "email", deniable_until: until }], history: [] }) } as ReturnType<typeof hosted>);
    await act(async () => {});
    expect(rows(root, "account-pcs")).toEqual(["Seen recentlyDesk", "OffDead box"]);
    expect(root.querySelector('button[data-action="sign-out-everywhere"]')).toBeNull();
    expect(root.querySelector('button[data-action="delete-account"]')).toBeNull();
  });

  it("signs every device out from Manage account after one short confirm that says PCs stay", async () => {
    let asked = 0;
    const root = await openSheet(hosted(async () => ({ left: true, message: null }), async () => { asked++; return null; }));
    expect(textOf(action(root, "sign-out-everywhere"))).toBe("Sign out every device");
    await act(async () => { action(root, "sign-out-everywhere").click(); });
    expect(asked).toBe(0);
    expect(textOf(one(root, '[data-testid="sign-out-everywhere-says"]'))).toBe("Every browser and app is signed out of the account. Devices paired with a PC can still open it, so cut off a lost device with Disconnect.");
    expect(action(root, "sign-out-everywhere").getAttribute("data-confirm")).toBe("sign-out-everywhere");
    await act(async () => { action(root, "sign-out-everywhere").click(); });
    expect(asked).toBe(1);
  });

  it("keeps the sheet up with the reason when every device could not be signed out", async () => {
    const root = await openSheet(hosted(async () => ({ left: true, message: null }), async () => "Could not sign out every device. Try again."));
    await act(async () => { action(root, "sign-out-everywhere").click(); });
    await act(async () => { action(root, "sign-out-everywhere").click(); });
    expect(sheets(root)).toHaveLength(1);
    expect([...root.querySelectorAll('[role="alert"]')].map(textOf)).toContain("Could not sign out every device. Try again.");
    expect(textOf(action(root, "sign-out-everywhere"))).toBe("Sign out every device");
  });

  const leaveFromSheet = async (leave: Leave): Promise<HTMLElement> => {
    await page.render(group(hosted(leave)));
    const root = body();
    await act(async () => { action(root, "manage-account").click(); });
    await act(async () => { action(root, "leave-account").click(); });
    await act(async () => { press(root, "Disconnect"); });
    return root;
  };
  const sheets = (root: HTMLElement) => [...root.querySelectorAll('div[data-testid="manage-account"]')];

  it("keeps the sheet and its confirm up with the error when this device could not leave the account", async () => {
    const root = await leaveFromSheet(async () => ({ left: false, message: "This device could not leave the account. Try again." }));
    expect(textOf(one(dialog(root), '[role="alert"]'))).toBe("This device could not leave the account. Try again.");
    expect(sheets(root)).toHaveLength(1);
  });

  it("names the PCs that kept this device in the sheet after a partial leave whose sign-in went before its outcome came", async () => {
    // as leave.ts does: the stored sign-in is cleared (the hook reads null) while the leave still names the PCs
    const outcome = Promise.withResolvers<{ left: boolean; message: string | null }>();
    await page.render(group(hosted(() => outcome.promise)));
    const root = body();
    await act(async () => { action(root, "manage-account").click(); });
    await act(async () => { action(root, "leave-account").click(); });
    await act(async () => { press(root, "Disconnect"); });
    await page.render(group(null));
    expect(sheets(root)).toHaveLength(1);
    await act(async () => { outcome.resolve({ left: true, message: "These PCs still have it, so revoke it on them: Desk" }); });
    expect([...root.querySelectorAll('[role="alertdialog"]')]).toHaveLength(0);
    expect(sheets(root)).toHaveLength(1);
    expect(textOf(one(sheets(root)[0]!, '[role="alert"]'))).toBe("These PCs still have it, so revoke it on them: Desk");
  });

  const startScreen = async (): Promise<HTMLElement> => {
    const none = () => {};
    await page.render(createElement(SettingsProvider, { children: createElement(RelayShell, {
        state: { kind: "list", devices: [], account: { kind: "signed-in", provider: "github", error: null, pcs: [] } },
        scoped: false, iosTab: false, onSignIn: none, onPair: none, onRetry: none, onCancel: none, onBack: none, onForget: none, onUpdate: none, onMatch: none, onCodeStart: none, onCodeSubmit: none, onCodeMatch: none,
      }) }));
    return body();
  };
  const menuItem = (root: HTMLElement, id: string) => one(root, `button[data-item="${id}"]`);

  it("keeps the signed-in start screen's account in its ⋮ menu: who is signed in, Manage account and Sign out, and no link under the tabs", async () => {
    let signedOut = 0;
    keepShellAccount({ signOut: () => { signedOut += 1; }, leave: async () => ({ left: true, message: null }), deleteAccount: async () => null, signOutEverywhere: async () => null });
    try {
      const root = await startScreen();
      expect([...root.querySelectorAll('button[data-action="manage-account"]')]).toHaveLength(0);
      await act(async () => { action(root, "account-menu").click(); });
      const menu = one(root, '[role="menu"]');
      expect(textOf(menu)).toContain("Signed in with GitHub");
      expect([...menu.querySelectorAll("button")].map((node) => node.getAttribute("data-item"))).toEqual(["manage-account", "sign-out"]);
      await act(async () => { menuItem(root, "sign-out").click(); });
      expect(signedOut).toBe(1);
    } finally {
      keepShellAccount(null);
    }
  });

  it("opens Manage account from the signed-in start screen with no PC open, and removes an offline PC through the account service", async () => {
    const none = () => {};
    keepShellAccount({ signOut: none, leave: async () => ({ left: true, message: null }), deleteAccount: async () => null, signOutEverywhere: async () => null });
    try {
      const root = await startScreen();
      await act(async () => { action(root, "account-menu").click(); });
      await act(async () => { menuItem(root, "manage-account").click(); });
      // no PC answers here: the sheet asks none for its devices, and offers this device's own row
      expect(deviceReads).toBe(0);
      expect(rows(root, "account-devices")).toEqual(["This deviceDisconnect"]);
      expect(rows(root, "account-pcs")).toEqual(["Seen recentlyDesk", "OffDead boxRemove"]);
      await act(async () => { action(root, "remove-pc").click(); });
      await act(async () => { press(root, "Remove"); });
      expect(calls).toEqual([`remove ${"b".repeat(32)}`]);
    } finally {
      keepShellAccount(null);
    }
  });

  it("closes the sheet once this device left everywhere", async () => {
    const root = await leaveFromSheet(async () => ({ left: true, message: null }));
    expect(sheets(root)).toHaveLength(0);
  });

  it.each([true, false])("keeps the hosted disconnect and closes its sheet, registered self: %s", async (hasRegistration) => {
    registered = hasRegistration ? [{ key: MY_KEY, no: 1, label: "Phone", current: true, os: "ios", lastUse: null }] : [];
    const leave = mock(async () => ({ left: true, message: null }));
    const root = await openSheet(hosted(leave));
    await act(async () => { one(root, '[data-testid="account-devices"] button').click(); });
    expect(leave).not.toHaveBeenCalled();
    await act(async () => { press(root, "Disconnect"); });
    expect(leave).toHaveBeenCalledWith({ account: "acct" });
    expect(sheets(root)).toHaveLength(0);
  });

  it("keeps the hosted sheet to name a PC that still has this device after registered self-removal", async () => {
    registered = [{ key: MY_KEY, no: 1, label: "Phone", current: true, os: "ios", lastUse: null }];
    const root = await openSheet(hosted(async () => ({ left: true, message: "Desk still has this device" })));
    await act(async () => { one(root, '[data-testid="account-devices"] button').click(); });
    await act(async () => { press(root, "Disconnect"); });
    expect(textOf(one(one(root, '[data-testid="manage-account"]'), '[role="alert"]'))).toBe("Desk still has this device");
  });

  it("keeps hosted Disconnect usable across a pending and then failed registered list", async () => {
    const gate = Promise.withResolvers<void>();
    accountWait = gate.promise;
    const leave = mock(async () => {});
    await page.render(<SettingsProvider><AccountManageLists account="acct" watching={false} pcHere={false} onLeave={leave} /></SettingsProvider>);
    const root = body();
    expect(rows(root, "account-devices")).toEqual(["This deviceDisconnect", "Loading…"]);
    await act(async () => action(root, "leave-account").click());
    accountUnavailable = true;
    await act(async () => gate.resolve());
    expect(rows(root, "account-devices")[0]).toBe("This deviceDisconnect");
    expect(rows(root, "account-devices")[1]).toContain("Devices could not be loaded.");
    await act(async () => press(root, "Disconnect"));
    expect(leave).toHaveBeenCalledWith({ account: "acct" });
  });

  it("draws the account's ways to sign in first in the hosted sheet, with only its Account ID above them", async () => {
    const withWays = { ...hosted(async () => ({ left: true, message: null })), methods: async () => ({ identities: [{ provider: "github" as const, added_at: ago(60) }], history: [] }) };
    const root = await openSheet(withWays);
    const parts = [...one(root, ".account-manage-body").children];
    const ways = parts.findIndex((part) => part.classList.contains("account-methods"));
    expect(parts.slice(0, ways).map((part) => part.hasAttribute("data-account-id"))).toEqual([true]);
    expect([...parts[ways]?.querySelectorAll("li.account-method") ?? []].map((chip) => chip.getAttribute("data-provider"))).toEqual(["github"]);
  });
});

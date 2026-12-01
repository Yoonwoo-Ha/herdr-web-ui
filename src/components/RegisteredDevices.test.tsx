import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { parseSafetyRecord, readAccountRecord, verifySafetyRecord } from "../../shared/account-records.ts";
import { keepAddPcWaiting, readAddPcWaiting } from "../lib/account/addThisPc.ts";
import { keepShellAccount } from "../lib/account/hostedSignIn.ts";
import { indexedAccountStore, newKey } from "../lib/account/store.ts";
import { fakeIndexedDB } from "../lib/indexedDB.fake.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { nativeTransport, setTransport } from "../lib/transport.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { AccountManageLists } from "./AccountManage.tsx";
import { RegisteredDevices } from "./RegisteredDevices.tsx";

const SERVICE = "https://account.example";
const pendingPc = () => ({ name: "Desk", serverId: "pc", account: session.account, until: Date.now() + 30 * 60_000, listedAt: Date.now() });
const session = { account: "acct", sign_in_id: "phone", service: SERVICE, access_token: "access", refresh_token: "refresh",
  expires_at: Date.now() + 3_600_000, provider: "google" } as const;
const own = await newKey(), lost = await newKey();
const phone = { key: own.public_spki, no: 7, label: "Phone", current: true, removed: false };
const tablet = { key: lost.public_spki, no: 2, label: "Tablet", current: false, removed: false };
let rows = [phone, tablet];
let listReads = 0;
let olderRemoval: boolean | undefined;
let api: ((path: string, init?: RequestInit) => Promise<Response>) | undefined;
const registrationCalls: string[] = [];
let page: Page;
let posted: ReturnType<typeof Promise.withResolvers<{ id: string; kind: string }>>;
let answer: ReturnType<typeof Promise.withResolvers<Response>>;
let opened: ReturnType<typeof Promise.withResolvers<URL>>;
const signedOut = mock(() => {});
const pulls: string[] = [];
const globals = new Map<string, PropertyDescriptor | undefined>();

beforeEach(async () => {
  page = openPage("https://pc.example/");
  for (const key of ["indexedDB", "HTMLElement", "Event"]) {
    globals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value: key === "indexedDB" ? fakeIndexedDB().factory : key === "Event" ? page.window.Event : page.window.HTMLElement });
  }
  opened = Promise.withResolvers();
  Object.defineProperty(page.window, "ovisAccount", { configurable: true, value: { service: SERVICE, start: async () => "http://127.0.0.1:4321/callback", open: async (address: string) => {
    const url = new URL(address);
    opened.resolve(url);
    return `?error=access_denied&state=${url.searchParams.get("state")}`;
  } } });
  await indexedAccountStore.set("session", session);
  await indexedAccountStore.set("signin_key", { account: session.account, sign_in_id: session.sign_in_id, key: own, no: phone.no });
  posted = Promise.withResolvers(); answer = Promise.withResolvers();
  signedOut.mockClear(); pulls.length = 0; rows = [phone, tablet];
  listReads = 0; api = undefined; registrationCalls.length = 0;
  olderRemoval = true;
  const send = async (input: Request | string | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input, SERVICE);
    if (url.pathname === "/v1/devices/challenge" || (url.pathname === "/v1/devices" && init?.method === "POST")) {
      registrationCalls.push(url.pathname);
      if (api) return api(url.pathname, init);
      return Response.json({}, { status: 403 });
    }
    if (url.pathname === "/v1/devices") {
      listReads++;
      return Response.json({ device_removal: true, older_device_removal: olderRemoval, devices: [null, ...rows, { ...phone, no: "bad" }] });
    }
    if (url.pathname === "/v1/devices/remove") {
      posted.resolve(JSON.parse(String(init?.body)).record);
      return answer.promise;
    }
    if (url.searchParams.has("fresh")) pulls.push(url.pathname);
    if (api) return api(url.pathname, init);
    return Response.json({ machines: [] });
  };
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(send, { preconnect: fetch.preconnect }));
  setTransport({ ...nativeTransport, fetch: send });
  await page.render(<SettingsProvider><RegisteredDevices account="acct" pcHere settling={false} legacy={null} onSignedOut={signedOut} /></SettingsProvider>);
});

afterEach(async () => {
  keepShellAccount(null);
  answer.resolve(Response.json({}, { status: 500 }));
  await page.close();
  setTransport(nativeTransport); mock.restore();
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
});

async function ask(label: string) {
  const button = [...page.container.querySelectorAll("li")].find((row) => row.textContent?.includes(label))?.querySelector("button");
  if (!button) throw new Error(`No removal for ${label}`);
  await act(async () => { button.click(); });
  const confirm = document.querySelector<HTMLButtonElement>('[role="alertdialog"] .btn-danger');
  if (!confirm) throw new Error("No confirmation");
  return confirm;
}

async function submit(label: string) {
  const confirm = await ask(label);
  await act(async () => { confirm.click(); await posted.promise; });
  return posted.promise;
}

it.each([true, false])("signs the displayed target, contacts the PC only after a matching receipt (self: %s)", async (self) => {
  const waiting = pendingPc();
  keepAddPcWaiting(waiting);
  const record = await submit(self ? "Phone" : "Tablet");
  expect(readAddPcWaiting()).toEqual(waiting);
  if (self) {
    expect(await readAccountRecord(record)).toMatchObject({ kind: "remove", key: own.public_spki, signer: own.public_spki, account: session.account });
  } else {
    const block = parseSafetyRecord(record);
    if (block.kind !== "block") throw new Error("Expected a block");
    expect(await verifySafetyRecord(block)).toBe(true);
    expect(block).toMatchObject({ target: lost.public_spki, target_no: 2, signer: own.public_spki, signer_no: 7, account: session.account });
  }
  expect(pulls).toEqual([]);
  expect(signedOut).not.toHaveBeenCalled();
  rows = self ? [tablet] : [phone];
  await act(async () => { answer.resolve(Response.json({ id: record.id })); });
  expect(pulls).toEqual(["/api/account/status"]);
  expect(signedOut).toHaveBeenCalledTimes(self ? 1 : 0);
  expect(readAddPcWaiting()).toEqual(self ? null : waiting);
  expect(await indexedAccountStore.get("session")).toEqual(self ? undefined : session);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  if (!self) expect(page.container.textContent).not.toContain("Tablet");
});

it("keeps the current registration and its confirmation on an unrelated receipt", async () => {
  const waiting = pendingPc();
  keepAddPcWaiting(waiting);
  await submit("Phone");
  await act(async () => { answer.resolve(Response.json({ id: "another-receipt" })); });
  expect(document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toBe("Phone could not be removed. Try again.");
  expect(await indexedAccountStore.get("session")).toEqual(session);
  expect(readAddPcWaiting()).toEqual(waiting);
  expect(signedOut).not.toHaveBeenCalled();
  expect(pulls).toEqual([]);
});

it.each(["reauth_required", "session_not_fresh", "two_step_required"])("handles %s without telling a PC that removal succeeded", async (code) => {
  await submit("Tablet");
  await act(async () => { answer.resolve(Response.json({ error: { code } }, { status: 403 })); });
  expect(pulls).toEqual([]);
  if (code === "two_step_required") {
    expect(document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toContain("two-step verification");
  } else {
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect([...page.container.querySelectorAll("button")].map((el) => el.textContent)).toContain("Sign in again");
    if (code === "reauth_required") {
      const again = [...page.container.querySelectorAll("button")].find((el) => el.textContent === "Sign in again");
      await act(async () => { again?.click(); await opened.promise; });
      expect((await opened.promise).searchParams.get("reauth")).toBe("1");
    }
  }
});

it("reads the new registration instead of sending a removal when the key changed after confirmation opened", async () => {
  const confirm = await ask("Phone");
  await indexedAccountStore.set("signin_key", { account: session.account, sign_in_id: session.sign_in_id, key: lost, no: 2 });
  rows = [{ ...tablet, current: true }];
  await act(async () => { confirm.click(); });
  expect(page.container.textContent).not.toContain("Phone");
  expect(page.container.textContent).toContain("Tablet · This device");
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(pulls).toEqual([]);
});

it("does not offer a dead sign-in button if the sign-in surface is gone when the refusal arrives", async () => {
  await submit("Tablet");
  Reflect.deleteProperty(page.window, "ovisAccount");
  await act(async () => { answer.resolve(Response.json({ error: { code: "reauth_required" } }, { status: 403 })); });
  expect(page.container.querySelector('[role="status"]')?.textContent).toContain("two-step verification");
  expect([...page.container.querySelectorAll("button")].map(button => button.textContent)).not.toContain("Sign in again");
});

it("skips malformed siblings and never registers a missing key to remove a device", async () => {
  expect(page.container.querySelectorAll("li")).toHaveLength(2);
  const confirm = await ask("Tablet");
  await indexedAccountStore.set("signin_key", undefined);
  const before = listReads;
  await act(async () => { confirm.click(); });
  expect(listReads).toBeGreaterThan(before);
  expect(registrationCalls).toEqual([]);
  expect(await indexedAccountStore.get("signin_key")).toBeUndefined();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it.each([[true, false], [false, false], [true, true], [false, true]])("disconnects only matching keys or warns, including after a lost answer (matching: %s, retry: %s)", async (matching, retry) => {
  const member = await indexedAccountStore.key();
  const independent = await newKey();
  const paired = new Set([independent.public_spki, ...(matching ? [lost.public_spki] : [])]);
  const applied = Promise.withResolvers<void>();
  spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  api = async (path, init) => {
    if (path === "/api/devices") return Response.json({ devices: [
      { id: "me", account: session.account, account_key: member.public_spki, current: true, role: "drive" },
      ...[...paired].map(key => ({ id: key, account: session.account, account_key: key, current: false, label: "Tablet", role: "drive" })),
    ] });
    if (path === "/api/account/records") {
      const record = await readAccountRecord(JSON.parse(String(init?.body)).records[0]);
      if (!record || record.kind !== "remove" || record.signer !== member.public_spki || record.account !== session.account) return Response.json({}, { status: 403 });
      paired.delete(record.key);
      applied.resolve();
      return Response.json({ results: [{ id: record.id, outcome: "applied" }] });
    }
    return Response.json({ pcs: [], machines: [] });
  };
  await page.render(<SettingsProvider><AccountManageLists account={session.account} watching={false} /></SettingsProvider>);
  const record = await submit("Tablet");
  expect(paired.size).toBe(matching ? 2 : 1);
  rows = [phone];
  if (retry) {
    await act(async () => { answer.reject(new TypeError("Connection lost")); });
    expect(document.querySelector('[role="alertdialog"] [role="alert"]')?.textContent).toContain("Try again");
    expect(paired.size).toBe(matching ? 2 : 1);
    answer = Promise.withResolvers(); posted = Promise.withResolvers();
    const confirm = document.querySelector<HTMLButtonElement>('[role="alertdialog"] .btn-danger')!;
    await act(async () => { confirm.click(); await posted.promise; });
  }
  await act(async () => {
    answer.resolve(retry ? Response.json({ error: { code: "target_removed" } }, { status: 409 }) : Response.json({ id: record.id }));
    if (matching) await applied.promise;
  });
  expect([...paired]).toEqual([independent.public_spki]);
  expect(page.container.querySelector('[data-testid="account-devices"]')?.textContent).not.toContain("Tablet");
  expect(page.container.querySelector('[data-testid="account-pairings"]')?.textContent).toContain("TabletDisconnect");
  if (!matching) expect(page.container.textContent).toContain("Check this device's pairings on your PCs.");
});

it("accepts the old sign-in's matching receipt without clearing the replacement sign-in or its pending PC addition", async () => {
  const record = await submit("Phone");
  const next = { ...session, sign_in_id: "replacement", access_token: "new-access", refresh_token: "new-refresh" };
  await indexedAccountStore.set("session", next);
  const waiting = pendingPc();
  keepAddPcWaiting(waiting);
  await act(async () => { answer.resolve(Response.json({ id: record.id })); });
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(await indexedAccountStore.get("session")).toEqual(next);
  expect(readAddPcWaiting()).toEqual(waiting);
  expect(signedOut).toHaveBeenCalledTimes(1);
  expect(pulls).toEqual(["/api/account/status"]);
});

it("after in-place sign-in, waits for the fresh key's registration before reading the list", async () => {
  const fresh = { ...session, sign_in_id: "fresh", access_token: "fresh-access", refresh_token: "fresh-refresh" };
  keepShellAccount({ signOut() {}, leave: async () => ({ left: false, message: null }), deleteAccount: async () => null,
    signOutEverywhere: async () => null, freshSignIn: async () => { await indexedAccountStore.set("session", fresh); return fresh; } });
  await submit("Tablet");
  await act(async () => { answer.resolve(Response.json({ error: { code: "reauth_required" } }, { status: 403 })); });
  const arrived = Promise.withResolvers<void>(), done = Promise.withResolvers<void>();
  api = async (path, init) => {
    if (path === "/v1/devices/challenge") return Response.json({ challenge_id: "one", challenge: "challenge" });
    if (path !== "/v1/devices" || init?.method !== "POST") throw new Error("Unexpected path: " + path);
    const { key } = JSON.parse(String(init.body));
    arrived.resolve();
    await done.promise;
    rows = [{ ...phone, no: 8, key }, tablet];
    return Response.json({ no: 8, key });
  };
  const before = listReads;
  const again = [...page.container.querySelectorAll("button")].find(button => button.textContent === "Sign in again")!;
  await act(async () => { again.click(); await arrived.promise; });
  expect(listReads).toBe(before);
  await act(async () => { done.resolve(); });
  expect(listReads).toBe(before + 1);
  expect(await indexedAccountStore.get("signin_key")).toMatchObject({ sign_in_id: "fresh", no: 8 });
  expect([...page.container.querySelectorAll("li")].find(row => row.textContent?.includes("Tablet"))?.querySelector("button")?.textContent).toBe("Remove");
});

it("limits focus reads to every 30 seconds and offers older removal only on an explicit capability", async () => {
  const now = Date.now() + 30_000;
  const clock = spyOn(Date, "now").mockReturnValue(now);
  const focus = () => act(async () => { page.window.dispatchEvent(new page.window.Event("focus")); });
  rows.push({ ...tablet, key: (await newKey()).public_spki, no: 8, label: "New" });
  const buttons = () => [...page.container.querySelectorAll("li")].filter(row => row.querySelector("button")).map(row => row.textContent?.split("Last use")[0]);
  olderRemoval = undefined;
  await focus();
  expect(buttons()).toEqual(["Phone · This device", "New"]);
  const reads = listReads;
  olderRemoval = true;
  clock.mockReturnValue(now + 29_999);
  await focus();
  expect(listReads).toBe(reads);
  clock.mockReturnValue(now + 30_000);
  await focus();
  expect(listReads).toBe(reads + 1);
  expect(buttons()).toEqual(["Phone · This device", "Tablet", "New"]);
});

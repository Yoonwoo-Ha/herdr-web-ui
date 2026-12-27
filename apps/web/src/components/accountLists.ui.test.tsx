/**
 * Two places that show one list of the account say the same of it, while a read fails and once another sign-in is stored.
 * Each case mounts both, as Settings does with Manage account open over it, or the start screen with its cards.
 */
import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";

import { AccountService } from "../../../../packages/account/service.ts";
import type { DirectoryPc } from "../../../../packages/account/service-wire.ts";
import type { RegisteredDevice } from "../../../../packages/account/registeredDevices.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, type AccountSession } from "../../../../packages/account/store.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "../../../../next/bridge/lib/account/myPcs.ts";
import { accountLists, useAccountDevices, type AccountLists } from "../lib/account/accountLists.ts";
import { fakeIndexedDB } from "../lib/indexedDB.fake.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { until as landed } from "../lib/test-helpers.ts";
import { nativeTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import { AccountManageLists } from "./AccountManage.tsx";
import { AccountSection, type AccountState } from "./AccountSection.tsx";
import { UnconfirmedPcNotices } from "./UnconfirmedPcNotices.tsx";

const signIn = (account: string): AccountSession => ({ service: "https://account.test", account, provider: "github",
  access_token: `a-${account}`, refresh_token: `r-${account}`, expires_at: Date.now() + 3_600_000, sign_in_id: `s-${account}` });
const pc = (label: string, extra: Pick<DirectoryPc, "unconfirmed" | "listing_id"> = {}): DirectoryPc => ({ server_id: label.padEnd(32, "0"), label, public_key: null, relay: null,
  added_at: new Date().toISOString(), last_seen_at: null, admitted_at: null, ...extra });
const device = (label: string): RegisteredDevice => ({ key: label, no: 1, label, os: "linux", lastUse: null, current: false });

let page: Page;
let fails: boolean;
/** holds back the service's answers while it is set */
let gate: Promise<void> | undefined;
let asks: { pcs: number; waiting: number; devices: number };
/** what each account's service answers, by the account whose sign-in asks */
let answers: Record<string, { pcs: DirectoryPc[]; waiting: DirectoryPc[]; devices: RegisteredDevice[] }>;

beforeEach(async () => {
  page = openPage("https://workstation.example.ts.net/");
  Object.defineProperty(page.window, "isSecureContext", { configurable: true, value: true });
  page.setGlobals({ indexedDB: fakeIndexedDB().factory, location: page.window.location, Event: page.window.Event, CustomEvent: page.window.CustomEvent,
    localStorage: page.window.localStorage, sessionStorage: page.window.sessionStorage });
  const meta = page.window.document.createElement("meta");
  meta.name = "ovis-pc-account-service";
  meta.content = "https://account.test";
  page.window.document.head.append(meta);
  fails = false;
  gate = undefined;
  asks = { pcs: 0, waiting: 0, devices: 0 };
  answers = {
    mine: { pcs: [pc("desk")], waiting: [pc("lap", { unconfirmed: true, listing_id: "l1" })], devices: [device("phone")] },
    other: { pcs: [pc("theirs")], waiting: [], devices: [device("tablet")] },
  };
  const answer = async <K extends keyof typeof asks>(kind: K): Promise<(typeof answers)[string][K]> => {
    asks[kind]++;
    await gate;
    const session = await indexedAccountStore.get("session");
    if (fails || session === undefined) throw new Error("503 from the service");
    return answers[session.account]![kind];
  };
  const service = AccountService.prototype;
  spyOn(service, "listPcs").mockImplementation(() => answer("pcs"));
  spyOn(service, "listUnconfirmedPcs").mockImplementation(() => answer("waiting"));
  spyOn(service, "registeredDevices").mockImplementation(async () => ({ rows: await answer("devices") }));
  spyOn(service, "ownSignIn").mockResolvedValue(true);
  spyOn(service, "identities").mockResolvedValue({ identities: [], history: [] });
  spyOn(service, "limits").mockResolvedValue(null);
  spyOn(console, "warn").mockImplementation(() => {});
  setTransport({ ...nativeTransport, fetch: async () => Response.json({ devices: [] }) });
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(async () => new Response(null, { status: 404 }), { preconnect: globalThis.fetch.preconnect }));
  await indexedAccountStore.set("session", signIn("mine"));
});

afterEach(async () => {
  await page.close();
  setTransport(nativeTransport);
  mock.restore();
});

const until = async (holds: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 400 && !holds(); turn++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  expect(holds()).toBe(true);
};
const failed = (...lists: (keyof AccountLists)[]): Promise<void> => until(() => lists.every((list) => accountLists()[list].get()?.error !== undefined));
const change = () => act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_PCS_CHANGED_EVENT)); });
/** Stores a sign-in, or none, as another tab does: this page hears of it over the tabs' channel alone, or not at all. */
const elsewhere = (session: AccountSession | undefined, told = true) => act(async () => {
  await new Promise<void>((resolve) => {
    const opened = indexedDB.open("ovis-account", 1);
    opened.onsuccess = () => {
      const written = opened.result.transaction("account", "readwrite");
      const account = written.objectStore("account");
      if (session === undefined) account.delete("session"); else account.put(session, "session");
      written.oncomplete = () => resolve();
    };
  });
  if (!told) return;
  const tab = new BroadcastChannel("ovis:account-store");
  tab.postMessage(ACCOUNT_SESSION_EVENT);
  tab.close();
});
const names = (list: string): string[] => [...document.querySelectorAll(`[data-testid="${list}"] .account-manage-name`)].map((row) => row.firstChild?.textContent ?? "");
const cards = (): number => document.querySelectorAll("[data-unconfirmed-pc]").length;

it("lists the PCs it knows in Settings and in Manage account alike while a read fails", async () => {
  let settings: AccountState | undefined;
  const at = (recheck: number) => page.render(<SettingsProvider><AccountSection onAccount={(state) => { settings = state; }} recheck={recheck} signInElsewhere /><AccountManageLists account="mine" watching={false} /></SettingsProvider>);
  const both = { settings: ["desk"], manage: ["desk", "lap"] };
  const shown = () => ({ settings: settings?.pcs?.map(({ name }) => name) ?? [], manage: names("account-pcs") });
  await at(0);
  await until(() => shown().settings.length + shown().manage.length === 3);
  expect(shown()).toEqual(both);
  fails = true;
  await at(1);
  await change();
  await failed("pcs", "waiting");
  await until(() => document.querySelector('[role="alert"]')?.textContent?.startsWith("The account service could not be reached.") === true);
  expect(shown()).toEqual(both);
  expect(settings?.noPcs).toBe(false);
});

it("stops saying the service could not be reached once Manage account has read the PCs again", async () => {
  let settings: AccountState | undefined;
  fails = true;
  await page.render(<SettingsProvider><AccountSection onAccount={(state) => { settings = state; }} signInElsewhere /><AccountManageLists account="mine" watching={false} /></SettingsProvider>);
  const said = () => [...document.querySelectorAll('[role="alert"]')].some(({ textContent }) => textContent?.startsWith("The account service could not be reached."));
  await until(said);
  fails = false;
  answers["mine"]!.pcs = [];
  await change();
  await until(() => settings?.pcs?.length === 0);
  expect({ said: said(), noPcs: settings?.noPcs }).toEqual({ said: false, noPcs: true });
});

it("lists a waiting PC on its card and in Manage account alike while a read fails", async () => {
  await page.render(<SettingsProvider><UnconfirmedPcNotices /><AccountManageLists account="mine" watching={false} /></SettingsProvider>);
  const shown = () => ({ cards: cards(), manage: names("account-pcs") });
  await until(() => shown().cards + shown().manage.length === 3);
  expect(shown()).toEqual({ cards: 1, manage: ["desk", "lap"] });
  fails = true;
  await change();
  await failed("pcs", "waiting");
  expect(shown()).toEqual({ cards: 1, manage: ["desk", "lap"] });
});

it("lists the PCs of a device code's sign-in without asking for the waiting ones, which it may not see", async () => {
  spyOn(AccountService.prototype, "ownSignIn").mockResolvedValue(false);
  const waiting = spyOn(AccountService.prototype, "listUnconfirmedPcs").mockImplementation(() => new Promise(() => {}));
  await page.render(<SettingsProvider><UnconfirmedPcNotices /><AccountManageLists account="mine" watching={false} /></SettingsProvider>);
  await until(() => names("account-pcs").length === 1);
  expect({ cards: cards(), manage: names("account-pcs"), asked: waiting.mock.calls.length }).toEqual({ cards: 0, manage: ["desk"], asked: 0 });
});

it("knows the account's devices on the PC's own list and in Manage account alike while a read fails", async () => {
  let panel: ReturnType<typeof useAccountDevices> | undefined;
  function Panel() { panel = useAccountDevices(true); return null; }
  await page.render(<SettingsProvider><Panel /><AccountManageLists account="mine" watching={false} /></SettingsProvider>);
  const shown = () => ({ panel: panel?.devices?.rows.map(({ label }) => label) ?? [], manage: names("account-devices") });
  await until(() => shown().panel.length + shown().manage.length === 2);
  fails = true;
  await act(async () => { panel!.reread(); });
  await failed("devices");
  expect(shown()).toEqual({ panel: ["phone"], manage: ["phone"] });
});

// staging QA of the fold: a phone's dialog opened 180 ms before the account's first read landed and said this page
// manages no account; the dialog now opens once the read under way has landed
it("settles only once the read of the account's devices under way has landed, with what it read", async () => {
  const held = Promise.withResolvers<void>();
  gate = held.promise;
  let panel: ReturnType<typeof useAccountDevices> | undefined;
  function Panel() { panel = useAccountDevices(true); return null; }
  await page.render(<Panel />);
  await until(() => asks.devices === 1);
  // the window comes back meanwhile, too soon for another read
  await act(async () => { page.window.dispatchEvent(new page.window.Event("focus")); });
  expect(panel!.devices).toBeNull();
  const read = panel!.settled().then(() => accountLists().devices.get()?.value);
  await act(async () => { held.resolve(); await read; });
  expect(await read).toMatchObject({ rows: [{ label: "phone" }] });
  expect({ rows: panel!.devices?.rows.map(({ label }) => label), asks: asks.devices }).toEqual({ rows: ["phone"], asks: 1 });
});

it("settles only once the devices of a sign-in made in another tab were read", async () => {
  let panel: ReturnType<typeof useAccountDevices> | undefined;
  function Panel() { panel = useAccountDevices(true); return null; }
  await page.render(<Panel />);
  await until(() => panel?.devices !== null);
  const held = Promise.withResolvers<void>();
  gate = held.promise;
  await elsewhere(signIn("other"));
  await until(() => asks.devices === 2);
  const read = panel!.settled().then(() => accountLists().devices.get()?.value);
  await act(async () => { held.resolve(); await read; });
  expect(await read).toMatchObject({ rows: [{ label: "tablet" }] });
});

it("never lists another account's PCs under the account Manage account was opened for", async () => {
  await page.render(<SettingsProvider><AccountManageLists account="mine" watching={false} /></SettingsProvider>);
  await until(() => names("account-pcs").length === 2);
  // another tab signed in to another account
  await act(async () => { await indexedAccountStore.set("session", signIn("other")); });
  await change();
  await until(() => accountLists().pcs.get()?.session?.account === "other");
  expect(names("account-pcs")).toEqual([]);
});

it("asks the service once for a change two places hear at once", async () => {
  await page.render(<SettingsProvider><UnconfirmedPcNotices /><AccountManageLists account="mine" watching={false} /></SettingsProvider>);
  await until(() => cards() + names("account-pcs").length === 3);
  asks = { pcs: 0, waiting: 0, devices: 0 };
  await change();
  const { pcs, waiting } = accountLists();
  await act(async () => { await Promise.all([pcs, waiting].map((list) => list.readAfter(Number.POSITIVE_INFINITY))); });
  expect(asks).toEqual({ pcs: 1, waiting: 1, devices: 0 });
});

it("never says the account has no PCs before a read answered so, a retry after a failed first read included", async () => {
  const seen: AccountState[] = [];
  const at = (recheck: number) => page.render(<SettingsProvider><AccountSection onAccount={(state) => { seen.push(state); }} recheck={recheck} signInElsewhere /></SettingsProvider>);
  fails = true;
  await at(0);
  await until(() => document.querySelector('[role="alert"]') !== null);
  fails = false;
  const held = Promise.withResolvers<void>();
  gate = held.promise;
  await at(1);
  await until(() => asks.pcs === 2);
  await act(async () => { held.resolve(); });
  await until(() => seen.at(-1)?.pcs?.length === 1);
  expect(seen.filter(({ noPcs }) => noPcs)).toEqual([]);
});

it("shows the sign-in stored now when the window comes back from a tab that changed it", async () => {
  let settings: AccountState | undefined;
  await page.render(<SettingsProvider><AccountSection onAccount={(state) => { settings = state; }} signInElsewhere /></SettingsProvider>);
  const shown = () => [settings?.account, ...(settings?.pcs ?? []).map(({ name }) => name)].join(" ");
  const back = () => act(async () => { page.window.dispatchEvent(new page.window.Event("focus")); });
  await until(() => shown() === "mine desk");
  await act(async () => { await indexedAccountStore.set("session", signIn("other")); });
  await back();
  await until(() => shown() === "other theirs");
  await act(async () => { await indexedAccountStore.set("session", undefined); });
  await back();
  await until(() => settings?.signedIn === false);
});

it("says the sign-in ended when it ends after the PCs were read and before the ways in were", async () => {
  let settings: AccountState | undefined;
  spyOn(AccountService.prototype, "identities").mockImplementation(async () => {
    await landed(() => accountLists().pcs.get()?.value !== undefined, "the PCs");
    await indexedAccountStore.set("session", undefined);
    throw new Error("the sign-in ended");
  });
  await page.render(<SettingsProvider><AccountSection onAccount={(state) => { settings = state; }} signInElsewhere /></SettingsProvider>);
  await until(() => settings?.signedIn === false && settings.loading === false);
  expect(document.body.textContent).toContain("Your sign-in ended.");
});

/** Every place that shows a list of the account, Manage account open for the first one, and what each shows. */
async function everywhere() {
  let settings: AccountState | undefined;
  let panel: ReturnType<typeof useAccountDevices> | undefined;
  function Panel() { panel = useAccountDevices(true); return null; }
  await page.render(<SettingsProvider><UnconfirmedPcNotices /><Panel /><AccountSection onAccount={(state) => { settings = state; }} signInElsewhere />
    <AccountManageLists account="mine" watching={false} /></SettingsProvider>);
  const shown = () => ({ settings: [settings?.account, ...(settings?.pcs ?? []).map(({ name }) => name)].join(" "), cards: cards(),
    panel: panel?.devices?.rows.map(({ label }) => label).join(" ") ?? "", manage: [...names("account-pcs"), ...names("account-devices")].join(" ") });
  const shows = (what: ReturnType<typeof shown>) => until(() => JSON.stringify(shown()) === JSON.stringify(what)).catch(() => expect(shown()).toEqual(what));
  await shows({ settings: "mine desk", cards: 1, panel: "phone", manage: "desk lap phone" });
  return { shows };
}

it("takes an account's lists away as soon as another tab signs in to another one, before that one's are read", async () => {
  const { shows } = await everywhere();
  const held = Promise.withResolvers<void>();
  gate = held.promise;
  await elsewhere(signIn("other"));
  await shows({ settings: "other", cards: 0, panel: "", manage: "" });
  await act(async () => { held.resolve(); });
  await shows({ settings: "other theirs", cards: 0, panel: "tablet", manage: "" });
});

it("takes an account's lists away as soon as another tab signs out, and shows the one another tab signs in to next", async () => {
  const { shows } = await everywhere();
  asks = { pcs: 0, waiting: 0, devices: 0 };
  await elsewhere(undefined);
  await shows({ settings: "", cards: 0, panel: "", manage: "" });
  expect(asks).toEqual({ pcs: 0, waiting: 0, devices: 0 });
  await elsewhere(signIn("other"));
  await shows({ settings: "other theirs", cards: 0, panel: "tablet", manage: "" });
});

it.each(["Add", "No"])("sends nothing for %s on a card whose sign-in another tab replaced unheard", async (press) => {
  await everywhere();
  await elsewhere(signIn("other"), false);
  spyOn(AccountService.prototype, "listUnconfirmedPcs").mockRestore();
  const sent = spyOn(globalThis, "fetch");
  sent.mockClear();
  const button = [...document.querySelectorAll<HTMLButtonElement>("[data-unconfirmed-pc] button")].find(({ textContent }) => textContent === press)!;
  await act(async () => { button.click(); });
  await until(() => document.querySelector("[data-unconfirmed-pc] .account-error") !== null || cards() === 0);
  expect(sent.mock.calls.map(([to]) => new Request(to).url).filter((to) => to.startsWith("https://account.test/"))).toEqual([]);
});

it("says the account's PCs are unknown, never none, until a read of them answered", async () => {
  const seen: AccountState[] = [];
  // the PCs' read fails while the ways in are still on their way
  const methods = Promise.withResolvers<void>();
  spyOn(AccountService.prototype, "identities").mockImplementation(async () => { await methods.promise; return { identities: [], history: [] }; });
  fails = true;
  await page.render(<SettingsProvider><AccountSection onAccount={(state) => { seen.push(state); }} signInElsewhere /></SettingsProvider>);
  await failed("pcs");
  await act(async () => { methods.resolve(); });
  await until(() => document.querySelector('[role="alert"]') !== null);
  expect(seen.filter(({ pcs }) => pcs !== null)).toEqual([]);
});

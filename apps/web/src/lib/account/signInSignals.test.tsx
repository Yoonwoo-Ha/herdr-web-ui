/**
 * What makes each mounted reader of the stored sign-in read it again. They differ on purpose or by history, and a reader
 * that starts to hear one more signal asks more often, some of them the account service: a change here is a change of behaviour.
 */
import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { act } from "react";

import { UnconfirmedPcNotices } from "../../components/UnconfirmedPcNotices.tsx";
import { openPage, type Page } from "../page.fixture.ts";
import { indexedDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import { otherPcId, OtherPcs } from "../relay/otherPcs.ts";
import { SettingsProvider } from "../settings.ts";
import { nativeTransport, setTransport } from "../../../../../next/bridge/lib/transport.ts";
import { ACCOUNT_SIGN_OUT_EVENT, type AccountService } from "../../../../../packages/account/service.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, memoryAccountStore, type AccountSession, type AccountStore } from "../../../../../packages/account/store.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { resetLegacyRelayMigration, useBrowserTrees } from "./browserPcs.ts";
import { keepShellAccount, useHostedAccount } from "./hostedSignIn.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, type MyPc } from "../../../../../next/bridge/lib/account/myPcs.ts";
import { usePageAccountCheck, type AccountPcsSource } from "./useAccountPcs.ts";

const PC = "b".repeat(32);
const session: AccountSession = { service: "https://account.test", account: "acct", provider: "github",
  access_token: "a", refresh_token: "r", expires_at: 1e12, sign_in_id: "signin" };
const pc: MyPc = { server_id: PC, name: "Desk", offline: false, outdated: false, last_seen_at: null, added_at: null,
  listed: true, joined: true, paired: false, linked: false, accountOpen: true, join: { relay: "wss://relay.example", server_public_key: "key" } };
const noop = (): void => {};

let page: Page;
let hidden: boolean;
let undo: (() => void)[];
/** the reads of the stored sign-in, and of the account's PCs, since the last signal */
let signInReads: number;
let pcReads: number;

beforeEach(() => {
  page = openPage();
  hidden = false;
  signInReads = pcReads = 0;
  undo = [];
  Object.defineProperty(page.window.document, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
});

afterEach(async () => {
  await page.close();
  for (const back of undo.reverse()) back();
});

const fire = (name: string) => act(async () => { page.window.dispatchEvent(new page.window.Event(name)); });
const seen = () => act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
const hide = async (now: boolean): Promise<void> => { hidden = now; await seen(); };

/** Each signal, from a page in front, which it leaves in front. */
const SIGNALS = {
  "the sign-in was written": () => fire(ACCOUNT_SESSION_EVENT),
  "signed out": () => fire(ACCOUNT_SIGN_OUT_EVENT),
  "the account's PCs changed": () => fire(ACCOUNT_PCS_CHANGED_EVENT),
  "focus alone": () => fire("focus"),
  "seen again alone": seen,
  "back from another window": async () => { await fire("blur"); await fire("focus"); },
  "back from another tab": async () => { await hide(true); await hide(false); await fire("focus"); },
  "all of them while hidden": async () => {
    hidden = true;
    for (const name of [ACCOUNT_SESSION_EVENT, ACCOUNT_SIGN_OUT_EVENT, ACCOUNT_PCS_CHANGED_EVENT, "focus"]) await fire(name);
    hidden = false;
  },
} as const satisfies Record<string, () => Promise<void>>;

type Heard = Record<keyof typeof SIGNALS, number>;

/** The reads each signal made, each on a reader mounted for it alone. */
async function heard(mount: () => Promise<void>, count: () => number = () => signInReads): Promise<Heard> {
  const reads: Partial<Heard> = {};
  for (const [name, send] of Object.entries(SIGNALS)) {
    await page.render(null);
    await mount();
    signInReads = pcReads = 0;
    await send();
    reads[name as keyof Heard] = count();
  }
  return reads as Heard;
}

/** The hosted app's account rows (hostedSignIn). */
async function hosted(): Promise<void> {
  function Hosted() { return <>{useHostedAccount().signIn?.account}</>; }
  await page.render(<Hosted />);
}

function hostedShell(): void {
  const get = spyOn(indexedAccountStore, "get").mockImplementation((async (name: string) => {
    if (name === "session") signInReads++;
    return name === "session" ? session : undefined;
  }) as typeof indexedAccountStore.get);
  keepShellAccount({ signOut: noop, leave: async () => ({ left: false, message: null }), deleteAccount: async () => null, signOutEverywhere: async () => null });
  undo.push(() => get.mockRestore(), () => keepShellAccount(null));
}

/** The trees of the account's other PCs, over a page check that lists one (browserPcs). */
function trees(stored: () => Promise<AccountSession | undefined> = async () => session) {
  const list = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  setTransport({ ...nativeTransport, fetch: async () => Response.json({ pcs: [], complete: true }) });
  resetLegacyRelayMigration();
  const others = new OtherPcs({ open: async () => { throw new Error("a folded tree opens nothing"); }, events: () => noop,
    hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (key) => key });
  undo.push(() => list.mockRestore(), () => setTransport(nativeTransport), resetLegacyRelayMigration, () => others.dispose());
  const memory = memoryAccountStore();
  const store: AccountStore = { ...memory, get: ((name: "session") => {
    if (name !== "session") return memory.get(name);
    signInReads++;
    return stored();
  }) as AccountStore["get"] };
  const check = { account: "acct", source: { store }, pcs: { browserSignInId: "signin", directory: [pc] } } as unknown as Parameters<typeof useBrowserTrees>[1];
  const machines: Machine[] = [];
  const removals: never[] = [];
  function Trees() {
    useBrowserTrees(others, check, machines, "own-pc", removals, true, noop);
    return null;
  }
  return { mount: () => page.render(<Trees />), listed: () => others.rows().some((row) => row.id === otherPcId(PC)) };
}

/** The page's own check of the account and its PCs (useAccountPcs). */
async function pageCheck(): Promise<void> {
  const source: AccountPcsSource = {
    store: memoryAccountStore(),
    account: async () => { signInReads++; return "acct"; },
    list: async () => { pcReads++; return { account: "acct", pcs: [pc] }; },
  };
  function Check() { return <>{usePageAccountCheck(false, source).accountCheck?.account}</>; }
  await page.render(<Check />);
}

/** The cards of the PCs the account lists unconfirmed. */
async function notices(): Promise<void> {
  const service = { session: async () => { signInReads++; return undefined; } } as unknown as AccountService;
  await page.render(<SettingsProvider><UnconfirmedPcNotices service={service} /></SettingsProvider>);
}

it("the hosted account row reads the sign-in again as it is written, on a sign-out and on every focus", async () => {
  hostedShell();
  expect(await heard(hosted)).toEqual({
    "the sign-in was written": 1, "signed out": 1, "the account's PCs changed": 0,
    "focus alone": 1, "seen again alone": 0, "back from another window": 1, "back from another tab": 1, "all of them while hidden": 3,
  });
});

it("the other PCs' trees check the sign-in as it is written and on every focus, and read nothing on a sign-out", async () => {
  expect(await heard(trees().mount)).toEqual({
    "the sign-in was written": 1, "signed out": 0, "the account's PCs changed": 0,
    "focus alone": 1, "seen again alone": 0, "back from another window": 1, "back from another tab": 1, "all of them while hidden": 2,
  });
});

it("the page's account check reads the sign-in as it is written and once for each return to the page", async () => {
  expect(await heard(pageCheck)).toEqual({
    "the sign-in was written": 1, "signed out": 0, "the account's PCs changed": 0,
    "focus alone": 0, "seen again alone": 0, "back from another window": 1, "back from another tab": 1, "all of them while hidden": 1,
  });
});

it("the page's account check lists the PCs again with each of those reads, and alone when the account's PCs changed", async () => {
  expect(await heard(pageCheck, () => pcReads)).toEqual({
    "the sign-in was written": 1, "signed out": 0, "the account's PCs changed": 1,
    "focus alone": 0, "seen again alone": 0, "back from another window": 1, "back from another tab": 1, "all of them while hidden": 2,
  });
});

// on focus the list checks whose it is, and the cards ask for it again
it("the unconfirmed PCs' cards read the sign-in as it is written, on a sign-out and on every focus, and only in front as the PCs change and as the page is seen", async () => {
  expect(await heard(notices)).toEqual({
    "the sign-in was written": 1, "signed out": 1, "the account's PCs changed": 1,
    "focus alone": 2, "seen again alone": 1, "back from another window": 2, "back from another tab": 3, "all of them while hidden": 3,
  });
});

it("a sign-out takes the account's trees away at once", async () => {
  const { mount, listed } = trees();
  await mount();
  expect(listed()).toBe(true);
  // dispatched outside act and looked at with no turn in between
  page.window.dispatchEvent(new page.window.Event(ACCOUNT_SIGN_OUT_EVENT));
  expect(listed()).toBe(false);
});

it("any check that finds another sign-in ends the account's trees, though a later one finds theirs again", async () => {
  const reads: PromiseWithResolvers<AccountSession | undefined>[] = [];
  const { mount, listed } = trees(() => { const read = Promise.withResolvers<AccountSession | undefined>(); reads.push(read); return read.promise; });
  await mount();
  await fire(ACCOUNT_SESSION_EVENT);
  await fire(ACCOUNT_SESSION_EVENT);
  expect(reads).toHaveLength(2);
  await act(async () => { reads[1]!.resolve(session); });
  expect(listed()).toBe(true);
  await act(async () => { reads[0]!.resolve({ ...session, account: "another" }); });
  expect(listed()).toBe(false);
});

it("the hosted account row shows the last read's sign-in: an older one that answers late changes nothing", async () => {
  hostedShell();
  const reads: PromiseWithResolvers<AccountSession | undefined>[] = [];
  const get = spyOn(indexedAccountStore, "get").mockImplementation((() => {
    const read = Promise.withResolvers<AccountSession | undefined>();
    reads.push(read);
    return read.promise;
  }) as typeof indexedAccountStore.get);
  undo.push(() => get.mockRestore());
  await hosted();
  await fire(ACCOUNT_SESSION_EVENT);
  expect(reads).toHaveLength(2);
  await act(async () => { reads[1]!.resolve({ ...session, account: "second" }); });
  await act(async () => { reads[0]!.resolve({ ...session, account: "first" }); });
  expect(page.container.textContent).toBe("second");
});

/**
 * The account's lists this page shows, each read in one place (accountList.ts) whatever component shows it. A component
 * takes the list with `useAccountList` and asks for it again on the signals it hears; what it does not do is keep one of
 * its own. A read inside an action (adding or removing a PC, a leave) asks the service itself, as it wants that moment's.
 */
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import type { AccountIdentityList } from "../../../../../packages/account/identityAnswers.ts";
import { ACCOUNT_SIGN_OUT_EVENT, indexedAccountService, type AccountService } from "../../../../../packages/account/service.ts";
import { sameSignIn, type DirectoryPc } from "../../../../../packages/account/service-wire.ts";
import { ACCOUNT_SESSION_EVENT, watchAccountWrites, type AccountSession } from "../../../../../packages/account/store.ts";
import { AccountList, SIGNED_OUT, type AccountRead } from "./accountList.ts";
import { readAccountDevices, type AccountDevices } from "./removeDevice.ts";

export interface AccountLists {
  readonly pcs: AccountList<readonly DirectoryPc[]>;
  /** PCL-1: the PCs a device code listed and no one added; null for a device code's own sign-in, which may not see them */
  readonly waiting: AccountList<readonly DirectoryPc[] | null>;
  readonly methods: AccountList<AccountIdentityList>;
  readonly devices: AccountList<AccountDevices | "legacy">;
}

/** When another sign-in may be stored: as one is written, by any tab, and on focus for a browser whose tabs cannot tell each other. */
const SIGN_IN_SIGNALS = [ACCOUNT_SESSION_EVENT, ACCOUNT_SIGN_OUT_EVENT, "focus"] as const;

function hearSignIns(heard: () => void): () => void {
  const unwatch = watchAccountWrites();
  for (const name of SIGN_IN_SIGNALS) window.addEventListener(name, heard);
  return () => {
    for (const name of SIGN_IN_SIGNALS) window.removeEventListener(name, heard);
    unwatch();
  };
}

const made = new WeakMap<AccountService, AccountLists>();

/** The lists of the account `service` is signed in to: the same ones for everything on this page that asks. */
export function accountLists(service: AccountService = indexedAccountService): AccountLists {
  const known = made.get(service);
  if (known !== undefined) return known;
  const list = <T>(name: string, ask: (bound: AccountService, session: AccountSession) => Promise<T>) => new AccountList<T>(
    (session) => ask(service.forSignIn(session), session).catch((error: unknown) => {
      console.warn(`Ovis: the account's ${name} could not be read`, error instanceof Error ? error.name : error);
      throw error;
    }),
    { signIn: () => service.session(), same: sameSignIn, hear: hearSignIns, now: Date.now, later: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); } });
  const lists: AccountLists = {
    pcs: list("PCs", (bound) => bound.listPcs()),
    waiting: list("unconfirmed PCs", async (bound) => await bound.ownSignIn() ? bound.listUnconfirmedPcs() : null),
    methods: list("ways to sign in", (bound) => bound.identities()),
    devices: list("devices", (_bound, session) => readAccountDevices(session, service)),
  };
  made.set(service, lists);
  return lists;
}

/** `read` as `account` may show it: once another account is signed in, `account` is not. Null before its first read ended. */
function readOf<T>(read: AccountRead<T> | null, account: string | undefined): AccountRead<T> | null {
  if (account !== undefined && read?.session !== undefined && read.session.account !== account) return SIGNED_OUT;
  return read !== SIGNED_OUT && read?.value === undefined && read?.error === undefined ? null : read;
}

const noList = { get: () => null, watch: () => () => {} };

/** A list as last read, for `account` alone where one is named; null before a read ended, and without a list. It reads nothing itself. */
export function useAccountList<T>(list: AccountList<T> | null, account?: string): AccountRead<T> | null {
  const { watch, get } = list ?? noList;
  return readOf(useSyncExternalStore<AccountRead<T> | null>(watch, get, () => null), account);
}

/** The account a list is read for now: null once none is signed in, undefined while the list says nothing of it. */
export function useListedAccount<T>(list: AccountList<T>): string | null | undefined {
  const read = useSyncExternalStore<AccountRead<T> | null>(list.watch, list.get, () => null);
  return read === SIGNED_OUT ? null : read?.session?.account;
}

/** How old the account's devices are when a window that came back reads them again. */
export const DEVICES_FRESH_MS = 30_000;

/**
 * The account's devices for this browser's sign-in, read when `on` and again on `reread` and when the window comes back
 * after half a minute; null while signed out and before the first read. `settled`: the read under way, if one is, has
 * landed, whoever asked for it: a removal asked about before the first read ends would otherwise be told this page
 * manages no account (staging QA: a phone's dialog opened 180 ms before it).
 */
export function useAccountDevices(on: boolean, account?: string, service: AccountService = indexedAccountService): { readonly devices: AccountDevices | null; readonly reread: () => void; readonly settled: () => Promise<void> } {
  const list = accountLists(service).devices;
  const read = useAccountList(list, account);
  const landing = useRef<Promise<unknown>>(Promise.resolve());
  const reread = useCallback(() => { landing.current = list.read(); }, [list]);
  useEffect(() => {
    if (!on) return;
    reread();
    const focus = () => { landing.current = list.readAfter(DEVICES_FRESH_MS); };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [on, reread, list, account]);
  const devices = on && typeof read?.value === "object" ? read.value : null;
  return useMemo(() => ({ devices, reread, settled: async () => { await landing.current; await list.settled(); } }), [devices, reread, list]);
}

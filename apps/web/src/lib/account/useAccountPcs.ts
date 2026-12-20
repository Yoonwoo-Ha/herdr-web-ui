import { useEffect, useReducer, useRef, useState } from "react";

import { accountNow, AccountService } from "../../../../../packages/account/service.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, type AccountSession, type AccountStore, type LinkSignIn } from "../../../../../packages/account/store.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, myPcs, type MyPc } from "./myPcs.ts";
import { desktopAccount } from "./desktop.ts";
import { useOwnWindowRedirect } from "./ownWindow.ts";
import { pcListKey } from "./signInKey.ts";
import { thisDeviceLabel } from "../phone.ts";
import { clearPcRemoved, readRemovals, supersededBy } from "../relay/removedPcs.ts";

/** One of the account's PCs as the sidebar lists it. */
export type ListedAccountPc = MyPc;
type BrowserMode = "local" | "remote" | false;

export interface AccountListing {
  /** The sign-in that registered its own key. Null leaves this window without a registered key. */
  readonly browserSignInId?: string | null;
  /** The sign-in to renew when this window lacks a registered key. */
  readonly signInAgain?: AccountSession | null;
  readonly account: string;
  readonly pcs: readonly ListedAccountPc[];
}

/** The account directory as this client reads it: each entry's key checked against its id (`myPcs`). */
export interface AccountPcsSource {
  readonly store?: AccountStore;
  /** Joined targets, or the whole directory including PCs without a verified target. */
  list(view?: "directory", browser?: BrowserMode): Promise<AccountListing | null>;
  /** The account this page is signed in to; null when it is not. */
  account(): Promise<string | null>;
}

/** The page's own sign-in (docs/account.md): the directory nobody vouches for, each entry's key checked against its id (`myPcs`). */
export function signedInAccount(
  service: Pick<AccountService, "session" | "forSignIn"> = new AccountService({ store: indexedAccountStore }),
  store: AccountStore = indexedAccountStore,
): AccountPcsSource {
  return {
    store,
    async account() {
      return (await service.session())?.account ?? null;
    },
    async list(view, browser) {
      const session = await service.session();
      if (session === undefined) return null;
      const bound = service.forSignIn(session);
      const [listed, key] = await Promise.all([
        bound.listPcs(),
        browser ? pcListKey(store, bound, session, thisDeviceLabel(), browser === "local") : undefined,
      ]);
      const mine = myPcs(listed, [], { now: accountNow(), account: session.account, registered: key != null });
      if (browser) {
        // A PC removed here that the account admitted again since (added anew): the newer fact wins.
        const removals = readRemovals();
        for (const pc of mine) {
          const removal = removals.find((entry) => entry.server_id === pc.server_id && entry.why === "here" && entry.account === session.account);
          if (removal !== undefined && supersededBy(removal, pc)) clearPcRemoved(pc.server_id);
        }
      }
      const pcs = mine.filter((pc) => view === "directory" || (pc.joined === true && pc.join !== undefined));
      if (browser) {
        // The directory ranks by live status. Keep one order through checks, wakeups and page reloads.
        pcs.sort((a, b) => a.name.localeCompare(b.name) || a.server_id.localeCompare(b.server_id));
        const current = await service.session();
        if (current?.account !== session.account || current.sign_in_id !== session.sign_in_id) return null;
        return {
          account: session.account,
          pcs,
          browserSignInId: key?.sign_in_id ?? null,
          ...(key === null ? { signInAgain: session } : {}),
        };
      }
      return { account: session.account, pcs };
    },
  };
}

/**
 * Reads the signed-in account's PC directory. With `expect`, only that account's listing is exposed.
 * A failed refresh preserves the prior browser listing until sign-out or a fresh read succeeds.
 */
export function useAccountPcs({ source, enabled = true, expect, refresh = 0, browser = false }: {
  browser?: BrowserMode;
  source?: AccountPcsSource;
  enabled?: boolean;
  expect?: string;
  /** Bumped to read the list again (a window that came back). */
  refresh?: number;
}) {
  const account = useRef<AccountPcsSource | null>(null);
  account.current ??= source ?? signedInAccount();
  const [changes, setChanges] = useState(0);
  useEffect(() => {
    const changed = () => setChanges((count) => count + 1);
    window.addEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
    return () => { window.removeEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed); };
  }, []);
  const [listing, setListing] = useState<AccountListing | null>(null);
  useEffect(() => {
    if (!enabled) { setListing(null); return; }
    let live = true;
    account.current!.list("directory", browser).then(read => { if (live) setListing(read); }, (error: unknown) => {
      console.warn("Ovis: the account's PCs could not be read", error instanceof Error ? error.name : error);
      // A failed refresh says nothing about a live device session. A sign-out or a different
      // account still clears it, as does a successful directory read without the PC.
      if (live) setListing(previous => browser && previous?.account === expect && !(error instanceof SignedOutError) ? previous : null);
    });
    return () => { live = false; };
  }, [enabled, expect, refresh, changes, browser]);
  const read = enabled && (expect === undefined || listing?.account === expect) ? listing : null;
  return {
    browserSignInId: read?.browserSignInId,
    signInAgain: read?.signInAgain ?? null,
    directory: read?.pcs ?? [],
  };
}

/**
 * The page's one account-PC read. Both the Electron desktop app and regular browsers drive other
 * account PCs directly through `OtherPcs` once signed in with a registered key, without requiring
 * this PC's own relay to be online.
 */
export function usePageAccountCheck(watching: boolean, supplied?: AccountPcsSource, browser = false) {
  const [source] = useState(() => supplied ?? signedInAccount());
  const [mine, setMine] = useState<string | null>(null);
  const [removedSignIn, setRemovedSignIn] = useState<LinkSignIn | undefined>(undefined);
  // The sign-in this page keeps, read again when the window comes back (a sign-in finishes on the
  // account's page in another tab or browser window).
  const [reads, refreshAccount] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    // A tab switch fires focus and visibilitychange together: one return is one read.
    let away = document.hidden;
    const left = () => { away = true; };
    const again = () => {
      if (document.hidden) { away = true; return; }
      if (!away) return;
      away = false;
      refreshAccount();
    };
    window.addEventListener("blur", left);
    window.addEventListener("focus", again);
    window.addEventListener(ACCOUNT_SESSION_EVENT, refreshAccount);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("blur", left);
      window.removeEventListener("focus", again);
      window.removeEventListener(ACCOUNT_SESSION_EVENT, refreshAccount);
      document.removeEventListener("visibilitychange", again);
    };
  }, []);
  useEffect(() => {
    let live = true;
    source.account().then((read) => { if (live) setMine(read); }, () => { if (live) setMine(null); });
    return () => { live = false; };
  }, [reads, source]);
  useEffect(() => {
    if (mine !== null || watching) { setRemovedSignIn(undefined); return; }
    let live = true;
    (source.store ?? indexedAccountStore).get("removed_signin").then(
      (removed) => { if (live) setRemovedSignIn(removed); },
      () => { if (live) setRemovedSignIn(undefined); },
    );
    return () => { live = false; };
  }, [mine, watching, reads, source]);
  const isDesktop = desktopAccount() !== null;
  const redirect = useOwnWindowRedirect(browser && !watching && !isDesktop);
  const mode: BrowserMode = browser && !watching ? (isDesktop || redirect ? "local" : "remote") : false;
  const pcs = useAccountPcs({
    source,
    enabled: mine !== null && (!mode || isDesktop || redirect !== undefined),
    browser: mode,
    ...(mine === null ? {} : { expect: mine }),
    refresh: reads,
  });
  const accountCheck = mine === null ? null : { account: mine, reads, pcs, source };
  return { accountCheck, removedSignIn, refreshAccount };
}

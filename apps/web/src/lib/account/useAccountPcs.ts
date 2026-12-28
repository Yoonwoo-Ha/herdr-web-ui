import { useEffect, useReducer, useRef, useState } from "react";

import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { ACCOUNT_SESSION_EVENT, indexedAccountStore, type LinkSignIn } from "../../../../../packages/account/store.ts";
import { type AccountListing, type AccountPcsSource, type BrowserMode, signedInAccount } from "../../../../../next/bridge/lib/account/accountListing.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "../../../../../next/bridge/lib/account/myPcs.ts";
import { useOwnWindowRedirect } from "./useOwnWindow.ts";
export { type AccountListing, type AccountPcsSource, type ListedAccountPc, signedInAccount } from "../../../../../next/bridge/lib/account/accountListing.ts";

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
 * The page's one account-PC read. A browser drives other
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
  const redirect = useOwnWindowRedirect(browser && !watching);
  const mode: BrowserMode = browser && !watching ? (redirect ? "local" : "remote") : false;
  const pcs = useAccountPcs({
    source,
    enabled: mine !== null && (!mode || redirect !== undefined),
    browser: mode,
    ...(mine === null ? {} : { expect: mine }),
    refresh: reads,
  });
  const accountCheck = mine === null ? null : { account: mine, reads, pcs, source };
  return { accountCheck, removedSignIn, refreshAccount };
}

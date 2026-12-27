import { accountNow, AccountService } from "../../../../../packages/account/service.ts";
import { indexedAccountStore, type AccountSession, type AccountStore } from "../../../../../packages/account/store.ts";
import { myPcs, type MyPc } from "../../../../../next/bridge/lib/account/myPcs.ts";
import { pcListKey } from "./signInKey.ts";
import { thisDeviceLabel } from "../../../../../next/bridge/lib/phone.ts";
import { clearPcRemoved, readRemovals, supersededBy } from "../../../../../next/bridge/lib/relay/removedPcs.ts";

/** One of the account's PCs as the sidebar lists it. */
export type ListedAccountPc = MyPc;
export type BrowserMode = "local" | "remote" | false;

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

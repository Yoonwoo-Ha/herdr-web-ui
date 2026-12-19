/**
 * Deleting the account (docs/account.md, "Signing in"): the account service erases the
 * account and everything it keeps under it, and this device forgets the sign-in and its account key.
 * Nothing is revoked on a PC: its own device list decides who gets in (rule 1), so every pairing,
 * this device's included, stays until it is revoked on that PC, as one made by QR code stays.
 */
import { AccountService } from "../../../../../packages/account/service.ts";
import { sameSignIn } from "../../../../../packages/account/service-wire.ts";
import type { AccountSession, AccountStore } from "../../../../../packages/account/store.ts";

/**
 * `session` is the sign-in the person deleted from, read when they asked: only that account is
 * deleted, and a sign-in made meanwhile is neither deleted nor forgotten (SignedOutError).
 */
export async function deleteAccount(options: {
  service: AccountService; accountStore: AccountStore; session: AccountSession;
}): Promise<void> {
  await options.service.forSignIn(options.session).deleteAccount();
  // a key that cannot be read is never cleared on a guess, and the deletion the service confirmed is finished here all
  // the same (only this sign-in goes)
  const key = await options.accountStore.key().then((held) => held.public_spki, () => null);
  if (key === null) {
    await options.accountStore.updateMany(["session", "browser_pairs"], current => {
      if (current.session && !sameSignIn(current.session, options.session)) return current;
      const pairs = current.browser_pairs;
      return { browser_pairs: pairs?.account === options.session.account && pairs.sign_in_id === options.session.sign_in_id ? undefined : pairs };
    });
    return;
  }
  // the sign-in, the key and the records were the deleted account's: a later sign-in gets a new key (a kept pairing
  // holds its own copy). A sign-in that took its place while the delete was out keeps all of it, the session included,
  // and a sign-in another tab began (its `pending` state) is no account's: it stays to finish.
  // No sign-in stored at all is the deleted one ended meanwhile (another tab's request refused once the account was gone):
  // its key and records are still the deleted account's, so they go too.
  await options.accountStore.clear(undefined, {
    only: (current) => current === undefined || sameSignIn(current, options.session), spare: ["pending", "generation"],
  });
}

/**
 * `store`, except that a sign-in is not stored through it: a sign-in again made to delete an account is held back
 * until installSignInAgain finds the deleted one still stored, so it never replaces a sign-out or another sign-in
 * made meanwhile.
 */
export function holdingSessionStore(store: AccountStore): AccountStore {
  return {
    ...store,
    set: (name, value) => name === "session" ? Promise.resolve() : store.set(name, value),
    updateMany: (names, change) => store.updateMany(names, (current) => {
      const next = change(current);
      return { ...next, session: "session" in current ? current.session : undefined,
        ...("browser_pairs" in current ? { browser_pairs: current.browser_pairs } : {}) };
    }),
  };
}

/**
 * Stores `again` in the place of `from`, in one update, only while `from` is the sign-in stored and `stillOn` (the
 * delete it is for has not been called off), both asked inside that update; whether it did. `from`'s doorbell goes.
 */
export async function installSignInAgain(store: AccountStore, from: AccountSession, again: AccountSession, stillOn: () => boolean): Promise<boolean> {
  return AccountService.storeSignIn(store, again, { wanted: (current) => stillOn() && current !== undefined && sameSignIn(current, from), replacing: from });
}

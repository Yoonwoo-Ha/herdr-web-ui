import { AccountService } from "../../../../../packages/account/service.ts";
import { type Fetch, sameSignIn } from "../../../../../packages/account/service-wire.ts";
import type { AccountSession, AccountStore } from "../../../../../packages/account/store.ts";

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
      // nor is what the page says of the one that ended here put away for a sign-in that may still be called off
      return { ...next, session: "session" in current ? current.session : undefined, ..."ended_signin" in current && { ended_signin: current.ended_signin }, ..."removed_signin" in current && { removed_signin: current.removed_signin } };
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

/**
 * Signs in by `run`, which is given a store that keeps no sign-in, and keeps what came of it only while `signal` stands and
 * this device is as it was when somebody pressed: signed in as `from`, whose place it takes for the same account alone, or
 * not at all. One that is not kept ends at the service too. "other" is another account's.
 */
export async function signInFor(store: AccountStore, from: AccountSession | undefined, run: (held: AccountStore) => Promise<AccountSession>, signal: AbortSignal, fetch?: Fetch): Promise<AccountSession | "other" | null> {
  const made = await run(holdingSessionStore(store)), isOther = from !== undefined && made.account !== from.account;
  const kept = !isOther && (from ? await installSignInAgain(store, from, made, () => !signal.aborted)
    : await AccountService.storeSignIn(store, made, { wanted: (current) => !signal.aborted && current === undefined }));
  if (kept) return made;
  await AccountService.revokeSession(made, { fetch }).catch(() => { /* it runs out by itself */ });
  return isOther ? "other" : null;
}

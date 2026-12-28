/**
 * Deleting the account (docs/account.md, "Signing in"): the account service erases the
 * account and everything it keeps under it, and this device forgets the sign-in and its account key.
 * Nothing is revoked on a PC: its own device list decides who gets in (rule 1), so every pairing,
 * this device's included, stays until it is revoked on that PC, as one made by QR code stays.
 */
import type { AccountService } from "../../../../../packages/account/service.ts";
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
    await options.accountStore.updateMany(["session", "ended_signin"], (current) => current.session === undefined || sameSignIn(current.session, options.session) ? {} : current);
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

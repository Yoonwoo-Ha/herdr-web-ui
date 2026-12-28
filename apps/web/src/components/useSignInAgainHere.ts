import { holdingSessionStore, installSignInAgain } from "../../../../next/bridge/lib/account/heldSignIn.ts";
import { ownWindowSignIn } from "../../../../next/bridge/lib/account/ownWindow.ts";
import { pcServiceHere, useOwnWindowRedirect } from "../lib/account/useOwnWindow.ts";
import type { SignInPurpose } from "../../../../packages/account/signin.ts";
import { indexedAccountStore, type AccountSession } from "../../../../packages/account/store.ts";

/**
 * Signs this device in again, fresh, with the provider `from` signed in with (called in the press itself, so no popup
 * blocker takes its page; `blocked` is told the page to offer as a link), and stores it in `from`'s place for the same
 * account only: the sign-in it stored, or null. Another account's sign-in, or one that finished after `signal` ended it,
 * once `wanted` (asked inside that store's write) says no, or after a sign-out or another sign-in meanwhile, is never stored.
 */
export type SignInAgain = (from: AccountSession, options: { readonly signal: AbortSignal; readonly wanted: () => boolean; readonly blocked: (link: string) => void; readonly purpose?: SignInPurpose }) => Promise<AccountSession | null>;

/**
 * This page's own sign-in again: the PC's own window's. Undefined where the page signs in with a
 * code (the account service never adds a PC in one press for such a sign-in), and while that is still asked.
 */
export function signInAgainWith(service: string | null, redirect: string | null | undefined): SignInAgain | undefined {
  if (service === null || !redirect) return undefined;
  return (from, { signal, wanted, blocked, purpose }) => ownWindowSignIn(from.provider, { service, redirect, store: holdingSessionStore(indexedAccountStore), signal, blocked, purpose })
    .then(async (again) => again.account === from.account && await installSignInAgain(indexedAccountStore, from, again, () => !signal.aborted && wanted()) ? again : null);
}

/** `signInAgainWith` for a screen that has no sign-in of its own while signed in (the relay tab). */
export function useSignInAgainHere(): SignInAgain | undefined {
  const service = pcServiceHere();
  return signInAgainWith(service, useOwnWindowRedirect(service !== null));
}

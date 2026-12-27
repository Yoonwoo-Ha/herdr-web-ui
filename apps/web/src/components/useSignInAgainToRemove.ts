import { shellAccountActions } from "../lib/account/hostedSignIn.ts";
import type { RegisteredDevice } from "../../../../packages/account/registeredDevices.ts";
import { blockAccountDevice } from "../lib/account/removeDevice.ts";
import { indexedAccountService } from "../../../../packages/account/service.ts";
import { AccountServiceError } from "../../../../packages/account/service-wire.ts";
import { signInKey } from "../../../../next/bridge/lib/account/signInKey.ts";
import { indexedAccountStore, type AccountSession } from "../../../../packages/account/store.ts";
import { thisDeviceLabel } from "../../../../next/bridge/lib/phone.ts";
import { useSignInAgainHere } from "./useSignInAgainHere.ts";

/**
 * A fresh sign-in of this device's own for removing a device registered before it, with this sign-in's key registered for
 * it. In place where the app signs in in place (the phone app, this PC's own window): the fresh sign-in,
 * or null when it did not finish, was called off (`signal`) or signed in to another account. Where the page signs in only
 * by leaving (the hosted app in a browser), it leaves: "left", and the removal is asked again after the return.
 */
export type SignInAgainToRemove = (from: AccountSession, blocked: (link: string) => void, signal: AbortSignal) => Promise<AccountSession | null | "left">;

/** The sign-in again both removal surfaces ask for (My devices, a PC's device list); undefined where this page has none. */
export function useSignInAgainToRemove(): SignInAgainToRemove | undefined {
  const here = useSignInAgainHere();
  const shell = shellAccountActions();
  const fresh = shell?.freshSignIn;
  const leave = shell?.signInAgain;
  if (fresh === undefined && here === undefined && leave === undefined) return undefined;
  return async (from, blocked, signal) => {
    if (fresh === undefined && here === undefined) { leave!(from.provider, "remove-older-device"); return "left"; }
    try {
      const again = fresh !== undefined ? await fresh(from, blocked, "remove-older-device")
        : await here!(from, { signal, wanted: () => !signal.aborted, blocked, purpose: "remove-older-device" });
      if (!again || again.account !== from.account || signal.aborted) return null;
      await signInKey(indexedAccountStore, indexedAccountService, again, thisDeviceLabel(), signal);
      return signal.aborted ? null : again;
    } catch (error) {
      // the sign-in's own words (a provider's, the service's) are not shown: the surface says it did not finish
      console.warn("Ovis: the sign-in again for a removal did not finish", error instanceof Error ? error.name : error);
      return null;
    }
  };
}

/** How a removal from the account ended: "signed-out" when this device's sign-in to it, or its key, is not there to sign with. */
export type BlockOutcome = "blocked" | "left" | "cancelled" | "signed-out" | "sign-in-failed";

/**
 * Removes `row` from `account`, the one whose list showed it, with this device's sign-in as it is stored now (never one a dialog read before a sign-in
 * again). When the account wants a fresh sign-in of this device's own first (a device registered before it, or a sign-in
 * that has grown old), it signs in again once with `signInAgain` and removes it with that sign-in. Any other refusal throws.
 * Nothing is removed once `signal` is aborted.
 */
export async function blockInAccount(account: string, row: Pick<RegisteredDevice, "key" | "no">, options: {
  readonly signInAgain: SignInAgainToRemove | undefined; readonly signal: AbortSignal; readonly blocked: (link: string) => void;
}): Promise<BlockOutcome> {
  const { signInAgain, signal, blocked } = options;
  for (let signedInAgain = false; ; signedInAgain = true) {
    if (signal.aborted) return "cancelled";
    const session = await indexedAccountService.session();
    const key = await indexedAccountStore.get("signin_key");
    if (session?.account !== account || !key || key.account !== account || key.sign_in_id !== session.sign_in_id || key.no === null) return "signed-out";
    if (signal.aborted) return "cancelled";
    try {
      await blockAccountDevice(indexedAccountService.forSignIn(session), account, row, key);
      return "blocked";
    } catch (error) {
      const wantsSignIn = error instanceof AccountServiceError && (error.code === "reauth_required" || error.code === "session_not_fresh");
      if (!wantsSignIn || signedInAgain || signInAgain === undefined) throw error;
    }
    if (signal.aborted) return "cancelled";
    const again = await signInAgain(session, blocked, signal);
    if (signal.aborted) return "cancelled";
    if (again === "left") return "left";
    if (again === null) return "sign-in-failed";
  }
}

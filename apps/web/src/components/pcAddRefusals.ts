/** What a person is told when a PC was not added to the account, by the card of a PC that asks (UnconfirmedPcNotices). */
import { AccountServiceError } from "../../../../packages/account/service-wire.ts";
import type { Translate } from "../lib/i18n.ts";

/** `signInAgain`: a fresh own sign-in may pass the refusal, so the card offers it. */
export type Problem = { readonly text: string; readonly signInAgain: boolean };

/** The admit refusals about the sign-in alone (docs/account.md) say so, with Sign in again: a fresh own sign-in may pass them. */
export function refusal(t: Translate, error: Error): Problem {
  switch (error instanceof AccountServiceError ? error.code : null) {
    case "session_not_fresh": return { text: t("Sign in again to add it: your sign-in is more than ten minutes old."), signInAgain: true };
    case "own_sign_in_required": return { text: t("Sign in on this device to add it."), signInAgain: true };
    case "pc_add_cap": return { text: t("This account has added as many PCs as it can today. Try again later."), signInAgain: false };
    // an account service from before 2026-11-23 still asks a used account's admit for two-step, which signing in again does not give
    case "two_step_required": return { text: t("This account has no two-step sign-in to add it here. Scan the QR code on the PC instead."), signInAgain: false };
    case null:
    default: return { text: t("The PC could not be added. Try again."), signInAgain: false };
  }
}

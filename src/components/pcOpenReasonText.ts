import type { Translate } from "../lib/i18n.ts";
import type { PcOpenReason } from "../lib/relay/pcPick.ts";

/**
 * What an account row that does not open by the account key says of why (pcOpenability's reason): a short `title` for the
 * row and its `copy` for the title tooltip. Null for the reasons no account row carries (a pairing here lists the PC).
 */
export function pcOpenReasonText(t: Translate, reason: PcOpenReason, name: string): { readonly title: string; readonly copy: string } | null {
  switch (reason) {
    case "paired_here":
    case "introduced_only": return null;
    case "unfinished_pairing": return { title: t("Pairing not finished"), copy: t("This device started pairing with {name} and never finished. Finish pairing, or forget it on this device, then your account can open it.", { name }) };
    case "no_key": return { title: t("Sign in again"), copy: t("This sign-in has no key for your account yet. Sign in again on this device to open {name} through your account.", { name }) };
    case "stale_read": return { title: t("Account not reachable"), copy: t("Your Ovis account could not be read just now, so {name} is not opened through it. Its own page still opens it.", { name }) };
    case "not_trusted": return { title: t("Not approved for this device"), copy: t("{name} does not take this device through your account yet. Open its page to ask it.", { name }) };
    case "unconfirmed": return { title: t("Not confirmed yet"), copy: t("{name} has not checked in with your account yet. Turn it on, or add it again on the PC.", { name }) };
    case "new_pc": return { title: t("New PC"), copy: t("{name} was added to your account in the last 24 hours, so it opens only when you tap it.", { name }) };
    default: return reason satisfies never;
  }
}

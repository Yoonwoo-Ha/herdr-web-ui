import type { Translate } from "../lib/i18n.ts";
import type { PcOpenReason } from "../lib/relay/pcPick.ts";

/**
 * What an account row that does not open by the account key says of why (pcOpenability's reason): a short `title` for the
 * row and its `copy` for the title tooltip.
 */
export function pcOpenReasonText(t: Translate, reason: PcOpenReason, name: string): { readonly title: string; readonly copy: string } {
  switch (reason) {
    case "no_key": return { title: t("Sign in again"), copy: t("This sign-in has no key for your account yet. Sign in again on this device to open {name} through your account.", { name }) };
    case "not_trusted": return { title: t("Not approved for this device"), copy: t("{name} does not take this device through your account yet. Open its page to ask it.", { name }) };
    default: return reason satisfies never;
  }
}

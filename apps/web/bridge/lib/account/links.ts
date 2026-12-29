/** What somebody typed, pasted or scanned to come to a PC. */
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { parseAddress, publicHttp, signInCode, WEB_ADDRESS_RULES } from "../../../../../packages/protocol/pc-address.ts";
import { GLOBAL_APP } from "../../../../../packages/protocol/relay-regions.ts";
import { shellEntry, signInEntry } from "../relay/shellState.ts";

/** `pc`: one of this Ovis's own addresses, and in `signIn` where it says whom to sign in with; `address`: the page of a PC, which `asks` whether it brings a code. */
export type Link = "no_address" | "sign_in_code" | "foreign" | "damaged" | "plain" | { readonly offer: RelayOffer } | { readonly pc: string; readonly signIn: string | null } | { readonly address: URL; readonly asks: boolean };

/**
 * `origin` is this page's. The links of a PC are those of app.ovis.sh, whatever address the page has: the iPhone app
 * carries it at capacitor://app.ovis.sh. One of another site is refused, as it may be made to look like ours.
 */
export function linkOf(text: string, origin: string): Link {
  const url = parseAddress(text, WEB_ADDRESS_RULES);
  // Chrome takes any words for the name of a PC
  if (!url || url.hostname.includes("%")) return "no_address";
  if (signInCode(url)) return "sign_in_code";
  const isOffer = url.hash.startsWith("#offer=");
  if (url.origin === origin || url.origin === GLOBAL_APP) {
    const { serverId: pc, offer, damaged } = shellEntry(url.href);
    if (damaged || (isOffer && !offer)) return "damaged";
    return offer ? { offer } : pc ? { pc, signIn: signInEntry(url.hash) === null ? null : url.pathname + url.hash } : "no_address";
  }
  if (isOffer) return "foreign";
  // its code and all that is typed there would cross the internet for everybody to read
  return publicHttp(url) ? "plain" : { address: url, asks: url.searchParams.has("pair") };
}

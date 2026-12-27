/**
 * What the app does when a PC refuses its account sign-in (device table T34, G5; Track D's AUTH refusals): a held
 * sign-in waits on that PC's own hold; a key the PC does not list is tried once more, since the refusal starts the
 * PC's read, then the QR or digits path is offered; a refusal by the PC's final guard offers that path at once.
 */
import type { HoldState } from "../../../../packages/protocol/account-devices-api.ts";
import { MuxProtocolError } from "../../../../packages/mux/relay-mux.ts";

export type OpenRefusal = { readonly code: "held"; readonly hold: HoldState } | { readonly code: "not_listed" | "admission" | "unavailable" };
export type OpenStep = { readonly kind: "wait"; readonly hold?: HoldState } | { readonly kind: "retry" } | { readonly kind: "pair" };

export function nextOpenStep(refusal: OpenRefusal, triedAgain: boolean): OpenStep {
  switch (refusal.code) {
    case "held": return { kind: "wait", hold: refusal.hold };
    case "unavailable": return { kind: "wait" };
    case "not_listed": return triedAgain ? { kind: "pair" } : { kind: "retry" };
    case "admission": return { kind: "pair" };
  }
}

/**
 * A relay sign-in refusal the shell can handle. Only an account-key sign-in falls back to pairing on a missing
 * listing or admission. Saved pairings also wait out legacy holds and temporary failures.
 * The relay parser checked the hold state when it read the frame; a held refusal without one is not trusted.
 */
export function openRefusalOf(error: unknown, accountKey: boolean): OpenRefusal | null {
  if (!(error instanceof MuxProtocolError)) return null;
  const code: string = error.code;
  if (accountKey && (code === "not_listed" || code === "admission")) return { code };
  if (code === "account_unreachable" || code === "account_readd_required" || code === "internal_error") return { code: "unavailable" };
  const hold: unknown = (error as { hold?: unknown }).hold;
  if (code !== "held" || typeof hold !== "object" || hold === null || typeof (hold as { reason?: unknown }).reason !== "string") return null;
  return { code, hold: hold as HoldState };
}

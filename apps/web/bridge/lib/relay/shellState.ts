import { importPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { KEY_APPROVAL_CAUSES } from "../../../../../packages/protocol/pair-fingerprint.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { decodeOffer } from "../../../../../packages/mux/relay-offer.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { inNativeApp, onIos } from "../nativeApp.ts";
import { serverIdOfPath } from "../shellMode.ts";
import { RelayAdmissionTimeoutError, RelayNewSessionsRefusedError, RelayRefusedError, RelayUnreachableError, SecurityOfferChangedError, UnsafeRelayDestinationError } from "./channel.ts";
import { AccountOpenUnsupportedError, serverOf } from "../../../../../packages/mux/relay-channel.ts";
import { olderEnd, takesAccountOpen } from "./skew.ts";
import { ServerIdentityChangedError } from "./device.ts";
import type { RelayDevice } from "./device.ts";

export function keyIdOf(publicKey: string): string | null {
  try { return deriveServerId(importPublicKey(publicKey)); } catch { return null; }
}

declare const __APP_VERSION__: string;

/** Why a PC that answered takes no sign-in of its account's devices now. A PC's page waits for the end of both, and says which. */
export type NotReadyReason = "account-unreachable" | "account-readd";

export type RelayFailure = "pc-offline" | "pc-unresponsive" | "relay-unreachable" | "relay-refused" | "needs-update" | "revoked" | "identity-changed" | "code-expired" | "pair-declined" | "pair-unanswered" | "pair-unavailable" | "bad-offer"
  /** the relay closed a pairing device 4403: the PC's relay pass allows no new device sessions (account limits) */
  | "new-devices-refused"
  /** newer windows of this device took this one's place at the PC, and it waits for a press (pcPlace.ts) */
  | "too-many-windows"
  | "not-added-yet"
  /** the two ends do not fit, and their versions say which is the old one; "needs-update" when they do not */
  | "pc-older" | "app-older"
  /** the PC takes no account sign-in: it is in no account, or its version stayed unknown and with it the reason */
  | "not-in-account" | "account-refused"
  /**
   * a code that carries the mark stopped before the pairing, so it was not used: no sign-in, the PC could not be listed
   * in the account, or the account service did not take the admission (firstLink.ts AdmissionRefusedError)
   */
  | "sign-in-first" | "account-unlisted" | "account-busy" | "admission-unanswered" | "admission-failed"
  /** after the pairing, this device's account key changed and the account service did not take the new one: no link was sent */
  | "new-key-unvouched"
  /** the PC refused this device's first link: its code ended or ran out, the code is for another account, or the account service did not vouch for this device */
  | "link-required" | "account-mismatch" | "unverified-device"
  /** the PC could not ask the account service whether it is still in the account, or left the account and must be added to it again */
  | NotReadyReason
  /** the account did not answer this device itself */
  | "account-silent"
  /** every connection the PC takes at once is open, at the relay or on the PC: one of them has to close */
  | "pc-full"
  /** the PC keeps this very device out by a block or a freeze there (`list_held_here`, which every app since 0.5.10 reads) */
  | "list-pc-held"
  /** the sign-in a marked pairing stopped for took longer than its code is good for: only a new scan pairs */
  | "scan-expired"
  /** something on the way changed the security offer (a 4012): the shell draws its own screen for it */
  | "offer-changed";

export interface ShellEntry {
  serverId: string | null;
  offer: RelayOffer | null;
  damaged: boolean;
}

/**
 * `#sign-in=<provider>`: a link that opens the hosted shell straight on that provider's sign-in, as one press of its
 * button would. The provider as written, or null; whether the account service offers it is checked where it is used.
 */
export function signInEntry(hash: string): string | null {
  if (!hash.startsWith("#sign-in=")) return null;
  const provider = new URLSearchParams(hash.slice(1)).get("sign-in");
  return provider === null || provider === "" ? null : provider;
}

export function shellEntry(url: string): ShellEntry {
  const serverId = serverIdOfPath(new URL(url).pathname);
  try {
    const offer = decodeOffer(url);
    return { serverId, offer, damaged: false };
  } catch {
    return { serverId, offer: null, damaged: true };
  }
}

/**
 * An offer whose key is not the one its PC's id is derived from (apps/host/relay/identity.ts): never
 * that PC's own link, whatever it says, so it is refused like a changed identity, every time it is
 * opened. A PC's own QR code always passes, so only a pairing from the PC itself gets through.
 */
export function forgedOffer(offer: RelayOffer): boolean {
  return keyIdOf(offer.server_public_key) !== offer.server_id;
}

/** The offer a saved PC connects with again: what the pairing offer said, less its one-time code. */
export function offerOf(device: RelayDevice): RelayOffer {
  return { v: 1, server_id: device.server_id, server_public_key: device.server_public_key, relay: device.relay, ...(device.name === undefined ? {} : { name: device.name }) };
}

/** The PC did not know the account key an open was made with: it has not added this device yet. No pairing ended with it. */
export class AccountKeyUnknownError extends Error {
  constructor(refusal: Error) {
    super(refusal.message, { cause: refusal });
    this.name = "AccountKeyUnknownError";
  }
}

/**
 * How an open made with the account key failed, for a list that opens some PCs by it and some by a pairing saved here
 * (OtherPcs), whose word for the same refusal differs. `opened`: the PC had let the key in, so one it no longer knows was removed.
 */
export function accountKeyFailure<E>(error: E, opened: boolean): E | AccountKeyUnknownError {
  const unknown = error instanceof MuxProtocolError && (error.code === "not_listed" || error.code === "admission" || (!opened && error.code === "auth_failed"));
  return unknown ? new AccountKeyUnknownError(error) : error;
}

/** `code`: the attempt carried a pairing code; `paired`: it signed with a key the PC had admitted before. */
export function failureOf(error: unknown, attempt: { code: boolean; paired: boolean; approvalPending?: boolean },
  appVersion: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : ""): RelayFailure {
  if (error instanceof UnsafeRelayDestinationError) return "bad-offer";
  // its code is unsupported_transport, but no update on either end helps
  if (error instanceof SecurityOfferChangedError) return "offer-changed";
  // the relay's own word, whatever the attempt was: the PC's account is past its limits
  if (error instanceof RelayNewSessionsRefusedError) return "new-devices-refused";
  if (attempt.approvalPending && error instanceof MuxProtocolError && error.code === "auth_failed") {
    if (error.message === KEY_APPROVAL_CAUSES.expired) return "pair-unanswered";
    if (error.message === KEY_APPROVAL_CAUSES.declined) return "pair-declined";
  }
  if (attempt.approvalPending && (error instanceof RelayAdmissionTimeoutError || error instanceof RelayUnreachableError
    || (error instanceof MuxProtocolError && (error.code === "timeout" || error.code === "internal_error")))) return "pair-unanswered";
  if (error instanceof ServerIdentityChangedError) return "identity-changed";
  if (error instanceof RelayRefusedError) return error.pcFull ? "pc-full" : "relay-refused";
  if (error instanceof RelayUnreachableError) return "relay-unreachable";
  if (error instanceof RelayAdmissionTimeoutError) return "pc-unresponsive";
  if (error instanceof AccountKeyUnknownError) return "not-added-yet";
  if (error instanceof AccountOpenUnsupportedError) {
    const takes = takesAccountOpen(serverOf(error)?.version);
    return takes === null ? "account-refused" : takes ? "not-in-account" : "pc-older";
  }
  if (!(error instanceof MuxProtocolError)) return "relay-unreachable";
  switch (error.code) {
    case "timeout": case "internal_error": case "auth_changed": return "pc-offline";
    case "auth_revoked": return "revoked";
    case "auth_failed": return attempt.code || !attempt.paired ? "code-expired" : "revoked";
    case "unsupported_version": case "unsupported_extension": case "unsupported_transport": {
      const older = olderEnd(serverOf(error)?.version, appVersion);
      return older === null ? "needs-update" : older === "pc" ? "pc-older" : "app-older";
    }
    case "account_unreachable": return "account-unreachable";
    case "account_readd_required": return "account-readd";
    case "resource_exhausted": return "pc-full";
    case "admission": case "flow_control_error": case "held": case "not_listed": case "protocol_error":
    default: return "relay-unreachable";
  }
}

/** The failures after which the saved key is no good: the PC removed this phone, or never admitted it. A refused link alone is none of them. */
export function forgetsDevice(failure: RelayFailure): boolean {
  return failure === "revoked";
}

/** An iPhone or iPad browser tab, where the page's storage may be cleared after a week unvisited; the installed app's is kept. */
export function iosBrowserTab(env: { userAgent: string; maxTouchPoints: number; standalone: boolean | undefined }): boolean {
  return onIos(env) && env.standalone !== true && !inNativeApp();
}

/**
 * A PC that turned this device away as removed (a revoked sign-in: its pairing is forgotten), by id, until this device
 * opens it again: the front page's list says Removed rather than on ("removed"), and its Forget leaves it out
 * ("hidden"). Kept across loads; a damaged store reads as none.
 */
export type RemovedPcMark = "removed" | "hidden";
const REMOVED_PCS_KEY = "ovis-removed-pcs";
export function removedPcs(): Readonly<Record<string, RemovedPcMark>> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(REMOVED_PCS_KEY) ?? "{}");
    if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return {};
    return Object.fromEntries(Object.entries(stored).filter((entry): entry is [string, RemovedPcMark] => entry[1] === "removed" || entry[1] === "hidden"));
  } catch { return {}; }
}
export function markRemovedPc(serverId: string, mark: RemovedPcMark | null): void {
  const next: Record<string, RemovedPcMark> = { ...removedPcs() };
  if (mark === null) delete next[serverId]; else next[serverId] = mark;
  try { localStorage.setItem(REMOVED_PCS_KEY, JSON.stringify(next)); }
  catch { /* no storage: the row reads as the account lists it */ }
}

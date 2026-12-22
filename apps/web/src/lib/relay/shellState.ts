import type { Root } from "react-dom/client";
import type { HoldState } from "../../../../../packages/protocol/account-devices-api.ts";
import type { PendingPushStore } from "../push.ts";
import type { AppPlatform } from "../appShell.ts";
import type { AccountStore } from "../../../../../packages/account/store.ts";
import type { EnrollmentState, ShellDeviceStore } from "./device.ts";
import type { KeptMark } from "./keptStorage.ts";
import type { openRelayTransport } from "./transport.ts";
import type { checkPc } from "./pcStatus.ts";
import { importPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { KEY_APPROVAL_CAUSES } from "../../../../../packages/protocol/pair-fingerprint.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { decodeOffer, encodeOffer } from "../../../../../packages/mux/relay-offer.ts";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { UpdateStep } from "../../../../../packages/protocol/update.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import type { KnownPc } from "../account/knownPcs.ts";
import type { MyPc } from "../account/myPcs.ts";
import type { TelemetryOpenWay } from "../../../../../packages/protocol/telemetry.ts";
import type { AccountProvider, AccountSession, SignInKey } from "../../../../../packages/account/store.ts";
import { inNativeApp, onIos } from "../nativeApp.ts";
import { serverIdOfPath } from "../shellMode.ts";
import { RelayAdmissionTimeoutError, RelayNewSessionsRefusedError, RelayRefusedError, RelayUnreachableError, SecurityOfferChangedError, UnsafeRelayDestinationError } from "./channel.ts";
import { AccountOpenUnsupportedError, serverOf } from "../../../../../packages/mux/relay-channel.ts";
import { olderEnd, takesAccountOpen } from "./skew.ts";
import { ServerIdentityChangedError } from "./device.ts";
import type { PendingConsent, RelayDevice } from "./device.ts";

export type KeySource = "link" | "saved";

/**
 * A key that is not the one a PC id names, as the phone can show it: the id named (a PC's id is a
 * SHA-256 of its real key, apps/host/relay/identity.ts), the id the other key would have (null for a
 * key that does not even parse) and where that key came from. Neither is vouched for here: a link
 * names any id it likes, so the person compares them with the id the PC itself shows. Both come
 * from what the phone holds already, so telling them apart sends nothing to the relay or the PC.
 */
export interface KeyMismatch { expected: string; received: string | null; from: KeySource }

export function keyIdOf(publicKey: string): string | null {
  try { return deriveServerId(importPublicKey(publicKey)); } catch { return null; }
}

/** The first of `keys` that is not the key `serverId` names; null when every one is. */
export function keyMismatch(serverId: string, keys: readonly { key: string; from: KeySource }[]): KeyMismatch | null {
  for (const { key, from } of keys) {
    const received = keyIdOf(key);
    if (received !== serverId) return { expected: serverId, received, from };
  }
  return null;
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
  /** something on the way changed the security offer (a 4012): the shell draws its own screen for it (offerChangedOf) */
  | "offer-changed";

export type PcUpdate =
  | { phase: "reading" }
  | { phase: "offer" }
  | { phase: "manual" }
  | { phase: "installing"; step: UpdateStep | null }
  | { phase: "restarting" }
  | { phase: "failed"; detail: string | null };

export type AccountView =
  | { kind: "signed-out"; error: string | null; provider?: AccountProvider; notice?: string }
  | { kind: "signing-in"; provider?: AccountProvider }
  /** `known`: the read failed, and these are the account's PCs this device listed at its last read that answered (knownPcs) */
  | {
    kind: "signed-in"; provider: AccountProvider; pcs: MyPc[] | null; error: string | null; deleteError?: string; known?: readonly KnownPc[];
  };

export interface EnrollmentCompletion { readonly state: "complete"; readonly admitted?: number }

/** `accountSignIn`: this screen comes from an account-key open, not a pairing. */
export type RelayShellState = { readonly accountSignIn?: true } & (
  /** `noneOnline`: a launch tried every PC it may open, saved or the account's, and none answered */
  | { kind: "list"; devices: RelayDevice[]; account?: AccountView | null; noneOnline?: true }
  | { kind: "outdated"; name: string | null; serverVersion: string; minVersion: string; update: PcUpdate }
  /**
   * this copy of the client is too old for the PC: the app's own (`platform`) is updated by its store, and a page (null)
   * by a reload
   */
  | { kind: "app-outdated"; name: string | null; platform: AppPlatform | null }
  /**
   * `waitPc`: signed in with nothing saved here, and none of the account's PCs is on to ask: one line says to turn one on,
   * `offPc` named when the account has one
   */
  | { kind: "empty"; account?: AccountView | null; noneOnline?: true; waitPc?: true; offPc?: string }
  /**
   * Asks before pairing with the PC a link names. `account` is absent on a device that is signed out: the pairing
   * makes a key of its own. Signed in, the pairing uses the account's key and lists the PC in the account, unless
   * its directory lists it already; "checking" until the sign-in is read, when nothing can be confirmed yet.
   * `pressed`: the button was pressed and the press is being checked; what the confirm said then ("own": a key of
   * the device's own) stays on screen meanwhile.
   */
  | { kind: "confirm"; offer: RelayOffer; account?: "checking" | "unlisted" | "listed"; pressed?: "unlisted" | "listed" | "own" }
  /**
   * `approved`: the PC accepted the pairing, and the account steps go on behind this screen; absent before that.
   * `hold`: the PC's structured account-open refusal; `pairing`: a new pairing, not a saved PC opening again;
   * `unseenRetryAt`: the PC has not read this device's sign-in from the account yet, and the page asks again then (ms)
   */
  | { kind: "connecting"; name: string | null; approved?: true; pairing?: true; readonly hold?: HoldState; readonly waiting?: true; readonly notReady?: NotReadyReason; readonly unseenRetryAt?: number; readonly keyFingerprint?: string }
  | { kind: "ready"; name: string | null; server_id: string; enrollment?: EnrollmentState | "local" | EnrollmentCompletion }
  /** the phone's key for a PC whose identity changed is gone; only a new QR code from the PC pairs it again */
  | { kind: "forgotten"; name: string | null }
  /**
   * Something on the way changed the security offer, and the PC's direct carriers did not connect in its place: final,
   * tried again only by the person (DESIGN 2.3, the guard on 4012). `path`: the relay's way, or the network's
   */
  | { kind: "offer-changed"; name: string | null; server_id: string; path: "relay" | "network" }
  /** a link with another key under a PC's id (forgedOffer): refused every time, and no saved key is touched */
  | { kind: "forged"; name: string | null; mismatch: KeyMismatch | null }
  /**
   * `mismatch`: on identity-changed, the key that is not the PC's, when the phone can name it; `server_id`: the PC a connection attempt failed for;
   * `account`: on sign-in-first, the sign-in started from this screen (busy, or why it did not finish)
   */
  | { kind: "failed"; failure: RelayFailure; name: string | null; detail: string | null; mismatch?: KeyMismatch | null; server_id?: string; account?: AccountView | null; /** a new pairing failed, not a saved PC opening again */ pairing?: true }
);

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

/** The screen of a changed security offer for the PC `offer` names, or null for any other failure. */
export function offerChangedOf(error: unknown, offer: RelayOffer): Extract<RelayShellState, { kind: "offer-changed" }> | null {
  return error instanceof SecurityOfferChangedError ? { kind: "offer-changed", name: offer.name ?? null, server_id: offer.server_id, path: error.path } : null;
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

/** What a refusal the page waits out says of its cause, where the PC names it. */
export function notReadyReasonOf(error: unknown): NotReadyReason | undefined {
  if (!(error instanceof MuxProtocolError)) return undefined;
  return error.code === "account_unreachable" ? "account-unreachable" : error.code === "account_readd_required" ? "account-readd" : undefined;
}

/** The failures after which the saved key is no good: the PC removed this phone, or never admitted it. A refused link alone is none of them. */
export function forgetsDevice(failure: RelayFailure): boolean {
  return failure === "revoked";
}

/** An iPhone or iPad browser tab, where the page's storage may be cleared after a week unvisited; the installed app's is kept. */
export function iosBrowserTab(env: { userAgent: string; maxTouchPoints: number; standalone: boolean | undefined }): boolean {
  return onIos(env) && env.standalone !== true && !inNativeApp();
}

export interface RelayShellMount {
  container: HTMLElement;
  entryUrl: string;
  /** Whether the tab navigated since `entryUrl` was read (boot.ts watchNavigation); the shell watches from its own start without it */
  navigatedSinceEntry?: () => boolean;
  renderApp: () => Root;
  createRoot?: (container: HTMLElement) => Root;
  store?: ShellDeviceStore;
  pendingPush?: PendingPushStore;
  open?: typeof openRelayTransport;
  /** counts how a PC this page opened was opened (usageCounters.countOpenWay on this page's own PC by default) */
  countOpen?: (way: TelemetryOpenWay) => void;
  navigate?: (path: string) => void;
  /** a navigation that takes the current history entry's place (a PC's own page going on to its join); `navigate` when it is given */
  replace?: (path: string) => void;
  label?: string;
  shellVersion?: string;
  reload?: () => Promise<void>;
  /** this client's account key and sign-in; the `ovis-account` database by default */
  accountStore?: AccountStore;
  /** the account service's origin; the page's `ovis-account-service` meta by default (shellAccountServiceOf), and no sign-in without one */
  accountService?: string | null;
  accountProviders?: readonly AccountProvider[];
  accountFetch?: (input: Request | string | URL, init?: RequestInit) => Promise<Response>;
  openSignIn?: (url: string) => void;
  checkPc?: typeof checkPc;
  /** what this browser keeps of the shell past a clearing of its storage (keptStorage.ts): boot.ts gives the browser's, and none without it */
  kept?: KeptMark | null;
}

export interface Attempt {
  consent?: PendingConsent;
  /** Only an explicit press on the pairing confirm may create a missing directory listing. */
  addIfMissing?: true;
  offer: RelayOffer;
  code: boolean;
  paired: boolean;
  /** this attempt paired just now: the PC has not seen the key prove itself on this session yet */
  fresh?: boolean;
  /** this attempt paired just now: an account enrollment follows */
  accountEnrollment?: boolean;
  /** the confirm before this pairing said the device gets a key of its own: it uses no account key and joins no account, whoever signed in since */
  accountless?: boolean;
  /** the sign-in the confirm before this pairing was drawn for: the pairing uses its account key and joins its account, and no other's */
  signIn?: AccountSession;
  readonly accountOpen?: SignInKey;
  /**
   * change 8: the attempt of the pairing saved here (one that never finished), for an account sign-in made first on its
   * PC: tried once instead when the PC turns the account key down (pcHub pairingTakesOver)
   */
  readonly pairingAfter?: Attempt;
  /**
   * change 8: this account sign-in follows the finished pairing here that its PC turned down (`error`, on `attempt`): tried
   * once, and if it does not open the PC either, that pairing's own refusal is what the page shows and acts on
   */
  readonly pairingRefused?: { readonly error: unknown; readonly attempt: Attempt };
  /** change 8: the account key was tried once after this pairing was turned down: it is not tried again */
  readonly accountTried?: true;
  /** change 8: this pairing opened in place of the account key its PC turned down (pairingAfter): counted as saved_fallback */
  readonly fellBack?: true;
  /** this attempt came back from a refusal that told it to come by the key from before: it is not sent round again */
  readonly retriedAccountOpen?: true;
  /** how many times this account sign-in was tried again after the PC could have read this device's sign-in from the account (D5) */
  readonly unseenTries?: number;
  readonly holdRetryMs?: number;
  /** what the PC said when it last refused: this try's page keeps saying it, and a later press of Try again does not (connect) */
  notReady?: NotReadyReason | undefined;
  retryEnrollment?: boolean;
  retriedPending?: boolean;
  /**
   * the PC's row this attempt's pairing is, as the saved record named it when the attempt opened: only that record is
   * forgotten or replaced for it, so a Forget or a newer pairing made since (another tab) stands. null: none was saved
   */
  row?: string | null;
  /** the saved pairing's public_spki when this attempt opened: validated inside the write transaction before promoting pending_key */
  rowKey?: string | null;
  /** Client interoperability with v0.5.17 hosts: KEY_PENDING arrived and the PC screen is approving this key. */
  approvalPending?: boolean;
  /** the account the pairing was prepared under, which the confirm named when it named one: what the device's record of this act goes to */
  recordFor?: string;
}

/**
 * An address of the control page the hosted app had before 0.5.10 (`#overview`, `#pcs`, `#devices`, `#relay`,
 * `#settings`, with a query, or an older `#relay-dash-*` anchor; `#my-machines` of 0.5.6 to 0.5.9): the page is gone, and such a link or bookmark lands
 * on the app as its bare address does.
 */
export function oldDashboardHash(hash: string): boolean {
  return /^#(?:overview|pcs|devices|relay|settings|my-machines|relay-dash-[a-z]+)(?:\?.*)?$/.test(hash);
}

/** Names one offer link exactly: the note goes with this link, never with another QR code of the same PC. */
export function offerDigest(offer: RelayOffer): string {
  return bytesToHex(sha256(utf8ToBytes(encodeOffer(offer, "https://ovis.invalid"))));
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

/**
 * How the PC an attempt opened was opened, for the anonymous open-way count (usageCounters.countOpenWay), decided when
 * the PC let it in: by the account's key; by a pairing saved here that took over from a key the PC turned down (change
 * 8, `fellBack`); by a pairing saved here at once; or by a new pairing (a code, one that never finished).
 */
export function openWayOf(attempt: Pick<Attempt, "accountOpen" | "fellBack" | "paired" | "fresh">): TelemetryOpenWay {
  if (attempt.accountOpen !== undefined) return "account_key";
  if (attempt.fellBack) return "saved_fallback";
  return attempt.paired && attempt.fresh !== true ? "saved_pairing" : "join";
}

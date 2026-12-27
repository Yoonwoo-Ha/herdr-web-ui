/**
 * Adding the PC this page is on to the account (docs/account.md, "Adding a PC"): signed in on its
 * own screen, the PC lists itself in the account's directory with its relay key and joins in one
 * press. A browser signed in via a device code lists an unconfirmed entry and polls one-press
 * admission while another signed-in device approves Add on its notice card.
 */
import { accountLabel, type AccountOs } from "../../../../../packages/protocol/account-asker.ts";
import { importPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { ApiError } from "@ovis/sdk/host";
import { fetchBridgeHealth, fetchHealth, fetchRelay } from "../api.ts";
import { apiFetch } from "../../../../../next/bridge/lib/host.ts";
import { tailedName } from "../../../../../next/bridge/lib/pcNames.ts";
import { deviceOs, isLoopbackHost } from "../../../../../next/bridge/lib/phone.ts";
import { serverIdOfPath } from "../../../../../next/bridge/lib/shellMode.ts";
import { ADDED_POLL_MS } from "../useRelay.ts";
import { AddPcWaitOver, AddPcWaitToken, RELIST_MS, type AddPcWaitHost, type AddPcWaiting } from "./addPcWait.ts";
import { AccountPcError, pcAccountStatus, type PcAccountStatus } from "./join.ts";
import { noteAct } from "./seenPcs.ts";
import { ownPcProof } from "../../../../../packages/account/pcProof.ts";
import type { AccountService } from "../../../../../packages/account/service.ts";
import { AccountServiceError, sameSignIn, SIGN_IN_AGAIN_CODES, NEW_PC_MS, type DirectoryPc } from "../../../../../packages/account/service-wire.ts";
import type { AccountSession } from "../../../../../packages/account/store.ts";

/** How long an unconfirmed Add notice remains actionable on another signed-in device (matches UnconfirmedPcNotices.tsx). */
export const ADD_APPROVAL_WINDOW_MS = 10 * 60_000;

function approvalUntilOf(pc: DirectoryPc): number | undefined {
  const added = Date.parse(pc.added_at);
  const asked = typeof pc.asking_until === "string" ? Date.parse(pc.asking_until) : Number.POSITIVE_INFINITY;
  const fromAdded = Number.isNaN(added) ? Number.POSITIVE_INFINITY : added + ADD_APPROVAL_WINDOW_MS;
  const fromAsking = Number.isNaN(asked) ? Number.POSITIVE_INFINITY : asked;
  const until = Math.min(fromAdded, fromAsking);
  return Number.isFinite(until) ? until : undefined;
}

/**
 * Whether this window is this PC's own window, as the server's ownWindow judges it (server/dispatch.ts): its owner
 * socket, or the access token on a loopback address (localhost and 127.x included, as the server sees a loopback peer). The server still decides; this only keeps a press it would refuse
 * from costing the account a daily add (one-press PC add, docs/account.md).
 */
export function ownWindowHere(auth: { readonly via?: string } | null | undefined, hostname: string = typeof location === "undefined" ? "" : location.hostname): boolean {
  return auth?.via === "local" || (auth?.via === "token" && isLoopbackHost(hostname));
}

/**
 * Whether this is this PC's own window (ownWindowHere), signed in to the very account this PC is in, on a PC whose
 * account rules are on and readable (`pc_add_from_account: true`).
 */
export function ownWindowOfAccount(here: {
  pcAddFromAccount: PcAccountStatus["pcAddFromAccount"]; auth: { readonly via?: string } | null | undefined; hostname?: string;
  signedInAccount: string | null; pcAccount: string | null;
}): boolean {
  const own = here.hostname === undefined ? ownWindowHere(here.auth) : ownWindowHere(here.auth, here.hostname);
  return here.pcAddFromAccount === true && own && here.pcAccount !== null && here.signedInAccount === here.pcAccount;
}

export async function thisPcAccount(): Promise<string | null> {
  return (await pcAccountStatus(apiFetch)).account;
}

/**
 * The account this PC belongs to (null while it is in none), and whether it still waits for its first member's
 * enrollment: until that ends, the account's other devices are not let in.
 */
export async function thisPcMembership(): Promise<{ readonly account: string | null; readonly enrolling: boolean }> {
  const status = await pcAccountStatus(apiFetch);
  return { account: status.account, enrolling: status.account !== null && status.enrolling === true };
}

/** Whether this PC belongs to no account yet: only such a PC offers to be added. */
export async function thisPcInNoAccount(): Promise<boolean> {
  return await thisPcAccount() === null;
}

/**
 * Reads this PC's relay identity from GET /api/relay (`publicFields`) and returns it as a RelayOffer.
 * Throws ApiError("relay_off") when the relay is off so AddThisPc can offer turning it on.
 */
async function readThisPcRelay(): Promise<RelayOffer> {
  const status = await fetchRelay();
  if (status.phase === "off") throw new ApiError("/api/relay", 409, "Relay is off", "relay_off");
  const serverId = status.server_id;
  const publicKey = status.public_key;
  if (typeof serverId !== "string" || serverId === "" || typeof publicKey !== "string" || publicKey === "" || typeof status.relay !== "string" || status.relay === "") {
    throw new Error("This PC's relay identity is unavailable");
  }
  return {
    v: 1,
    server_id: serverId,
    server_public_key: publicKey,
    relay: status.relay,
    ...(typeof status.name === "string" && status.name !== "" ? { name: status.name } : {}),
  };
}

/**
 * The system this browser runs, sent with a listing this page makes: where the listing asks to join (a sign-in code's), the
 * account's devices show it on its card, as the link page shows the one its sign-in named. On the PC's own window, the PC's.
 */
function listingOs(): { readonly os?: AccountOs } {
  const os = typeof navigator === "undefined" ? null : deviceOs(navigator.userAgent ?? "", navigator.maxTouchPoints ?? 0);
  return os === null ? {} : { os };
}

/** A POST to this PC's own API. */
const post = (path: string, body: object): Promise<Response> =>
  apiFetch(path, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify(body) });

/** A POST of `{}` to this PC's own API, as ownPcProof asks it: the answer's JSON, or a rejection naming the refusal. */
async function postToThisPc(path: string): Promise<unknown> {
  const answer = await post(path, {});
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
  return await answer.json();
}

/** Tells this PC the account it asks its relay pass under (docs/relay.md, "Relay pass"); an older PC has no such route (404). */
const nameRelayAccount = (account: string, provider: AccountSession["provider"]): Promise<Response> => post("/api/account/relay-account", { account, provider });

const WAITING_KEY = "ovis-add-pc-waiting";

const waitingInTab = new WeakMap<Storage, AddPcWaiting>();

function tabStorage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.sessionStorage ?? null; } catch { return null; }
}

export const pageHidden = (): boolean => typeof document !== "undefined" && document.hidden === true;

export function pagePc(): string | null {
  try { return typeof location === "undefined" ? null : serverIdOfPath(location.pathname ?? ""); } catch { return null; }
}

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 128;

/**
 * Whether the PC that answers this page is `serverId`, read from its health (GET /api/health, `web_ui.server_id`),
 * which opens and changes nothing: a wait asks before it has a window opened or believes "added", so a PC's
 * address that now answers for another PC gets neither. Where the health does not say (an older Ovis), the
 * hosted app's page names the PC it reaches; with neither, nothing says which PC this is and it throws.
 */
export async function pcAnswers(serverId: string): Promise<boolean> {
  const told = (await fetchHealth()).web_ui?.server_id;
  const id = text(told) ? told : pagePc();
  if (id === null) throw new Error("This PC did not say which PC it is");
  return id === serverId;
}
const time = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function readAddPcWaiting(): AddPcWaiting | null {
  try {
    const tab = tabStorage();
    if (tab === null) return null;
    const kept = JSON.parse(tab.getItem(WAITING_KEY) ?? "null") as Partial<Record<keyof AddPcWaiting, unknown>> | null;
    if (kept === null || typeof kept !== "object") return null;
    const { name, until, serverId, account, listedAt, waitMinutes, listed, listingId } = kept;
    if (typeof name !== "string" || !time(until) || !text(serverId) || !text(account) || !time(listedAt)) return null;
    const current = waitingInTab.get(tab);
    const token = current?.until === until && current.serverId === serverId && current.account === account
      ? current.token : new AddPcWaitToken();
    const capped = typeof waitMinutes === "number" && Number.isSafeInteger(waitMinutes) && waitMinutes >= 0 && waitMinutes < 30 ? waitMinutes : undefined;
    const waiting: AddPcWaiting = { name: name.slice(0, 48), until, serverId, account, listedAt, ...(capped === undefined ? {} : { waitMinutes: capped }), ...(listed === true ? { listed: true as const } : {}), ...(text(listingId) ? { listingId } : {}), token };
    waitingInTab.set(tab, waiting);
    return waiting;
  } catch { return null; }
}

const watchers = new Set<(waiting: AddPcWaiting | null) => void>();

export function onAddPcWaiting(heard: (waiting: AddPcWaiting | null) => void): () => void {
  watchers.add(heard);
  return () => { watchers.delete(heard); };
}

export function keepAddPcWaiting(waiting: AddPcWaiting | null): void {
  try {
    const tab = tabStorage();
    if (tab !== null && waiting === null) {
      waitingInTab.delete(tab);
      tab.removeItem(WAITING_KEY);
    } else if (tab !== null && waiting !== null) {
      const { token: _, ...marker } = waiting;
      tab.setItem(WAITING_KEY, JSON.stringify(marker));
      waitingInTab.set(tab, waiting);
    }
  } catch { /* a full or blocked storage: the screen only loses its resume */ }
  for (const heard of [...watchers]) heard(waiting);
}

export interface ListedPc {
  readonly name: string;
  readonly serverId: string;
  readonly account: string | null;
  readonly membership?: { readonly account: string; readonly enrolling: boolean };
  /** Whether the account directory listing is unconfirmed (offers an Add notice on other devices), false when already confirmed. */
  readonly unconfirmed?: boolean;
  /** Epoch ms deadline until which an unconfirmed Add notice remains actionable on another device. */
  readonly waitUntil?: number;
  /** The directory listing identity returned when this PC was listed or refreshed. */
  readonly listingId?: string;
  /** Epoch ms timestamp of a still-fresh invitation observed during a no-write periodic relist. */
  readonly invitedAt?: number;
}

export interface ListedFor {
  readonly serverId: string;
  readonly account: string;
  /** asked before the window is asked for, once it opened, and right before every write to the directory: false once the wait was stopped or replaced */
  readonly running: () => boolean;
  /** True once this wait observed its listing in the directory: a missing listing during relist means another device declined it. */
  readonly seenListed?: boolean;
  /** Previously observed listing_id: if missing or replaced during relist, end the wait without recreating the listing. */
  readonly listingId?: string;
}

export interface ListedAs {
  readonly account: string;
  /** asked once the window opened, and right before every write to the directory and to the PC: false once the screen gave the attempt up */
  readonly running: () => boolean;
  /** Right before a directory write is sent; one sent cannot be taken back. */
  readonly writing?: () => void;
}

/**
 * Another PC of the account goes by the name this PC would be listed under (labelTaken): the
 * person names this one, and nothing is listed until then (`taken`: that name).
 */
export class PcNameTaken extends Error {
  constructor(readonly taken: string) {
    super("Another PC of the account already has this name");
    this.name = "PcNameTaken";
  }
}

/** Whether a PC of the account other than `serverId` is listed as `label`. */
export function labelTaken(label: string, serverId: string, listed: readonly { readonly server_id: string; readonly label: string }[]): boolean {
  // compared as a device shows a label (accountLabel: control and direction marks gone, runs of space one), any case
  const shown = (name: string): string => accountLabel(name).toLowerCase();
  const wanted = shown(label);
  return listed.some((pc) => pc.server_id !== serverId && shown(pc.label) === wanted);
}

/**
 * Lists this PC in the account's directory with its relay identity; returns the PC as listed.
 * An invitation that would expire before the next relist (`RELIST_MS`) is refreshed in place if
 * the service supports it.
 *
 * Every directory call is made as the sign-in stored when the listing began (`forSignIn`): one made meanwhile
 * (another tab signed out and in) is never written to. Listing again `for` a wait writes nothing, and throws
 * `AddPcWaitOver`, when the PC that answers or the stored account is not the wait's, or the wait no longer runs;
 * which PC answers is read first from its health (`pcAnswers`).
 * Listing `as` a sign-in that just finished (no press was made) writes nothing either, and throws the same,
 * when the account stored at that read is another one or none, or the attempt was given up.
 *
 * `name`: the name the person gave this PC, in place of the one its relay identity says (its host name). A name another
 * PC of the account has, the given one too, throws PcNameTaken before anything is written. A wait's own listing again
 * (`for`) keeps the name it was listed under and asks nothing.
 */
export async function listThisPc(service: AccountService, options: { relistMs: number; for?: ListedFor | undefined; as?: ListedAs; name?: string }): Promise<ListedPc> {
  const wait = options.for;
  const as = options.as;
  // asked before reading relay: never lists for another PC than the wait's
  if (wait !== undefined && !await pcAnswers(wait.serverId)) throw new AddPcWaitOver("pc");
  if (wait !== undefined && !wait.running()) throw new AddPcWaitOver("ended");
  const offer = await readThisPcRelay();
  if (wait !== undefined && offer.server_id !== wait.serverId) throw new AddPcWaitOver("pc");
  // given up while the window was being opened: nothing more is read or written for it
  // (a stopped wait's listing is over at once, so whoever began it closes the late window without waiting for the directory)
  if ((as !== undefined && !as.running()) || (wait !== undefined && !wait.running())) throw new AddPcWaitOver("ended");
  const session = await service.session();
  if (wait !== undefined && session?.account !== wait.account) throw new AddPcWaitOver("sign-in");
  if (as !== undefined && session?.account !== as.account) throw new AddPcWaitOver("sign-in");
  const directory = session === undefined ? service : service.forSignIn(session);
  const runs = (): boolean => (wait === undefined || wait.running()) && (as === undefined || as.running());
  const running = (): void => { if (!runs()) throw new AddPcWaitOver("ended"); as?.writing?.(); };
  const hasAllPcs = typeof directory.listAllPcs === "function";
  const allListing = hasAllPcs ? await directory.listAllPcs() : await directory.listPcs();
  const listing = allListing.filter((pc) => pc.unconfirmed !== true);
  const unconfirmedListing = hasAllPcs
    ? allListing.filter((pc) => pc.unconfirmed === true)
    : typeof directory.listUnconfirmedPcs === "function" ? await directory.listUnconfirmedPcs().catch(() => [] as DirectoryPc[]) : [];
  const listed = listing.find((pc) => pc.server_id === offer.server_id);
  const listedUnconfirmed = listed === undefined ? unconfirmedListing.find((pc) => pc.server_id === offer.server_id) : undefined;
  const existing = listed ?? listedUnconfirmed;
  const name = (options.name ?? offer.name ?? offer.server_id.slice(0, 8)).slice(0, 48);
  const result = { name, serverId: offer.server_id, account: session?.account ?? null };
  const readMembership = async (): Promise<ListedPc["membership"]> => {
    if (!runs()) throw new AddPcWaitOver("ended");
    const { account, enrolling } = await thisPcMembership();
    if (!runs()) throw new AddPcWaitOver("ended");
    return account === null ? undefined : { account, enrolling };
  };
  // A first link or one-press bind can finish while the listing is being read. A refresh must not remove it.
  const membership = await readMembership();
  if (membership !== undefined) return { ...result, membership };
  // Periodic relist (`wait !== undefined`) only maintains an existing waiting listing; it never recreates
  // a missing, replaced, or already-completed listing via unconditional PUT. Only an explicit Add press does.
  if (wait !== undefined) {
    if (existing === undefined
      || (wait.listingId !== undefined && typeof existing.listing_id === "string" && existing.listing_id !== wait.listingId)
      || typeof existing.completed_at === "string") {
      throw new AddPcWaitOver("declined");
    }
  }
  if (wait === undefined && labelTaken(name, offer.server_id, listing)) throw new PcNameTaken(name);
  // only an old service omits the ID; a row with an unusable one is a malformed answer, whatever its age: nothing is written for it
  if (existing?.listing_id === null) throw new AccountServiceError(502, "invalid_answer", "The account service sent an unusable listing ID");
  let refreshed = false;
  let reusedFresh = false;
  // an add the account already holds as complete is no invitation to renew: a PC out of that account is added again by a new press
  const completed = typeof existing?.completed_at === "string";
  const invitedAtMs = existing === undefined ? Number.NaN : Date.parse(existing.invited_at ?? existing.added_at);
  const needsRefresh = existing !== undefined && !completed && (Number.isNaN(invitedAtMs) || Date.now() - invitedAtMs >= NEW_PC_MS - options.relistMs);
  if (existing !== undefined && !completed && needsRefresh) {
    running();
    const outcome = await directory.refreshPc(offer.server_id, existing.listing_id);
    // A new service preserves an admission even if the PC binds after the first status read. Read again
    // both to finish that wait and to keep the local check immediately before any old-service removal.
    const after = await readMembership();
    if (after !== undefined) return { ...result, membership: after };
    switch (outcome) {
      case "refreshed": refreshed = true; break;
      case "changed":
        if (wait !== undefined) throw new AddPcWaitOver("declined");
        throw new AccountServiceError(409, "listing_changed", "This add is no longer waiting for that action");
      case "legacy":
        running();
        await directory.deletePc(offer.server_id);
        break;
      default: outcome satisfies never;
    }
  } else if (wait !== undefined && existing !== undefined) {
    // Periodic relist saw our listing still present and recently refreshed (e.g. by another tab):
    // return without writing so an unconditional PUT can never recreate a listing declined right after this snapshot.
    refreshed = true;
    reusedFresh = true;
  }
  let putRow: DirectoryPc | null = null;
  if (!refreshed) {
    const publicKey = Array.from(importPublicKey(offer.server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join("");
    // this PC's own proof, which alone lists it again after `ovis logout` left the account
    const proof = await ownPcProof(offer.server_id, postToThisPc);
    running();
    putRow = await directory.putPc(offer.server_id, { label: name, public_key: publicKey, relay: offer.relay, ...listingOs(), ...proof }, undefined, undefined, { prove: true }) ?? null;
  }
  const listingRow = putRow ?? (refreshed ? existing : undefined);
  const unconfirmed = listingRow === undefined ? undefined : listingRow.unconfirmed === true;
  const waitUntil = unconfirmed === true && listingRow !== undefined ? approvalUntilOf(listingRow) : undefined;
  const listingId = typeof listingRow?.listing_id === "string" ? listingRow.listing_id : undefined;
  const invitedAt = reusedFresh && Number.isFinite(invitedAtMs) ? invitedAtMs : undefined;
  // The person adds this PC from its own window (the page is on the PC's own address): kept in this device's own
  // record of its PCs, by the relay key of the PC's own pairing link. From any other page the add is one press with
  // no number compared, which proves nothing about whose PC it is, and nothing is kept of it.
  // It only records: a link whose key does not read, or storage that is not there, changes nothing of the add.
  if (session) {
    try {
      const own = typeof location !== "undefined" && isLoopbackHost(location.hostname);
      if (own) void noteAct(session.account, Array.from(importPublicKey(offer.server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join(""), "window").catch(() => undefined);
    } catch { /* nothing is kept of this add */ }
  }
  // the account this PC now asks its relay pass under
  // (not for a wait or an attempt that ended while the entry was written: nobody waits for this PC under it)
  if (session && runs()) {
    // never in the way of pairing, so not awaited: a failing or hanging setup never holds the pairing wait, and the
    // relay status says when this PC has no pass (404: an Ovis from before relay passes)
    void nameRelayAccount(session.account, session.provider).then(
      (named) => { if (!named.ok && named.status !== 404) console.warn("Ovis: this PC did not take the account for its relay pass", named.status); },
      (error: unknown) => console.warn("Ovis: this PC did not take the account for its relay pass", error instanceof Error ? error.name : error),
    );
  }
  return { ...result, ...(unconfirmed === undefined ? {} : { unconfirmed }), ...(waitUntil === undefined ? {} : { waitUntil }), ...(listingId === undefined ? {} : { listingId }), ...(invitedAt === undefined ? {} : { invitedAt }) };
}

/**
 * One press (docs/account.md#adding-a-pc): the PC just listed under `account` joins it immediately
 * when the account service admits it (a fresh own sign-in with two-step sign-in set, within the account's daily cap)
 * and the PC takes the service's word for that account.
 * - `"added"`: admitted and bound to `account`.
 * - `"await-device"`: this sign-in used a device code (`own_sign_in_required`), so its unconfirmed listing appears
 *   on another signed-in device's Add notice; the caller waits and polls `takeOnePress(account)`.
 * - `"sign-in-again"`: this own sign-in is stale (`session_not_fresh`); a fresh sign-in in place may retry.
 * - `"no-two-step"`: the sign-in lacks two-step verification (`two_step_required`).
 * - `"refused"`: any other refusal (cap hit, PC does not support one-press, `opensAll` false, or attempt ended).
 */
export async function addInOnePress(service: AccountService, serverId: string, account: string, running: () => boolean, opensAll: boolean, signIn?: AccountSession): Promise<OnePress> {
  if (!opensAll) return "refused";
  const stored = await service.session();
  if (stored?.account !== account || (signIn !== undefined && !sameSignIn(stored, signIn)) || !running()) return "refused";
  const session = signIn ?? stored;
  try { await service.forSignIn(session).admitPc(serverId); } catch (error) {
    console.warn("Ovis: the account service did not add this PC in one press", error instanceof Error ? error.name : error);
    if (!(error instanceof AccountServiceError)) return "refused";
    if (error.code === "own_sign_in_required") return "await-device";
    if (error.code === "two_step_required") return "no-two-step";
    return SIGN_IN_AGAIN_CODES.includes(error.code) ? "sign-in-again" : "refused";
  }
  // another tab signed in to another account while the service answered: this PC is named for nobody
  const still = await service.session();
  if (still === undefined || !sameSignIn(still, session) || !running()) return "refused";
  try {
    if (!running()) return "refused";
    const named = await nameRelayAccount(account, session.provider);
    if (!named.ok || !running()) return "refused";
    const pressed = await post("/api/account/one-press", { account });
    if (!pressed.ok) console.warn("Ovis: this PC did not join in one press", pressed.status);
    return pressed.ok ? "added" : "refused";
  } catch (error) {
    console.warn("Ovis: this PC could not be asked to join in one press", error instanceof Error ? error.name : error);
    return "refused";
  }
}

export type OnePress = "added" | "await-device" | "sign-in-again" | "no-two-step" | "refused";

/**
 * Polls POST /api/account/one-press while this PC waits for another device of `account`
 * to press Add on its unconfirmed PC notice (the same completion path `ovis add` uses).
 */
export async function takeOnePress(account: string): Promise<"added" | "none" | "expired" | "in-account" | "unavailable"> {
  try {
    const answer = await post("/api/account/one-press", { account });
    if (answer.ok) return "added";
    if (answer.status === 404) return "none";
    if (answer.status === 409) {
      const body = await answer.json().catch(() => null) as { error?: { code?: unknown } } | null;
      const code = body?.error?.code;
      if (code === "listing_expired") return "expired";
      if (code === "in_account") return "in-account";
    }
    return "unavailable";
  } catch {
    return "unavailable";
  }
}

export type AccountListingLookup =
  | { readonly present: true; readonly listingId?: string }
  | { readonly present: false }
  | null;

/**
 * Looks up `serverId` in `account`'s directory (confirmed or unconfirmed) using a single consistent snapshot
 * when available, returning `{ present: true, listingId? }` if a matching row exists, `{ present: false }`
 * once no matching row exists (declined/removed/replaced), or `null` when it could not be read or another sign-in is stored.
 */
export async function findListingInAccount(service: AccountService, serverId: string, account: string, listingId?: string): Promise<AccountListingLookup> {
  const session = await service.session();
  if (session?.account !== account) return null;
  const directory = service.forSignIn(session);
  const matches = (pc: DirectoryPc): boolean => pc.server_id === serverId && (listingId === undefined || typeof pc.listing_id !== "string" || pc.listing_id === listingId);
  try {
    // Prefer a single consistent snapshot covering both confirmed and unconfirmed listings so an approval
    // transitioning the PC from unconfirmed to confirmed can never fall between two separate reads.
    let found: DirectoryPc | undefined;
    if (typeof directory.listAllPcs === "function") {
      found = (await directory.listAllPcs()).find(matches);
    } else {
      found = (await directory.listPcs()).find(matches);
      if (found === undefined && typeof directory.listUnconfirmedPcs === "function") {
        found = (await directory.listUnconfirmedPcs()).find(matches);
      }
    }
    if (found === undefined) return { present: false };
    return typeof found.listing_id === "string" ? { present: true, listingId: found.listing_id } : { present: true };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return null;
  }
}

/**
 * Whether the account still lists `serverId` (confirmed or unconfirmed), read as the stored sign-in of `account`:
 * false once a device of the account denied the PC's request (No removes the listing); null when it could not be read,
 * or another sign-in is stored.
 */
export async function listedInAccount(service: AccountService, serverId: string, account: string, listingId?: string): Promise<boolean | null> {
  const found = await findListingInAccount(service, serverId, account, listingId);
  return found === null ? null : found.present;
}

/**
 * the admit refusals a fresh own sign-in may pass (docs/account.md#adding-a-pc). A sign-in without two-step is not
 * one: the same sign-in again is refused again, so it is told what works instead (`no-two-step`)
 */
/**
 * Lists the PC a QR code's offer names in `account`, beside the code: the code is drawn first and the listing never
 * holds it up. The offer gives the PC's relay key, so no
 * other pairing window of the PC is opened or closed for it. Nothing is written
 * when the account lists the PC already, however long ago (listed anew it would ring the account's devices at every
 * code), and nothing at all when the sign-in stored now is another account's than the one the screen showed.
 */
export async function listOfferedPc(service: AccountService, offer: RelayOffer, account: string): Promise<void> {
  const session = await service.session();
  if (session?.account !== account) throw new AddPcWaitOver("sign-in");
  const directory = service.forSignIn(session);
  const listing = await directory.listPcs();
  if (listing.some((pc) => pc.server_id === offer.server_id)) return;
  const publicKey = Array.from(importPublicKey(offer.server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join("");
  // beside a code nobody is asked for a name: one another PC of the account has gets the start of this PC's id
  const name = (offer.name ?? offer.server_id.slice(0, 8)).slice(0, 48);
  const label = labelTaken(name, offer.server_id, listing) ? tailedName(name.slice(0, 41), offer.server_id.slice(0, 4)) : name;
  await directory.putPc(offer.server_id, { label, public_key: publicKey, relay: offer.relay, ...listingOs() }, undefined, undefined, { prove: true });
}

/** What a wait to add this PC asks of the PC, of the account `service` is signed in to, and of the page. */
export const addPcWaitHost = (service: () => AccountService): AddPcWaitHost => ({
  membership: thisPcMembership,
  watching: async () => (await fetchBridgeHealth()).auth?.role === "watch",
  refused: (error) => error instanceof AccountPcError && error.status === 403,
  signedInAs: async () => (await service().session())?.account,
  answers: pcAnswers,
  take: takeOnePress,
  find: (serverId, account, listingId) => findListingInAccount(service(), serverId, account, listingId),
  list: (name, wait) => listThisPc(service(), { relistMs: RELIST_MS, for: wait, name }),
  pagePc,
  kept: readAddPcWaiting,
  keep: keepAddPcWaiting,
  hear: onAddPcWaiting,
  hidden: pageHidden,
  turned: (turned) => {
    document.addEventListener("visibilitychange", turned);
    return () => document.removeEventListener("visibilitychange", turned);
  },
  now: Date.now,
  later: (run, ms) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); },
  every: (run, ms) => { const timer = setInterval(run, ms); return () => clearInterval(timer); },
  pollMs: ADDED_POLL_MS,
});

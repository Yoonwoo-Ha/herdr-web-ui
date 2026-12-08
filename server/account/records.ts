/**
 * Applying account records to this PC's devices.json (docs/account.md, "Account members" and
 * "Records"). The device list stays the only authority: a record changes it only when its signer is
 * a drive member of this PC's account, and never lets a removed key back in.
 */
import { AccountRecordError, ACCOUNT_RECORDS_MAX, parseAccountRecord, verifyAccountRecord, type AccountRecord, type LinkRecord } from "../../shared/account-records.ts";
import { ReplacementNeedsAppError, type DeviceStore, type LinkArrival } from "../devices.ts";
import type { PairedDevice } from "../../shared/protocol.ts";
import type { Vouch } from "./mailbox.ts";


export type RecordRefusal = "record_invalid" | "signature_invalid" | "account_mismatch" | "signer_not_member" | "tombstoned" | "link_not_owner" | "account_unavailable" | "enrolling" | "removal_pending" | "older_device" | "closed";

/** What holds an `add` back on this PC (mailbox.ts `gates`, docs/account.md "Enrolling a PC"). */
export interface AddGates {
  /** A flag-on mailbox keeps signed adds pending until its whole snapshot commits. */
  readonly deferAdd?: (record: AccountRecord) => boolean;
  /** the PC waits for the member that linked it first to hand it the account's devices */
  enrolling(): boolean;
  /** T36: a self-leave is not held by a queued remove for its own key. */
  held(key: string, includeWaiting?: boolean): boolean;
  /** a remove waiting here names `key` (an add it signed waits until that settles) */
  removing?(key: string): boolean;
}
export type RecordOutcome = { id: string | null; outcome: "applied" | "unchanged" } | { id: string | null; outcome: "refused"; code: RecordRefusal };

async function read(value: unknown): Promise<AccountRecord | { refused: RecordRefusal; id: string | null }> {
  const id = typeof value === "object" && value !== null && typeof (value as { id?: unknown }).id === "string" ? (value as { id: string }).id : null;
  let record: AccountRecord;
  try { record = parseAccountRecord(value); } catch (error) {
    if (error instanceof AccountRecordError) return { refused: "record_invalid", id };
    throw error;
  }
  return await verifyAccountRecord(record) ? record : { refused: "signature_invalid", id: record.id };
}

/** One `add` or `remove`, after its signature held. A `link` never applies here: only its own row's session sends it. */
function applyRemove(store: DeviceStore, record: AccountRecord, now: number): RecordOutcome {
  const refused = (code: RecordRefusal): RecordOutcome => ({ id: record.id, outcome: "refused", code });
  if (record.kind === "link") return refused("link_not_owner");
  if (record.kind !== "remove") return refused("record_invalid");
  if (store.accountError !== null) return refused("account_unavailable");
  const leaving = record.signer === record.key;
  const previous = leaving ? store.beforeMoveSigner(record.key, record.account) : null;
  if (store.account() !== record.account && previous === null) return refused("account_mismatch");
  const signer = previous ?? store.accountSigner(record.signer, record.account, leaving);
  if (!signer) return refused("signer_not_member");
  const targetRefusal = store.opensAll() ? store.removeRefusal(record.signer, record.key, record.account) : null;
  if (targetRefusal !== null) return refused(targetRefusal);
  const removed = store.removeAccountKey(record.key, record.account, { id: record.id, issuedAt: record.issued_at,
    by: { device_id: signer.id, label: signer.label }, signed: record }, now);
  return { id: record.id, outcome: removed ? "applied" : "unchanged" };
}

/** Old apps can still deliver signed removals. Only a snapshot, never a signed add, admits a key. */
export async function applyAccountRecords(store: DeviceStore, values: readonly unknown[], _serverId: string | null, now = Date.now(), _gates?: AddGates, wait?: (record: unknown) => boolean): Promise<RecordOutcome[]> {
  if (values.length > ACCOUNT_RECORDS_MAX) throw new RangeError(`At most ${ACCOUNT_RECORDS_MAX} records at once`);
  const results: RecordOutcome[] = [];
  for (const value of values) {
    const record = await read(value);
    if ("refused" in record) { results.push({ id: record.id, outcome: "refused", code: record.refused }); continue; }
    const outcome = applyRemove(store, record, now);
    results.push(outcome.outcome === "refused" && outcome.code === "signer_not_member" && wait && !wait(record)
      ? { id: record.id, outcome: "refused", code: "account_unavailable" } : outcome);
  }
  return results;
}

export type LinkRefusal = RecordRefusal | "key_in_use" | "link_required" | "unverified_device" | "pairing_ended" | "replacement_needs_app";

/** What a link is held to on this PC besides its devices (server/account/routes.ts). */
export interface LinkRules {
  /** what holds a key back here (mailbox.ts `gates`) */
  gates?: AddGates;
  /**
   * the account this PC's signed-in owner named for it, read when the link is judged; null for none. A row that
   * waits to link is taken into that account alone, so with none named it is taken into none
   */
  setUpFor?: () => string | null;
  /**
   * The account service's word on `key` for `account` (mailbox.ts `vouch`), asked for every link made while a code made
   * for a PC in no account lives; `firstLink`: the link of a device that paired with that code. Without it no such link
   * passes
   */
  vouch?: (account: string, key: string, firstLink: boolean) => Promise<Vouch>;
}

/**
 * A link that was refused: by which check, and in words of its own where the code alone does not say what to do.
 * `retryAfter`: in how many seconds the account service may be asked again, when it could not be.
 */
export interface LinkRefused { refused: LinkRefusal; message?: string; retryAfter?: number }

/** What a device reads when its link names another account than the one this PC was set up for: the way out is on the PC. */
const SET_UP_FOR_ANOTHER_ACCOUNT = "This PC was set up for another Ovis account than the one this device is signed in to. To add it to this device's account instead, run `ovis add` on the PC again and sign in there with that account.";

/**
 * As SET_UP_FOR_ANOTHER_ACCOUNT, for a device that waited to link: naming another account on the PC ends the code it
 * paired with (RelayService.setRelayAccount), so it pairs again with the code shown after that.
 */
const SET_UP_FOR_ANOTHER_ACCOUNT_WAITING = "This PC was set up for another Ovis account than the one this device is signed in to. To add it to this device's account instead, run `ovis add` on the PC again and sign in there with that account; then scan its new QR code.";

/** What a device that waited to link reads when the code it paired with was made for another account. */
const CODE_FOR_ANOTHER_ACCOUNT = "This PC's pairing code was made for another Ovis account than the one this device is signed in to. Sign in to that account on this device, then pair again.";

/** What a device that waited to link reads when no account was named for this PC: the way on is on the PC too. */
const ADD_AT_PC = "This PC left its Ovis account. Add it again on the PC itself: sign in there and add it to your account, or run `ovis add` there.";
const SET_UP_FOR_NO_ACCOUNT = "This PC is not set up for an Ovis account yet. Sign in on the PC and add it to your account, or run `ovis add` there; then scan its QR code again.";

/** What a device reads when its account's service has no word from that account about this device. */
const UNVERIFIED_DEVICE = "Your Ovis account did not confirm this device for this PC. Open Ovis on this device signed in to that account, then scan the PC's QR code again.";

/** What a device reads when the account service could not be asked: it may send the same link again later. */
const SERVICE_UNAVAILABLE = "The Ovis account service did not answer, so this PC could not confirm this device. Try again in a moment.";

/** What a device that already drives this PC reads when the code it was linking under ended, or another came, meanwhile. */
const PAIRING_ENDED = "This PC's pairing code ended or changed while this device was linking. Send the link again.";

/** What applyLink's look found: the row still waits to link, the account it must name, and whether the account service is asked. */
interface Look { waits: boolean; expected: string | null; vouching: boolean }

/**
 * Every check of a link that answers without a wait, read now: run once before the account service is asked, and
 * once more after, in the turn that writes. A row that waits to link is turned away for another account.
 */
function look(store: DeviceStore, link: LinkRecord, deviceId: string, arrival: LinkArrival, rules: LinkRules): Look | LinkRefused {
  if (store.accountError !== null) return { refused: "account_unavailable" };
  // What the row is now, after the wait above. One that waited to link when its link arrived and has gone since
  // (its time ran out, its code ended) is gone: its link is never judged as a device's
  const waits = arrival.provisional && store.provisionalStands(deviceId);
  // also when another link of the same row made it a member meanwhile: this one was judged as a waiting row's, so it
  // never changes that member
  if (arrival.provisional && !waits) return { refused: "link_required" };
  const account = store.account();
  if (account !== null && account !== link.account) return { refused: "account_mismatch" };
  // A PC its account stopped listing joins one again only by an add made at the PC: its own press, a code it issued
  // itself, or digits its own screen approved since. A device it kept paired, or a code such a device asked for,
  // brings it into none
  if (account === null && store.addAtPcRequired() && !(arrival.pinned !== null && store.issuedAtPc(arrival.pinned)) && !store.approvedAtPcSinceClear(deviceId)) {
    if (waits) store.turnAway(deviceId, "account_mismatch", link.account);
    return { refused: "account_mismatch", message: ADD_AT_PC };
  }
  // A device that already drives this PC is held to the code made for a PC in no account that lived when its link
  // came, and to none that came since: if that is no longer the code alive (it ended, another replaced it, the PC
  // joined an account meanwhile), nothing changes for it
  if (!arrival.provisional && arrival.pinned !== store.pinnedCode()) return { refused: "pairing_ended", message: PAIRING_ENDED };
  // A PC in no account that its signed-in owner set up for one (POST /api/account/relay-account, as `ovis add` sends
  // it before it shows its code) takes its first member from that account. A link that names another is refused: a
  // row that waits to link goes at once, and a device keeps what it had. The refusal ends no code by itself, but a
  // code with no pairing left, or past its ten minutes, ends as the last row that waits under it goes. While a code
  // made for an account lives, every link is held to that account alone. A row that waits to link is held to the code
  // it paired with, by the account id its own signed link names, until it links or goes, also once that code's ten
  // minutes are over
  const codeFor = waits ? store.waitingFor(deviceId) : account === null && arrival.pinned !== null ? store.pinnedFor(arrival.pinned) : null;
  // A row that waits under the relay tab's code is held to the account named when that code was made, and only while
  // that account is the one named now: no change of naming, seen by the setter or not, carries it elsewhere, and a
  // name that cannot be read is none
  const issuedUnder = waits && account === null ? store.issuedUnder(deviceId) : null;
  const named = rules.setUpFor?.() ?? null;
  const expected = account === null ? codeFor ?? issuedUnder ?? named : null;
  if ((expected !== null && expected !== link.account) || (issuedUnder !== null && named !== null && named !== issuedUnder)) {
    if (waits) store.turnAway(deviceId, "account_mismatch", link.account);
    return { refused: "account_mismatch", message: codeFor !== null ? CODE_FOR_ANOTHER_ACCOUNT : waits ? SET_UP_FOR_ANOTHER_ACCOUNT_WAITING : SET_UP_FOR_ANOTHER_ACCOUNT };
  }
  // A row that waits to link is taken into the account this PC was set up for and into no other: with none named it
  // is refused the same way, and goes at once
  if (waits && (expected === null || (issuedUnder !== null && named === null))) {
    store.turnAway(deviceId, "account_mismatch", link.account);
    return { refused: "account_mismatch", message: SET_UP_FOR_NO_ACCOUNT };
  }
  // while such a code lives, the account it is for must vouch for the key of every link, and always for the link of a
  // row that paired with one (docs/account.md, "The account's word")
  return { waits, expected, vouching: (waits || arrival.pinned !== null) && expected !== null };
}

/**
 * A `link` from the device `deviceId` over its own session to the PC `serverId`. It needs no
 * member: the session is its authority, which is how a PC gets its first one.
 *
 * Only the record's parsing and its signature check wait, and, while a code made for a PC in no account lives, the
 * account service's word on the link's key (rules.vouch). After the last wait every check runs again, and the checks
 * and the write run in one turn, so two links that both passed their waits never both write. `arrival`: what stood
 * when the link arrived, before those waits (DeviceStore.linkArrived).
 */
export async function applyLink(store: DeviceStore, value: unknown, session: { deviceId: string; serverId: string; sessionKey: string; sessionId?: string }, arrival: LinkArrival, rules: LinkRules = {}): Promise<{ device: PairedDevice } | LinkRefused> {
  const { deviceId, serverId, sessionKey, sessionId } = session;
  const record = await read(value);
  if ("refused" in record) return { refused: record.refused };
  if (record.kind !== "link") return { refused: "record_invalid" };
  const link: LinkRecord = record;
  // a session signed in with an older key of the row cannot move it on: only the key it proved may be replaced
  if (link.server_id !== serverId || link.device_id !== deviceId || link.old_key !== sessionKey) return { refused: "link_not_owner" };
  let looked = look(store, link, deviceId, arrival, rules);
  if ("refused" in looked) return looked;
  let vouched = false;
  if (looked.vouching) {
    // the key the row holds once linked is the one asked about; a quiet admission counts for the PC's first link only,
    // by a device that paired with this code
    if (looked.waits) store.noteLink(deviceId, "asked");
    const word = rules.vouch ? await rules.vouch(looked.expected!, link.key, looked.waits) : { vouched: false };
    // whatever happened meanwhile (the row's time, the code's end, another link that passed) is read again now
    looked = look(store, link, deviceId, arrival, rules);
    if ("refused" in looked) return looked;
    if ("unavailable" in word) {
      // the row and the code stay: the device sends the same link again once the service may be asked
      if (looked.waits) store.noteLink(deviceId, "service_unreachable");
      return { refused: "account_unavailable", message: SERVICE_UNAVAILABLE, retryAfter: word.retryAfter };
    }
    if (!word.vouched) {
      // a row that waits to link goes; a device keeps what it had; the code stays for the account's own device
      if (looked.waits) store.turnAway(deviceId, "unverified");
      return { refused: "unverified_device", message: UNVERIFIED_DEVICE };
    }
    vouched = true;
  }
  const { waits } = looked;
  // A removed key stays out. One comes back: a key this PC removed itself (Revoke, Revoke all), with a row that
  // waits to link and keeps the key it paired with. The link's write clears that tombstone, which stood when the row
  // paired: a removal made since took the row with it (DeviceStore.dropWaiting). A key an account removed stays out
  // of such a row too, and its removal stands
  if (store.isTombstoned(link.key) && !(waits && link.key === link.old_key && !store.removedByAccount(link.key))) return { refused: "tombstoned" };
  // a row moving to a key this PC holds back would let that key in without anyone approving it here
  if (link.key !== link.old_key && rules.gates?.held(link.key)) return { refused: "removal_pending" };
  // a row that waits with the key of a pairing this PC already has is that device, pairing again: its link renews it
  const renews = waits && link.key === link.old_key && store.pairingsRenewedBy(link.key) !== null;
  if (store.keyHeldByOther(link.key, deviceId) && !renews) return { refused: "key_in_use" };
  let device: PairedDevice | null = null;
  try { device = store.linkAccountKey(deviceId, link.old_key, link.key, link.account, sessionId, vouched); }
  catch (error) {
    if (error instanceof ReplacementNeedsAppError) return { refused: "replacement_needs_app" };
    throw error;
  }
  return device ? { device } : { refused: "link_not_owner" };
}

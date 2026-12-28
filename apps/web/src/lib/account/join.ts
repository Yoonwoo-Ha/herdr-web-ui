/**
 * Every call goes through the PC's own session (`fetch` is that PC's transport), so the PC sees which of
 * its devices is asking.
 */
import { ACCOUNT_ENROLL_MAX, AccountRecordError, isAccountKeyEncoding, readAccountRecord } from "../../../../../packages/crypto/account-records.ts";
import type { AddRecord, RemoveRecord } from "../../../../../packages/crypto/account-records.ts";
import { isSignInMethod, type SignInMethod } from "../../../../../packages/protocol/account-devices-api.ts";
import type { RelayDevice } from "../../../../../next/bridge/lib/relay/device.ts";
import { AccountPcError, type PcFetch, post, refusal } from "../../../../../next/bridge/lib/account/link.ts";
import type { AccountService } from "../../../../../packages/account/service.ts";
import type { AccountStore } from "../../../../../packages/account/store.ts";

export { AccountPcError, linkThisDevice, type PcFetch, post } from "../../../../../next/bridge/lib/account/link.ts";

export interface PcAccountStatus {
  readonly pcAddFromAccount?: true | "unavailable";
  readonly account: string | null;
  /** how the owner who added this PC to `account` signed in to it; absent when the PC does not know (an older Ovis, or no such naming) */
  readonly provider?: SignInMethod;
  readonly unlinked: readonly string[];
  /** the signed `remove`s behind its tombstones, as it says: unchecked until keepRemovals verifies them */
  readonly removals: readonly unknown[];
  /** the signed `add`s behind its account rows, as it says: unchecked until enrollPc verifies them */
  readonly adds: readonly unknown[];
  /** every key it keeps out, signed removal or not, as it says */
  readonly blocked: readonly string[];
  /** with `fresh`: it read its whole mailbox just now, so no removal waits unread there */
  readonly fresh?: boolean;
  /** it holds every add back: it lost removal evidence, so `blocked` may not name every key it keeps out */
  readonly blockedAll?: boolean;
  /** it waits for its first member's enrollment; absent from an Ovis from before enrollments */
  readonly enrolling?: boolean;
  /** its account stopped listing it: only an add made at the PC brings it into one again, so a device sends it no link */
  readonly pcAddRequired?: true;
  /** its account no longer exists (deleted, or folded into another): its own window signed in to an account moves it there */
  readonly accountGone?: true;
}

/** `fresh`: the PC reads its mailbox first, so a removal waiting there is counted (docs/account.md, "PC API"). */
export async function pcAccountStatus(fetch: PcFetch, options: { fresh?: boolean } = {}): Promise<PcAccountStatus> {
  const response = await fetch(options.fresh ? "/api/account/status?fresh=1" : "/api/account/status");
  if (!response.ok) throw await refusal(response);
  const body = await response.json() as { account?: unknown; unlinked?: unknown; removals?: unknown; adds?: unknown; blocked?: unknown };
  const unlinked = Array.isArray(body.unlinked) ? body.unlinked.filter((id): id is string => typeof id === "string") : [];
  return {
    account: typeof body.account === "string" ? body.account : null, unlinked,
    ...(typeof body.account === "string" && isSignInMethod((body as { account_provider?: unknown }).account_provider) ? { provider: (body as { account_provider: SignInMethod }).account_provider } : {}),
    ...("pc_add_from_account" in body && (body.pc_add_from_account === true || body.pc_add_from_account === "unavailable")
      ? { pcAddFromAccount: body.pc_add_from_account } : {}),
    removals: Array.isArray(body.removals) ? body.removals : [], adds: Array.isArray(body.adds) ? body.adds : [],
    blocked: Array.isArray(body.blocked) ? body.blocked.filter(isAccountKeyEncoding) : [],
    // an Ovis from before enrollments sends no `fresh` at all
    ...(options.fresh && "fresh" in body ? { fresh: (body as { fresh?: unknown }).fresh === true } : {}),
    ...((body as { blocked_all?: unknown }).blocked_all === true ? { blockedAll: true } : {}),
    ...(typeof (body as { enrolling?: unknown }).enrolling === "boolean" ? { enrolling: (body as { enrolling: boolean }).enrolling } : {}),
    ...((body as { pc_add_required?: unknown }).pc_add_required === true ? { pcAddRequired: true as const } : {}),
    ...((body as { account_gone?: unknown }).account_gone === true ? { accountGone: true as const } : {}),
  };
}

export function needsLink(status: PcAccountStatus, device: RelayDevice, account: string): boolean {
  if (device.device_id === null) return false;
  // a PC of another account keeps this pairing as it is: the account cannot reach it
  if (status.account !== null && status.account !== account) return false;
  return status.account === null || status.unlinked.includes(device.device_id);
}

type KnownDevices = Readonly<Record<string, AddRecord | RemoveRecord>>;

/** `known` with `record` for its key, unless a record signed later is there (a removal wins a tie). */
function withDevice(known: KnownDevices | undefined, record: AddRecord | RemoveRecord): KnownDevices {
  const current = known?.[record.key];
  const later = current !== undefined && (current.issued_at > record.issued_at || (current.issued_at === record.issued_at && current.kind === "remove"));
  return later ? known! : { ...known, [record.key]: record };
}

/**
 * Keeps a record this client signed for a device of the account, which enrollPc hands a PC this
 * client brings into the account: one entry per key, the later signed one.
 */
export async function rememberDevice(store: AccountStore, record: AddRecord | RemoveRecord): Promise<void> {
  await store.update("devices", (current) => withDevice(current, record));
}

export const KEPT_REMOVALS_MAX = 256;

/**
 * Keeps, verbatim, the signed `remove`s a PC of the account lists (its status' `removals`) that this
 * client can check: each must verify, be for `account`, and be signed by this client's own key, by a
 * device this client approved itself (an `add` it signed), or by one it removed, before that removal,
 * so a PC cannot fill it with removals signed by keys it made up. Nothing is signed for them: enrollPc relays them as they are (#2956).
 */
export async function keepRemovals(options: { store: AccountStore; account: string; removals: readonly unknown[] }): Promise<void> {
  const own = (await options.store.key()).public_spki;
  const known = (await options.store.get("devices")) ?? {};
  const vouched = (record: RemoveRecord) => {
    if (record.signer === own) return true;
    const mine = known[record.signer];
    return mine !== undefined && mine.account === options.account && (mine.kind === "add" || record.issued_at < mine.issued_at);
  };
  const checked: RemoveRecord[] = [];
  // read past the cap, so records that do not check cannot crowd out ones that do
  for (const value of options.removals.slice(0, KEPT_REMOVALS_MAX * 4)) {
    let record;
    try { record = await readAccountRecord(value); } catch (error) {
      if (error instanceof AccountRecordError) continue;
      throw error;
    }
    if (record?.kind === "remove" && record.account === options.account && vouched(record)) checked.push(record);
  }
  if (checked.length === 0) return;
  await options.store.update("removals", (current) => {
    const next = { ...current };
    // a record id already kept keeps its first record
    for (const record of checked) if (next[record.id] === undefined && Object.keys(next).length < KEPT_REMOVALS_MAX) next[record.id] = record;
    return next;
  });
}

export async function planEnroll(store: AccountStore, serverId: string, account: string): Promise<void> {
  await store.update("enrolls", (current) => ({ ...current, [serverId]: { account, done: [] } }));
}

/** A refusal that says nothing final about the record: the PC could not read its tombstones, so it is sent again. */
const UNDECIDED = new Set(["account_unavailable", "enrolling"]);

/** Another PC of the account this client is paired with, over a session signed in with the account key there. */
export interface AccountPeer { readonly serverId: string; readonly fetch: PcFetch; readonly assertOwned?: () => Promise<void> }

/** How long an enrollment waits for another PC of the account to say what it keeps out, before it counts that PC as not checked. */
export const PEER_STATUS_MS = 8_000;
const HELD_MAX = 4096;

export function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // fixed wait: a deadline for a PC that does not answer, not a pause
  const deadline = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("The PC did not answer in time")), ms); });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function verified(values: readonly unknown[], account: string): Promise<(AddRecord | RemoveRecord)[]> {
  const records: (AddRecord | RemoveRecord)[] = [];
  for (const value of values) {
    let record;
    try { record = await readAccountRecord(value); } catch (error) {
      if (error instanceof AccountRecordError) continue;
      throw error;
    }
    if (record !== null && record.kind !== "link" && record.account === account) records.push(record);
  }
  return records;
}

export interface Enrollment { readonly finished: boolean; readonly checked: number; readonly of: number; readonly admitted: readonly string[] }

/**
 * Hands a planned PC (planEnroll) the account's devices (`POST /api/account/enroll`, docs/account.md, "PC API"). It
 * first reads every other PC of the account it can reach (`others`): what each keeps out
 * (`blocked`), its signed removals and its signed adds. Then, in one enrollment, which also ends
 * the PC's wait for this client:
 * - the removes this client signed and the ones it kept (keepRemovals), as signed;
 * - the adds this client signed and the ones those PCs list, as signed, except any for a key that
 *   one of them keeps out or that any removal it saw names, whoever signed it (fail closed: that
 *   device must be admitted again). A PC applies an add only when its signer is a member there.
 * - those keys, as `held`, so no later add lets them in there either.
 * Nothing is signed for any of it. When `others` is not empty and none answered, nothing is sent
 * and the plan waits for the next connection. `finished` once nothing is left to send.
 */
export async function enrollPc(options: {
  fetch: PcFetch; store: AccountStore; account: string; serverId: string; others?: readonly AccountPeer[]; assertOwned?: () => Promise<void>;
  /** how many other PCs the account's directory lists: some this client cannot read keep its adds home */
  listed?: number;
  /** the new PC is from before enrollments (its status has no `enrolling`): removes only, through records */
  legacyTarget?: boolean;
}): Promise<Enrollment> {
  const others = options.others ?? [];
  const planned = (await options.store.get("enrolls"))?.[options.serverId];
  if (planned === undefined || planned.account !== options.account) return { finished: true, checked: 0, of: others.length, admitted: [] };
  const answered: AccountPeer[] = [];
  const seen: PcAccountStatus[] = [];
  /** PCs that cannot say they read their whole mailbox (from before enrollments, or whose read failed): their removals are relayed, and no add goes */
  let legacy = 0;
  let unvouched = 0;
  await Promise.all(others.map(async (peer) => {
    try {
      const status = await within(PEER_STATUS_MS, pcAccountStatus(peer.fetch, { fresh: true }));
      if (status.account !== options.account) return;
      // from before enrollments: its removals count, but it cannot vouch for its mailbox
      if (status.fresh === undefined) { legacy++; seen.push(status); return; }
      // a PC whose mailbox read failed or stopped short may hold a removal it does not list yet: its removals
      // go, no add does, and the new PC keeps its wait until a later connection finds that PC read whole
      if (status.fresh !== true) { unvouched++; seen.push(status); return; }
      answered.push(peer);
      seen.push(status);
    } catch (error) { console.warn("Ovis: a PC of the account was not checked before the enrollment", error instanceof Error ? error.name : error); }
  }));
  if (others.length > 0 && answered.length === 0 && legacy === 0 && unvouched === 0) return { finished: false, checked: 0, of: others.length, admitted: [] };
  await keepRemovals({ store: options.store, account: options.account, removals: seen.flatMap((status) => status.removals) });
  const collected = await verified(seen.flatMap((status) => [...status.removals, ...status.adds]), options.account);
  const pending = (devices: KnownDevices | undefined, kept: Readonly<Record<string, RemoveRecord>> | undefined) => [
    ...Object.values(devices ?? {}).filter((record): record is RemoveRecord => record.kind === "remove"),
    ...Object.values(kept ?? {}),
  ].filter((record, index, all) => record.account === options.account && !planned.done.includes(record.id) && all.findIndex((other) => other.id === record.id) === index)
    // in the order they were signed: a removal of a member then comes after the removals that member signed before it
    .sort((a, b) => a.issued_at < b.issued_at ? -1 : a.issued_at > b.issued_at ? 1 : 0);
  const known = await options.store.get("devices");
  const kept = await options.store.get("removals");
  const removes = pending(known, kept);
  const held = new Set([
    ...seen.flatMap((status) => status.blocked),
    ...collected.filter((record) => record.kind === "remove").map((record) => record.key),
    ...Object.values(known ?? {}).filter((record) => record.kind === "remove" && record.account === options.account).map((record) => record.key),
    ...Object.values(kept ?? {}).map((record) => record.key),
  ]);
  // a PC that lost removal evidence may keep out a key it cannot name: then no add goes, and the new PC holds every one
  // only older PCs answered: no add goes, as before enrollments, and the account's devices ask this PC once each
  // a PC that cannot vouch for what it keeps out (older, or its mailbox read failed): while one answers, no add goes
  // the directory lists PCs this client has no way to read: one of them may hold a removal it never saw
  const unread = others.length === 0 && (options.listed ?? 0) > 0;
  const blind = seen.some((status) => status.blockedAll === true) || legacy > 0 || unvouched > 0 || unread;
  const adds = blind ? [] : [...Object.values(known ?? {}), ...collected]
    .filter((record): record is AddRecord => record.kind === "add" && record.account === options.account && !held.has(record.key) && !planned.done.includes(record.id))
    .filter((record, index, all) => all.findIndex((other) => other.id === record.id) === index);
  if (options.legacyTarget) return enrollLegacy({ ...options, removes });
  const records: (AddRecord | RemoveRecord)[] = [...removes, ...adds];
  const done: string[] = [];
  const admitted: string[] = [...planned.admitted ?? []];
  // an unvouched PC keeps the new PC waiting: this enrollment is sent, but not as the last part
  let sent = unvouched === 0;
  // the removes go first and the PC ends its wait only with the last part, so a long enrollment lets nothing in early
  for (let start = 0; start === 0 || start < records.length; start += ACCOUNT_ENROLL_MAX) {
    const batch = records.slice(start, start + ACCOUNT_ENROLL_MAX);
    // only a PC that lost removal evidence for good latches every add off; one that could not read its mailbox this time
    // (or is older) only keeps this enrollment's adds home, so a passing failure never spreads a permanent hold
    const first = start === 0 ? { held: [...held].slice(0, HELD_MAX), ...(held.size > HELD_MAX || seen.some((status) => status.blockedAll === true) ? { held_full: true } : {}) } : {};
    // a part with a remove the PC could not decide keeps its wait: this enrollment is sent again on the next connection
    let response: Response;
    try { response = await post(options.fetch, "/api/account/enroll", { account: options.account, records: batch, last: sent && start + ACCOUNT_ENROLL_MAX >= records.length, ...first }); } catch (error) {
      // an Ovis from before enrollments takes adds only there: the removes go through records, as they did, and no add
      if (!(error instanceof AccountPcError) || error.code !== "record_invalid") throw error;
      return enrollLegacy({ ...options, removes });
    }
    const answer = await response.json() as { results?: unknown };
    const results = Array.isArray(answer.results) ? answer.results as { id?: unknown; outcome?: unknown; code?: unknown }[] : [];
    for (const record of batch) {
      const result = results.find((entry) => entry.id === record.id);
      const final = result?.outcome === "applied" || result?.outcome === "unchanged" || (result?.outcome === "refused" && !UNDECIDED.has(String(result.code)));
      if (final) done.push(record.id);
      else sent = false;
      if (record.kind === "add" && (result?.outcome === "applied" || result?.outcome === "unchanged")) admitted.push(record.key);
    }
  }
  let finished = false;
  // checked in the same write that ends the plan: a record signed meanwhile (another tab) keeps it for the next call
  await options.store.updateMany(["enrolls", "devices", "removals"], (current) => {
    const entry = current.enrolls?.[options.serverId];
    if (current.enrolls === undefined || entry === undefined || entry.account !== options.account) return current;
    finished = sent && pending(current.devices, current.removals).every((record) => done.includes(record.id));
    const rest = { ...current.enrolls };
    const keys = [...new Set([...entry.admitted ?? [], ...admitted])];
    if (finished) delete rest[options.serverId];
    else rest[options.serverId] = { ...entry, done: [...entry.done, ...done], admitted: keys };
    return { devices: current.devices, removals: current.removals, enrolls: Object.keys(rest).length === 0 ? undefined : rest };
  });
  return { finished, checked: answered.length, of: others.length, admitted };
}

/** A new PC from before enrollments: the removes as they were sent then, through records, and no add. */
async function enrollLegacy(options: { fetch: PcFetch; store: AccountStore; account: string; serverId: string; others?: readonly AccountPeer[]; removes: readonly RemoveRecord[] }): Promise<Enrollment> {
  const done: string[] = [];
  let sent = true;
  for (let start = 0; start < options.removes.length; start += 32) {
    const batch = options.removes.slice(start, start + 32);
    const answer = await (await post(options.fetch, "/api/account/records", { records: batch })).json() as { results?: unknown };
    const results = Array.isArray(answer.results) ? answer.results as { id?: unknown; outcome?: unknown; code?: unknown }[] : [];
    for (const record of batch) {
      const result = results.find((entry) => entry.id === record.id);
      if (result?.outcome === "applied" || result?.outcome === "unchanged" || (result?.outcome === "refused" && !UNDECIDED.has(String(result.code)))) done.push(record.id);
      else sent = false;
    }
  }
  let finished = false;
  await options.store.updateMany(["enrolls", "devices", "removals"], (current) => {
    const entry = current.enrolls?.[options.serverId];
    if (current.enrolls === undefined || entry === undefined) return current;
    const signed = [...Object.values(current.devices ?? {}).filter((record): record is RemoveRecord => record.kind === "remove"), ...Object.values(current.removals ?? {})]
      .filter((record) => record.account === options.account && !entry.done.includes(record.id));
    finished = sent && signed.every((record) => done.includes(record.id));
    const rest = { ...current.enrolls };
    if (finished) delete rest[options.serverId];
    else rest[options.serverId] = { ...entry, done: [...entry.done, ...done] };
    return { devices: current.devices, removals: current.removals, enrolls: Object.keys(rest).length === 0 ? undefined : rest };
  });
  return { finished, checked: 0, of: options.others?.length ?? 0, admitted: [] };
}

/**
 * What a connection to a PC of the account does for a PC this client planned to enroll (planEnroll):
 * once the PC says it belongs to the account (the link went through), enrollPc. `fetch` is a session
 * signed in with the account key there. The PC's status gives this client no record to sign.
 */
export async function enrollOnPc(options: { fetch: PcFetch; store: AccountStore; account: string; serverId: string; others?: readonly AccountPeer[]; listed?: number; assertOwned?: () => Promise<void> }): Promise<Enrollment | null> {
  const status = await pcAccountStatus(options.fetch);
  if (status.account !== options.account) return null;
  return enrollPc({ ...options, legacyTarget: status.enrolling === undefined });
}

export const QUEUED_ADD_MS = 30 * 24 * 60 * 60_000;

/**
 * Sends the adds kept by an older app that some PCs' mailboxes have not taken, and
 * forgets each PC the account service took it for. A refusal or a failure keeps the rest for the
 * next try; one of another account waits for its sign-in, and one older than the mailbox keeps a record is dropped.
 */
export async function sendQueuedAdds(options: { service: AccountService; store: AccountStore; account: string; now?: () => number }): Promise<void> {
  const now = (options.now ?? Date.now)();
  const queued = Object.values((await options.store.get("adds")) ?? {});
  for (const entry of queued) {
    const sent: string[] = [];
    if (entry.account === options.account && now - Date.parse(entry.record.issued_at) <= QUEUED_ADD_MS) {
      for (let start = 0; start < entry.to.length; start += 32) {
        const batch = entry.to.slice(start, start + 32);
        try { await options.service.postRecord(batch, entry.record); sent.push(...batch); }
        catch (error) { console.warn("Ovis: an approved device's add is kept for the next try", error instanceof Error ? error.name : error); }
      }
    }
    const keep = now - Date.parse(entry.record.issued_at) <= QUEUED_ADD_MS;
    await options.store.update("adds", (current) => {
      const rest = { ...current };
      const left = (rest[entry.record.id]?.to ?? []).filter((serverId) => !sent.includes(serverId));
      if (!keep || left.length === 0) delete rest[entry.record.id];
      else rest[entry.record.id] = { ...entry, to: left };
      return Object.keys(rest).length === 0 ? undefined : rest;
    });
  }
}


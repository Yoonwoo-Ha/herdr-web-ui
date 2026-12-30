/** What somebody changes of the account from here, each for the one sign-in it was shown for: devices, PCs, and the PC of this page. */
import { importPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import { newRecordId, signSafetyRecord } from "../../../../../packages/crypto/account-records.ts";
import type { AccountIdentityList } from "../../../../../packages/account/identityAnswers.ts";
import { ownPcProof } from "../../../../../packages/account/pcProof.ts";
import type { RegisteredDevice } from "../../../../../packages/account/registeredDevices.ts";
import { accountNow, type AccountService } from "../../../../../packages/account/service.ts";
import { AccountServiceError, type DirectoryPc, NEW_PC_MS, sameSignIn } from "../../../../../packages/account/service-wire.ts";
import type { AccountSession, AccountStore, SignInKey } from "../../../../../packages/account/store.ts";
import type { AccountOs } from "../../../../../packages/protocol/account-asker.ts";
import { drivenHere, LOCAL_MACHINE, type Machine, machinePath } from "../../../../../packages/protocol/machines.ts";
import { tailedName } from "../pcNames.ts";

/** Whether `key` is this very sign-in's, confirmed, and what the account's list has as this device: only such a one signs a removal. */
export const signsHere = (key: SignInKey | undefined, session: AccountSession, rows: readonly RegisteredDevice[]): key is SignInKey & { readonly no: number } =>
  key !== undefined && key.no !== null && key.account === session.account && key.sign_in_id === session.sign_in_id && rows.some((row) => row.current && row.no === key.no && row.key === key.key.public_spki);

/** Whether the way somebody signed in by has been the account's for long enough to remove by it. Where the service says nothing of that way it has not. */
export function isSettled(provider: AccountSession["provider"], ways: AccountIdentityList | null, now: number): boolean {
  const by = ways?.identities.find((one) => one.provider === provider);
  return by !== undefined && !(by.deniable_until !== undefined && Date.parse(by.deniable_until) > now);
}

/** Every PC of the account drops the device at its next read. One that is gone already counts as removed. */
export async function blockAccountDevice(service: AccountService, account: string, row: Pick<RegisteredDevice, "key" | "no">, key: SignInKey): Promise<void> {
  if (key.no === null) throw new TypeError("This sign-in's key is not confirmed");
  const record = await signSafetyRecord({ v: 1, kind: "block", account, target: row.key, target_no: row.no,
    signer: key.key.public_spki, signer_no: key.no, signed_at: new Date().toISOString(), nonce: newRecordId() }, key.key.private_key);
  try { await service.removeRegisteredDevice(record); }
  catch (error) { if (!(error instanceof AccountServiceError && error.status === 409 && error.code === "target_removed")) throw error; }
}

/**
 * Deletes the account of `session` for good, at the service that `service` asks for that sign-in alone, and forgets here what was that account's:
 * the sign-in, its key and its records. What was paired with a PC stays, with its own copy of the key. Nothing of it goes where another sign-in took its place meanwhile.
 * From the service's yes on it is deleted, whatever this device can still write. What could not be forgotten opens nothing, and goes at the next start (leftovers.ts).
 */
export async function deleteAccount(service: AccountService, store: AccountStore, session: AccountSession, later: (left: Gone) => void): Promise<void> {
  await service.deleteAccount();
  try { await forgetAccount(store, session); } catch (error) {
    console.warn("Ovis: the account is deleted, and not all of it could be forgotten on this device yet", error instanceof Error ? error.name : "");
    later({ account: session.account, sign_in_id: session.sign_in_id });
  }
}

/** The sign-in whose account is deleted. */
export type Gone = Pick<AccountSession, "account" | "sign_in_id">;
export async function forgetAccount(store: AccountStore, gone: Gone): Promise<void> {
  const isIts = (one: Gone | undefined): boolean => one !== undefined && one.account === gone.account && one.sign_in_id === gone.sign_in_id;
  // where nobody is signed in any more the rest is its own only if it was the last one here: whoever came after it may have left something too
  const [key, ended] = await Promise.all([store.get("signin_key"), store.get("ended_signin")]), wasLast = isIts(key) || ended?.account === gone.account;
  // a key that cannot be read is not cleared on a guess
  if (await store.key().then(() => true, () => false)) await store.clear(undefined, { only: (current) => current === undefined ? wasLast : isIts(current), spare: ["pending", "generation"] });
  await store.updateMany(["session", "signin_key", "ended_signin"], (now) => ({ session: isIts(now.session) ? undefined : now.session, signin_key: isIts(now.signin_key) ? undefined : now.signin_key, ended_signin: now.ended_signin?.account === gone.account ? undefined : now.ended_signin }));
}

/** `Waiting`: this sign-in was made with a code, so another device of the account has to say yes. */
export type Added = "done" | "relay_off" | "refused" | Waiting;
/** The one request that somebody made here, for as long as it can be answered. */
export interface Waiting { readonly id: string; readonly listing: string | undefined; readonly until: number }
interface Relay { readonly phase?: string; readonly server_id?: string | null; readonly public_key?: string | null; readonly relay?: string; readonly name?: string | null }

const isStill = async (store: AccountStore, session: AccountSession): Promise<boolean> => { const now = await store.get("session"); return now !== undefined && now.account === session.account && sameSignIn(now, session); };
const patience = (): AbortSignal => AbortSignal.timeout(15_000);
/** What takes no signal of its own. */
export const soon = <T>(work: Promise<T>, ms = 15_000): Promise<T> => { let timer: ReturnType<typeof setTimeout>; return Promise.race([work, new Promise<never>((_, late) => { timer = setTimeout(() => { late(new DOMException("No answer in time", "TimeoutError")); }, ms); })]).finally(() => { clearTimeout(timer); }); };
/** Until when another device may say yes to a request. */
const askedUntil = ({ asking_until: until, invited_at: invited, added_at: added }: DirectoryPc): number => typeof until === "string" ? Date.parse(until) : Date.parse(invited ?? added) + NEW_PC_MS;

const hex = (key: string): string => Array.from(importPublicKey(key), (byte) => byte.toString(16).padStart(2, "0")).join("");
/** What the account calls a PC that calls itself `name`: with the beginning of its id where another PC of the account has that name. */
function labelFor(name: string | null | undefined, id: string, all: readonly DirectoryPc[]): string {
  const own = (name || id.slice(0, 8)).slice(0, 48), taken = all.some((pc) => pc.server_id !== id && !pc.unconfirmed && pc.label.toLowerCase() === own.toLowerCase());
  return taken ? tailedName(own.slice(0, 41), id.slice(0, 4)) : own;
}

/**
 * Has the account call the PC that serves this page what the PC calls itself now, where that was changed since it was
 * listed, and gives the list as it is then. A device that is paired with the PC goes on calling it what it was paired as (pcName).
 */
export async function followName(service: AccountService, all: DirectoryPc[], ask: (path: string) => Promise<Response>): Promise<DirectoryPc[]> {
  const { server_id: id, public_key: key, relay: way, name } = await (await ask("/api/relay")).json() as Relay;
  const listed = all.find((pc) => pc.server_id === id && !pc.unconfirmed);
  if (!listed || !id || !key || !way || !name) return all;
  const label = labelFor(name, id, all);
  // one told apart from another PC keeps that name when the other one goes
  if (listed.label === label || listed.label === tailedName(name.slice(0, 41), id.slice(0, 4))) return all;
  const now = await service.putPc(id, { label, public_key: hex(key), relay: way }, patience());
  return now ? all.map((pc) => pc === listed ? { ...pc, label: now.label } : pc) : all;
}

/**
 * Brings the PC that serves this page into the account, with one press in its own window: it is listed by its relay key and its
 * own proof, admitted by the service, and then takes the service's word itself (docs/account.md, "Adding a PC").
 */
export async function addPc(service: AccountService, store: AccountStore, session: AccountSession, os: AccountOs | null, ask: (path: string, body?: object) => Promise<Response>): Promise<Added> {
  const relay = await (await ask("/api/relay")).json() as Relay;
  if (relay.phase === "off") return "relay_off";
  const { server_id: id, public_key: key, relay: way } = relay;
  if (!id || !key || !way) return "refused";
  let all = await service.listAllPcs(patience());
  // nothing is done about one whose number cannot be read: it would go to whichever is there by then
  if (all.some((pc) => pc.server_id === id && pc.listing_id === null)) return "refused";
  const over = all.find((pc) => pc.server_id === id && pc.unconfirmed && accountNow() > askedUntil(pc));
  // its time stays with it, so it goes, and a new one is made
  if (typeof over?.listing_id === "string") { await soon(service.deletePc(id, over.listing_id)); all = all.filter((pc) => pc !== over); }
  const listed = all.find((pc) => pc.server_id === id);
  const fresh = listed && !listed.completed_at && Date.now() - Date.parse(listed.invited_at ?? listed.added_at) < NEW_PC_MS;
  let mine = listed;
  if (!fresh) {
    // a request that ran out is made again in its place; a service from before that has to be told to forget it
    const again = listed && !listed.completed_at ? await soon(service.refreshPc(id, listed.listing_id ?? undefined)) : null;
    if (again === "changed") return "refused";
    if (again === "legacy") await soon(service.deletePc(id));
    if (again === "refreshed") mine = { ...listed!, invited_at: new Date(accountNow()).toISOString() };
    if (again !== "refreshed") {
      const proof = await ownPcProof(id, async (path) => { const answer = await ask(path, {}); if (!answer.ok) throw new Error(`${path}: ${answer.status}`); return answer.json(); });
      mine = await service.putPc(id, { label: labelFor(relay.name, id, all), public_key: hex(key), relay: way, ...os && { os }, ...proof }, patience(), undefined, { prove: true }) ?? undefined;
    }
  }
  const { account, provider } = session;
  if (!await isStill(store, session)) return "refused";
  // the PC takes the word of this account's service alone
  if (!(await ask("/api/account/relay-account", { account, provider })).ok) return "refused";
  try { await service.admitPc(id, patience()); }
  catch (error) {
    if (!(error instanceof AccountServiceError && error.code === "own_sign_in_required")) throw error;
    // another device may have said yes by now already, and another request may have come
    const now = (await service.listAllPcs(patience())).find((pc) => pc.server_id === id && pc.listing_id === mine?.listing_id);
    return now && mine ? { id, listing: now.listing_id ?? undefined, until: askedUntil(now.unconfirmed ? now : mine) } : "refused";
  }
  // whoever signed out meanwhile wants it no more. From the request on it is done: signing out then takes no PC out of the account
  if (!await isStill(store, session)) return "refused";
  return (await ask("/api/account/one-press", { account })).ok ? "done" : "refused";
}

/**
 * Whether another device has said yes to `waiting` by now, and then the PC is brought in. Only under the sign-in that asked,
 * on the PC that asked and for that request: `stopped` where one of them is another by now, `declined` where the account has it no more.
 */
export async function takeAdded(service: AccountService, store: AccountStore, session: AccountSession, waiting: Waiting, ask: (path: string, body?: object) => Promise<Response>): Promise<"done" | "waits" | "expired" | "declined" | "stopped" | "refused"> {
  const isOver = (): boolean => accountNow() > waiting.until, now = async (): Promise<"stopped" | null> => {
    const relay = await (await ask("/api/relay")).json() as Relay;
    // last of all, as somebody may sign out while the PC takes its time
    return await isStill(store, session) && relay.server_id === waiting.id ? null : "stopped";
  };
  /** The next press makes a new one, which only this sign-in can make room for. */
  const expires = async (): Promise<"expired"> => {
    if (waiting.listing !== undefined) await soon(service.deletePc(waiting.id, waiting.listing), 5_000).catch((error: unknown) => { console.warn("Ovis: the request that ran out stays in the account", error instanceof Error ? error.name : ""); });
    return "expired";
  };
  // nothing that does not answer keeps it past its time
  if (isOver()) return expires();
  if (await now()) return "stopped";
  const listed = (await service.listAllPcs(patience())).find((pc) => pc.server_id === waiting.id);
  if (!listed || (listed.listing_id ?? undefined) !== waiting.listing) return "declined";
  // all of it once more, right before it counts
  if (await now()) return "stopped";
  if (isOver()) return expires();
  const answer = await ask("/api/account/one-press", { account: session.account });
  if (answer.ok) return "done";
  switch ((await answer.json().catch(() => null) as { error?: { code?: string } } | null)?.error?.code) {
    case "no_admission": case "account_unavailable": return "waits";
    case "listing_expired": return expires();
    case "in_account": return (await (await ask("/api/account/status")).json() as { account?: unknown }).account === session.account ? "done" : "stopped";
    case undefined: default: return "refused";
  }
}

/** Has the PC behind `ask`, and all that it passes on, read the account now, so that a device which was removed is out at once; the others do so within five minutes. */
export async function readAnew(ask: (target: string, init: RequestInit) => Promise<Response>): Promise<void> {
  const init: RequestInit = { signal: AbortSignal.timeout(8_000), cache: "no-store" }, read = (id: string): Promise<Response> => ask(machinePath(id, "account/status?fresh=1&reason=disconnect"), init);
  const others = async (): Promise<unknown> => {
    const { machines = [] } = await (await ask("/api/machines", init)).json() as { machines?: Machine[] };
    return Promise.allSettled(machines.filter((pc) => pc.id !== LOCAL_MACHINE && pc.state === "connected" && drivenHere(pc)).map((pc) => read(pc.id)));
  };
  await Promise.allSettled([read(LOCAL_MACHINE), others()]);
}

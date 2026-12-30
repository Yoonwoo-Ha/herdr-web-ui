/**
 * The key a sign-in registers with the account service (device table T34, P18, P21): one per sign-in, apart from the
 * account key, since the service takes a key once per account and never again after its sign-in ends. The key is kept,
 * marked unregistered, before the service is asked, so a lost answer or a second call registers that same key and
 * never a second one. Its number in the account's order only fills a block's signer_no and decides whether "Not me" is
 * offered.
 */
import { newKey, type AccountSession, type AccountStore, type SignInKey } from "../../../../../packages/account/store.ts";
import type { AccountService } from "../../../../../packages/account/service.ts";
import { AccountServiceError, AccountServiceUnreachableError, SIGN_IN_AGAIN_CODES, sameSignIn, SignedOutError } from "../../../../../packages/account/service-wire.ts";

export const SIGN_IN_KEY_REGISTERED_EVENT = "ovis:sign-in-key-registered";

/** This sign-in's registered key, named `label`; null when the service has no release (G5), and nothing is kept then. */
export async function signInKey(store: AccountStore, service: AccountService, expected?: AccountSession, label?: string, signal?: AbortSignal): Promise<(SignInKey & { readonly no: number }) | null> {
  signal?.throwIfAborted();
  const session = await service.session();
  signal?.throwIfAborted();
  if (session === undefined || session.sign_in_id === undefined || (expected !== undefined && !sameSignIn(session, expected))) throw new SignedOutError();
  const ours = (kept: SignInKey | undefined): kept is SignInKey => kept !== undefined && kept.account === session.account && kept.sign_in_id === session.sign_in_id;
  const kept = await store.get("signin_key");
  signal?.throwIfAborted();
  if (ours(kept) && kept.no !== null) return kept as SignInKey & { readonly no: number };
  const candidate: SignInKey = ours(kept) ? kept : { account: session.account, sign_in_id: session.sign_in_id, key: await newKey(), no: null };
  signal?.throwIfAborted();
  let pending: SignInKey | undefined;
  await store.updateMany(["session", "signin_key"], (current) => {
    if (signal?.aborted) return current;
    if (current.session === undefined || !sameSignIn(current.session, session)) return current;
    pending = ours(current.signin_key) ? current.signin_key : candidate;
    return { ...current, signin_key: pending };
  });
  signal?.throwIfAborted();
  if (pending === undefined) throw new SignedOutError();
  const registered = await service.forSignIn(session).registerDeviceKey(pending.key, label, signal);
  signal?.throwIfAborted();
  if (registered === null) {
    await store.update("signin_key", (current) => {
      if (signal?.aborted) return current;
      return ours(current) && current.key.public_spki === pending!.key.public_spki && current.no === null ? undefined : current;
    });
    return null;
  }
  const done = { ...pending, no: registered.no };
  let numbered = false;
  let retained = false;
  await store.update("signin_key", (current) => {
    if (signal?.aborted) return current;
    if (!ours(current) || current.key.public_spki !== done.key.public_spki) return current;
    retained = true;
    if (current.no === done.no) return current;
    numbered = true;
    return done;
  });
  signal?.throwIfAborted();
  if (!retained) return null;
  // told with the window's own Event where it has one (a page another document made), else the global one
  const target = globalThis.window as (Window & { Event?: typeof Event }) | undefined;
  if (numbered && target?.dispatchEvent) target.dispatchEvent(new (target.Event ?? Event)(SIGN_IN_KEY_REGISTERED_EVENT));
  return done;
}

/**
 * signInKey, or null when the service refused the key (a sign-in older than its ten minutes), could not be reached,
 * timed out / aborted, or the sign-in ended meanwhile: the sign-in goes on without a key of its own, and a later read asks again.
 */
export async function trySignInKey(store: AccountStore, service: AccountService, expected?: AccountSession, label?: string, signal?: AbortSignal): Promise<(SignInKey & { readonly no: number }) | null> {
  try { return await signInKey(store, service, expected, label, signal); }
  catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) return null;
    if (error instanceof AccountServiceError || error instanceof AccountServiceUnreachableError || error instanceof SignedOutError) return null;
    throw error;
  }
}

/** Registers the key of an app's own sign-in that has none yet, as where the line broke right after somebody signed in: without it nothing of the account opens here. */
export async function keyAgain(store: AccountStore, service: AccountService, label: string): Promise<void> {
  const session = await service.session();
  if (session && await service.forSignIn(session).ownSignIn()) await trySignInKey(store, service, session, label);
}

/** Whether a PC has read of this sign-in: it let it in, or was waited for as long as it may take. Where it turns that away all the same, it has removed it. */
export async function isRead(store: Pick<AccountStore, "get">, signIn: string, serverId: string): Promise<boolean> {
  const kept = await store.get("unseen_retry");
  return kept?.signIn === signIn && kept.pcs.includes(serverId);
}
export async function setRead(store: Pick<AccountStore, "get" | "update">, signIn: string, serverId: string): Promise<void> {
  if (!await isRead(store, signIn, serverId)) await store.update("unseen_retry", (kept) => ({ signIn, pcs: [...kept?.signIn === signIn ? kept.pcs : [], serverId] }));
}

/** The sign-ins whose key the service refused in this page: refused once, not asked on every read. */
const refused = new Set<string>();

/** A registered key for opening this device's PC list. Null asks for a fresh sign-in, undefined means an older service. */
export async function pcListKey(store: AccountStore, service: AccountService, session: AccountSession, label: string, canRegister = true): Promise<SignInKey | null | undefined> {
  if (session.sign_in_id === undefined) return null;
  let key = await store.get("signin_key");
  if (key === undefined || key.account !== session.account || key.sign_in_id !== session.sign_in_id || key.no === null) {
    // A device-code page may reuse a registered key, but the service never registers one for a code.
    if (!canRegister) return null;
    const signIn = `${session.account} ${session.sign_in_id}`;
    if (refused.has(signIn)) return null;
    // only a refusal a sign-in again answers ends here; any other failure (a service that could not be reached or
    // answered 5xx or 429, a sign-in that ended meanwhile) throws, and the next read asks again
    try {
      // a service without device keys yet (G5): nothing to open by key, and signing in again would not change that
      key = (await signInKey(store, service, session, label)) ?? undefined;
      if (key === undefined) return undefined;
    } catch (error) {
      if (!(error instanceof AccountServiceError && SIGN_IN_AGAIN_CODES.includes(error.code))) throw error;
      refused.add(signIn);
      return null;
    }
  }
  return key;
}

/**
 * The key a sign-in registers with the account service (device table T34, P18, P21): one per sign-in, apart from the
 * account key, since the service takes a key once per account and never again after its sign-in ends. The key is kept,
 * marked unregistered, before the service is asked, so a lost answer or a second call registers that same key and
 * never a second one. Its number in the account's order only fills a block's signer_no and decides whether "Not me" is
 * offered.
 */
import { newKey, type AccountSession, type AccountStore, type SignInKey } from "./store.ts";
import { AccountServiceError, AccountServiceUnreachableError, sameSignIn, SignedOutError, type AccountService } from "./service.ts";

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

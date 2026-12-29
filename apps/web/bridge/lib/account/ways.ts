/** The ways to sign in to the account: another one is added on purpose, by whoever is signed in, through that provider's own page and never by a code, which somebody else could have typed. */
import { AccountService } from "../../../../../packages/account/service.ts";
import { type Fetch, sameSignIn, SignedOutError } from "../../../../../packages/account/service-wire.ts";
import { beginSignIn, redeemSignIn, type SignInReturn, takePendingSignIn } from "../../../../../packages/account/signin.ts";
import type { AccountProvider, AccountSession, AccountStore, LinkSignIn, PendingSignIn } from "../../../../../packages/account/store.ts";

export interface Link { readonly linkToken: string; readonly link: LinkSignIn; readonly generation: string }

/** The phone app signs in by its own sheet and is back at once. `service` is of `shown` alone. */
export async function addHere(service: AccountService, provider: AccountProvider, signIn: (link: Link) => Promise<AccountSession>): Promise<AccountSession> {
  const started = await service.startMethodLink(provider);
  return service.installMethodLink(started, await signIn(started));
}

/** The address that a browser leaves for. It comes back at the root of this one, which ends it (`addEnds`). `pc`: whose page that was. */
export async function addLeaves(service: AccountService, store: AccountStore, shown: AccountSession, provider: AccountProvider, redirectUri: string, pc: string | undefined): Promise<string> {
  const { linkToken, link, generation } = await service.startMethodLink(provider);
  const url = await beginSignIn(provider, { store, service: shown.service, redirectUri, linkToken, link, generation, ...pc && { pc } });
  try {
    await AccountService.checkGeneration(store, generation);
    const now = await store.get("session");
    if (now?.account !== shown.account || !sameSignIn(now, shown)) throw new SignedOutError();
  } catch (error) {
    await takePendingSignIn(store, new URL(url).searchParams.get("state") ?? "");
    throw error;
  }
  return url;
}

/** Only the sign-in that began it is given the way, and only while it is the one of this device. */
export const addEnds = (service: AccountService, store: AccountStore, pending: PendingSignIn, returned: SignInReturn, fetch?: Fetch): Promise<AccountSession> =>
  redeemSignIn(pending, returned, { store, linkService: service, ...fetch && { fetch } });

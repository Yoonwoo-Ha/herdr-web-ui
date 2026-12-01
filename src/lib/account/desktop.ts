/**
 * Signing in from the desktop app (app/electron/src/accountSignIn.ts): the app names the account
 * service and carries the provider's return from the system browser over its loopback server; the
 * page finishes the sign-in itself with the PKCE verifier it kept, as a browser tab does.
 */
import { AccountService } from "./service.ts";
import { beginSignIn, finishOwnSignIn, takePendingSignIn, type SignInPurpose } from "./signin.ts";
import { ACCOUNT_PROVIDERS } from "./store.ts";
import type { AccountProvider, AccountSession, AccountStore } from "./store.ts";

export interface DesktopAccountBridge {
  readonly service: string;
  readonly providers?: readonly string[];
  /** a loopback redirect for one sign-in */
  start(): Promise<string>;
  open(url: string): Promise<string>;
}

export function desktopAccount(): DesktopAccountBridge | null {
  const bridge = typeof window === "undefined" ? undefined : (window as Window & { ovisAccount?: Partial<DesktopAccountBridge> }).ovisAccount;
  return bridge && typeof bridge.service === "string" && typeof bridge.start === "function" && typeof bridge.open === "function"
    ? bridge as DesktopAccountBridge : null;
}

export function desktopProviders(bridge: DesktopAccountBridge): AccountProvider[] {
  const offered = ACCOUNT_PROVIDERS.filter((provider) => bridge.providers?.includes(provider));
  return offered.length > 0 ? offered : ["github"];
}

export interface DesktopMethodLink { readonly linkToken: string; readonly bearer: string; readonly generation?: string }

/** A sign-in whose `wanted` said no once its pending record was written: the provider's page was not opened. */
export class DesktopSignInNotWanted extends Error {
  constructor() { super("the sign-in was no longer wanted"); this.name = "DesktopSignInNotWanted"; }
}

/**
 * `intent`: a link adds the provider to the signed-in account (AccountService.addMethod), redeemed with its access
 * token; a purpose names why a sign-in again is asked for (signin.ts SignInPurpose).
 * `wanted`: asked once the pending record is written, right before the provider's page opens; no opens nothing.
 */
export async function desktopSignIn(provider: AccountProvider, bridge: DesktopAccountBridge, store: AccountStore, intent?: DesktopMethodLink | SignInPurpose, wanted?: () => boolean | Promise<boolean>): Promise<AccountSession> {
  const link = typeof intent === "object" ? intent : undefined;
  const generation = link?.generation ?? await AccountService.signInGeneration(store);
  const redirectUri = () => bridge.start();
  const url = await beginSignIn(provider, { store, service: bridge.service, redirectUri, generation, purpose: typeof intent === "string" ? intent : undefined, ...(link ? { linkToken: link.linkToken } : {}) });
  await AccountService.checkGeneration(store, generation);
  if (wanted !== undefined && !await wanted()) {
    await takePendingSignIn(store, new URL(url).searchParams.get("state") ?? "");
    throw new DesktopSignInNotWanted();
  }
  return finishOwnSignIn(url, await bridge.open(url), { store, ...(link ? { bearer: link.bearer } : {}) });
}

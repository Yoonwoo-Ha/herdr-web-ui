/**
 * Signing in from this PC's own window, in a browser on the PC itself: an app's own sign-in, as app.ovis.sh does,
 * instead of a code typed on the link page. The service sends the provider's return to
 * `http://127.0.0.1:<port>/callback` (RFC 8252 section 7.3, docs/account.md "Signing in"), which this PC serves as the
 * app's page and nothing more. That page hands the return to the window that started the sign-in, over a channel
 * of this origin alone; that window finishes it with the PKCE verifier it kept (signin.ts, finishOwnSignIn).
 *
 * Only when the PC says the window is its own (`own_window` in /api/health, dispatch.ts) and the page is on
 * exactly `http://127.0.0.1:` that port: a window reaching the PC any other way, a `localhost` spelling included,
 * signs in through the link page.
 */
import type { BridgeHealth } from "../../../../packages/protocol/machines.ts";
import { reserveTab } from "../externalLink.ts";
import { AccountService } from "../../../../packages/account/service.ts";
import { beginSignIn, finishOwnSignIn, type SignInPurpose } from "../../../../packages/account/signin.ts";
import type { AccountProvider, AccountSession, AccountStore } from "../../../../packages/account/store.ts";

export const CALLBACK_PATH = "/callback";
const CHANNEL = "ovis-account-sign-in";

type Message = { readonly kind: "return"; readonly params: string } | { readonly kind: "taken"; readonly state: string };

/** The loopback redirect this page signs in through, or null where it must use the link page. */
export function ownWindowRedirect(health: Pick<BridgeHealth, "own_window">, page: { readonly protocol: string; readonly hostname: string; readonly port: string }): string | null {
  const port = health.own_window?.port;
  if (port === undefined || page.protocol !== "http:" || page.hostname !== "127.0.0.1" || page.port !== String(port)) return null;
  return `http://127.0.0.1:${port}${CALLBACK_PATH}`;
}

function stateOf(params: string): string | null {
  return new URLSearchParams(params.replace(/^\?/, "")).get("state");
}

/**
 * One sign-in's way through the provider's pages from this window, and its return. `tab`: the tab reserved in the press
 * (externalLink.ts, reserveTab); null when the browser blocked it, and `blocked` is then told the address to offer as a
 * link. `signal` ends the wait.
 */
function openSignIn(url: string, tab: Window | null, signal: AbortSignal, blocked: (url: string) => void): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const state = new URL(url).searchParams.get("state");
    if (state === null) { reject(new Error("A sign-in address without its state")); return; }
    const channel = new BroadcastChannel(CHANNEL);
    const end = (): void => { channel.close(); signal.removeEventListener("abort", aborted); };
    const aborted = (): void => { end(); tab?.close(); reject(signal.reason); };
    if (signal.aborted) { aborted(); return; }
    signal.addEventListener("abort", aborted, { once: true });
    channel.onmessage = (event: MessageEvent<Message>) => {
      const message = event.data;
      if (message?.kind !== "return" || stateOf(message.params) !== state) return;
      channel.postMessage({ kind: "taken", state } satisfies Message);
      end();
      resolve(message.params);
    };
    if (tab !== null) tab.location.href = url;
    else blocked(url);
  });
}

/**
 * Signs in with `provider` from this PC's own window. Call it in the press itself: the provider's tab is opened
 * before anything is awaited, so no popup blocker takes it; a blocked one is offered through `blocked` as a link.
 */
type OwnWindowOptions = {
  readonly service: string;
  readonly redirect: string;
  readonly store: AccountStore;
  readonly signal: AbortSignal;
  readonly blocked: (url: string) => void;
  /** reserved in the press before, where something is waited for first */
  readonly tab?: Window | null;
  /** why a sign-in again is asked for (signin.ts SignInPurpose) */
  readonly purpose?: SignInPurpose | undefined;
};

export async function ownWindowSignIn(provider: AccountProvider, { service, redirect, store, signal, blocked, purpose, tab = reserveTab() }: OwnWindowOptions): Promise<AccountSession> {
  const generation = await AccountService.signInGeneration(store);
  const url = await beginSignIn(provider, { store, service, redirectUri: async () => redirect, generation, purpose });
  await AccountService.checkGeneration(store, generation);
  return finishOwnSignIn(url, await openSignIn(url, tab, signal, blocked), { store });
}

/** Whether a callback page's address carried a sign-in's return at all (a reloaded one no longer does). */
export const carriesReturn = (params: string): boolean => stateOf(params) !== null;

/** The callback page's return, read once, with the code taken out of its address at once. */
export function takeReturn(location: Pick<Location, "search">, history: Pick<History, "replaceState"> & Partial<Pick<History, "state">>): string {
  const params = location.search;
  history.replaceState(history.state ?? null, "", CALLBACK_PATH);
  return params;
}

/**
 * Hands a return to the window that started its sign-in. `onTaken` hears that a window of this origin took it;
 * nothing is heard when that window is gone.
 */
export function handOverReturn(params: string, onTaken: () => void): () => void {
  const state = stateOf(params);
  if (state === null) return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<Message>) => {
    if (event.data?.kind === "taken" && event.data.state === state) { channel.close(); onTaken(); }
  };
  channel.postMessage({ kind: "return", params } satisfies Message);
  return () => channel.close();
}

import { accountNow, indexedAccountService } from "../../../packages/account/service.ts";
import { AccountServiceError, accountProvidersOf, AccountServiceUnreachableError, listingChanged, type OfferedProviders, offeredProviders, pcAccountServiceOf, shellAccountServiceOf, SignedOutError } from "../../../packages/account/service-wire.ts";
import { startDeviceSignIn, startLinkPageSignIn } from "../../../packages/account/deviceSignIn.ts";
import { ACCOUNT_SESSION_EVENT, ACCOUNT_PROVIDERS, type AccountProvider, type AccountSession, type AccountStore, indexedAccountStore, type PendingPairing, watchAccountWrites } from "../../../packages/account/store.ts";
import { beginSignIn, SignInError } from "../../../packages/account/signin.ts";
import { ACCOUNT_OS_NAMES, accountLabel } from "../../../packages/protocol/account-asker.ts";
import type { Account, AccountRefusal, SignedIn, SignInEnd } from "../client/way.ts";
import { signInFor } from "./lib/account/heldSignIn.ts";
import { addPc, blockAccountDevice, deleteAccount, followName, isSettled, readAnew, signsHere, soon, takeAdded } from "./lib/account/manage.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, accountSilentSince } from "./lib/account/myPcs.ts";
import { nativeSignIn, nativeSignInAvailable } from "./lib/account/native.ts";
import { appSignIn } from "./lib/account/byApp.ts";
import { ownWindowRedirect, ownWindowSignIn } from "./lib/account/ownWindow.ts";
import { addHere, addLeaves } from "./lib/account/ways.ts";
import { SIGN_IN_KEY_REGISTERED_EVENT, trySignInKey } from "./lib/account/signInKey.ts";
import { desktopApp } from "./desktop.ts";
import { reserveTab } from "./lib/externalLink.ts";
import { asOf } from "./joins.ts";
import { forgetLater } from "./lib/account/leftovers.ts";
import { inNativeApp } from "./lib/nativeApp.ts";
import { deviceOs, thisDeviceLabel } from "./lib/phone.ts";
import { nameTails, tailedName } from "./lib/pcNames.ts";
import { serverIdOfPath, shellMode } from "./lib/shellMode.ts";

/** So long the account's service may take to say by whom one signs in. */
const OFFERED_MS = 5_000;
const store = indexedAccountStore, patience = (): AbortSignal => AbortSignal.timeout(15_000);
const os = () => deviceOs(navigator.userAgent, navigator.maxTouchPoints);
/** Only what kind of fault it was: what a service says may have more in it. */
const warn = (what: string, error: unknown): void => { console.warn(`Ovis: ${what}`, error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : ""); };

class CameBackError extends Error {}
export function refusal(error: unknown): AccountRefusal {
  if (error instanceof CameBackError) return "came_back";
  if (error instanceof SignedOutError) return "signed_out";
  if (error instanceof AccountServiceUnreachableError) return "unreachable";
  if (error instanceof SignInError) return error.code === "in_use" || error.code === "denied" ? error.code : "failed";
  switch (error instanceof AccountServiceError ? error.code : "") {
    case "reauth_required": case "session_not_fresh": return "old_sign_in";
    case "own_sign_in_required": case "web_sign_in_required": return "other_sign_in";
    case "subscription_active": return "renews";
    case "older_device_removal_disabled": return "newer_device";
    case "method_settling": return "new_way_in";
    case "pc_add_cap": return "too_many";
    case "identity_in_use": return "in_use";
    case "identity_exists": return "has_it";
    case "last_identity": return "last_way";
    case "two_step_required": return "two_step";
    case "two_step_unknown": return "two_step_unknown";
    default: return "failed";
  }
}
/** Tells why it was not done, or null. */
async function tried(what: string, act: () => Promise<unknown>): Promise<AccountRefusal | null> {
  try { await act(); return null; } catch (error) { warn(what, error); return refusal(error); }
}
const changed = (): void => { window.dispatchEvent(new Event(ACCOUNT_PCS_CHANGED_EVENT)); };

/** A request to the PC that has served this page, from its own window. */
const ask = (path: string, body?: object): Promise<Response> => fetch(path, body ? { signal: patience(), method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify(body) } : { signal: patience(), cache: "no-store" });

/** Has `act` done with each PC that this device reaches by itself. */
type EachPc = (act: (fetch: (target: string, init?: RequestInit) => Promise<Response>) => Promise<void>) => Promise<void>;

/** All that is done from here is done for `session`, whoever signs in after it. */
async function signedIn(session: AccountSession, hosted: boolean, isOwnWindow: boolean, eachPc: EachPc, offered: readonly AccountProvider[]): Promise<SignedIn> {
  const service = indexedAccountService.forSignIn(session), own = service.ownSignIn(patience()).catch(() => false);
  /** Whether this sign-in may remove something: not one made with a code, nor one by a way that was only just added to the account, or of which the service says nothing. */
  const removes = async (): Promise<boolean> => { const [isOwn, ways] = await Promise.all([own, soon(service.identities(), OFFERED_MS).catch(() => null)]); return isOwn && isSettled(session.provider, ways, accountNow()); };
  return {
    provider: session.provider, account: session.account, as: asOf(session),
    devices: async () => {
      const [listed, key, may] = await Promise.all([service.registeredDevices(), store.get("signin_key"), removes()]);
      if (listed === null) return null;
      const signs = may && signsHere(key, session, listed.rows) ? key : null;
      return listed.rows.map((row) => ({
        id: row.key, name: row.label, no: row.no, os: row.os && ACCOUNT_OS_NAMES[row.os], lastUse: row.lastUse, current: row.current,
        ...signs && !row.current ? { remove: () => tried("the device was not removed", async () => {
          await blockAccountDevice(service, session.account, row, signs);
          // nobody waits for one that is off
          for (const told of [...hosted ? [] : [readAnew((target, init) => fetch(target, init))], eachPc(readAnew)]) told.catch((error: unknown) => { warn("a PC was not told of it", error); });
        }) } : {},
      }));
    },
    pcs: async () => {
      const named = async () => {
        const all = await service.listAllPcs(patience());
        return isOwnWindow ? followName(service, all, ask).catch((error: unknown) => { warn("the account was not told this PC's name", error); return all; }) : all;
      };
      const [pcs, isOwn, may] = await Promise.all([named(), own, removes()]), now = accountNow();
      const tails = nameTails(pcs.map(({ server_id: id, label }) => ({ key: id, name: accountLabel(label), serverId: id })));
      return pcs.map((pc) => {
        const { server_id: id, label, last_seen_at: seen, listing_id: listing } = pc, waits = pc.unconfirmed === true;
        // one that is on leaves the account on itself. One that nobody has added goes by its request alone, as another may have come since
        const mayGo = waits ? isOwn && typeof listing === "string" : may && accountSilentSince(seen ?? pc.added_at, now);
        return { id, name: tailedName(accountLabel(label) || id.slice(0, 8), tails.get(id)), seen: seen === null ? null : Date.parse(seen), waits,
          ...mayGo ? { remove: () => tried("the PC was not removed", async () => {
            try {
              // it may have come back, or come anew, since it was shown
              const now = waits ? pc : (await service.listAllPcs(patience())).find((one) => one.server_id === id);
              if (now && !waits && (now.listing_id !== listing || !accountSilentSince(now.last_seen_at ?? now.added_at, accountNow()))) throw new CameBackError();
              if (now) await service.deletePc(id, waits ? listing! : undefined);
            } catch (error) { if (!listingChanged(error)) throw error; } finally { changed(); }
          }) } : {} };
      });
    },
    signOut: async () => {
      let isOut = false;
      // this device is out at once; that the service ends the sign-in too may fail, and it runs out by itself
      try { await service.signOut(() => { isOut = true; }); } catch (error) { if (!isOut) throw error; warn("the service did not hear of the sign-out", error); }
    },
    ways: async () => {
      const [list, isOwn] = await Promise.all([soon(service.identities(), OFFERED_MS), own]), now = accountNow();
      const until = list.identities.find((one) => one.provider === session.provider)?.deniable_until, left = until === undefined ? 0 : Date.parse(until) - now, settles = left > 0 ? Date.now() + left : null;
      if (list.identities.length === 0) return null;
      const mayChange = isOwn && settles === null, has = (provider: AccountProvider): boolean => list.identities.some((one) => one.provider === provider);
      const add = (provider: AccountProvider) => async () => {
        try {
          const desktop = desktopApp();
          if (desktop || inNativeApp()) {
            const made = await addHere(service, provider, (link) => desktop ? appSignIn(provider, { by: desktop.signIn, store, service: session.service, link }) : nativeSignIn(provider, { store, service: session.service, link }));
            trySignInKey(store, indexedAccountService, made, thisDeviceLabel()).catch((error: unknown) => { warn("this device's key was not registered", error); });
            return "done" as const;
          }
          location.assign(await addLeaves(service, store, session, provider, `${location.origin}/`, serverIdOfPath(location.pathname) ?? undefined));
          return "leaves" as const;
        } catch (error) {
          // somebody closed the question of the app itself
          if ((error as { code?: unknown } | null)?.code === "cancelled") return null;
          warn("the way to sign in was not added", error);
          return refusal(error);
        }
      };
      return {
        ways: list.identities.map(({ provider }) => ({ provider, ...mayChange && list.identities.length > 1 && provider !== session.provider && { remove: () => tried("the way to sign in was not removed", () => service.removeIdentity(provider)) } })),
        adds: !hosted ? null : mayChange ? offered.filter((provider) => !has(provider)).map((provider) => ({ provider, add: add(provider) })) : [],
        settles,
        changes: list.history.map(({ kind, provider, at, how, device_no: device }) => ({ kind, provider, at: Date.parse(at), how, device })),
      };
    },
    ends: async () => {
      // where the service says nothing of it, it says no itself as it is asked
      const [isOwn, ways] = await Promise.all([service.ownSignIn(AbortSignal.timeout(OFFERED_MS)).catch(() => true), soon(service.identities(), OFFERED_MS).catch(() => null)]);
      if (!isOwn) return "elsewhere";
      if (ways && !isSettled(session.provider, ways, accountNow())) return "later";
      return {
        signOutEverywhere: () => tried("not every device was signed out", () => service.signOutEverywhere()),
        deleteAccount: () => tried("the account was not deleted", async () => { await deleteAccount(service, store, session, forgetLater); changed(); }),
      };
    },
    ...!isOwnWindow ? {} : { addThisPc: async () => {
      try {
        const added = await addPc(service, store, session, os(), ask);
        changed();
        return typeof added === "string" ? added : { taken: () => takeAdded(service, store, session, added, ask) };
      } catch (error) { warn("this PC was not added", error); return refusal(error); }
    } },
  };
}

const answers = async (service: string, signal: AbortSignal): Promise<boolean> => fetch(new URL("/v1/providers", service), { cache: "no-store", signal: AbortSignal.any([signal, patience()]) }).then(({ status }) => status < 500, () => { signal.throwIfAborted(); return false; });

function ended(error: unknown, signal: AbortSignal): SignInEnd {
  // or in the question of the app itself, which says so by its code
  if (signal.aborted || (error as { code?: unknown } | null)?.code === "cancelled") return "cancelled";
  warn("the sign-in did not finish", error);
  if (error instanceof SignInError) return error.code === "denied" || error.code === "expired" ? error.code : "failed";
  return error instanceof TypeError || (error instanceof AccountServiceError && error.status >= 500) ? "unreachable" : "failed";
}

/** The account as this page may use it: null where it cannot sign in, as a page that a PC hands out without https. */
export async function account(eachPc: EachPc = async () => {}, pairing: () => PendingPairing | undefined = () => undefined): Promise<Account | null> {
  const hosted = shellMode() === "relay", app = hosted && inNativeApp() && nativeSignInAvailable(), desktop = desktopApp();
  const service = hosted ? shellAccountServiceOf(document, location.origin, inNativeApp()) : inNativeApp() ? null : pcAccountServiceOf(document, isSecureContext);
  if (service === null) return null;
  /** Whether this is the PC's own window, which alone brings that PC into the account, and where the service may then send a browser back to. */
  const health = hosted ? {} : await ask("/api/health?scope=bridge").then((answer) => answer.json() as Promise<{ own_window?: { port: number } }>).catch(() => ({})), redirect = hosted ? null : ownWindowRedirect(health, location);
  // a service that does not answer keeps nobody from what is known here, nor from signing out
  const offered = await soon(offeredProviders(service, accountProvidersOf(document)), OFFERED_MS).catch((): OfferedProviders => ({ providers: accountProvidersOf(document), listed: null, device: ["github"], page: [] })), byCode = !hosted && redirect === null && !desktop;
  return {
    ways: !byCode ? offered.providers : offered.page.length > 0 ? ["ovis"] : offered.device,
    who: async () => { const session = await indexedAccountService.session(); return session ? signedIn(session, hosted, "own_window" in health, eachPc, offered.providers) : null; },
    follow: (heard) => {
      const stop = watchAccountWrites();
      for (const event of [ACCOUNT_SESSION_EVENT, SIGN_IN_KEY_REGISTERED_EVENT]) addEventListener(event, heard);
      return () => { stop(); for (const event of [ACCOUNT_SESSION_EVENT, SIGN_IN_KEY_REGISTERED_EVENT]) removeEventListener(event, heard); };
    },
    signIn: async (way, signal, shows) => {
      const provider = ACCOUNT_PROVIDERS.find((one) => one === way) as AccountProvider | undefined;
      // in the press itself: a browser opens no tab later
      const tab = hosted || byCode || desktop || provider === undefined ? null : reserveTab();
      try {
        // whoever is signed in is renewed, and nobody else takes their place
        const from = await store.get("session");
        const keeps = async (run: (held: AccountStore) => Promise<AccountSession>): Promise<AccountSession | SignInEnd> => { const made = await signInFor(store, from, run, signal); return made === "other" ? "other" : made ?? (signal.aborted ? "cancelled" : "failed"); };
        if (byCode) {
          const made = await keeps(async (held) => {
            const options = { service, store: held, requester: { label: thisDeviceLabel(), os: os() }, emailLink: offered.emailLink === true };
            const begun = provider === undefined ? await startLinkPageSignIn(options, "github") : await startDeviceSignIn({ ...options, provider: provider === "google" ? "google" : "github" });
            signal.throwIfAborted();
            // the code is typed there, and stands in no address
            shows({ page: begun.verificationUri, code: begun.userCode });
            return begun.finish(signal);
          });
          return typeof made === "string" ? made : "done";
        }
        if (provider === undefined) return "failed";
        // where the service is away, its page would be all that somebody sees
        if (hosted && !await answers(service, signal)) return "unreachable";
        if (hosted && !app && !desktop) {
          // it comes back at the root of this address, which leads here again (first.ts), also to a link that waits for it
          const waits = pairing();
          const url = await beginSignIn(provider, { store, service, redirectUri: `${location.origin}/`, ...waits ? { pairing: waits } : { pc: serverIdOfPath(location.pathname) ?? "" } });
          signal.throwIfAborted();
          location.assign(url);
          return "leaves";
        }
        const made = await keeps((held) => desktop ? appSignIn(provider, { by: desktop.signIn, store: held, service, signal }) : app ? nativeSignIn(provider, { store: held, service, wanted: () => !signal.aborted })
          : ownWindowSignIn(provider, { service, store: held, redirect: redirect!, signal, tab, blocked: (page) => shows({ page, code: null }) }));
        if (typeof made === "string") return made;
        // it is done, and nothing is left to be called off: `follow` hears of the key
        trySignInKey(store, indexedAccountService, made, thisDeviceLabel()).catch((error: unknown) => { warn("this device's key was not registered", error); });
        return "done";
      } catch (error) { return ended(error, signal); }
    },
  };
}

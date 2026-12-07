import { ACCOUNT_FEATURE } from "../../../shared/relay-mux.ts";
import { importPublicKey } from "../../../shared/relay-e2ee.ts";
import { newRecordId } from "../../../shared/account-records.ts";
import type { RelayOffer } from "../../../shared/relay-offer.ts";
import { dropKnownPcs, keepKnownPcs, knownPcs } from "../account/knownPcs.ts";
import { myPcs } from "../account/myPcs.ts";
import { trySignInKey } from "../account/signInKey.ts";
import { desktopAccount, desktopSignIn, DesktopSignInNotWanted } from "../account/desktop.ts";
import { accountNow, AccountService, AccountServiceError, AccountServiceUnreachableError, accountProvidersOf, indexedAccountService, offeredProviders, sameSignIn, shellAccountServiceOf, SignedOutError } from "../account/service.ts";
import type { DirectoryPc } from "../account/service.ts";
import { indexedAccountStore } from "../account/store.ts";
import { beginSignIn, redeemSignIn, SignInError, takePendingSignIn, type SignInPurpose } from "../account/signin.ts";
import type { SignInReturn } from "../account/signin.ts";
import type { AccountKey, AccountProvider, AccountSession, PendingPairing, SignInKey } from "../account/store.ts";
import { AccountPcError, enrollOnPc, keepRemovals, PEER_STATUS_MS, linkThisDevice, needsLink, pcAccountStatus, planEnroll, sendQueuedAdds, takeIntroduction } from "../account/join.ts";
import { deleteAccount as deleteAccountOf, holdingSessionStore, installSignInAgain } from "../account/deleteAccount.ts";
import type { LeaveOutcome, Shown } from "../account/hostedSignIn.ts";
import { leaveAccount } from "../account/leave.ts";
import { watchAccountDoorbell } from "../account/doorbell.ts";
import { serverIdOfPath, serverScopePath } from "../shellMode.ts";
import { nativeSignIn, nativeSignInAvailable, SignInNotWanted } from "../account/native.ts";
import { deviceOs, thisDeviceLabel } from "../phone.ts";
import { currentLocale, t } from "../i18n.ts";
import { availableFrom } from "../account/methodSettling.ts";
import { DEVICES_CHANGED_EVENT } from "../useRelay.ts";
import { indexedDeviceStore, type SavedDevice, type EnrollmentState, type RelayDevice, type RelayDeviceStore } from "./device.ts";
import { offerOf } from "./shellState.ts";
import type { AccountView, EnrollmentCompletion } from "./shellState.ts";
import { AdmissionRefusedError, firstLinkRefusal, refusalOf } from "./firstLink.ts";
import type { RelayShellMount } from "./shell.tsx";
import { openRelayTransport, type RelayTransport } from "./transport.ts";
import { sendAgainWhenBack } from "./networkRetry.ts";
import { accountMethods } from "./accountMethods.ts";

const DIRECTORY_REFRESH_MS = 60_000;
/** How long a pairing waits for the account service to answer its admission: one that never answers must not hold it. */
export const ADMISSION_WAIT_MS = 8_000;
/** A row's links in all, the first included, and the longest wait between two after a 503. */
const LINK_SENDS = 5;
export const LINK_RETRY_MAX_MS = 15_000;
/** Bounded registration retries on later directory refreshes when fresh in-place sign-in hit a transient key-storage failure. */
const FRESH_REGISTRATION_MAX_RETRIES = 3;
/** How long freshSignIn waits at most for optional device-key registration before letting authorized PC removal proceed. */
export const FRESH_KEY_WAIT_MS = 2_000;
/**
 * `consent`: whose account the pairing was confirmed for. `signal`: the pairing in front of the person was cancelled.
 * From then on the enrollment sends nothing more to the PC or the account service and writes nothing: every step
 * checks it as it checks the pairing it belongs to.
 */
interface EnrollOptions { readonly consent?: PairingConsent; readonly settled?: () => void; readonly signal?: AbortSignal }
/** Waits `ms`, or less when `signal` aborts, which it then throws. */
const wait = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  signal?.throwIfAborted();
  const stop = (): void => { clearTimeout(timer); reject(signal?.reason); };
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  signal?.addEventListener("abort", stop, { once: true });
});
/** A sign-in again, made to delete an account or sign every device out, landed in another account: nothing is done. */
class AnotherAccountError extends Error {
  constructor() { super("The sign-in is for another account"); this.name = "AnotherAccountError"; }
}
/**
 * The sign-in a pairing's confirm was drawn for is no longer the one stored (another tab signed out, or in as someone
 * else): the pairing is not made, and the person is asked again.
 */
export class ConsentChangedError extends Error {
  constructor() { super("The sign-in changed since the pairing was confirmed"); this.name = "ConsentChangedError"; }
}
/**
 * Whose account a pairing may touch: a sign-in, when its confirm named that account; `null`, when the confirm said the
 * device gets a key of its own; `undefined` for an open that no confirm of this page preceded (a saved PC, the Add-a-PC
 * sheet), which acts as whoever is signed in.
 */
export type PairingConsent = AccountSession | null | undefined;
function signInFailure(error: unknown): string {
  const code = error instanceof SignInError ? error.code : error;
  if (code === "denied") return t("The sign-in was cancelled.");
  if (code === "email_unavailable") return t("Could not check your email. Try again.");
  return t("The sign-in did not finish. Try again.");
}
/** A `403 method_settling`'s refusal, said as when it is available; null for any other error. */
function settlingFailure(error: unknown): string | null {
  return error instanceof AccountServiceError && error.code === "method_settling" && error.until !== null ? availableFrom(t, currentLocale(), error.until) : null;
}


export function createAccountController(mount: RelayShellMount, view: {
  readonly active: () => boolean; readonly changed: () => Promise<void>; readonly outdated: () => ReadonlySet<string>;
}) {
  const store = mount.store ?? indexedDeviceStore;
  const accountStore = mount.accountStore ?? indexedAccountStore;
  // the desktop app's own window signs in through the app (desktop.ts), on a PC's page of its server as on its own page
  const bridge = desktopAccount();
  // a sign-in again in place: the phone app's sheet, or the desktop app's system browser; elsewhere the page leaves for it
  const signsInInPlace = (): boolean => nativeSignInAvailable() || bridge !== null;
  const accountService = mount.accountService === undefined ? bridge?.service ?? shellAccountServiceOf(document, window.location.origin, nativeSignInAvailable()) : mount.accountService;
  const providers = mount.accountProviders ?? accountProvidersOf(document);
  const account = mount.accountStore === undefined && mount.accountFetch === undefined ? indexedAccountService
    : new AccountService({ store: accountStore, ...(mount.accountFetch ? { fetch: mount.accountFetch } : {}) });
  const label = mount.label ?? thisDeviceLabel();
  const open = mount.open ?? openRelayTransport;
  // the account's doorbell on this phone, from the shell's own pages (account/doorbell.ts); a tapped ring opens its PC
  // here, and from the moment one is being answered the page opens nothing by itself (`ringing`, shell.tsx's launch)
  let ringing = false;
  let stopDoorbell: (() => void) | undefined;
  if (accountService !== null) {
    const navigate = mount.navigate ?? ((path: string) => window.location.assign(path));
    stopDoorbell = watchAccountDoorbell({ service: account, devices: () => store.list(), here: () => serverIdOfPath(window.location.pathname), open: (serverId) => navigate(serverScopePath(serverId)), ringing: () => { ringing = true; } });
  }
  const forgotten = new Map<string, number>();
  const running = new Map<Promise<unknown>, string>();
  // the cancels of the enrollments running now, by PC: a Forget or a leave also ends what each has out (a request to
  // the account service, a token refresh it waits on, a wait before sending again)
  const stops = new Map<string, Set<AbortController>>();
  const cancelEnrollment = (id: string): void => {
    deviceGeneration += 1;
    forgotten.set(id, (forgotten.get(id) ?? 0) + 1);
    for (const stop of stops.get(id) ?? []) stop.abort(new DOMException("The pairing was forgotten or replaced", "AbortError"));
  };
  // the account key a pairing's admission named, by PC: a link that would name another (a leave in another tab replaced
  // the stored key meanwhile) posts that key first, once
  const vouched = new Map<string, string>();
  let accountView: AccountView | null = accountService === null ? null : { kind: "signed-out", error: null };
  let directory: readonly DirectoryPc[] = [];
  /** `at`: when the account last answered; the rows of a failed read are aged to then, never past what it confirmed */
  let listedFor: { readonly epoch: number; readonly projection: { readonly accountKey: string; readonly account: string; readonly registered: boolean }; readonly at: number; readonly openKey: SignInKey | null } | undefined;
  let shownFor: AccountSession | undefined;
  let generation = 0;
  /** Bumped on local pairing changes (Forget / redraw) so an overlapping refresh re-reads pairings instead of publishing stale `paired: true`. */
  let deviceGeneration = 0;
  let pendingFreshRegistration: { readonly session: AccountSession; attempts: number } | null = null;
  /** Single in-flight sign-in key registration, coalesced per sign-in and bounded by an abortable deadline. */
  let registering: { readonly session: AccountSession; readonly abort: AbortController; readonly run: Promise<SignInKey | null> } | null = null;
  const cancelRegistration = (): void => {
    if (registering !== null) {
      registering.abort.abort(new DOMException("Sign-in registration cancelled", "AbortError"));
      registering = null;
    }
  };
  const latestDevices = async (stillLive: () => boolean): Promise<RelayDevice[] | null> => {
    let seen = deviceGeneration;
    let devices = await store.list();
    while (stillLive() && deviceGeneration !== seen) {
      seen = deviceGeneration;
      devices = await store.list();
    }
    return stillLive() ? devices : null;
  };
  let signingOutLocally: Promise<void> | undefined;
  let leaving = false;
  /**
   * The delete or the sign-out of every device pressed for (deleteAccount, signOutEverywhere), until it ends: a sign-out,
   * a sign-in or a leave ends it, and every step of it after a wait (the sign-in again, the second request, what is
   * drawn) goes on only while it is still this one.
   */
  let deletion: object | undefined;
  let reading: { readonly epoch: number; readonly read: Promise<void> } | undefined;
  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  const changed = async (): Promise<void> => { await view.changed(); armRefresh(); };
  const refresh = async (initial = false, forced = false, registrationJustTried?: AccountSession | "skip"): Promise<void> => {
    if (reading?.epoch === generation || leaving || (deletion !== undefined && !initial && !forced) || accountService === null || (!initial && !forced && (!view.active() || accountView?.kind !== "signed-in"))) return;
    const epoch = generation;
    let current = accountView;
    const live = (): boolean => epoch === generation;
    let replaced = false;
    // another sign-in took this read's place: the rows kept from the earlier one are not its to draw, not even
    // when its own read then fails, so it starts from its heading alone, drawn now, and is read again
    const replacedBy = async (next: AccountSession): Promise<void> => {
      if (pendingFreshRegistration !== null && !sameSignIn(pendingFreshRegistration.session, next)) pendingFreshRegistration = null;
      if (registering !== null && !sameSignIn(registering.session, next)) cancelRegistration();
      directory = [];
      listedFor = undefined;
      accountView = { kind: "signed-in", provider: next.provider, pcs: null, error: null };
      shownFor = undefined;
      replaced = true;
      await changed();
    };
    // the sign-in this read is for, once it is known: a read that fails lists the account's PCs it listed last (knownPcs)
    let readFor: AccountSession | undefined;
    const read = (async () => {
      try {
        const session = await account.session();
        if (!live()) return;
        if (session === undefined) { if (initial) { await changed(); return; } throw new SignedOutError(); }
        // the rows on screen are another sign-in's (another tab signed in since they were read): they go before this
        // read, a read of the front page's too, so its failure cannot draw them again under this one
        const another = shownFor !== undefined && !sameSignIn(shownFor, session);
        if (another) { directory = []; listedFor = undefined; }
        // named before it is drawn: a confirm drawn from this view records whose account it speaks of
        if (initial || another) {
          accountView = { kind: "signed-in", provider: session.provider, pcs: null, error: null };
          if (another) current = accountView;
          shownFor = session;
          await changed();
          if (!live()) return;
        }
        shownFor = session;
        readFor = session;
        const listed = await account.forSignIn(session).listPcs();
        const kept = await accountStore.get("signin_key");
        // Never clear pendingFreshRegistration for another session here: an older refresh paused across freshSignIn
        // must not erase the new session's pending retry before checking `still = await account.session()` below.
        const matchesPending = pendingFreshRegistration !== null && sameSignIn(pendingFreshRegistration.session, session);
        const keptMatches = kept !== undefined && kept.account === session.account && kept.sign_in_id === session.sign_in_id;
        const canRegister = live() && registrationJustTried !== "skip" && (registrationJustTried === undefined || !sameSignIn(registrationJustTried, session));
        let openKey: SignInKey | null = null;
        if (keptMatches && kept.no !== null) {
          openKey = kept;
          if (matchesPending) pendingFreshRegistration = null;
        } else if (canRegister && (matchesPending || keptMatches)) {
          if (registering !== null && sameSignIn(registering.session, session)) {
            // A registration for this sign-in is already in flight (e.g. from freshSignIn): publish the fetched
            // directory now instead of starting a duplicate challenge or stalling behind it; applyRegisteredKey
            // will upgrade account-open eligibility if that attempt succeeds for this sign-in.
            openKey = null;
          } else {
            if (registering !== null && !sameSignIn(registering.session, session)) {
              // Confirm `session` is still current before cancelling another sign-in's in-flight registration.
              const active = await account.session();
              if (!live()) return;
              if (active === undefined) throw new SignedOutError();
              if (!sameSignIn(active, session)) { await replacedBy(active); return; }
            }
            let started: Promise<SignInKey | null> | null = null;
            if (matchesPending) {
              // Cap retries for BOTH pre-pending and post-pending failures of a freshSignIn session.
              const retry = pendingFreshRegistration!;
              if (retry.attempts < FRESH_REGISTRATION_MAX_RETRIES) {
                retry.attempts += 1;
                started = startRegistration(session, retry).promise;
              }
            } else {
              started = startRegistration(session).promise;
            }
            if (started !== null) {
              let waitTimer: ReturnType<typeof setTimeout> | undefined;
              openKey = await Promise.race([
                started,
                new Promise<null>((resolve) => { waitTimer = setTimeout(() => resolve(null), FRESH_KEY_WAIT_MS); }),
              ]);
              clearTimeout(waitTimer);
            }
          }
        }
        let devGen = deviceGeneration;
        let devices = await store.list();
        const key = await accountStore.key();
        if (!live()) return;
        // the answer was on its way while another tab stored another sign-in, or none: it is not drawn
        let still = await account.session();
        if (!live()) return;
        if (still === undefined) throw new SignedOutError();
        if (!sameSignIn(still, session)) { await replacedBy(still); return; }
        // local pairings changed (e.g. Forget) while awaiting key/session/list: re-read before publishing
        while (live() && deviceGeneration !== devGen) {
          devGen = deviceGeneration;
          devices = await store.list();
          if (!live()) return;
          still = await account.session();
          if (!live()) return;
          if (still === undefined) throw new SignedOutError();
          if (!sameSignIn(still, session)) { await replacedBy(still); return; }
        }
        if (!live()) return;
        // Now verified that `session` is still the current stored session: any stale retry for an older session can go.
        if (pendingFreshRegistration !== null && !sameSignIn(pendingFreshRegistration.session, still)) pendingFreshRegistration = null;
        directory = listed;
        const at = accountNow();
        const projection = { accountKey: key.public_spki, account: session.account, registered: openKey !== null };
        listedFor = { epoch, projection, at, openKey };
        accountView = { kind: "signed-in", provider: session.provider, error: null, pcs: myPcs(listed, devices, { now: at, ...projection, outdated: view.outdated() }) };
        keepKnownPcs(session.account, accountView.pcs ?? []);
        sendQueuedAdds({ service: account, store: accountStore, account: session.account }).catch((error: unknown) => console.warn("Ovis: kept adds could not be sent", error instanceof Error ? error.name : error));
      } catch (error) {
        if (!live()) return;
        if (error instanceof SignedOutError) {
          let readOk = true;
          const next = await account.session().catch(() => { readOk = false; return undefined; });
          if (!live()) return;
          if (next !== undefined) { await replacedBy(next); return; }
          if (readOk) {
            pendingFreshRegistration = null;
            cancelRegistration();
            directory = [];
            dropKnownPcs();
            accountView = { kind: "signed-out", error: t("Your sign-in ended. Sign in again to see every PC of your account.") };
          } else {
            // Storage read failed while checking whether another session replaced this one: preserve any pending
            // fresh-sign-in retry and keep the signed-in view so the next refresh can recover once storage answers.
            console.warn("Ovis: could not confirm whether the sign-in ended because session storage could not be read");
            if (accountView?.kind === "signed-in") {
              accountView = { ...accountView, error: t("The account service could not be reached. The PCs this device is paired with still work.") };
            }
          }
        } else {
          console.warn("Ovis: the account's PCs could not be read", error instanceof Error ? error.name : error);
          let devGen = deviceGeneration;
          let devices = await store.list();
          // another tab may have stored another sign-in after the service's own check of this one: its heading, not these rows
          let now = readFor === undefined ? undefined : await account.session().catch(() => undefined);
          if (!live()) return;
          if (now !== undefined && readFor !== undefined && !sameSignIn(now, readFor)) { await replacedBy(now); return; }
          while (live() && deviceGeneration !== devGen) {
            devGen = deviceGeneration;
            devices = await store.list();
            now = readFor === undefined ? undefined : await account.session().catch(() => undefined);
            if (!live()) return;
            if (now !== undefined && readFor !== undefined && !sameSignIn(now, readFor)) { await replacedBy(now); return; }
          }
          if (!live()) return;
          const kept = current?.kind === "signed-in" && current.pcs !== null && listedFor?.epoch === epoch
            ? myPcs(directory, devices, { now: listedFor.at, ...listedFor.projection, outdated: view.outdated() })
            : current?.kind === "signed-in" && current.pcs !== null ? current.pcs : myPcs([], devices, { now: Date.now(), outdated: view.outdated() });
          const known = readFor === undefined ? [] : knownPcs(readFor.account);
          // what is kept now replaces what an earlier failed read had, even none (another tab's read may have emptied it)
          if (accountView?.kind === "signed-in") {
            const { known: _earlier, ...view } = accountView;
            accountView = { ...view, pcs: kept, ...(known.length > 0 ? { known } : {}), error: t("The account service could not be reached. The PCs this device is paired with still work.") };
          }
        }
      }
      if (live()) await changed();
    })().finally(() => { if (reading?.read === read) reading = undefined; });
    reading = { epoch, read };
    await read;
    // read whatever screen is up: a confirm drawn meanwhile waits for this sign-in's directory, and a Pair press that
    // found another sign-in reads that one's before anything is paired
    if (replaced) await refresh(initial, true, registrationJustTried === "skip" ? "skip" : undefined);
  };
  /** The rows drawn again from the directory last read and the PCs stored now, with nothing sent to the account service. */
  const redraw = async (): Promise<void> => {
    deviceGeneration += 1;
    const epoch = generation;
    const devices = await latestDevices(() => epoch === generation);
    if (devices === null) return;
    if (accountView?.kind === "signed-in" && accountView.pcs !== null && listedFor?.epoch === generation) {
      const now = accountNow();
      accountView = { ...accountView, pcs: myPcs(directory, devices, { now, ...listedFor.projection, outdated: view.outdated() }) };
    }
    await changed();
  };
  /**
   * The sign-in and its directory, read again now whatever screen is up: for a consent about to be acted on, which
   * no timer keeps fresh (the confirm is not the front page).
   */
  const reread = async (): Promise<void> => {
    while (reading !== undefined) await reading.read.catch(() => undefined);
    if (accountView?.kind !== "signing-in") await refresh(accountView?.kind !== "signed-in", true);
  };
  let asked: Promise<void> | undefined;
  const refreshNow = (): Promise<void> => {
    if (asked !== undefined) return asked;
    const out = reading;
    if (out?.epoch !== generation) return refresh();
    const queued = (async () => {
      await out.read.catch(() => {});
      asked = undefined;
      const next = reading;
      if (next?.epoch === generation) await next.read.catch(() => {});
      else await refresh();
    })();
    asked = queued;
    return queued;
  };
  const armRefresh = (): void => {
    const wanted = view.active() && accountView?.kind === "signed-in" && document.visibilityState === "visible";
    if (wanted && refreshTimer === undefined) refreshTimer = setInterval(() => { void refresh(); }, DIRECTORY_REFRESH_MS);
    else if (!wanted && refreshTimer !== undefined) { clearInterval(refreshTimer); refreshTimer = undefined; }
  };
  const seen = (): void => { if (document.visibilityState === "visible") void refresh(); armRefresh(); };
  document.addEventListener("visibilitychange", seen);
  /** Ends what this controller armed for itself: its refresh timer and its listener for the page coming back. */
  const dispose = (): void => {
    if (refreshTimer !== undefined) { clearInterval(refreshTimer); refreshTimer = undefined; }
    document.removeEventListener("visibilitychange", seen);
    cancelRegistration();
    stopDoorbell?.();
  };
  const invalidate = (): void => { deletion = undefined; pendingFreshRegistration = null; cancelRegistration(); generation++; directory = []; dropKnownPcs(); accountView = { kind: "signed-out", error: null }; armRefresh(); };
  /**
   * Signs out. `shown`: the account the person signed out of, as the page showed it (hostedSignIn.ts): where the
   * sign-in stored by the time it is read is another account's (another tab), nothing is ended, and the page reads what
   * is stored.
   */
  const signOut = (shown?: Shown): void => {
    // the sign-in the person ended, read before anything waits: one made meanwhile stays (service.ts, forSignIn)
    const ending = account.session();
    const local = Promise.withResolvers<void>();
    signingOutLocally = local.promise;
    const locallyEnded = (): void => {
      if (signingOutLocally === local.promise) signingOutLocally = undefined;
      local.resolve();
    };
    const another = ending.then((session) => shown !== undefined && session !== undefined && session.account !== shown.account, () => false);
    const epoch = generation + 1;
    invalidate();
    void changed();
    void Promise.all([ending, another]).then(async ([session, elsewhere]) => {
      // the sign-in is another than the one the person signed out of: nothing more is done
      if (elsewhere) {
        if (epoch === generation) await refresh(true);
        return;
      }
      if (session !== undefined) await account.forSignIn(session).signOut(locallyEnded).catch((error: unknown) => console.warn("Ovis: the account service did not confirm the sign-out", error instanceof Error ? error.name : error));
      locallyEnded();
    }).catch((error: unknown) => console.warn("Ovis: this device did not forget its account", error instanceof Error ? error.name : error)).finally(locallyEnded);
  };
  /** This device leaves the account; the outcome is the asking page's to show (hostedSignIn.ts, LeaveOutcome). */
  const leave = (shown?: Shown): Promise<LeaveOutcome> => {
    if (leaving) return Promise.resolve({ left: false, message: null });
    deletion = undefined;
    pendingFreshRegistration = null;
    leaving = true;
    const epoch = ++generation;
    // the sign-in the person leaves, read before anything waits: one made meanwhile is never touched (leave.ts)
    const from = account.session();
    // an enrollment of this tab stops here; one still linking, here or in another tab, is in the leave's snapshot (leave.ts)
    for (const serverId of running.values()) cancelEnrollment(serverId);
    let departing: string | undefined;
    /** The question was drawn for another account than the one stored now. */
    let changedSince = false;
    return from.then(async (session) => {
      if (session === undefined) throw new SignedOutError();
      // the question was drawn for another account than the one stored now (another tab): nothing is signed or left
      if (shown !== undefined && session.account !== shown.account) { changedSince = true; throw new Error("The sign-in changed since the question was drawn"); }
      departing = session.account;
      return leaveAccount({ service: account, accountStore, relayStore: store, session });
    }).then(async ({ unconfirmed }): Promise<LeaveOutcome> => {
      // a PC the account does not list kept this device: say so, rather than claim it is gone everywhere
      const names = new Map((await store.list()).map((device) => [device.server_id, device.name ?? device.server_id.slice(0, 8)]));
      const message = unconfirmed.length === 0 ? null
        : t("This device left the account. These PCs the account does not list still have it, so revoke it on them: {pcs}", { pcs: unconfirmed.map((id) => names.get(id) ?? id.slice(0, 8)).join(", ") });
      // the PCs kept for the account that left; another that signed in meanwhile keeps its own
      dropKnownPcs(departing);
      if (epoch === generation) { accountView = { kind: "signed-out", error: message }; await changed(); }
      return { left: true, message };
    }, async (error: unknown): Promise<LeaveOutcome> => {
      console.warn("Ovis: this device did not leave the account", error instanceof Error ? error.name : error);
      if (changedSince) {
        // the page reads the sign-in that took the place of the one the question was drawn for: once this leave no
        // longer holds `leaving`, which a refresh waits on
        leaving = false;
        if (epoch === generation) void refresh(true);
        return { left: false, message: t("Your sign-in changed while this was asked. Nothing was removed.") };
      }
      if (epoch === generation) await changed();
      return { left: false, message: t("This device could not leave the account. Try again.") };
    }).finally(() => { leaving = false; });
  };

  /**
   * The phone app's (or the desktop app's) sign-in again in place, for an action that wants a sign-in from the last ten minutes: with the method
   * `from` used, and stored in its place only while `from` is still the stored sign-in and `current()` holds, and only
   * for the same account. `refused`: the refusal that asked for it, thrown again once the action was called off.
   */
  const signInAgainInPlace = async (from: AccountSession, service: string, current: () => boolean, refused: unknown, purpose?: SignInPurpose): Promise<AccountSession> => {
    // a sign-in another tab stored since is not signed over: the view reads it instead
    const stored = await account.session();
    if (stored === undefined || !sameSignIn(stored, from)) throw new SignedOutError();
    // the sheet's sign-in is not stored by the sheet: only below, once the action is still on and its sign-in still the
    // one stored, so a sign-out or another sign-in while the sheet was open is neither undone nor acted on
    const again = nativeSignInAvailable() || bridge === null ? await nativeSignIn(from.provider, { store: holdingSessionStore(accountStore), service, purpose })
      : await desktopSignIn(from.provider, bridge, holdingSessionStore(accountStore), purpose);
    if (!current()) throw refused;
    if (again.account !== from.account) throw new AnotherAccountError();
    if (!await installSignInAgain(accountStore, from, again, current)) throw new SignedOutError();
    // a sign-out that landed as the store answered: it ends the sign-in just stored, and the action does not follow
    if (!current()) throw refused;
    return again;
  };
  /** Every sign-in of `session`'s account ends at the service, this device's too: the signed-out page says so. */
  const signedOutEverywhere = async (session: AccountSession): Promise<void> => {
    await account.forSignIn(session).signOutEverywhere();
    for (const serverId of running.values()) cancelEnrollment(serverId);
    invalidate();
    accountView = { kind: "signed-out", error: null, notice: t("Every device was signed out.") };
    await changed();
  };
  /**
   * Signs every browser and app out of the account (Manage account), this device included; its PCs stay. The service
   * wants a sign-in from the last ten minutes: the phone app signs in again in place and goes on, and a browser signs in
   * again by its redirect, whose return goes on (load) when it comes back for the same account. Answers why nothing was
   * signed out, or null. `pc`: the PC whose own page asked, which a browser's sign-in again returns to.
   */
  const signOutEverywhere = (pc?: string, asked?: Shown): Promise<string | null> => {
    if (deletion !== undefined || leaving) return Promise.resolve(null);
    const mine = {};
    deletion = mine;
    const epoch = ++generation;
    const current = (): boolean => deletion === mine && epoch === generation;
    // the sign-in the view on screen speaks of, not the one stored now (as deleteAccount)
    const from = accountView?.kind === "signed-in" ? shownFor : undefined;
    return (async (): Promise<string | null> => {
      if (from === undefined) throw new SignedOutError();
      // the question was drawn for another account than the one the page shows now
      if (asked !== undefined && asked.account !== from.account) throw new AnotherAccountError();
      try { await signedOutEverywhere(from); }
      catch (error) {
        if (!(error instanceof AccountServiceError && error.code === "reauth_required") || accountService === null || !current()) throw error;
        if (signsInInPlace()) {
          const fresh = await signInAgainInPlace(from, accountService, current, error);
          await signedOutEverywhere(fresh);
        }
        else signIn(from.provider, undefined, undefined, pc, from.account);
      }
      return null;
    })().catch(async (error: unknown): Promise<string | null> => {
      if (!current()) return null;
      console.warn("Ovis: every device was not signed out", error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
      if (error instanceof SignedOutError || error instanceof AnotherAccountError) await refresh(true);
      if (error instanceof SignedOutError) return null;
      if (error instanceof AnotherAccountError) return t("You signed in to another account. No device was signed out.");
      return settlingFailure(error) ?? t("Could not sign out every device. Try again.");
    }).finally(() => { if (deletion === mine) deletion = undefined; });
  };

  const deleteFailure = (error: unknown): string => {
    if (error instanceof AccountServiceError && error.code === "reauth_required") return t("To delete your account, sign out, sign in again, then delete it within ten minutes.");
    if (error instanceof AccountServiceError && error.code === "subscription_active") return t("Cancel your subscription first, then delete the account.");
    if (error instanceof AnotherAccountError) return t("You signed in to another account. Nothing was deleted.");
    return settlingFailure(error) ?? t("The account could not be deleted. Try again.");
  };
  /** PCR-1: a PC's removal wants the same fresh own sign-in: null when none was stored for `from`'s account. */
  const freshSignIn = accountService !== null && signsInInPlace()
    ? (from: AccountSession, _blocked: (link: string) => void, purpose?: SignInPurpose): Promise<AccountSession | null> => signInAgainInPlace(from, accountService, () => true, new SignedOutError(), purpose)
      .then(async (again) => {
        const reg = registerSignIn(again);
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([reg, new Promise<void>((resolve) => { timer = setTimeout(resolve, FRESH_KEY_WAIT_MS); })]);
        clearTimeout(timer);
        return again;
      })
      .catch((error: unknown) => error instanceof SignedOutError || error instanceof AnotherAccountError ? null : Promise.reject(error))
    : undefined;
  /**
   * The service wants a sign-in from the last ten minutes: the phone app signs in again in place, with
   * the method this sign-in used, and deletes only if that is the same account; a browser is told to sign in again.
   */
  const deleteAccount = (): Promise<void> => {
    if (deletion !== undefined || leaving) return Promise.resolve();
    const mine = {};
    deletion = mine;
    const epoch = ++generation;
    const current = (): boolean => deletion === mine && epoch === generation;
    // the sign-in the signed-in view on screen speaks of, not the one stored now: one another tab stored meanwhile is
    // never deleted (deleteAccount.ts), and the view then reads it
    const from = accountView?.kind === "signed-in" ? shownFor : undefined;
    if (accountView?.kind === "signed-in" && accountView.deleteError !== undefined) { const { deleteError: _earlier, ...rest } = accountView; accountView = rest; }
    return Promise.resolve(from).then(async (session) => {
      if (session === undefined) throw new SignedOutError();
      try { await deleteAccountOf({ service: account, accountStore, session }); }
      catch (error) {
        if (!(error instanceof AccountServiceError && error.code === "reauth_required") || accountService === null || !signsInInPlace() || !current()) throw error;
        await deleteAccountOf({ service: account, accountStore, session: await signInAgainInPlace(session, accountService, current, error) });
      }
    }).then(async () => {
      if (!current()) return;
      // a sign-in that took the deleted one's place while the delete was out stays (deleteAccount.ts): it is shown, saying
      // the account asked for went and that this is another one, so the delete never ends in silence
      if (await account.session().catch(() => undefined) !== undefined) {
        await refresh(true);
        if (current() && accountView?.kind === "signed-in") {
          accountView = { ...accountView, deleteError: t("The previous account was deleted. You're now signed in to another account.") };
          await changed();
        }
        return;
      }
      if (!current()) return;
      for (const serverId of running.values()) cancelEnrollment(serverId);
      pendingFreshRegistration = null;
      cancelRegistration();
      directory = [];
      dropKnownPcs();
      accountView = { kind: "signed-out", error: null, notice: t("Your account was deleted.") };
      armRefresh();
      await changed();
    }, async (error: unknown) => {
      if (!current()) return;
      console.warn("Ovis: the account was not deleted", error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
      if (error instanceof SignedOutError || error instanceof AnotherAccountError) await refresh(true);
      if (!current()) return;
      let sessionReadOk = true;
      const afterDeleteSession = error instanceof SignedOutError ? await account.session().catch(() => { sessionReadOk = false; return undefined; }) : undefined;
      if (error instanceof SignedOutError && sessionReadOk && afterDeleteSession === undefined) {
        // nothing is stored any more: the signed-out page. Whether the account went with it is not known here (a delete whose
        // answer was lost, then a refused sign-in, looks the same as a sign-in ended some other way), so the device keeps
        // its account key and records: a key kept too long costs nothing, a live account's key wiped costs its identity
        pendingFreshRegistration = null;
        cancelRegistration();
        directory = [];
        dropKnownPcs();
        accountView = { kind: "signed-out", error: t("Your sign-in ended. Sign in again to see every PC of your account.") };
        armRefresh();
        await changed();
        return;
      }
      // another tab's sign-in to another account took the place of the one asked about: nothing was deleted, and it says so
      const signedInElsewhere = error instanceof SignedOutError && accountView?.kind === "signed-in"
        && (await account.session().catch(() => undefined))?.account !== from?.account;
      if (accountView?.kind === "signed-in" && (signedInElsewhere || !(error instanceof SignedOutError))) {
        accountView = { ...accountView, deleteError: signedInElsewhere ? t("Not deleted: you're signed in to another account. Sign in to the account you want to delete.") : deleteFailure(error) };
      }
      await changed();
    }).finally(() => { if (deletion === mine) deletion = undefined; });
  };


  /** Upgrades the already-published directory view if a background sign-in key registration succeeds for the same sign-in. */
  const applyRegisteredKey = async (session: AccountSession, registered: SignInKey): Promise<void> => {
    while (reading?.epoch === generation) await reading.read.catch(() => undefined);
    const snapshot = listedFor;
    if (snapshot === undefined || snapshot.epoch !== generation || snapshot.openKey !== null || accountView?.kind !== "signed-in" || accountView.pcs === null) return;
    if (shownFor === undefined || !sameSignIn(shownFor, session)) return;
    let devGen = deviceGeneration;
    let devices = await store.list();
    if (listedFor !== snapshot || snapshot.epoch !== generation) return;
    let still = await account.session().catch(() => undefined);
    if (still === undefined || !sameSignIn(still, session) || listedFor !== snapshot || snapshot.epoch !== generation) return;
    while (listedFor === snapshot && snapshot.epoch === generation && deviceGeneration !== devGen) {
      devGen = deviceGeneration;
      devices = await store.list();
      if (listedFor !== snapshot || snapshot.epoch !== generation) return;
      still = await account.session().catch(() => undefined);
      if (still === undefined || !sameSignIn(still, session) || listedFor !== snapshot || snapshot.epoch !== generation) return;
    }
    if (listedFor !== snapshot || snapshot.epoch !== generation || accountView?.kind !== "signed-in" || accountView.pcs === null) return;
    if (shownFor === undefined || !sameSignIn(shownFor, session)) return;
    const projection = { ...snapshot.projection, registered: true };
    listedFor = { ...snapshot, projection, openKey: registered };
    accountView = { kind: "signed-in", provider: still.provider, error: accountView.error, pcs: myPcs(directory, devices, { now: snapshot.at, ...projection, outdated: view.outdated() }) };
    keepKnownPcs(still.account, accountView.pcs ?? []);
    await changed();
  };
  const startRegistration = (session: AccountSession, retry?: { readonly session: AccountSession; attempts: number }): { readonly promise: Promise<SignInKey | null>; readonly coalesced: boolean } => {
    if (registering !== null && sameSignIn(registering.session, session)) {
      return { promise: registering.run, coalesced: true };
    }
    if (registering !== null) cancelRegistration();
    const abort = new AbortController();
    const done = Promise.withResolvers<SignInKey | null>();
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const entry = { session, abort, run: done.promise };
    const settle = (value: SignInKey | null): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (registering === entry) registering = null;
      done.resolve(value);
    };
    const onAbort = (): void => settle(null);
    abort.signal.addEventListener("abort", onAbort, { once: true });
    registering = entry;
    timer = setTimeout(() => abort.abort(new DOMException("Sign-in registration timed out", "AbortError")), ADMISSION_WAIT_MS);
    void trySignInKey(accountStore, account, session, label, abort.signal).then(async (registered) => {
      // An expired or cancelled attempt must never publish a key or alter a newer registration's retry state.
      if (finished || abort.signal.aborted) return;
      if (registered !== null) {
        if (retry !== undefined && pendingFreshRegistration === retry) pendingFreshRegistration = null;
        else if (pendingFreshRegistration !== null && sameSignIn(pendingFreshRegistration.session, session)) pendingFreshRegistration = null;
        settle(registered);
        void applyRegisteredKey(session, registered).catch((error: unknown) => {
          console.warn("Ovis: could not apply registered sign-in key", error instanceof Error ? error.name : error);
        });
        return;
      }
      if (retry !== undefined && pendingFreshRegistration === retry) {
        // Only clear retry ownership if registration returned null without leaving a pending key (e.g. G5 server
        // without device keys or SignedOutError). Preserve it on abort/timeout, pending key (no: null), or storage error.
        let keepRetry = false;
        const kept = await accountStore.get("signin_key").catch(() => { keepRetry = true; return undefined; });
        if (!finished && !abort.signal.aborted && pendingFreshRegistration === retry && !keepRetry
          && !(kept !== undefined && kept.account === session.account && kept.sign_in_id === session.sign_in_id && kept.no === null)) {
          pendingFreshRegistration = null;
        }
      }
      settle(null);
    }, (error: unknown) => {
      if (!finished && !abort.signal.aborted) {
        console.warn("Ovis: the sign-in key could not be registered", error instanceof Error ? error.name : error);
      }
      settle(null);
    }).finally(() => {
      abort.signal.removeEventListener("abort", onAbort);
    });
    return { promise: done.promise, coalesced: false };
  };
  /**
   * Registers this sign-in's device key with a bounded, sign-in-owned retry record assigned BEFORE awaiting so
   * ordinary sign-ins (native, desktop, OAuth) and freshSignIn recover identically after a pre-storage timeout or error.
   */
  const registerSignIn = (session: AccountSession): Promise<SignInKey | null> => {
    const retry = session.sign_in_id !== undefined ? { session, attempts: 0 } : undefined;
    if (retry !== undefined) pendingFreshRegistration = retry;
    return startRegistration(session, retry).promise;
  };
  const openSignIn = mount.openSignIn ?? ((url: string) => window.location.assign(url));
  const methods = accountMethods(account, {
    store: accountStore, service: accountService, open: openSignIn, changed, refresh: reread, register: registerSignIn,
    ...(mount.accountFetch ? { fetch: mount.accountFetch } : {}),
  });
  /** `pairing`: a web sign-in leaves the page, so the pairing it is for waits in its pending record (load hands it back) */
  /** `wanted`: asked again right before the page leaves for the provider (after its pending record is written); false leaves the sign-in unstarted */
  /** `pc`: the PC whose own page this is: a web sign-in's return goes back to it (load's `toPc`) */
  /** `everywhere`: the account whose sign-out of every device waits on this web sign-in (signOutEverywhere) */
  type SignInContext = { readonly pairing?: PendingPairing | undefined; readonly wanted?: (() => boolean | Promise<boolean>) | undefined; readonly pc?: string | undefined; readonly purpose?: SignInPurpose | undefined };
  const startSignIn = (provider: AccountProvider, context: SignInContext, everywhere?: string): void => {
    if (accountService === null) return;
    if (accountView?.kind === "signing-in") return;
    const { pairing, wanted, pc } = context;
    deletion = undefined;
    const epoch = ++generation;
    accountView = { kind: "signing-in", provider };
    void changed();
    // in the phone app the system's sign-in sheet brings the return back to the page; elsewhere the page goes to the provider
    const unwanted = async (): Promise<void> => { accountView = { kind: "signed-out", error: null }; await changed(); };
    const native = (): Promise<void> => nativeSignIn(provider, { store: accountStore, service: accountService, purpose: context.purpose, ...(wanted ? { wanted } : {}),
      ...(mount.accountFetch ? { fetch: mount.accountFetch } : {}) })
      .then(async (session) => {
        if (pairing === undefined) await registerSignIn(session);
        await refresh(true, false, pairing === undefined ? session : undefined);
      }, (error: unknown) => error instanceof SignInNotWanted ? unwanted() : Promise.reject(error));
    // the desktop app's window: the system browser, through the app, as its own page signs in
    const desktop = (from: NonNullable<typeof bridge>): Promise<void> => desktopSignIn(provider, from, accountStore, context.purpose, wanted).then(async (session) => {
      if (pairing === undefined) await registerSignIn(session);
      await refresh(true, false, pairing === undefined ? session : undefined);
    }, (error: unknown) => error instanceof DesktopSignInNotWanted ? unwanted() : Promise.reject(error));
    const inPlace = (run: () => Promise<void>): Promise<void> => wanted === undefined ? run() : Promise.resolve(wanted()).then((go) => go ? run() : unwanted());
    // a press starts as before; a start that asks `wanted` waits on it before it starts, and again before the page (or
    // the app's sheet) leaves for the provider (the link entry, shell.tsx)
    const start = (): Promise<void> => nativeSignInAvailable() ? inPlace(native)
      : bridge !== null ? inPlace(() => desktop(bridge))
      : beginSignIn(provider, { store: accountStore, service: accountService, redirectUri: `${window.location.origin}/`, purpose: context.purpose,
        ...(pairing ? { pairing } : {}), ...(pc ? { pc } : {}), ...(everywhere ? { signOutEverywhere: everywhere } : {}) })
        .then(async (url) => wanted === undefined || await wanted() ? openSignIn(url) : unwanted());
    // The shell shows signed-out immediately.
    // A new sign-in waits for the local generation change, not for remote token revocation.
    const started = signingOutLocally === undefined ? start() : signingOutLocally.then(() => epoch === generation ? start() : undefined);
    started.catch(async (error: unknown) => {
      if (epoch !== generation) return;
      console.warn("Ovis: the sign-in did not start", error);
      accountView = { kind: "signed-out", error: signInFailure(error), provider };
      await changed();
    });
  };
  const signIn = (provider: AccountProvider, pairing?: PendingPairing, wanted?: () => boolean | Promise<boolean>, pc?: string, everywhere?: string): void => {
    startSignIn(provider, { pairing, wanted, pc }, everywhere);
  };
  const signInAgain = (provider: AccountProvider, pc?: string, purpose?: SignInPurpose): void => startSignIn(provider, { pc, purpose });
  /**
   * `carried`: told of the pairing the returned sign-in was started for, once it is taken, before the code is traded.
   * `ended`: told how that sign-in itself ended (`refused`: the reason shown; null once its code was traded), whatever
   * session another tab may have stored meanwhile, as soon as the code is traded and before the directory is read;
   * undefined when the return carried no pairing and no PC. `toPc`: told of the PC whose own page started the returned
   * sign-in, once it is taken, before the code is traded (as `carried`), except when signing in again to Add. A true
   * result means Add started another redirect, so the shell must not navigate to a PC or launch one on this page.
   */
  const load = async (returned: SignInReturn | null, carried?: (pairing: PendingPairing) => void, ended?: (outcome: { readonly refused: string | null; readonly provider: AccountProvider } | undefined) => void, toPc?: (serverId: string) => void): Promise<true | void> => {
    let outcome: { readonly refused: string | null; readonly provider: AccountProvider } | undefined;
    let registrationJustTried: AccountSession | undefined;
    if (returned !== null && accountService !== null) {
      const pending = await takePendingSignIn(accountStore, returned.state);
      if (pending?.link !== undefined) {
        if (pending.pc !== undefined) toPc?.(pending.pc);
        const result = await methods.finish({ ...pending, link: pending.link }, returned);
        if (pending.pairing !== undefined) carried?.(pending.pairing);
        ended?.(pending.pc === undefined && pending.pairing === undefined ? undefined : {
          provider: pending.provider, refused: result.error === null || pending.pairing !== undefined ? null : signInFailure(result.error),
        });
        await refresh(true, false, "skip");
        return;
      }
      accountView = { kind: "signing-in", ...(pending ? { provider: pending.provider } : {}) };
      if (pending?.pairing) carried?.(pending.pairing);
      else if (pending?.pc !== undefined && pending.resume_add === undefined) toPc?.(pending.pc);
      await changed();
      try {
        const session = await redeemSignIn(pending, returned, { store: accountStore, ...(mount.accountFetch ? { fetch: mount.accountFetch } : {}) });
        if (pending?.pairing) outcome = { refused: null, provider: pending.provider };
        // back from a sign-in again for Sign out every device
        else if (pending?.sign_out_everywhere === session.account && await signedOutEverywhere(session).then(() => true, (error: unknown) => {
          // still signed in, with a fresh sign-in now: pressing again in Manage account goes through
          console.warn("Ovis: every device was not signed out after the sign-in again", error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
          return false;
        })) {
          if (pending.pc !== undefined) outcome = { refused: null, provider: pending.provider };
        } else {
          registrationJustTried = session;
          await registerSignIn(session);
          if (pending?.resume_add?.account === session.account && await methods.addMethod(pending.resume_add.provider, session, pending.pc === undefined ? undefined : { pc: pending.pc })) {
            await refresh(true, false, session);
            return true;
          }
          if (pending?.pc !== undefined) outcome = { refused: null, provider: pending.provider };
        }
      } catch (error) {
        accountView = { kind: "signed-out", error: signInFailure(error), ...(pending ? { provider: pending.provider } : {}) };
        if (pending?.pairing || pending?.pc !== undefined) outcome = { refused: signInFailure(error), provider: pending!.provider };
        await changed();
      }
      if (pending?.resume_add !== undefined && pending.pc !== undefined) toPc?.(pending.pc);
      ended?.(outcome);
    }
    await refresh(true, false, registrationJustTried);
  };
  /**
   * `consent` null: the person confirmed a pairing with a key of this device's own, so no sign-in is read for it.
   * A sign-in: the confirm named its account, and a pairing under any other sign-in, or none, is refused.
   */
  const prepare = async (offer: RelayOffer, signal: AbortSignal, consent?: PairingConsent) => {
    const session = accountService !== null && consent !== null ? await account.session() : undefined;
    if (consent != null && (session === undefined || !sameSignIn(consent, session))) throw new ConsentChangedError();
    const key = session !== undefined ? await accountStore.key() : undefined;
    signal.throwIfAborted();
    vouched.delete(offer.server_id);
    // a code that carries the mark: its PC takes the device only once the account service holds its admission, so the
    // admission is posted, and answered, before the pairing; a failure stops here, where nothing has reached the PC and
    // the code keeps its uses. Nothing signs the mark, so it only chooses the screen: the person's own press of Add and
    // pair, on the confirm that named this PC and this account (`consent`), is what lists the PC in the account when it
    // does not list it yet, and nothing is listed without that press. The account service and the PC decide the rest.
    // Only a new PC's code carries the mark, so its admission asks to be taken quietly; the account service decides
    // whether it is
    if (offer.code !== undefined && offer.admission === 1) {
      if (session === undefined || key === undefined) throw new AdmissionRefusedError("sign-in");
      // whatever this device saved for the PC: a marked code's PAIR always makes a new row there, whose link the PC
      // checks with the account service. The post ends at its bound or at the person's Cancel, the request itself and
      // not only the wait for it (the wait for the account's lock included): a slow service rings nobody after the
      // person was told
      const directory = account.forSignIn(session);
      const bounded = (): AbortSignal => AbortSignal.any([signal, AbortSignal.timeout(ADMISSION_WAIT_MS)]);
      if (consent !== undefined) {
        try {
          if (!(await directory.listPcs(bounded())).some((pc) => pc.server_id === offer.server_id)) {
            const publicKey = Array.from(importPublicKey(offer.server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join("");
            await directory.putPc(offer.server_id, { label: (offer.name ?? offer.server_id.slice(0, 8)).slice(0, 48), public_key: publicKey, relay: offer.relay }, bounded(), undefined, { prove: true });
          }
        } catch (error) {
          if (error instanceof SignedOutError) throw new ConsentChangedError();
          signal.throwIfAborted();
          console.warn("Ovis: this PC could not be listed in the account before pairing", error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
          // refused for the sign-in itself (an old one with no key to prove, docs/account.md "In one press"): the failure
          // screen signs in again right there, and the same pairing goes on after it
          if (error instanceof AccountServiceError && error.code === "session_not_fresh") throw new AdmissionRefusedError("sign-in");
          throw new AdmissionRefusedError(error instanceof AccountServiceError && error.status === 429 ? "busy" : error instanceof AccountServiceError && error.status < 500 ? "refused" : "unanswered");
        }
      }
      try {
        await directory.postAdmission(offer.server_id, label.slice(0, 48), key.public_spki, deviceOs(navigator.userAgent, navigator.maxTouchPoints ?? 0), bounded(), { quiet: true });
      } catch (error) {
        // the sign-in the person said yes under is no longer the stored one: nothing more goes out, and the question is
        // asked again (shell.tsx)
        if (error instanceof SignedOutError) throw new ConsentChangedError();
        signal.throwIfAborted();
        console.warn("Ovis: the account service did not take the admission", error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
        if (!(error instanceof AccountServiceError)) throw new AdmissionRefusedError("unanswered");
        throw new AdmissionRefusedError(error.code === "session_not_fresh" ? "sign-in" : error.code === "unknown_pc" ? "unlisted" : error.status === 429 ? "busy" : error.status >= 500 ? "unanswered" : "refused");
      }
      // another tab signed out or in to another account while the post was out: no PAIR goes under the old one
      const now = await account.session();
      signal.throwIfAborted();
      if (now === undefined || !sameSignIn(now, session)) throw new ConsentChangedError();
      vouched.set(offer.server_id, key.public_spki);
    }
    signal.throwIfAborted();
    // `account`: the sign-in's the pairing is prepared under, which the confirm named when it named one
    const prepared: { accountKey?: AccountKey; account?: string } =
      key ? { accountKey: key, ...(session === undefined ? {} : { account: session.account }) } : {};
    return prepared;
  };
  const enroll = (opened: RelayTransport, serverId: string, fresh: boolean, options: EnrollOptions = {}): Promise<"local" | EnrollmentCompletion> => {
    let told = false;
    const settled = (): void => { if (told) return; told = true; options.settled?.(); };
    const stop = new AbortController();
    const mine = stops.get(serverId) ?? new Set<AbortController>();
    mine.add(stop);
    stops.set(serverId, mine);
    const signal = options.signal === undefined ? stop.signal : AbortSignal.any([options.signal, stop.signal]);
    const done = enrollOwned(opened, serverId, fresh, { ...options, settled, signal });
    void done.finally(() => { mine.delete(stop); if (mine.size === 0 && stops.get(serverId) === mine) stops.delete(serverId); }).catch(() => {});
    // a link the PC refused leaves the session to whoever says why (shell.tsx), rather than opening the app over it
    void done.then(settled, (error: unknown) => { if (refusalOf(error) === null) settled(); });
    running.set(done, serverId);
    void done.then(() => running.delete(done), () => running.delete(done));
    return done;
  };
  const enrollOwned = async (opened: RelayTransport, serverId: string, fresh: boolean, { consent, settled, signal }: EnrollOptions): Promise<"local" | EnrollmentCompletion> => {
    signal?.throwIfAborted();
    const epoch = forgotten.get(serverId);
    if (leaving || accountService === null || consent === null || !opened.server?.features?.includes(ACCOUNT_FEATURE)) return "local";
    const session = await account.session();
    if (session === undefined) return "local";
    // the pairing was confirmed for another sign-in's account: this one's gets nothing from it
    if (consent !== undefined && !sameSignIn(consent, session)) return "local";
    const saved = await store.get(serverId);
    if (saved === undefined || saved.device_id === null) return "local";
    let pairing = saved;
    const assertPairing = (current: RelayDevice | undefined): RelayDevice => {
      signal?.throwIfAborted();
      if (epoch !== forgotten.get(serverId) || current === undefined || current.device_id !== pairing.device_id || current.public_spki !== pairing.public_spki || current.server_public_key !== pairing.server_public_key) throw new DOMException("The pairing was forgotten or replaced", "AbortError");
      return current;
    };
    const owned = async (): Promise<void> => { assertPairing(await store.get(serverId)); };
    // the last checks before a request to the account service goes: its pairing, then the sign-in the enrollment began
    // with, whose token the request carries (a Forget meanwhile aborts `signal`, which the request checks last)
    const sending = async (): Promise<void> => {
      await owned();
      const now = await account.session();
      if (now === undefined || !sameSignIn(now, session)) throw new SignedOutError();
    };
    // the account service gave this enrollment no answer: a token refresh whose answer was lost may have spent the
    // stored refresh token, so nothing more of this enrollment reads from it (record)
    let unanswered = false;
    // Every enrollment writer, including linking and introductions, loses ownership on Forget.
    const enrollmentStore: RelayDeviceStore = {
      ...store,
      update: async (id, change) => {
        assertPairing(await store.get(serverId));
        return store.update(id, (current) => {
          // Introductions write another id, but still belong to the source enrollment's epoch.
          assertPairing(id === serverId ? current : pairing);
          if (id === serverId) { pairing = change(current); return pairing; }
          return change(current);
        }, id === serverId ? undefined : { serverId, assert: assertPairing });
      },
    };
    /**
     * Once the account service gave this enrollment no answer (`unanswered`), the rows are drawn again from what was read
     * before, and nothing goes to it: a token refresh whose answer was lost has spent the stored refresh token, and a read
     * now would send it again, which ends the sign-in.
     */
    const record = async (state: EnrollmentState): Promise<void> => {
      await enrollmentStore.update(serverId, (current) => ({ ...assertPairing(current), account_enrollment: { account: session.account, state } } satisfies SavedDevice));
      await (unanswered ? redraw() : refresh());
    };
    signal?.throwIfAborted();
    if (fresh) await record("pending");
    // a session that just paired has not proved its key to the PC, which then refuses a link and
    // keeps an introduction from it: the account's steps take a connection of their own, signed in
    let own: RelayTransport | null = null;
    let admitted: number | undefined;
    try {
      const key = await accountStore.key();
      const posted = vouched.get(serverId);
      vouched.delete(serverId);
      let device = await store.get(serverId);
      if (device === undefined || device.device_id === null) return "local";
      if (fresh) own = await open(offerOf(device), { store: enrollmentStore, label });
      const through = own ?? opened;
      const fetch = async (path: string, init?: RequestInit) => {
        assertPairing(await store.get(serverId));
        const response = await through.fetch(path, init);
        assertPairing(await store.get(serverId));
        return response;
      };
      const status = await pcAccountStatus(fetch);
      signal?.throwIfAborted();
      /**
       * The pairing stays this device's own, with nothing said of an account at its row. `refusedLink`: the PC refused
       * the link this attempt sent, so the key it kept as pending goes too: a later revoked sign-in never promotes it.
       */
      const keptOwn = async (refusedLink = false): Promise<"local"> => {
        await enrollmentStore.update(serverId, (current) => {
          const { account: _left, account_enrollment: _steps, ...own } = assertPairing(current) as SavedDevice;
          if (!refusedLink) return own;
          const { pending_key: _refused, ...kept } = own;
          return kept;
        });
        return "local";
      };
      // The account stopped listing this PC, and it waits for an add made at the PC itself. The pairing this device
      // kept still opens it, as a device of its own: no link goes out and nothing is listed. A new pairing sends its
      // link as ever, since only the PC knows whether a code it issued itself was used
      if (!fresh && status.account === null && status.pcAddRequired === true) return await keptOwn();
      const linking = needsLink(status, device, session.account);
      // a PC this link brings into the account, or one still waiting for the member that linked it (who may be gone),
      // gets this client's enrollment: the account's removals first, read from its other PCs
      signal?.throwIfAborted();
      if (linking && (status.account === null || status.enrolling === true)) await planEnroll(accountStore, serverId, session.account);
      let needsListingForNewKey = false;
      if (linking) {
        // the admission named another key than this link does: the key it names now is posted first, once. A post that
        // fails sends no link, which the PC would refuse and spend a use on
        if (posted !== undefined && posted !== key.public_spki) {
          signal?.throwIfAborted();
          try {
            await account.forSignIn(session).postAdmission(serverId, label.slice(0, 48), key.public_spki, deviceOs(navigator.userAgent, navigator.maxTouchPoints ?? 0), signal ? AbortSignal.any([signal, AbortSignal.timeout(ADMISSION_WAIT_MS)]) : AbortSignal.timeout(ADMISSION_WAIT_MS), { quiet: true });
          } catch (error) {
            signal?.throwIfAborted();
            console.warn("Ovis: the account service did not take the admission of the new key", error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
            throw new AdmissionRefusedError("new-key");
          }
        }
        // in one transaction with a leave's mark (leave.ts): a link recorded here is in that leave's snapshot, and
        // none goes out once a leave of this key has begun, in any tab, or for a sign-in that has ended
        const link = newRecordId();
        let recorded = false;
        await accountStore.updateMany(["session", "leaving", "linking"], (current) => {
          recorded = current.session !== undefined && sameSignIn(current.session, session) && !Object.values(current.leaving ?? {}).includes(key.public_spki);
          return recorded ? { ...current, linking: { ...current.linking, [link]: serverId } } : current;
        });
        if (!recorded) throw new DOMException("This device is leaving the account", "AbortError");
        // a PC that could not ask the account service in time keeps the row: the same link goes again after the wait it
        // named, on this session, and nothing is paired again
        const unlinked = device;
        // only a marked pairing, or a PC that named its wait, sends the link again: any other link is answered once, as before
        const marked = posted !== undefined;
        const sendLink = async (sent: number): Promise<RelayDevice> => {
          // the same sign-in, and no leave of this key begun meanwhile, or the link goes no more
          const current = await accountStore.get("session"), leaving = await accountStore.get("leaving");
          if (current === undefined || !sameSignIn(current, session) || Object.values(leaving ?? {}).includes(key.public_spki)) throw new DOMException("The sign-in changed while the link waited", "AbortError");
          try { return await linkThisDevice({ fetch, device: unlinked, key, account: session.account, store: enrollmentStore }); } catch (error) {
            if (!(error instanceof AccountPcError && error.code === "account_unavailable" && (marked || error.retryAfterMs !== null)) || sent >= LINK_SENDS) throw error;
            // fixed wait: the time the PC named before it asks the account service again (retry-after), bounded
            await wait(Math.min(error.retryAfterMs ?? 3_000, LINK_RETRY_MAX_MS), signal);
            return sendLink(sent + 1);
          }
        };
        let listAlone = false;
        try {
          // An unlisted PC cannot verify an account-only key until the directory PUT. Renew the local pairing
          // before replacing its key, so Forget during that renewal still cancels registration.
          if (status.account === null && unlinked.public_spki !== key.public_spki) {
            const pcs = await account.forSignIn(session).listPcs(signal, sendAgainWhenBack({ before: sending, signal }));
            needsListingForNewKey = !pcs.some(pc => pc.server_id === serverId);
            if (needsListingForNewKey) { await opened.renew(); await owned(); }
          }
          device = await sendLink(1);
        } catch (error) {
          // the PC lets its account's devices in by the account's signed list alone, and wrote nothing: the pairing made
          // at it is whole as it is, and the way into the account there is a member's Allow
          if (error instanceof AccountPcError && (error.code === "list_followed" || (!fresh && error.code === "replacement_needs_app"))) listAlone = true;
          // a marked pairing's link the PC turned away, ending its new row: the code ended, the account did not confirm
          // the device, or, on a PC that was in no account, the link named another account than the one named for it.
          // Any other refusal, and every refusal of an unmarked pairing, goes as before: the device keeps what it paired
          else if (marked && error instanceof AccountPcError && firstLinkRefusal(error.code, status.account)) throw new AccountPcError(error.status, error.code, error.retryAfterMs, true);
          else throw error;
        } finally {
          await accountStore.update("linking", (current) => {
            const { [link]: _settled, ...rest } = current ?? {};
            return Object.keys(rest).length > 0 ? rest : undefined;
          });
        }
        if (listAlone) {
          settled?.();
          return await keptOwn(true);
        }
      }
      // a PC of another account is not this account's to list or introduce from
      if (device.public_spki !== key.public_spki || (!linking && status.account !== session.account)) throw new AccountPcError(409, "enrolling");
      // the account's removals this PC holds, checked and kept as signed, for a PC this client enrolls later (#2956)
      if (!linking) await keepRemovals({ store: accountStore, account: session.account, removals: status.removals });
      // the PC lists this row as a member: only now does it count as in the account here
      if (!linking && device.account !== session.account && device.device_id !== null && !status.unlinked.includes(device.device_id)) {
        device = await enrollmentStore.update(serverId, (current) => ({ ...assertPairing(current), account: session.account }));
      }
      const publicKey = Array.from(importPublicKey(device.server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join("");
      assertPairing(await store.get(serverId));
      // the directory of the sign-in this enrollment began with: one stored meanwhile (another tab) is another account's.
      // A send the connection dropped under goes again once it is back, while this enrollment still owns the pairing
      // Only the enrollment that brings a PC into the account lists it. Opening a PC that is in the account writes
      // nothing to the directory: the account may have removed it a moment ago, and this would put it back
      const registering = (await accountStore.get("enrolls"))?.[serverId] !== undefined;
      const renew = async () => {
        await opened.renew();
        await owned();
        if (linking) window.dispatchEvent(new Event(DEVICES_CHANGED_EVENT));
      };
      if ((linking || fresh) && !needsListingForNewKey) await renew();
      if (registering) {
        const listing = { label: (device.name ?? serverId.slice(0, 8)).slice(0, 48), public_key: publicKey, relay: device.relay };
        const again = sendAgainWhenBack({ before: sending, signal });
        await owned();
        await account.forSignIn(session).putPc(serverId, listing, signal, again, { prove: fresh && consent != null });
      }
      if (needsListingForNewKey) await renew();
      settled?.();
      if (registering) {
        const again = sendAgainWhenBack({ before: sending, signal });
        // the PC takes an enrollment only from a session that signed in with the account key, which the ones above did not
        let signedIn = opened;
        // the account's other PCs this device is in, read first for what they keep out (docs/account.md, "Enrolling a PC")
        const peers: RelayTransport[] = [];
        try {
          if (linking || fresh) signedIn = await open(offerOf(device), { store: enrollmentStore, label });
          const others = (await store.list()).filter((other) => other.server_id !== serverId && other.device_id !== null && other.account === session.account && other.public_spki === key.public_spki);
          const reached = await Promise.allSettled(others.map(async (other) => {
            const controller = new AbortController();
            // fixed wait: a PC that does not open within the deadline counts as not checked, as one that does not answer
            const timer = setTimeout(() => controller.abort(), PEER_STATUS_MS);
            const peer = await open(offerOf(other), { store, label, signal: controller.signal }).finally(() => clearTimeout(timer));
            peers.push(peer);
            return { serverId: other.server_id, assertOwned: owned, fetch: async (path: string, init?: RequestInit) => {
              assertPairing(await store.get(serverId));
              const response = await peer.fetch(path, init);
              assertPairing(await store.get(serverId));
              return response;
            } };
          }));
          const pc = { server_id: serverId, server_public_key: device.server_public_key, relay: device.relay, name: (device.name ?? serverId.slice(0, 8)).slice(0, 48) };
          // PCs the directory lists that this device cannot read: their removals are unknown here
          // the directory unread counts as one more PC this device cannot read
          // a read this enrollment stopped (a Forget, a cancel) ends it, rather than count as a PC not read
          const listed = await account.forSignIn(session).listPcs(signal, again).then((pcs) => pcs.filter((entry) => entry.server_id !== serverId).length, (error: unknown) => {
            if (signal?.aborted === true || (error instanceof DOMException && error.name === "AbortError")) throw error;
            if (error instanceof AccountServiceUnreachableError) unanswered = true;
            return 1;
          });
          const enrollment = await enrollOnPc({
            fetch: async (path, init) => {
              assertPairing(await store.get(serverId));
              const response = await signedIn.fetch(path, init);
              assertPairing(await store.get(serverId));
              return response;
            }, store: accountStore, account: session.account, serverId, pc, listed, assertOwned: owned,
            others: reached.map((result) => result.status === "fulfilled" ? result.value : { serverId: "", fetch: () => Promise.reject(result.reason) }),
          });
          if (enrollment?.finished !== true) throw new AccountPcError(409, "enrolling");
          admitted = new Set(enrollment.admitted).size;
        } finally {
          if (signedIn !== opened) signedIn.close();
          for (const peer of peers) peer.close();
        }
      }
      await takeIntroduction({ fetch, key, label, store: enrollmentStore, relay: device.relay });
      await record("complete");
      return { state: "complete", ...(admitted === undefined ? {} : { admitted }) };
    } catch (error) {
      assertPairing(await store.get(serverId));
      if (error instanceof AccountServiceUnreachableError) unanswered = true;
      await record("failed");
      throw error;
    } finally {
      own?.close();
    }
  };

  /** The sign-in stored now, read for nothing but to tell whether it is the one a confirm before a reload named (shell.tsx). */
  const stored = async (): Promise<AccountSession | undefined> => accountService === null ? undefined : await account.session().catch(() => undefined);
  /**
   * One-shot, cancellable directory lookup for a saved-PC relay hint: forwards `signal` straight to `listPcs(signal)`
   * without occupying the controller's `reading` slot so a stalled hint lookup never blocks Retry or refresh.
   */
  const lookupDirectory = async (signal: AbortSignal): Promise<readonly DirectoryPc[]> => {
    if (accountService === null || signal.aborted) return [];
    const session = await account.session();
    if (session === undefined || signal.aborted) return [];
    return account.forSignIn(session).listPcs(signal);
  };
  /** The account of the sign-in stored now, read only: unlike `stored`, it names no sign-in and writes nothing. */
  const storedAccount = async (): Promise<string | undefined> => accountService === null ? undefined : (await accountStore.get("session").catch(() => undefined))?.account;
  /** The providers the account service offers now (`GET /v1/providers`), read once; the build's list when it does not answer. */
  let answer: Promise<{ readonly providers: readonly AccountProvider[]; readonly listed: readonly AccountProvider[] }> | undefined;
  const answered = () => answer ??= accountService === null ? Promise.resolve({ providers, listed: providers })
    : offeredProviders(accountService, providers, mount.accountFetch ? { fetch: mount.accountFetch } : {}).then((said) => ({ providers: said.providers, listed: said.listed ?? providers }), () => ({ providers, listed: providers }));
  const offeredNow = (): Promise<readonly AccountProvider[]> => answered().then((said) => said.providers);
  /** The providers the service named, an empty list included; the build's only when it gave no answer to read. */
  const listedNow = (): Promise<readonly AccountProvider[]> => answered().then((said) => said.listed);
  return { dispose, get state() { return accountView; }, get directory() { return directory; },
    get openKey() { return accountView?.kind === "signed-in" && listedFor?.epoch === generation ? listedFor.openKey : null; },
     get signedInAs() { return accountView?.kind === "signed-in" ? shownFor : undefined; }, /** a tapped ring of the account is answered on this page (account/doorbell.ts) */ get ringing() { return ringing; }, enabled: accountService !== null, providers, offered: offeredNow, listed: listedNow, load, refresh, refreshNow, redraw, reread, lookupDirectory, stored, storedAccount, signIn, signInAgain, signOut, leave, deleteAccount, signOutEverywhere, freshSignIn, prepare, enroll, cancelEnrollment, armRefresh,
    methods: methods.methods, addMethod: (provider: AccountProvider, shown: AccountSession, pc?: string) => methods.addMethod(provider, shown, pc === undefined ? undefined : { pc }), removeMethod: methods.removeMethod, signInAgainForMethod: methods.signInAgain,
    get methodsChange() { return methods.last; } };
}

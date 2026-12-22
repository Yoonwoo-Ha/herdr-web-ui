import { importPublicKey } from "../../../../../packages/mux/relay-e2ee.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { dropKnownPcs, keepKnownPcs } from "../account/knownPcs.ts";
import { myPcs } from "../account/myPcs.ts";
import { trySignInKey } from "../account/signInKey.ts";
import { desktopAccount, desktopSignIn, DesktopSignInNotWanted } from "../account/desktop.ts";
import { accountNow, AccountService, indexedAccountService } from "../../../../../packages/account/service.ts";
import { AccountServiceError, accountProvidersOf, offeredProviders, sameSignIn, shellAccountServiceOf, SignedOutError, type DirectoryPc } from "../../../../../packages/account/service-wire.ts";
import { indexedAccountStore } from "../../../../../packages/account/store.ts";
import { beginSignIn, redeemSignIn, SignInError, takePendingSignIn, type SignInPurpose } from "../../../../../packages/account/signin.ts";
import type { SignInReturn } from "../../../../../packages/account/signin.ts";
import type { AccountKey, AccountProvider, AccountSession, PendingPairing, SignInKey } from "../../../../../packages/account/store.ts";
import { sendQueuedAdds } from "../account/join.ts";
import { deleteAccount as deleteAccountOf, holdingSessionStore, installSignInAgain } from "../account/deleteAccount.ts";
import type { LeaveOutcome, Shown } from "../account/hostedSignIn.ts";
import { leaveAccount } from "../account/leave.ts";
import { watchAccountDoorbell } from "../account/doorbell.ts";
import { serverIdOfPath, serverScopePath } from "../shellMode.ts";
import { nativeSignIn, nativeSignInAvailable, SignInNotWanted } from "../account/native.ts";
import { deviceOs, thisDeviceLabel } from "../phone.ts";
import { currentLocale, t } from "../i18n.ts";
import { availableFrom } from "../account/methodSettling.ts";
import { indexedDeviceStore, type RelayDevice } from "./device.ts";
import type { AccountView, EnrollmentCompletion } from "./shellState.ts";
import { AdmissionRefusedError, refusalOf } from "./firstLink.ts";
import type { RelayShellMount } from "./shell.tsx";
import { openRelayTransport, type RelayTransport } from "./transport.ts";
import { accountMethods } from "./accountMethods.ts";
import { ADMISSION_WAIT_MS, enrollOwned, type EnrollPorts } from "./enrollOwned.ts";
import { FRESH_KEY_WAIT_MS, refreshAccount, type FreshRegistration, type ListedFor, type Reading, type Registering, type RefreshPorts } from "./accountRefresh.ts";

export { ADMISSION_WAIT_MS, LINK_RETRY_MAX_MS } from "./enrollOwned.ts";
export { FRESH_KEY_WAIT_MS } from "./accountRefresh.ts";

const DIRECTORY_REFRESH_MS = 60_000;
/** A read of the account's PCs that got no answer ends as a failed one: a page waits less (ACCOUNT_READ_WAIT_MS), and its Try again asks anew only once this one ended. */
const DIRECTORY_READ_MS = 20_000;
/**
 * `consent`: whose account the pairing was confirmed for. `signal`: the pairing in front of the person was cancelled.
 * From then on the enrollment sends nothing more to the PC or the account service and writes nothing: every step
 * checks it as it checks the pairing it belongs to.
 */
export interface EnrollOptions { readonly consent?: PairingConsent; readonly settled?: () => void; readonly signal?: AbortSignal }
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
  let listedFor: ListedFor | undefined;
  let shownFor: AccountSession | undefined;
  let generation = 0;
  /** Bumped on local pairing changes (Forget / redraw) so an overlapping refresh re-reads pairings instead of publishing stale `paired: true`. */
  let deviceGeneration = 0;
  let pendingFreshRegistration: FreshRegistration | null = null;
  /** Single in-flight sign-in key registration, coalesced per sign-in and bounded by an abortable deadline. */
  let registering: Registering | null = null;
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
  let reading: Reading | undefined;
  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  const changed = async (): Promise<void> => { await view.changed(); armRefresh(); };
  // what a read of the account (accountRefresh.ts) reads and writes of this controller, whose state it stays: each
  // property of `state` reads or writes the variable here at the moment the read uses it
  const refreshPorts: RefreshPorts = {
    store: { list: () => store.list() }, enabled: accountService !== null,
    session: () => account.session(), listPcs: (session) => account.forSignIn(session).listPcs(AbortSignal.timeout(DIRECTORY_READ_MS)),
    signInKey: () => accountStore.get("signin_key"), accountKey: () => accountStore.key(),
    sendQueuedAdds: (signedIn) => sendQueuedAdds({ service: account, store: accountStore, account: signedIn }),
    view: { active: () => view.active(), outdated: () => view.outdated() }, changed, cancelRegistration,
    startRegistration: (session, retry) => startRegistration(session, retry),
    state: {
      get accountView() { return accountView; }, set accountView(next) { accountView = next; },
      get directory() { return directory; }, set directory(next) { directory = next; },
      get listedFor() { return listedFor; }, set listedFor(next) { listedFor = next; },
      get shownFor() { return shownFor; }, set shownFor(next) { shownFor = next; },
      get pendingFreshRegistration() { return pendingFreshRegistration; }, set pendingFreshRegistration(next) { pendingFreshRegistration = next; },
      get reading() { return reading; }, set reading(next) { reading = next; },
      get generation() { return generation; }, get deviceGeneration() { return deviceGeneration; }, get registeringFor() { return registering === null ? null : registering.session; },
      get leaving() { return leaving; }, get deleting() { return deletion !== undefined; },
    },
  };
  const refresh = (initial = false, forced = false, registrationJustTried?: AccountSession | "skip"): Promise<void> => refreshAccount(refreshPorts, initial, forced, registrationJustTried);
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
  const prepare = async (offer: RelayOffer, signal: AbortSignal, consent?: PairingConsent, addIfMissing = consent !== undefined) => {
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
      if (addIfMissing && consent !== undefined) {
        try {
          if (!(await directory.listPcs(bounded())).some((pc) => pc.server_id === offer.server_id)) {
            const publicKey = Array.from(importPublicKey(offer.server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join("");
            await directory.putPc(offer.server_id, { label: (offer.name ?? offer.server_id.slice(0, 8)).slice(0, 48), public_key: publicKey, relay: offer.relay }, bounded(), undefined, { prove: true });
          }
        } catch (error) {
          if (error instanceof SignedOutError) throw new ConsentChangedError();
          signal.throwIfAborted();
          console.warn("Ovis: this PC could not be listed in the account before pairing", error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
          // refused for the sign-in itself (an old one with no key to prove, docs/relay.md "A PC with no screen"): the failure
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
  // what an enrollment (enrollOwned.ts) reads and writes of this controller, whose state it stays
  const enrollPorts: EnrollPorts = { store, accountStore, account, enabled: accountService !== null, open, label, forgotten, vouched, leaving: () => leaving, redraw, refresh: () => refresh() };
  const enroll = (opened: RelayTransport, serverId: string, fresh: boolean, options: EnrollOptions = {}): Promise<"local" | EnrollmentCompletion> => {
    let told = false;
    const settled = (): void => { if (told) return; told = true; options.settled?.(); };
    const stop = new AbortController();
    const mine = stops.get(serverId) ?? new Set<AbortController>();
    mine.add(stop);
    stops.set(serverId, mine);
    const signal = options.signal === undefined ? stop.signal : AbortSignal.any([options.signal, stop.signal]);
    const done = enrollOwned(enrollPorts, opened, serverId, fresh, { ...options, settled, signal });
    void done.finally(() => { mine.delete(stop); if (mine.size === 0 && stops.get(serverId) === mine) stops.delete(serverId); }).catch(() => {});
    // a link the PC refused leaves the session to whoever says why (shell.tsx), rather than opening the app over it
    void done.then(settled, (error: unknown) => { if (refusalOf(error) === null) settled(); });
    running.set(done, serverId);
    void done.then(() => running.delete(done), () => running.delete(done));
    return done;
  };

  /** The sign-in stored now, read for nothing but to tell whether it is the one a confirm before a reload named (shell.tsx). */
  const stored = async (): Promise<AccountSession | undefined> => accountService === null ? undefined : await account.session().catch(() => undefined);
  /** The providers the account service offers now (`GET /v1/providers`), read once; the build's list when it does not answer. */
  let answer: Promise<{ readonly providers: readonly AccountProvider[]; readonly listed: readonly AccountProvider[] }> | undefined;
  const answered = () => answer ??= accountService === null ? Promise.resolve({ providers, listed: providers })
    : offeredProviders(accountService, providers, mount.accountFetch ? { fetch: mount.accountFetch } : {}).then((said) => ({ providers: said.providers, listed: said.listed ?? providers }), () => ({ providers, listed: providers }));
  const offeredNow = (): Promise<readonly AccountProvider[]> => answered().then((said) => said.providers);
  /** The providers the service named, an empty list included; the build's only when it gave no answer to read. */
  const listedNow = (): Promise<readonly AccountProvider[]> => answered().then((said) => said.listed);
  return { dispose, get state() { return accountView; }, get directory() { return directory; },
    get openKey() { return accountView?.kind === "signed-in" && listedFor?.epoch === generation ? listedFor.openKey : null; },
     get signedInAs() { return accountView?.kind === "signed-in" ? shownFor : undefined; }, /** a tapped ring of the account is answered on this page (account/doorbell.ts) */ get ringing() { return ringing; }, enabled: accountService !== null, providers, offered: offeredNow, listed: listedNow, load, refresh, refreshNow, redraw, reread, stored, signIn, signInAgain, signOut, leave, deleteAccount, signOutEverywhere, freshSignIn, prepare, enroll, cancelEnrollment, armRefresh,
    methods: methods.methods, addMethod: (provider: AccountProvider, shown: AccountSession, pc?: string) => methods.addMethod(provider, shown, pc === undefined ? undefined : { pc }), removeMethod: methods.removeMethod, signInAgainForMethod: methods.signInAgain,
    get methodsChange() { return methods.last; } };
}

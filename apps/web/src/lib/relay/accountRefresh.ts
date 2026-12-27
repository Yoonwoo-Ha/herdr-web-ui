import { dropKnownPcs, keepKnownPcs, knownPcs } from "../account/knownPcs.ts";
import { myPcs } from "../../../../../next/bridge/lib/account/myPcs.ts";
import { accountNow } from "../../../../../packages/account/service.ts";
import { sameSignIn, SignedOutError, type DirectoryPc } from "../../../../../packages/account/service-wire.ts";
import type { AccountKey, AccountSession, SignInKey } from "../../../../../packages/account/store.ts";
import { t } from "../i18n.ts";
import type { RelayDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import type { AccountView } from "../../../../../next/bridge/lib/relay/shellState.ts";

/** Bounded registration retries on later directory refreshes when fresh in-place sign-in hit a transient key-storage failure. */
const FRESH_REGISTRATION_MAX_RETRIES = 3;
/** How long freshSignIn waits at most for optional device-key registration before letting authorized PC removal proceed. */
export const FRESH_KEY_WAIT_MS = 2_000;

export type ListedFor = { readonly epoch: number; readonly projection: { readonly accountKey: string; readonly account: string; readonly registered: boolean }; readonly at: number; readonly openKey: SignInKey | null };
export type FreshRegistration = { readonly session: AccountSession; attempts: number };
export type Registering = { readonly session: AccountSession; readonly abort: AbortController; readonly run: Promise<SignInKey | null> };
export type Reading = { readonly epoch: number; readonly read: Promise<void> };

/**
 * The account controller's state a read of the account reads and writes (accountController.ts, createAccountController),
 * which owns every piece of it: each property reads or writes the controller's own variable at the moment it is used.
 */
export interface RefreshState {
  accountView: AccountView | null;
  directory: readonly DirectoryPc[];
  listedFor: ListedFor | undefined;
  shownFor: AccountSession | undefined;
  pendingFreshRegistration: FreshRegistration | null;
  reading: Reading | undefined;
  readonly generation: number;
  readonly deviceGeneration: number;
  /** the sign-in whose key registration is in flight, and nothing more of it; null when none is */
  readonly registeringFor: AccountSession | null;
  readonly leaving: boolean;
  /** a delete or a sign-out of every device is under way */
  readonly deleting: boolean;
}

/**
 * What a read of the account uses of the controller that runs it, and nothing more: each call the read makes, bound to
 * the controller's own store or service and made when the read makes it. `changed` draws its view again.
 */
export interface RefreshPorts {
  readonly store: Pick<RelayDeviceStore, "list">;
  /** the stored sign-in (AccountService.session) */
  readonly session: () => Promise<AccountSession | undefined>;
  /** `session`'s account's PCs (AccountService.forSignIn(session).listPcs) */
  readonly listPcs: (session: AccountSession) => Promise<DirectoryPc[]>;
  /** the sign-in key kept on this device (AccountStore.get("signin_key")) */
  readonly signInKey: () => Promise<SignInKey | undefined>;
  /** the account key (AccountStore.key) */
  readonly accountKey: () => Promise<AccountKey>;
  /** sends the adds kept for `account` (join.ts, sendQueuedAdds) */
  readonly sendQueuedAdds: (account: string) => Promise<void>;
  /** an account service is configured */
  readonly enabled: boolean;
  readonly view: { readonly active: () => boolean; readonly outdated: () => ReadonlySet<string> };
  readonly changed: () => Promise<void>;
  readonly cancelRegistration: () => void;
  readonly startRegistration: (session: AccountSession, retry?: FreshRegistration) => { readonly promise: Promise<SignInKey | null> };
  readonly state: RefreshState;
}

/** The sign-in and its directory, read and drawn: `initial` names the sign-in before its directory is read. */
export async function refreshAccount(ports: RefreshPorts, initial = false, forced = false, registrationJustTried?: AccountSession | "skip"): Promise<void> {
  const { store, session: storedSession, listPcs, signInKey, accountKey, sendQueuedAdds, enabled, view, changed, cancelRegistration, startRegistration, state } = ports;
  if (state.reading?.epoch === state.generation || state.leaving || (state.deleting && !initial && !forced) || !enabled || (!initial && !forced && (!view.active() || state.accountView?.kind !== "signed-in"))) return;
  const epoch = state.generation;
  let current = state.accountView;
  const live = (): boolean => epoch === state.generation;
  let replaced = false;
  // another sign-in took this read's place: the rows kept from the earlier one are not its to draw, not even
  // when its own read then fails, so it starts from its heading alone, drawn now, and is read again
  const replacedBy = async (next: AccountSession): Promise<void> => {
    if (state.pendingFreshRegistration !== null && !sameSignIn(state.pendingFreshRegistration.session, next)) state.pendingFreshRegistration = null;
    if (state.registeringFor !== null && !sameSignIn(state.registeringFor, next)) cancelRegistration();
    state.directory = [];
    state.listedFor = undefined;
    state.accountView = { kind: "signed-in", provider: next.provider, pcs: null, error: null };
    state.shownFor = undefined;
    replaced = true;
    await changed();
  };
  // the sign-in this read is for, once it is known: a read that fails lists the account's PCs it listed last (knownPcs)
  let readFor: AccountSession | undefined;
  const read = (async () => {
    try {
      const session = await storedSession();
      if (!live()) return;
      if (session === undefined) { if (initial) { await changed(); return; } throw new SignedOutError(); }
      // the rows on screen are another sign-in's (another tab signed in since they were read): they go before this
      // read, a read of the front page's too, so its failure cannot draw them again under this one
      const another = state.shownFor !== undefined && !sameSignIn(state.shownFor, session);
      if (another) { state.directory = []; state.listedFor = undefined; }
      // named before it is drawn: a confirm drawn from this view records whose account it speaks of
      if (initial || another) {
        state.accountView = { kind: "signed-in", provider: session.provider, pcs: null, error: null };
        if (another) current = state.accountView;
        state.shownFor = session;
        await changed();
        if (!live()) return;
      }
      state.shownFor = session;
      readFor = session;
      const listed = await listPcs(session);
      const kept = await signInKey();
      // Never clear pendingFreshRegistration for another session here: an older refresh paused across freshSignIn
      // must not erase the new session's pending retry before checking `still = await account.session()` below.
      const matchesPending = state.pendingFreshRegistration !== null && sameSignIn(state.pendingFreshRegistration.session, session);
      const keptMatches = kept !== undefined && kept.account === session.account && kept.sign_in_id === session.sign_in_id;
      const canRegister = live() && registrationJustTried !== "skip" && (registrationJustTried === undefined || !sameSignIn(registrationJustTried, session));
      let openKey: SignInKey | null = null;
      if (keptMatches && kept.no !== null) {
        openKey = kept;
        if (matchesPending) state.pendingFreshRegistration = null;
      } else if (canRegister && (matchesPending || keptMatches)) {
        if (state.registeringFor !== null && sameSignIn(state.registeringFor, session)) {
          // A registration for this sign-in is already in flight (e.g. from freshSignIn): publish the fetched
          // directory now instead of starting a duplicate challenge or stalling behind it; applyRegisteredKey
          // will upgrade account-open eligibility if that attempt succeeds for this sign-in.
          openKey = null;
        } else {
          if (state.registeringFor !== null && !sameSignIn(state.registeringFor, session)) {
            // Confirm `session` is still current before cancelling another sign-in's in-flight registration.
            const active = await storedSession();
            if (!live()) return;
            if (active === undefined) throw new SignedOutError();
            if (!sameSignIn(active, session)) { await replacedBy(active); return; }
          }
          let started: Promise<SignInKey | null> | null = null;
          if (matchesPending) {
            // Cap retries for BOTH pre-pending and post-pending failures of a freshSignIn session.
            const retry = state.pendingFreshRegistration!;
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
      let devGen = state.deviceGeneration;
      let devices = await store.list();
      const key = await accountKey();
      if (!live()) return;
      // the answer was on its way while another tab stored another sign-in, or none: it is not drawn
      let still = await storedSession();
      if (!live()) return;
      if (still === undefined) throw new SignedOutError();
      if (!sameSignIn(still, session)) { await replacedBy(still); return; }
      // local pairings changed (e.g. Forget) while awaiting key/session/list: re-read before publishing
      while (live() && state.deviceGeneration !== devGen) {
        devGen = state.deviceGeneration;
        devices = await store.list();
        if (!live()) return;
        still = await storedSession();
        if (!live()) return;
        if (still === undefined) throw new SignedOutError();
        if (!sameSignIn(still, session)) { await replacedBy(still); return; }
      }
      if (!live()) return;
      // Now verified that `session` is still the current stored session: any stale retry for an older session can go.
      if (state.pendingFreshRegistration !== null && !sameSignIn(state.pendingFreshRegistration.session, still)) state.pendingFreshRegistration = null;
      state.directory = listed;
      const at = accountNow();
      const projection = { accountKey: key.public_spki, account: session.account, registered: openKey !== null };
      state.listedFor = { epoch, projection, at, openKey };
      state.accountView = { kind: "signed-in", provider: session.provider, error: null, pcs: myPcs(listed, devices, { now: at, ...projection, outdated: view.outdated() }) };
      keepKnownPcs(session.account, state.accountView.pcs ?? []);
      sendQueuedAdds(session.account).catch((error: unknown) => console.warn("Ovis: kept adds could not be sent", error instanceof Error ? error.name : error));
    } catch (error) {
      if (!live()) return;
      if (error instanceof SignedOutError) {
        let readOk = true;
        const next = await storedSession().catch(() => { readOk = false; return undefined; });
        if (!live()) return;
        if (next !== undefined) { await replacedBy(next); return; }
        if (readOk) {
          state.pendingFreshRegistration = null;
          cancelRegistration();
          state.directory = [];
          dropKnownPcs();
          state.accountView = { kind: "signed-out", error: t("Your sign-in ended. Sign in again to see every PC of your account.") };
        } else {
          // Storage read failed while checking whether another session replaced this one: preserve any pending
          // fresh-sign-in retry and keep the signed-in view so the next refresh can recover once storage answers.
          console.warn("Ovis: could not confirm whether the sign-in ended because session storage could not be read");
          if (state.accountView?.kind === "signed-in") {
            state.accountView = { ...state.accountView, error: t("The account service could not be reached. The PCs this device is paired with still work.") };
          }
        }
      } else {
        console.warn("Ovis: the account's PCs could not be read", error instanceof Error ? error.name : error);
        let devGen = state.deviceGeneration;
        let devices = await store.list();
        // another tab may have stored another sign-in after the service's own check of this one: its heading, not these rows
        let now = readFor === undefined ? undefined : await storedSession().catch(() => undefined);
        if (!live()) return;
        if (now !== undefined && readFor !== undefined && !sameSignIn(now, readFor)) { await replacedBy(now); return; }
        while (live() && state.deviceGeneration !== devGen) {
          devGen = state.deviceGeneration;
          devices = await store.list();
          now = readFor === undefined ? undefined : await storedSession().catch(() => undefined);
          if (!live()) return;
          if (now !== undefined && readFor !== undefined && !sameSignIn(now, readFor)) { await replacedBy(now); return; }
        }
        if (!live()) return;
        const kept = current?.kind === "signed-in" && current.pcs !== null && state.listedFor?.epoch === epoch
          ? myPcs(state.directory, devices, { now: state.listedFor.at, ...state.listedFor.projection, outdated: view.outdated() })
          : current?.kind === "signed-in" && current.pcs !== null ? current.pcs : myPcs([], devices, { now: Date.now(), outdated: view.outdated() });
        const known = readFor === undefined ? [] : knownPcs(readFor.account);
        // what is kept now replaces what an earlier failed read had, even none (another tab's read may have emptied it)
        if (state.accountView?.kind === "signed-in") {
          const { known: _earlier, ...view } = state.accountView;
          state.accountView = { ...view, pcs: kept, ...(known.length > 0 ? { known } : {}), error: t("The account service could not be reached. The PCs this device is paired with still work.") };
        }
      }
    }
    if (live()) await changed();
  })().finally(() => { if (state.reading?.read === read) state.reading = undefined; });
  state.reading = { epoch, read };
  await read;
  // read whatever screen is up: a confirm drawn meanwhile waits for this sign-in's directory, and a Pair press that
  // found another sign-in reads that one's before anything is paired
  if (replaced) await refreshAccount(ports, initial, true, registrationJustTried === "skip" ? "skip" : undefined);
}

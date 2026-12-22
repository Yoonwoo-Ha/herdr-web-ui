/**
 * The desktop app signs in through the system browser (lib/account/desktop.ts), and the PC's own window in a
 * browser on the PC through the loopback redirect (lib/account/ownWindow.ts); any other browser on the PC's
 * address, which no sign-in can be sent back to, signs in with a code (packages/account/deviceSignIn.ts): one button
 * and the Ovis link page where the service has it, else the provider's device flow.
 */
import { useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { usePagePcs } from "./PagePcs.tsx";
import type { AccountLimits } from "../../../../packages/protocol/protocol.ts";
import { SIGNED_OUT, type AccountRead } from "../lib/account/accountList.ts";
import { accountLists, useAccountList, useListedAccount } from "../lib/account/accountLists.ts";
import { ANSWER_MS, SIGNED_IN_RETRY_MS, warned, type SignedInHere } from "../lib/account/addPcWait.ts";
import { keepAddPcWaiting, pageHidden, thisPcInNoAccount } from "../lib/account/addThisPc.ts";
import { deleteAccount, holdingSessionStore, installSignInAgain } from "../lib/account/deleteAccount.ts";
import { availableFrom, settlingUntil, useSettlingDeadline } from "../lib/account/methodSettling.ts";
import { desktopAccount, desktopProviders, desktopSignIn } from "../lib/account/desktop.ts";
import { fetchBridgeHealth, fetchRelay } from "../lib/api.ts";
import { startDeviceSignIn, startLinkPageSignIn, type DeviceSignInProvider } from "../../../../packages/account/deviceSignIn.ts";
import { within } from "../lib/account/join.ts";
import { myPcs, type MyPc } from "../lib/account/myPcs.ts";
import { noteAccountRow } from "../lib/account/accountRowHint.ts";
import { addOwnSignInMethod, ownWindowSignIn, pcServiceHere, useOwnWindowRedirect } from "../lib/account/ownWindow.ts";
import { accountNow, AccountService, indexedAccountService } from "../../../../packages/account/service.ts";
import { AccountServiceError, DEVICE_PROVIDERS, offeredProviders, sameSignIn, SignedOutError, type DeviceProvider, type OfferedProviders } from "../../../../packages/account/service-wire.ts";
import { SignInError } from "../../../../packages/account/signin.ts";
import { trySignInKey } from "../lib/account/signInKey.ts";
import { indexedAccountStore, type AccountProvider, type AccountSession, type AccountStore } from "../../../../packages/account/store.ts";
import { currentLocale, useT, type Translate } from "../lib/i18n.ts";
import { deviceOs, thisDeviceLabel } from "../lib/phone.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { PROVIDER_NAMES, providerChoice } from "../lib/account/providerNames.ts";
import { AccountPcList, AccountSignIn } from "./AccountPcs.tsx";
import { AccountHead, ManageAccountSheet } from "./AccountHead.tsx";
import { AccountManageLists } from "./AccountManage.tsx";
import { AccountMethods, InUseSteps, methodRefusalText } from "./AccountMethods.tsx";
import { ADDED_POLL_MS } from "../lib/useRelay.ts";
import { AddThisPc } from "./AddThisPc.tsx";
import { QrCode } from "./QrCode.tsx";
import { SettingsGroup, SettingsQuery, SettingsRow } from "./SettingsControls.tsx";
import { signInAgainWith } from "./useSignInAgainHere.ts";
/** A delete confirmed in this section, for the sign-in it was asked for (AccountSection's `deletion`). */
interface Deletion { readonly session: AccountSession }

type View =
  | { kind: "loading" }
  | { kind: "signed-out"; error: string | null; notice?: string }
  /** `link`: the sign-in page the browser would not open in a tab of its own, offered to open by hand */
  | { kind: "signing-in"; link?: string }
  | { kind: "device-code"; provider: DeviceSignInProvider; userCode: string | null; verificationUri: string; verificationUriComplete: string | null }
  | { kind: "signed-in"; provider: AccountProvider; account: string; session: AccountSession; limits: AccountLimits | null; error: string | null;
    /** the last load could not read the account's lists */ unread: boolean };

/** Whether the service could not be reached for a list as last read. One from before sign-in methods refuses them, and is reached all the same. */
const unreached = (pcs: AccountRead<unknown> | null, methods: AccountRead<unknown> | null): boolean =>
  pcs?.error !== undefined || (methods?.error !== undefined && !(methods.error instanceof AccountServiceError));

export function formatRelayBytes(bytes: number): string {
  const safe = Math.max(0, bytes);
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < 1024 * 1024) return `${Math.max(1, Math.round(safe / 1024))} KB`;
  if (safe < 1024 * 1024 * 1024) {
    const mb = safe / (1024 * 1024);
    return `${mb < 10 ? Math.round(mb * 10) / 10 : Math.round(mb)} MB`;
  }
  const gb = safe / (1024 * 1024 * 1024);
  const rounded = gb < 10 ? Math.round(gb * 10) / 10 : Math.round(gb);
  return `${rounded} GB`;
}

/** The plan and its use on one line: "Free · 2/20 PCs", with the relay data when the plan caps it. */
export function formatAccountLimits(t: Translate, limits: AccountLimits, listedPcs: number): string {
  const plan = limits.plan.length > 0 ? limits.plan[0]!.toUpperCase() + limits.plan.slice(1) : limits.plan;
  const usedPcs = limits.pcs_used ?? listedPcs;
  const pcsPart = t("{used}/{max} PCs", { used: usedPcs, max: limits.pcs_max });
  const dataPart = typeof limits.data_cap_bytes === "number" && limits.data_cap_bytes > 0 && typeof limits.data_used_bytes === "number"
    ? t("{used} / {cap} relay data", { used: formatRelayBytes(limits.data_used_bytes), cap: formatRelayBytes(limits.data_cap_bytes) })
    : null;
  return [plan, pcsPart, ...(dataPart !== null ? [dataPart] : [])].join(" · ");
}

/** The account's limits as `session` reads them; null when the service reports none, or once another sign-in (or none) is stored. */
export async function accountLimitsOf(service: AccountService, session: AccountSession): Promise<AccountLimits | null> {
  const limits = await service.forSignIn(session).limits().catch(() => null);
  // another tab may have signed out or in while the answer was on its way: then it is no longer this section's to show
  const current = await service.session();
  return current !== undefined && sameSignIn(current, session) ? limits : null;
}

const isDeviceProvider = (provider: AccountProvider): provider is DeviceProvider => (DEVICE_PROVIDERS as readonly string[]).includes(provider);

export const linkAddress = (uri: string): string => { const url = new URL(uri); return url.host + url.pathname; };

export function reachabilityProbe(report: (reachable: boolean) => void, fetchImpl: typeof fetch = fetch): (input: Request | string | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    try {
      const response = await fetchImpl(input, init);
      report(response.status < 500);
      return response;
    } catch (error) {
      report(false);
      throw error;
    }
  };
}

export const REPROBE_MS = [5_000, 15_000, 60_000] as const;

interface ReprobeTimers { set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void }
const windowTimers: ReprobeTimers = { set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) };

export function probeUntilReachable(probe: (live: () => boolean) => Promise<boolean>, timers: ReprobeTimers = windowTimers): () => void {
  let live = true;
  let handle: unknown = null;
  let tries = 0;
  const run = async (): Promise<void> => {
    handle = null;
    const reachable = await probe(() => live).catch(() => false);
    if (!live || reachable) return;
    handle = timers.set(() => void run(), REPROBE_MS[Math.min(tries, REPROBE_MS.length - 1)]!);
    tries += 1;
  };
  void run();
  return () => {
    live = false;
    if (handle !== null) timers.clear(handle);
    handle = null;
  };
}

export interface AccountState {
  signedIn: boolean; account: string | null; pcs: MyPc[] | null;
  provider: AccountProvider | null;
  noPcs: boolean;
  reachable: boolean;
  /** this page's first read of the stored sign-in has not answered yet (one with an account service to read it) */
  loading: boolean;
}

export function AccountSection({ onAccount, recheck = 0, opensAll, withdrawn, signInElsewhere = false, watching = false }: {
  onAccount?: (state: AccountState) => void;
  /** this device only watches the PC: Manage account offers no PC removal */
  watching?: boolean;
  recheck?: number;
  /** this PC lists account-opens-all/1 now (App, from the local socket's features) */
  opensAll?: () => boolean;
  /** this PC's last feature list lacked the account release (an explicit withdrawal, S32-1): no block goes to the service */
  withdrawn?: () => boolean;
  /**
   * Signing in has its own place on this page (Add a connection's relay tab): signed out, the section draws no
   * card of its own, only why a sign-in ended. The sign-in under way it began itself is still drawn.
   */
  signInElsewhere?: boolean;
} = {}) {
  const t = useT();
  // a search finds settings rows only: while one runs, the account's rows are the group's own rows, not a sheet
  const searching = useContext(SettingsQuery).length > 0;
  /** the account Manage account's sheet was opened for (the ways in, the plan and Delete account); null while it is shut */
  const [managedAccount, setManagedAccount] = useState<string | null>(null);
  const { accountCheck } = usePagePcs();
  const bridge = desktopAccount();
  const pcService = pcServiceHere();
  const ownRedirect = useOwnWindowRedirect(bridge === null && pcService !== null);
  const offered = bridge !== null || pcService !== null;
  const [view, setView] = useState<View>({ kind: "loading" });
  const { pcs: pcList, methods: methodList } = accountLists();
  const shownAccount = view.kind === "signed-in" ? view.account : null;
  const listed = useAccountList(pcList, shownAccount ?? undefined);
  // null until a read answered: after a first read that failed, which PCs the account has is not known
  const pcs = useMemo(() => shownAccount === null || listed?.value === undefined ? null : myPcs(listed.value, [], { now: accountNow() }), [shownAccount, listed]);
  const methodsRead = useAccountList(methodList, shownAccount ?? undefined);
  const methods = methodsRead?.value ?? null;
  /** why a change failed, else that the last load could not read the lists, until they were read since */
  const accountError = view.kind !== "signed-in" ? null
    : view.error ?? (view.unread && unreached(listed, methodsRead) ? t("The account service could not be reached. The PCs this device is paired with still work.") : null);
  const fallback: AccountProvider[] = bridge ? desktopProviders(bridge) : ["github"];
  const [offer, setOffer] = useState<OfferedProviders | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  /** the in_use line addMethod showed: its steps link shows only while that exact line is the error */
  const [inUseShown, setInUseShown] = useState<string | null>(null);
  /** a change to the ways in that waits for a fresh sign-in (403 reauth_required) */
  const [reauth, setReauth] = useState<{ action: "add" | "remove"; provider: AccountProvider; session: AccountSession } | { action: "delete"; provider: AccountProvider; deletion: Deletion } | null>(null);
  /**
   * Delete account was pressed once, for this sign-in: the same button now asks, says what goes, and its second press
   * deletes this sign-in's account alone. A sign-out, a sign-in or another account shown drops the question.
   */
  const [deleteAsked, setDeleteAsked] = useState<AccountSession | null>(null);
  /** bumped when the question is dropped (Manage account closed): a press whose sign-in read is still out then asks nothing */
  const deleteAsks = useRef(0);
  /**
   * The delete confirmed here, until it ends: a sign-out or a sign-in ends it, and every step of it after a wait (the
   * sign-in again, the delete after it, what is drawn) goes on only while it is still this one.
   */
  const deletion = useRef<Deletion | null>(null);
  const [deleteOut, setDeleteOut] = useState<Deletion | null>(null);
  /** why the last delete was refused, said beside Delete account wherever it is drawn, for the account it was asked for */
  const [deleteFailed, setDeleteFailed] = useState<{ readonly account: string; readonly message: string } | null>(null);
  const reauthShown = reauth !== null && view.kind === "signed-in" && sameSignIn(view.session, reauth.action === "delete" ? reauth.deletion.session : reauth.session) ? reauth : null;
  const deviceSignIn = useRef<AbortController | null>(null);
  /**
   * The sign-in that just finished on this screen, whether the button pressed for it said it adds this PC, and
   * when it finished, until Add this PC takes it: only a sign-in whose button said so adds the PC by itself, and
   * only for `SIGNED_IN_RETRY_MS`: one left untaken is none that just finished.
   */
  const signedInHere = useRef<(SignedInHere & { readonly at: number }) | null>(null);
  const takeSignedInHere = useCallback((): SignedInHere | null => {
    const fresh = signedInHere.current;
    signedInHere.current = null;
    return fresh !== null && Date.now() < fresh.at + SIGNED_IN_RETRY_MS ? { account: fresh.account, adds: fresh.adds } : null;
  }, []);
  const startedProvider = useRef<DeviceSignInProvider | null>(null);
  const service = bridge?.service ?? pcService;
  const fallbackKey = fallback.join(",");
  useEffect(() => {
    if (service === null) return;
    return probeUntilReachable(async (live) => {
      let reachable = true;
      const probe = reachabilityProbe((answer) => { reachable = answer; if (live()) setUnreachable(!answer); });
      try {
        const offered = await offeredProviders(service, fallbackKey.split(",") as AccountProvider[], { fetch: probe });
        if (live()) setOffer(offered);
      } catch (error) {
        console.warn("Ovis: the account service's sign-ins could not be read", error instanceof Error ? error.name : error);
      }
      return reachable;
    });
  }, [service, fallbackKey, recheck]);
  /** the desktop app and the PC's own window come back over loopback with any provider; another window only through a device flow */
  const providers: AccountProvider[] = bridge !== null || ownRedirect ? offer?.providers ?? fallback : offer?.device ?? ["github"];
  const linkPage = bridge === null && pcService !== null && ownRedirect === null && (offer?.page.length ?? 0) > 0;
  // bumped by a sign-out and on unmount: a load still waiting for the account's PCs then shows nothing
  const loads = useRef(0);
  /** the load under way, by its number in `loads`; null while none is */
  const loading = useRef<number | null>(null);

  const load = useCallback(async function read(): Promise<void> {
    const generation = loading.current = ++loads.current;
    try {
      const service = indexedAccountService;
      const session = await service.session();
      if (session === undefined) signedInHere.current = null;
      if (loads.current !== generation) return;
      if (session === undefined) setView({ kind: "signed-out", error: null });
      else {
        setView({ kind: "signed-in", provider: session.provider, account: session.account, session, limits: null, error: null, unread: false });
        void accountLimitsOf(service, session).then((limits) => {
          if (loads.current !== generation || limits === null) return;
          setView((current) => current.kind === "signed-in" && current.account === session.account ? { ...current, limits } : current);
        });
      }
      // signed out too, where it asks the service nothing: the lists then say when another tab signs in
      const lists = await Promise.all([pcList.read(), methodList.read()]);
      if (loads.current !== generation) return;
      const [pcs, methods] = lists;
      if (lists.some((list) => list?.session !== undefined && (session === undefined || !sameSignIn(list.session, session)))) void read();
      else if (session === undefined) return;
      // a sign-in that ended is none that just finished: one stored again later (another tab) adds nothing by itself
      else if (pcs === SIGNED_OUT || methods === SIGNED_OUT) {
        signedInHere.current = null;
        setView({ kind: "signed-out", error: t("Your sign-in ended. Sign in again to see every PC of your account.") });
      }
      else if (unreached(pcs, methods)) setView((current) => current.kind === "signed-in" ? { ...current, unread: true } : current);
    } finally { if (loading.current === generation) loading.current = null; }
  }, [t, pcList, methodList]);

  const recheckAccount = useEffectEvent(() => {
    switch (view.kind) {
      case "device-code":
      case "signing-in": return;
      case "loading":
      case "signed-out":
      case "signed-in": if (offered) void load(); return;
      default: view satisfies never;
    }
  });
  useEffect(() => { recheckAccount(); }, [offered, load, recheck]);
  // the lists hear of a sign-in or a sign-out in another tab (accountLists.ts): this section is then read for the one stored now
  const listedAccount = useListedAccount(pcList);
  const followSignIn = useEffectEvent(() => {
    // a load under way reads those lists itself, and ends with what they say
    if (listedAccount === undefined || loading.current === loads.current) return;
    if (view.kind === "signed-in" ? view.account !== listedAccount : view.kind === "signed-out" && listedAccount !== null) recheckAccount();
  });
  useEffect(() => { followSignIn(); }, [listedAccount]);
  // a sign-out or a deleted account takes Manage account's sheet with it; a sign-in again for this account (to add or
  // remove a way in) keeps it, so the step it asks for next shows where it was asked
  // and another account shown here (a sign-in that ended as someone else) never gets the sheet without asking
  useEffect(() => {
    if (view.kind === "signed-out" || (shownAccount !== null && managedAccount !== null && shownAccount !== managedAccount)) setManagedAccount(null);
  }, [view.kind, shownAccount, managedAccount]);
  /** the sheet is drawn for the account it was opened for, never while a search shows the rows on the page */
  const managing = managedAccount !== null && shownAccount === managedAccount && !searching;
  const rowProvider = view.kind === "signed-in" ? view.provider : view.kind === "signed-out" ? null : undefined;
  useEffect(() => { if (rowProvider !== undefined) noteAccountRow(rowProvider); }, [rowProvider]);
  useEffect(() => {
    const signedIn = view.kind === "signed-in" ? view : null;
    onAccount?.({ signedIn: signedIn !== null, account: signedIn?.account ?? null, pcs, provider: signedIn?.provider ?? null,
      noPcs: pcs?.length === 0 && accountError === null, reachable: !unreachable,
      loading: offered && view.kind === "loading" });
  }, [onAccount, view, pcs, accountError, unreachable, offered]);
  // closing Settings ends a device sign-in still waiting: its session is then never kept
  useEffect(() => () => { deviceSignIn.current?.abort(); loads.current++; }, []);
  // the link page's one button says what it leads to, only where the sign-in does add the PC: one in no account,
  // with its relay on (the sign-in never turns it on), to a browser that drives it (a watching one lists nothing).
  // What the button says at the press is what the sign-in does (`signIn`), so words read a moment ago never add
  // the PC behind a plain "Sign in"; they follow the relay, which its switch in the same fold turns on and off:
  // read again every few seconds while the page shows, at once when it shows again, and when Settings asks (`recheck`).
  const signedOut = view.kind === "signed-out";
  const [addsPc, setAddsPc] = useState(false);
  useEffect(() => {
    if (!(linkPage || ownRedirect) || !signedOut) return;
    let live = true;
    /** whether this PC is in no account and this browser drives it; null until both were read */
    let addable: boolean | null = null;
    let reading = false;
    const read = (): void => {
      if (reading || pageHidden()) return;
      reading = true;
      within(ANSWER_MS, (async (): Promise<boolean> => {
        const [facts, relay] = await Promise.all([
          addable ?? Promise.all([thisPcInNoAccount(), fetchBridgeHealth()]).then(([none, { auth }]) => none && auth?.role !== "watch"),
          fetchRelay(),
        ]);
        addable = facts;
        return facts && relay.phase !== "off";
      })()).then((adds) => { if (live) setAddsPc(adds); }, (error: unknown) => {
        warned("Ovis: whether a sign-in adds this PC could not be read")(error);
        if (live) setAddsPc(false);
      }).finally(() => { reading = false; });
    };
    read();
    const timer = setInterval(read, ADDED_POLL_MS);
    document.addEventListener("visibilitychange", read);
    return () => { live = false; clearInterval(timer); document.removeEventListener("visibilitychange", read); };
  }, [linkPage, ownRedirect, signedOut, recheck]);
  // the account service rings every device of the account when a way in is added by its email or taken back: the ring
  // brings the app to the front, where the ways in are read again
  useEffect(() => {
    if (shownAccount === null) return;
    const read = (): void => { if (!pageHidden()) void methodList.read(); };
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", read);
    return () => { window.removeEventListener("focus", read); document.removeEventListener("visibilitychange", read); };
  }, [shownAccount, methodList]);
  useSettlingDeadline(methods?.identities);

  if (!offered) return null;

  const cancelDeviceSignIn = (): void => {
    deviceSignIn.current?.abort();
    deviceSignIn.current = null;
  };

  const failureText = (error: unknown, provider: AccountProvider | null): string => {
    const name = provider === null ? null : PROVIDER_NAMES[provider];
    if (error instanceof AccountServiceError && error.code === "identity_exists" && name !== null) return t("Your account already signs in with {provider}.", { provider: name });
    if (!(error instanceof SignInError)) return t("The sign-in did not finish. Try again.");
    switch (error.code) {
      case "denied": return name === null ? t("The sign-in was refused.") : t("{provider} refused the sign-in.", { provider: name });
      case "expired": return t("The code expired. Sign in again to get a new one.");
      case "unsupported": return t("This account service can't sign in a browser on this PC yet.");
      case "in_use": return name === null
        ? t("This sign-in already belongs to another Ovis account. Nothing was changed.")
        : t("This {provider} account is linked to another Ovis account. Take {provider} off that account first, then you can add it here.", { provider: name });
      case "no_sign_in": return t("The sign-in did not finish. Try again.");
      case "email_unavailable": return t("Could not check your email. Try again.");
    }
  };

  const signInWithCode = (pcServiceOrigin: string, provider: DeviceSignInProvider, store: AccountStore = indexedAccountStore): Promise<AccountSession> => {
    cancelDeviceSignIn();
    const controller = new AbortController();
    deviceSignIn.current = controller;
    setView({ kind: "device-code", provider, userCode: null, verificationUri: "", verificationUriComplete: null });
    startedProvider.current = null;
    return (async () => {
      const requester = { label: thisDeviceLabel(), os: deviceOs(navigator.userAgent, navigator.maxTouchPoints ?? 0) };
      const started = provider === "ovis"
        ? await startLinkPageSignIn({ service: pcServiceOrigin, store, requester, emailLink: offer?.emailLink === true }, offer?.device[0] ?? "github")
        : await startDeviceSignIn({ service: pcServiceOrigin, store, provider, requester, emailLink: offer?.emailLink === true });
      controller.signal.throwIfAborted();
      startedProvider.current = started.provider;
      setView({ kind: "device-code", provider: started.provider, userCode: started.userCode, verificationUri: started.verificationUri, verificationUriComplete: started.verificationUriComplete });
      return started.finish(controller.signal);
    })().finally(() => { if (deviceSignIn.current === controller) deviceSignIn.current = null; });
  };

  /**
   * Runs one provider's sign-in the way this page can; null when it cannot here. `viaLinkPage`: the
   * link page, where the person picks GitHub or Google; a sign-in again for this same account passes
   * false, so it stays with the provider the account signed in with.
   */
  /** `store`: where the sign-in is kept; a sign-in again to delete holds it back (deleteAccount.ts, holdingSessionStore) */
  const runSignIn = (provider: AccountProvider, options: { readonly viaLinkPage?: boolean; readonly store?: AccountStore } = {}): Promise<AccountSession> | null => {
    const { viaLinkPage = linkPage, store = indexedAccountStore } = options;
    if (bridge !== null) return desktopSignIn(provider, bridge, store);
    if (pcService === null) return null;
    if (ownRedirect) {
      cancelDeviceSignIn();
      const controller = new AbortController();
      deviceSignIn.current = controller;
      setView({ kind: "signing-in" });
      // held back until it is known not to be cancelled: a sign-in finished after Cancel is never kept
      return ownWindowSignIn(provider, { service: pcService, redirect: ownRedirect, store: holdingSessionStore(store), signal: controller.signal,
        blocked: (link) => setView({ kind: "signing-in", link }) })
        .then(async (session) => {
          if (!await AccountService.storeSignIn(store, session, { wanted: () => !controller.signal.aborted })) {
            try {
              await AccountService.revokeSession(session);
            } catch (error) {
              if (!controller.signal.aborted) throw error;
              console.warn("Ovis: the cancelled sign-in could not be revoked");
            }
            controller.signal.throwIfAborted();
            throw new SignedOutError();
          }
          return session;
        })
        .finally(() => { if (deviceSignIn.current === controller) deviceSignIn.current = null; });
    }
    if (viaLinkPage) return signInWithCode(pcService, "ovis", store);
    return isDeviceProvider(provider) ? signInWithCode(pcService, provider, store) : null;
  };

  /**
   * `addsPc`: what the button pressed said. Only a press of "Sign in and add this PC" adds the PC with the
   * sign-in; a provider's own button, and the desktop app's, say nothing of it, so their sign-in adds nothing
   * and Add this PC offers its button.
   */
  const signIn = (provider: AccountProvider, addsPc = false): void => {
    deletion.current = null;
    setDeleteAsked(null);
    setReauth(null);
    if (bridge !== null) setView({ kind: "signing-in" });
    runSignIn(provider)?.then(async (session) => {
      // this sign-in, and no other, is the one that just finished here (AddThisPc): it adds the PC without a
      // second press only when its button said it would
      signedInHere.current = { account: session.account, adds: addsPc, at: Date.now() };
      // the desktop app's sign-in registers a key of its own, as the phone app's and a browser's do: its window opens
      // the account's PCs with it (lib/account/browserPcs.ts). The service takes it only within ten minutes of the sign-in; a key
      // that could not be kept (storage full) leaves the sign-in as it is, and the sidebar's next read asks again
      if (bridge !== null) await trySignInKey(indexedAccountStore, indexedAccountService, session, thisDeviceLabel())
        .catch((error: unknown) => { console.warn("Ovis: this sign-in's key was not registered", error instanceof Error ? error.name : error); });
      return load();
    }, (error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.warn("Ovis: the sign-in did not finish", error instanceof SignInError ? error.code : error instanceof Error ? error.name : error);
      const started = startedProvider.current;
      const named = bridge === null && pcService !== null && linkPage ? (started === null || started === "ovis" ? null : started) : provider;
      setView({ kind: "signed-out", error: failureText(error, named) });
    });
  };

  const needsReauth = (error: unknown): boolean => error instanceof AccountServiceError && error.code === "reauth_required";

  /**
   * Adds `provider` to the signed-in account on purpose, from the desktop app only: a link goes
   * through a redirect sign-in, never a device code someone else could have typed.
   */
  const addMethod = async (provider: AccountProvider, session = view.kind === "signed-in" ? view.session : undefined): Promise<void> => {
    if (session === undefined || bridge === null) return;
    cancelDeviceSignIn();
    const controller = new AbortController();
    deviceSignIn.current = controller;
    setView({ kind: "signing-in" });
    await addOwnSignInMethod(provider, session, { bridge, service: session.service, redirect: ownRedirect ?? null, store: indexedAccountStore,
      signal: controller.signal, blocked: (link) => setView({ kind: "signing-in", link }) })
      .then(() => load(), async (error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        console.warn("Ovis: the sign-in method was not added", error instanceof SignInError || error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
        await load();
        if (needsReauth(error)) { setReauth({ action: "add", provider, session }); return; }
        if (error instanceof SignedOutError) return;
        const message = error instanceof AccountServiceError ? methodRefusalText(t, { action: "add", provider, code: error.code }) : failureText(error, provider);
        setInUseShown(error instanceof SignInError && error.code === "in_use" ? message : null);
        setView((current) => current.kind === "signed-in" && sameSignIn(current.session, session) ? { ...current, error: message } : current);
      }).finally(() => { if (deviceSignIn.current === controller) deviceSignIn.current = null; });
  };

  const removeMethod = (provider: AccountProvider, session = view.kind === "signed-in" ? view.session : undefined): void => {
    if (session === undefined) return;
    indexedAccountService.forSignIn(session).removeIdentity(provider).then(() => load(), (error: unknown) => {
      console.warn("Ovis: the sign-in method was not removed", error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
      if (needsReauth(error)) { setReauth({ action: "remove", provider, session }); return; }
      if (error instanceof SignedOutError) { void load(); return; }
      const message = error instanceof AccountServiceError && error.code === "last_identity"
        ? t("Add another way to sign in before removing this one.") : t("The sign-in method could not be removed. Try again.");
      setView((current) => current.kind === "signed-in" && sameSignIn(current.session, session) ? { ...current, error: message } : current);
    });
  };

  /**
   * The service wants a sign-in from the last ten minutes to change the ways in: sign in again
   * with the method this device uses, then repeat the change, on the same account only.
   */
  const signInAgain = (): void => {
    if (reauthShown === null || view.kind !== "signed-in") return;
    const { action, provider } = reauthShown;
    const { session: from, provider: current } = view;
    const resumed = reauthShown.action === "delete" ? reauthShown.deletion : null;
    if (resumed !== null && deletion.current !== resumed) return;
    setReauth(null);
    // a sign-in again for the same account is none that adds the PC: one left untaken does not outlive it either
    signedInHere.current = null;
    runSignIn(current, { viaLinkPage: false, store: holdingSessionStore(indexedAccountStore) })?.then(async (session) => {
      const goesOn = session.account === from.account && await installSignInAgain(indexedAccountStore, from, session, () => deletion.current === resumed);
      if (!goesOn) {
        if (deletion.current === resumed) deletion.current = null;
        await AccountService.revokeSession(session);
      }
      await load();
      if (!goesOn || deletion.current !== resumed) return;
      const stored = await indexedAccountService.session();
      if (stored === undefined || !sameSignIn(stored, session) || deletion.current !== resumed) return;
      switch (action) {
        case "add": void addMethod(provider, session); return;
        case "remove": removeMethod(provider, session); return;
        case "delete": if (resumed !== null) runDelete(resumed, session); return;
        default: action satisfies never;
      }
    }).catch(async (error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return;
      console.warn("Ovis: the sign-in did not finish", error instanceof SignInError ? error.code : error instanceof Error ? error.name : error);
      await load();
      if (error instanceof SignedOutError) return;
      setView((now) => now.kind === "signed-in" && sameSignIn(now.session, from) ? { ...now, error: failureText(error, current) } : now);
    });
  };

  /** The first press of Delete account: asks, for the sign-in stored now, when that is the account this section shows. */
  const askDelete = (): void => {
    if (deleteOut !== null) return;
    setReauth(null);
    setDeleteFailed(null);
    const ask = ++deleteAsks.current;
    void indexedAccountService.session().then((session) => {
      if (ask !== deleteAsks.current) return;
      // another tab signed out, or in as someone else: the section reads what is stored now instead of asking
      if (session === undefined || view.kind !== "signed-in" || session.account !== view.account) { void load(); return; }
      setDeleteAsked(session);
    }, (error: unknown) => console.warn("Ovis: the sign-in could not be read", error instanceof Error ? error.name : error));
  };

  /**
   * Deletes the account of `session`, the sign-in the question was asked for or a sign-in again to its account
   * (lib/account/deleteAccount.ts): one stored meanwhile (another tab) is never touched, and the section then reads
   * it. The service wants a sign-in from the last ten minutes, as for a change to the ways in.
   */
  /** The confirming press: one delete, for the sign-in the question was asked for. */
  const confirmDelete = (asked: AccountSession): void => {
    if (deleteOut !== null) return;
    const mine: Deletion = { session: asked };
    deletion.current = mine;
    runDelete(mine, asked);
  };

  /** One step of `mine`: deletes with `session` (its own sign-in, or a sign-in again to its account), while it is still on. */
  const runDelete = (mine: Deletion, session: AccountSession): void => {
    setDeleteAsked(null);
    setDeleteOut(mine);
    const service = indexedAccountService;
    void deleteAccount({ service, accountStore: indexedAccountStore, session }).finally(() => {
      setDeleteOut((out) => out === mine ? null : out);
    }).then(() => {
      // called off by a sign-out or a sign-in meanwhile: what that began is left be
      if (deletion.current !== mine) return;
      deletion.current = null;
      cancelDeviceSignIn();
      // a PC that waited to be added under the deleted account waits no longer
      keepAddPcWaiting(null);
      signedInHere.current = null;
      loads.current++;
      setReauth(null);
      // a sign-in that took the deleted one's place while the delete was out stays (deleteAccount.ts): it is shown
      void service.session().then((stored) => {
        if (stored !== undefined) { void load(); return; }
        // a load that heard of the sign-in's end says less than this does
        loads.current++;
        setView((current) => current.kind === "signed-in" && current.account !== session.account ? current : { kind: "signed-out", error: null, notice: t("Your account was deleted.") });
      }, () => { void load(); });
    }, (error: unknown) => {
      if (deletion.current !== mine) return;
      console.warn("Ovis: the account was not deleted", error instanceof AccountServiceError ? error.code : error instanceof Error ? error.name : error);
      // the delete goes on only through the prompt to sign in again, which carries it
      if (needsReauth(error)) { setReauth({ action: "delete", provider: session.provider, deletion: mine }); return; }
      deletion.current = null;
      if (error instanceof SignedOutError) { void load(); return; }
      setDeleteFailed({ account: session.account, message: error instanceof AccountServiceError && error.code === "subscription_active"
        ? t("Cancel your subscription first, then delete the account.")
        : error instanceof AccountServiceError && error.code === "method_settling" && error.until !== null ? availableFrom(t, currentLocale(), error.until)
        : t("The account could not be deleted. Try again.") });
    });
  };

  const signOut = (): void => {
    void indexedAccountStore.get("session").then(endSignIn, () => endSignIn());
  };
  /** Ends `asked`'s sign-in (the stored one when none is named): another sign-in that took its place stays. */
  const endSignIn = (asked?: AccountSession): void => {
    deletion.current = null;
    setDeleteAsked(null);
    setDeleteFailed(null);
    setReauth(null);
    cancelDeviceSignIn();
    // a PC that waited to be added under this sign-in waits no longer under the next one
    keepAddPcWaiting(null);
    signedInHere.current = null;
    loads.current++;
    void (asked === undefined ? indexedAccountService : indexedAccountService.forSignIn(asked)).signOut()
      .catch((error: unknown) => console.warn("Ovis: the account service did not confirm the sign-out", error instanceof Error ? error.name : error))
      // the lists have heard of it by then, and a sign-in begun since is not this one's to take away
      .finally(() => setView((current) => current.kind === "signed-in" && (asked === undefined || sameSignIn(current.session, asked)) ? { kind: "signed-out", error: null } : current));
  };

  /** the question Delete account asked, while the account it was asked for is the one shown */
  const asked = view.kind === "signed-in" && deleteAsked?.account === view.account ? deleteAsked : null;

  const signInParts = (
    <>
      {view.kind === "signed-out" && ownRedirect !== undefined && (
        <div className="settings-item" data-offer={offer === null ? "build" : "service"}>
          {linkPage
            ? (
              <div className="account-sign-in">
                <button type="button" className="btn btn-primary account-provider relative inline-flex h-auto min-h-[var(--touch-target)] w-full min-w-0 items-center justify-center px-[calc(var(--space-4)+var(--icon-size)+var(--space-2))] py-2 text-center leading-[var(--lh-tight)] font-medium whitespace-normal wrap-anywhere [@media(max-width:240px)]:ps-[calc(var(--space-3)+var(--icon-size)+var(--space-2))] [@media(max-width:240px)]:pe-3" data-provider="ovis" onClick={() => signIn("github", addsPc)}>{addsPc ? t("Sign in and add this PC") : t("Sign in")}</button>
                {view.notice !== undefined && view.error === null && <p className="account-fineprint account-notice mt-4 mb-0 text-xs leading-[var(--lh-base)] text-balance wrap-anywhere text-text-dim [&_a]:text-inherit [&_a]:underline [&_a]:underline-offset-[0.15em]" role="status">{view.notice}</p>}
                {view.error !== null && <p className="account-error" role="alert">{view.error}</p>}
              </div>
            )
            : (
              <>
                {ownRedirect && addsPc && <p className="settings-description">{t("Signing in adds this PC to your account.")}</p>}
                <AccountSignIn onSignIn={(provider) => signIn(provider, Boolean(ownRedirect) && addsPc)} error={view.error} notice={view.notice ?? null} providers={providers} />
              </>
            )}
        </div>
      )}
      {view.kind === "signing-in" && (
        <SettingsRow label={t("Signing in…")} description={t("Finish signing in in your browser.")}>
          {ownRedirect ? (
            <>
              {view.link !== undefined && <ExternalLink kind="sign-in" className="btn btn-primary" href={view.link}>{t("Open the sign-in page")}</ExternalLink>}
              <button type="button" className="btn" onClick={() => { cancelDeviceSignIn(); void load(); }}>{t("Cancel")}</button>
            </>
          ) : null}
        </SettingsRow>
      )}
      {view.kind === "device-code" && (
        <div className="settings-item account-device flex flex-col gap-2">
          {view.userCode === null
            ? <p className="settings-description" role="status">{t("Signing in…")}</p>
            : view.provider === "ovis"
              ? (
                <>
                  <p className="settings-description">{t("On any device, open {address} and enter this code, then continue with {providers}. Enter it only if you started this sign-in on this page.", { address: linkAddress(view.verificationUri), providers: providerChoice(currentLocale(), offer !== null && offer.page.length > 0 ? offer.page : offer?.device ?? ["github"]) })}</p>
                  {view.verificationUriComplete !== null && <QrCode value={view.verificationUriComplete} label={t("QR code of the sign-in page with this code filled in")} />}
                  <output className="account-device-code font-mono text-pairing font-semibold tracking-[var(--tracking-code)] text-text-strong select-all" aria-live="polite">{view.userCode}</output>
                  <p className="settings-description" role="status">{t("Waiting for the sign-in…")}</p>
                </>
              )
              : (
                <>
                  <p className="settings-description">{t("Open {provider} and enter this code. Enter it only if you started this sign-in on this page.", { provider: PROVIDER_NAMES[view.provider] })}</p>
                  <output className="account-device-code font-mono text-pairing font-semibold tracking-[var(--tracking-code)] text-text-strong select-all" aria-live="polite">{view.userCode}</output>
                  <p className="settings-description" role="status">{t("Waiting for {provider}…", { provider: PROVIDER_NAMES[view.provider] })}</p>
                </>
              )}
          <div className="account-device-actions flex flex-wrap gap-2">
            {view.userCode !== null && (
              <ExternalLink kind="sign-in" className="btn btn-primary" href={view.verificationUri}>
                {view.provider === "ovis" ? t("Open the sign-in page") : t("Open {provider}", { provider: PROVIDER_NAMES[view.provider] })}
              </ExternalLink>
            )}
            <button type="button" className="btn" onClick={() => { cancelDeviceSignIn(); void load(); }}>{t("Cancel")}</button>
          </div>
        </div>
      )}
    </>
  );

  const whereToDelete = t("To delete your account, use the Ovis phone app, the desktop app or app.ovis.sh.");
  const deleteSays = asked !== null
    ? <span role="status" data-testid="delete-account-says">{t("This deletes your Ovis account for good: your sign-in methods, your list of PCs and your plan. It cannot be undone. Devices stay paired with your PCs until you revoke them on each PC. A subscription that still renews has to be cancelled first.")}</span>
    : null;
  const deleteActions = (
    <>
      <button type="button" className={asked !== null ? "btn btn-danger" : searching ? "btn" : "account-delete-link list-none self-start cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-xs text-text-dim hover:enabled:text-text-strong forced-colors:border [&::-webkit-details-marker]:hidden"} data-action="delete-account" data-confirm={asked !== null ? "delete-account" : undefined}
        disabled={deleteOut !== null} aria-busy={deleteOut !== null ? "true" : undefined}
        onClick={() => { if (asked !== null) confirmDelete(asked); else askDelete(); }}>{asked !== null ? t("Delete account for good?") : t("Delete account")}</button>
      {asked !== null && <button type="button" className="btn btn-ghost" onClick={() => setDeleteAsked(null)}>{t("Cancel")}</button>}
    </>
  );
  const plan = view.kind === "signed-in" && view.limits !== null && pcs !== null ? formatAccountLimits(t, view.limits, pcs.filter((pc) => pc.listed).length) : null;
  const deleteRefused = view.kind === "signed-in" && deleteFailed?.account === view.account ? deleteFailed.message : null;
  // a way in still settling may not delete the account: the ways in say from when
  const settling = view.kind === "signed-in" && methods !== null ? settlingUntil(methods.identities, view.provider, Date.now()) : null;
  const deleteParts = view.kind === "signed-in" && settling === null && (
    <>
      {/* A PC's own page in a browser signs in with a device code or the link page, whose sign-in the service never lets
          delete the account (web_sign_in_required): it says where to delete instead. */}
      {searching
        ? bridge === null
          ? <SettingsRow label={t("Delete account")} description={whereToDelete}>{null}</SettingsRow>
          : <SettingsRow label={t("Delete account")} description={deleteSays ?? undefined}>{deleteActions}</SettingsRow>
        : bridge === null
          ? (
            <details className="settings-item account-delete">
              <summary className="account-delete-link list-none self-start cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-xs text-text-dim hover:text-text-strong forced-colors:border [&::-webkit-details-marker]:hidden">{t("Delete account")}</summary>
              <p className="settings-description">{whereToDelete}</p>
            </details>
          )
          : (
            <div className="settings-item account-delete">
              {deleteSays !== null && <p className="settings-description">{deleteSays}</p>}
              <div className="account-delete-actions flex flex-wrap items-center gap-2">{deleteActions}</div>
            </div>
          )}
      {deleteRefused !== null && <p className="settings-condition" role="alert">{deleteRefused}</p>}
      {reauthShown?.action === "delete" && (
        <div className="settings-item account-reauth flex flex-col items-start gap-2" role="alert">
          <p className="settings-description">{t("To delete your account, sign in again with {provider} first.", { provider: PROVIDER_NAMES[view.provider] })}</p>
          <button type="button" className="btn btn-primary" onClick={signInAgain}>{t("Sign in again")}</button>
        </div>
      )}
    </>
  );

  const errorLine = accountError !== null && <p className="settings-condition" role="alert">{accountError}{accountError === inUseShown && <> <InUseSteps /></>}</p>;
  const methodsPart = view.kind === "signed-in" && methods !== null && (
    <AccountMethods methods={methods.identities} history={methods.history} current={view.provider}
      offered={bridge === null ? [] : providers} hint={bridge === null ? t("Add another way to sign in from the Ovis desktop app.") : undefined}
      onAdd={(provider) => void addMethod(provider)} onRemove={(provider) => removeMethod(provider)}>
      {reauthShown !== null && reauthShown.action !== "delete" && (
        <div className="account-reauth flex flex-col items-start gap-2" role="alert">
          <p className="settings-description">{bridge === null
              // a sign-in again stays with this account's provider, at its own device page, never the link page's choice
              ? t("To change how you sign in, sign in again with {provider} on its own sign-in page first.", { provider: PROVIDER_NAMES[view.provider] })
              : t("To change how you sign in, sign in again with {provider} first.", { provider: PROVIDER_NAMES[view.provider] })}</p>
          {(bridge !== null || isDeviceProvider(view.provider)) && <button type="button" className="btn btn-primary" onClick={signInAgain}>{t("Sign in again")}</button>}
        </div>
      )}
    </AccountMethods>
  );

  // nothing is known before the first read answers: no empty card (Settings → PCs & devices holds the row's place)
  if (view.kind === "loading") return null;
  // signed out where the relay tab signs in: no card here, only why the last sign-in ended
  if (signInElsewhere && !unreachable && view.kind === "signed-out") {
    const said = view.kind === "signed-out" ? view.error ?? view.notice ?? null : null;
    return said === null ? null : <p className="settings-item settings-hint" role="status">{said}</p>;
  }

  return (
    <SettingsGroup {...(view.kind === "signed-in" ? {} : { title: t("Account") })} section="account" keepNote note={view.kind === "signed-out" ? t("Sign in to use this PC from your phone and your other PCs.|account group") : undefined}>
      {signInParts}
      {view.kind === "signed-in" && (
        <>
          {/* who is signed in, on one line: the account's id is shown nowhere (G-106) */}
          <AccountHead provider={view.provider} plan={searching ? plan : null} onSignOut={signOut} {...(searching ? {} : { onManage: () => setManagedAccount(view.account) })} />
          {ownRedirect && accountCheck?.pcs.browserSignInId === null && accountCheck.account === view.account && !watching && (
            <div className="settings-item">
              <p>{t("Sign in again to connect to your other PCs.")}</p>
              <button className="btn btn-primary" type="button" onClick={() => signIn(view.provider)}>{t("Sign in again")}</button>
            </div>
          )}
          {/* while a search runs the account's rows are the group's own; otherwise they wait in Manage account's sheet */}
          {searching && <>{methodsPart}{deleteParts}</>}
          {managing && (
            <ManageAccountSheet account={view.account} onClose={() => { setManagedAccount(null); deleteAsks.current++; setDeleteAsked(null); }}>
              {methodsPart}
              {plan !== null && <div className="settings-row account-plan-row flex items-center justify-between gap-2"><span className="settings-label">{t("Plan|account plan")}</span><span className="account-plan text-xs tabular-nums text-text-dim">{plan}</span></div>}
              <AccountManageLists key={view.account} account={view.account} watching={watching} settling={settling !== null} onSignedOut={() => void load()} />
              {deleteParts}
              {/* a change made in the sheet says why it failed in the sheet */}
              {errorLine}
            </ManageAccountSheet>
          )}
          {!signInElsewhere && <AddThisPc signedInHere={takeSignedInHere} onListed={() => { void load(); }} signInAgain={signInAgainWith(bridge, service, ownRedirect)} {...(opensAll === undefined ? {} : { opensAll })} />}
          {pcs !== null && onAccount === undefined && <div className="settings-item"><AccountPcList pcs={pcs} /></div>}
          {!managing && errorLine}
        </>
      )}
    </SettingsGroup>
  );
}

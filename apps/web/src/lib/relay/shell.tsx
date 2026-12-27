// allow: SIZE_OK - One state-machine closure shares attempt ownership across connection, cancellation and admission handlers.
import { createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { encodeOffer, type RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { RelayShell } from "../../components/RelayShell.tsx";
import { withAccountDevice } from "../../../../../next/bridge/lib/account/accountDevice.ts";
import { directoryProbeTargets } from "../../../../../next/bridge/lib/account/myPcs.ts";
import { keptAbsence, keptOpenFailure } from "./keptPcFacts.ts";
import { knownPcs } from "../account/knownPcs.ts";
import { t } from "../i18n.ts";
import { sameSignIn } from "../../../../../packages/account/service-wire.ts";
import { indexedAccountStore, type AccountProvider, type AccountSession, type PendingPairing, type SignInKey } from "../../../../../packages/account/store.ts";
import { SIGN_IN_MS, signInReturn } from "../../../../../packages/account/signin.ts";
import { APP_BACK_EVENT, inNativeApp } from "../../../../../next/bridge/lib/nativeApp.ts";
import { thisDeviceLabel } from "../../../../../next/bridge/lib/phone.ts";
import { registerPendingPush } from "../../../../../next/bridge/lib/push.ts";
import { alertPrefs, loadSettings, SettingsProvider } from "../settings.ts";
import { readAlertFilters, withAlertFilters } from "../../../../../next/bridge/lib/alertFilters.ts";
import { onLazyChunkFailure } from "../lazyChunk.ts";
import { serverScopePath } from "../../../../../next/bridge/lib/shellMode.ts";
import { takeEntryUrl, watchNavigation } from "./boot.ts";
import { nativeDirectSocket, nativeDirectTailnet } from "../../../../../next/bridge/lib/relay/directSocket.ts";
import { enrollmentOf, indexedDeviceStore, indexedPendingPush, type RelayDevice, type SavedDevice } from "../../../../../next/bridge/lib/relay/device.ts";
import { pcRemoval, readRemovals } from "../../../../../next/bridge/lib/relay/removedPcs.ts";
import { signInEntry, forgedOffer, iosBrowserTab, keyMismatch, offerOf, shellEntry, oldDashboardHash, type AccountView, type Attempt, type RelayShellMount, type RelayShellState } from "../../../../../next/bridge/lib/relay/shellState.ts";
import { LOCAL_MACHINE } from "../../../../../packages/protocol/machines.ts";
import type { TelemetryOpenWay } from "../../../../../packages/protocol/telemetry.ts";
import { usageCounters } from "../usageCounters.ts";
import { clearPcRefusal } from "../../../../../next/bridge/lib/relay/pcRefusals.ts";
import { openRelayTransport, type RelayTransport } from "../../../../../next/bridge/lib/relay/transport.ts";
import { currentOtherPcs, otherPcId } from "./otherPcs.ts";
import { refreshAccountPeers } from "./removalRefresh.ts";
import { createAccountController } from "./accountController.ts";
import { pairingSubject, endPairingSubject, prepareHandoff, takeHandoff, type PairingHandoff } from "./pairingHandoff.ts";
import { PC_LIST_URL, firstTabVisit, markTabVisited, takeLaunch, goToShell, reloadOnForeignTraversal, returnToList, setShellRoute, shellRoute } from "../../../../../next/bridge/lib/relay/shellRoute.ts";
import { keepShellAccount } from "../account/hostedSignIn.ts";
import { createPcSweep } from "./pcSweepOpen.ts";
import type { PcFinding, ProbeTarget } from "../../../../../next/bridge/lib/relay/pcStatus.ts";
import { accountLaunchOff } from "../../../../../next/bridge/lib/relay/pcOpenability.ts";
import { ACCOUNT_READ_WAIT_MS } from "../../../../../next/bridge/lib/relay/pcHub.ts";
import { PAGE_LEAVING_EVENT } from "../paneLifetime.ts";
import { createUpdateFlow, loadObservedVersions, observedVersions, reloadPage, freshShellNext, forgetSavedPc } from "./updateFlow.ts";
import { createShellFront } from "./shellFront.ts";
import { saidOff } from "./shellKnownOff.ts";
import { failedByNetwork, NetworkRetry } from "./shellNetworkRetry.ts";
import { createShellFailure } from "./shellFailure.ts";
import { createShellConnect } from "./shellConnect.ts";
import type { LaunchTarget, ShellPorts } from "./shellPorts.ts";
export type { RelayShellMount } from "../../../../../next/bridge/lib/relay/shellState.ts";
declare const __APP_VERSION__: string;
const UNSEEN_KEY_RETRY_MS = 65_000;
const UNSEEN_KEY_TRIES = 5;
export { ACCOUNT_READ_WAIT_MS };

let restored: ((event: PageTransitionEvent) => void) | null = null;

function savedEntryCheck(saved: SavedDevice) {
  return forgedOffer(offerOf(saved)) ? "identity-changed" as const : saved.pending_consent;
}

export async function mountRelayShell(mount: RelayShellMount): Promise<void> {
  const navigatedSinceEntry = mount.navigatedSinceEntry ?? watchNavigation(window);
  const incoming = shellRoute();
  const store = mount.store ?? indexedDeviceStore;
  const decisions = mount.accountStore ?? indexedAccountStore;
  const commanded = incoming.launchedPc !== undefined || incoming.resume === true;
  const claimed = commanded && await takeLaunch(decisions, incoming);
  if (commanded) setShellRoute({ command: undefined, launchedPc: undefined, resume: undefined, ...(!claimed ? { visited: true } : {}) });
  const launchedPc = claimed ? incoming.launchedPc : undefined;
  let lastPc: string | null = null;
  const lastRead = decisions.get("last_pc").then((id) => { lastPc ??= id ?? null; }, () => undefined);
  const kept = mount.kept ?? null;
  await loadObservedVersions(store);
  const open = mount.open ?? openRelayTransport;
  const countOpen = mount.countOpen ?? ((way: TelemetryOpenWay) => usageCounters.countOpenWay(way, LOCAL_MACHINE));
  let openedBy: TelemetryOpenWay | null = null;
  const navigate = mount.navigate ?? ((path: string) => goToShell(path, false));
  const replace = mount.replace ?? mount.navigate ?? ((path: string) => goToShell(path, true));
  const label = mount.label ?? thisDeviceLabel();
  const shellVersion = mount.shellVersion ?? __APP_VERSION__;
  let entry = shellEntry(mount.entryUrl);
  if (commanded && !claimed && entry.serverId !== null && entry.serverId === incoming.launchedPc && entry.offer === null) { replace("/"); return; }
  let entries = 0, frontAt = 0;
  let handoff: PairingHandoff | undefined;
  let transition = 0;
  const sendOffer = async (offer: RelayOffer, data: Omit<PairingHandoff, "digest" | "sent">, send: (path: string) => void): Promise<void> => {
    const loaded = entries, turn = ++transition, owner = account.signedInAs;
    const address = window.location.href;
    const wanted = (): boolean => {
      const now = account.signedInAs;
      return entries === loaded && turn === transition && window.location.href === address && (owner && now ? sameSignIn(owner, now) : owner === now);
    };
    try {
      const id = await prepareHandoff(decisions, offer, { ...data, ...(data.confirmed ? { owner: owner?.sign_in_id ? { account: owner.account, sign_in_id: owner.sign_in_id } : null } : {}) });
      if (!wanted()) return;
      setShellRoute({ handoff: id });
      const link = new URL(encodeOffer(offer, window.location.origin));
      send(link.pathname + link.hash);
    } catch (error) {
      if (wanted()) { left = false; show({ kind: "failed", failure: "pair-unavailable", name: offer.name ?? null, detail: null }); }
      console.warn("Ovis: the pairing handoff could not be saved", error);
    }
  };
  let scoped = entry.serverId !== null;
  const linkedHash = new URL(mount.entryUrl).hash;
  const oldPage = !scoped && oldDashboardHash(linkedHash) && !(linkedHash === "#pcs" && inNativeApp());
  const entryHash = oldPage ? "" : linkedHash;
  const addEntry = !scoped && entryHash === "#add";
  if (!scoped && oldDashboardHash(linkedHash)) window.history.replaceState(window.history.state, "", "/");
  const picked = scoped && entryHash === "#picked";
  if (picked) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  let launching = !scoped && entryHash === "", signedInNow = false, left = false, launched = false, accountLaunch = false;
  let launchCard: RelayShellState | null = null, accountTried = false;
  let waitingPc = false, waitingPcName: string | null = null;
  let launchResumed = false, noneOnline = false;
  let launchAsked: readonly string[] = [];
  if (claimed && incoming.resume && !scoped && entryHash === "") { accountLaunch = true; launchResumed = true; }
  if (restored !== null) window.removeEventListener("pageshow", restored);
  restored = (event: PageTransitionEvent) => { if (event.persisted && left) window.location.reload(); };
  window.addEventListener("pageshow", restored);
  reloadOnForeignTraversal(() => entry.serverId);
  const firstOfTab = firstTabVisit();
  if (scoped) markTabVisited();
  const launchedHere = scoped && (launchedPc === entry.serverId || (firstOfTab && inNativeApp() && !picked));
  const iosTab = iosBrowserTab({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints ?? 0, standalone: "standalone" in navigator && navigator.standalone === true });
  let shell: Root | null = null, app: Root | null = null, transport: RelayTransport | null = null;
  let last: Attempt | null = null, opening: AbortController | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let shown: RelayShellState | null = null;
  let checked = false;
  const enrolling = new Set<RelayTransport>();
  const refusedLinks = new Map<string, unknown>();
  const markedPairings = new Map<string, { older?: RelayDevice }>();
  let frontSteps: AbortController | null = null;
  const linking = new Map<string, Promise<void>>();
  const directSocket = nativeDirectSocket();
  const directTailnet = directSocket ? nativeDirectTailnet() : undefined;
  const pendingPush = mount.pendingPush ?? indexedPendingPush;
  const registerPending = (serverId: string): void => {
    const settings = loadSettings();
    registerPendingPush(serverId, pendingPush, withAlertFilters(alertPrefs(settings), readAlertFilters()), settings.alertsOn).catch((error: unknown) => {
      console.warn("Ovis: the PC did not take this device's new push subscription", error);
    });
  };
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
      if (transport === null || last === null || (event.data as { type?: unknown } | null)?.type !== "push-subscription-change") return;
      registerPending(last.offer.server_id);
    });
  }

  onLazyChunkFailure(() => { if (entry.serverId !== null) void freshShellNext(entry.serverId); });
  const frontUp = (): boolean => app === null && (shown === null || shown.kind === "list" || shown.kind === "empty");
  let accountRead = false;
  let confirming = false;
  let pressed: "unlisted" | "listed" | "own" | undefined;
  let press = 0;
  let unanswered = false;
  let readWait: ReturnType<typeof setTimeout> | undefined;
  let signInFor: PendingPairing | null = null;
  let offered: readonly AccountProvider[] | null = null;
  let scanned: PendingPairing | null = null;
  let refusal: string | null = null;
  let refusalProvider: AccountProvider | null = null;
  const drawnFor = new WeakMap<RelayShellState, AccountSession>();
  let signingIn = false;
  let unpaired: number | null = null;
  const settleKept = async (signInCounts = true): Promise<void> => { if (kept !== null && (await store.list()).length === 0 && (!signInCounts || await account.stored() === undefined)) kept.drop(); };
  let signedInHere = false;
  const accountChanged = async (): Promise<void> => {
    if (account.state?.kind === "signed-in") signedInHere = true;
    else if (signedInHere && account.state?.kind === "signed-out") { signedInHere = false; void settleKept(false); }
    const finished = signingIn && account.state?.kind === "signed-in";
    signingIn = account.state?.kind === "signing-in";
    if (finished && !scoped && account.methodsChange === undefined) launching = signedInNow = true;
    const read = account.state?.kind !== "signing-in";
    if (read) accountRead = true;
    if (read && (account.state?.kind !== "signed-in" || account.state.pcs !== null)) unanswered = false;
    if (unpaired !== null && unpaired === entries && app === null && (shown?.kind === "empty" || shown?.kind === "connecting")) {
      const view = account.state;
      if (view?.kind !== "signed-in") show({ kind: "empty", account: withRefusal(view) });
      else if (view.pcs === null && view.error === null) show(unanswered ? { kind: "empty", account: accountDrawn() } : { kind: "connecting", name: null });
      else if (view.error !== null && (entry.serverId === null || accountWayNow(entry.serverId) === null)) show({ kind: "empty", account: view });
      else { unpaired = null; void openUnpaired(entries); }
      return;
    }
    if (signInFor !== null && shown?.kind === "failed" && shown.failure === "sign-in-first") {
      const kept = signInFor;
      if (account.state?.kind === "signed-in" || codeLapsed(kept.offer)) resumePairing(kept);
      else show({ ...shown, account: withRefusal(account.state) });
      return;
    }
    if (app === null && shown?.kind === "confirm") show(confirmOf(shown.offer));
    else if (frontUp() || (accountLaunch && app === null && !left && launchCard !== null && shown === launchCard)) { await showFront(); }
    signedInNow = false;
  };
  const withRefusal = (view: AccountView | null): AccountView | null => refusal !== null && signInFor === null && view?.kind !== "signing-in"
    ? { kind: "signed-out", error: refusal, ...(refusalProvider === null ? {} : { provider: refusalProvider }) } : view;
  /** The account as a page draws it: a read that did not answer in time says so, over the PCs it last listed here. */
  const accountDrawn = (): AccountView | null => {
    const view = account.state;
    if (!unanswered || view?.kind !== "signed-in" || view.pcs !== null || view.error !== null) return view;
    const known = account.signedInAs === undefined ? [] : knownPcs(account.signedInAs.account);
    return { ...view, error: t("The account service could not be reached. The PCs this device is paired with still work."), ...(known.length > 0 ? { known } : {}) };
  };
  const codeLapsed = (offer: RelayOffer): boolean => offer.code !== undefined && offer.admission === 1 && scanned?.offer === offer && Date.now() - scanned.at > SIGN_IN_MS;
  const askNewScan = (offer: RelayOffer): void => { show({ kind: "failed", failure: "scan-expired", name: offer.name ?? null, detail: null, server_id: offer.server_id }); };
  const account = createAccountController(mount, { active: frontUp, changed: accountChanged, outdated: () => new Set([...observedVersions()].filter(([, value]) => value.outdated).map(([id]) => id)) });
  const launchStays = (): boolean => navigatedSinceEntry() || account.ringing;
  let wiped = false, savedHere = false;
  const keepSaved = (): void => { savedHere = true; wiped = false; void kept?.keep(); };
  if (kept !== null) {
    void Promise.all([store.list(), account.stored()]).then(([devices, signIn]) => {
      if (devices.length > 0 || signIn !== undefined) { keepSaved(); return; }
      if (savedHere || !kept.before()) return;
      wiped = true;
      if (shell !== null && app === null && shown !== null) show(shown);
    }, (error: unknown) => { console.warn("Ovis: this browser's saved pairings could not be read", error); });
  }
  accountRead = !account.enabled;
  keepShellAccount(account.enabled ? {
    refreshPcs: async (owner) => {
      const [devices, stored] = await Promise.all([store.list(), account.stored()]);
      const view = account.state, signedIn = account.signedInAs, key = account.openKey;
      if (stored?.account !== owner || signedIn?.account !== owner || !sameSignIn(stored, signedIn) || view?.kind !== "signed-in" || !view.pcs) return;
      const targets = candidates(devices);
      const hintTarget = (item: LaunchTarget): boolean => {
        const pc = view.pcs?.find(row => row.server_id === item.server_id);
        return pc !== undefined && !accountLaunchOff(pc) && !pcRemoval(readRemovals(), item.server_id, owner) && automaticTarget(item);
      };
      await refreshAccountPeers(view.pcs.filter(pc => pc.server_id !== entry.serverId), { devices, key,
        live: id => entry.serverId === null ? undefined : currentOtherPcs()?.openingTransport(otherPcId(id)),
        mayOpen: async id => {
          const target = targets.find(item => item.server_id === id);
          if (!target || !hintTarget(target) || (target.source === "saved" && savedEntryCheck(target.target) !== undefined) || await reachable([target]) !== id) return false;
          const current = await account.stored();
          return current !== undefined && sameSignIn(stored, current) && account.state === view;
        },
        open: async (device, accountOpensAll, signal) => {
          const saved = await store.get(device.server_id);
          const target = targets.find(item => item.server_id === device.server_id);
          if (!target || !hintTarget(target) || account.state !== view || (saved && savedEntryCheck(saved) !== undefined)
            || (!accountOpensAll && (saved?.device_id !== device.device_id || saved?.public_spki !== device.public_spki))) throw new Error("PC no longer available for a background open");
          return open(offerOf(device), { store: withAccountDevice(store, device), label, accountOpensAll, signal,
            ...(directSocket ? { directSocket, ...(directTailnet ? { directTailnet } : {}) } : {}) });
        },
      });
    },
    signOut: (shown) => { account.signOut(shown); },
    leave: async (shown) => await account.leave(shown),
    signInAgain: (provider, purpose) => account.signInAgain(provider, entry.serverId ?? undefined, purpose),
    signInAgainForMethod: (shown, add) => account.signInAgainForMethod(shown, add, entry.serverId ?? undefined),
    signOutEverywhere: async (confirmed) => await account.signOutEverywhere(entry.serverId ?? undefined, confirmed),
    freshSignIn: account.freshSignIn,
    methods: account.methods,
    offered: account.listed,
    addMethod: async (provider, shown) => { await account.addMethod(provider, shown, entry.serverId ?? undefined); },
    removeMethod: account.removeMethod,
    methodsChange: () => account.methodsChange,
    deleteAccount: async () => {
      await account.deleteAccount();
      const now = account.state;
      return now?.kind === "signed-in" ? now.deleteError ?? null : null;
    },
  } : null);
  const confirmOf = (offer: RelayOffer): Extract<RelayShellState, { kind: "confirm" }> => {
    const view = account.state, signIn = account.signedInAs;
    const said = confirming || ((!accountRead || view?.kind === "signing-in") && !unanswered) ? "checking" as const
      : view?.kind !== "signed-in" ? undefined
      : signIn === undefined || (view.pcs === null && !unanswered) ? "checking" as const
      : !unanswered && view.error === null && account.directory.some((pc) => pc.server_id === offer.server_id) ? "listed" as const : "unlisted" as const;
    const state: Extract<RelayShellState, { kind: "confirm" }> = { kind: "confirm", offer, ...(said === undefined ? {} : { account: said }), ...(confirming && pressed !== undefined ? { pressed } : {}) };
    if (signIn !== undefined && (said === "listed" || said === "unlisted")) drawnFor.set(state, signIn);
    return state;
  };
  const waitForRead = (): void => {
    clearTimeout(readWait);
    readWait = setTimeout(() => {
      if (app !== null || confirming || shown?.kind !== "confirm" || shown.account !== "checking") return;
      unanswered = true;
      show(confirmOf(shown.offer));
    }, ACCOUNT_READ_WAIT_MS);
  };
  const readAgain = (offer: RelayOffer, after: (now: Extract<RelayShellState, { kind: "confirm" }>) => void, asked?: Extract<RelayShellState, { kind: "confirm" }>): void => {
    const mine = ++press;
    confirming = true;
    pressed = asked === undefined || asked.account === "checking" ? undefined : asked.account ?? "own";
    show(confirmOf(offer));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = account.reread().then(() => true, (error: unknown) => { console.warn("Ovis: the sign-in could not be read again", error instanceof Error ? error.name : error); return true; });
    const waited = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ACCOUNT_READ_WAIT_MS); });
    void Promise.race([read, waited]).then((answered) => {
      clearTimeout(timer);
      if (mine !== press) return;
      confirming = false;
      if (!answered) unanswered = true;
      if (app !== null || shown?.kind !== "confirm") return;
      const now = confirmOf(shown.offer);
      show(now);
      after(now);
    });
  };
  let cachedDirectory: readonly unknown[] | undefined;
  let cachedProbeTargets: readonly ProbeTarget[] = [];
  const accountProbeTargets = (): readonly ProbeTarget[] => {
    if (account.state?.kind !== "signed-in") return [];
    const dir = account.directory;
    if (dir !== cachedDirectory) {
      cachedDirectory = dir;
      cachedProbeTargets = directoryProbeTargets(dir);
    }
    return cachedProbeTargets;
  };
  let ownOffline: { readonly id: string; readonly finding: PcFinding } | null = null;
  const sweep = createPcSweep(store, { active: frontUp, redraw: () => { if (shown) show(shown); } }, { ...(mount.checkPc ? { probe: mount.checkPc } : {}), ...(directSocket ? { directSocket: (url: string) => directSocket(url, false) } : {}), extraTargets: accountProbeTargets, extraOwner: () => account.signedInAs?.account ?? null, deferOnVisible: () => account.state?.kind === "signed-in" });
  const checkPcs = (): void => { void sweep.check(); };
  /**
   * From a PC's page, or from a page on its way to one, to Your PCs. Drawn in the document that is up: a page of its own
   * has to load first, which keeps the PC given up on screen as long as that takes, or ends on the browser's error (#7021).
   */
  const toFront = (): void => {
    // the page load that was to open the PC, begun (goToShell) and not here yet
    if (left) window.stop();
    entries++; frontAt = entries;
    cancelAttempt();
    left = scoped = launching = launched = launchResumed = accountLaunch = accountTried = noneOnline = false;
    launchCard = null; launchAsked = []; handoff = undefined; unpaired = null; refusal = null; refusalProvider = null;
    entry = { serverId: null, offer: null, damaged: false };
    returnToList(decisions);
    void showFront();
    void loadAccountWithin().then(() => { if (frontUp()) void showFront(); });
  };
  const show = (screen: RelayShellState, attempt?: Attempt | null): void => {
    const state = attempt?.accountOpen === undefined ? screen : { ...screen, accountSignIn: true as const };
    shown = state;
    const pcStatus = new Map(sweep.display);
    const displayed = saidOff(state, launchAsked, sweep.status);
    if (ownOffline !== null && state.kind === "failed" && state.failure === "pc-offline") pcStatus.set(ownOffline.id, ownOffline.finding);
    if (state.kind === "failed" && !state.pairing && last && state.server_id === last.offer.server_id && state.failure === "pc-offline") {
      const absent = keptAbsence(last.offer.server_id, last.offer);
      if (absent) pcStatus.set(last.offer.server_id, absent);
    }
    const signInFirst = state.kind === "failed" && state.failure === "sign-in-first";
    const signInShown = signInFirst || ((state.kind === "list" || state.kind === "empty") && state.account?.kind === "signed-out");
    if (signInShown && offered === null && account.enabled) {
      offered = account.providers;
      void account.offered().then((list) => { offered = list; if (shell !== null && app === null && !left && shown !== null) show(shown); });
    }
    shell ??= (mount.createRoot ?? createRoot)(mount.container);
    shell.render(createElement(StrictMode, null, createElement(SettingsProvider, null, createElement(RelayShell, {
      state: displayed, scoped, iosTab, wiped, addEntry, pcStatus, onCheckPcs: checkPcs, onFindPc: () => void findPc(), onPair: confirmed, onRetry: retry, onCancel: cancel, onBack: toFront, onForget: forget, onForgetSaved: forgetSaved,
      onCheckPc: (id: string, reopen = keptOpenFailure(id) !== undefined) => void (reopen ? findPc(id) : sweep.checkOne(id, "front", { devices: state.kind === "list" ? state.devices : [] })), onUpdate: updates.update, onOpenPc: openPc,
      onWaitAgain: () => void waitAgain(),
      ...(account.enabled ? { onSignIn: signInFirst ? signInToPair : unpaired !== null ? signInForPc : account.signIn,
        onSignInAgain: (provider: AccountProvider) => account.signInAgain(provider, entry.serverId ?? undefined),
        accountProviders: offered ?? account.providers, onRefreshAccount: () => account.refreshNow() } : {}),
    })))); account.armRefresh();
    // once this screen's own caller is done with it: the try draws the next one
    queueMicrotask(() => { network.step(); });
  };
  const network = new NetworkRetry({
    failed: () => !left && app === null && last !== null && failedByNetwork(shown),
    shown: () => document.visibilityState !== "hidden", retry: () => { retry(); },
  });
  const ports: ShellPorts = {
    account, accountDrawn, accountProbeTargets, askNewScan, codeLapsed, countOpen, decisions, directSocket, directTailnet,
    began: () => { network.began(); }, enrolling, frontUp, keepSaved, label, lastRead, launchStays, launchedHere, linking, markedPairings,
    mount, navigate, noWayIn: () => { noWayIn(entries, true); }, open, readAgain, refusedLinks, registerPending, replace, shellVersion, show, store, sweep,
    get cancelAttempt() { return cancelAttempt; }, get connect() { return connect; },
    get consentOf() { return consentOf; }, get endpointOf() { return endpointOf; }, get failed() { return failed; },
    get forgetRow() { return forgetRow; }, get moveAway() { return moveAway; },
    get updates() { return updates; }, get waitForPcRead() { return waitForPcRead; },
    get accountLaunch() { return accountLaunch; }, set accountLaunch(value) { accountLaunch = value; },
    get accountRead() { return accountRead; },
    get accountUnanswered() { return unanswered; }, set accountUnanswered(value) { unanswered = value; },
    get accountTried() { return accountTried; }, set accountTried(value) { accountTried = value; },
    get app() { return app; }, set app(value) { app = value; },
    get awayCheckAt() { return awayCheckAt; }, set awayCheckAt(value) { awayCheckAt = value; },
    get checked() { return checked; }, set checked(value) { checked = value; },
    get entries() { return entries; },
    get frontMoved() { return entries !== frontAt; },
    get last() { return last; }, set last(value) { last = value; },
    get lastPc() { return lastPc; }, set lastPc(value) { lastPc = value; },
    get launchCard() { return launchCard; }, set launchCard(value) { launchCard = value; },
    get launchResumed() { return launchResumed; },
    get launchAsked() { return launchAsked; }, set launchAsked(value) { launchAsked = value; },
    get launched() { return launched; }, set launched(value) { launched = value; },
    get launching() { return launching; },
    get left() { return left; }, set left(value) { left = value; },
    get noneOnline() { return noneOnline; }, set noneOnline(value) { noneOnline = value; },
    get shown() { return shown; },
    get signedInNow() { return signedInNow; },
    get transport() { return transport; }, set transport(value) { transport = value; },
    get waitingPc() { return waitingPc; }, set waitingPc(value) { waitingPc = value; },
    get waitingPcName() { return waitingPcName; }, set waitingPcName(value) { waitingPcName = value; },
    get entry() { return entry; }, set entry(value) { entry = value; },
    get holdTimer() { return holdTimer; }, set holdTimer(value) { holdTimer = value; },
    get ownOffline() { return ownOffline; }, set ownOffline(value) { ownOffline = value; },
    get frontSteps() { return frontSteps; }, set frontSteps(value) { frontSteps = value; },
    get openedBy() { return openedBy; }, set openedBy(value) { openedBy = value; },
    get opening() { return opening; }, set opening(value) { opening = value; },
    get shell() { return shell; }, set shell(value) { shell = value; },
  };
  const { showFront, automaticTarget, reachable, candidates, findPc, moveAway } = createShellFront(ports);
  const { failed, forgetRow, accountOpenAgain, readAccountWithin, accountWayNow } = createShellFailure(ports);
  const { connect, endpointOf, enroll, keepOwnAnswer, enterApp, accepted } = createShellConnect(ports);
  /** The account read again, for as long as a page waits for it (readAccountWithin): one that did not answer is said (accountDrawn). */
  const loadAccountWithin = async (): Promise<void> => { if (!await readAccountWithin(account.load(null))) unanswered = true; };
  const waitAgain = async (): Promise<void> => {
    if (left || !frontUp()) return;
    await loadAccountWithin();
    accountTried = false; signedInNow = true;
    try { await showFront(); } finally { signedInNow = false; }
  };
  let awayCheckAt = -Infinity;
  const waitForPcRead = async (attempt: Attempt, key: SignInKey): Promise<void> => {
    const tries = attempt.unseenTries ?? 0;
    let wait = tries < UNSEEN_KEY_TRIES;
    if (wait && attempt.unseenTries === undefined) {
      const signIn = key.sign_in_id, pc = attempt.offer.server_id;
      wait = false;
      await decisions.update("unseen_retry", (current) => {
        const pcs = current?.signIn === signIn ? current.pcs : [];
        if (pcs.includes(pc)) return current;
        wait = true;
        return { signIn, pcs: [...pcs, pc] };
      }).catch(() => { wait = false; });
    }
    if (last !== attempt) return;
    const name = attempt.offer.name ?? null;
    if (!wait) { show({ kind: "failed", failure: "not-added-yet", name, detail: null, server_id: attempt.offer.server_id }, attempt); return; }
    show({ kind: "connecting", name, waiting: true, unseenRetryAt: Date.now() + UNSEEN_KEY_RETRY_MS }, attempt);
    unseenWait = attempt;
    holdTimer = setTimeout(() => { unseenWait = null; if (last === attempt) void accountOpenAgain(attempt, tries + 1); }, UNSEEN_KEY_RETRY_MS);
  };
  let unseenWait: Attempt | null = null;
  window.addEventListener("pagehide", () => {
    const pairingByCode = app === null && opening !== null && shown?.kind === "connecting" && last?.code && !last.paired;
    if ((unseenWait !== null && last === unseenWait) || pairingByCode) {
      cancelAttempt();
      left = true;
    }
  });
  const leavingPc = () => { if (app && transport && last) keepOwnAnswer(transport, last); };
  window.addEventListener(PAGE_LEAVING_EVENT, leavingPc);
  window.addEventListener("pagehide", leavingPc);
  const openPc = (): void => { if (app === null && shown?.kind === "ready" && transport && last) enterApp(transport, last); };
  const reload = mount.reload ?? (() => reloadPage(entry.serverId));
  const updates = createUpdateFlow(shellVersion, {
    show: (state) => show(state, last), failed, reload,
    holdsReload: (attempt) => markedPairings.has(attempt.offer.server_id),
    accepted,
  }, store);
  const pair = (consent?: AccountSession | null, addIfMissing = false): void => {
    if (entry.offer === null || shown?.kind !== "confirm") return;
    void connect({ ...(addIfMissing ? { addIfMissing: true } : {}), offer: entry.offer, code: entry.offer.code !== undefined, paired: false, ...(consent === null ? { accountless: true } : consent ? { signIn: consent } : {}) });
  };
  const confirmed = (): void => {
    const asked = shown, offer = entry.offer;
    if (offer === null || asked?.kind !== "confirm") return;
    if (asked.account === "checking") return;
    if (!account.enabled) { pair(null); return; }
    const named = drawnFor.get(asked);
    if (asked.account !== undefined && named === undefined) { show(confirmOf(offer)); return; }
    readAgain(offer, (now) => {
      if (entry.offer !== offer || now.offer !== offer || now.account !== asked.account) return;
      const holds = drawnFor.get(now);
      if (named === undefined ? holds !== undefined : holds === undefined || !sameSignIn(named, holds)) return;
      pair(named ?? null, true);
    }, asked);
  };
  const consentOf = (attempt: Attempt): AccountSession | null | undefined => attempt.accountless ? null : attempt.signIn;
  const signInToPair = (provider: AccountProvider): void => {
    const offer = entry.offer;
    if (offer === null) return;
    if (codeLapsed(offer)) { askNewScan(offer); return; }
    signInFor = { offer, at: scanned?.offer === offer ? scanned.at : Date.now() };
    account.signIn(provider, signInFor);
  };
  const resumePairing = (kept: PendingPairing): void => {
    signInFor = null;
    if (codeLapsed(kept.offer)) { askNewScan(kept.offer); return; }
    entry = { ...entry, offer: kept.offer, damaged: false };
    void arrived();
  };
  const cancelAttempt = (): void => { signInFor = null; press++; confirming = false; last = null; ownOffline = null; clearTimeout(holdTimer); opening?.abort(); opening = null; frontSteps?.abort(); frontSteps = null; updates.cancel(); if (transport && !enrolling.has(transport)) transport.close(); transport = null; };
  const retry = (): void => {
    if (shown?.kind === "ready" && shown.enrollment === "failed" && transport && last) { show({ ...shown, enrollment: "pending" }); enroll(transport, last); return; }
    if (shown?.kind === "app-outdated") { void reload(); return; }
    if (last === null || !(shown?.kind === "failed" || shown?.kind === "outdated" || shown?.kind === "offer-changed")) return;
    updates.cancel(); transport?.close(); transport = null; clearPcRefusal(last.offer.server_id);
    if (shown.kind === "failed" && (shown.failure === "not-added-yet" || shown.failure === "account-silent") && last.accountOpen !== undefined) { void accountOpenAgain(last, 0); return; }
    void connect({ ...last });
  };
  const cancel = (): void => {
    if (scoped || left || shown?.kind === "ready") { toFront(); return; }
    entries++; accountLaunch = false; launchCard = null;
    cancelAttempt(); handoff = undefined;
    returnToList(decisions);
    void showFront();
  };
  const forget = (): void => {
    const serverId = last?.offer.server_id ?? entry.serverId, name = last?.offer.name ?? null;
    cancelAttempt(); entry = { ...entry, offer: null };
    if (serverId !== null) endPairingSubject(decisions, serverId);
    void (async () => { if (serverId !== null) { sweep.forget(serverId); account.cancelEnrollment(serverId); await forgetSavedPc(serverId, store); sweep.forget(serverId); await settleKept(); } show({ kind: "forgotten", name }); })();
  };
  const forgetSaved = (serverId: string): void => {
    endPairingSubject(decisions, serverId);
    void (async () => {
      sweep.forget(serverId);
      account.cancelEnrollment(serverId);
      await forgetSavedPc(serverId, store);
      sweep.forget(serverId);
      await settleKept();
      await account.redraw();
      if (accountProbeTargets().some((target) => target.server_id === serverId)) void sweep.checkOne(serverId);
    })();
  };
  const arrived = async (): Promise<boolean> => {
    const loaded = entries;
    let next: PairingHandoff | undefined;
    try { if (shellRoute().handoff) next = await takeHandoff(decisions, entry.offer); }
    catch (error) {
      if (loaded === entries) show({ kind: "failed", failure: "pair-unavailable", name: null, detail: null });
      console.warn("Ovis: the pairing handoff could not be read", error);
      return true;
    }
    if (loaded !== entries) return true;
    handoff = next;
    const back = handoff?.back;
    if (entry.damaged) { show({ kind: "failed", failure: "bad-offer", name: null, detail: null }); return true; }
    if (entry.offer !== null && forgedOffer(entry.offer)) {
      show({ kind: "forged", name: entry.offer.name ?? null, mismatch: keyMismatch(entry.offer.server_id, [{ key: entry.offer.server_public_key, from: "link" }]) });
      entry = { ...entry, offer: null };
      return true;
    }
    if (entry.offer !== null) {
      scanned = back !== undefined ? { offer: entry.offer, at: back.at } : scanned?.offer === entry.offer ? scanned : { offer: entry.offer, at: Date.now() };
      if (back !== undefined && codeLapsed(entry.offer)) { askNewScan(entry.offer); return true; }
      if (back?.refused != null) {
        refusal = back.refused;
        refusalProvider = back.provider;
        show({ kind: "failed", failure: "sign-in-first", name: entry.offer.name ?? null, detail: null, server_id: entry.offer.server_id, account: withRefusal(account.state) });
        return true;
      }
      if (!accountRead) void account.load(null).finally(() => { if (!accountRead) void accountChanged(); });
      show(confirmOf(entry.offer));
      if (account.enabled) waitForRead();
      if (handoff?.confirmed && entry.offer.code !== undefined) {
        const owner = handoff.owner, offer = entry.offer;
        const session = await account.stored();
        if (loaded === entries && entry.offer === offer && shown?.kind === "confirm") {
          if (owner === null && session === undefined) pair(null);
          else if (owner && session?.sign_in_id === owner.sign_in_id && session.account === owner.account) pair(session);
        }
      }
      return true;
    }
    return false;
  };

  window.addEventListener("hashchange", () => {
    if (app !== null || window.location.hash === "") return;
    if (!scoped && oldDashboardHash(window.location.hash)) {
      const list = shown?.kind === "list" || (shown?.kind === "empty" && shown.account?.kind === "signed-in");
      window.history.replaceState(window.history.state, "", list ? PC_LIST_URL : "/"); return;
    }
    const next = shellEntry(takeEntryUrl(window));
    if (next.offer === null && !next.damaged) return;
    cancelAttempt();
    entry = next;
    entries++;
    void arrived();
  });

  const unmoved = (): boolean => !navigatedSinceEntry() && entries === 0;
  const stillWanted = async (): Promise<boolean> => unmoved() && await account.stored() === undefined && unmoved();
  const signInForPc = (provider: AccountProvider, wanted?: () => boolean | Promise<boolean>): void => {
    account.signIn(provider, undefined, wanted, entry.serverId ?? undefined);
  };
  const entrySignIn = async (start: (provider: AccountProvider, wanted: () => Promise<boolean>) => void): Promise<void> => {
    const asked = account.enabled ? signInEntry(entryHash) : null;
    if (asked === null || !unmoved() || account.state?.kind === "signed-in") return;
    const provider = (await account.listed()).find((id) => id === asked);
    if (provider !== undefined && await stillWanted()) start(provider, stillWanted);
  };
  /**
   * The page of a PC this device has no way into now: the sign-in, or what the account lists. Signed out, or with the
   * account not read (`replaced`: the sign-in it was read for is gone), it opens the PC once a read finds a way (accountChanged).
   */
  const noWayIn = (loaded: number, replaced = false): void => {
    const view = account.state;
    unpaired = view?.kind !== "signed-in" || view.pcs === null || view.error !== null || (replaced && unanswered) ? loaded : null;
    show({ kind: "empty", account: accountDrawn() });
  };
  const accountFirst = async (saved: RelayDevice, pairing: Attempt): Promise<Attempt | null> => {
    if (!account.enabled) return null;
    show({ kind: "connecting", name: saved.name ?? null });
    if (!await readAccountWithin()) return null;
    const way = accountWayNow(saved.server_id);
    return way === null ? null : { ...way, pairingAfter: pairing };
  };
  const openUnpaired = async (loaded: number): Promise<void> => {
    const serverId = entry.serverId;
    if (serverId === null) return;
    if (!account.enabled) { show({ kind: "empty" }); return; }
    show({ kind: "connecting", name: null });
    await loadAccountWithin();
    if (entries !== loaded) return;
    const openWay = accountWayNow(serverId);
    if (openWay !== null) { await connect(openWay); return; }
    noWayIn(loaded);
    if (account.state?.kind === "signed-out") await entrySignIn(signInForPc);
  };

  window.addEventListener(APP_BACK_EVENT, (event) => {
    if (app !== null || shown?.kind !== "connecting") return;
    event.preventDefault();
    cancel();
  });
  window.addEventListener("online", () => { network.online(); });
  window.addEventListener("offline", () => { network.offline(); });
  document.addEventListener("visibilitychange", () => { network.step(); });

  if (await arrived()) return;
  if (entry.serverId !== null) {
    const loaded = entries;
    const saved = await store.get(entry.serverId);
    const consent = saved === undefined ? undefined : savedEntryCheck(saved);
    if (entries !== loaded) return;
    if (saved === undefined) await openUnpaired(loaded);
    else if (consent === "identity-changed") show({ kind: "failed", failure: "identity-changed", name: saved.name ?? null, detail: null, mismatch: keyMismatch(saved.server_id, [{ key: saved.server_public_key, from: "saved" }]) });
    else {
      const active = consent?.owner ? await account.stored() : undefined;
      const subject = consent !== undefined ? (consent?.owner && active?.sign_in_id === consent.owner.sign_in_id && active.account === consent.owner.account ? active : null)
        : await pairingSubject(decisions, saved.server_id, account.stored);
      if (entries !== loaded) return;
      const restricted = subject !== undefined, accountless = subject === null, signIn = subject ?? undefined;
      const pairing: Attempt = { ...(consent ? { consent } : {}), offer: offerOf(saved), code: false, paired: saved.device_id !== null, retryEnrollment: enrollmentOf(saved) === "failed", ...(accountless ? { accountless: true } : signIn ? { signIn } : {}) };
      const first = saved.device_id !== null || accountless || restricted ? null : await accountFirst(saved, pairing);
      if (entries !== loaded) return;
      await connect(first ?? pairing);
    }
    return;
  }

  await showFront();
  const loaded = entries;
  let returning: PendingPairing | undefined;
  let returningPc: string | undefined;
  if (left) return;
  const addingMethod = await account.load(account.enabled ? signInReturn(new URL(mount.entryUrl).hash) : null, (kept) => {
    if (entries !== loaded) return;
    returning = kept;
    show({ kind: "failed", failure: "sign-in-first", name: kept.offer.name ?? null, detail: null, server_id: kept.offer.server_id, account: account.state });
  }, (outcome) => {
    if (returningPc !== undefined) {
      if (outcome?.refused === null && entries === loaded && !navigatedSinceEntry()) { left = true; navigate(serverScopePath(returningPc)); }
      return;
    }
    if (returning === undefined || entries !== loaded) return;
    const { offer, at } = returning;
    void sendOffer(offer, { back: { at, refused: outcome?.refused ?? null, provider: outcome?.provider ?? null } }, navigate);
  }, (serverId) => {
    if (entries !== loaded || !/^[0-9a-f]{32}$/.test(serverId)) return;
    returningPc = serverId;
    show({ kind: "connecting", name: null });
  });
  if (addingMethod) return;
  if (returningPc !== undefined) {
    if (!left && entries === loaded) await showFront();
    return;
  }
  if (returning === undefined && account.methodsChange === undefined && signInReturn(entryHash) !== null && account.state?.kind === "signed-in" && frontUp()) { launching = signedInNow = true; await showFront(); signedInNow = false; }
  if (returning === undefined) await entrySignIn((provider, wanted) => account.signIn(provider, undefined, wanted));
}

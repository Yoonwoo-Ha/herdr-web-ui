// allow: SIZE_OK - One state-machine closure shares attempt ownership across connection, cancellation and admission handlers.
import { createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { encodeOffer, type RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import type { PairApprover } from "../../../../../packages/mux/relay-mux.ts";
import { RelayShell } from "../../components/RelayShell.tsx";
import { withAccountDevice } from "../account/accountDevice.ts";
import { directoryProbeTargets, newPcs, type MyPc } from "../account/myPcs.ts";
import { keptAbsence, keptOpenFailure } from "./keptPcFacts.ts";
import { sameSignIn } from "../../../../../packages/account/service-wire.ts";
import { indexedAccountStore, type AccountProvider, type AccountSession, type PendingPairing, type SignInKey } from "../../../../../packages/account/store.ts";
import { SIGN_IN_MS, signInReturn } from "../../../../../packages/account/signin.ts";
import { inNativeApp } from "../nativeApp.ts";
import { thisDeviceLabel } from "../phone.ts";
import { registerPendingPush } from "../push.ts";
import { alertPrefs, loadSettings, SettingsProvider } from "../settings.ts";
import { readAlertFilters, withAlertFilters } from "../alertFilters.ts";
import { onLazyChunkFailure } from "../lazyChunk.ts";
import { serverIdOfPath, serverScopePath } from "../shellMode.ts";
import { takeEntryUrl, watchNavigation } from "./boot.ts";
import { nativeDirectSocket, nativeDirectTailnet } from "./directSocket.ts";
import { enrollmentOf, indexedDeviceStore, indexedPendingPush, type RelayDevice, type SavedDevice } from "./device.ts";
import { pcRemoval, readRemovals } from "./removedPcs.ts";
import { signInEntry, forgedOffer, iosBrowserTab, keyMismatch, offerOf, shellEntry, oldDashboardHash, type AccountView, type Attempt, type RelayShellMount, type RelayShellState, type SheetJoin } from "./shellState.ts";
import { LOCAL_MACHINE } from "../../../../../packages/protocol/machines.ts";
import type { TelemetryOpenWay } from "../../../../../packages/protocol/telemetry.ts";
import { usageCounters } from "../usageCounters.ts";
import { clearPcRefusal } from "./pcRefusals.ts";
import { openRelayTransport, type RelayTransport } from "./transport.ts";
import { currentOtherPcs, otherPcId } from "./otherPcs.ts";
import { refreshAccountPeers } from "./removalRefresh.ts";
import { offerFromCode, shellRelayOf, TypedCodeError } from "./pairCode.ts";
import { createAccountController } from "./accountController.ts";
import { pairingSubject, endPairingSubject, prepareHandoff, takeHandoff, type PairingHandoff } from "./pairingHandoff.ts";
import { PC_LIST_URL, firstTabVisit, markTabVisited, issueLaunch, takeLaunch, goToShell, reloadOnForeignTraversal, setShellRoute, shellRoute } from "./shellRoute.ts";
import { keepShellAccount } from "../account/hostedSignIn.ts";
import { createPcSweep, directoryRelayHint } from "./pcSweep.ts";
import type { PcFinding, ProbeTarget } from "./pcStatus.ts";
import { accountLaunchOff } from "./pcOpenability.ts";
import { ACCOUNT_READ_WAIT_MS } from "./pcHub.ts";
import { PAGE_LEAVING_EVENT } from "../paneLifetime.ts";
import { createUpdateFlow, loadObservedVersions, observedVersions, reloadPage, freshShellNext, forgetSavedPc } from "./updateFlow.ts";
import { createShellFront, keepLaunchJoin, launchJoinFor } from "./shellFront.ts";
import { createShellFailure } from "./shellFailure.ts";
import { createShellConnect, PcForgotten } from "./shellConnect.ts";
import type { LaunchTarget, ShellPorts } from "./shellPorts.ts";
export type { RelayShellMount } from "./shellState.ts";
declare const __APP_VERSION__: string;
/**
 * How long a page waits before it tries a PC once more that answered this device's account key with a bare auth_failed
 * (D5): the PC reads the account's list at most once a minute for such sign-ins, waiting 5 seconds for that read
 * (server/account/mailbox.ts SIGN_IN_PULL_MS, SIGN_IN_WAIT_MS). The PC itself tells no wait: #5327 took that out.
 */
const UNSEEN_KEY_RETRY_MS = 65_000;
/** How many such tries a page makes before it says the PC has not added this device yet: past the PC's own five-minute read (MAILBOX_PULL_MS). */
const UNSEEN_KEY_TRIES = 5;
/** How long a confirm waits for the account service before it stops saying "checking": a service that never answers must not hold the Pair button. */
export { ACCOUNT_READ_WAIT_MS };

/** the shell's one listener for a page Back restores from the browser's cache (a later mount, in tests, replaces it) */
let restored: ((event: PageTransitionEvent) => void) | null = null;

/** the shell's one listener for a press on a PC's link, which ends a launch's join card for that PC */
let pressedJoin: ((event: MouseEvent) => void) | null = null;

/** Only the PC page can show a mismatch or finish a consent. A background connection
 * can use a saved entry only when the page would need neither. Navigation sends no credentials. */
function savedEntryCheck(saved: SavedDevice) {
  return forgedOffer(offerOf(saved)) ? "identity-changed" as const : saved.pending_consent;
}

export async function mountRelayShell(mount: RelayShellMount): Promise<void> {
  // any navigation in this tab since the entry was read, even one the page takes no step for (Back to another
  // fragment): a `#sign-in=` entry starts only on a page nothing moved
  const navigatedSinceEntry = mount.navigatedSinceEntry ?? watchNavigation(window);
  // the PC a launch sent this tab to is taken before anything waits, by any page: only that PC's own page, loaded at
  // once, may act on it; a front page that came back first (Back) drops it, so a later visit a person makes keeps its card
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
  /** how the PC this page let in was opened, counted once its app starts on that PC's own carrier (enterApp) */
  let openedBy: TelemetryOpenWay | null = null;
  const navigate = mount.navigate ?? ((path: string) => goToShell(path, false));
  const replace = mount.replace ?? mount.navigate ?? ((path: string) => goToShell(path, true));
  const label = mount.label ?? thisDeviceLabel();
  let entry = shellEntry(mount.entryUrl);
  if (commanded && !claimed && entry.serverId !== null && entry.serverId === incoming.launchedPc && entry.offer === null) { replace("/"); return; }
  // bumped by every link this page takes after it loaded, and by Cancel or Back: a step of the page's own load that
  // waited meanwhile is stale and does nothing
  let entries = 0;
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
  const scoped = entry.serverId !== null;
  // a front page that came with a fragment (a sign-in's return, a link that starts one, a page view) does not open a PC
  // at once: a sign-in's return does once its sign-in is read (below), the others stay where the link put them
  // the phone app's saved row for this app opens it at #pcs (apps/mobile/web/connect.js), so that it is no launch: that is the
  // app's way to its front page. Anywhere else the old control page's addresses (#overview, #pcs, ...) land on the app,
  // as its bare address does: dropped from the address, and the launch goes on
  const linkedHash = new URL(mount.entryUrl).hash;
  const oldPage = !scoped && oldDashboardHash(linkedHash) && !(linkedHash === "#pcs" && inNativeApp());
  const entryHash = oldPage ? "" : linkedHash;
  if (!scoped && oldDashboardHash(linkedHash)) window.history.replaceState(window.history.state, "", "/");
  // a PC the person tapped on the phone app's connect screen (apps/mobile/web/connect.js adds #picked): chosen now, not reopened
  // by the app as it starts, so an off PC keeps its failure card. The mark is dropped from the address at once
  const picked = scoped && entryHash === "#picked";
  if (picked) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
  // `left`: the launch sent this page to a PC: nothing more is drawn or probed on the way out
  let launching = !scoped && entryHash === "", signedInNow = false, left = false, launched = false, accountLaunch = false;
  // the card a launch waits on for the account's PCs: only while it is the screen does a read of them go on with the launch
  let launchCard: RelayShellState | null = null, accountTried = false;
  // a sign-in's launch found none of the account's PCs on to ask (#16): the front page says to turn one on while that holds
  let waitingPc = false, waitingPcName: string | null = null;
  // `noneOnline`: this page's launch asked every saved PC it may open and none answered (the front page says so)
  let launchResumed = false, noneOnline = false;
  let launchSaved: readonly string[] = [];
  // taken by every page as it loads, acted on by a front page alone: the launch goes on with the saved PCs it did not
  // try yet, then the account's PCs
  if (claimed && incoming.resume && !scoped && entryHash === "") { accountLaunch = true; launchResumed = true; }
  // Back to a front page the browser kept whole (its back/forward cache) finds it as it left it, on the way to a PC: it
  // loads again, past this tab's launch, so it draws the front page
  if (restored !== null) window.removeEventListener("pageshow", restored);
  restored = (event: PageTransitionEvent) => { if (event.persisted && left) window.location.reload(); };
  window.addEventListener("pageshow", restored);
  // the address and the screen are one: Back from a PC a launch opened lands on the list's entry inside the PC's document
  reloadOnForeignTraversal(() => entry.serverId);
  const firstOfTab = firstTabVisit();
  if (scoped) markTabVisited();
  // this PC's page was opened by a launch, not by a person: if the PC turns out off, the launch goes on with the others.
  // So was the PC page the phone app reopens by itself as it starts (a new web view, a new tab session): nobody chose it now
  const launchedHere = scoped && (launchedPc === entry.serverId || (firstOfTab && inNativeApp() && !picked));
  // only a press on a link to that PC (a row of My PCs, the dashboard, a sidebar) ends a launch's join card: Back, Forward
  // or a reload into it keeps it, so it never opens by the account's key without the person's word
  if (pressedJoin !== null) document.removeEventListener("click", pressedJoin, true);
  pressedJoin = (event: MouseEvent) => {
    const target = event.target as { closest?: (selector: string) => Element | null } | null;
    const link = typeof target?.closest === "function" ? target.closest("a[href]") : null;
    let id: string | null = null;
    try { id = link === null ? null : serverIdOfPath(new URL(link.getAttribute("href") ?? "", window.location.href).pathname); } catch { /* not an address */ }
    if (id !== null && launchJoinFor(id)) keepLaunchJoin(null);
  };
  document.addEventListener("click", pressedJoin, true);
  const iosTab = iosBrowserTab({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints ?? 0, standalone: "standalone" in navigator && navigator.standalone === true });
  let shell: Root | null = null, app: Root | null = null, transport: RelayTransport | null = null;
  let last: Attempt | null = null, opening: AbortController | null = null, hintAbort: AbortController | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let shown: RelayShellState | null = null, sheetJoin: SheetJoin | null = null, codeOffer: RelayOffer | null = null;
  /** `alone`, `approveOn`: what a join into the account's list keeps on screen around the press it waits for */
  let comparison: { name: string | null; digits: string; matched: () => void; typed: boolean; alone?: true; approveOn?: PairApprover } | null = null;
  let challenge = 0, checked = false;
  const enrolling = new Set<RelayTransport>();
  // a first link each PC refused, by its id, until a failure screen for that PC says it (linkRefused)
  const refusedLinks = new Map<string, unknown>();
  // a marked code's pairing, by PC, until its new row's link passes, with the record of an older pairing that its PAIR
  // replaced (`older`), so a refused link leaves the device the record of the row the PC kept
  const markedPairings = new Map<string, { older?: RelayDevice }>();
  // the account steps of a pairing still in front of the person (its connecting screen): a Cancel ends them
  let frontSteps: AbortController | null = null;
  // a marked code's enrollment while its first link may still be on its way, by PC (failed waits for its answer)
  const linking = new Map<string, Promise<void>>();
  const directSocket = nativeDirectSocket();
  const directTailnet = directSocket ? nativeDirectTailnet() : undefined;
  const findByCode = mount.findByCode ?? offerFromCode;
  const codeRelay = shellRelayOf(document);
  const pendingPush = mount.pendingPush ?? indexedPendingPush;
  const registerPending = (serverId: string): void => {
    registerPendingPush(serverId, pendingPush, withAlertFilters(alertPrefs(loadSettings()), readAlertFilters())).catch((error: unknown) => {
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
  const frontUp = (): boolean => app === null && (sheetJoin !== null || shown === null || shown.kind === "list" || shown.kind === "empty");
  // the confirm says what the pairing does to the account, so it waits for the sign-in to be read once
  let accountRead = false;
  // a Pair press reads the sign-in and its directory again before it pairs: nothing more can be confirmed meanwhile
  let confirming = false;
  // what the confirm said when it was pressed: its wording stays up while the press is checked
  let pressed: "unlisted" | "listed" | "own" | undefined;
  // bumped by every press and by everything that ends one (Not now, Back, another link): a press whose read lands later does nothing
  let press = 0;
  let unanswered = false;
  let readWait: ReturnType<typeof setTimeout> | undefined;
  // a marked pairing that stopped for a sign-in, while the sign-in its failure screen started runs: it is asked about again after it
  let signInFor: PendingPairing | null = null;
  // the providers every sign-in screen offers: the account service's own list, read when a sign-in screen is first drawn
  // (a hosted build names none of its own, so its list is GitHub alone); the build's until then and when it does not answer
  let offered: readonly AccountProvider[] | null = null;
  // the offer on screen and when this device got it: a code is good for so long from its scan
  let scanned: PendingPairing | null = null;
  // the reason a web sign-in gave when it came back refused, and the provider it was for
  let refusal: string | null = null;
  let refusalProvider: AccountProvider | null = null;
  // the sign-in each confirm that names an account was drawn for (kept off the rendered state: it holds the tokens)
  const drawnFor = new WeakMap<RelayShellState, AccountSession>();
  let signingIn = false;
  // the load whose PC's own page asks for a sign-in before it joins that PC (openUnpaired): its screen until then
  let unpaired: number | null = null;
  // the person removed the last pairing or sign-in here (Forget, Sign out): the browser keeps no mark of it (keptStorage.ts).
  // A sign-out's own sign-in is not counted: it is still being removed from the store when the page hears of it
  const settleKept = async (signInCounts = true): Promise<void> => { if (kept !== null && (await store.list()).length === 0 && (!signInCounts || await account.stored() === undefined)) kept.drop(); };
  let signedInHere = false;
  const accountChanged = async (): Promise<void> => {
    if (account.state?.kind === "signed-in") signedInHere = true;
    else if (signedInHere && account.state?.kind === "signed-out") { signedInHere = false; clearRelayHints(); void settleKept(false); }
    else if (account.state?.kind === "signed-out") clearRelayHints();
    // a sign-in that finished on this page (the phone app's own sheet) goes on as the launch it interrupted, as a
    // browser's return to the page does
    const finished = signingIn && account.state?.kind === "signed-in";
    signingIn = account.state?.kind === "signing-in";
    // a return that changed (or failed to change) the ways to sign in stays here, so its outcome is not lost to a launch
    if (finished && !scoped && account.methodsChange === undefined) launching = signedInNow = true;
    const read = account.state?.kind !== "signing-in";
    if (read) accountRead = true;
    if (read && (account.state?.kind !== "signed-in" || account.state.pcs !== null)) unanswered = false;
    // the sign-in a PC's own page asks for stays its screen; signed in on this page (the phone app's sheet, another tab),
    // the page goes on to join that PC as its load would have, once the account's PCs are read (the join is one of them)
    if (unpaired !== null && unpaired === entries && app === null && (shown?.kind === "empty" || shown?.kind === "connecting")) {
      const view = account.state;
      if (view?.kind !== "signed-in") show({ kind: "empty", account: withRefusal(view) });
      else if (view.pcs === null && view.error === null) show({ kind: "connecting", name: null });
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
    // a launch waiting on its card for the account's PCs goes on once they are read
    else if (frontUp() || (accountLaunch && app === null && !left && launchCard !== null && shown === launchCard)) { if (sheetJoin && shown) show(shown); else await showFront(); }
    signedInNow = false;
  };
  /**
   * The account as the sign-in screen draws it: a refusal a web return brought along shows, with its provider, until the
   * next try, whatever sign-in another tab stored meanwhile.
   */
  const withRefusal = (view: AccountView | null): AccountView | null => refusal !== null && signInFor === null && view?.kind !== "signing-in"
    ? { kind: "signed-out", error: refusal, ...(refusalProvider === null ? {} : { provider: refusalProvider }) } : view;
  /**
   * A marked code scanned longer ago than it is good for: the one check every start of its sign-in or pairing goes
   * through (a press, Try again, a sign-in's return, the app's sheet), which then asks for a new scan.
   */
  const codeLapsed = (offer: RelayOffer): boolean => offer.code !== undefined && offer.admission === 1 && scanned?.offer === offer && Date.now() - scanned.at > SIGN_IN_MS;
  const askNewScan = (offer: RelayOffer): void => { show({ kind: "failed", failure: "scan-expired", name: offer.name ?? null, detail: null, server_id: offer.server_id }); };
  const account = createAccountController(mount, { active: frontUp, changed: accountChanged, outdated: () => new Set([...observedVersions()].filter(([, value]) => value.outdated).map(([id]) => id)) });
  // a launch goes nowhere by itself once the tab moved, or once a tapped ring of the account is answered here: that
  // answer opens the PC where a join waits (account/doorbell.ts), or leaves the front page up
  const launchStays = (): boolean => navigatedSinceEntry() || account.ringing;
  // a browser that held a pairing or a sign-in here and now holds neither had the page's storage cleared: the front page
  // says so rather than greeting a new device (keptStorage.ts). Read as the page loads, before it saves anything itself
  let wiped = false, savedHere = false;
  // something is saved here now: the browser keeps it, and the front page no longer says it was cleared
  const keepSaved = (): void => { savedHere = true; wiped = false; void kept?.keep(); };
  // what this load finds saved is kept, whether or not its PC answers (a PC page whose PC is off never reaches the app)
  if (kept !== null) {
    void Promise.all([store.list(), account.stored()]).then(([devices, signIn]) => {
      if (devices.length > 0 || signIn !== undefined) { keepSaved(); return; }
      if (savedHere || !kept.before()) return;
      wiped = true;
      if (shell !== null && app === null && shown !== null) show(shown);
    }, (error: unknown) => { console.warn("Ovis: this browser's saved pairings could not be read", error); });
  }
  accountRead = !account.enabled;
  // the PC page this shell opens acts on the account through these: Settings → Devices and PCs → Manage account
  keepShellAccount(account.enabled ? {
    refreshPcs: async (owner) => {
      const [devices, stored] = await Promise.all([store.list(), account.stored()]);
      const view = account.state, signedIn = account.signedInAs, key = account.openKey;
      if (stored?.account !== owner || signedIn?.account !== owner || !sameSignIn(stored, signedIn) || view?.kind !== "signed-in" || !view.pcs) return;
      // Both surfaces use the launch candidates. Below, reuse sidebar sessions when present
      // and leave the page PC to refreshConnectedPcs.
      const targets = candidates(devices);
      // A hint may wait for the next mailbox pull. Unlike a launch, it need not probe a
      // PC the directory marks off: even a local clock ahead of the service can cause that mark.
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
          // The probe or a refused account-key open can outlive a saved pairing change.
          const saved = await store.get(device.server_id);
          const target = targets.find(item => item.server_id === device.server_id);
          if (!target || !hintTarget(target) || account.state !== view || (saved && savedEntryCheck(saved) !== undefined)
            || (!accountOpensAll && (saved?.device_id !== device.device_id || saved?.public_spki !== device.public_spki))) throw new Error("PC no longer available for a background open");
          return open(offerOf(device), { store: withAccountDevice(store, device), label, accountOpensAll, signal,
            ...(directSocket ? { directSocket, ...(directTailnet ? { directTailnet } : {}) } : {}) });
        },
      });
    },
    signOut: (shown) => { clearRelayHints(); account.signOut(shown); },
    leave: async (shown) => { const outcome = await account.leave(shown); if (outcome.left) clearRelayHints(); return outcome; },
    signInAgain: (provider, purpose) => account.signInAgain(provider, entry.serverId ?? undefined, purpose),
    signInAgainForMethod: (shown, add) => account.signInAgainForMethod(shown, add, entry.serverId ?? undefined),
    signOutEverywhere: async (confirmed) => { const result = await account.signOutEverywhere(entry.serverId ?? undefined, confirmed); if (result === null) clearRelayHints(); return result; },
    freshSignIn: account.freshSignIn,
    methods: account.methods,
    offered: account.listed,
    addMethod: async (provider, shown) => { await account.addMethod(provider, shown, entry.serverId ?? undefined); },
    removeMethod: account.removeMethod,
    methodsChange: () => account.methodsChange,
    deleteAccount: async () => {
      await account.deleteAccount();
      const now = account.state;
      if (now?.kind === "signed-out") clearRelayHints();
      return now?.kind === "signed-in" ? now.deleteError ?? null : null;
    },
  } : null);
  /**
   * What the confirm says now. Signed in, nothing can be confirmed until the directory is read: before that, whether
   * the pairing adds the PC to the account is not known. A directory whose read failed, or was not answered in time,
   * says nothing about now, and the PC then counts as one this pairing adds. A sign-in that was not read in time
   * (the store did not answer, or a sign-in's return did not finish) counts as none: the pairing then uses a key of
   * the device's own, which only ever keeps a PC out of an account.
   */
  const confirmOf = (offer: RelayOffer): Extract<RelayShellState, { kind: "confirm" }> => {
    const view = account.state, signIn = account.signedInAs;
    const said = confirming || ((!accountRead || view?.kind === "signing-in") && !unanswered) ? "checking" as const
      : view?.kind !== "signed-in" ? undefined
      : signIn === undefined || (view.pcs === null && !unanswered) ? "checking" as const
      : !unanswered && view.error === null && account.directory.some((pc) => pc.server_id === offer.server_id) ? "listed" as const : "unlisted" as const;
    const state: Extract<RelayShellState, { kind: "confirm" }> = { kind: "confirm", offer, ...(said === undefined ? {} : { account: said }), ...(confirming && pressed !== undefined ? { pressed } : {}), ...(sheetJoin?.alone ? { alone: true as const } : {}) };
    if (signIn !== undefined && (said === "listed" || said === "unlisted")) drawnFor.set(state, signIn);
    return state;
  };
  const waitForRead = (): void => {
    clearTimeout(readWait);
    // fixed wait: a sign-in or an account service that takes longer than this counts as one that did not answer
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
    // fixed wait: see ACCOUNT_READ_WAIT_MS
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
  const keepRelayHint = (device: SavedDevice, hint?: string): void => {
    if (device.relay_hint === hint) return;
    void store.update(device.server_id, (current: SavedDevice | undefined) => {
      if (!current) throw new PcForgotten();
      if (current.device_id !== device.device_id || current.public_spki !== device.public_spki || current.relay !== device.relay) return current;
      const { relay_hint: _old, ...row } = current;
      return hint === undefined ? row : { ...row, relay_hint: hint };
    }).catch((error: unknown) => { if (!(error instanceof PcForgotten)) console.warn("Ovis: the pairing's route hint was not saved", error); });
  };
  const clearRelayHints = (): void => { void store.list().then((devices) => { for (const device of devices) keepRelayHint(device); }).catch(() => undefined); };
  const syncRelayHints = (devices: readonly RelayDevice[]): void => {
    const extras = new Map(accountProbeTargets().map((target) => [target.server_id, target]));
    const statuses = sweep.status;
    const directoryKnown = accountRead && account.state?.kind === "signed-in" && account.state.pcs !== null;
    for (const device of devices) {
      const status = statuses.get(device.server_id);
      const answeredRelay = status?.kind === "answered" && status.route === "relay" ? status.relay : undefined;
      // Evaluate the answered relay and the directory relay separately so answering on the global relay never erases
      // an eligible regional fallback hint from the directory.
      const answeredHint = directoryRelayHint(device.relay, device.relays, answeredRelay);
      const directoryHint = directoryRelayHint(device.relay, device.relays, extras.get(device.server_id)?.relay);
      const hint = answeredHint ?? directoryHint;
      if (hint !== undefined) keepRelayHint(device, hint);
      else if ((device.relays !== undefined && device.relays.length > 0) || directoryKnown) keepRelayHint(device);
    }
  };
  /** Saved PCs that cold launch found offline before the initial directory read supplied any regional relay hint. */
  let launchOfflineSaved: readonly RelayDevice[] = [];
  let ownOffline: { readonly id: string; readonly finding: PcFinding } | null = null;
  const sweep = createPcSweep(store, { active: frontUp, redraw: () => { if (shown?.kind === "list") syncRelayHints(shown.devices); if (shown) show(shown); } }, { ...(mount.checkPc ? { probe: mount.checkPc } : {}), ...(directSocket ? { directSocket: (url: string) => directSocket(url, false) } : {}), extraTargets: accountProbeTargets, extraOwner: () => account.signedInAs?.account ?? null, deferOnVisible: () => account.state?.kind === "signed-in" });
  // one function for every render: RelayShell checks the PCs again whenever it changes
  const checkPcs = (): void => { void sweep.check(); };
  const toFront = (): void => {
    entries++;
    if (shown?.kind === "ready") {
      cancelAttempt(); sheetJoin = null; entry = { serverId: null, offer: null, damaged: false };
      window.history.replaceState(window.history.state, "", "/");
      void account.load(null).then(showFront);
      return;
    }
    cancelAttempt(); navigate("/");
  };
  const show = (screen: RelayShellState, attempt?: Attempt | null): void => {
    const state = attempt?.accountOpen === undefined ? screen : { ...screen, accountSignIn: true as const };
    shown = state;
    const pcStatus = new Map(sweep.display);
    // The wait may have ended with checks still queued or running. Draw their list now; only
    // call it offline once this page actually found no PC, not because the relay budget was full.
    let displayed = state;
    if (state.kind === "list" && state.noneOnline && launchSaved.some(id => {
      if (!state.devices.some(pc => pc.server_id === id) || keptOpenFailure(id) !== undefined) return false;
      const now = sweep.status.get(id), found = now?.kind === "checking" ? now.previous : now;
      return found?.kind !== "offline" || found.reason !== "pc";
    })) {
      const { noneOnline: _unknown, ...list } = state;
      displayed = list;
    }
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
      state: displayed, scoped, iosTab, wiped, addEntry: !scoped && entryHash === "#add", pcStatus, onCheckPcs: checkPcs, onFindPc: () => void findPc(), onPair: confirmed, onRetry: retry, onCancel: cancel, onBack: toFront, onForget: forget, onForgetSaved: forgetSaved,
      onCheckPc: (id: string, reopen = keptOpenFailure(id) !== undefined) => void (reopen ? findPc(id) : sweep.checkOne(id, "front", { devices: state.kind === "list" ? state.devices : [] })), onUpdate: updates.update, onMatch: match, onCodeStart: codeStart, onCodeSubmit: codeSubmit, onCodeMatch: codeMatch, onOpenPc: openPc,
      sheetJoin, launchJoin: entry.serverId !== null && launchJoinFor(entry.serverId), onWaitAgain: () => void waitAgain(),
      signedIn: account.state?.kind === "signed-in", onAskAgain: () => void askAgain(),
      ...(account.enabled ? { onSignIn: signInFirst ? signInToPair : unpaired !== null ? signInForPc : account.signIn,
        onSignInAgain: (provider: AccountProvider) => account.signInAgain(provider, entry.serverId ?? undefined),
        accountProviders: offered ?? account.providers, onRefreshAccount: () => account.refreshNow() } : {}),
    })))); account.armRefresh();
  };
  // the parts cut out of this closure (shellFront.ts, shellFailure.ts, shellConnect.ts) act on its state through these
  // ports: its constants as they are, its variables through getters and setters, so the state keeps its one owner here
  const ports: ShellPorts = {
    account, accountProbeTargets, askNewScan, codeLapsed, confirmOf, countOpen, decisions, directSocket, directTailnet,
    enrolling, frontUp, keepRelayHint, keepSaved, label, lastRead, launchStays, launchedHere, linking, markedPairings,
    mount, navigate, open, readAgain, refusedLinks, registerPending, replace, show, store, sweep, syncRelayHints,
    get cancelAttempt() { return cancelAttempt; }, get connect() { return connect; },
    get consentOf() { return consentOf; }, get endpointOf() { return endpointOf; }, get failed() { return failed; },
    get findDirectoryHint() { return findDirectoryHint; }, get forgetRow() { return forgetRow; },
    get joinAtOnce() { return joinAtOnce; }, get joinPc() { return joinPc; }, get moveAway() { return moveAway; },
    get pair() { return pair; }, get rowToJoin() { return rowToJoin; }, get updates() { return updates; },
    get waitForPcRead() { return waitForPcRead; },
    get accountLaunch() { return accountLaunch; }, set accountLaunch(value) { accountLaunch = value; },
    get accountRead() { return accountRead; },
    get accountTried() { return accountTried; }, set accountTried(value) { accountTried = value; },
    get app() { return app; }, set app(value) { app = value; },
    get awayCheckAt() { return awayCheckAt; }, set awayCheckAt(value) { awayCheckAt = value; },
    get checked() { return checked; }, set checked(value) { checked = value; },
    get entries() { return entries; },
    get last() { return last; }, set last(value) { last = value; },
    get lastPc() { return lastPc; }, set lastPc(value) { lastPc = value; },
    get launchCard() { return launchCard; }, set launchCard(value) { launchCard = value; },
    get launchOfflineSaved() { return launchOfflineSaved; }, set launchOfflineSaved(value) { launchOfflineSaved = value; },
    get launchResumed() { return launchResumed; },
    get launchSaved() { return launchSaved; }, set launchSaved(value) { launchSaved = value; },
    get launched() { return launched; }, set launched(value) { launched = value; },
    get launching() { return launching; },
    get left() { return left; }, set left(value) { left = value; },
    get noneOnline() { return noneOnline; }, set noneOnline(value) { noneOnline = value; },
    get shown() { return shown; },
    get signedInNow() { return signedInNow; },
    get transport() { return transport; }, set transport(value) { transport = value; },
    get waitingPc() { return waitingPc; }, set waitingPc(value) { waitingPc = value; },
    get waitingPcName() { return waitingPcName; }, set waitingPcName(value) { waitingPcName = value; },
    get comparison() { return comparison; }, set comparison(value) { comparison = value; },
    get entry() { return entry; }, set entry(value) { entry = value; },
    get holdTimer() { return holdTimer; }, set holdTimer(value) { holdTimer = value; },
    get ownOffline() { return ownOffline; }, set ownOffline(value) { ownOffline = value; },
    get sheetJoin() { return sheetJoin; },
    get challenge() { return challenge; }, set challenge(value) { challenge = value; },
    get directoryHintRead() { return directoryHintRead; }, set directoryHintRead(value) { directoryHintRead = value; },
    get frontSteps() { return frontSteps; }, set frontSteps(value) { frontSteps = value; },
    get hintAbort() { return hintAbort; }, set hintAbort(value) { hintAbort = value; },
    get openedBy() { return openedBy; }, set openedBy(value) { openedBy = value; },
    get opening() { return opening; }, set opening(value) { opening = value; },
    get shell() { return shell; }, set shell(value) { shell = value; },
  };
  const { showFront, automaticTarget, reachable, candidates, findPc, moveAway } = createShellFront(ports);
  const { failed, forgetRow, accountOpenAgain, readAccountWithin, accountWayNow } = createShellFailure(ports);
  const { connect, endpointOf, findDirectoryHint, enroll, keepOwnAnswer, enterApp, accepted } = createShellConnect(ports);
  /**
   * Ask again on the line that says this device was removed from its PC (#16): that PC's join, asked at once on its own
   * page, as a launch asks it. The front page's launch would open the PC by the account key again, which it just refused,
   * and land here once more: it asks the account's PCs again only where the account's row offers no join for this one.
   */
  const askAgain = async (): Promise<void> => {
    const pc = shown?.kind === "failed" && shown.server_id !== undefined ? rowToJoin(shown.server_id) : undefined;
    cancelAttempt();
    if (pc !== undefined && await joinAtOnce(pc)) return;
    const loaded = entries;
    if (await issueLaunch(decisions, { resume: true }, () => entries === loaded)) navigate("/");
    else if (entries === loaded) toFront();
  };
  /** Check again on the line that says to turn a PC on: the sign-in's launch once more, over the account's PCs as read now. */
  const waitAgain = async (): Promise<void> => {
    if (left || !frontUp()) return;
    await account.load(null);
    accountTried = false; signedInNow = true;
    try { await showFront(); } finally { signedInNow = false; }
  };
  /** when this page last asked the other PCs whether one is on, after its own PC went away */
  let awayCheckAt = -Infinity;
  /**
   * #16: `pc`'s join, asked at once on its own page, where the PC pops its approval by itself. False, with nothing done,
   * where the browser cannot record its navigation: no join a reload could open by the account's key. `leaving`: a launch sends
   * the front page to it.
   */
  const joinAtOnce = async (pc: MyPc, leaving = false): Promise<boolean> => {
    if (!keepLaunchJoin(pc.server_id)) return false;
    // a PC new in the account that no device is in yet takes the number its screen shows, as on its own page
    const fresh = newPcs([pc], Date.now()).length > 0;
    if (leaving) left = true;
    await joinPc(pc, { confirmed: true, sheet: fresh ? "new" : "join", alone: true, ...(fresh ? { typed: true } : {}) });
    return true;
  };
  const joinPc = async (pc: Pick<MyPc, "server_id" | "join"> & { readonly name?: string | undefined }, options: { confirmed?: true; typed?: true; sheet: "new" | "join"; alone?: true; pairingFallback?: true }): Promise<void> => {
    if (!pc.join) return;
    const offer: RelayOffer = { v: 1, server_id: pc.server_id, ...pc.join, ...(pc.name === undefined ? {} : { name: pc.name }) };
    await sendOffer(offer, { sheet: { mode: options.sheet, server_id: pc.server_id, ...(options.alone ? { alone: true } : {}), ...(options.pairingFallback ? { pairingFallback: true } : {}) }, ...(options.typed ? { typed: true } : {}), ...(options.confirmed ? { confirmed: true } : {}) },
      options.alone && serverScopePath(pc.server_id) === window.location.pathname ? replace : navigate);
  };
  /** The account's row for this PC, as last read, when this device is not paired with it and may ask to join it. */
  const rowToJoin = (serverId: string): MyPc | undefined => {
    const view = account.state;
    // only a row this device has no pairing for carries a join (myPcs)
    return view?.kind === "signed-in" ? view.pcs?.find((pc) => pc.server_id === serverId && pc.join !== undefined) : undefined;
  };
  /** A launch's join card stays a join until someone follows a link to the PC. */
  const accountOpenOf = (serverId: string): Attempt | null =>
    launchJoinFor(serverId) || rowToJoin(serverId) === undefined ? null : accountWayNow(serverId);
  // The observation and the eventual open error may arrive while the same directory read is still running.
  let directoryHintRead: { readonly attempt: Attempt; readonly result: Promise<string | undefined> } | undefined;
  /**
   * D5: the waits for a PC to read this device's sign-in from the account, saying so meanwhile. UNSEEN_KEY_TRIES tries,
   * UNSEEN_KEY_RETRY_MS apart: past the PC's read for refused sign-ins, at most once a minute (server/account/mailbox.ts
   * SIGN_IN_PULL_MS), and its own read every five minutes (MAILBOX_PULL_MS). An automatic open starts them once per
   * sign-in and PC, across tabs; a Try again always does. After the last one the page says the PC has not
   * added this device yet, with Try again.
   */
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
  /** the attempt whose wait for the PC's read is counting down, until its timer fires: leaving the page ends it (pagehide, below) */
  let unseenWait: Attempt | null = null;
  // a page left during that wait tries nothing more, even kept whole by the browser (back/forward cache): coming back
  // loads it again (`left`, the pageshow above), which asks the one rule anew
  window.addEventListener("pagehide", () => {
    const pairingByCode = app === null && opening !== null && shown?.kind === "connecting" && last?.code && !last.paired;
    if ((unseenWait !== null && last === unseenWait) || pairingByCode) {
      cancelAttempt();
      left = true;
    }
  });
  // The phone replaces the WebView when choosing another PC. Its original open may be older than a kept fact;
  // carry the carrier it actually has now, never the saved address of one it lost.
  const leavingPc = () => { if (app && transport && last) keepOwnAnswer(transport, last); };
  window.addEventListener(PAGE_LEAVING_EVENT, leavingPc);
  window.addEventListener("pagehide", leavingPc);
  const openPc = (): void => { if (app === null && shown?.kind === "ready" && transport && last) enterApp(transport, last); };
  const updates = createUpdateFlow(mount.shellVersion ?? __APP_VERSION__, {
    show: (state) => show(state, last), failed, reload: mount.reload ?? (() => reloadPage(entry.serverId)),
    // a marked pairing's first link has not passed: the record a refusal restores is kept in this page only
    holdsReload: (attempt) => markedPairings.has(attempt.offer.server_id),
    accepted,
  }, store);
  /** `consent`: the sign-in the confirm named, `null` when it said the device gets a key of its own; absent for the sheet's join, which acts as whoever is signed in. */
  const pair = (consent?: AccountSession | null, addIfMissing = false): void => {
    if (entry.offer === null || shown?.kind !== "confirm") return;
    void connect({ ...(addIfMissing ? { addIfMissing: true } : {}), offer: entry.offer, code: entry.offer.code !== undefined, paired: false, codeless: entry.offer.code === undefined, typed: handoff?.typed === true, ...(entry.offer.code !== undefined && handoff?.codeTyped === true ? { codeTyped: true } : {}), ...(consent === null ? { accountless: true } : consent ? { signIn: consent } : {}) });
  };
  /**
   * The confirm's button. What was confirmed is what the screen said, about the account it named: the sign-in and its
   * directory are read again, and a pairing that would now do something else (another tab signed out, or in, as the
   * same account or another; the PC left the directory) is asked about again instead of made. A press that cannot be
   * shown to match what was drawn pairs nothing. A confirm that said "a key of its own" pairs without the account.
   */
  const confirmed = (): void => {
    const asked = shown, offer = entry.offer;
    if (offer === null || asked?.kind !== "confirm") return;
    // A sheet press can open the PC by the same account key as its own page.
    if (sheetJoin !== null) {
      const go = (): void => {
        if (entry.offer !== offer || shown?.kind !== "confirm") return;
        const open = sheetJoin?.pairingFallback === true ? null : accountOpenOf(offer.server_id);
        if (open === null) pair(); else void connect(open);
      };
      const view = account.state;
      if (account.enabled && (!accountRead || view?.kind === "signing-in" || (view?.kind === "signed-in" && view.pcs === null && view.error === null))) readAgain(offer, go);
      else go();
      return;
    }
    if (asked.account === "checking") return;
    if (!account.enabled) { pair(null); return; }
    const named = drawnFor.get(asked);
    // a confirm that names an account was drawn for a sign-in: without one, there is nothing it can be held to
    if (asked.account !== undefined && named === undefined) { show(confirmOf(offer)); return; }
    readAgain(offer, (now) => {
      // another link took this one's place meanwhile: it is asked about, and not paired with
      if (entry.offer !== offer || now.offer !== offer || now.account !== asked.account) return;
      const holds = drawnFor.get(now);
      if (named === undefined ? holds !== undefined : holds === undefined || !sameSignIn(named, holds)) return;
      pair(named ?? null, true);
    }, asked);
  };
  const consentOf = (attempt: Attempt): AccountSession | null | undefined => attempt.accountless ? null : attempt.signIn;
  /**
   * A provider on the failure screen of a marked pairing that stopped for a sign-in: the sign-in starts with the offer (a web
   * sign-in leaves the page, and its pending record carries the offer back), timed from the scan: every try counts from it.
   */
  const signInToPair = (provider: AccountProvider): void => {
    const offer = entry.offer;
    if (offer === null) return;
    if (codeLapsed(offer)) { askNewScan(offer); return; }
    signInFor = { offer, at: scanned?.offer === offer ? scanned.at : Date.now() };
    account.signIn(provider, signInFor);
  };
  /**
   * Signed in: the same pairing's confirm, as after a scan, and nothing is paired until its button is pressed. A sign-in
   * that took longer than a code is good for asks for a new scan instead; the PC checks the code itself either way.
   */
  const resumePairing = (kept: PendingPairing): void => {
    signInFor = null;
    if (codeLapsed(kept.offer)) { askNewScan(kept.offer); return; }
    entry = { ...entry, offer: kept.offer, damaged: false };
    void arrived();
  };
  const cancelAttempt = (): void => { signInFor = null; press++; confirming = false; comparison = null; last = null; ownOffline = null; clearTimeout(holdTimer); opening?.abort(); opening = null; hintAbort?.abort(); hintAbort = null; frontSteps?.abort(); frontSteps = null; updates.cancel(); if (transport && !enrolling.has(transport)) transport.close(); transport = null; };
  const retry = (): void => {
    if (shown?.kind === "ready" && shown.enrollment === "failed" && transport && last) { show({ ...shown, enrollment: "pending" }); enroll(transport, last); return; }
    if (last === null || !(shown?.kind === "failed" || shown?.kind === "outdated" || shown?.kind === "offer-changed" || shown?.kind === "compare" && shown.wrong)) return;
    updates.cancel(); transport?.close(); transport = null; clearPcRefusal(last.offer.server_id);
    // an account sign-in that ended on the PC not having read this device's sign-in, or on the account not answering: the
    // account sign-in again, by the one rule and the key a read made now gives, never the key the failed attempt carried
    if (shown.kind === "failed" && (shown.failure === "not-added-yet" || shown.failure === "account-unreachable") && last.accountOpen !== undefined) { void accountOpenAgain(last, 0); return; }
    void connect({ ...last, compared: false });
  };
  const match = (typed?: string): void => {
    const current = comparison;
    if (current === null) return;
    comparison = null;
    if (current.typed && typed !== current.digits) {
      opening?.abort(); opening = null;
      show({ kind: "compare", name: current.name, digits: "", confirmed: false, typed: true, wrong: true, challenge });
      return;
    }
    handoff = undefined;
    show({ kind: "compare", name: current.name, digits: current.typed ? "" : current.digits, confirmed: true, typed: current.typed, challenge,
      ...(current.alone ? { alone: true as const } : {}), ...(current.approveOn === undefined ? {} : { approveOn: current.approveOn }) });
    current.matched();
  };
  const codeStart = (): void => { cancelAttempt(); codeOffer = null; show({ kind: "code-entry", failure: null }); };
  const codeSubmit = (input: string): void => {
    if (shown?.kind !== "code-entry") return;
    const controller = new AbortController(); opening = controller; codeOffer = null;
    show({ kind: "code-looking" });
    findByCode(input, { signal: controller.signal, ...(codeRelay ? { relay: codeRelay } : {}) }).then((offer) => {
      if (controller.signal.aborted) return;
      codeOffer = offer; show({ kind: "code-compare", offer });
    }, (error: unknown) => { if (!controller.signal.aborted) show({ kind: "code-entry", failure: error instanceof TypedCodeError ? error.failure : "unreachable" }); });
  };
  const codeMatch = (): void => { const offer = codeOffer; codeOffer = null; if (offer) void sendOffer(offer, { confirmed: true, codeTyped: true }, navigate); };
  const cancel = (): void => {
    if (entry.serverId !== null && launchJoinFor(entry.serverId)) keepLaunchJoin(null);
    // whatever this page's own load is still waiting for (its saved pairing, the account, a launch) is no longer wanted
    entries++; accountLaunch = false; launchCard = null; launchOfflineSaved = [];
    if (shown?.kind === "ready") { toFront(); return; }
    cancelAttempt(); handoff = undefined; codeOffer = null;
    if (scoped) toFront(); else void showFront();
  };
  const forget = (): void => {
    const serverId = last?.offer.server_id ?? entry.serverId, name = last?.offer.name ?? null;
    cancelAttempt(); entry = { ...entry, offer: null };
    if (serverId !== null) endPairingSubject(decisions, serverId);
    void (async () => { if (serverId !== null) { sweep.forget(serverId); account.cancelEnrollment(serverId); await forgetSavedPc(serverId, store); sweep.forget(serverId); await settleKept(); } show({ kind: "forgotten", name }); })();
  };
  // one of this phone's pairings forgotten from the front page's list: as Forget this PC does, then redraw account rows
  const forgetSaved = (serverId: string): void => {
    endPairingSubject(decisions, serverId);
    void (async () => {
      sweep.forget(serverId);
      account.cancelEnrollment(serverId);
      await forgetSavedPc(serverId, store);
      sweep.forget(serverId);
      await settleKept();
      await account.redraw();
      // If the forgotten PC remains listed as an unpaired account directory row, probe its own directory route now.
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
    // the PC's page a web sign-in's return went on to: taken first, so a page that cannot use it (a damaged or forged
    // link) still clears it, and no later scan of that PC reads it
    const back = handoff?.back;
    if (entry.damaged) { show({ kind: "failed", failure: "bad-offer", name: null, detail: null }); return true; }
    // a link that puts another key under this PC's id is never paired with, before or after a
    // Forget: it is no attempt (nothing retries it) and it touches no saved key
    if (entry.offer !== null && forgedOffer(entry.offer)) {
      show({ kind: "forged", name: entry.offer.name ?? null, mismatch: keyMismatch(entry.offer.server_id, [{ key: entry.offer.server_public_key, from: "link" }]) });
      entry = { ...entry, offer: null };
      return true;
    }
    if (entry.offer !== null) {
      // the pairing goes on as the sign-in left it, timed from its scan; a note that came too late leaves that code expired
      scanned = back !== undefined ? { offer: entry.offer, at: back.at } : scanned?.offer === entry.offer ? scanned : { offer: entry.offer, at: Date.now() };
      if (back !== undefined && codeLapsed(entry.offer)) { askNewScan(entry.offer); return true; }
      if (back?.refused != null) {
        refusal = back.refused;
        refusalProvider = back.provider;
        show({ kind: "failed", failure: "sign-in-first", name: entry.offer.name ?? null, detail: null, server_id: entry.offer.server_id, account: withRefusal(account.state) });
        return true;
      }
      sheetJoin = handoff?.sheet ?? null;
      if (sheetJoin || !accountRead) void account.load(null).finally(() => { if (!accountRead) void accountChanged(); });
      show(confirmOf(entry.offer));
      if (account.enabled && sheetJoin === null) waitForRead();
      if (handoff?.confirmed && (sheetJoin !== null || entry.offer.code !== undefined)) {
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

  // a pairing link pasted into this tab while a screen is up changes only the fragment, which
  // loads nothing: it is taken off the address and asked about like one the page loaded with
  window.addEventListener("hashchange", () => {
    if (app !== null || window.location.hash === "") return;
    // an old control page address typed into an open tab lands on the app, as one the page loaded with does
    if (!scoped && oldDashboardHash(window.location.hash)) {
      const list = shown?.kind === "list" || (shown?.kind === "empty" && shown.account?.kind === "signed-in");
      window.history.replaceState(window.history.state, "", list ? PC_LIST_URL : "/"); return;
    }
    const next = shellEntry(takeEntryUrl(window));
    if (next.offer === null && !next.damaged) return;
    cancelAttempt();
    sheetJoin = null;
    entry = next;
    entries++;
    void arrived();
  });


  const unmoved = (): boolean => !navigatedSinceEntry() && entries === 0;
  const stillWanted = async (): Promise<boolean> => unmoved() && await account.stored() === undefined && unmoved();
  /**
   * A sign-in started for this PC's own page: a browser's comes back on the front page alone, which its pending record
   * sends back here once it succeeded (load's `toPc`); the phone app's sheet comes back to this page.
   */
  const signInForPc = (provider: AccountProvider, wanted?: () => boolean | Promise<boolean>): void => {
    account.signIn(provider, undefined, wanted, entry.serverId ?? undefined);
  };
  /**
   * `#sign-in=<provider>` (boot took it off the address, so a reload or Back starts nothing): that provider's sign-in
   * starts once, exactly as a press of its button on this page would. Nothing starts for a provider the account service
   * did not name, on a page signed in (in any tab: the stored session is read right before), or once the page moved
   * since its load (a link, an offer, Back), which is asked again right before the page leaves for the provider.
   */
  const entrySignIn = async (start: (provider: AccountProvider, wanted: () => Promise<boolean>) => void): Promise<void> => {
    const asked = account.enabled ? signInEntry(entryHash) : null;
    if (asked === null || !unmoved() || account.state?.kind === "signed-in") return;
    const provider = (await account.listed()).find((id) => id === asked);
    // asked before it starts, and again once its pending record is written, right before the page leaves for the provider
    if (provider !== undefined && await stillWanted()) start(provider, stillWanted);
  };
  /**
   * change 8: the account's own way into a PC of the account whose pairing here never finished, made first when the one
   * rule (pcOpenability) opens it by the account key, with that pairing's attempt after it (pairingAfter). Such a pairing
   * has nothing to open at once (it would ask to pair again), so the page reads the account first, as for a PC with no
   * pairing (openUnpaired). A finished pairing opens its PC's page at once and never waits on the account (#16);
   * the account key goes first for it where the account's read is already in hand (otherPcsShell, desktopPcs). Null to
   * resume the pairing as before when there is no registered account key or no verified account route.
   */
  const accountFirst = async (saved: RelayDevice, pairing: Attempt): Promise<Attempt | null> => {
    if (!account.enabled) return null;
    show({ kind: "connecting", name: saved.name ?? null });
    if (!await readAccountWithin()) return null;
    const way = accountWayNow(saved.server_id);
    return way === null ? null : { ...way, pairingAfter: pairing };
  };
  /**
   * A PC's own page that this device has no pairing for: a PC of the account that needs this device approved joins
   * right here, on a screen of its own, and never the list (which only the tabs open). Signed out, the page asks for a
   * sign-in first (its link may name the provider: the QR code a PC in an account shows on Add a connection), and
   * joins once signed in.
   */
  const openUnpaired = async (loaded: number): Promise<void> => {
    const serverId = entry.serverId;
    if (serverId === null) return;
    if (!account.enabled) { show({ kind: "empty" }); return; }
    show({ kind: "connecting", name: null });
    await account.load(null);
    if (entries !== loaded) return;
    const joinable = rowToJoin(serverId);
    const fresh = joinable !== undefined && newPcs([joinable], Date.now()).length > 0;
    // Finish an active invitation before trying to sign in to the added PC. A listing alone has not joined it.
    if (fresh && joinable.joined !== true) {
      await joinPc(joinable, { sheet: "new", alone: true, typed: true, pairingFallback: true });
      return;
    }
    // If the directory offers no account-key way in, keep the ordinary pairing sheet.
    const open = accountOpenOf(serverId);
    if (open !== null) {
      await connect(open);
    } else if (joinable !== undefined) {
      // Only a one-use offer handoff sends a join without a new press. The bare entry only restricts account open.
      await joinPc(joinable, { sheet: fresh ? "new" : "join", alone: true, ...(fresh ? { typed: true } : {}) });
    } else if (account.state?.kind === "signed-out") {
      unpaired = loaded;
      show({ kind: "empty", account: account.state });
      await entrySignIn(signInForPc);
    }
    else show({ kind: "empty" });
  };

  if (await arrived()) return;
  if (entry.serverId !== null) {
    const loaded = entries;
    const saved = await store.get(entry.serverId);
    const consent = saved === undefined ? undefined : savedEntryCheck(saved);
    // a link taken meanwhile owns the page: this load's own entry is not opened, joined or drawn over it
    if (entries !== loaded) return;
    if (saved === undefined) await openUnpaired(loaded);
    // a key saved from a forged link (an earlier build saved before admission): Forget removes it
    else if (consent === "identity-changed") show({ kind: "failed", failure: "identity-changed", name: saved.name ?? null, detail: null, mismatch: keyMismatch(saved.server_id, [{ key: saved.server_public_key, from: "saved" }]) });
    else {
      // this load follows a reload before the app opened, of a pairing whose confirm named a sign-in: it goes on under
      // that sign-in alone. Another one stored by now, or none, gets nothing of it: the PC opens with the key this
      // page holds and joins no account, as after a confirm that said "a key of its own"
      const active = consent?.owner ? await account.stored() : undefined;
      const subject = consent !== undefined ? (consent?.owner && active?.sign_in_id === consent.owner.sign_in_id && active.account === consent.owner.account ? active : null)
        : await pairingSubject(decisions, saved.server_id, account.stored);
      if (entries !== loaded) return;
      const restricted = subject !== undefined, accountless = subject === null, signIn = subject ?? undefined;
      const relayHint = directoryRelayHint(saved.relay, saved.relays, saved.relay_hint);
      const pairing: Attempt = { ...(consent ? { consent } : {}), offer: offerOf(saved), code: false, paired: saved.device_id !== null, retryEnrollment: enrollmentOf(saved) === "failed", ...(relayHint === undefined ? {} : { extraRelays: [relayHint] }), ...(accountless ? { accountless: true } : signIn ? { signIn } : {}) };
      // a pairing this load goes on with under a sign-in of its own, or none, is that pairing's alone
      const first = saved.device_id !== null || accountless || restricted ? null : await accountFirst(saved, pairing);
      if (entries !== loaded) return;
      await connect(first ?? pairing);
    }
    return;
  }

  await showFront();
  // the return of a sign-in that a marked pairing's failure screen started: that screen stays while the sign-in is read.
  // A newer navigation meanwhile (another PC's link, Back) keeps the sign-in but drops this pairing's screen and handoff
  const loaded = entries;
  let returning: PendingPairing | undefined;
  // the PC whose own page started the sign-in this load returns from: its connecting screen keeps this page from launching
  let returningPc: string | undefined;
  if (left) return;
  const addingMethod = await account.load(account.enabled ? signInReturn(new URL(mount.entryUrl).hash) : null, (kept) => {
    if (entries !== loaded) return;
    returning = kept;
    show({ kind: "failed", failure: "sign-in-first", name: kept.offer.name ?? null, detail: null, server_id: kept.offer.server_id, account: account.state });
  }, (outcome) => {
    // a PC's own page started it: signed in by this very sign-in, that page goes on and joins the PC, as soon as it is
    // traded and before any launch of this front page; refused, the front page says why
    if (returningPc !== undefined) {
      if (outcome?.refused === null && entries === loaded && !navigatedSinceEntry()) { left = true; navigate(serverScopePath(returningPc)); }
      return;
    }
    // then the PC's own page goes on with it, as after a scan, never this front page: a PC opens on its page (its worker,
    // its reloads, its Back), and the account service sends a browser back here alone. It goes as soon as the sign-in is
    // traded: the directory read after it waits on the account service, and the PC's confirm reads the account itself
    if (returning === undefined || entries !== loaded) return;
    const { offer, at } = returning;
    // judged by this sign-in's own end, never by a session another tab stored meanwhile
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
  // a sign-in that came back signed in (not refused or cancelled, whose reason the sign-in screen says)
  if (returning === undefined && account.methodsChange === undefined && signInReturn(entryHash) !== null && account.state?.kind === "signed-in" && frontUp()) { launching = signedInNow = true; await showFront(); signedInNow = false; }
  if (returning === undefined) await entrySignIn((provider, wanted) => account.signIn(provider, undefined, wanted));
}

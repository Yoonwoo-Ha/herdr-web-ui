// allow: SIZE_OK - One state-machine closure shares attempt ownership across connection, cancellation and admission handlers.
import { createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { encodeOffer, type RelayOffer } from "../../../shared/relay-offer.ts";
import { AccountOpenUnsupportedError, RelayPcOfflineError, RelayUnreachableError } from "../../../shared/relay-channel.ts";
import { hintedRelays } from "../../../shared/relay-regions.ts";
import { MuxProtocolError, type PairApprover } from "../../../shared/relay-mux.ts";
import { RelayShell } from "../../components/RelayShell.tsx";
import { accountDevice, withAccountDevice } from "../account/accountDevice.ts";
import { nextOpenStep, openRefusalOf } from "../account/openPc.ts";
import { directoryProbeTargets, isNewAccountPc, matchesDirectoryTarget, newPcs, type MyPc } from "../account/myPcs.ts";
import { noteSession, SEEN_PCS_MAX } from "../account/seenPcs.ts";
import { keepFinding, keptAbsence, keptOpenFailure } from "./keptPcFacts.ts";
import { importPublicKey } from "../../../shared/relay-e2ee.ts";
import { sameSignIn, SignedOutError } from "../account/service.ts";
import { indexedAccountStore, type AccountProvider, type AccountSession, type PendingPairing, type SignInKey } from "../account/store.ts";
import { SIGN_IN_MS, signInReturn } from "../account/signin.ts";
import { inNativeApp } from "../nativeApp.ts";
import { thisDeviceLabel } from "../phone.ts";
import { registerPendingPush } from "../push.ts";
import { alertPrefs, loadSettings, SettingsProvider } from "../settings.ts";
import { readAlertFilters, withAlertFilters } from "../alertFilters.ts";
import { onLazyChunkFailure } from "../lazyChunk.ts";
import { serverIdOfPath, serverScopePath } from "../shellMode.ts";
import { setTransport } from "../transport.ts";
import { takeEntryUrl, watchNavigation } from "./boot.ts";
import { nativeDirectSocket, nativeDirectTailnet } from "./directSocket.ts";
import { enrollmentOf, indexedDeviceStore, indexedPendingPush, ServerIdentityChangedError, type RelayDevice, type SavedDevice } from "./device.ts";
import { holdWaitMs } from "./joinHold.ts";
import { clearPcRemoved, markPcRemoved } from "./removedPcs.ts";
import { signInEntry, failureOf, forgedOffer, forgetsDevice, iosBrowserTab, keyMismatch, offerOf, pairsAgainWithoutKey, shellEntry, oldDashboardHash, markRemovedPc, offerDigest, openWayOf } from "./shellState.ts";
import { LOCAL_MACHINE } from "../../../shared/machines.ts";
import type { TelemetryOpenWay } from "../../../shared/telemetry.ts";
import { usageCounters } from "../usageCounters.ts";
import { setPcNewness, type PcNewness } from "./newPcHere.ts";
import type { AccountView, Attempt, RelayShellMount, RelayShellState, SheetJoin } from "./shellState.ts";
import { openRelayTransport, type RelayTransport } from "./transport.ts";
import { installOtherPcs, routedTransport } from "./otherPcs.ts";
import { shellOtherPcs } from "./otherPcsShell.ts";
import { offerFromCode, shellRelayOf, TypedCodeError } from "./pairCode.ts";
import { ADMISSION_WAIT_MS, ConsentChangedError, createAccountController } from "./accountController.ts";
import { pairingSubject, endPairingSubject, withPairingConsent, prepareHandoff, takeHandoff, type PairingHandoff } from "./pairingHandoff.ts";
import { importAdmissions, migratePageRestriction, readNewWindows } from "./legacyOpenPolicy.ts";
import { PC_LIST_URL, firstTabVisit, markTabVisited, issueLaunch, takeLaunch, goToShell, reloadOnForeignTraversal, setShellRoute, shellRoute } from "./shellRoute.ts";
import { keepShellAccount } from "../account/hostedSignIn.ts";
import { AccountPcError } from "../account/join.ts";
import { refusalOf } from "./firstLink.ts";
import { CHECK_GAP_MS, createPcSweep, directoryRelayHint } from "./pcSweep.ts";
import type { PcFinding, ProbeTarget } from "./pcStatus.ts";
import { accountLaunchOff, newPcLaunchNeedsPress, type AccountOpenIntent } from "./pcOpenability.ts";
import { ACCOUNT_READ_WAIT_MS, keyRefused, pairingTakesOver } from "./pcHub.ts";
import { accountOpenablePcs, lastFirst, openablePcs, pcOpenability } from "./pcPick.ts";
import { PAGE_LEAVING_EVENT } from "../paneLifetime.ts";
import { createUpdateFlow, loadObservedVersions, observedVersions, reloadPage, freshShellNext, forgetSavedPc } from "./updateFlow.ts";
export type { RelayShellMount } from "./shellState.ts";
export { forgetSavedPc } from "./updateFlow.ts";
declare const __APP_VERSION__: string;
const INTRODUCED_GRACE_MS = 15 * 60_000;
const HOLD_RETRY_MIN_MS = 1_000;
const HOLD_RETRY_MAX_MS = 30_000;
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
/** How long a failed saved-PC open waits at most for an optional directory relay hint before showing failure or failing over. */
export const DIRECTORY_HINT_WAIT_MS = 2_000;
/** How long a fresh account pairing waits for its link and sign-in before the PC opens anyway: a PC slow to answer must not hold the app. */
export const ACCOUNT_STEPS_WAIT_MS = 15_000;

/** the shell's one listener for a page Back restores from the browser's cache (a later mount, in tests, replaces it) */
let restored: ((event: PageTransitionEvent) => void) | null = null;

/** The PC a hand open was marking as chosen was forgotten meanwhile: nothing is written for it. */
class PcForgotten extends Error {
  constructor() { super("This PC was forgotten on this device"); this.name = "PcForgotten"; }
}

/**
 * The account PC whose join card a launch put up, waiting for the person's press: kept in this tab until that press opens
 * the PC (enterApp) or a Cancel ends it, so a reload of the card asks again rather than opening the PC by the account's
 * own way in (security-triage condition 3: nothing this device did not choose opens without a press).
 */
function keepLaunchJoin(serverId: string | null): boolean {
  try { setShellRoute({ join: serverId ?? undefined }); return true; } catch { return false; }
}
function launchJoinFor(serverId: string): boolean { return shellRoute().join === serverId; }

/**
 * A launch whose saved PC turned out off on its own page goes on at the front page with the account's PCs, as it would
 * have had the check said so in time: the return command belongs to the following history entry.
 */
function keepLaunchTried(tried: readonly string[]): void { setShellRoute({ tried }); }
function launchTried(): readonly string[] { return shellRoute().tried ?? []; }

/** the shell's one listener for a press on a PC's link, which ends a launch's join card for that PC */
let pressedJoin: ((event: MouseEvent) => void) | null = null;


/** How many saved PCs a launch asks, and how long it waits for one to answer before it opens none (My PCs lists them). */
const LAUNCH_PCS = 4;
const LAUNCH_WAIT_MS = 4_000;

/**
 * The saved PCs a launch may open, in the order it prefers them: the one opened last while it is still saved, then the
 * others. Only the first front page of this tab's session opens one (`opens`: it came with no fragment), whatever it
 * shows: Back from a PC, a Cancel on its page, or a reload lands on the front page and stays there. `signedIn`: the page
 * a sign-in returned to, which opens one once its sign-in is read, as the launch it continues would have. `resumed`:
 * the front page the PC a launch opened sent back because it was off, which goes on with the PCs not tried yet.
 */
function launchOrder(devices: readonly RelayDevice[], opens: boolean, last: string | null, signedIn = false, resumed = false): RelayDevice[] | null {
  try {
    const first = firstTabVisit();
    markTabVisited();
    if (!(opens && (first || signedIn || resumed))) return null;
    const tried = resumed ? launchTried() : [];
    if (!resumed) keepLaunchTried([]);
    // the PC opened last here was opened on this device; any other is one a person paired by hand here (openablePcs)
    return lastFirst(openablePcs(devices).filter((device) => !tried.includes(device.server_id)), last).slice(0, LAUNCH_PCS);
  } catch { return null; }
}

/**
 * The account's PCs a launch with no saved PC to open may go to, to ask to join one on its own page (approved on that PC
 * or a device already in): those this device has no pairing for, that have a way to join and were seen lately, the one
 * opened last first, then the one seen most recently. The launch asks the first its check does not find off. A PC new in the account (new_until) is asked
 * too (security-triage, #16): the request grants nothing, and its approval opens no session without a tap (App). One
 * with an account-key route is not asked: its sheet waits for a press, which can open by key or request a join.
 */
export function accountLaunchPcs(pcs: readonly MyPc[], last: string | null = null): (MyPc & { readonly join: NonNullable<MyPc["join"]> })[] {
  const open = pcs.filter((pc): pc is MyPc & { readonly join: NonNullable<MyPc["join"]> } => !pc.paired && pc.join !== undefined && !accountLaunchOff(pc));
  const seen = (pc: MyPc): number => pc.last_seen_at === null ? 0 : Date.parse(pc.last_seen_at);
  return [...open].sort((a, b) => Number(b.server_id === last) - Number(a.server_id === last) || seen(b) - seen(a));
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
  let windows: Readonly<Record<string, number>> | undefined;
  const windowRead = readNewWindows(decisions).then((known) => { windows = known; }, () => undefined);
  const admissionsRead = importAdmissions(decisions).then(() => true, () => false);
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
  if (entry.serverId !== null) await migratePageRestriction(decisions, entry.serverId);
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
  // the phone app's saved row for this app opens it at #pcs (app/web/connect.js), so that it is no launch: that is the
  // app's way to its front page. Anywhere else the old control page's addresses (#overview, #pcs, ...) land on the app,
  // as its bare address does: dropped from the address, and the launch goes on
  const linkedHash = new URL(mount.entryUrl).hash;
  const oldPage = !scoped && oldDashboardHash(linkedHash) && !(linkedHash === "#pcs" && inNativeApp());
  const entryHash = oldPage ? "" : linkedHash;
  if (!scoped && oldDashboardHash(linkedHash)) window.history.replaceState(window.history.state, "", "/");
  // a PC the person tapped on the phone app's connect screen (app/web/connect.js adds #picked): chosen now, not reopened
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
    if (app !== null && last !== null) setPcNewness(heldOf(last), recheckNewness);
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
  const show = (state: RelayShellState): void => {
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
      state: displayed, scoped, iosTab, wiped, addEntry: !scoped && entryHash === "#add", pcStatus, onCheckPcs: sweep.check, onFindPc: () => void findPc(), onPair: confirmed, onRetry: retry, onCancel: cancel, onBack: toFront, onForget: forget, onForgetSaved: forgetSaved,
      onCheckPc: (id: string, reopen = keptOpenFailure(id) !== undefined) => void (reopen ? findPc(id) : sweep.checkOne(id, "front", { devices: state.kind === "list" ? state.devices : [] })), onUpdate: updates.update, onMatch: match, onCodeStart: codeStart, onCodeSubmit: codeSubmit, onCodeMatch: codeMatch, onOpenPc: openPc,
      sheetJoin, launchJoin: entry.serverId !== null && launchJoinFor(entry.serverId), onWaitAgain: () => void waitAgain(),
      signedIn: account.state?.kind === "signed-in", onAskAgain: askAgain,
      ...(account.enabled ? { onSignIn: signInFirst ? signInToPair : unpaired !== null ? signInForPc : account.signIn,
        onSignInAgain: (provider: AccountProvider) => account.signInAgain(provider, entry.serverId ?? undefined),
        accountProviders: offered ?? account.providers, onRefreshAccount: () => account.refreshNow() } : {}),
    })))); account.armRefresh();
  };
  const showFront = async (): Promise<void> => {
    const before = shown;
    const [devices] = await Promise.all([store.list(), lastRead]);
    if (shown !== before) return;
    if (devices.length > 0 || account.state?.kind === "signed-in") keepSaved();
    // the app opens on a PC: the first front page of a launch goes straight into the PC this device opened last, by its
    // saved pairing (a page scoped to it connects with the key it holds; nothing is paired here), or, when that one does
    // not answer, the first other saved PC that does. None answering: the front page says no PC is online
    // nothing moved since the entry was read (a link, Back, a sheet's route): the page stays where it was taken
    // one launch a page: a sign-in that lands after a launch found no PC answering asks none of them again
    const order = left || launched || launchStays() || entries !== 0 ? null : launchOrder(devices, launching, lastPc, signedInNow, launchResumed);
    // a launch with no saved PC answering goes on to the account's PCs this device is not in yet, once they are read
    // and so does a sign-in that finished on this page after the launch, which read no account yet. A later front page
    // of the tab opens nothing by any key: launchOrder's first visit is the one gate for every way in
    if (order !== null || (signedInNow && !accountTried && !left && !launchStays() && entries === 0)) accountLaunch = true;
    if (order !== null && order.length > 0) {
      launched = true;
      launchSaved = order.map(pc => pc.server_id);
      const loaded = entries, asking: RelayShellState = { kind: "connecting", name: order[0]?.name ?? null };
      const initialExtras = new Map(accountProbeTargets().map((target) => [target.server_id, target]));
      const hadHintBefore = new Set(order
        .filter((device) => directoryRelayHint(device.relay, device.relays, initialExtras.get(device.server_id)?.relay) !== undefined)
        .map((device) => device.server_id));
      show(asking);
      const pc = await reachable(order.map((device): LaunchTarget => ({ server_id: device.server_id, target: device, source: "saved" })));
      // a Cancel or a link meanwhile owns the page
      if (entries !== loaded || shown !== asking) { accountLaunch = false; launchOfflineSaved = []; return; }
      // an address taken meanwhile (the dashboard's, Back) wins over the launch: the front page draws it
      if (pc !== null && !launchStays()) { syncRelayHints(devices); await leaveFor(pc); }
      noneOnline = pc === null || keptOpenFailure(pc) !== undefined;
      // Remember saved PCs that lacked a regional hint when launch probed them so once the directory arrives with a
      // newly eligible hint, cold launch reconsiders them before finalizing "No PC online".
      if (pc === null && account.enabled) {
        launchOfflineSaved = order.filter((device) => !hadHintBefore.has(device.server_id));
      }
    } else if (order !== null && launchResumed) noneOnline = true;
    if (left) return;
    launched = launched || order !== null;
    if (accountLaunch && (launchStays() || entries !== 0)) { accountLaunch = false; launchOfflineSaved = []; }
    if (accountLaunch) {
      const view = account.state;
      // the stored sign-in is not read yet, or its directory: the launch waits on its card until they are (#16: a slow read
      // never falls back to My PCs), and its Cancel ends it
      const unread = account.enabled && (!accountRead || view?.kind === "signing-in" || (view?.kind === "signed-in" && view.pcs === null && view.error === null));
      if (unread && launchCard === null) {
        launchCard = { kind: "connecting", name: null };
        show(launchCard);
        return;
      }
      if (unread && shown === launchCard) return;
      // only a signed-in read is the launch's one try: a signed-out one leaves it to a sign-in made on this page
      if (view?.kind === "signed-in") accountTried = true;
      // signed in and the directory not read yet: the launch waits for it on its card (accountChanged draws this again)
      accountLaunch = false; launchCard = null;
      // Reconsider any saved PCs that cold launch found offline before the directory arrived with a new regional hint.
      const pendingSaved = launchOfflineSaved;
      launchOfflineSaved = [];
      if (pendingSaved.length > 0 && view?.kind === "signed-in") {
        const extrasById = new Map(accountProbeTargets().map((target) => [target.server_id, target]));
        const liveById = new Map(devices.map((device) => [device.server_id, device]));
        const reconciled = sweep.status;
        const hintedSaved = pendingSaved
          .map((device) => liveById.get(device.server_id))
          .filter((device): device is RelayDevice =>
            device !== undefined
            && !reconciled.has(device.server_id)
            && directoryRelayHint(device.relay, device.relays, extrasById.get(device.server_id)?.relay) !== undefined);
        if (hintedSaved.length > 0) {
          const loaded = entries, asking: RelayShellState = { kind: "connecting", name: hintedSaved[0]?.name ?? null };
          show(asking);
          const foundSaved = await reachable(hintedSaved.map((device): LaunchTarget => ({ server_id: device.server_id, target: device, source: "saved" })));
          if (entries !== loaded || shown !== asking) return;
          if (foundSaved !== null && !launchStays()) { syncRelayHints(devices); await leaveFor(foundSaved); return; }
        }
      }
      // an account PC this device may open by itself (accountOpenablePcs) goes as a saved one does, on its own page
      const opensOwner = account.signedInAs?.account ?? null;
      const opens = opensOwner === null ? [] : lastFirst(accountTargets(devices, launchResumed ? launchTried() : []), lastPc).slice(0, LAUNCH_PCS)
        .map((target): LaunchTarget => ({ server_id: target.server_id, target, source: "directory", owner: opensOwner, openable: true }));
      if (opens.length > 0) {
        const loaded = entries, asking: RelayShellState = { kind: "connecting", name: opens[0]?.target.name ?? null };
        show(asking);
        const found = await reachable(opens);
        if (entries !== loaded || shown !== asking) return;
        const chosen = found === null ? undefined : opens.find((item) => item.server_id === found);
        if (chosen !== undefined && directoryRowEligible(chosen) && !launchStays()) { await leaveFor(chosen.server_id); return; }
        if (found === null && account.signedInAs?.account === opensOwner) noneOnline = true;
      }
      // a PC this launch's own check just found off is no join card's either, whatever the account's last read of it says
      const launchStatuses = sweep.status;
      const foundOff = (serverId: string): boolean => {
        const now = launchStatuses.get(serverId), found = now?.kind === "checking" ? now.previous : now;
        return found?.kind === "offline" && found.reason === "pc";
      };
      const joinOwner = account.signedInAs?.account ?? null;
      const order = view?.kind === "signed-in" && joinOwner !== null ? accountLaunchPcs((view.pcs ?? []).filter((row) => !foundOff(row.server_id)), lastPc).slice(0, LAUNCH_PCS) : [];
      let pc: MyPc | null = null, moved = false;
      if (order.length > 0 && joinOwner !== null) {
        // #16: only one that is on is asked; with none on, the front page says to turn one on
        const loaded = entries, asking: RelayShellState = { kind: "connecting", name: order[0]?.name ?? null };
        show(asking);
        const joinTargets = order.map((row): LaunchTarget => ({
          server_id: row.server_id,
          target: { server_id: row.server_id, server_public_key: row.join.server_public_key, relay: row.join.relay, name: row.name },
          source: "directory",
          owner: joinOwner,
        }));
        const on = await reachable(joinTargets);
        if (entries !== loaded || shown !== asking || left) return;
        // an address taken meanwhile (a fragment, Back) wins over the launch, as for the probes above: no join, the front page
        const picked = on === null ? undefined : joinTargets.find((item) => item.server_id === on);
        moved = launchStays() || account.signedInAs?.account !== joinOwner;
        if (!moved && picked !== undefined && directoryRowEligible(picked)) {
          const freshPcs = account.state?.kind === "signed-in" ? account.state.pcs ?? [] : [];
          pc = freshPcs.find((row) => row.server_id === picked.server_id && !row.paired && row.join !== undefined) ?? null;
        }
      }
      // A new PC with an account-key route gets a sheet, not an automatic join request. Even if the key is currently
      // refused by the gate, the person's press can request the join; a reload of the sheet still sends nothing.
      if (pc !== null && !launchJoinFor(pc.server_id) && newPcLaunchNeedsPress(pc, account.openKey !== null)) {
        newnessOf(pc.server_id);
        left = true; await joinPc(pc, { sheet: "join", alone: true }); return;
      }
      // its join, asked at once (#16: the PC pops its approval by itself), on the PC's own page: never the PC's bare page,
      // which opens a PC the account lets this device into by itself (security-triage condition 3)
      if (pc !== null && await joinAtOnce(pc, true)) return;
      // signed in with nothing saved here and none of the account's PCs to ask: one line says to turn a PC on (#16)
      if (view?.kind === "signed-in" && !moved) { waitingPc = true; waitingPcName = order[0]?.name ?? (view.pcs ?? []).find((row) => !row.paired)?.name ?? null; }
    }
    // the line to turn a PC on stays while it holds: signed in, nothing saved here, and the account lists PCs not on yet
    const view = account.state;
    waitingPc = waitingPc && devices.length === 0 && view?.kind === "signed-in" && (view.pcs ?? []).some((row) => !row.paired);
    syncRelayHints(devices);
    if (window.location.pathname === "/" && !window.location.hash && (devices.length > 0 || view?.kind === "signed-in")) {
      window.history.replaceState(window.history.state, "", PC_LIST_URL);
    }
    show({ ...(devices.length ? { kind: "list", devices } : { kind: "empty", ...(waitingPc ? { waitPc: true as const, ...(waitingPcName === null ? {} : { offPc: waitingPcName }) } : {}) }), account: account.state, ...(noneOnline ? { noneOnline: true as const } : {}) });
    const targets = [...devices, ...accountProbeTargets()];
    if (targets.length > 0) {
      if (!checked) {
        checked = true;
        const statuses = sweep.status;
        if (targets.some((pc) => !statuses.has(pc.server_id))) void sweep.check();
        else sweep.arm();
      } else if (globalThis.document?.visibilityState !== "hidden") {
        void sweep.checkIfDue();
      }
    }
  };
  type LaunchTarget =
    | { readonly server_id: string; readonly target: ProbeTarget; readonly source: "saved" }
    | { readonly server_id: string; readonly target: ProbeTarget; readonly source: "directory"; readonly owner: string; readonly openable?: true };
  /** Current eligible directory probe target for `item` under `item.owner`, if still listed with a verified route. */
  const currentDirectoryTarget = (item: Extract<LaunchTarget, { source: "directory" }>): ProbeTarget | undefined => {
    const view = account.state;
    if (account.signedInAs?.account !== item.owner || view?.kind !== "signed-in") return undefined;
    const row = view.pcs?.find((pc) => pc.server_id === item.server_id && !pc.paired && pc.join !== undefined);
    if (row?.join === undefined) return undefined;
    // still opens by the account key, by the one rule (pcOpenability); a PC saved here never became such a candidate
    // (accountTargets left it out), so no saved rows are asked about again
    if (item.openable && !pcOpenability(row, { devices: [], fresh: view.error === null, keyed: true }).open) return undefined;
    const candidate: ProbeTarget = { server_id: row.server_id, server_public_key: row.join.server_public_key, relay: row.join.relay, name: row.name };
    return account.directory.some((pc) => matchesDirectoryTarget(pc, candidate)) ? candidate : undefined;
  };
  /** Whether a launch/failover candidate is still owned by the signed-in account with the exact key and relay of `item.target`. */
  const directoryTargetLive = (item: LaunchTarget): boolean =>
    item.source !== "directory"
    || (account.signedInAs?.account === item.owner
      && account.state?.kind === "signed-in"
      && account.directory.some((pc) => matchesDirectoryTarget(pc, item.target)));
  /** Whether a launch/failover candidate is still eligible under `item.owner` (allowing a mid-flight directory relay move). */
  const directoryRowEligible = (item: LaunchTarget): boolean =>
    item.source !== "directory" || currentDirectoryTarget(item) !== undefined;
  /**
   * A launch needs this check's answer to open a PC. A manual retry or a sheet asking to join, not opening
   * a session, can still try an inconclusive route. A definitive Off skips the PC in all three cases.
   */
  const reachable = async (asked: readonly LaunchTarget[], pressed = false): Promise<string | null> => {
    // a PC whose open a page of this browser saw fail (its check answers, its herdr does not) is none a launch lands on by
    // itself: what is kept (keptPcFacts) may hold a PC back here, and never picks one, admits one or names a key. A person's
    // Check again holds nothing back: the PC they ask for is checked, and opened if it answers
    const order = pressed ? asked : asked.filter((item) => keptOpenFailure(item.server_id) === undefined);
    const checks = checksOf(order, pressed ? "front" : "launch");
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One deadline for the group; a slower first choice does not hide later checks that already settled.
    const late = new Promise<"pending">((resolve) => { timer = setTimeout(() => resolve("pending"), LAUNCH_WAIT_MS); });
    let found: string | null = null;
    for (const [index, check] of checks.entries()) {
      const result = await Promise.race([check, late]);
      const item = order[index];
      if (item === undefined || !directoryRowEligible(item) || (!pressed && keptOpenFailure(item.server_id) !== undefined)) continue;
      if (!result || (result !== "pending" && result.kind === "offline" && result.reason === "pc")) continue;
      if ((result !== "pending" && result.kind === "answered") || pressed || (item.source === "directory" && !item.openable)) {
        found = item.server_id;
        break;
      }
    }
    clearTimeout(timer);
    return found;
  };
  /**
   * Check each target in the requested queue and return its fresh finding, not a previous answer restored
   * for display after a refusal. A skipped or superseded probe supplies no evidence for opening a PC.
   */
  const checksOf = (order: readonly LaunchTarget[], where: "front" | "back" | "launch") => order.map((item) => {
    const extra = item.source === "directory"
      ? { owner: item.owner, stillListed: () => directoryTargetLive(item), replacement: () => currentDirectoryTarget(item) }
      : undefined;
    return sweep.checkOne(item.server_id, where, item.target, extra);
  });
  /** The first of `order` whose check finds it on (it answered), in that order; null when none did. */
  const answering = async (order: readonly LaunchTarget[], where: "front" | "back" = "back"): Promise<string | null> => {
    for (const [index, check] of checksOf(order, where).entries()) {
      if ((await check)?.kind === "answered") {
        const item = order[index];
        if (item === undefined || !directoryRowEligible(item)) continue;
        return item.server_id;
      }
    }
    return null;
  };
  /**
   * The account's PCs, as last read, that this device may open by itself (accountOpenablePcs) and is not told to `skip`.
   * Signed out, or the directory not read: none.
   */
  const accountTargets = (devices: readonly RelayDevice[], skip: readonly string[]): ProbeTarget[] => {
    const view = account.state, signIn = account.signedInAs;
    if (view?.kind !== "signed-in" || view.pcs === null || signIn === undefined) return [];
    // rows a failed read kept open nothing by the account key (pcOpenability `stale_read`). A PC saved here, its pairing
    // finished or not, is left to the saved path as before: a launch never opens one whose pairing never finished
    return accountOpenablePcs(view.pcs, { account: signIn.account, devices, fresh: view.error === null })
      .filter((pc) => !skip.includes(pc.server_id) && !devices.some((device) => device.server_id === pc.server_id));
  };
  /** Every PC a launch may open, saved ones and the account's, the one opened last first. */
  const candidates = (devices: readonly RelayDevice[]): LaunchTarget[] => {
    const owner = account.signedInAs?.account ?? null;
    return lastFirst([
      ...openablePcs(devices).map((device): LaunchTarget => ({ server_id: device.server_id, target: device, source: "saved" })),
      ...(owner === null ? [] : accountTargets(devices, []).map((target): LaunchTarget => ({ server_id: target.server_id, target, source: "directory", owner, openable: true }))),
    ], lastPc);
  };
  // a PC of the account with no saved pairing opens on its own page through the account key (the page's load, below)
  // its new window as this page read it goes with it (C3 pin 1, #16): the PC's page holds its sessions before it reads the
  // account's PCs itself, an approved device signing in again included
  const leaveFor = async (serverId: string, pressed = false): Promise<void> => {
    const loaded = entries, screen = shown;
    if (!await issueLaunch(decisions, { launchedPc: serverId }, () => entries === loaded && shown === screen && !left && !launchStays() && (pressed || keptOpenFailure(serverId) === undefined))) return;
    left = true; newnessOf(serverId); navigate(serverScopePath(serverId));
  };
  /** Check again on the front page: repeat the launch's pick, or retry just the failed open the person chose. */
  const findPc = async (picked?: string): Promise<void> => {
    if (left || !frontUp()) return;
    const loaded = entries, address = window.location.href;
    if (picked === undefined) keepLaunchTried([]);
    // The row already has a route. Queue its press in this turn, not after an IndexedDB read
    // during which another tab could take the next seat. Re-read the pairings before opening it.
    let devices = picked !== undefined && (shown?.kind === "list" || shown?.kind === "empty")
      ? (shown.kind === "list" ? shown.devices : []) : await store.list();
    if (entries !== loaded || left || !frontUp() || window.location.href !== address) return;
    const eligible = candidates(devices);
    const order = picked === undefined ? eligible.slice(0, LAUNCH_PCS) : eligible.filter(pc => pc.server_id === picked);
    if (order.length === 0) { if (picked !== undefined) await sweep.checkOne(picked, "front", { devices }); return; }
    const asking: RelayShellState = { kind: "connecting", name: order[0]?.target.name ?? null };
    show(asking);
    // a navigation in this document while the checks run (another fragment, Back) is the person's: no PC is left for then
    let moved = false;
    const move = (): void => { moved = true; };
    window.addEventListener("hashchange", move);
    window.addEventListener("popstate", move);
    let pc: string | null;
    try {
      pc = picked === undefined ? await reachable(order, true) : await answering(order, "front");
      if (picked !== undefined && pc !== null) {
        devices = await store.list();
        if (!candidates(devices).some(item => item.server_id === picked && item.source === order[0]?.source
          && item.target.server_public_key === order[0].target.server_public_key)) pc = null;
      }
    }
    finally { window.removeEventListener("hashchange", move); window.removeEventListener("popstate", move); }
    // a Cancel meanwhile owns the page
    if (entries !== loaded || shown !== asking) return;
    const chosen = pc === null ? undefined : order.find((item) => item.server_id === pc);
    if (chosen !== undefined && directoryRowEligible(chosen) && !moved) {
      syncRelayHints(devices);
      if (picked === undefined) { await leaveFor(chosen.server_id, true); return; }
      // Another tab recovering clears the displayed failure, not this tab's explicit choice.
      if (launchJoinFor(picked)) keepLaunchJoin(null);
      left = true; newnessOf(picked); navigate(serverScopePath(picked)); return;
    }
    await showFront();
  };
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
   * The PC this page is open on went away (its transport's onPcAway): the page moves to another saved PC that answers,
   * without asking, as the person switching PCs in the sidebar would, at most once a sweep's gap. None answering, or this
   * PC back meanwhile, it stays and keeps reconnecting. Nothing typed is sent: the page leaves the way the app replaces a
   * page (PAGE_LEAVING_EVENT), which keeps what it held in memory alone for this PC's page, never for the next PC.
   */
  const moveAway = async (from: RelayTransport): Promise<void> => {
    if (app === null || transport !== from || last === null || left) return;
    // the relay has nobody for this page's PC: what every list of this browser says of it now (keptPcFacts), over an answer
    // kept while it was open, wherever this page goes next
    keepFinding(last.offer.server_id, { kind: "offline", reason: "pc", at: Date.now() }, null);
    if (document.visibilityState === "hidden") return;
    if (Date.now() - awayCheckAt < CHECK_GAP_MS) return;
    awayCheckAt = Date.now();
    const here = last.offer.server_id;
    // the account's PCs as they are now: this page's own read of them may be old, or was never made. Waited for no longer
    // than a read may take (fixed wait: see ACCOUNT_READ_WAIT_MS): a hung read moves on with what was read before
    if (account.enabled) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, ACCOUNT_READ_WAIT_MS); });
      // after the read the opened PC asked for (its newness, enterApp), which a load meanwhile would not wait for
      try { await Promise.race([newnessRead.then(() => account.load(null)), late]); }
      finally { clearTimeout(timer); }
    }
    const devices = await store.list();
    // never to a PC whose open a page of this browser saw fail, though its check answers: none left, the page stays
    const pc = await answering(candidates(devices).filter((target) => target.server_id !== here && keptOpenFailure(target.server_id) === undefined).slice(0, LAUNCH_PCS));
    if (pc === null || app === null || transport !== from || from.route !== undefined || left) return;
    if (!await issueLaunch(decisions, { launchedPc: pc }, () => app !== null && transport === from && from.route === undefined && !left)) return;
    syncRelayHints(devices);
    left = true;
    keepLaunchTried([here]);
    window.dispatchEvent(new Event(PAGE_LEAVING_EVENT));
    replace(serverScopePath(pc));
  };
  /**
   * #16: `pc`'s join, asked at once on its own page, where the PC pops its approval by itself. False, with nothing done,
   * where the browser cannot record its navigation: no join a reload could open by the account's key. `leaving`: a launch sends
   * the front page to it.
   */
  const joinAtOnce = async (pc: MyPc, leaving = false): Promise<boolean> => {
    if (!keepLaunchJoin(pc.server_id)) return false;
    // a PC new in the account that no device is in yet takes the number its screen shows, as on its own page
    const fresh = newPcs([pc], Date.now()).length > 0;
    // its new window, kept for its own page, which opens it before it reads the account's PCs (#16, C3 pin 1)
    newnessOf(pc.server_id);
    if (leaving) left = true;
    await joinPc(pc, { confirmed: true, sheet: fresh ? "new" : "join", alone: true, ...(fresh ? { typed: true } : {}) });
    return true;
  };
  const joinPc = async (pc: Pick<MyPc, "server_id" | "join"> & { readonly name?: string }, options: { confirmed?: true; typed?: true; sheet: "new" | "join"; alone?: true }): Promise<void> => {
    if (!pc.join) return;
    const offer: RelayOffer = { v: 1, server_id: pc.server_id, ...pc.join, ...(pc.name === undefined ? {} : { name: pc.name }) };
    await sendOffer(offer, { sheet: { mode: options.sheet, server_id: pc.server_id, ...(options.alone ? { alone: true } : {}) }, ...(options.typed ? { typed: true } : {}), ...(options.confirmed ? { confirmed: true } : {}) },
      options.alone && serverScopePath(pc.server_id) === window.location.pathname ? replace : navigate);
  };
  /** The account's row for this PC, as last read, when this device is not paired with it and may ask to join it. */
  const rowToJoin = (serverId: string): MyPc | undefined => {
    const view = account.state;
    // only a row this device has no pairing for carries a join (myPcs)
    return view?.kind === "signed-in" ? view.pcs?.find((pc) => pc.server_id === serverId && pc.join !== undefined) : undefined;
  };
  /** A launch's join card stays a join until someone follows a link to the PC. */
  const accountOpenOf = (serverId: string, devices: readonly RelayDevice[], intent: AccountOpenIntent = "automatic"): Attempt | null =>
    launchJoinFor(serverId) || rowToJoin(serverId) === undefined ? null : accountWayNow(serverId, devices, intent);
  /** The PC's relay key as this device's record of its PCs names it (account/seenPcs.ts). */
  const endpointOf = (offer: RelayOffer): string => Array.from(importPublicKey(offer.server_public_key), (byte) => byte.toString(16).padStart(2, "0")).join("");
  /**
   * This device's own record of the PCs it held sessions with (account/seenPcs.ts): the PC just let it in, on a
   * channel bound to that PC's relay key, while signed in. Nothing waits for it; a refusal checks the account-store admission record.
   */
  const noteAdmitted = async (attempt: Attempt): Promise<void> => {
    try {
      // The authenticated identity belongs to this attempt, never to a later sign-in in another tab.
      const signedIn = attempt.accountOpen?.account ?? attempt.signIn?.account ?? attempt.recordFor;
      if (signedIn === undefined) return;
      const endpoint = endpointOf(attempt.offer);
      // what this device did itself here: a pairing it just made at the PC, by a QR code of that PC for the account
      // (`added`), or otherwise (a code typed here, the digits, a code for this device alone: `paired`); nothing, where
      // it opened a PC it held or was shown
      const made = !attempt.paired || attempt.fresh === true;
      // a code that carries the account's mark (`admission: 1`): one without it pairs with the PC alone
      const scanned = attempt.code && attempt.offer.admission === 1 && attempt.codeTyped !== true && attempt.accountEnrollment === true && !attempt.accountless;
      await decisions.update("admitted_pcs", (all) => ({ ...all, [signedIn]: [...(all?.[signedIn] ?? []).filter((key) => key !== endpoint), endpoint].slice(-SEEN_PCS_MAX) }));
      await noteSession(signedIn, endpoint, !made ? "none" : scanned ? "added" : "paired");
    } catch (error) {
      console.warn("Ovis: this session was not written to the device's record of its PCs", error instanceof Error ? error.name : error);
    }
  };
  // The observation and the eventual open error may arrive while the same directory read is still running.
  let directoryHintRead: { readonly attempt: Attempt; readonly result: Promise<string | undefined> } | undefined;
  const findDirectoryHint = (attempt: Attempt): Promise<string | undefined> | undefined => {
    if (!attempt.paired || attempt.fresh === true || attempt.accountOpen !== undefined || attempt.extraRelays !== undefined
      || attempt.retriedDirectoryHint === true || !account.enabled || hintedRelays(attempt.offer.relay, [attempt.offer.relay]) === undefined) return undefined;
    if (directoryHintRead?.attempt === attempt) return directoryHintRead.result;
    const waitHint = new AbortController();
    hintAbort?.abort();
    hintAbort = waitHint;
    const result = new Promise<string | undefined>((resolve) => {
      const onAbort = (): void => done(undefined);
      const timer = setTimeout(() => waitHint.abort(), DIRECTORY_HINT_WAIT_MS);
      const done = (found: string | undefined): void => {
        clearTimeout(timer);
        waitHint.signal.removeEventListener("abort", onAbort);
        if (hintAbort === waitHint) hintAbort = null;
        resolve(found);
      };
      waitHint.signal.addEventListener("abort", onAbort, { once: true });
      void (async (): Promise<string | undefined> => {
        const saved = await store.get(attempt.offer.server_id);
        if (waitHint.signal.aborted || last !== attempt || saved === undefined || (saved.relays?.length ?? 0) > 0) return undefined;
        const listed = await account.lookupDirectory(waitHint.signal);
        if (waitHint.signal.aborted || last !== attempt) return undefined;
        const target = directoryProbeTargets(listed).find((row) => row.server_id === saved.server_id);
        const hint = directoryRelayHint(saved.relay, saved.relays, target?.relay);
        if (hint !== undefined) keepRelayHint(saved, hint);
        return hint;
      })().then(done, () => done(undefined));
    });
    directoryHintRead = { attempt, result };
    return result;
  };
  /**
   * D5: the waits for a PC to read this device's sign-in from the account, saying so meanwhile. UNSEEN_KEY_TRIES tries,
   * UNSEEN_KEY_RETRY_MS apart: past the PC's read for refused sign-ins, at most once a minute (server/account/mailbox.ts
   * SIGN_IN_PULL_MS), and its own read every five minutes (MAILBOX_PULL_MS). An automatic open starts them once per
   * sign-in and PC, across tabs; a press and a Try again always do. After the last one the page says the PC has not
   * added this device yet, with Try again.
   */
  const waitForPcRead = async (attempt: Attempt, key: SignInKey): Promise<void> => {
    const tries = attempt.unseenTries ?? 0;
    let wait = tries < UNSEEN_KEY_TRIES;
    if (wait && attempt.unseenTries === undefined && attempt.pressed !== true) {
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
    if (!wait) { show({ kind: "failed", failure: "not-added-yet", name, detail: null, server_id: attempt.offer.server_id }); return; }
    show({ kind: "connecting", name, waiting: true, unseenRetryAt: Date.now() + UNSEEN_KEY_RETRY_MS });
    unseenWait = attempt;
    holdTimer = setTimeout(() => { unseenWait = null; if (last === attempt) void accountOpenAgain(attempt, tries + 1); }, UNSEEN_KEY_RETRY_MS);
  };
  /** the attempt whose wait for the PC's read is counting down, until its timer fires: leaving the page ends it (pagehide, below) */
  let unseenWait: Attempt | null = null;
  // a page left during that wait tries nothing more, even kept whole by the browser (back/forward cache): coming back
  // loads it again (`left`, the pageshow above), which asks the one rule anew
  window.addEventListener("pagehide", () => { if (unseenWait !== null && last === unseenWait) { cancelAttempt(); left = true; } });
  /**
   * The account sign-in into `attempt`'s PC once more, by the one rule and the key a read of the account made now gives
   * (fixed wait: see ACCOUNT_READ_WAIT_MS): a sign-in made again on this device meanwhile signs in with its own key.
   */
  const accountOpenAgain = async (attempt: Attempt, tries: number): Promise<void> => {
    const serverId = attempt.offer.server_id, name = attempt.offer.name ?? null;
    show({ kind: "connecting", name });
    const read = await readAccountWithin();
    const saved = await store.get(serverId);
    if (last !== attempt) return;
    const devices = saved === undefined ? [] : [saved];
    // a press's window may have ended meanwhile: the PC then opens by the rule for any PC of the account
    const again = !read ? null : (attempt.pressed ? accountWayNow(serverId, devices, "new_pc_press") : null) ?? accountWayNow(serverId, devices);
    if (again === null) { show({ kind: "failed", failure: read ? "not-added-yet" : "account-unreachable", name, detail: null, server_id: serverId }); return; }
    await connect({ ...again, unseenTries: tries });
  };
  const failed = async (error: unknown, attempt: Attempt): Promise<void> => {
    if (last !== attempt) return;
    comparison = null;
    // change 8: a PC that turns the account key down (an old PC, or a refusal at sign-in) opens by the pairing saved here
    // instead, once: the way it opened before, never a wait for the account, a removal or a join
    if (attempt.pairingAfter !== undefined && pairingTakesOver(error)) {
      await connect({ ...attempt.pairingAfter, fellBack: true });
      return;
    }
    // the account key tried after a finished pairing was turned down: whatever it met, that pairing's refusal is the word
    if (attempt.pairingRefused !== undefined) {
      const { error: refusedWith, attempt: pairing } = attempt.pairingRefused;
      last = pairing;
      await failed(refusedWith, pairing);
      return;
    }
    // change 8: a finished pairing here that its PC turns down (an old saved pairing it no longer knows, one it took back,
    // or holds) tries the account key once, when the one rule opens the PC by it, before the page says why
    if (attempt.paired && attempt.accountOpen === undefined && attempt.code === false && attempt.fresh !== true && attempt.accountTried !== true
      && attempt.accountless !== true && attempt.signIn === undefined && keyRefused(error)) {
      const byKey = await accountAfterRefusal(attempt.offer.server_id);
      if (last !== attempt) return;
      if (byKey !== null) {
        await connect({ ...byKey, pairingRefused: { error, attempt: { ...attempt, accountTried: true } } });
        return;
      }
    }
    const refusal = attempt.paired ? openRefusalOf(error, attempt.accountOpen !== undefined) : null;
    // a PC answers a key it does not list with a bare auth_failed (server/relay/session.ts): after a press on a new PC's
    // sheet, this device was never in, so nothing is removed. So is it from a PC that never let this device in under its
    // account (a key the account service does not count as the account's yet): only one that did says it removed this device
    const bareRefusal = error instanceof MuxProtocolError && error.code === "auth_failed";
    let seen = false;
    if (bareRefusal && attempt.accountOpen !== undefined && !attempt.pressed) {
      try {
        if (!await admissionsRead) throw new Error("Admission history is unavailable");
        await importAdmissions(decisions, attempt.accountOpen.account);
        seen = (await decisions.get("admitted_pcs"))?.[attempt.accountOpen.account]?.includes(endpointOf(attempt.offer)) === true;
      } catch {
        if (last === attempt) show({ kind: "failed", failure: "account-unreachable", name: attempt.offer.name ?? null, detail: null });
        return;
      }
    }
    if (last !== attempt) return;
    // this device's account key (every open key is one the service confirmed) that the PC has not read yet gets the same
    // bare auth_failed as a key it will never let in. It stays an account sign-in: the codeless join, which a PC takes only
    // while its own QR code is shown (server/relay/session.ts accountJoin), would end where nobody showed one
    if (bareRefusal && attempt.accountOpen !== undefined && (attempt.pressed === true || !seen)) { await waitForPcRead(attempt, attempt.accountOpen); return; }
    const step = (attempt.accountOpen !== undefined && error instanceof AccountOpenUnsupportedError) ? { kind: "pair" as const }
      : refusal === null ? null : nextOpenStep(refusal, attempt.retriedAccountOpen === true);
    if (step !== null) {
      switch (step.kind) {
        case "retry": await connect({ ...attempt, retriedAccountOpen: true }); return;
        case "pair":
          cancelAttempt();
          // the press that tried the account's way asked for this join too: sent at once from the sheet it was made on,
          // never by a link to that sheet again. A link's fragment change pops the history entry a phone's sheet holds,
          // which sheetHistory.ts takes for Back: the sheet closes, and the page goes to the front page with no join
          if (attempt.pressed && entry.offer?.server_id === attempt.offer.server_id && sheetJoin?.server_id === attempt.offer.server_id) {
            show(confirmOf(entry.offer));
            pair();
            return;
          }
          await joinPc({ ...attempt.offer, join: attempt.offer }, { sheet: "join", alone: true });
          return;
        case "wait": {
          show({ kind: "connecting", name: attempt.offer.name ?? null, waiting: true, ...(step.hold === undefined ? {} : { hold: step.hold }) });
          const remainingMs = holdWaitMs(step.hold, Date.now()) ?? 0;
          const retryMs = attempt.holdRetryMs ?? HOLD_RETRY_MIN_MS;
          // The refusal closes the channel, so retry in case the PC starts accepting this device.
          // Back off from one second, capped by any remaining time on this PC's deadline.
          holdTimer = setTimeout(() => {
            if (last === attempt) void connect({ ...attempt, holdRetryMs: Math.min(HOLD_RETRY_MAX_MS, retryMs * 2) });
          }, remainingMs > 0 ? Math.min(remainingMs, retryMs) : retryMs);
          return;
        }
        default: {
          const exhaustive: never = step;
          return exhaustive;
        }
      }
    }
    if (pairsAgainWithoutKey(error, { ...attempt, codeless: attempt.codeless === true })) {
      await forgetRow(attempt);
      if (last !== attempt) return;
      await connect({ ...attempt, refreshed: true });
      return;
    }
    // the PC ends a refused row's sessions as it answers that row's first link, and the end may come here first: a
    // marked pairing's link still on its way is waited for, bounded, so its refusal decides what is kept
    const inFlight = linking.get(attempt.offer.server_id);
    if (inFlight !== undefined && refusedLinks.get(attempt.offer.server_id) === undefined) {
      // fixed wait: a link answer that takes longer than the admission's own bound counts as none
      await Promise.race([inFlight, new Promise<void>((resolve) => { setTimeout(resolve, ADMISSION_WAIT_MS); })]);
      if (last !== attempt) return;
    }
    // a first link this PC refused (linkRefused): its words say more than the end of the session that may follow it
    const refused = refusedLinks.get(attempt.offer.server_id);
    let failure = refusalOf(error) ?? failureOf(error, attempt);
    // the relay had nobody for this PC: what every list of this browser says of it now, over an answer kept from before
    if (failure === "pc-offline" && error instanceof RelayPcOfflineError) keepFinding(attempt.offer.server_id, { kind: "offline", reason: "pc", at: Date.now() }, null);
    // the PC ended a marked pairing's new row before its link passed, with a refusal of its own words or none: the
    // record the scan replaced still names a pairing the PC may hold, and opens it as before the scan
    const restored = refused !== undefined || (attempt.fresh === true && failure === "revoked") ? await reopenOlder(attempt) : "none";
    if (restored === "restored") { refusedLinks.delete(attempt.offer.server_id); return; }
    if (last !== attempt) return;
    if (failure === "revoked") {
      const saved = await store.get(attempt.offer.server_id);
      if (last !== attempt) return;
      // a link whose answer was lost: the PC may hold the account key now, so that key is tried once before anything is
      // forgotten; a link the PC refused never gave it that key
      if (refused === undefined && saved?.pending_key && !attempt.retriedPending) {
        const { pending_key: pending, ...rest } = saved;
        await store.update(saved.server_id, () => ({ ...rest, private_key: pending.private_key, public_spki: pending.public_spki }));
        if (last !== attempt) return;
        await connect({ ...attempt, retriedPending: true });
        return;
      }
      if (saved?.introduced_at !== undefined && Date.now() - saved.introduced_at < INTRODUCED_GRACE_MS) failure = "not-added-yet";
    }
    // forgotten once the PC ended the pairing: its session ended, a sign-in was refused, or it turned a new pairing's
    // first link away (refusalOf: the code ended, the link was for another account than the one it was set up for, or
    // the account did not confirm the device), which ends that row and leaves no older record to reopen
    markedPairings.delete(attempt.offer.server_id);
    // the attempt's own row only, read and deleted in one write: a Forget or a newer pairing made since stands
    const rowEnded = restored === "none" && refused instanceof AccountPcError && refusalOf(refused) !== null;
    // removed by the PC: kept first, with its name, so every list still draws its row and says Removed once its keys are
    // forgotten below, until this device is let in again (removedPcs)
    if (forgetsDevice(failure)) markPcRemoved({ server_id: attempt.offer.server_id, account: null, why: "revoked", at: Date.now(), ...(attempt.offer.name ? { name: attempt.offer.name } : {}) });
    if (forgetsDevice(failure) || rowEnded) await forgetRow(attempt).catch(() => undefined);
    if (last !== attempt) return;
    refusedLinks.delete(attempt.offer.server_id);
    const mismatch = error instanceof ServerIdentityChangedError && error.saved !== undefined && error.offered !== undefined
      ? keyMismatch(attempt.offer.server_id, [{ key: error.saved, from: "saved" }, { key: error.offered, from: "link" }]) : null;
    // A saved Ovis-relay pairing without an authenticated relay list yet may have moved to another Ovis relay listed in
    // the account directory; consult the directory once under a strict deadline covering both storage and HTTP reads,
    // with an attempt-owned AbortSignal passed straight to listPcs so timeout/Cancel aborts it and Retry starts fresh.
    const hintRead = refused === undefined && (error instanceof RelayPcOfflineError || error instanceof RelayUnreachableError) ? findDirectoryHint(attempt) : undefined;
    if (hintRead !== undefined) {
      const hint = await hintRead;
      if (last !== attempt) return;
      if (hint !== undefined) {
        await connect({ ...attempt, extraRelays: [hint], retriedDirectoryHint: true });
        return;
      }
    }
    // the PC a launch opened before its check could say it is off: the relay now says nobody answered (timeout: a PC that
    // answered and refused, or ran into an error, is on and keeps its card), and the launch lands where it
    // would have, on the front page, which goes on with the PCs it did not try; a PC opened by a person keeps its card
    if (launchedHere && attempt.paired && attempt.fresh !== true && app === null && failure === "pc-offline" && error instanceof RelayPcOfflineError && refused === undefined && !launchStays() && entries === 0) {
      // left: Back restoring this page from the browser's cache loads it again (the pageshow below)
      if (await issueLaunch(decisions, { resume: true }, () => last === attempt && entries === 0 && !launchStays())) {
        cancelAttempt(); left = true; keepLaunchTried([...launchTried(), attempt.offer.server_id]); navigate("/"); return;
      }
      if (last !== attempt) return;
    }
    const finalFailure = (refused === undefined ? null : refusalOf(refused)) ?? failure;
    if (finalFailure === "relay-unreachable" && attempt.paired && !attempt.fresh) {
      keepFinding(attempt.offer.server_id, { kind: "offline", reason: "relay", at: Date.now() }, attempt.offer);
    }
    if (finalFailure !== "pc-offline") ownOffline = null;
    show({ kind: "failed", ...(attempt.paired && attempt.fresh !== true ? {} : { pairing: true as const }),
      ...(attempt.approvalPending ? { keyApproval: attempt.codeTyped ? "typed-code" : "key-link" } as const : {}),
      failure: finalFailure, name: attempt.offer.name ?? null, detail: null, server_id: attempt.offer.server_id, ...(mismatch ? { mismatch } : {}) });
  };

  const observeOwnAssignment = async (attempt: Attempt, controller: AbortController): Promise<void> => {
    const hintRead = findDirectoryHint(attempt);
    const hint = hintRead === undefined ? undefined : await hintRead;
    if (controller.signal.aborted || last !== attempt || shown?.kind !== "connecting") return;
    if (hint !== undefined) {
      void connect({ ...attempt, extraRelays: [hint], retriedDirectoryHint: true });
      return;
    }
    const id = attempt.offer.server_id;
    ownOffline = { id, finding: { kind: "offline", reason: "pc", at: Date.now() } };
    keepFinding(id, ownOffline.finding, attempt.offer);
    // The final relay socket still listens for the PC: showing the finding is not a failed handshake.
    show({ kind: "failed", failure: "pc-offline", name: attempt.offer.name ?? null, detail: null, server_id: id });
  };

  const connect = async (attempt: Attempt): Promise<void> => {
    clearTimeout(holdTimer);
    if (!attempt.paired && codeLapsed(attempt.offer)) { askNewScan(attempt.offer); return; }
    attempt.compared = false;
    attempt.approvalPending = false;
    // nor does a link refused before a new pairing
    if (!attempt.paired) refusedLinks.delete(attempt.offer.server_id);
    last = attempt;
    opening?.abort();
    hintAbort?.abort();
    ownOffline = null;
    const controller = new AbortController();
    opening = controller;
    show({ kind: "connecting", name: attempt.offer.name ?? null, ...(attempt.paired && attempt.fresh !== true ? {} : { pairing: true as const }) });
    let opened: RelayTransport;
    try {
      // a saved pairing signs in with the row its record names: that row is the one this attempt may forget
      if (attempt.paired && attempt.accountOpen === undefined && attempt.row === undefined) {
        attempt.row = (await store.get(attempt.offer.server_id))?.device_id ?? null;
        if (controller.signal.aborted) return;
      }
      const accountOpen = attempt.accountOpen;
      if (accountOpen !== undefined) {
        const session = await account.stored();
        controller.signal.throwIfAborted();
        if (session?.sign_in_id !== accountOpen.sign_in_id || session.account !== accountOpen.account) throw new SignedOutError();
      }
      const prepared = accountOpen === undefined ? await account.prepare(attempt.offer, controller.signal, consentOf(attempt), attempt.addIfMissing === true) : {};
      attempt.accountEnrollment = prepared.accountKey !== undefined;
      if (prepared.account !== undefined) attempt.recordFor = prepared.account;
      if (!attempt.paired) {
        const marked = attempt.offer.code !== undefined && attempt.offer.admission === 1;
        const saved = marked ? await store.get(attempt.offer.server_id) : undefined;
        // a Cancel, or another link, while the record was read: what a refused link restores is the newer attempt's
        if (controller.signal.aborted) return;
        if (marked) markedPairings.set(attempt.offer.server_id, saved?.device_id != null ? { older: saved } : {});
        else markedPairings.delete(attempt.offer.server_id);
      }
      if (!attempt.paired && (attempt.accountless || attempt.signIn)) {
        attempt.consent = { id: `${offerDigest(attempt.offer)}:${crypto.randomUUID()}`, owner: !attempt.accountless && attempt.signIn?.sign_in_id ? { account: attempt.signIn.account, sign_in_id: attempt.signIn.sign_in_id } : null };
      }
      opened = await open(attempt.offer, {
        store: !attempt.paired ? withPairingConsent(store, attempt.consent) : store, label, signal: controller.signal,
        ...prepared,
        ...(attempt.extraRelays ? { extraRelays: attempt.extraRelays } : {}),
        handOffSavedRefusals: attempt.paired,
        onAssigned: (pcOnline) => {
          if (pcOnline === false && !launchedHere && entry.serverId === attempt.offer.server_id && entry.offer === null
            && attempt.paired && attempt.fresh !== true && !attempt.pressed && attempt.pairingRefused === undefined) {
            void observeOwnAssignment(attempt, controller);
          }
        },
        ...(accountOpen === undefined ? {} : { store: withAccountDevice(store, accountDevice(attempt.offer, accountOpen.key)), accountOpensAll: true }),
        ...(directSocket ? { directSocket, ...(directTailnet ? { directTailnet } : {}) } : {}),
        ...(!attempt.paired && attempt.offer.code !== undefined ? {
          keyProof: (keyFingerprint: string) => {
            if (controller.signal.aborted || last !== attempt) return;
            attempt.approvalPending = true;
            if (shown?.kind === "connecting") show({ ...shown, keyFingerprint });
          },
        } : {}),
        // a link without a code: the digits wait on screen until this phone says they match
        compare: (digits, approveOn) => new Promise<void>((resolve) => {
          if (controller.signal.aborted) return;
          attempt.compared = true;
          // a join a PC's own page started for itself: the PC (or a device of the account) takes this number there, and that
          // is the comparison, so the join goes on at once and the screen only shows the number. So does a first join, typed
          // or not: the PC shows this number beside its Allow, and nobody else can approve it
          if ((sheetJoin?.alone && attempt.typed !== true) || approveOn !== undefined) {
            show({ kind: "compare", name: attempt.offer.name ?? null, digits, confirmed: true, challenge: ++challenge, ...(sheetJoin?.alone ? { alone: true as const } : {}), ...(approveOn === undefined ? {} : { approveOn }) });
            resolve();
            return;
          }
          comparison = { name: attempt.offer.name ?? null, digits, matched: resolve, typed: attempt.typed === true };
          show({ kind: "compare", name: comparison.name, digits: comparison.typed ? "" : digits, confirmed: false, challenge: ++challenge, ...(comparison.typed ? { typed: true } : {}) });
        }),
        onPcAway: () => { void moveAway(opened); },
        // the PC turned this phone away after it was in: the app goes, and the reason takes its place
        onFatal: (error) => {
          if (transport !== opened || last === null) return;
          transport = null;
          app?.unmount();
          app = null;
          // nothing of the PC is shown any more: its hold, and the read of the account it would ask for, go with it
          setPcNewness(null);
          installOtherPcs(null);
          updates.cancel();
          void failed(error, last);
        },
      });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ConsentChangedError && last === attempt) {
        if (!attempt.paired && entry.offer === attempt.offer) { last = null; opening = null; readAgain(attempt.offer, () => undefined); return; }
        // a PC this page already paired opens with the key it holds, and joins no account
        if (attempt.paired) { await connect({ ...attempt, accountless: true }); return; }
      }
      await failed(error, attempt);
      return;
    }
    if (controller.signal.aborted) { opened.close(); return; }
    ownOffline = null;
    hintAbort?.abort();
    // the row the PC admitted this session as, which its channel saved: only it may be replaced by an older record, or
    // forgotten. Not read from the store again, where another tab may have saved a newer pairing of this PC since
    attempt.row = opened.deviceId ?? null;
    void noteAdmitted(attempt);
    opening = null;
    comparison = null;
    markRemovedPc(attempt.offer.server_id, null);
    clearPcRemoved(attempt.offer.server_id);
    openedBy = openWayOf(attempt);
    // change 8: the account key opened a PC that had turned this device's pairing down as revoked: that pairing is
    // forgotten, as the refusal would have done; the PC is not marked removed, it just let this device in
    const refusedBefore = attempt.pairingRefused;
    if (refusedBefore !== undefined && forgetsDevice(failureOf(refusedBefore.error, { code: false, paired: true, compared: false, codeless: false }))) {
      void forgetRow(refusedBefore.attempt).catch(() => undefined);
    }
    // the PC admitted this phone: a pairing code is spent, and every later attempt (Try again on
    // the update screen included) signs with the saved device key instead of pairing again
    const { code, ...saved } = attempt.offer;
    const fresh = !attempt.paired || attempt.fresh === true;
    const enrolled: Attempt = { ...(attempt.consent ? { consent: attempt.consent } : {}), offer: saved, code: false, paired: true, accountEnrollment: attempt.accountEnrollment === true, retryEnrollment: attempt.retryEnrollment === true, ...(attempt.row === undefined ? {} : { row: attempt.row }), ...(fresh ? { fresh: true } : {}), ...(attempt.accountless ? { accountless: true } : {}), ...(attempt.signIn ? { signIn: attempt.signIn } : {}), ...(attempt.recordFor === undefined ? {} : { recordFor: attempt.recordFor }), ...(attempt.accountOpen ? { accountOpen: attempt.accountOpen } : {}), ...(attempt.retriedAccountOpen ? { retriedAccountOpen: true } : {}) };
    last = enrolled;
    if (code !== undefined && entry.offer !== null) entry = { ...entry, offer: null };
    transport = opened;
    await updates.admit(opened, enrolled);
  };


  /**
   * How new this PC is in the account (pcHeld, newPcHere.ts): its window as the account's PCs were last read, kept in this
   * browser for the loads that open it before they read them (a launch reopening the PC); null for a PC past its window,
   * not in the account, or with no account here.
   */
  const newnessOf = (serverId: string): PcNewness => {
    const view = account.enabled && accountRead ? account.state : null;
    // only a read that answered says how new it is: the rows a failed read keeps carry no window
    if (view?.kind === "signed-in" && view.pcs !== null && view.error === null) {
      const row = view.pcs.find((pc) => pc.server_id === serverId);
      // `until` only says when to ask the account again (newPcHere.ts): a window that does not parse is asked about after
      // the longest a window lasts
      const known: { readonly until: number } | null = row === undefined || !isNewAccountPc(row) ? null
        : { until: row.new_until_unreadable === true ? Date.now() + 86_400_000 : Date.parse(row.new_until ?? "") };
      void windowRead.then(() => {
        if (windows !== undefined && windows[serverId] === known?.until) return;
        const updated = (current: Readonly<Record<string, number>> | undefined) => {
          const next = { ...current };
          if (known === null) delete next[serverId]; else next[serverId] = known.until;
          return next;
        };
        if (windows !== undefined) windows = updated(windows);
        return decisions.update("new_windows", updated);
      }).catch(() => undefined);
      return known;
    }
    if (windows === undefined) return "unknown";
    const until = windows[serverId];
    const kept = until === undefined ? null : { until };
    // signed in (or not known yet), only a read that answers ends it, whatever this device's clock says of its time (fails
    // closed). With no sign-in to ask (signed out, or no account service here) nothing could answer: it ends by its time
    if (kept === null || (account.enabled && account.state?.kind !== "signed-out")) return kept;
    return kept.until > Date.now() ? kept : null;
  };
  /**
   * What the opened PC's page holds (C3 pin 1, #16): its new window as read or kept, and "unknown" while a sign-in's PCs are
   * not read yet with no window kept here (an approved device signing in again, opened before the read landed); nothing
   * for a pairing that joins no account.
   */
  const heldOf = (attempt: Attempt): PcNewness => {
    const newness = newnessOf(attempt.offer.server_id);
    if (newness !== null || attempt.accountless === true || !account.enabled) return newness;
    const view = account.state;
    // signed in, it is held until a read of the account's PCs answers: one that fails holds it still (fail closed)
    return !accountRead || view?.kind === "signing-in" || (view?.kind === "signed-in" && (view.pcs === null || view.error !== null)) ? "unknown" : null;
  };
  /**
   * Reads the account's PCs again to learn whether the opened PC is still new there (enterApp, and when its window ends
   * on this device's clock): only the account's answer releases it. A read that fails holds it, and asks again a minute on.
   */
  const readNewness = (): Promise<void> => account.load(null).then(() => undefined, () => undefined)
    .then(() => { if (app !== null && last !== null) setPcNewness(heldOf(last), recheckNewness); });
  const recheckNewness = (): void => { newnessRead = readNewness(); };
  /** the account read the opened PC asked for to learn how new it is (enterApp) */
  let newnessRead: Promise<void> = Promise.resolve();
  const keepOwnAnswer = (opened: RelayTransport, attempt: Attempt): void => {
    const route = opened.answeredRoute;
    if (route) keepFinding(attempt.offer.server_id, { kind: "answered", route, rttMs: 0 }, null);
  };
  // The phone replaces the WebView when choosing another PC. Its original open may be older than a kept fact;
  // carry the carrier it actually has now, never the saved address of one it lost.
  const leavingPc = () => { if (app && transport && last) keepOwnAnswer(transport, last); };
  window.addEventListener(PAGE_LEAVING_EVENT, leavingPc);
  window.addEventListener("pagehide", leavingPc);
  const enterApp = (opened: RelayTransport, attempt: Attempt): void => {
    if (launchJoinFor(attempt.offer.server_id)) keepLaunchJoin(null);
    // C3 pin 1 (#16): a PC new in the account opens with nothing of it selected (accountChanged reads it again). Held, by
    // a window kept here or with the account's PCs not read yet (an approved device signing in again, whose launch opened
    // the PC before the read landed), it stays held until they are read again, which this asks for
    const held = heldOf(attempt);
    setPcNewness(held, recheckNewness);
    // through readNewness: an app closed before the read answers gets no hold back (onFatal let it go)
    if (held !== null) recheckNewness();
    lastPc = attempt.offer.server_id;
    void decisions.set("last_pc", lastPc).catch(() => undefined);
    keepLaunchTried([]);
    // what the lists of every page of this browser may say of it meanwhile: it answered here (keptPcFacts, display only)
    keepOwnAnswer(opened, attempt);
    // opened here: a PC an introduction alone saved is now one this device chose, which a later launch may reopen
    void store.get(attempt.offer.server_id).then((saved) => saved?.introduced_at === undefined ? undefined
      : store.update(attempt.offer.server_id, (current) => {
        // forgotten meanwhile: a pairing the person removed is never written back
        if (current === undefined) throw new PcForgotten();
        const { introduced_at: _chosen, ...chosen } = current;
        return chosen;
      }))
      .catch((error: unknown) => { if (!(error instanceof PcForgotten)) console.warn("Ovis: this PC could not be marked as opened here", error instanceof Error ? error.name : error); });
    // the pairing's own page opened the PC: a later load of it acts as whoever is signed in then
    endPairingSubject(decisions, attempt.offer.server_id);
    if (attempt.consent) void store.update(attempt.offer.server_id, (row: SavedDevice | undefined) => {
      if (!row) throw new PcForgotten();
      if (row.pending_consent?.id !== attempt.consent?.id) return row;
      const { pending_consent: _consumed, ...rest } = row;
      return rest;
    }).catch((error: unknown) => { if (!(error instanceof PcForgotten)) console.warn("Ovis: pairing consent was not consumed", error); });

    // the sidebar's other PCs, each on a session of its own (otherPcs.ts): their requests leave this PC's carrier
    const others = shellOtherPcs({ label, directSocket, directTailnet, account, open, countOpen });
    installOtherPcs(others);
    setTransport(routedTransport(opened, others));
    if (openedBy !== null) { countOpen(openedBy); openedBy = null; }
    shell?.unmount(); shell = null;
    app = mount.renderApp(); account.armRefresh();
    keepSaved();
    registerPending(attempt.offer.server_id);
    last = { ...attempt, fresh: false };
  };
  const openPc = (): void => { if (app === null && shown?.kind === "ready" && transport && last) enterApp(transport, last); };
  /**
   * A first link the PC refused (refusalOf): its new row there is gone. Kept for the failure screen, which says why
   * instead of the session's end that follows; while the pairing's own connecting screen is up, that screen comes now,
   * and the app is not opened over the row. True when the refusal was one of those.
   */
  const linkRefused = (opened: RelayTransport, attempt: Attempt, error: unknown): boolean => {
    if (attempt.fresh !== true || refusalOf(error) === null) return false;
    refusedLinks.set(attempt.offer.server_id, error);
    if (app === null && last === attempt && transport === opened && shown?.kind === "connecting") {
      transport = null;
      void failed(error, attempt);
    }
    return true;
  };
  /** Forgets the attempt's own row (Attempt.row), or the saved record when the attempt never knew one. */
  const forgetRow = async (attempt: Attempt): Promise<void> => {
    if (attempt.accountOpen !== undefined || attempt.row === null) return;
    if (attempt.row === undefined) await store.remove(attempt.offer.server_id);
    else await store.removeRow(attempt.offer.server_id, attempt.row);
  };
  /**
   * The record of a saved pairing that paired again from a marked code and whose new link was refused: saved again, and
   * the PC opened with it, as it was before the scan. Only while the refused row's own record is the saved one, checked
   * in the same write: a Forget or a newer pairing made since (another tab) stands ("superseded"). "none": there is none.
   */
  const reopenOlder = async (attempt: Attempt): Promise<"restored" | "none" | "superseded"> => {
    const kept = markedPairings.get(attempt.offer.server_id);
    const older = kept?.older;
    if (older === undefined) return "none";
    markedPairings.delete(attempt.offer.server_id);
    let superseded = false;
    try {
      await store.update(older.server_id, (current) => {
        if (current === undefined || attempt.row == null || current.device_id !== attempt.row) { superseded = true; throw new DOMException("The refused pairing was replaced", "AbortError"); }
        return older;
      });
    } catch (error) {
      if (superseded) return "superseded";
      // a store that cannot keep the record says why
      void failed(error, attempt);
      return "restored";
    }
    // a Cancel or another link meanwhile owns the screen
    if (last === attempt) void connect({ offer: offerOf(older), code: false, paired: true, accountEnrollment: attempt.accountEnrollment === true, ...(attempt.signIn ? { signIn: attempt.signIn } : {}) });
    return "restored";
  };
  const enroll = (opened: RelayTransport, attempt: Attempt, settled?: () => void, signal?: AbortSignal): void => {
    // the confirm said this device gets a key of its own: a sign-in stored since then adds nothing to its account here
    // a sign-in through the account by the registered key: no pairing of this device's to enroll
    if (attempt.accountless || attempt.accountOpen !== undefined) return;
    enrolling.add(opened);
    const done = account.enroll(opened, attempt.offer.server_id, attempt.fresh === true, { consent: consentOf(attempt), ...(settled ? { settled } : {}), ...(signal ? { signal } : {}) }).then((enrollment) => {
      // the new row's link passed (or none was needed): the record it replaced is no longer kept
      markedPairings.delete(attempt.offer.server_id);
      if (app === null && last === attempt && shown?.kind === "ready") show({ ...shown, enrollment });
    }, (error: unknown) => {
      if (linkRefused(opened, attempt, error)) return;
      console.warn("Ovis: this PC did not join the account yet", error instanceof Error ? error.name : error);
      if (app === null && last === attempt && shown?.kind === "ready") show({ ...shown, enrollment: "failed" });
    }).finally(() => { enrolling.delete(opened); if (transport !== opened) opened.close(); });
    if (attempt.fresh === true && markedPairings.has(attempt.offer.server_id)) {
      const settledLink = done.then(() => undefined, () => undefined);
      linking.set(attempt.offer.server_id, settledLink);
      void settledLink.then(() => { if (linking.get(attempt.offer.server_id) === settledLink) linking.delete(attempt.offer.server_id); });
    }
  };
  const updates = createUpdateFlow(mount.shellVersion ?? __APP_VERSION__, {
    show, failed, reload: mount.reload ?? (() => reloadPage(entry.serverId)),
    // a marked pairing's first link has not passed: the record a refusal restores is kept in this page only
    holdsReload: (attempt) => markedPairings.has(attempt.offer.server_id),
    accepted: (opened, attempt) => {
      if (transport !== opened) return;
      if (attempt.retryEnrollment) { last = attempt; show({ kind: "ready", name: attempt.offer.name ?? null, server_id: attempt.offer.server_id, enrollment: attempt.accountEnrollment ? "pending" : "local" }); enroll(opened, attempt); return; }
      // paired with the account's key just now: the PC's row for this device joins the account by a link, which ends
      // the row's other sessions (this one too), and the session then signs in again. Both happen here, behind the
      // connecting screen, before the app has a terminal for them to end; the rest of the enrollment goes on behind the app
      if (attempt.fresh && attempt.accountEnrollment && !attempt.accountless) {
        last = attempt;
        show({ kind: "connecting", name: attempt.offer.name ?? null, approved: true, pairing: true });
        let waited: ReturnType<typeof setTimeout> | undefined;
        // a Cancel on this screen ends the account steps too: no link, no store write, no app after it
        const steps = new AbortController();
        frontSteps?.abort();
        frontSteps = steps;
        const enter = (): void => {
          clearTimeout(waited);
          // past this point the steps go on behind the app, as any enrollment does, and a Cancel no longer ends them
          if (frontSteps === steps) frontSteps = null;
          if (steps.signal.aborted || transport !== opened || last !== attempt || app !== null) return;
          enterApp(opened, attempt);
        };
        // a marked pairing's row can do nothing but link until its first link passes: its connecting screen and its
        // Cancel stay until that link is answered (settled, or a refusal said) or the attempt ends
        // fixed wait: a PC that takes longer than this over the account's steps is opened without them
        if (!markedPairings.has(attempt.offer.server_id)) waited = setTimeout(enter, ACCOUNT_STEPS_WAIT_MS);
        enroll(opened, attempt, enter, steps.signal);
        return;
      }
      enterApp(opened, attempt);
      enroll(opened, attempt);
    },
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
    // a sheet's join acts as whoever is signed in when it pairs. A PC new in the account is signed in to by the account's
    // key first: its page opened nothing before this press. Which PC it is waits for the read of the account's PCs the
    // sheet started (arrived), so a quick press is not taken for one this page knows nothing of
    if (sheetJoin !== null) {
      const go = (): void => {
        const mine = ++press;
        const finish = (saved: RelayDevice | undefined): void => {
          if (mine !== press || entry.offer !== offer || shown?.kind !== "confirm") return;
          const open = accountOpenOf(offer.server_id, saved === undefined ? [] : [saved], "new_pc_press");
          if (open === null) pair(); else void connect(open);
        };
        void store.get(offer.server_id).then(finish, (error: unknown) => {
          console.warn("Ovis: the PC's saved pairing could not be read", error instanceof Error ? error.name : error);
          if (mine === press && entry.offer === offer && shown?.kind === "confirm") pair();
        });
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
    if (last === null || !(shown?.kind === "failed" || shown?.kind === "outdated" || shown?.kind === "compare" && shown.wrong)) return;
    updates.cancel(); transport?.close(); transport = null;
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
   * pairing (openUnpaired). A finished pairing opens its PC's page at once and never waits on the account (#16, C3 pin 1);
   * the account key goes first for it where the account's read is already in hand (otherPcsShell, desktopPcs). Null to
   * resume the pairing as before: signed out, no account key here, a read that failed, or a PC the account key may not
   * open (one inside its 24 hours, unconfirmed, or not trusting this key).
   */
  const accountFirst = async (saved: RelayDevice, pairing: Attempt): Promise<Attempt | null> => {
    if (!account.enabled) return null;
    show({ kind: "connecting", name: saved.name ?? null });
    if (!await readAccountWithin()) return null;
    const way = accountWayNow(saved.server_id, [saved]);
    return way === null ? null : { ...way, pairingAfter: pairing };
  };
  /**
   * A read of the account made now and answered, waited for at most ACCOUNT_READ_WAIT_MS (fixed wait: see there): true
   * once it ended. reread waits out a read already under way and then reads again, so the rows the one rule is asked
   * about next are this read's, whose failure they carry (`stale_read`), never an earlier snapshot a read in flight was
   * about to replace. False for a read that hung or threw: nothing then opens by the account key.
   */
  const readAccountWithin = async (): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), ACCOUNT_READ_WAIT_MS); });
    try { return await Promise.race([account.reread().then(() => true, () => false), late]); } finally { clearTimeout(timer); }
  };
  /**
   * change 8: the account's own way into a PC whose finished pairing here it just turned down, from a read of the account
   * made now (fixed wait: see ACCOUNT_READ_WAIT_MS; a hung read leaves the pairing's refusal to show). Null when the one
   * rule does not open it by the account key.
   */
  const accountAfterRefusal = async (serverId: string): Promise<Attempt | null> => {
    if (!account.enabled || !await readAccountWithin()) return null;
    const saved = await store.get(serverId);
    return accountWayNow(serverId, saved === undefined ? [] : [saved]);
  };
  /**
   * The account's own way into `serverId` by the one rule (pcOpenability), from the account's read held now, with the row
   * saved here for it: a sign-in with this device's registered key. Null when that rule does not open it by the key.
   */
  const accountWayNow = (serverId: string, devices: readonly RelayDevice[], intent: AccountOpenIntent = "automatic"): Attempt | null => {
    const view = account.state, openKey = account.openKey;
    if (view?.kind !== "signed-in" || view.pcs === null) return null;
    const row = view.pcs.find((pc) => pc.server_id === serverId);
    const way = row === undefined ? null : pcOpenability(row, { devices, fresh: view.error === null, keyed: openKey !== null }, intent);
    if (way === null || !way.open || openKey === null) return null;
    const { server_id, server_public_key, relay, name } = way.target;
    return { offer: { v: 1, server_id, server_public_key, relay, ...(name === undefined ? {} : { name }) }, code: false, paired: true, accountOpen: openKey, ...(intent === "new_pc_press" ? { pressed: true } : {}) };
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
    const saved = await store.get(serverId);
    if (entries !== loaded) return;
    // a PC added in one press is new to the account for 24 hours (security-triage, condition 3): its page puts up the
    // join sheet and opens nothing by itself, a reload included. The sheet's press signs in with the account's key
    // first, and asks to join only when that is refused (confirmed, failed). Past them it opens here as before.
    // A launch never comes here: it reopens only a pairing made on this device by hand.
    // a join card a launch put up and nobody pressed yet asks again on a reload: it never opens the PC by itself
    // a PC new in the account that no device is in yet takes the number its own screen shows, as the dashboard's Add
    // does; any other asks a device already in to approve. The account's own way in, refused, falls back the same way
    const joinable = rowToJoin(serverId);
    const fresh = joinable !== undefined && newPcs([joinable], Date.now()).length > 0;
    const open = accountOpenOf(serverId, saved === undefined ? [] : [saved]);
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
  await windowRead;
  if (entry.serverId !== null) {
    const loaded = entries;
    const saved = await store.get(entry.serverId);
    // a link taken meanwhile owns the page: this load's own entry is not opened, joined or drawn over it
    if (entries !== loaded) return;
    if (saved === undefined) await openUnpaired(loaded);
    // a key saved from a forged link (an earlier build saved before admission): Forget removes it
    else if (forgedOffer(offerOf(saved))) show({ kind: "failed", failure: "identity-changed", name: saved.name ?? null, detail: null, mismatch: keyMismatch(saved.server_id, [{ key: saved.server_public_key, from: "saved" }]) });
    else {
      // this load follows a reload before the app opened, of a pairing whose confirm named a sign-in: it goes on under
      // that sign-in alone. Another one stored by now, or none, gets nothing of it: the PC opens with the key this
      // page holds and joins no account, as after a confirm that said "a key of its own"
      const consent = saved.pending_consent;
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

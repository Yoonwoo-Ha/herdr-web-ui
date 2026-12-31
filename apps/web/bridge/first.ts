import "./lib/builtins.ts";
// before the screens, which read their way as they load
import "./first-way.ts";
import { indexedAccountService } from "../../../packages/account/service.ts";
import { redeemSignIn, signInReturn, takePendingSignIn } from "../../../packages/account/signin.ts";
import { type AccountSession, indexedAccountStore, type PendingPairing } from "../../../packages/account/store.ts";
import { addressLabel, sshLogin } from "../../../packages/protocol/pc-address.ts";
import { type Blocked, type Entrance, FAILURES, type Refused, showFirst } from "../client/first.tsx";
import { nextAddress, nextHome, setReady, takeBlocked } from "./lib/nextShell.ts";
import { account, refusal } from "./account.ts";
import { answerRings } from "./alerts.ts";
import { forgetHere, pairHere, type RelayOffer } from "./lib/account/first.ts";
import { signInFor } from "./lib/account/heldSignIn.ts";
import { linkOf } from "./lib/account/links.ts";
import { trySignInKey } from "./lib/account/signInKey.ts";
import { addEnds } from "./lib/account/ways.ts";
import { appShell, STORE_PAGES } from "./lib/appShell.ts";
import { nameTails } from "./lib/pcNames.ts";
import { callNative, hasNativeMethod, hasNativePlugin, inNativeApp } from "./lib/nativeApp.ts";
import { thisDeviceLabel } from "./lib/phone.ts";
import { nativeDirectSocket } from "./lib/relay/directSocket.ts";
import { clearPcRefusal } from "./lib/relay/pcRefusals.ts";
import { firstTabVisit, markTabVisited } from "./lib/relay/shellRoute.ts";
import { iosBrowserTab, keyIdOf, shellEntry, signInEntry } from "./lib/relay/shellState.ts";
import { dropAddress, keepAddress, savedHere, savedInApp } from "./elsewhere.ts";
import { asOf } from "./joins.ts";
import { lasts } from "./lasting.ts";
import { letIn } from "./let-in.ts";
import { tidyUp } from "./lib/account/leftovers.ts";
import { PhonePcs } from "./pcs.ts";
import { Shown, until } from "./shown.ts";
import { sleep } from "./ready.ts";
import { beforeAt, hasBefore } from "./way.ts";

/** What the address brought: it is read once and taken off at once, before anything is asked for, as a code or a sign-in in it is nobody else's to see. */
const entered = location.href, { hash } = location, returned = signInReturn(hash);
const brings = (hash: string): boolean => /^#(?:offer|sign-in)=/.test(hash) || signInReturn(hash) !== null, isBrought = brings(hash);
if (isBrought || location.search) history.replaceState(history.state, "", location.pathname + (isBrought ? "" : hash));
// WebKit shows a page that somebody comes back to as it was left, with what it asked then
addEventListener("pageshow", (event) => { if ((event as PageTransitionEvent).persisted) location.reload(); });
// a link that is opened over this page changes the end of the address alone
addEventListener("hashchange", () => { if (brings(location.hash)) location.reload(); });

/** So long the account's service may take after somebody came back from signing in. */
const RETURN_MS = 30_000;
/** A code is good for ten minutes on its PC. */
const CODE_MS = 10 * 60_000;
const SCANNER = "CapacitorBarcodeScanner", SHELL = "HerdrShell";
const go = (place: string): void => { location.replace(place); };
const warn = (what: string, error: unknown): void => { console.warn(`Ovis: ${what}`, error instanceof Error ? error.name : ""); };

/** Where a newer one of this app is had. */
const platform = appShell()?.platform;
/** What somebody is asked about: a PC by the relay, or the page of one by its address, which takes the code there by itself. */
let asked: PendingPairing | URL | null = null, ended: Entrance["ended"], manages = false, notAdded: Entrance["notAdded"] = null;
const { serverId, offer, damaged } = shellEntry(entered);
if (offer) asked = { offer, at: Date.now() };

/** Somebody comes back from signing in: to the PC whose page began it, or to the link that waited for it. */
async function comesBack(signal: AbortSignal): Promise<void> {
  if (!returned) return;
  const pending = await takePendingSignIn(indexedAccountStore, returned.state);
  if (pending?.pairing) asked = pending.pairing;
  try {
    if (pending?.link) {
      // another way to sign in to the same account
      const made = await addEnds(indexedAccountService, indexedAccountStore, pending, returned);
      await trySignInKey(indexedAccountStore, indexedAccountService, made, thisDeviceLabel(), signal);
      signal.throwIfAborted();
      if (pending.pc) { go(`${nextHome(pending.pc)}/settings/account`); await new Promise(() => {}); }
      manages = true;
      return;
    }
    // whoever is signed in is renewed, and nobody else takes their place
    const made = await signInFor(indexedAccountStore, await indexedAccountStore.get("session"), (held) => redeemSignIn(pending, returned, { store: held }), signal);
    if (made === "other") { ended = "other"; return; }
    if (!made) throw new Error("signed in elsewhere meanwhile");
    visitsAnew();
    await trySignInKey(indexedAccountStore, indexedAccountService, made, thisDeviceLabel(), signal);
    signal.throwIfAborted();
    if (!asked && pending?.pc) { go(`${nextHome(pending.pc)}/settings/account`); await new Promise(() => {}); }
  } catch (error) {
    if (signal.aborted) return;
    warn("the sign-in did not finish", error);
    // the service may have added it all the same: the account says which there are
    if (pending?.link) {
      notAdded = { why: refusal(error), as: asOf(pending.link) };
      manages = true;
      return;
    }
    ended = (error as { code?: unknown } | null)?.code === "denied" ? "denied" : (error as { code?: unknown } | null)?.code === "expired" ? "expired" : "failed";
  }
}

const shown = new Shown<string | null>(null), pcs = new PhonePcs(shown, () => { /* this page says itself what is wrong */ });
/** The PCs at addresses of their own, which stand below the others here. */
let addressed = inNativeApp() ? [] : savedHere();
/** Opens the new screens of a PC, once it has answered; or says why not. Whoever went on to something else meanwhile stays there. */
async function visit(id: string, signal: AbortSignal, waits?: () => void): Promise<Refused | Blocked | null> {
  const there = addressed.find((pc) => pc.id === id);
  if (there) { await there.open(); return null; }
  clearPcRefusal(id);
  const came = await letIn(id, pcs, signal, { ...waits && { waits } });
  if (typeof came === "string") return came;
  const { pc, isIn } = came;
  if (!isIn) {
    const { why, cause, blocked, candidate: { name } } = pc;
    if (blocked) return { blocked, name: name ?? id.slice(0, 8) };
    if (why === "relay-unreachable") return cause === "relay" ? "relay" : "off";
    return why === undefined ? "off" : FAILURES[why] ?? "not_in";
  }
  const answer = await pc.fetch("/v1/notices", { signal }).catch(() => null);
  signal.throwIfAborted();
  if (!answer || answer.status === 503) return "off";
  // an Ovis from before the new screens has its own page for whatever it does not know, and pcs.ts says so of one that is older still
  const isOlder = answer.status === 404 || answer.status === 409 || !answer.headers.get("content-type")?.includes("json");
  if (isOlder && !hasBefore()) return "pc_older";
  const session = await indexedAccountStore.get("session");
  signal.throwIfAborted();
  setReady(id, isOlder ? undefined : session?.sign_in_id ?? "");
  await indexedAccountStore.set("last_pc", id).catch((error: unknown) => { warn("which PC was open last is not known the next time", error); });
  signal.throwIfAborted();
  // an alert or a link names a pane there
  const place = id === serverId && !isBrought ? hash : "";
  go(isOlder ? beforeAt(id, place) : nextAddress(`${location.origin}/s/${id}/${place}`, () => true) ?? `${nextHome(id)}/`);
  return null;
}

/** Its word at the handshake, before anybody signs in there: a PC that lets this device in no more is on as well. */
async function isOn(id: string, signal: AbortSignal): Promise<boolean | null> {
  const pc = await until(pcs.find(id), signal);
  if (!pc) return null;
  const { server_id, name, relay, browser, saved } = pc.candidate, key = browser?.serverPublicKey ?? saved?.serverPublicKey, direct = nativeDirectSocket();
  // one whose key is not the one that its id names is nobody to ask
  if (key === undefined || keyIdOf(key) !== server_id) return null;
  const { checkPc } = await import("./lib/relay/pcStatus.ts");
  const found = await checkPc({ server_id, server_public_key: key, relay, ...name !== null && { name }, ...saved?.direct && { direct: saved.direct } }, { signal, relay: (url) => new WebSocket(url), ...direct && { direct } });
  // without a relay that answered nobody knows, nor where one says that it is there and it only did not answer in time
  return found.kind === "answered" ? true : found.reason === "pc" && !found.pcOnline ? false : null;
}

const who = async (): Promise<AccountSession | null> => await indexedAccountService.session() ?? null;
async function pair(as: string | null, signal: AbortSignal): Promise<Refused | Blocked | null> {
  if (!asked) return "unknown";
  if (asked instanceof URL) { const url = asked; asked = null; return leave(url); }
  const { offer: to, at } = asked, session = await who();
  if (Date.now() - at > CODE_MS) return "code";
  // whoever is signed in is another one than the card said, which says it where the account has a part in it
  if (to.admission === 1 && (session ? asOf(session) : null) !== as) return "changed";
  const why = await pairHere(to, to.admission === 1 ? session : null, signal, () => { asked = null; }, sleep);
  if (why === "blocked-relay" || why === "blocked-network") return { blocked: why === "blocked-relay" ? "relay" : "network", name: nameOf(to) };
  if (why !== null) return FAILURES[why] ?? "failed";
  signal.throwIfAborted();
  await pcs.look();
  return visit(to.server_id, signal);
}

/** The phone app's own screen for a PC over SSH, with a login filled in or none: the page itself never has one. A browser has no SSH. */
const ssh = hasNativePlugin("OvisSsh") && hasNativeMethod(SHELL, "openSshSetup") ? async (target = ""): Promise<Refused | null> => {
  try { await callNative(SHELL, "openSshSetup", { target }); return null; } catch (error) { warn("the app did not open its screen for SSH", error); return "failed"; }
} : undefined;

/** What somebody typed, pasted or scanned. Null: it is under way, or stands in `asked`. */
async function open(text: string, signal: AbortSignal, waits: () => void): Promise<Refused | Blocked | null> {
  const login = ssh && sshLogin(text);
  if (login) return ssh(`${login.user}@${login.host}${login.port === 22 ? "" : `:${login.port}`}`);
  const link = linkOf(text, location.origin);
  if (typeof link === "string") return link;
  if ("offer" in link) { asked = { offer: link.offer, at: Date.now() }; return null; }
  if ("pc" in link) {
    // it says whom to sign in with, and the sign-in leads back to that PC
    if (link.signIn !== null && !await who()) { location.assign(link.signIn); return null; }
    return visit(link.pc, signal, waits);
  }
  // the page there pairs with the code as soon as it is open
  if (link.asks) { asked = link.address; return null; }
  return leave(link.address);
}
async function leave(url: URL): Promise<Refused | Blocked | null> {
  if (!inNativeApp()) { keepAddress(url); location.assign(url.href); return null; }
  if (!hasNativeMethod(SHELL, "open")) return "app_older";
  try { await callNative(SHELL, "open", { url: url.href, check: true }); return null; } catch (error) { warn("the app did not open that PC", error); return "no_pc"; }
}

async function scan(says: string): Promise<string | null> {
  if (hasNativeMethod(SHELL, "camera") && (await callNative<{ granted?: boolean }>(SHELL, "camera")).granted === false) throw new Error("no camera");
  const { ScanResult } = await callNative<{ ScanResult?: string }>(SCANNER, "scanBarcode", { hint: 0, scanInstructions: says, scanButton: false, scanText: " ", cameraDirection: 1, scanOrientation: 3 });
  return ScanResult?.trim() || null;
}

/** An address that led here from the new screens is not led back there by itself again and again, but once more after a sign-in: the PC may not have read of that yet. */
const VISITED = "ovis:first-visited", WHILE_MS = 30_000;
function visitsAnew(): void { try { sessionStorage.removeItem(VISITED); } catch { /* nothing is kept there */ } }
function mayVisit(id: string): boolean {
  try {
    const [before, at] = (sessionStorage.getItem(VISITED) ?? "").split(" ");
    sessionStorage.setItem(VISITED, `${id} ${Date.now()}`);
    return before !== id || Date.now() - Number(at) > WHILE_MS;
  } catch { return false; }
}
const nameOf = ({ name, server_id }: RelayOffer): string => name?.trim() || server_id.slice(0, 8);

/** Nothing here is waited for as the file is run: what the page loads later stands on this file, and would wait for it in turn. */
async function start(): Promise<void> {
  const late = AbortSignal.timeout(RETURN_MS);
  await until(comesBack(late), late).catch((error: unknown) => { warn("the sign-in did not finish", error); ended = "unreachable"; });
  const provider = signInEntry(hash);
  /** Whoever opens Ovis comes to the PC that was open last, once in each tab: after that, and by any other address, to the list. */
  const launches = entered === `${location.origin}/` && firstTabVisit(), last = launches ? await indexedAccountStore.get("last_pc").catch(() => undefined) : undefined;
  if (launches) markTabVisited();
  const by = serverId !== null && !asked && !damaged ? takeBlocked(serverId) : null, blocked = by && { blocked: by, name: shown.list().find(({ server }) => server === serverId)?.name || serverId!.slice(0, 8) };
  await showFirst({
    blocked,
    account: account((act) => pcs.each(act), () => asked instanceof URL ? undefined : asked ?? undefined).catch(() => null),
    begins: provider, ended, damaged, manages, notAdded,
    cleared: lasts().catch((error: unknown) => { warn("what this browser saved could not be read", error); return false; }),
    mayClear: iosBrowserTab({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints, standalone: "standalone" in navigator && navigator.standalone === true }),
    here: serverId === null ? last !== undefined && await pcs.find(last) ? last : null : !asked && !damaged && (blocked || mayVisit(serverId)) ? serverId : null,
    asked: () => asked instanceof URL ? { name: addressLabel(asked), id: null, wantsAccount: false } : asked && { name: nameOf(asked.offer), id: asked.offer.server_id, wantsAccount: asked.offer.admission === 1 },
    drop: () => { asked = null; },
    pcs: () => {
      const all = shown.list().flatMap(({ server, name }) => server ? [{ key: server, serverId: server, name: name || server.slice(0, 8) }] : []), tails = nameTails(all);
      return [...all.map(({ serverId, name }) => {
        const saved = pcs.pairing(serverId);
        return { id: serverId, name, tail: tails.get(serverId), ...saved && { forget: async () => { const isGone = await forgetHere(serverId, saved); await pcs.look(); return isGone; } } };
      }), ...addressed.map(({ id, name, hint }) => ({ id, name, tail: hint || undefined, byAddress: true as const, ...!inNativeApp() && { forget: async () => { const isGone = dropAddress(id); addressed = savedHere(); return isGone; } } }))];
    },
    // the list may be last time's, before it is known which of them this device was paired with
    follow: (changed) => {
      shown.follow(changed);
      pcs.followPairings(changed);
      if (inNativeApp()) savedInApp(false).then((now) => { addressed = now; changed(); }).catch((error: unknown) => { warn("the PCs of the app could not be read", error); });
    },
    isOn, visit, pair, open,
    ...platform && { store: STORE_PAGES[platform] },
    ...ssh && { ssh: () => ssh() },
    ...hasNativePlugin(SCANNER) && { scan },
  });
}
start().catch((error: unknown) => { warn("the first page did not start", error); });
tidyUp().catch((error: unknown) => { warn("what is left of a deleted account was not taken away", error); });
answerRings((id) => { go(`${nextHome(id)}/`); });

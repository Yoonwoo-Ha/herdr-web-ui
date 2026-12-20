import { Monitor, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ACCOUNT_OS_NAMES, accountLabel, placeName, type AccountAsker } from "../../../../packages/protocol/account-asker.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "../lib/account/myPcs.ts";
import { closePcNotice, pcNoticeClosed, unconfirmedPcNoticeKey } from "../lib/account/newPcNotice.ts";
import { ACCOUNT_SIGN_OUT_EVENT, indexedAccountService, type AccountService } from "../../../../packages/account/service.ts";
import { AccountServiceError, SignedOutError, type DirectoryPc } from "../../../../packages/account/service-wire.ts";
import type { AccountProvider, AccountSession } from "../../../../packages/account/store.ts";
import { useT } from "../lib/i18n.ts";
import { useResolvedLanguage } from "../lib/settingsSelectors.ts";
import { refusal, type Problem } from "./pcAddRefusals.ts";
import { usePcRemoval } from "./usePcRemoval.tsx";
import { UiBadge } from "./ui/Badge.tsx";

import "./DevicePairedNotice.css";
import "./UpdateControls.css";

/**
 * security-triage condition 3: Add only while the listing is this young, by its added_at, and never past the account
 * service's own window for a listing that asks to join (`asking_until`); after it, that one's request ran out (No alone),
 * and any other unconfirmed PC (`asking_until` null: one no window applies to, which may be a PC in use) offers its removal
 */
const ADD_WINDOW_MS = 10 * 60_000;
/** how often the time left is drawn again */
const TICK_MS = 15_000;
/** the add a Sign in again was pressed for, by account, PC and listing: the sign-in comes back as a page load, which goes on with it once */
const PENDING_ADD = "ovis:confirm-pc";

/** the add pressed before a Sign in again: that PC, and the listing its card showed when the service gave one (account#67) */
type PendingAdd = { readonly server_id: string; readonly listing_id?: string };
type Listing = { readonly session: AccountSession; readonly pcs: readonly DirectoryPc[]; readonly pending: PendingAdd | null };

function takePendingAdd(account: string): PendingAdd | null {
  try {
    const kept = sessionStorage.getItem(PENDING_ADD);
    sessionStorage.removeItem(PENDING_ADD);
    const parsed: unknown = kept === null ? null : JSON.parse(kept);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { account: of, server_id, listing_id } = parsed as { account?: unknown; server_id?: unknown; listing_id?: unknown };
    return of === account && typeof server_id === "string" ? { server_id, ...(typeof listing_id === "string" ? { listing_id } : {}) } : null;
  } catch { return null; }
}

function keepPendingAdd(account: string, pc: DirectoryPc): void {
  try { sessionStorage.setItem(PENDING_ADD, JSON.stringify({ account, server_id: pc.server_id, ...(typeof pc.listing_id === "string" ? { listing_id: pc.listing_id } : {}) })); }
  catch { /* not kept: Add is pressed again after the sign-in */ }
}

/**
 * The add pressed before a Sign in again goes on only for the listing it was pressed on: a replacement waits for its own
 * press, and so does any listing when the kept add names none (an older Ovis kept it) or another. Only where the service
 * gives the PC no listing ID at all is there nothing to tell listings apart by, and an add kept without one goes on.
 */
const pendingFor = (pending: PendingAdd | null, pc: DirectoryPc): boolean =>
  pending?.server_id === pc.server_id && pending.listing_id === (typeof pc.listing_id === "string" ? pc.listing_id : undefined);

/** "Linux · Seoul, South Korea": what the account service knows of who is asking, null when it knows nothing */
function askerLine(asker: AccountAsker | undefined, language: string): string | null {
  if (asker === undefined) return null;
  const parts = [asker.os === null ? null : ACCOUNT_OS_NAMES[asker.os], placeName(language, asker)].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

/** When a PC was listed: the time alone today, the date beside it on any other day ("Nov 25, 10:36 PM") */
export function listedWhen(at: number, now: number, language: string): string {
  const date = new Date(at);
  const today = new Date(now);
  const sameDay = date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  return sameDay ? date.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleString(language, { ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }), month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/**
 * PCL-1: the PCs a device code listed in the account (anyone may type one for any PC) and no app's own sign-in confirmed,
 * each offered to this device while its sign-in is an app's own; a device code's sign-in is offered nothing. Read on
 * mount, focus and when the account's PCs change. Add is the account's one-press admission of the PC, which also
 * confirms its listing: the PC then takes it with its own key's proof (`ovis add` waits for it; docs/relay.md, "A PC
 * with no screen"). `onSignInAgain`: a fresh own sign-in, after which the add goes on.
 */
export function UnconfirmedPcNotices({ service = indexedAccountService, enabled = true, now = Date.now, onSignInAgain }: {
  readonly service?: AccountService;
  readonly enabled?: boolean;
  readonly now?: () => number;
  readonly onSignInAgain?: ((provider: AccountProvider) => void) | undefined;
}) {
  const [listing, setListing] = useState<Listing | null>(null);
  // the PCs added here: their cards are done
  const [told, setTold] = useState<ReadonlySet<string>>(new Set());
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  // a card closed on this device stays closed for that listing (unconfirmedPcNoticeKey); the PC stays unconfirmed in the
  // account, and Manage account's PCs still lists it with Remove
  // (kept here too, so a browser that keeps nothing still closes it for this page)
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!enabled) { setListing(null); return; }
    let version = 0;
    const read = async (): Promise<void> => {
      const mine = ++version;
      try {
        const session = await service.session();
        if (mine !== version) return;
        if (session === undefined) { setListing(null); return; }
        const directory = service.forSignIn(session);
        const [own, pcs] = await Promise.all([directory.ownSignIn(), directory.listUnconfirmedPcs()]);
        if (mine !== version) return;
        // a device code's sign-in cannot admit, and it is no one's to remove a PC with: nothing is offered to it
        setListing((prior) => own ? { session, pcs, pending: prior?.session.account === session.account ? prior.pending : takePendingAdd(session.account) } : null);
      } catch (error) {
        if (mine !== version) return;
        if (error instanceof SignedOutError) setListing(null);
        else if (error instanceof Error) console.warn("Ovis: the account's unconfirmed PCs could not be read", error.name);
        else throw error;
      }
    };
    const visibleRead = (): void => { if (document.visibilityState === "visible") void read(); };
    const signInChanged = (): void => { setListing(null); setTold(new Set()); void read(); };
    void read();
    document.addEventListener("visibilitychange", visibleRead);
    window.addEventListener("focus", visibleRead);
    window.addEventListener(ACCOUNT_SIGN_OUT_EVENT, signInChanged);
    window.addEventListener(ACCOUNT_PCS_CHANGED_EVENT, visibleRead);
    return () => {
      version++;
      document.removeEventListener("visibilitychange", visibleRead);
      window.removeEventListener("focus", visibleRead);
      window.removeEventListener(ACCOUNT_SIGN_OUT_EVENT, signInChanged);
      window.removeEventListener(ACCOUNT_PCS_CHANGED_EVENT, visibleRead);
    };
  }, [service, enabled]);

  if (listing === null) return null;
  const { session } = listing;
  return (
    <>
      {listing.pcs.filter((pc) => !told.has(pc.server_id) && !removed.has(pc.server_id) && !closed.has(unconfirmedPcNoticeKey(session.account, pc)) && !pcNoticeClosed(unconfirmedPcNoticeKey(session.account, pc))).map((pc) => (
        <UnconfirmedPcNotice key={`${session.account}:${pc.server_id}:${pc.listing_id ?? pc.added_at}`} pc={pc} session={session} service={service} now={now} retry={pendingFor(listing.pending, pc)}
          {...(onSignInAgain ? { onSignInAgain } : {})}
          onConfirmed={() => setTold((prior) => new Set([...prior, pc.server_id]))}
          onClose={() => { const key = unconfirmedPcNoticeKey(session.account, pc); closePcNotice(key); setClosed((prior) => new Set([...prior, key])); }}
          onRemoved={() => setRemoved((prior) => new Set([...prior, pc.server_id]))} />
      ))}
    </>
  );
}

function UnconfirmedPcNotice({ pc, session, service, now, retry, onSignInAgain, onConfirmed, onRemoved, onClose }: {
  readonly pc: DirectoryPc;
  readonly session: AccountSession;
  readonly service: AccountService;
  readonly now: () => number;
  readonly retry: boolean;
  readonly onSignInAgain?: (provider: AccountProvider) => void;
  readonly onConfirmed: () => void;
  readonly onRemoved: () => void;
  /** hides the card on this device; the PC stays in the account, unconfirmed */
  readonly onClose: () => void;
}) {
  const t = useT();
  const resolvedLanguage = useResolvedLanguage();
  const added = Date.parse(pc.added_at);
  // the account service names a window only for a listing that asks to join; null or absent, the card is as it was
  const [toldExpired, setToldExpired] = useState(false);
  const asking = typeof pc.asking_until === "string" || toldExpired;
  const askedUntil = typeof pc.asking_until === "string" ? Date.parse(pc.asking_until) : Number.POSITIVE_INFINITY;
  const until = Math.min(added + ADD_WINDOW_MS, askedUntil);
  const youngAt = (at: number): boolean => !(at > until);
  const [young, setYoung] = useState(() => youngAt(now()));
  const ranOut = asking && !young;
  const [, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const inFlight = useRef(false);
  const removal = usePcRemoval(service, () => {
    window.dispatchEvent(new Event(ACCOUNT_PCS_CHANGED_EVENT));
    onRemoved();
  });
  useEffect(() => {
    if (!young) return;
    const timer = setTimeout(() => setYoung(false), Math.max(0, Math.min(ADD_WINDOW_MS, until - now())));
    const tick = setInterval(() => setTick((count) => count + 1), TICK_MS);
    return () => { clearTimeout(timer); clearInterval(tick); };
  }, [young, until, now]);
  // what an Add was told says nothing once the request ran out
  useEffect(() => { if (ranOut) setProblem(null); }, [ranOut]);

  const act = async (work: () => Promise<void>, failed: (error: Error) => Problem): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setProblem(null);
    try { await work(); }
    catch (error) {
      if (!(error instanceof Error)) throw error;
      setProblem(failed(error));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const directory = service.forSignIn(session);
  // the ten minutes are checked again at the press: a page left open never adds an old listing
  const add = (): Promise<void> => act(async () => {
    if (!youngAt(now())) { setYoung(false); return; }
    // account#67: the admit names no listing, so the one waiting is read first. When it is no longer the one this card
    // showed (another device said No, the PC listed itself again), nothing is admitted and the card is drawn again
    const waiting = (await directory.listUnconfirmedPcs()).find((each) => each.server_id === pc.server_id);
    if (waiting === undefined || waiting.listing_id !== pc.listing_id) {
      window.dispatchEvent(new Event(ACCOUNT_PCS_CHANGED_EVENT));
      return;
    }
    try { await directory.admitPc(pc.server_id, undefined, typeof waiting.listing_id === "string" ? waiting.listing_id : undefined); }
    catch (error) {
      // the service's own window for it ended: nothing was admitted, and the request is started again on the PC
      if (error instanceof AccountServiceError && error.code === "listing_expired") { setToldExpired(true); setYoung(false); return; }
      // the account no longer lists it, or lists another listing of it: nothing was admitted, and the card is drawn again.
      // A key proof signs the listing it read, so a listing replaced meanwhile is refused as the sign-in's age: read again
      const changed = error instanceof AccountServiceError && (error.code === "unknown_pc" || error.code === "listing_changed"
        || (error.code === "session_not_fresh" && await directory.listUnconfirmedPcs().then((pcs) => pcs.find((each) => each.server_id === pc.server_id)?.listing_id !== pc.listing_id, () => false)));
      if (!changed) throw error;
      window.dispatchEvent(new Event(ACCOUNT_PCS_CHANGED_EVENT));
      return;
    }
    window.dispatchEvent(new Event(ACCOUNT_PCS_CHANGED_EVENT));
    // Nothing of this press goes into the device's own record of its PCs (seenPcs.ts): no number was compared and no
    // QR code scanned, so the press proves nothing about whose PC the account service listed.
    onConfirmed();
  }, (error) => refusal(t, error));
  // No: a listing that asks is removed by its id (account#67)
  const remove = (): Promise<void> => act(async () => { await removal.remove(session, pc.server_id, typeof pc.listing_id === "string" ? pc.listing_id : undefined); },
    () => ({ text: t("The PC could not be removed. Try again."), signInAgain: false }));
  const latestAdd = useRef(add);
  latestAdd.current = add;
  useEffect(() => { if (retry) void latestAdd.current(); }, [retry]);

  const time = listedWhen(added, now(), resolvedLanguage);
  const asker = askerLine(pc.asking, resolvedLanguage);
  return (
    <div className="update-notice is-paired device-notice" role="status" data-unconfirmed-pc={pc.server_id} {...(asking ? { "data-asking": young ? "open" : "ran-out" } : {})}>
      <Monitor aria-hidden="true" />
      <span className="device-notice-text">
        {young && <span className="font-semibold text-text-strong">{t("Add this PC to your account?")}</span>}
        <span className="inline-flex flex-wrap items-center gap-1.5"><span>{t("Name the PC gave itself: \"{name}\"", { name: accountLabel(pc.label) })}</span>{asker !== null && <span className="settings-hint text-meta" data-asker="">{asker}</span>}{asking && young && <UiBadge tone="warning">{t("Expires in {minutes} min", { minutes: Math.min(10, Math.max(1, Math.ceil((until - now()) / 60_000))) })}</UiBadge>}</span>
        <span className="settings-hint text-meta">{t("A PC was added to your account with a sign-in code at {time}.", { time })}{young ? ` ${t("Add it only if you started adding that PC yourself and entered the code it showed. If someone else gave you the code, or you did not start this, press No.")}` : ""}</span>
        {ranOut && <span className="font-medium text-text-strong">{t("This request ran out. To add this PC, start again on the PC.")}</span>}
        {problem !== null && <span className="account-error" role="alert">{problem.text}</span>}
        {removal.prompt}
      </span>
      <div className="device-paired-actions">
        {!ranOut && problem?.signInAgain === true && onSignInAgain !== undefined && (
          <button type="button" className="btn" disabled={busy} onClick={() => { keepPendingAdd(session.account, pc); onSignInAgain(session.provider); }}>{t("Sign in again")}</button>
        )}
        {young ? (
          <>
            <button type="button" className="btn" disabled={busy} onClick={() => void add()}>{t("Add|account pc")}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void remove()}>{t("No|account pc")}</button>
          </>
        ) : <button type="button" className="btn" disabled={busy} onClick={() => void remove()}>{ranOut ? t("No|account pc") : t("Remove from my account")}</button>}
        <button type="button" className="icon-button update-notice-dismiss" disabled={busy} aria-label={t("Close")} title={t("Close")} onClick={onClose}><X aria-hidden="true" /></button>
      </div>
    </div>
  );
}

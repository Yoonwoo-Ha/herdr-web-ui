import { useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { Check } from "lucide-react";

import { PcNameForm } from "./PcNameForm.tsx";
import { ANSWER_MS, AddPcWait, AddPcWaitOver, AddPcWaitToken, RELIST_MS, REOPEN_MS, WAITING_MS, warned, type AddPcState, type AddPcWaiting, type SignedInHere } from "../lib/account/addPcWait.ts";
import { PcNameTaken, addInOnePress, addPcWaitHost, keepAddPcWaiting, listThisPc, onAddPcWaiting, pcAnswers, readAddPcWaiting, takeOnePress, thisPcMembership, type OnePress } from "../lib/account/addThisPc.ts";
import { ApiError } from "@ovis/sdk/host";
import { fetchBridgeHealth, fetchRelay, requestRelay } from "../lib/api.ts";
import { announceRelayStatus } from "../lib/useRelay.ts";
import { within } from "../lib/account/join.ts";
import { AccountServiceError, indexedAccountService, type AccountService } from "../../../../packages/account/service.ts";
import { SignInError } from "../../../../packages/account/signin.ts";
import type { AccountSession } from "../../../../packages/account/store.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { pairThisBrowser, UnconfirmedPairing } from "../lib/pairing.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { statusText } from "./RelayPanel.tsx";
import type { SignInAgain } from "./useSignInAgainHere.ts";

export const ADDING_MS = 2 * REOPEN_MS;

/**
 * The one offer of a fresh sign-in a wait gets when the account service refused the one press for the sign-in itself,
 * for the wait that ends `until`: offered (`from`, the sign-in stored then; `mark`, the wait), under way (`link`: the
 * sign-in page the browser would not open in a tab of its own), pressing again with the fresh sign-in, or failed.
 */
type Again =
  /** `shared`: the wait was kept for this tab's other screens when it was offered, so their Stop withdraws the offer */
  | { readonly until: number; readonly step: "offered"; readonly from: AccountSession; readonly mark: AddPcWaiting; readonly shared: boolean }
  | { readonly until: number; readonly step: "signing-in"; readonly link: string | null }
  | { readonly until: number; readonly step: "adding" }
  | { readonly until: number; readonly step: "failed"; readonly message: string };

/** Why a one-press add was refused, and the supported recovery path (QR scan, or turning on 2FA and signing in again). */
function onePressRefusal(t: Translate, pressed: Exclude<OnePress, "added" | "await-device">): string {
  const scanQr = t("Scan this PC's QR code with your phone to add it.");
  if (pressed === "no-two-step") {
    return `${t("This sign-in has no two-step sign-in.")} ${scanQr} ${t("To add it in one press, turn on two-step sign-in with your sign-in provider and sign in again.")}`;
  }
  if (pressed === "sign-in-again") {
    return `${t("Sign in again to add it: your sign-in is more than ten minutes old.")} ${scanQr}`;
  }
  return `${t("This PC was not added in one press.")} ${scanQr}`;
}

/**
 * This PC, signed in and in no account yet: listed in the account with one tap, then it waits for a
 * device already in the account to add it, which the owner approves here (docs/account.md, "Adding a PC").
 * While it waits it keeps its pairing window open, for thirty minutes a press, and says when a device added it.
 * A reloaded tab takes the wait up again only on the same PC under the same account: which PC answers is read
 * (`pcAnswers`) before a wait has a window opened or says the PC was added. A sign-in that just
 * finished on this screen through a button that said it adds this PC lists the PC and waits by itself
 * (`signedInHere`), under its own account alone, with a window only this PC approves, and gives the button back
 * when that gets no answer; a listing no press began is dropped when its screen goes, and the window it opened for
 * nobody is closed. A sign-in whose button said nothing of adding lists and opens nothing: it gets the offer.
 * The relay is never turned on without a press. Nothing else is listed or opened without one. A device that only
 * watches this PC can list nothing, and is shown nothing.
 * A wait whose one press the account service refused for the sign-in itself (not two-step, not fresh) offers once to
 * sign in again here (`signInAgain`): stored in that sign-in's place, it alone presses again, for the PC that waited.
 * The states and the wait itself are `AddPcWait`'s (lib/account/addPcWait.ts); here are the presses, and what is drawn.
 */
export function AddThisPc({ relayAbove = true, gateNote = true, relayOn, service, signedInHere, onListed, opensAll = () => false, signInAgain }: {
  relayAbove?: boolean;
  /**
   * The relay's state as a switch beside this one shows it (the relay tab): once it is on, an offer to turn it on and
   * add the PC becomes the plain offer. Only that idle offer changes; an add or a wait under way goes on as it is.
   */
  relayOn?: boolean;
  /** false on the relay tab, which holds no sentence: that turning the relay on closes the device gate is then the button's tooltip */
  gateNote?: boolean;
  /** this PC lists account-opens-all/1 now (its step-2 switch is on): only then is a one press tried */
  opensAll?: () => boolean;
  onListed?: () => void;
  service?: () => AccountService;
  /**
   * The sign-in that just finished on this screen, answered once (null after, and for a sign-in that was
   * already there): only that one adds the PC without another press, and only when its button said so.
   */
  signedInHere?: () => SignedInHere | null;
  /** this page's own sign-in again (`signInAgainWith`); without it a wait offers none */
  signInAgain?: SignInAgain | undefined;
}) {
  const t = useT();
  const accountService = useCallback((): AccountService => service?.() ?? indexedAccountService, [service]);
  const [wait] = useState(() => new AddPcWait(addPcWaitHost(accountService)));
  const state = useSyncExternalStore(wait.watch, wait.get, wait.get);
  const setState = (next: AddPcState | ((shown: AddPcState) => AddPcState)): void => wait.show(next);
  const [again, setAgain] = useState<Again | null>(null);
  const againRun = useRef<AbortController | null>(null);
  const waitingUntil = state.kind === "waiting" ? state.mark.until : null;
  // the wait ended (stopped, added, run out, replaced) or the screen went: its sign-in again stores nothing and adds nothing
  useEffect(() => () => { againRun.current?.abort(); againRun.current = null; }, [waitingUntil]);
  const listed = useEffectEvent(() => onListed?.());
  const supportsOnePress = useEffectEvent(() => opensAll());
  const afterSignIn = useEffectEvent((fresh: SignedInHere) => { if (fresh.adds) add(fresh.account); else offerAfterSignIn(fresh.account); });
  useEffect(() => wait.open({ opensAll: () => supportsOnePress(), listed: () => listed(), signedIn: (fresh) => afterSignIn(fresh) }), [wait]);
  useEffect(() => wait.resume(() => signedInHere?.() ?? null), [wait, signedInHere]);
  const attempt = useRef(0);
  /** The pressed listing under way: another press does nothing until it is over, or for `ADDING_MS` when it never answers. */
  const pressing = useRef<{ readonly attempt: number; readonly until: number } | null>(null);
  /**
   * What ends the attempt under way when its screen goes, for one that shows no button meanwhile (a listing no
   * press began, the relay button's start): it is dropped, and the window it opened for nobody is closed.
   * Null for a pressed listing, which goes on as it always did, and once the attempt is over.
   */
  const dropped = useRef<(() => void) | null>(null);
  useEffect(() => () => { dropped.current?.(); dropped.current = null; }, []);
  /**
   * Lists this PC and adds it to the account:
   * - One press succeeds -> `"done"`.
   * - Device-code sign-in (`"await-device"`) -> `"waiting"`, polling `POST /api/account/one-press` while another
   *   signed-in device approves Add on its unconfirmed PC notice.
   * - Stale own sign-in (`"sign-in-again"`) -> offers in-place Sign in again when available, else QR recovery error.
   * - No two-step or other refusal -> honest error with QR recovery (never a dead numeric-approval wait).
   */
  const add = (as: string | null = null, chosenName?: string, allowSignInAgain = true): void => {
    if (as === null && pressing.current?.attempt === attempt.current && Date.now() < pressing.current.until) return;
    const mine = ++attempt.current;
    pressing.current = as === null ? { attempt: mine, until: Date.now() + ADDING_MS } : null;
    const current = (): boolean => attempt.current === mine;
    if (as !== null) setState({ kind: "adding" });
    let writing = false;
    const drop = as === null ? null : (): void => { if (current()) attempt.current++; };
    dropped.current = drop;
    const over = (): void => {
      if (dropped.current === drop) dropped.current = null;
      if (pressing.current?.attempt === mine) pressing.current = null;
    };
    const listing = (async (): Promise<AddPcState | null> => {
      const { account: joined, enrolling } = await thisPcMembership();
      if (!current()) return null;
      if (joined !== null) { keepAddPcWaiting(null); return await wait.joinedAs(joined, enrolling); }
      const { name, serverId, account, membership, unconfirmed: listedUnconfirmed, waitUntil, listingId } = await listThisPc(accountService(), {
        relistMs: RELIST_MS,
        ...(chosenName === undefined ? {} : { name: chosenName }),
        ...(as === null ? {} : { as: { account: as, running: current, writing: () => { writing = true; } } }),
      });
      if (!current()) return null;
      if (membership !== undefined) {
        keepAddPcWaiting(null);
        return await wait.joinedAs(membership.account, membership.enrolling);
      }
      if (account === null) { keepAddPcWaiting(null); return { kind: "error", message: onePressRefusal(t, "refused") }; }
      const pressed = await addInOnePress(accountService(), serverId, account, current, opensAll());
      if (pressed === "added") {
        if (!current()) return null;
        listed();
        keepAddPcWaiting(null);
        return await wait.joinedAs(account, false);
      }
      if (pressed === "await-device") {
        const now = Date.now();
        // Confirmed listings produce no Add notice on other devices, and expired unconfirmed notices lose their Add button.
        // Match CLI behavior (plugin-link-press.ts): check once for an already-standing admission, then stop rather than waiting blindly.
        if (listedUnconfirmed === false || (waitUntil !== undefined && waitUntil <= now)) {
          const samePc = await pcAnswers(serverId);
          if (!current()) return null;
          const session = samePc ? await accountService().session() : undefined;
          if (!current()) return null;
          if (samePc && session?.account === account) {
            const taken = await takeOnePress(account);
            if (!current()) return null;
            if (taken === "added") {
              listed();
              keepAddPcWaiting(null);
              return await wait.joinedAs(account, false);
            }
          }
          keepAddPcWaiting(null);
          return listedUnconfirmed === false
            ? { kind: "error", message: onePressRefusal(t, "refused") }
            : { kind: "expired", lapsed: true };
        }
        const from = allowSignInAgain && signInAgain !== undefined ? await accountService().session() : undefined;
        if (!current()) return null;
        const deadline = waitUntil !== undefined ? Math.min(now + WAITING_MS, waitUntil) : now + WAITING_MS;
        const remainingMs = deadline - now;
        const waitMinutes = remainingMs < 60_000 ? 0
          : deadline < now + WAITING_MS - 30_000 ? Math.round(remainingMs / 60_000)
          : undefined;
        const mark: AddPcWaiting = {
          name, until: deadline, serverId, account, listedAt: now,
          ...(waitMinutes === undefined ? {} : { waitMinutes }),
          ...(listedUnconfirmed !== undefined ? { listed: true as const } : {}),
          ...(listingId === undefined ? {} : { listingId }),
          token: new AddPcWaitToken(),
        };
        wait.begin(mark);
        if (from?.account === account) setAgain({ until: mark.until, step: "offered", from, mark, shared: readAddPcWaiting()?.token === mark.token });
        return { kind: "waiting", mark, resumed: false };
      }
      if (pressed === "sign-in-again" && allowSignInAgain && signInAgain !== undefined) {
        const from = await accountService().session();
        if (!current()) return null;
        keepAddPcWaiting(null);
        if (from !== undefined && from.account === account) {
          return { kind: "error", message: t("Sign in again to add it: your sign-in is more than ten minutes old."), again: { from, step: "offered", link: null } };
        }
      }
      if (!current()) return null;
      keepAddPcWaiting(null);
      return { kind: "error", message: onePressRefusal(t, pressed) };
    })();
    (as === null ? listing : within(ADDING_MS, listing)).then((next) => { over(); if (next !== null && current()) setState(next); }, (error: unknown) => {
      over();
      if (!current()) return;
      attempt.current++;
      console.warn("Ovis: this PC was not listed in the account", error instanceof Error ? error.name : error);
      // nothing was listed: the person names this PC, and the same listing goes on with that name
      if (error instanceof PcNameTaken) { setState({ kind: "name-taken", taken: error.taken, as }); return; }
      // another sign-in, or none, is stored than the one that just finished here: nothing was listed, and the button lists under that one
      if (as !== null && error instanceof AddPcWaitOver) { setState({ kind: "offer" }); return; }
      const relayOff = error instanceof ApiError && error.code === "relay_off";
      if (as !== null && relayOff) { setState({ kind: "relay-off", account: as, error: null }); return; }
      // the PC left the account (`ovis logout`) and gave no proof of its own here: only a sign-in on the PC lists it again
      const left = error instanceof AccountServiceError && error.code === "pc_left";
      // an old sign-in with no registered key to prove (docs/relay.md, "A PC with no screen"): a new sign-in lists it
      const stale = error instanceof AccountServiceError && error.code === "session_not_fresh";
      const shown: AddPcState = { kind: "error", message: left ? t("Sign in on this PC to add it again") : stale ? t("Sign in again to add it: your sign-in is more than ten minutes old.") : relayOff
        ? relayAbove ? t("Turn on remote access through the Ovis relay above first.") : t("Turn on remote access through the Ovis relay in Settings → PCs & devices first.")
        // its entry was already on the way to the directory when the screen gave up: it may be listed all the same
        : writing ? t("This PC may not have been listed in your account. Try again.") : t("This PC could not be listed in your account. Try again.") };
      setState(shown);
      // the same press goes on after this page's own sign-in again, offered here for the sign-in stored now
      if (stale && allowSignInAgain && signInAgain !== undefined) void accountService().session().then((from) => {
        if (from !== undefined) setState((now) => now === shown ? { ...shown, again: { from, step: "offered", link: null } } : now);
      }, warned("Ovis: the sign-in could not be read"));
    });
  };
  /**
   * A sign-in that just finished here through a button that said nothing of adding this PC: nothing is listed or
   * opened. It gets the offer, and with the relay off the one button that turns it on and lists, under `account`.
   */
  const offerAfterSignIn = (account: string): void => {
    const mine = ++attempt.current;
    const current = (): boolean => attempt.current === mine;
    const drop = (): void => { if (current()) attempt.current++; };
    dropped.current = drop;
    void within(ANSWER_MS, fetchRelay()).then((relay) => relay.phase === "off", (error: unknown) => {
      warned("Ovis: this PC's relay could not be read")(error);
      return false;
    }).then((off) => {
      if (dropped.current === drop) dropped.current = null;
      if (current()) setState(off ? { kind: "relay-off", account, error: null } : { kind: "offer" });
    });
  };
  const relayOff = state.kind === "relay-off";
  useEffect(() => {
    if (relayOn === undefined) return;
    if (relayOn) { setState((current) => current.kind === "relay-off" ? { kind: "offer" } : current); return; }
    // turned off again: the idle offer becomes the one press that turns it on and adds, under the sign-in stored now
    let live = true;
    accountService().session().then((session) => {
      if (live && session !== undefined) setState((current) => current.kind === "offer" ? { kind: "relay-off", account: session.account, error: null } : current);
    }, warned("Ovis: the sign-in could not be read"));
    return () => { live = false; };
  }, [relayOn, accountService]);
  const [closesGate, setClosesGate] = useState(false);
  useEffect(() => {
    if (!relayOff) return;
    let live = true;
    // a relay that may not start (serve-only) closes nothing: no note about turning it on
    Promise.all([fetchBridgeHealth(), fetchRelay()]).then(([{ security }, relay]) => { if (live) setClosesGate(relay.blocked === null && security !== undefined && security.pairing_gate === "open" && !security.token_configured); },
      warned("Ovis: this PC's access facts could not be read"));
    return () => { live = false; };
  }, [relayOff]);
  /**
   * The one press that turns the relay on and lists this PC, under the sign-in the button was offered to
   * (`account`): with another one stored, or none, nothing is started and the plain offer comes back. A relay
   * that may not start says why and nothing is listed; a start that does not answer within `ADDING_MS` gives
   * the button back. Turning the relay on closes a device gate still open, which would shut out a browser in
   * only because nothing is paired yet (auth via "open"). The PC refuses such a browser its account
   * (apps/host/routes/dispatch.ts, owner_only), so this button is never offered to one; should how this browser is in
   * have changed since, it pairs itself first, as the setup guide's relay button does (SetupGuide), and the relay
   * is not started when that, or reading how this browser is in, fails.
   */
  const startRelayAndAdd = (account: string): void => {
    const mine = ++attempt.current;
    const current = (): boolean => attempt.current === mine;
    // the screen shows no button meanwhile: a start that answers after its screen went lists nothing
    const drop = (): void => { if (current()) attempt.current++; };
    dropped.current = drop;
    const over = (): void => { if (dropped.current === drop) dropped.current = null; };
    setState({ kind: "adding" });
    within(ADDING_MS, (async (): Promise<void> => {
      const session = await accountService().session();
      if (!current()) return;
      if (session?.account !== account) { setState({ kind: "offer" }); return; }
      const { auth } = await fetchBridgeHealth();
      if (!current()) return;
      if (auth?.via === "open") await pairThisBrowser();
      if (!current()) return;
      const membership = await thisPcMembership();
      if (!current()) return;
      if (membership.account !== null) {
        const next = await wait.joinedAs(membership.account, membership.enrolling);
        if (current()) setState(next);
        return;
      }
      const status = await requestRelay("start");
      if (status.blocked === null && status.phase !== "off") announceRelayStatus(status);
      if (!current()) return;
      if (status.blocked !== null) { setState({ kind: "relay-off", account, error: statusText(t, status) }); return; }
      if (status.phase === "off") { setState({ kind: "relay-off", account, error: t("The relay could not be turned on. Try again.") }); return; }
      add(account);
    })()).then(over, (error: unknown) => {
      over();
      if (!current()) return;
      attempt.current++;
      console.warn("Ovis: the relay was not turned on", error instanceof Error ? error.name : error);
      setState({ kind: "relay-off", account, error: error instanceof UnconfirmedPairing
        ? t("Could not confirm this browser is paired. Check that cookies are enabled, then try again.")
        : t("The relay could not be turned on. Try again.") });
    });
  };
  /**
   * The wait's one sign-in again, with the provider of the sign-in it began under. It runs only while its wait does, in
   * this copy of the screen and in every other (a Stop waiting anywhere ends it, and its sign-in is then not stored).
   * Stored in that one's place, the fresh sign-in and no other presses again, for the PC that waited and only while
   * this address still answers for it.
   */
  const signInAgainNow = ({ until, from, mark, shared }: { until: number; from: AccountSession; mark: AddPcWaiting; shared: boolean }): void => {
    if (signInAgain === undefined) return;
    // another copy of this screen stopped the wait, or began another, before this press: no sign-in is started
    if (shared && readAddPcWaiting()?.token !== mark.token) { setAgain(null); return; }
    const controller = new AbortController();
    againRun.current = controller;
    const running = (): boolean => !controller.signal.aborted;
    // and one that does so while it runs ends it at once
    const off = onAddPcWaiting((kept) => { if (shared && kept?.token !== mark.token) controller.abort(); });
    const over = (next: Again | null): void => {
      off();
      if (againRun.current !== controller) return;
      againRun.current = null;
      setAgain(next);
    };
    setAgain({ until, step: "signing-in", link: null });
    signInAgain(from, { signal: controller.signal, wanted: running, blocked: (link) => { if (running()) setAgain({ until, step: "signing-in", link }); } }).then(async (session) => {
      if (session === null || !running()) { over(null); return; }
      setAgain({ until, step: "adding" });
      try {
        // asked first: this address may answer for another PC now, and nothing is pressed for that one
        const pressed = await within(ANSWER_MS, pcAnswers(mark.serverId)) && running()
          ? await addInOnePress(accountService(), mark.serverId, mark.account, running, opensAll(), session) : "refused";
        if (!running()) { over(null); return; }
        if (pressed === "await-device") { over({ until, step: "failed", message: onePressRefusal(t, "refused") }); return; }
        if (pressed !== "added") {
          over(null);
          keepAddPcWaiting(null);
          setState((current) => current.kind === "waiting" && current.mark.until === until ? { kind: "error", message: onePressRefusal(t, pressed) } : current);
          return;
        }
        over(null);
        listed();
        keepAddPcWaiting(null);
        const next = await wait.joinedAs(mark.account, false);
        setState((current) => current.kind === "waiting" && current.mark.until === until ? next : current);
      } catch (error) {
        warned("Ovis: this PC was not added in one press")(error);
        over(null);
      }
    }, (error: unknown) => {
      if (!running() || (error instanceof DOMException && error.name === "AbortError")) { over(null); return; }
      console.warn("Ovis: the sign-in did not finish", error instanceof SignInError ? error.code : error instanceof Error ? error.name : error);
      over({ until, step: "failed", message: t("The sign-in did not finish. Try again.") });
    });
  };
  /**
   * The sign-in again a refused listing offers: this page's own, stored in the place of `from` only for the same account;
   * then the same press as that sign-in (`add` with its account, which lists nothing once another account is stored).
   * Cancelled, failed or another account's, the offer stays.
   */
  const signInAgainToList = (from: AccountSession, message: string): void => {
    if (signInAgain === undefined) return;
    againRun.current?.abort();
    const controller = new AbortController();
    againRun.current = controller;
    const running = (): boolean => !controller.signal.aborted && againRun.current === controller;
    const offered = (shown: string): void => { if (againRun.current === controller) againRun.current = null; setState({ kind: "error", message: shown, again: { from, step: "offered", link: null } }); };
    setState({ kind: "error", message, again: { from, step: "signing-in", link: null } });
    signInAgain(from, { signal: controller.signal, wanted: running, blocked: (link) => {
      if (running()) setState((now) => now.kind === "error" && now.again !== undefined ? { ...now, again: { ...now.again, link } } : now);
    } }).then((session) => {
      if (!running()) return;
      if (session === null) { offered(message); return; }
      againRun.current = null;
      // as a sign-in that just finished here: under that account only, cancellable, and given up with the screen
      add(session.account, undefined, false);
    }, (error: unknown) => {
      if (!running()) return;
      if (error instanceof DOMException && error.name === "AbortError") { offered(message); return; }
      console.warn("Ovis: the sign-in did not finish", error instanceof SignInError ? error.code : error instanceof Error ? error.name : error);
      offered(t("The sign-in did not finish. Try again."));
    });
  };
  const cancelListingAgain = (from: AccountSession, message: string): void => {
    againRun.current?.abort();
    againRun.current = null;
    setState({ kind: "error", message, again: { from, step: "offered", link: null } });
  };
  const cancelAgain = (): void => {
    againRun.current?.abort();
    againRun.current = null;
    setAgain(null);
  };
  if (state.kind === "hidden") return null;
  const againShown = state.kind === "waiting" && again?.until === state.mark.until ? again : null;
  return (
    <div className="settings-item account-add-pc">
      {state.kind === "adding" ? (
        <p className="settings-description" role="status">{t("Signed in. Adding this PC to your account…")}</p>
      ) : state.kind === "name-taken" ? (
        <PcNameForm key={state.taken} taken={state.taken} onName={(name) => add(state.as, name)} onCancel={() => setState({ kind: "offer" })} />
      ) : state.kind === "relay-off" ? (
        <>
          {/* the one press turns the relay on too: the button says only what it is for, and where no sentence may stand
              (the relay tab) that turning the relay on closes the device gate is its tooltip */}
          {closesGate && gateNote && <p className="settings-condition">{t("Turning on the relay closes the device gate: a new browser then needs a pairing code or the access token.")}</p>}
          <button type="button" className="btn btn-primary account-add-pc-button min-h-[calc(var(--pointer-target)+var(--space-3))] w-full text-md" data-relay="off" title={closesGate && !gateNote ? t("Turning on the relay closes the device gate: a new browser then needs a pairing code or the access token.") : undefined} onClick={() => startRelayAndAdd(state.account)}>{t("Add this PC to my account")}</button>
          {state.error !== null && <p className="settings-condition" role="alert">{state.error}</p>}
        </>
      ) : state.kind === "waiting" ? (
        <>
          <p className="settings-description" role="status">{t("On another device of your account, choose Add on {name}.", { name: state.mark.name })}</p>
          {againShown !== null && againShown.step !== "failed" ? (
            <>
              {againShown.step === "offered" ? <p className="settings-description">{t("Sign in again now to add it right away.")}</p>
                : againShown.step === "signing-in" ? <p className="settings-description" role="status">{t("Finish signing in in your browser.")}</p>
                : <p className="settings-description" role="status">{t("Signed in. Adding this PC to your account…")}</p>}
              <div className="account-device-actions flex flex-wrap gap-2">
                {againShown.step === "offered" && <button type="button" className="btn btn-primary" onClick={() => signInAgainNow(againShown)}>{t("Sign in again")}</button>}
                {againShown.step === "signing-in" && <>
                  {againShown.link !== null && <ExternalLink kind="sign-in" className="btn btn-primary" href={againShown.link}>{t("Open the sign-in page")}</ExternalLink>}
                  <button type="button" className="btn" onClick={cancelAgain}>{t("Cancel")}</button>
                </>}
                <button type="button" className="btn" onClick={wait.stop}>{t("Stop waiting")}</button>
              </div>
            </>
          ) : <button type="button" className="btn" onClick={wait.stop}>{t("Stop waiting")}</button>}
          {againShown?.step === "failed" && <p className="settings-condition" role="alert">{againShown.message}</p>}
        </>
      ) : state.kind === "done" ? (
        state.enrolling
          ? <p className="settings-description" role="status">{t("Not finished yet: the device that added this PC is still setting it up. If it stopped, open this PC on that device and choose Try again.")}</p>
          : <p className="account-add-pc-done m-0 flex items-center justify-center gap-1 rounded-md bg-status-done-tint p-3 font-semibold text-status-done [&_svg]:size-4" role="status"><Check aria-hidden="true" />{t("Added")}</p>
      ) : state.kind === "declined" ? (
        <>
          <p className="settings-description" role="status">{t("Another device of your account declined adding this PC.")}</p>
          <button type="button" className="btn btn-primary account-add-pc-button min-h-[calc(var(--pointer-target)+var(--space-3))] w-full text-md" onClick={() => add()}>{t("Add this PC to my account")}</button>
        </>
      ) : state.kind === "expired" ? (
        <>
          <p className="settings-description" role="status">
            {state.lapsed ? t("This PC's add request expired. Start again to keep waiting.")
              : state.minutes === 1 ? t("This PC stopped waiting after 1 minute.")
              : state.minutes !== undefined ? t("This PC stopped waiting after {minutes} minutes.", { minutes: state.minutes })
              : t("This PC stopped waiting after 30 minutes.")}
          </p>
          <button type="button" className="btn btn-primary" onClick={() => add()}>{t("Keep waiting")}</button>
        </>
      ) : state.kind === "error" && state.again !== undefined ? (
        <>
          <p className="settings-condition" role="alert">{state.message}</p>
          {state.again.step === "signing-in" && <p className="settings-description" role="status">{t("Finish signing in in your browser.")}</p>}
          <div className="account-device-actions flex flex-wrap gap-2">
            {state.again.step === "offered" ? <button type="button" className="btn btn-primary" onClick={() => signInAgainToList(state.again!.from, state.message)}>{t("Sign in again")}</button> : <>
              {state.again.link !== null && <ExternalLink kind="sign-in" className="btn btn-primary" href={state.again.link}>{t("Open the sign-in page")}</ExternalLink>}
              <button type="button" className="btn" onClick={() => cancelListingAgain(state.again!.from, state.message)}>{t("Cancel")}</button>
            </>}
          </div>
        </>
      ) : (
        <>
          <button type="button" className="btn btn-primary account-add-pc-button min-h-[calc(var(--pointer-target)+var(--space-3))] w-full text-md" onClick={() => add()}>{t("Add this PC to my account")}</button>
          {state.kind === "error" && <p className="settings-condition" role="alert">{state.message}</p>}
        </>
      )}
    </div>
  );
}

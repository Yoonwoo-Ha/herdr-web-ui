/** The relay tab of Add a connection: the relay's switch, the sign-in, Add this PC, a move of this PC between accounts, and the account QR code. */
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { type AccountProvider, type AccountSession } from "../../../../packages/account/store.ts";
import { pcAccountStatus, type PcAccountStatus } from "../lib/account/join.ts";
import { cancelPcMove, MOVE_STATUS_MS, moveFromGoneAccount, moveThisPc, pcMoveStatus } from "../lib/account/movePc.ts";
import { apiFetch } from "../../../../next/bridge/lib/host.ts";
import { useT } from "../lib/i18n.ts";
import { failureText, type RelayState } from "../lib/useRelay.ts";
import type { AccountMoveAnswer, AccountMoveStatus } from "../../../../packages/protocol/protocol.ts";
import { PROVIDER_NAMES } from "../lib/account/providerNames.ts";
import { OtherAccountNotice, type OtherAccount } from "./OtherAccountNotice.tsx";
import type { SignedInHere } from "../lib/account/addPcWait.ts";
import { AddThisPc } from "./AddThisPc.tsx";
import { useSignInAgainHere } from "./useSignInAgainHere.ts";
import { statusText } from "./RelayPanel.tsx";
import { RelaySignIn } from "./RelaySignIn.tsx";
import { Toggle } from "./SettingsControls.tsx";
import { type SharedCode, RelayRoute } from "./ConnectPhoneParts.tsx";
import { AccountQr } from "./ConnectPhoneAccountQr.tsx";

const relayOn = (relay: RelayState): boolean => relay.status !== null && relay.status.blocked === null && relay.status.phase !== "off";

/** The sheet's own title, which holds the focus while the tab has no button to give it to. */
const sheetTitle = (view: HTMLElement): HTMLElement | null => {
  const dialog = view.closest('[role="dialog"]');
  return dialog?.querySelector<HTMLElement>("h2") ?? dialog?.querySelector<HTMLElement>(".modal-title") ?? null;
};

export interface RelayAccount {
  service: string;
  onOpen: () => void;
  /** `home`: the sign-in is to the account this PC is already in, with its relay on, so nothing is left to do here
   * (closedBySignIn); with the relay off the tab stays, with the relay's switch */
  onSignedIn: (home: boolean) => void;
  /** this PC's step-2 switch, as Settings reads it: only then does Add this PC try the one press */
  opensAll?: () => boolean;
}

/**
 * The move a PC whose account no longer exists makes by itself, into the account its own window is signed in to: the
 * rule and the move are moveFromGoneAccount's, which the window's own look runs too (useOwnWindowPrompts.ts). Null
 * where it moved nothing and the PC is not in `into`.
 */
async function moveByItself(into: string): Promise<AccountMoveAnswer | null> {
  // a signal of its own, never the dialog's: that look may have joined this very move, which a closed dialog must not end
  const answer = await moveFromGoneAccount(new AbortController().signal);
  if (answer !== null) return answer;
  // it did not apply: that look may have moved the PC meanwhile
  return (await pcAccountStatus(apiFetch)).account === into ? { state: "moved", account: into } : null;
}

/**
 * The Ovis relay, the owner's on a direct page. With an account, either state ends in AccountQr: the relay's QR code
 * behind a press for a PC in no account, and for a PC that is in one a QR code that opens this PC's page in the Ovis
 * app, which signs in to that account and joins it there (no code, key or token in it).
 */
export function RelayTab({ relay, closesGate, signedIn, accountId = null, provider = null, joinBySignIn, account, phone, active = true, onPairingHeld, onRevokedAll, machines = [], onConnectMachine, pcAddFromAccount, onAccountSetup, ownWindow = false, pairShared }: {
  pcAddFromAccount?: PcAccountStatus["pcAddFromAccount"]; onAccountSetup?: (() => void) | undefined;
  /** this PC's own window, signed in to the account this PC is in (ConnectPhoneDialog `ownWindow`): the top pairs from here too (AccountQr `pairHere`) */
  ownWindow?: boolean;
  /** the dialog's one six-digit code, which that top's Pair with a code shares */
  pairShared?: MutableRefObject<SharedCode>;
  relay: RelayState; closesGate: boolean; signedIn: boolean; joinBySignIn: boolean; account: RelayAccount | null; phone: boolean;
  accountId?: string | null;
  provider?: AccountProvider | null;
  active?: boolean;
  onPairingHeld?: ((held: boolean) => void) | undefined;
  onRevokedAll?: (() => void) | undefined;
  machines?: readonly Machine[]; onConnectMachine?: (machine: Machine) => void;
}) {
  const t = useT();
  // signed in to the PC's own account, the tab is the signed-in line and the phone's QR code (the account's PCs are in
  // the sidebar); signed in to another, the prompt opens the account. A window signed out of a PC in an account gets the sign-in alone (below), not this prompt beside it
  const accountAdd = pcAddFromAccount === true && onConnectMachine && !(signedIn && joinBySignIn) ? (
      <div className="connect-found flex flex-col gap-2" data-testid="pc-add-source-bound">
        <p className="settings-hint">{t("This PC is in an account. Add PCs from your account.")}</p>
        <button type="button" className="btn" onClick={() => { (onAccountSetup ?? account?.onOpen)?.(); }}>{t("Add from account")}</button>
      </div>
  ) : null;
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [signedInProvider, setSignedInProvider] = useState<AccountSession["provider"] | null>(null);
  const [pcAccount, setPcAccount] = useState<string | null | undefined>(undefined);
  // signed in to another account than the one this PC is in
  const elsewhere = signedIn && accountId !== null && typeof pcAccount === "string" && pcAccount !== accountId ? pcAccount : null;
  // what this PC last said of the account it is in: how its owner signed in to it, and whether it still exists
  const [pcSaid, setPcSaid] = useState<{ readonly account: string | null; readonly provider: AccountProvider | null; readonly gone: boolean } | null>(null);
  const onPcStatus = useCallback((status: PcAccountStatus) => { setPcSaid({ account: status.account, provider: status.provider ?? null, gone: status.accountGone === true }); }, []);
  const other = elsewhere !== null && pcSaid?.account === elsewhere ? pcSaid : null;
  const signInView = useRef<HTMLDivElement>(null);
  /** the sign-in that just finished on this tab, handed once to Add this PC below, which offers its one press at once */
  const signedInHere = useRef<SignedInHere | null>(null);
  const takeSignedInHere = useCallback((): SignedInHere | null => { const fresh = signedInHere.current; signedInHere.current = null; return fresh; }, []);
  // a sheet opened already signed in gets the same next step as one signed in just now: the relay's own button when it is off
  const mineNow = signedIn ? accountId : null;
  const takeSignedInNow = useCallback((): SignedInHere | null => takeSignedInHere() ?? (mineNow === null ? null : { account: mineNow, adds: false }), [takeSignedInHere, mineNow]);
  /** signed in, the tab has no sign-in of its own: Add this PC's one sign-in again is this page's own */
  const signInAgain = useSignInAgainHere();
  const moveEnabled = signInAgain !== undefined && account?.opensAll?.() === true;
  const [switchSignIn, setSwitchSignIn] = useState<string | null>(null);
  const [moveTo, setMoveTo] = useState<string | null>(null);
  /** Move this PC to this account was pressed for the move under way: it keeps its button and its Cancel, where one this PC makes or takes up by itself is only said */
  const [pressed, setPressed] = useState(false);
  const [moveAnswer, setMoveAnswer] = useState<AccountMoveAnswer | "failed" | null>(null);
  const moveRequest = useRef<AbortController | null>(null);
  /** the destination of a move the PC answered pending: it finishes that by itself, and this tab reads until it has */
  const [settling, setSettling] = useState<string | null>(null);
  const [settleReads, setSettleReads] = useState(0);
  const acceptMove = useCallback((answer: AccountMoveAnswer, into?: string) => {
    setMoveAnswer(answer);
    setSettling(answer.state === "pending" && into !== undefined ? into : null);
    if (answer.state === "moved") setPcAccount(answer.account);
  }, []);
  useEffect(() => {
    if (settling === null) return;
    const read = new AbortController();
    const timer = setTimeout(() => {
      void pcMoveStatus(read.signal).then(({ into, aborted }) => {
        if (read.signal.aborted) return;
        if (into === settling) setSettleReads((reads) => reads + 1);
        else if (into === null && aborted?.account === settling) acceptMove(aborted);
        else if (into !== null) setSettling(null);
        // the journal went with no notice of giving up: moved only if the PC is in the destination now
        else return pcAccountStatus(apiFetch).then(({ account: now }) => {
          if (read.signal.aborted) return;
          if (now === settling) acceptMove({ state: "moved", account: settling });
          else { setSettling(null); setMoveAnswer(null); setPcAccount(now); }
        });
      }).catch(() => { if (!read.signal.aborted) setSettleReads((reads) => reads + 1); });
    }, MOVE_STATUS_MS);
    return () => { read.abort(); clearTimeout(timer); };
  }, [settling, settleReads, acceptMove]);
  /** One move at a time into `into`, and its answer taken: a pressed one (`byPress`), one this PC began, or the one it makes by itself (null: that moved nothing). */
  const runMove = useCallback((into: string, byPress: boolean, move: (signal: AbortSignal) => Promise<AccountMoveAnswer | null>) => {
    if (moveRequest.current !== null) return;
    const run = new AbortController();
    moveRequest.current = run;
    setMoveTo(into);
    setPressed(byPress);
    setMoveAnswer(null);
    void move(run.signal).then((answer) => {
      if (run.signal.aborted) return;
      // the move this PC makes by itself did not apply, and the PC is still where it was: Move this PC is there to press
      if (answer === null) setMoveAnswer("failed");
      else acceptMove(answer, into);
    }, (error: unknown) => {
      if (run.signal.aborted) return;
      console.warn("Ovis: the PC move could not finish", error instanceof Error ? error.name : error);
      setMoveAnswer("failed");
    }).finally(() => {
      if (moveRequest.current === run) { moveRequest.current = null; setMoveTo(null); }
    });
  }, [acceptMove]);
  const startMove = useCallback((into: string, resuming: boolean) => runMove(into, !resuming, (signal) => moveThisPc(into, signal, resuming)), [runMove]);
  // out of an account that no longer exists this PC moves by itself, into the account its own window is signed in to
  // (moveByItself): `from>into` of the one this tab is to follow
  const goneMove = moveEnabled && other?.gone === true && accountId !== null ? `${other.account}>${accountId}` : null;
  /** the `goneMove` this tab has read the PC's journal for: from then on only a move under way keeps the moving line up */
  const [goneLooked, setGoneLooked] = useState<string | null>(null);
  /** What this PC says of a move as the tab comes up (null: it could not say): one under way is taken up, one given up is told. */
  const moveRead = useEffectEvent((status: AccountMoveStatus | null) => {
    // the move it makes by itself is asked for here once, so this tab sees it end
    const asks = goneMove !== null && goneMove !== goneLooked;
    setGoneLooked(goneMove);
    if (moveRequest.current !== null) return;
    // the PC could not say how a move stands: none is asked for unseen, and Move this PC is there to press
    if (status === null) { if (asks) setMoveAnswer("failed"); return; }
    if (status.into !== null) startMove(status.into, true);
    // none again after one into this account was given up (moveFromGoneAccount's own rule): its notice stands instead
    else if (asks && accountId !== null && status.aborted?.account !== accountId) runMove(accountId, false, () => moveByItself(accountId));
    else if (status.aborted !== undefined) acceptMove(status.aborted);
  });
  useEffect(() => {
    if (!active || !moveEnabled || pcAccount === undefined) return;
    const read = new AbortController();
    void pcMoveStatus(read.signal).then((status) => { if (!read.signal.aborted) moveRead(status); }, (error: unknown) => {
      if (read.signal.aborted) return;
      console.warn("Ovis: the pending PC move could not be read", error instanceof Error ? error.name : error);
      moveRead(null);
    });
    return () => read.abort();
  }, [active, moveEnabled, pcAccount, accountId, goneMove]);
  useEffect(() => () => { moveRequest.current?.abort(); moveRequest.current = null; }, []);
  const stopMove = (into: string) => {
    moveRequest.current?.abort();
    const cancelling = new AbortController();
    moveRequest.current = cancelling;
    setMoveTo(into);
    void cancelPcMove(into).then((answer) => acceptMove(answer, into), () => setMoveAnswer("failed")).finally(() => {
      if (moveRequest.current === cancelling) { moveRequest.current = null; setMoveTo(null); }
    });
  };
  useLayoutEffect(() => {
    const view = signInView.current;
    if (!signedIn || signedInProvider === null || view === null || view.closest("[hidden]") !== null) return;
    // the add button comes a moment after the sign-in (it reads the PC first): until then the sheet's own title holds the focus
    (view.querySelector<HTMLElement>("button:not(:disabled), a[href]") ?? sheetTitle(view))?.focus();
  }, [signedIn, signedInProvider, joinBySignIn]);
  const signInStatus = <p key="sign-in-status" className="visually-hidden" role="status" aria-live="polite">{signedInProvider === null ? null : t("Signed in with {provider}", { provider: PROVIDER_NAMES[signedInProvider] })}</p>;
  const on = relayOn(relay);
  useEffect(() => { if (on) setSwitchError(null); }, [on]);
  const switchable = relay.status?.blocked === null;
  const startError = relay.status !== null && relay.status.blocked === null && relay.status.phase === "off" ? relay.status.error : null;
  const switchRelay = async (next: boolean) => {
    setSwitchError(null);
    try { await relay.request(next ? "start" : "stop"); } catch (reason) { setSwitchError(failureText(reason)); }
  };
  const connecting = on && relay.status?.phase !== "online";
  const relaySwitch = switchable && (
    <div className="connect-relay-switch flex items-center justify-between gap-3" aria-busy={connecting || undefined} title={closesGate && !on ? t("Turning on the relay closes the device gate: a new browser then needs a pairing code or the access token.") : undefined}>
      <span className="settings-label">{t("Let this PC be reached from anywhere")}{connecting && <span className="connect-relay-state" role="status"> · {statusText(t, relay.status!)}</span>}</span>
      <Toggle label={t("Ovis relay")} checked={on} onChange={(next) => { if (!relay.pending) void switchRelay(next); }} />
    </div>
  );
  const switchFailure = switchError !== null && <p className="settings-hint relay-error" role="alert">{switchError}</p>;
  if (pcAddFromAccount === "unavailable") return (
    <>
      <p className="settings-hint" role="status">{t("Can't add a PC right now. Try again in a moment.")}</p>
      {relaySwitch}
      {switchFailure}
    </>
  );
  if (account === null) return (
    <>
      {accountAdd}
      {relaySwitch}
      {switchFailure}
      <RelayRoute relay={relay} readOnly={false} phone={phone} compact />
    </>
  );
  const startFailure = switchError === null && startError !== null && <p className="settings-hint relay-error" role="alert">{t("The relay did not start: {message}", { message: startError })}</p>;
  const pcIn = pcAccount !== undefined ? pcAccount : joinBySignIn ? (signedIn ? accountId : null) : null;
  // A sign-in to another account is no sign-in to this PC. Moving it is an explicit action at its own window.
  const inThisAccount = signedIn && !(accountId !== null && pcIn !== null && accountId !== pcIn);
  const mine = signedIn ? accountId : null;
  const bare = inThisAccount && pcIn !== null && relay.status?.phase === "online";
  const qr = (ownSwitch: boolean) => (
    <AccountQr relay={relay} phone={phone} active={active} signedIn={signedIn} accountId={mine} provider={provider} serverId={machines.find((machine) => machine.kind === "local")?.server_id ?? null}
      pcAccount={pcIn} onPcAccount={setPcAccount} onPcStatus={onPcStatus} onPairingHeld={onPairingHeld} onRevokedAll={onRevokedAll}
      first={bare} pairHere={ownWindow} {...(pairShared === undefined ? {} : { pairShared })} relayControls={ownSwitch ? <>{relaySwitch}{switchFailure}{startFailure}</> : null} />
  );
  // the moving line stands until this tab has read the journal for that move, and then while a move no press began is under way
  const moving = goneMove !== null && (goneLooked !== goneMove || (!pressed && (moveTo !== null || settling !== null)));
  const pendingMove = moveAnswer !== null && moveAnswer !== "failed" && moveAnswer.state === "pending";
  const otherAccount: OtherAccount | null = elsewhere === null || accountId === null ? null
    : moving ? { kind: "moving" }
    : moveEnabled && switchSignIn !== accountId ? { kind: "choose", busy: moveTo !== null, cancellable: moveTo !== null || pendingMove, failed: moveAnswer === "failed" || moveAnswer?.state === "sign_in" }
    : other !== null ? { kind: "sign-in", provider: other.provider }
    : null;
  const abortedMove = moveAnswer !== null && moveAnswer !== "failed" && moveAnswer.state === "aborted" ? moveAnswer : null;
  const abandonedListing = !moveEnabled || abortedMove === null ? null : (
    <p className="settings-hint" role="status">{t("This PC is still listed in {account}; remove it there if you don't want it.", {
      account: abortedMove.account === accountId && provider !== null ? PROVIDER_NAMES[provider] : abortedMove.account,
    })}</p>
  );
  // Signed out or choosing the PC's current account, keep the existing sign-in path.
  if (!inThisAccount) return (
    <>
      <div ref={signInView} className="connect-signin flex flex-col gap-2" data-testid="connect-signin">
        {signInStatus}
        {otherAccount !== null && accountId !== null && (
          <OtherAccountNotice state={otherAccount} onMove={() => startMove(accountId, false)} onCancel={() => stopMove(accountId)} onSignIn={() => setSwitchSignIn(accountId)} />
        )}
        {(otherAccount === null || otherAccount.kind === "sign-in") && (
          <RelaySignIn key={accountId ?? ""} service={account.service} onSignedIn={(session) => {
            // the focused link or button goes with the next draw. Left to fall to the page, its focus is taken by the
            // dialog (Base UI's restoreFocus), and again a frame later: over the one the effect above gave by then
            const view = signInView.current;
            if (view !== null && view.contains(document.activeElement)) sheetTitle(view)?.focus();
            signedInHere.current = { account: session.account, adds: false };
            setSignedInProvider(session.provider);
            account.onSignedIn(on && pcIn !== null && session.account === pcIn);
          }} />
        )}
        {abandonedListing}
      </div>
      {qr(false)}
    </>
  );
  return (
    <>
      <div ref={signInView} className={bare ? "connect-signin contents" : "connect-signin flex flex-col gap-2"} data-testid="connect-signin" data-bare={bare || undefined}>
        {signInStatus}
        {accountAdd}
        {pcIn !== null ? (
          !bare && <>{relaySwitch}{switchFailure}{startFailure}</>
        ) : (
          <>
            {/* one button: with the relay off, it turns the relay on as it adds the PC */}
            {startFailure}
            <AddThisPc relayOn={on} gateNote={false} signedInHere={takeSignedInNow} signInAgain={signInAgain} {...(account.opensAll === undefined ? {} : { opensAll: account.opensAll })} />
          </>
        )}
      </div>
      {qr(false)}
    </>
  );
}

import "./RelayShell.css";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { ACCOUNT_PCS_CHANGED_EVENT, type MyPc } from "../lib/account/myPcs.ts";
import type { AccountProvider } from "../../../../packages/account/store.ts";
import { useT } from "../lib/i18n.ts";
import { hasNativePlugin } from "../lib/nativeApp.ts";
import { serverIdOfPath } from "../lib/shellMode.ts";
import type { PcStatus } from "../lib/relay/pcStatus.ts";
import type { AccountView, RelayShellState } from "../lib/relay/shellState.ts";
import { useSheetHistory } from "../lib/sheetHistory.ts";
import { observedVersionOf } from "../lib/relay/device.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { checkNetwork, useOffline } from "../lib/useOffline.ts";
import { AccountSignIn } from "./AccountPcs.tsx";
import { AddPcSheet } from "./AddPcSheet.tsx";
import { AccountlessRelayPanel, AccountRelayPanel, AddPcTabs, type CodeWays, type ConnectWay, MyPcs, OfflineLine, savedWayTag, SHELL, SignedOutRelayPanel, usePhoneSaved } from "./ConnectStart.tsx";
import { removedPairingPcs, useRemovals } from "../lib/relay/removedPcs.ts";
import { NoPcOnline } from "./NoPcOnline.tsx";
import { ADD_PC_FROM_KEY } from "./MachineSidebar.tsx";
import { canScanQr, OpenState, OtherWayButton, useAddressOpen, useConnectScreen } from "./RelayAddPc.tsx";
import { INSTALLER_COMMAND, PcApprovalWait, type PlainReason, PLUGIN_COMMANDS, RelayShellCardContent, TypedDigits, PairQrDialog } from "./RelayShellScreens.tsx";
import { RelayStepFrame, type RelayStepBack } from "./RelayStepFrame.tsx";
import { SheepMascot } from "./SheepMascot.tsx";
import { UnconfirmedPcNotices } from "./UnconfirmedPcNotices.tsx";

export { INSTALLER_COMMAND, PLUGIN_COMMANDS, TypedDigits };

/** wide enough for My PCs and Add a PC side by side (a desktop browser): narrower, Add a PC opens from My PCs */
const WIDE_QUERY = "(min-width: 1024px)";

export interface RelayShellProps {
  state: RelayShellState;
  pcStatus?: ReadonlyMap<string, PcStatus>;
  onCheckPcs?: () => void;
  onCheckPc?: (serverId: string, reopen?: boolean) => void;
  /** the front page's Check again when no PC answered a launch (`noneOnline`): opens the first saved PC that answers */
  onFindPc?: () => void;
  onRefreshAccount?: () => void | Promise<void>;
  /** Admission succeeded; only this action hands the scoped page to the PC app. */
  onOpenPc?: () => void;
  /** forgets one of this phone's pairings from My PCs (ConnectStart MyPcs) */
  onForgetSaved?: (serverId: string) => void;
  scoped: boolean; iosTab: boolean;
  /** this browser held a pairing or a sign-in here and holds neither now (keptStorage.ts): Connect a PC says its storage was cleared */
  wiped?: boolean;
  onPair: () => void; onRetry: () => void; onCancel: () => void; onBack: () => void; onForget: () => void;
  onUpdate: () => void;
  /** pairing without a code: the digits on this screen are the ones the PC shows (`typed`: typed from the PC's screen) */
  onMatch: (typed?: string) => void;
  onSignIn?: (provider: AccountProvider) => void;
  onSignInAgain?: (provider: AccountProvider) => void;
  sheetJoin?: { mode: "new" | "join"; server_id: string } | null;
  /** that sheet's typed comparison, for a PC that shows no number: the same request goes on as a join, with this device's digits */
  /** that join is the one a sign-in's launch asked by itself (#16): it waits on one plain screen, not the sheet */
  launchJoin?: boolean;
  /** Check again over My PCs when none of the account's PCs is on (`waitPc`): the sign-in's launch once more */
  onWaitAgain?: () => void;
  signedIn?: boolean;
  /** Ask again after this device was removed from its PC: the front page's launch asks the account's PCs again */
  onAskAgain?: () => void;
  accountProviders?: readonly AccountProvider[];
  onCodeStart: () => void; onCodeSubmit: (code: string) => void; onCodeMatch: () => void;
  /** the front page was opened on Add PC (`/#add`: a PC page's Add PC or More → Connect a PC), whatever the account's state */
  addEntry?: boolean;
}

export function RelayShell(props: RelayShellProps) {
  const { state, pcStatus, onRefreshAccount, scoped, onPair, onRetry, onCancel, onBack, onMatch, onCodeStart, onCodeSubmit, onCodeMatch, onOpenPc, onSignIn, sheetJoin = null, accountProviders } = props;
  const t = useT();
  const [cachedAccount, setCachedAccount] = useState<AccountView | null>(null);
  // a notice on this page confirmed or removed one of the account's PCs: My PCs reads them again at once
  const latestRefresh = useRef(onRefreshAccount);
  latestRefresh.current = onRefreshAccount;
  useEffect(() => {
    const changed = (): void => { void latestRefresh.current?.(); };
    window.addEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
    return () => window.removeEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
  }, []);
  const rawAccount: AccountView | null = (state.kind === "list" || state.kind === "empty") && onSignIn ? state.account ?? null : null;
  if (rawAccount !== null && rawAccount !== cachedAccount) setCachedAccount(rawAccount);
  const account: AccountView | null = rawAccount ?? (addingPcOpen(state) && onSignIn ? cachedAccount : null);
  const front = state.kind === "list" || state.kind === "empty";
  const signedOut = account?.kind === "signed-out" || account?.kind === "signing-in";
  const [addingPc, setAddingPc] = useState(false);
  const [addOpen, setAddOpen] = useState(props.addEntry === true);
  // the PC page whose More opened My PCs, read once as it opens: a mark left by an earlier one never sends Back elsewhere
  const [addFrom] = useState(() => props.addEntry === true ? takeAddFrom() : null);
  // Add PC opened over My PCs (its Add PC, or the plain screen's Other ways to connect): its Back comes back to the list.
  // A PC page's Add PC (`/#add`) opens it at once, and its Back goes back to that PC: the sidebar there lists every PC
  const [addView, setAddView] = useState(props.addEntry === true);
  // a sign-out found while the pairing dialog is open closes it: a later sign-in opens no stale dialog
  if (addingPc && signedOut && front) setAddingPc(false);
  // Add a PC's tab, kept here so leaving the relay tab can end a code it looks up
  const [addTab, setAddTab] = useState<ConnectWay>("relay");
  // a sign-in made on Add PC lands on My PCs, where the account's PCs now are, and Add a PC on its relay tab; Add PC opened
  // from a PC's page stays (that PC's sidebar lists the account's PCs), its Back going back there
  const [accountKind, setAccountKind] = useState(account?.kind);
  if (account?.kind !== accountKind) {
    setAccountKind(account?.kind);
    if (account?.kind === "signed-in" && (accountKind === "signed-out" || accountKind === "signing-in")) { if (!addOpen) setAddView(false); setAddTab("relay"); }
  }
  // My PCs opened by a PC's More (`/#add`) gives way to a screen of its own (a pairing, a failure); a code typed from its
  // Add PC comes back to it
  if (addOpen && !front && !addingPcOpen(state)) setAddOpen(false);
  const name = state.kind === "confirm" || state.kind === "code-compare" ? state.offer.name ?? null
    : state.kind === "list" || state.kind === "empty" || state.kind === "code-entry" || state.kind === "code-looking" ? null : state.name;
  const pc = name ?? t("this PC");
  const stateName = state.kind === "failed" ? state.failure : state.kind === "outdated" ? "pc-outdated" : state.kind === "forged" ? "identity-changed" : state.kind;
  // a code typed in the relay tab's own field is looked up there: the front page stays, its field holding what was typed,
  // through the lookup and a failure to correct, until the code finds its PC (the comparison) or is cancelled
  const [inlineCode, setInlineCode] = useState<"active" | "cancelled" | null>(null);
  const codeLooking = state.kind === "code-entry" || state.kind === "code-looking";
  // it ends once the state leaves the code's own (the comparison went on to a pairing, or Cancel came back)
  const [lastKind, setLastKind] = useState(state.kind);
  if (state.kind !== lastKind) {
    setLastKind(state.kind);
    if (inlineCode !== null && codeKind(lastKind) && !codeKind(state.kind)) setInlineCode(null);
  }
  const lookingHere = inlineCode === "active" && codeLooking;
  const [lastFront, setLastFront] = useState<RelayShellState | null>(front ? state : null);
  if (front && state !== lastFront) setLastFront(state);
  const frontState = front ? state : inlineCode !== null && codeLooking ? lastFront : null;
  const frontLike = frontState !== null;
  const devices = frontState?.kind === "list" ? frontState.devices : [];
  // this screen owns the one PC the phone app is asked to open: it outlives a pane, a tab or a resize, not the screen
  useConnectScreen();
  const scan = useAddressOpen("plain");
  const phone = usePhoneSaved(hasNativePlugin(SHELL));
  // the plain wait's QR way in: the phone app's scanner, else a code typed in (#16)
  const qrOrCode = (code: () => void) => (): void => { if (canScanQr()) scan.startScan(code); else code(); };
  // no PC on (#16): a launch that asked every saved PC heard none (Check again asks them again), or, signed in with
  // nothing saved here, none of the account's PCs is on (Check again is the sign-in's launch once more); the rows say Off
  const checkAgain = frontState === null || (frontState.kind !== "list" && frontState.kind !== "empty") ? undefined
    : frontState.noneOnline === true ? props.onFindPc : frontState.kind === "empty" && frontState.waitPc === true ? props.onWaitAgain : undefined;
  // no network on this device: My PCs says that alone, rather than that no PC or the account service answered, and
  // reads everything again once the network is back (or on its Try again): the account, the app's PCs and their checks
  const offline = useOffline();
  const readAgain = useRef<() => void>(() => {});
  readAgain.current = () => { void onRefreshAccount?.(); phone.reread(); props.onCheckPcs?.(); };
  const wasOffline = useRef(offline);
  const noneOnline = offline ? <OfflineLine onRetry={() => { readAgain.current(); void checkNetwork({ fresh: true }); }} /> : checkAgain ? <NoPcOnline onCheck={checkAgain} /> : null;
  // a pairing's sign-in reads on the plain page, with nothing around it; its other steps are on the step frame
  const plain = state.kind === "failed" && state.failure === "sign-in-first" && onSignIn !== undefined;

  const savedPcs = devices.map((device) => ({ server_id: device.server_id, name: device.name, outdated: observedVersionOf(device)?.outdated === true }));

  // the front page: My PCs once anything opens here (signed in, a PC saved on this phone, or asked for by a PC's More),
  // otherwise Add a PC itself, as Connect a PC. What is saved decides only the app's own front page: a PC's page (scoped)
  // keeps that PC's sign-in, and its Back. Until the phone app says what it saved, a front page that waits on that draws
  // neither, so it does not flash the other (usePhoneSaved waits only so long)
  const removals = useRemovals();
  const inventory = !scoped && (devices.length > 0 || phone.pcs.length > 0 || phone.current !== null || removedPairingPcs(removals, () => false).length > 0);
  const listed = addOpen || account?.kind === "signed-in" || inventory;
  const undecided = !listed && !scoped && !phone.read;
  // a wide screen (a desktop browser) keeps Add a PC open beside My PCs; a narrower one opens it from Add PC
  const wide = useMediaQuery(WIDE_QUERY);
  const desk = wide && listed;
  const myPcsShown = listed && (desk || !addView);
  const showingPcs = frontLike && myPcsShown;
  const { onCheckPcs } = props;
  useEffect(() => {
    if (wasOffline.current && !offline) readAgain.current();
    else if (!offline && showingPcs) onCheckPcs?.();
    wasOffline.current = offline;
  }, [offline, showingPcs, onCheckPcs]);
  // the code typed in the relay tab's own field has one owner, this screen: folding its field, its Cancel, the
  // comparison's Cancel, Add PC's Back, another tab or a sign-in each end it, and what its lookup answers later opens nothing
  const endCode = (): void => { if (inlineCode === "active") { setInlineCode("cancelled"); onCancel(); } };
  // Add a PC over My PCs has an entry of its own in the history: Back (the phone's, the browser's or its own) comes back to
  // the list, and the focus goes back to Add PC. Beside My PCs on a wide screen it is no step of its own; and a pairing
  // dialog open when the window narrows again stays the top of the history: Add PC's entry waits until it closes. The
  // focus moves only when the person opens or leaves it (`addFocus`, `listFocus`), never when a resize shows it again
  const [addFocus, setAddFocus] = useState(0);
  const [listFocus, setListFocus] = useState(0);
  const closeAdd = (): void => {
    endCode();
    setAddView(false);
    setListFocus((count) => count + 1);
    if (addOpen) { setAddOpen(false); leaveAddEntry(addFrom); return; }
  };
  const addOver = listed && !desk && addView;
  // opened by its address (`/#add`), that entry is its step: Back leaves it for the PC page it came from
  const addStep = addOver && !addOpen;
  const [addHeld, setAddHeld] = useState(false);
  if (addStep && !addHeld && !addingPc) setAddHeld(true);
  if (!addStep && addHeld) setAddHeld(false);
  useSheetHistory(addHeld, closeAdd);
  const signIn = signedOut && onSignIn ? (
    <AccountSignIn onSignIn={(provider) => { endCode(); onSignIn(provider); }} error={account.kind === "signed-out" ? account.error : null} notice={account.kind === "signed-out" ? (account.notice ?? null) : null}
      busy={account.kind === "signing-in"} busyProvider={account.kind === "signing-in" ? (account.provider ?? null) : null} failedProvider={account.kind === "signed-out" ? (account.provider ?? null) : null}
      {...(accountProviders ? { providers: accountProviders } : {})} />
  ) : null;
  // signed in, a PC a code found is compared in the pairing dialog over the page; otherwise on a screen of its own, whose
  // Cancel comes back. A scanner that could not run opens the code screen (or the dialog) at once
  const dialog = account?.kind === "signed-in";
  if (dialog && inlineCode === "active" && state.kind === "code-compare" && !addingPc) setAddingPc(true);
  const code: CodeWays = {
    closed: listFocus,
    start: () => { setInlineCode(null); if (dialog) setAddingPc(true); onCodeStart(); },
    submit: (typed) => { setInlineCode("active"); onCodeStart(); onCodeSubmit(typed); },
    cancel: endCode,
    state: { active: lookingHere, looking: lookingHere && state.kind === "code-looking", failure: lookingHere && state.kind === "code-entry" ? state.failure : null },
  };
  const relayPanel = account?.kind === "signed-in" ? <AccountRelayPanel code={code} />
    : account !== null ? <SignedOutRelayPanel signIn={signIn} signingIn={account.kind === "signing-in"} code={code} />
    : <AccountlessRelayPanel code={code} />;
  const chooseTab = (way: ConnectWay): void => { if (way !== "relay") endCode(); setAddTab(way); };
  // a sign-in that ended, said by the relay tab's sign-in: over My PCs on a phone, and on Add a PC's other tabs
  const signInEnded = account?.kind === "signed-out" ? account.error ?? account.notice ?? null : null;
  const endedLine = signInEnded !== null && account?.kind === "signed-out"
    ? <p className={account.error !== null ? "account-error" : "account-fineprint account-notice mt-4 mb-0 text-xs leading-[var(--lh-base)] text-balance wrap-anywhere text-text-dim [&_a]:text-inherit [&_a]:underline [&_a]:underline-offset-[0.15em]"} role={account.error !== null ? "alert" : "status"}>{signInEnded}</p> : null;
  // My PCs and Add a PC under one parent that stays across the 1024 px line: the layout and what shows change in place, so
  // the chosen tab, what is typed, the focus, the list's search and an open under way survive a rotation or a resize
  const frontView = (top: ReactNode, accountMenu = false): ReactNode => (
    <div className={desk ? "connect-panes connect-desk flex min-h-0 flex-1 flex-col min-[1024px]:grid min-[1024px]:grid-cols-[minmax(0,1fr)_var(--relay-signin-w)] min-[1024px]:grid-rows-[minmax(0,1fr)] min-[1024px]:items-start min-[1024px]:gap-8" : "connect-panes flex min-h-0 flex-1 flex-col"}>
      {listed && (
        <MyPcs key="list" hidden={addOver} devices={savedPcs} accountPcs={account?.kind === "signed-in" ? account.pcs : null} knownPcs={account?.kind === "signed-in" ? account.known : undefined} accountUnread={account?.kind === "signed-in" && account.error !== null} checked={pcStatus} phone={phone} onForget={props.onForgetSaved} wide={desk} focusAdd={listFocus}
          onCheckPc={props.onCheckPc} inUse={addOpen && addFrom !== null ? serverIdOfPath(addFrom) : null} onBack={addOpen ? () => { setAddOpen(false); leaveAddEntry(addFrom); } : undefined}
          onAdd={desk ? undefined : () => { setAddView(true); setAddFocus((count) => count + 1); }} accountMenu={accountMenu} top={top}
          empty={account?.kind === "signed-in" && account.pcs !== null ? <p className="relay-shell-copy m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty">{t("Sign in with the same account on the PC where Ovis runs")}</p> : undefined} />
      )}
      <AddPcTabs key="add" title={listed ? t("Add PC") : t("Connect a PC")} relay={relayPanel} way={addTab} onWay={chooseTab} away={endedLine}
        notice={props.wiped === true && !listed ? <p className="relay-shell-wiped m-0 mb-5 text-center text-sm leading-[var(--lh-base)] text-text-dim" role="status">{t("This browser no longer has your Ovis sign-in or pairings: browsers sometimes clear a site's data. Your PCs and their sessions are untouched, so sign in or pair again.")}</p> : undefined}
        layout={!listed ? "front" : desk ? "side" : "page"} hidden={listed && !desk && !addView}
        focus={addFocus} onBack={addOver ? closeAdd : !listed && account === null && scoped ? onBack : undefined} />
    </div>
  );
  // the sign-in's progress, told to a screen reader as the page that holds it changes
  const announcedSignIn = useAnnouncedText(front && account?.kind === "signing-in" ? t("Signing in…") : null);
  const screenBase = "relay-shell-screen grid min-h-[var(--app-height,100dvh)] bg-bg pt-[calc(var(--space-6)+env(safe-area-inset-top,0px))] pr-[calc(var(--space-4)+env(safe-area-inset-right,0px))] pb-[calc(var(--space-6)+env(safe-area-inset-bottom,0px))] pl-[calc(var(--space-4)+env(safe-area-inset-left,0px))]";
  const frontClass = (shownList: boolean): string => !shownList
    ? `${screenBase} relay-add-screen items-start justify-items-center`
    : desk
      ? `${screenBase} relay-add-screen my-pcs-screen connect-desk-screen items-stretch justify-items-center pb-0 min-[1024px]:h-[var(--app-height,100dvh)] min-[1024px]:overflow-hidden min-[1024px]:pb-[calc(var(--space-6)+env(safe-area-inset-bottom,0px))]`
      : `${screenBase} relay-add-screen my-pcs-screen items-stretch justify-items-center pb-0`;
  const frontShellClass = `relay-shell account-centered relay-shell-signin flex min-w-0 flex-col items-stretch rounded-none border-0 bg-transparent p-0 text-center [&>.sheep-mascot]:mb-4 [&>.sheep-mascot]:self-center [&_.relay-shell-mark]:mx-auto ${desk ? "w-[min(100%,var(--relay-signin-w))] min-[1024px]:min-h-0 min-[1024px]:w-[min(100%,var(--content-w))]" : "w-[min(100%,var(--relay-signin-w))]"}`;

  // signed in, the front page is My PCs, the account's notices and menu on it (#16: with no PC on, or none in the account
  // yet, the same page, the rows saying Off or the list saying to sign in on a PC); a code typed from Add PC's relay tab
  // goes on in the pairing dialog over it
  if (account?.kind === "signed-in") {
    const directoryError = account.error !== null && !offline && (
      <p className="account-error relay-add-directory-error" role="alert">{account.error}{onRefreshAccount && <> <button type="button" className="account-link mt-2 inline-flex h-auto min-h-[var(--touch-target)] w-full min-w-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent px-3 py-2 text-center font-[inherit] text-sm leading-[var(--lh-tight)] font-medium whitespace-normal wrap-anywhere tabular-nums text-text-dim underline underline-offset-[0.15em] hover:enabled:text-text-strong disabled:cursor-default disabled:opacity-55 forced-colors:border" onClick={() => { void onRefreshAccount(); }}>{t("Try again")}</button></>}</p>
    );
    return (
      <main className={frontClass(myPcsShown)} data-relay-state={stateName} data-account-state={account.kind}>
        {/* one wrapper whether the dialog is open or not: swapping it in would remount the page, losing the control that opened it before its focus trap records it */}
        <div className={frontShellClass} inert={addingPc || undefined}>
          {frontView(<>{noneOnline}<UnconfirmedPcNotices onSignInAgain={props.onSignInAgain ?? onSignIn} />{directoryError}</>, true)}
          {!myPcsShown && directoryError}
        </div>
        {addingPc && (
          <PairQrDialog state={state} onCodeStart={onCodeStart} onCodeSubmit={onCodeSubmit} onCodeMatch={onCodeMatch} onCancel={onCancel} onClose={() => {
            setAddingPc(false);
            setInlineCode(null);
            queueMicrotask(() => { if (document.activeElement === null || document.activeElement === document.body) [...document.querySelectorAll<HTMLElement>('[data-action="add-pc"], [data-action="add-code"], [data-action="scan-qr"]')].find((el) => el.getClientRects().length > 0)?.focus({ preventScroll: true }); });
          }} />
        )}
      </main>
    );
  }

  // signed out, or a relay with no accounts: My PCs or Add a PC the same way, the sign-in on Add PC's relay tab (the old
  // list of this device's pairings stays the front page of a relay with no accounts, unless a PC's More asked for My PCs)
  if (frontLike && (signedOut || frontState.kind === "empty" || addOpen)) {
    // a sign-in that ended says so over the list on a phone; on a wide screen the sign-in beside it says it already, once
    return (
      <main className={frontClass(!undecided && myPcsShown)} data-relay-state={stateName} {...(account ? { "data-account-state": account.kind } : {})}>
        <div className="visually-hidden" role="status">{announcedSignIn}</div>
        <div className={frontShellClass}>
          {!undecided && frontView(<>{noneOnline}{myPcsShown && !desk && endedLine}</>)}
        </div>
      </main>
    );
  }

  const continued = scoped && sheetJoin !== null && (state.kind === "confirm" ? state.offer.server_id === sheetJoin.server_id
    : state.kind === "failed" ? state.server_id === sheetJoin.server_id && state.failure !== "identity-changed"
    : state.kind === "connecting" || state.kind === "compare" || state.kind === "ready");
  if (continued) {
    // #16: the join a sign-in's launch asked by itself waits on one plain screen, and ends on one too (declined, refused,
    // removed, the PC off: Ask again or Check again asks once more); any other failure, or a number to type here, keeps the sheet
    const launched: { readonly reason: PlainReason; readonly digits?: string; readonly ask?: () => void; readonly check?: () => void } | null = props.launchJoin !== true ? null
      : state.kind === "confirm" || state.kind === "connecting" ? { reason: "allow" }
      : state.kind === "compare" && state.typed !== true ? { reason: state.approveOn === undefined ? "type" : "allow", digits: state.digits }
      : state.kind === "failed" && state.failure === "pair-declined" ? { reason: "declined", ask: onRetry }
      : state.kind === "failed" && state.failure === "pair-unavailable" ? { reason: "refused", ask: onRetry }
      : state.kind === "failed" && state.failure === "pair-unanswered" ? { reason: "unanswered", ask: onRetry }
      : state.kind === "failed" && state.failure === "revoked" ? { reason: "removed", ask: onRetry }
      : state.kind === "failed" && state.failure === "pc-offline" ? { reason: "off", check: onRetry }
      : null;
    if (launched !== null) {
      return (
        <main className={`${screenBase} place-items-center`} data-relay-state={stateName}>
          <PcApprovalWait reason={launched.reason} name={pc} digits={launched.digits ?? null} onQr={qrOrCode(onCodeStart)} onAskAgain={launched.ask} onCheck={launched.check} />
          <OpenState open={scan} />
        </main>
      );
    }
    const joining: MyPc = { server_id: sheetJoin.server_id, name: pc, offline: false, outdated: false, last_seen_at: null, added_at: null, listed: true, paired: false, linked: false };
    return (
      <main className={`${screenBase} relay-add-screen items-start justify-items-center`} data-relay-state={stateName}>
        <AddPcSheet mode={sheetJoin.mode} pc={joining} state={state} onJoin={() => {}} onPair={onPair} onMatch={onMatch} onRetry={onRetry} {...(onOpenPc ? { onOpenPc } : {})} onCancel={onCancel} onClose={onBack} />
      </main>
    );
  }

  // #16: a PC that removed this device says so on one screen, whether it ended the session or refused the next sign-in,
  // and whether or not this page has heard of a sign-out yet, with its way back to the PC's approval: Ask again (a join
  // the PC approves) for a device that came by its account or is signed in. A pairing with no sign-in has no join to
  // ask: its card says to scan a new QR code on the PC, with Back
  const byAccount = state.kind === "failed" && state.accountSignIn === true;
  if (scoped && state.kind === "failed" && state.failure === "revoked" && (byAccount || props.signedIn === true) && props.onAskAgain) {
    return (
      <main className={`${screenBase} place-items-center`} data-relay-state={stateName}>
        <PcApprovalWait reason="removed" name={pc} flow={byAccount ? "account-key" : undefined} onQr={qrOrCode(onCodeStart)} onAskAgain={props.onAskAgain} />
        <OpenState open={scan} />
      </main>
    );
  }
  // a saved PC whose relay open failed or was refused: the way the phone app also saved it by (its own page told the
  // app its relay ID), offered by name, one button; never for a key that is not the PC's, nor a pairing's sign-in
  const otherSaved = state.kind === "failed" && state.pairing !== true && state.server_id !== undefined && state.failure !== "identity-changed" && state.failure !== "sign-in-first"
    ? phone.pcs.find((saved) => saved.serverId === state.server_id) ?? null : null;
  const otherWay = otherSaved && (
    <OtherWayButton way={savedWayTag(t, otherSaved)} host={otherSaved.host} onClick={() => { scan.setError(null); scan.take(new URL(otherSaved.origin), { askTailscale: otherSaved.way === "tailscale" }); }} />
  );
  const content = <RelayShellCardContent props={props} other={otherWay} />;
  const step = plain ? undefined : pairingStep(state);
  if (step !== undefined) {
    // before this phone's press the comparison can still go back; after it, the pairing waits on the PC and only its own small Cancel ends it
    const back: RelayStepBack | null = state.kind === "confirm" || (state.kind === "compare" && !state.confirmed) ? { label: t("Back"), onClick: onCancel }
      : state.kind === "connecting" ? { label: t("Cancel"), onClick: onCancel } : null;
    const note = state.kind === "connecting" ? t("Connecting…") : state.kind === "compare" && state.confirmed ? t("Waiting for approval…") : null;
    return (
      <main className="relay-step-screen grid min-h-[var(--app-height,100dvh)] place-items-center bg-bg pt-[calc(var(--space-4)+env(safe-area-inset-top,0px))] pr-[calc(var(--space-5)+env(safe-area-inset-right,0px))] pb-[calc(var(--space-5)+env(safe-area-inset-bottom,0px))] pl-[calc(var(--space-5)+env(safe-area-inset-left,0px))]" data-relay-state={stateName} {...(account ? { "data-account-state": account.kind } : {})}>
        <RelayStepFrame step={step} back={back} note={note}>{content}</RelayStepFrame>
      </main>
    );
  }

  return (
    <main className={plain ? `${screenBase} relay-shell-plain items-stretch justify-items-center pt-[max(var(--space-8),10dvh)] [&_.account-provider]:h-[calc(var(--touch-target)+var(--space-1))] [&_.account-provider]:min-h-[calc(var(--touch-target)+var(--space-1))] [&_.account-provider]:rounded-cta [&_.account-provider]:border [&_.account-provider]:border-border [&_.account-provider]:bg-panel [&_.account-provider]:font-medium [&_.account-provider]:text-text-strong [&_.account-provider]:hover:enabled:border-border-strong [&_.account-provider]:hover:enabled:bg-hover [&_.account-provider]:hover:enabled:text-text-strong [&_.relay-shell-actions]:mt-5 [&_.relay-shell-actions]:gap-2 [&_.relay-shell-actions.relay-shell-quiet]:mt-auto [&_.relay-shell-actions.relay-shell-quiet]:items-center [&_.relay-shell-actions.relay-shell-quiet]:pt-6 [&_.relay-shell-quiet_.btn]:min-h-[var(--touch-target)] [&_.relay-shell-quiet_.btn]:w-auto [&_.relay-shell-quiet_.btn]:border-transparent [&_.relay-shell-quiet_.btn]:bg-transparent [&_.relay-shell-quiet_.btn]:px-3 [&_.relay-shell-quiet_.btn]:text-sm [&_.relay-shell-quiet_.btn]:text-text-dim` : `${screenBase} place-items-center`} data-relay-state={stateName} {...(account ? { "data-account-state": account.kind } : {})}>
      <div className={plain ? "relay-shell relay-shell-signin flex w-[min(100%,var(--relay-signin-w))] min-w-0 flex-col items-stretch rounded-none border-0 bg-transparent p-0 text-center [&>.sheep-mascot]:mb-4 [&>.sheep-mascot]:self-center" : "relay-shell flex w-[min(100%,var(--relay-signin-w))] min-w-0 flex-col items-stretch rounded-xl border border-border-hairline bg-panel p-6"}>
        {plain ? <SheepMascot screen="header" size={80} /> : <img src="/icons/icon-192.png?v=sheep2" alt="" width="44" height="44" className="relay-shell-mark mb-4 block size-[calc(var(--mark-size)*2)] rounded-md" />}
        {noneOnline}
        {content}
        {otherSaved && <OpenState open={scan} />}
      </div>
    </main>
  );
}

/**
 * A pairing's steps, drawn on the step frame: the confirm (1), the comparison and the connection before
 * the PC's approval (2), the connection after it (3), and a pairing that failed (no step). `undefined`:
 * the screen is not a pairing step (the ready checkpoint too: a saved PC's enrollment retry reaches it).
 */
function pairingStep(state: RelayShellState): 1 | 2 | 3 | null | undefined {
  switch (state.kind) {
    case "confirm": return 1;
    case "compare": return 2;
    // a saved PC opening again connects, and fails, on the card: only a new pairing has steps
    case "connecting": return state.pairing ? (state.approved ? 3 : 2) : undefined;
    case "failed": return state.pairing ? null : undefined;
    case "app-outdated": case "code-compare": case "code-entry": case "code-looking": case "empty": case "forged":
    case "forgotten": case "list": case "offer-changed": case "outdated": case "ready":
    default: return undefined;
  }
}

/** The PC page that opened My PCs by its address (MachineSidebar.openAddPc), taken off so it serves that one opening alone. */
function takeAddFrom(): string | null {
  try {
    const from = sessionStorage.getItem(ADD_PC_FROM_KEY);
    sessionStorage.removeItem(ADD_PC_FROM_KEY);
    return from !== null && serverIdOfPath(from) !== null ? from : null;
  } catch { return null; }
}

/**
 * Back from My PCs opened by its address (`/#add`): to the PC page whose More opened it (`from`), or, for a link or a
 * bookmark from elsewhere, the front page itself, the `#add` dropped so a reload does not open it again.
 */
export function leaveAddEntry(from: string | null, history: Pick<History, "back" | "replaceState"> & Partial<Pick<History, "state">> = window.history): void {
  if (from !== null) history.back();
  else history.replaceState({ ...history.state, ovisRoute: { ...history.state?.ovisRoute, visited: true } }, "", "/");
}

/** a code's own screens: typed, looked up, its PC compared */
function codeKind(kind: RelayShellState["kind"]): boolean {
  return kind === "code-entry" || kind === "code-looking" || kind === "code-compare";
}

function addingPcOpen(state: RelayShellState): boolean {
  return codeKind(state.kind);
}

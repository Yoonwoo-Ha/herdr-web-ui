import "./RelayShell.css";

import { useEffect, useRef, useState, type ReactNode } from "react";

import { ACCOUNT_PCS_CHANGED_EVENT } from "../../../../next/bridge/lib/account/myPcs.ts";
import type { AccountProvider } from "../../../../packages/account/store.ts";
import { useT } from "../lib/i18n.ts";
import { hasNativePlugin } from "../../../../next/bridge/lib/nativeApp.ts";
import { serverIdOfPath } from "../../../../next/bridge/lib/shellMode.ts";
import type { PcStatus } from "../../../../next/bridge/lib/relay/pcStatus.ts";
import type { AccountView, RelayShellState } from "../../../../next/bridge/lib/relay/shellState.ts";
import { useSheetHistory } from "../lib/sheetHistory.ts";
import { observedVersionOf } from "../../../../next/bridge/lib/relay/device.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { checkNetwork, useOffline } from "../lib/useOffline.ts";
import { AccountSignIn } from "./AccountPcs.tsx";
import { AccountlessRelayPanel, AccountRelayPanel, AddPcTabs, type ConnectWay, MyPcs, OfflineLine, savedWayTag, SHELL, SignedOutRelayPanel, usePhoneSaved } from "./ConnectStart.tsx";
import { removedPairingPcs, useRemovals } from "../../../../next/bridge/lib/relay/removedPcs.ts";
import { NoPcOnline } from "./NoPcOnline.tsx";
import { ADD_PC_FROM_KEY } from "./MachineSidebar.tsx";
import { canScanQr, OpenState, OtherWayButton, useAddressOpen, useConnectScreen } from "./RelayAddPc.tsx";
import { qrCodeHelps } from "./relayFailureText.ts";
import { INSTALLER_COMMAND, PLUGIN_COMMANDS, RelayShellCardContent } from "./RelayShellScreens.tsx";
import { RelayStepFrame, type RelayStepBack } from "./RelayStepFrame.tsx";
import { SheepMascot } from "./SheepMascot.tsx";
import { UnconfirmedPcNotices } from "./UnconfirmedPcNotices.tsx";

export { INSTALLER_COMMAND, PLUGIN_COMMANDS };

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
  onSignIn?: (provider: AccountProvider) => void;
  onSignInAgain?: (provider: AccountProvider) => void;
  /** Check again over My PCs when none of the account's PCs is on (`waitPc`): the sign-in's launch once more */
  onWaitAgain?: () => void;
  accountProviders?: readonly AccountProvider[];
  /** the front page was opened on Add PC (`/#add`: a PC page's Add PC or More → Connect a PC), whatever the account's state */
  addEntry?: boolean;
}

export function RelayShell(props: RelayShellProps) {
  const { state, pcStatus, onRefreshAccount, scoped, onCancel, onBack, onSignIn, accountProviders } = props;
  const t = useT();
  // a notice on this page confirmed or removed one of the account's PCs: My PCs reads them again at once
  const latestRefresh = useRef(onRefreshAccount);
  latestRefresh.current = onRefreshAccount;
  useEffect(() => {
    const changed = (): void => { void latestRefresh.current?.(); };
    window.addEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
    return () => window.removeEventListener(ACCOUNT_PCS_CHANGED_EVENT, changed);
  }, []);
  const account: AccountView | null = (state.kind === "list" || state.kind === "empty") && onSignIn ? state.account ?? null : null;
  const front = state.kind === "list" || state.kind === "empty";
  const signedOut = account?.kind === "signed-out" || account?.kind === "signing-in";
  const [addOpen, setAddOpen] = useState(props.addEntry === true);
  // the PC page whose More opened My PCs, read once as it opens: a mark left by an earlier one never sends Back elsewhere
  const [addFrom] = useState(() => props.addEntry === true ? takeAddFrom() : null);
  // Add PC opened over My PCs (its Add PC): its Back comes back to the list.
  // A PC page's Add PC (`/#add`) opens it at once, and its Back goes back to that PC: the sidebar there lists every PC
  const [addView, setAddView] = useState(props.addEntry === true);
  const [addTab, setAddTab] = useState<ConnectWay>("relay");
  // a sign-in made on Add PC lands on My PCs, where the account's PCs now are, and Add a PC on its relay tab; Add PC opened
  // from a PC's page stays (that PC's sidebar lists the account's PCs), its Back going back there
  const [accountKind, setAccountKind] = useState(account?.kind);
  if (account?.kind !== accountKind) {
    setAccountKind(account?.kind);
    if (account?.kind === "signed-in" && (accountKind === "signed-out" || accountKind === "signing-in")) { if (!addOpen) setAddView(false); setAddTab("relay"); }
  }
  // My PCs opened by a PC's More (`/#add`) gives way to a screen of its own (a pairing, a failure)
  if (addOpen && !front) setAddOpen(false);
  const stateName = state.kind === "failed" ? state.failure : state.kind === "outdated" ? "pc-outdated" : state.kind === "forged" ? "identity-changed" : state.kind;
  const devices = state.kind === "list" ? state.devices : [];
  // this screen owns the one PC the phone app is asked to open: it outlives a pane, a tab or a resize, not the screen
  useConnectScreen();
  const scan = useAddressOpen("plain");
  const phone = usePhoneSaved(hasNativePlugin(SHELL));
  // no PC on (#16): a launch that asked every saved PC heard none (Check again asks them again), or, signed in with
  // nothing saved here, none of the account's PCs is on (Check again is the sign-in's launch once more); the rows say Off
  const checkAgain = !front ? undefined
    : state.noneOnline === true ? props.onFindPc : state.kind === "empty" && state.waitPc === true ? props.onWaitAgain : undefined;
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

  const removals = useRemovals();
  const inventory = !scoped && (devices.length > 0 || phone.pcs.length > 0 || phone.current !== null || removedPairingPcs(removals, () => false).length > 0);
  const listed = addOpen || account?.kind === "signed-in" || inventory;
  const undecided = !listed && !scoped && !phone.read;
  // a wide screen (a desktop browser) keeps Add a PC open beside My PCs; a narrower one opens it from Add PC
  const wide = useMediaQuery(WIDE_QUERY);
  const desk = wide && listed;
  const myPcsShown = listed && (desk || !addView);
  const showingPcs = front && myPcsShown;
  const { onCheckPcs } = props;
  useEffect(() => {
    if (wasOffline.current && !offline) readAgain.current();
    else if (!offline && showingPcs) onCheckPcs?.();
    wasOffline.current = offline;
  }, [offline, showingPcs, onCheckPcs]);

  const [addFocus, setAddFocus] = useState(0);
  const [listFocus, setListFocus] = useState(0);
  const closeAdd = (): void => {
    setAddView(false);
    setListFocus((count) => count + 1);
    if (addOpen) { setAddOpen(false); leaveAddEntry(addFrom); return; }
  };
  const addOver = listed && !desk && addView;
  // opened by its address (`/#add`), that entry is its step: Back leaves it for the PC page it came from
  const addStep = addOver && !addOpen;
  useSheetHistory(addStep, closeAdd);
  const signIn = signedOut && onSignIn ? (
    <AccountSignIn onSignIn={onSignIn} error={account.kind === "signed-out" ? account.error : null} notice={account.kind === "signed-out" ? (account.notice ?? null) : null}
      busy={account.kind === "signing-in"} busyProvider={account.kind === "signing-in" ? (account.provider ?? null) : null} failedProvider={account.kind === "signed-out" ? (account.provider ?? null) : null}
      {...(accountProviders ? { providers: accountProviders } : {})} />
  ) : null;
  const relayPanel = account?.kind === "signed-in" ? <AccountRelayPanel closed={listFocus} />
    : account !== null ? <SignedOutRelayPanel signIn={signIn} signingIn={account.kind === "signing-in"} closed={listFocus} />
    : <AccountlessRelayPanel closed={listFocus} />;
  // a sign-in that ended, said by the relay tab's sign-in: over My PCs on a phone, and on Add a PC's other tabs
  const signInEnded = account?.kind === "signed-out" ? account.error ?? account.notice ?? null : null;
  const endedLine = signInEnded !== null && account?.kind === "signed-out"
    ? <p className={account.error !== null ? "account-error" : "account-fineprint account-notice mt-4 mb-0 text-xs leading-[var(--lh-base)] text-balance wrap-anywhere text-text-dim [&_a]:text-inherit [&_a]:underline [&_a]:underline-offset-[0.15em]"} role={account.error !== null ? "alert" : "status"}>{signInEnded}</p> : null;
  const frontView = (top: ReactNode, accountMenu = false): ReactNode => (
    <div className={desk ? "connect-panes connect-desk flex min-h-0 flex-1 flex-col min-[1024px]:grid min-[1024px]:grid-cols-[minmax(0,1fr)_var(--relay-signin-w)] min-[1024px]:grid-rows-[minmax(0,1fr)] min-[1024px]:items-start min-[1024px]:gap-8" : "connect-panes flex min-h-0 flex-1 flex-col"}>
      {listed && (
        <MyPcs key="list" hidden={addOver} devices={savedPcs} accountPcs={account?.kind === "signed-in" ? account.pcs : null} knownPcs={account?.kind === "signed-in" ? account.known : undefined} accountUnread={account?.kind === "signed-in" && account.error !== null} checked={pcStatus} phone={phone} onForget={props.onForgetSaved} wide={desk} focusAdd={listFocus}
          onCheckPc={props.onCheckPc} inUse={addOpen && addFrom !== null ? serverIdOfPath(addFrom) : null} onBack={addOpen ? () => { setAddOpen(false); leaveAddEntry(addFrom); } : undefined}
          onAdd={desk ? undefined : () => { setAddView(true); setAddFocus((count) => count + 1); }} accountMenu={accountMenu} top={top}
          empty={account?.kind === "signed-in" && account.pcs !== null ? <p className="relay-shell-copy m-0 text-md leading-[var(--lh-base)] text-text-dim text-pretty">{t("Sign in with the same account on the PC where Ovis runs")}</p> : undefined} />
      )}
      <AddPcTabs key="add" title={listed ? t("Add PC") : t("Connect a PC")} relay={relayPanel} way={addTab} onWay={setAddTab} away={endedLine}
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

  if (account?.kind === "signed-in") {
    const directoryError = account.error !== null && !offline && (
      <p className="account-error relay-add-directory-error" role="alert">{account.error}{onRefreshAccount && <> <button type="button" className="account-link mt-2 inline-flex h-auto min-h-[var(--touch-target)] w-full min-w-0 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent px-3 py-2 text-center font-[inherit] text-sm leading-[var(--lh-tight)] font-medium whitespace-normal wrap-anywhere tabular-nums text-text-dim underline underline-offset-[0.15em] hover:enabled:text-text-strong disabled:cursor-default disabled:opacity-55 forced-colors:border" onClick={() => { void onRefreshAccount(); }}>{t("Try again")}</button></>}</p>
    );
    return (
      <main className={frontClass(myPcsShown)} data-relay-state={stateName} data-account-state={account.kind}>
        <div className={frontShellClass}>
          {frontView(<>{noneOnline}<UnconfirmedPcNotices onSignInAgain={props.onSignInAgain ?? onSignIn} />{directoryError}</>, true)}
          {!myPcsShown && directoryError}
        </div>
      </main>
    );
  }

  if (front && (signedOut || state.kind === "empty" || addOpen)) {
    return (
      <main className={frontClass(!undecided && myPcsShown)} data-relay-state={stateName} {...(account ? { "data-account-state": account.kind } : {})}>
        <div className="visually-hidden" role="status">{announcedSignIn}</div>
        <div className={frontShellClass}>
          {!undecided && frontView(<>{noneOnline}{myPcsShown && !desk && endedLine}</>)}
        </div>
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
  const scanWay = state.kind === "failed" && qrCodeHelps(state.failure) && canScanQr() && (
    <button type="button" className="btn" data-action="scan-qr" onClick={() => scan.startScan(scan.failed)}>{t("Scan a QR code")}</button>
  );
  const content = <RelayShellCardContent props={props} other={scanWay || otherWay ? <>{scanWay}{otherWay}</> : null} />;
  const step = plain ? undefined : pairingStep(state);
  if (step !== undefined) {
    const back: RelayStepBack | null = state.kind === "confirm" ? { label: t("Back"), onClick: onCancel }
      : state.kind === "connecting" ? { label: t("Cancel"), onClick: onCancel } : null;
    const note = state.kind === "connecting" ? t("Connecting…") : null;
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
        {(otherSaved || scanWay) && <OpenState open={scan} />}
      </div>
    </main>
  );
}

/**
 * A pairing's steps, drawn on the step frame: the confirm (1), the connection (2/3), and a pairing that failed (no step).
 * `undefined`: the screen is not a pairing step.
 */
function pairingStep(state: RelayShellState): 1 | 2 | 3 | null | undefined {
  switch (state.kind) {
    case "confirm": return 1;
    // a saved PC opening again connects, and fails, on the card: only a new pairing has steps
    case "connecting": return state.pairing ? (state.approved ? 3 : 2) : undefined;
    case "failed": return state.pairing ? null : undefined;
    case "app-outdated": case "empty": case "forged": case "forgotten": case "list": case "offer-changed":
    case "outdated": case "ready":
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

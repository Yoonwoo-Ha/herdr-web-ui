import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type MutableRefObject } from "react";
import { Check, RefreshCw, X } from "lucide-react";

import "./ConnectPhoneDialog.css";
import "./DevicesPanel.css";
import { segmentedClasses } from "./ui/segmented.ts";
import { ADDRESS_PC_FAILURES, type AddressPcFailure, type Machine } from "../../../../packages/protocol/machines.ts";
import type { AddPcPreset } from "../lib/actions.ts";
import { type AccountProvider } from "../../../../packages/account/store.ts";
import { type PcAccountStatus } from "../lib/account/join.ts";
import type { AddConnectionTab } from "../lib/addConnectionRequest.ts";
import { ACCOUNT_QR_WATCH_EVENT, accountQrNoticeWaiting } from "../lib/accountQrWatch.ts";
import { addAddressPc, fetchRemoteAccess, findSshCandidates, findTailnetPcs, openTailscaleApp, serveOnTailscale } from "../lib/api.ts";
import { ApiError, type SshCandidate } from "@ovis/sdk/host";
import { useT } from "../lib/i18n.ts";
import { tailscalePlan, type PhonePlan } from "../lib/phone.ts";
import { reachablePcs, reachableState, savedAt, type ReachableFacts, type ReachablePc, type ReachableState } from "../lib/reachablePcs.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { inRelayShell, type RelayState } from "../lib/useRelay.ts";
import type { PortalStatus, RemoteAccess } from "../../../../packages/protocol/protocol.ts";
import { CommandToCopy } from "./CommandToCopy.tsx";
import { RelayTab, type RelayAccount } from "./ConnectPhoneRelayTab.tsx";
import { PhonePanel } from "./PhonePanel.tsx";
import { atDots } from "./RelayAddPc.tsx";
import { SettingsQuery } from "./SettingsControls.tsx";
import { PortalPanel } from "./PortalPanel.tsx";
import { usePortal } from "../lib/portal.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { TOUCH_QUERY, type SharedCode, CodeRoute } from "./ConnectPhoneParts.tsx";
import { UiDialog, UiDialogBody, UiDialogHeader } from "./ui/Dialog.tsx";

/**
 * The ways to connect are the tabs (the relay, Tailscale, a typed address): each adds a PC its own way. What a phone
 * scans (PhoneScan) and the six-digit code are the relay tab's alone.
 */
export type ConnectTab = AddConnectionTab;

const TAILSCALE_DOWNLOAD = "https://tailscale.com/download";
/** Tailscale's download page for the platform this PC's server reports (RemoteAccess.platform) */
const TAILSCALE_DOWNLOADS: Readonly<Record<string, string>> = { darwin: `${TAILSCALE_DOWNLOAD}/mac`, win32: `${TAILSCALE_DOWNLOAD}/windows`, linux: `${TAILSCALE_DOWNLOAD}/linux` };
/** how often an open Tailscale step reads this PC's Tailscale again, so it moves on by itself once Tailscale is on */
export const TAILSCALE_POLL_MS = 3000;
/** the command that lets this Linux user run `tailscale serve` without root, shown only after Tailscale refused it for want of it */
const TAILSCALE_OPERATOR = "sudo tailscale set --operator=$USER";

/** an address the SSH tab takes for another PC's Ovis rather than SSH: any http(s) scheme, as a browser reads `https:host` too */
const OVIS_ADDRESS = /^https?:/i;

const PHONE_QUERY = "(pointer: coarse), (max-width: 768px)";

export const relayOffered = (relay: RelayState): boolean => !relay.unsupported && relay.status !== null && !inRelayShell();

/**
 * the relay's first state is still on its way on a page that may offer it: the tab may come, so nothing is drawn in its
 * stead. A read that failed is no longer pending, so a relay that never answers leaves the account card in place.
 */
export const relayPending = (relay: RelayState): boolean => !relay.unsupported && relay.status === null && !relay.readFailed && !inRelayShell();

/**
 * The relay's tab is the owner's on a direct page of a PC that has the relay; Tailscale and SSH (an SSH login, or another
 * PC's Ovis by its https address) add a PC from here, the owner's on a page of this PC (not the hosted shell, not a
 * device that only watches).
 */
export function connectTabs({ sshOffered, relay, readOnly }: { sshOffered: boolean; relay: RelayState; readOnly: boolean }): ConnectTab[] {
  return [...(relayOffered(relay) && !readOnly ? ["relay" as const] : []), ...(sshOffered ? ["tailscale" as const, "ssh" as const] : [])];
}

/**
 * The tab the dialog shows until one is picked: the relay, but only where the page has the Ovis account. Without it the
 * relay tab is the relay's own pairing, so the window opens on the first way that adds a PC instead. Null with no tab:
 * the window then shows what a phone scans alone (a phone's page, the hosted shell, a device that only watches).
 */
export function openingTab({ tabs, noticeWaiting, hasAccount, asked = null }: { tabs: readonly ConnectTab[]; noticeWaiting: boolean; hasAccount: boolean; asked?: ConnectTab | null }): ConnectTab | null {
  // the setup checklist's Connect your phone asks for the relay, which needs no Tailscale
  if (asked !== null && tabs.includes(asked)) return asked;
  if (noticeWaiting && hasAccount && tabs.includes("relay")) return "relay";
  return tabs.find((way) => way !== "relay" || hasAccount) ?? tabs[0] ?? null;
}

/**
 * What a sign-in on the relay tab closes. One with nothing left to do here (`home`) closes the sheet, and Settings stays
 * open on the page that now shows the account and its PCs; a sheet the setup checklist's Connect your phone opened
 * (`asked`) goes on to the main screen, where that step began.
 */
export function closedBySignIn(home: boolean, asked: ConnectTab | null): "nothing" | "sheet" | "settings" {
  if (!home) return "nothing";
  return asked === null ? "sheet" : "settings";
}

export interface ConnectPhoneDialogProps {
  /** the tab it was asked to open on (the setup checklist's Connect your phone: the relay), until another is picked */
  asked?: ConnectTab | null;
  pcAddFromAccount?: PcAccountStatus["pcAddFromAccount"];
  onAccountSetup?: () => void;
  plan: PhonePlan;
  /** what Tailscale alone offers a phone (tailscalePlan), for the Tailscale tab; `plan` when omitted */
  tailscale?: PhonePlan;
  /** the platform this PC's server reports (RemoteAccess.platform): which Tailscale download and app this PC takes */
  platform?: string | undefined;
  pairUrl: string | null;
  relay: RelayState;
  /** a watching device or a Portal visitor: it reads, and starts nothing */
  readOnly: boolean;
  /** turning the relay on closes the open device gate */
  closesGate: boolean;
  /** a Portal visitor may not start pairing codes (the server refuses it) */
  canPair: boolean;
  signedIn: boolean;
  accountId?: string | null;
  /** how this page is signed in: the relay tab's QR code for a PC in this account opens that sign-in on the phone */
  provider?: AccountProvider | null;
  /** Signed in, with this PC in that account and its relay on: a new device connects by signing in. */
  joinBySignIn: boolean;
  account: RelayAccount | null;
  onAddPc: ((preset?: AddPcPreset) => void) | null;
  machines: readonly Machine[];
  onConnectMachine: (machine: Machine) => void;
  /**
   * Add PC over SSH adds a PC to the account here (this PC's own window, signed in to the account this PC is in:
   * sshAddOffered): the relay tab then lists the PCs this PC can reach, each with Add (ReachablePcList)
   */
  addsOverSsh?: boolean;
  /** the relay IDs of the account's PCs, so the relay tab's list says which are in it already */
  accountPcs?: readonly string[];
  /**
   * The relay tab's QR code may put this PC in an account, and the dialog then says which and by which device, and asks
   * about a device nobody vouched for: while that can still come, or is on screen, a device that pairs does not close
   * the dialog (`held`).
   */
  onPairingHeld?: (held: boolean) => void;
  onRevokedAll?: () => void;
  onClose: () => void;
}

export function ConnectPhoneDialog({ asked = null, plan: givenPlan, tailscale: givenTailscale = givenPlan, platform: givenPlatform, pairUrl, relay, readOnly, closesGate, canPair, signedIn, accountId = null, provider = null, joinBySignIn, account, onAddPc, machines, onConnectMachine, addsOverSsh = false, accountPcs, pcAddFromAccount, onAccountSetup, onPairingHeld, onRevokedAll, onClose }: ConnectPhoneDialogProps) {
  const t = useT();
  const id = useId();
  usePhoneSheetBack(() => { onClose(); }, true, true);

  const phone = useMediaQuery(PHONE_QUERY);
  const touch = useMediaQuery(TOUCH_QUERY);
  // what this PC's Tailscale says now, read again while a Tailscale step is up (useTailscaleWatch) or after a serve
  const [fresh, setFresh] = useState<RemoteAccess | null>(null);
  const plan = fresh !== null && tailscaleStepKind(givenPlan) ? tailscalePlan(fresh) : givenPlan;
  const tailscale = fresh !== null && tailscaleStepKind(givenTailscale) ? tailscalePlan(fresh) : givenTailscale;
  const platform = fresh?.platform ?? givenPlatform;
  const tabs = connectTabs({ sshOffered: onAddPc !== null && !readOnly && !inRelayShell(), relay, readOnly });
  const hasAccount = account !== null;
  // until a tab is picked, the opening one follows the tabs as they arrive (the relay's state comes a moment later)
  const [chosen, setChosen] = useState<ConnectTab | null>(() => asked ?? (accountQrNoticeWaiting() && hasAccount ? "relay" : null));
  const found = useFoundPcs(machines, tabs.includes("tailscale"));
  const inAccount = useMemo(() => new Set(accountPcs), [accountPcs]);
  useEffect(() => {
    if (!hasAccount) return;
    const onWatch = (event: Event) => { if ((event as CustomEvent<{ notice: boolean }>).detail.notice) setChosen("relay"); };
    window.addEventListener(ACCOUNT_QR_WATCH_EVENT, onWatch);
    return () => window.removeEventListener(ACCOUNT_QR_WATCH_EVENT, onWatch);
  }, [hasAccount]);
  const tab = chosen !== null && tabs.includes(chosen) ? chosen : openingTab({ tabs, noticeWaiting: false, hasAccount, asked });
  // until the relay's state comes, which tab opens is not known: nothing is mounted, so no pairing code is made unasked
  const waiting = !readOnly && relayPending(relay);
  const opened = useRef(new Set<ConnectTab>());
  if (tab !== null && !waiting) opened.current.add(tab);
  const label: Record<ConnectTab, string> = { relay: t("Ovis relay"), tailscale: "Tailscale", ssh: "SSH" };
  const { status: portal } = usePortal();
  const local = localWays({ plan, readOnly, canPair, portal });
  // the one step this PC's own Tailscale still needs, at the top of the Tailscale tab
  const tailnetStep = localWays({ plan: tailscale, readOnly, canPair, portal: null }).tailscaleStep;
  // the dialog's one six-digit code, kept while the view that shows it changes (Pair with a code, the relay tab's top)
  const sharedCode = useRef<SharedCode>({ code: null, wanted: false });
  // the six-digit code a device types where it opens this PC's Ovis: under the relay tab, else under SSH. Where the
  // relay tab's top offers it beside the account QR code (AccountQr `pairHere`: online, this PC's relay ID known, and
  // not on a touch screen, which is shown no QR code), that is its one place
  const codeTab: ConnectTab = tabs.includes("relay") ? "relay" : "ssh";
  const codeOnTop = !touch && addsOverSsh && tabs.includes("tailscale") && relay.status?.phase === "online" && relay.status.blocked === null
    && machines.some((machine) => machine.kind === "local" && machine.server_id !== undefined);
  const pairByCode = local.code && <PairByCode shared={sharedCode} phone={phone} />;
  useTailscaleWatch(!waiting && ((tab === "tailscale" && tailnetStep !== null) || (tab === null && local.tailscaleStep !== null)), setFresh);

  return (
    <SettingsQuery.Provider value={[]}>
      <UiDialog
        open
        onClose={onClose}
        manageBack={false}
        zIndex="z-[calc(var(--z-modal)+3)]"
        aria-labelledby={`${id}-title`}
        className="connect-phone-dialog w-[min(100%,var(--relay-sheet-w))] max-[640px]:w-full min-[641px]:max-h-[min(calc(100dvh-2*var(--space-4)),var(--dialog-max-h))] focus:outline-none"
      >
        <UiDialogHeader>
          <h1 className="modal-title m-0 flex-1 text-lg font-semibold text-text-strong" id={`${id}-title`} tabIndex={-1}>{t("Add a connection")}</h1>
          <button type="button" className="icon-button" aria-label={t("Close")} onClick={onClose}><X aria-hidden="true" /></button>
        </UiDialogHeader>
        {/* the tabs stay put above the body, which scrolls: a long tab (many PCs) never takes them out of reach */}
        {tabs.length > 0 && (
          <div className="connect-tabs-bar flex flex-col flex-none pt-4 px-5 pb-0">
            <div className={segmentedClasses("connect-tabs self-stretch min-w-0 [&>button]:flex-1", { display: "flex", surface: "input", shadow: "thumb" })} role="group" aria-label={t("How to connect")}>
              {tabs.map((way) => <button key={way} type="button" aria-pressed={tab === way} data-tab={way} onClick={() => setChosen(way)}>{label[way]}</button>)}
            </div>
          </div>
        )}
        <UiDialogBody className="connect-phone-body flex flex-col gap-4 overflow-y-auto [&>*]:shrink-0">
          {waiting && <p className="settings-hint" role="status" data-testid="connect-pending">{t("Loading…")}</p>}
          {tab === null && !waiting && <LocalWay pairUrl={pairUrl} readOnly={readOnly} local={local} phone={phone} platform={platform} onAccess={setFresh} />}
          {opened.current.has("tailscale") && tabs.includes("tailscale") && (
            <div className="connect-tab flex flex-col gap-3 min-w-0 [&_p]:m-0 [&[hidden]]:hidden" data-tab-panel="tailscale" hidden={tab !== "tailscale"}>
              {tailnetStep !== null && <div className="connect-tailscale-step flex flex-col gap-2 pb-3 border-b border-border" data-tailscale={tailnetStep.kind}><TailscaleStep step={tailnetStep} platform={platform} onAccess={setFresh} /></div>}
              <TailscaleTab found={found} onAddPc={onAddPc!} />
            </div>
          )}
          {opened.current.has("ssh") && tabs.includes("ssh") && (
            <div className="connect-tab flex flex-col gap-3 min-w-0 [&_p]:m-0 [&[hidden]]:hidden" data-tab-panel="ssh" hidden={tab !== "ssh"}>
              <SshTab found={found} machines={machines} onAddPc={onAddPc!} onConnectMachine={onConnectMachine} />
              {codeTab === "ssh" && pairByCode}
              {portal?.supported === true && <PortalRow readOnly={readOnly} status={portal} />}
            </div>
          )}
          {opened.current.has("relay") && tabs.includes("relay") && (
            <div className="connect-tab flex flex-col gap-3 min-w-0 [&_p]:m-0 [&[hidden]]:hidden" data-tab-panel="relay" hidden={tab !== "relay"}>
              <RelayTab relay={relay} closesGate={closesGate} signedIn={signedIn} accountId={accountId} provider={provider} joinBySignIn={joinBySignIn} account={account} phone={phone}
                pcAddFromAccount={pcAddFromAccount} onAccountSetup={onAccountSetup}
                active={tab === "relay"} onPairingHeld={onPairingHeld} onRevokedAll={onRevokedAll} machines={machines} onConnectMachine={onConnectMachine} addsOverSsh={addsOverSsh && tabs.includes("tailscale")} pairShared={sharedCode} />
              {codeTab === "relay" && !codeOnTop && pairByCode}
              {addsOverSsh && tabs.includes("tailscale") && <ReachablePcList found={found} accountPcs={inAccount} onAddPc={onAddPc!} />}
            </div>
          )}
        </UiDialogBody>
      </UiDialog>
    </SettingsQuery.Provider>
  );
}

/**
 * The PCs this PC's server could reach over SSH (its ssh config, its Tailscale login), for the Tailscale and SSH
 * tabs. A window the server will not tell (owner_only, read_only) gets an empty list that says nothing of the PC
 * (`unread`); one refused as owner_only is told where the list can be seen, so an empty tab is not taken for a PC that
 * knows none.
 */
export type FoundPcs = ReturnType<typeof useFoundPcs>;

/** read once per dialog, for both tabs, so their lists, version rules and retry agree; `enabled` false reads nothing */
export function useFoundPcs(machines: readonly Machine[], enabled = true) {
  const [found, setFound] = useState<SshCandidate[] | null>(null);
  const [failed, setFailed] = useState(false);
  // refused or failed: the empty list is not the PC's answer
  const [unread, setUnread] = useState(false);
  // the server keeps its list from this window (owner_only): one line under the list's place says where it can be seen
  const [withheld, setWithheld] = useState(false);
  const [reads, setReads] = useState(0);
  // what each PC of the Tailscale login says of itself, by its MagicDNS name: its Ovis's age and its relay ID
  const [tailnet, setTailnet] = useState<ReachableFacts["tailnet"]["pcs"]>(new Map());
  const [tailnetRead, setTailnetRead] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setTailnetRead(false);
    findTailnetPcs().then(({ pcs }) => {
      if (live) setTailnet(new Map(pcs.map((pc) => [new URL(pc.url).hostname.toLowerCase(), { outdated: pc.outdated, server_id: pc.server_id ?? null }])));
    }, () => undefined).finally(() => { if (live) setTailnetRead(true); });
    return () => { live = false; };
  }, [reads, enabled]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setFailed(false);
    setUnread(false);
    setWithheld(false);
    findSshCandidates().then(({ pcs }) => { if (live) setFound(pcs); }, (error: unknown) => {
      const refused = error instanceof ApiError && (error.code === "owner_only" || error.code === "read_only");
      if (!refused) console.warn("Ovis: the PCs to add over SSH could not be read", error instanceof Error ? error.name : error);
      if (!live) return;
      setFound([]);
      setUnread(true);
      setFailed(!refused);
      // a watching device (read_only) adds no PC: it is told nothing new
      setWithheld(error instanceof ApiError && error.code === "owner_only");
    });
    return () => { live = false; };
  }, [reads, enabled]);
  const rows = useMemo(() => found === null ? null : reachablePcs(found), [found]);
  // until the Tailscale PCs' Ovis is known (it asks each PC, a few seconds), one of them waits, so an older one is not added
  const facts = { machines, tailnet: { read: tailnetRead, pcs: tailnet } };
  const rowState = (row: ReachablePc, accountPcs?: ReadonlySet<string>): ReachableState => reachableState(row, accountPcs === undefined ? facts : { ...facts, accountPcs });
  const stateOf = (pc: SshCandidate): ReachableState => rowState(reachablePcs([pc])[0]!);
  const retry = () => { setFound(null); setReads((count) => count + 1); };
  const saved = (row: ReachablePc): Machine | undefined => savedAt(row, machines);
  return { found, rows, unread, failed, withheld, stateOf, rowState, saved, retry };
}

/** The found list's failure with Try again, or where a list this window is refused can be seen. */
function FoundPcsTrouble({ failed, withheld, retry }: { failed: boolean; withheld: boolean; retry: () => void }) {
  const t = useT();
  return (
    <>
      {failed && (
        <div className="connect-found-failed flex items-center gap-2" role="alert">
          <p className="settings-hint">{t("The PCs this PC knows could not be read.")}</p>
          <button type="button" className="btn" onClick={retry}><RefreshCw aria-hidden="true" />{t("Try again")}</button>
        </div>
      )}
      {withheld && <p className="settings-hint" role="status">{t("See the PCs this PC knows on this PC itself, or from a device paired with it directly.")}</p>}
    </>
  );
}

/**
 * Tailscale: the PCs of this PC's Tailscale login, one row a machine as Tailscale's own machine list has them (the ssh
 * config aliases that reach one are that row, reachablePcs). A list that could not be read says so here, with Try again,
 * for the SSH tab too; a PC not in the list is typed in the SSH tab's field.
 */
export function TailscaleTab({ found: { rows, unread, failed, withheld, rowState, retry }, onAddPc }: { found: FoundPcs; onAddPc: (preset?: AddPcPreset) => void }) {
  const t = useT();
  const pcs = rows?.filter((pc) => pc.way === "tailscale") ?? null;
  return (
    <>
      <p className="settings-description">{t("The PCs of this Tailscale login. Connect goes over SSH, with nothing to install there.")}</p>
      {pcs === null ? <p className="settings-hint" role="status">{t("Looking for PCs…")}</p>
        : pcs.length > 0 ? (
          <div className="connect-found flex flex-col gap-2">
            <ul className="connect-found-list connect-reach-list flex flex-col m-0 p-0 list-none">
              {pcs.map((pc) => {
                const state = rowState(pc);
                return (
                  <li key={pc.key} className="connect-found-row grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 min-h-[var(--row-h)] py-2">
                    <span className="connect-found-name col-start-1 row-start-1 min-w-0 text-text-strong font-medium [overflow-wrap:anywhere]">{pc.name}</span>
                    <span className="connect-found-detail col-span-2 row-start-2 min-w-0 text-text-dim text-sm overflow-visible [text-overflow:clip] whitespace-normal break-words">{atDots(pc.address)}</span>
                    {state === "added" ? <span className="connect-found-added col-start-2 row-start-1 justify-self-end ms-0 inline-flex flex-none items-center gap-1 text-status-done text-sm [&_svg]:w-[14px] [&_svg]:h-[14px]"><Check aria-hidden="true" />{t("Added")}</span>
                      : state === "outdated" ? <span className="settings-hint col-start-2 row-start-1 justify-self-end ms-0 max-w-[16em] text-end">{t("Update Ovis on that PC to 0.5 first.")}</span>
                      : <button type="button" className="btn col-start-2 row-start-1 justify-self-end ms-0" disabled={state === "waiting"} aria-label={`${t("Connect")} ${pc.name}`} onClick={() => onAddPc({ destination: pc.destination, name: pc.name })}>{t("Connect")}</button>}
                  </li>
                );
              })}
            </ul>
          </div>
        ) : !unread && <p className="settings-hint" role="status">{t("No other PC of this Tailscale login was found.")}</p>}
      <FoundPcsTrouble failed={failed} withheld={withheld} retry={retry} />
    </>
  );
}

/**
 * The relay tab's other PCs, where Add PC over SSH adds a PC to the account (this PC's own window, signed in to the
 * account this PC is in): the Tailscale login's PCs and the ssh config's hosts in one list, the Tailscale tab's rows
 * with their way. Add, and a PC typed at the foot, open Add PC with that host filled in and Add it to my account
 * ticked, which reaches that PC's own Ovis over SSH, offers to install it, and adds it to the account
 * (docs/account.md "Adding a PC over SSH"). A PC in the account, here already or with an older Ovis says so instead.
 */
export function ReachablePcList({ found: { rows, failed, withheld, rowState, saved, retry }, accountPcs, onAddPc }: {
  found: FoundPcs; accountPcs: ReadonlySet<string>; onAddPc: (preset?: AddPcPreset) => void;
}) {
  const t = useT();
  const id = useId();
  const [typed, setTyped] = useState("");
  // another PC's https address is no SSH address: the add over SSH cannot take it (the SSH tab's Add by address can)
  const [notSsh, setNotSsh] = useState(false);
  const host = typed.trim();
  const way: Record<ReachablePc["way"], string> = { tailscale: "Tailscale", ssh_config: t("SSH config") };
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (host === "") return;
    if (OVIS_ADDRESS.test(host)) { setNotSsh(true); return; }
    onAddPc({ destination: host });
  };
  return (
    <section className="connect-reachable flex flex-col gap-3 pt-3 border-t border-border">
      <p className="settings-description">{t("Other PCs this PC can reach. Add goes in over SSH, installs Ovis there if it is missing, and adds it to your account.")}</p>
      {rows === null ? <p className="settings-hint" role="status">{t("Looking for PCs…")}</p>
        : rows.length > 0 && (
          <ul className="connect-found-list connect-reach-list flex flex-col m-0 p-0 list-none">
            {rows.map((pc) => {
              const state = rowState(pc, accountPcs);
              // a PC saved here that is not in the account is added on that same PC, never as a second one
              const here = state === "open" ? saved(pc) : undefined;
              return (
                <li key={pc.key} className="connect-found-row grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 min-h-[var(--row-h)] py-2" data-reachable-state={state}>
                  <span className="connect-found-name col-start-1 row-start-1 min-w-0 text-text-strong font-medium [overflow-wrap:anywhere]">{pc.name}</span>
                  <span className="connect-found-detail col-span-2 row-start-2 min-w-0 text-text-dim text-sm overflow-visible [text-overflow:clip] whitespace-normal break-words">{way[pc.way]} · {atDots(pc.address)}</span>
                  {state === "in-account" ? <span className="connect-found-added col-start-2 row-start-1 justify-self-end ms-0 inline-flex flex-none items-center gap-1 text-status-done text-sm [&_svg]:w-[14px] [&_svg]:h-[14px]"><Check aria-hidden="true" />{t("In your account")}</span>
                    : state === "added" ? <span className="connect-found-added col-start-2 row-start-1 justify-self-end ms-0 inline-flex flex-none items-center gap-1 text-status-done text-sm [&_svg]:w-[14px] [&_svg]:h-[14px]"><Check aria-hidden="true" />{t("Added")}</span>
                    : state === "outdated" ? <span className="settings-hint col-start-2 row-start-1 justify-self-end ms-0 max-w-[16em] text-end">{t("Update Ovis on that PC to 0.5 first.")}</span>
                    : <button type="button" className="btn col-start-2 row-start-1 justify-self-end ms-0" disabled={state === "waiting"} aria-label={`${t("Add")} ${pc.name}`} onClick={() => onAddPc({ destination: pc.destination, name: pc.name, ...(here === undefined ? {} : { machine_id: here.id }) })}>{t("Add")}</button>}
                </li>
              );
            })}
          </ul>
        )}
      <FoundPcsTrouble failed={failed} withheld={withheld} retry={retry} />
      <form className="connect-ssh-form flex flex-col gap-2" onSubmit={add}>
        <label className="settings-label" htmlFor={`${id}-host`}>{t("A PC not in the list")}</label>
        <div className="connect-ssh-field flex gap-2 [&>.input]:flex-1 [&>.input]:min-w-0">
          <input id={`${id}-host`} className="input" type="text" value={typed} placeholder="user@host" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-invalid={notSsh || undefined} aria-describedby={notSsh ? `${id}-not-ssh` : undefined} onChange={(event) => { setNotSsh(false); setTyped(event.target.value); }} />
          <button type="submit" className="btn" disabled={host === ""}>{t("Add")}</button>
        </div>
        {notSsh && <p className="settings-hint" id={`${id}-not-ssh`} role="alert">{t("Enter an SSH address, such as user@host.")}</p>}
      </form>
    </section>
  );
}

function addressFailureText(t: ReturnType<typeof useT>, error: unknown): string {
  const code = error instanceof ApiError && typeof error.code === "string" && error.code.startsWith("address_pc_") ? error.code.slice("address_pc_".length) : null;
  const failure: AddressPcFailure | undefined = ADDRESS_PC_FAILURES.find((known) => known === code);
  switch (failure) {
    case "address": return t("Enter only that PC's Ovis address, starting with https://");
    case "target": return t("That address cannot be another PC's Ovis.");
    case "code": return t("Type the six-digit code that PC shows.");
    case "wrong_code": return t("That code is wrong, spent or expired. Show a new code on that PC and type it.");
    case "waiting": return t("That PC refuses codes for a while after wrong ones. Wait a minute, then try again.");
    case "unreachable": return t("No PC answered at that address. Check it, and that Ovis runs there.");
    case "not_ovis": return t("No Ovis that pairs devices answered at that address. Update Ovis there, or check the address.");
    case "added": return t("That PC is already added.");
    case "self": return t("That address is this PC's own Ovis.");
    case undefined:
    default: return t("That PC could not be added. Try again.");
  }
}

/**
 * A PC typed in, the dialog's one field for it (the SSH tab's): an SSH alias, user@host or a tailnet name opens Add PC
 * with it (the host's fingerprint first); another PC's https address opens AddressPcForm with it, where the code that PC
 * shows is typed. Add by address, a text link under the field, opens that form empty.
 */
function TypedPcForm({ onAddPc, onConnectMachine }: { onAddPc: (preset?: AddPcPreset) => void; onConnectMachine: (machine: Machine) => void }) {
  const t = useT();
  const id = useId();
  const [typed, setTyped] = useState("");
  // the address form, once opened: with the address it opens on (an https address typed in the field moves there)
  const [byAddress, setByAddress] = useState<string | null>(null);
  const address = typed.trim();
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (address === "") return;
    if (OVIS_ADDRESS.test(address)) { setByAddress(address); setTyped(""); return; }
    onAddPc({ destination: address });
  };
  return (
    <>
      <form className="connect-ssh-form flex flex-col gap-2" onSubmit={add}>
        <label className="settings-label" htmlFor={`${id}-address`}>{t("Add another PC from this one")}</label>
        <div className="connect-ssh-field flex gap-2 [&>.input]:flex-1 [&>.input]:min-w-0">
          <input id={`${id}-address`} className="input" type="text" value={typed} placeholder="user@host" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" aria-describedby={address === "" ? undefined : `${id}-kind`} onChange={(event) => setTyped(event.target.value)} />
          <button type="submit" className="btn" disabled={address === ""}>{t("Connect")}</button>
        </div>
        {address !== "" && !OVIS_ADDRESS.test(address) && <p className="settings-hint" id={`${id}-kind`} role="status" data-address-kind="ssh">{t("An SSH address: Connect checks that PC's fingerprint first.")}</p>}
      </form>
      <button type="button" className="connect-address-link self-start min-h-[var(--touch-target)] p-0 bg-transparent border-0 text-sm text-text-dim underline [text-underline-offset:0.15em] cursor-pointer hover:text-text-strong" aria-expanded={byAddress !== null} aria-controls={`${id}-by-address`} onClick={() => setByAddress((open) => open === null ? "" : null)}>{t("Add by address")}</button>
      {byAddress !== null && <AddressPcForm key={byAddress} id={`${id}-by-address`} initial={byAddress} onConnectMachine={onConnectMachine} />}
    </>
  );
}

/**
 * SSH: its one field (TypedPcForm) takes an SSH alias, user@host or a tailnet name, or another PC's Ovis by its https
 * address and the code that PC shows. Under it the hosts of this PC's ssh config and the PCs saved in herdr, one press
 * each. A list that could not be read is the Tailscale tab's to say and to read again: the field needs none.
 */
export function SshTab({ found: { found, stateOf }, machines, onAddPc, onConnectMachine }: { found: FoundPcs; machines: readonly Machine[]; onAddPc: (preset?: AddPcPreset) => void; onConnectMachine: (machine: Machine) => void }) {
  const t = useT();
  const saved = machines.filter((machine) => machine.herdr_profile_id !== undefined && machine.action_required === "connect");
  const hosts = (found?.filter((pc) => pc.source === "ssh_config") ?? []).map((pc) => ({ pc, state: stateOf(pc) }));
  const outdated = hosts.filter(({ state }) => state === "outdated").map(({ pc }) => pc.name);
  return (
    <>
      <TypedPcForm onAddPc={onAddPc} onConnectMachine={onConnectMachine} />
      {(saved.length > 0 || hosts.length > 0) && (
        <section className="connect-picks flex flex-col gap-2" aria-label="ssh config">
          <p className="settings-label">ssh config</p>
          <div className="connect-picks-list flex flex-wrap gap-2">
            {saved.map((machine) => <button key={`herdr:${machine.id}`} type="button" className="btn" title={machine.target?.destination} onClick={() => onConnectMachine(machine)}>{machine.name}</button>)}
            {hosts.map(({ pc, state }) => state === "added"
              ? <span key={pc.destination} className="connect-found-added inline-flex flex-none items-center gap-1 text-status-done text-sm [&_svg]:w-[14px] [&_svg]:h-[14px]" data-pick-state={state}><Check aria-hidden="true" />{pc.name} · {t("Added")}</span>
              : <button key={pc.destination} type="button" className="btn" disabled={state !== "open"} data-pick-state={state} title={pc.detail ?? undefined}
                  onClick={() => onAddPc({ destination: pc.destination, name: pc.name })}>{pc.name}</button>)}
          </div>
          {outdated.length > 0 && <p className="settings-hint">{outdated.join(", ")}: {t("Update Ovis on that PC to 0.5 first.")}</p>}
        </section>
      )}
      {found === null && <p className="settings-hint" role="status">{t("Looking for PCs…")}</p>}
    </>
  );
}

/**
 * Add by address: another PC's Ovis by its https address takes the six-digit code that PC shows and opens it in this
 * window once this PC's server paired with it (apps/host/services/machines/address-pc.ts); the code stays in its input alone.
 */
function AddressPcForm({ id, initial, onConnectMachine }: { id: string; initial: string; onConnectMachine: (machine: Machine) => void }) {
  const t = useT();
  const [typed, setTyped] = useState(initial);
  const [adding, setAdding] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  // a second press before the first one's render would spend the same code twice
  const pairing = useRef(false);
  // what the pairing in flight was asked for: its answer is dropped once the address changes or the tab closes
  const asked = useRef<string | null>(null);
  useEffect(() => () => { asked.current = null; }, []);
  // the code admits whoever holds it: it is typed only where it cannot cross the network in clear (as an SSH password)
  const secretAllowed = window.isSecureContext;
  const address = typed.trim();
  const add = (event: FormEvent) => {
    event.preventDefault();
    const code = codeRef.current;
    if (address === "" || code === null || pairing.current || !secretAllowed) return;
    pairing.current = true;
    asked.current = address;
    setAdding(true);
    setFailure(null);
    const current = () => asked.current === address;
    void addAddressPc(address, code.value.replace(/\s/g, "")).then(({ machine }) => {
      if (!current()) return;
      code.value = "";
      if (machine && typeof machine.id === "string") onConnectMachine(machine); else setFailure(t("That PC could not be added. Try again."));
    }, (error: unknown) => { if (current()) setFailure(addressFailureText(t, error)); })
      .finally(() => { pairing.current = false; setAdding(false); });
  };
  return (
    <form id={id} className="connect-ssh-form connect-address-form flex flex-col gap-2" onSubmit={add}>
      <label className="settings-label" htmlFor={`${id}-input`}>{t("PC address")}</label>
      <input id={`${id}-input`} className="input" type="url" inputMode="url" value={typed} placeholder="https://my-pc.example.com" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoFocus onChange={(event) => {
        // a code typed for one PC is never sent to another
        if (codeRef.current) codeRef.current.value = "";
        asked.current = null;
        setFailure(null);
        setTyped(event.target.value);
      }} />
      <label className="settings-label" htmlFor={`${id}-code`}>{t("Pairing code")}</label>
      <div className="connect-ssh-field flex gap-2 [&>.input]:flex-1 [&>.input]:min-w-0">
        <input ref={codeRef} id={`${id}-code`} className="input connect-address-code" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="000000" required pattern="\d{3} ?\d{3}" spellCheck={false} disabled={adding || !secretAllowed} />
        <button type="submit" className="btn" disabled={address === "" || adding || !secretAllowed}>{t("Connect")}</button>
      </div>
      <p className="settings-hint" data-address-kind="ovis">{t("The code is on that PC under Pair with a code.")}</p>
      {!secretAllowed && <p className="settings-hint">{t("Needs HTTPS or localhost.")}</p>}
      {failure !== null && <p className="settings-hint" role="alert">{failure}</p>}
    </form>
  );
}

/** What pairing a device without signing in can offer on this page; `any` is false when it offers nothing. */
export interface LocalWays {
  /** the address a phone opens, as a QR code */
  address: string | null;
  /** this PC's Tailscale is one step from giving a phone an address: the step to show (owner's page of this PC only) */
  tailscaleStep: Extract<PhonePlan, { kind: "missing" | "stopped" | "command" }> | null;
  /**
   * a six-digit code: with a QR code where the page knows an address a phone opens, else typed where this PC's Ovis is
   * open another way (Portal, a proxy, another PC adding it by its address)
   */
  code: boolean;
  portal: boolean;
  any: boolean;
}

/**
 * The ways to pair a device without signing in: an address a phone opens, the pairing code, Portal, and with no
 * address the one Tailscale step that would make one.
 */
export function localWays({ plan, readOnly, canPair, portal }: { plan: PhonePlan; readOnly: boolean; canPair: boolean; portal: PortalStatus | null }): LocalWays {
  const shell = inRelayShell();
  const address = plan.kind === "here" || plan.kind === "served" ? plan.url : null;
  const tailscaleStep = address === null && !readOnly && !shell && (plan.kind === "missing" || plan.kind === "stopped" || plan.kind === "command") ? plan : null;
  const code = canPair && !readOnly;
  const portalShown = portal?.supported === true && (portal.phase !== "idle" || (portal.usable && portal.blocked === null));
  return { address, tailscaleStep, code, portal: portalShown, any: address !== null || tailscaleStep !== null || code || portalShown };
}

/**
 * Pair with a code: the six-digit code a device types where it opens this PC's Ovis (its Tailscale address, Portal, a
 * proxy, another PC adding this one by its https address). Made on a press, as the relay tab opens by itself.
 */
function PairByCode({ shared, phone }: { shared: MutableRefObject<SharedCode>; phone: boolean }) {
  const t = useT();
  return (
    <section className="connect-section flex flex-col gap-2 [.connect-section+&]:pt-3 [.connect-section+&]:border-t [.connect-section+&]:border-border" aria-label={t("Pair with a code")} data-testid="pair-with-code">
      <p className="settings-label">{t("Pair with a code")}</p>
      <CodeRoute pairUrl={null} startAtOnce={false} shared={shared} phone={phone} compact />
    </section>
  );
}

/** where the guide says how to install Portal and run it with a token (docs/guide.md) */
const PORTAL_HELP = "https://github.com/ovis-sh/ovis/blob/main/docs/guide.md#behind-a-reverse-proxy";

/**
 * Portal at the foot of the SSH tab, always: one row. Where it can run, its controls (PortalPanel) behind Settings; where it
 * cannot (not installed, too old, or no token here), one line why and the guide's way to it, and nothing to press.
 */
function PortalRow({ readOnly, status }: { readOnly: boolean; status: PortalStatus }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const id = useId();
  const ready = status.phase !== "idle" || (status.usable && status.blocked === null);
  if (!ready) {
    const [line, link] = !status.usable
      ? [status.version === null ? t("Portal is not installed on this PC.") : t("Update Portal on this PC to {version} or later.", { version: status.min_version }), t("How to install")]
      : [status.blocked === "serve_only" ? t("Portal is off while only tailscale serve may reach this PC.") : t("Portal needs an access token on this PC."), t("How to set up")];
    return (
      <section className="connect-section connect-portal flex flex-col gap-2 pt-3 border-t border-border" aria-label="Portal" data-testid="portal-row">
        <div className="connect-portal-row flex items-center gap-2 min-w-0">
          <span className="settings-label">Portal</span>
          <span className="settings-hint connect-portal-state flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{line}</span>
          <ExternalLink kind="link" className="settings-link connect-portal-help" href={PORTAL_HELP}>{link}</ExternalLink>
        </div>
      </section>
    );
  }
  return (
    <section className="connect-section connect-portal flex flex-col gap-2 pt-3 border-t border-border" aria-label="Portal" data-testid="portal-row">
      <div className="connect-portal-row flex items-center gap-2 min-w-0">
        <span className="settings-label">Portal</span>
        <span className="settings-hint connect-portal-state flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{status.url ?? (status.phase === "idle" ? t("Not running") : t("Starting…"))}</span>
        <button type="button" className="btn" aria-expanded={open} aria-controls={id} onClick={() => setOpen((shown) => !shown)}>{t("Settings")}</button>
      </div>
      {open && <div id={id}><PortalPanel readOnly={readOnly} /></div>}
    </section>
  );
}

/** With no way to add a PC on this page (a phone's page, the hosted shell, a device that only watches), what pairs a device without signing in. */
function LocalWay({ pairUrl, readOnly, local, phone, platform, onAccess }: { pairUrl: string | null; readOnly: boolean; local: LocalWays; phone: boolean; platform: string | undefined; onAccess: (access: RemoteAccess) => void }) {
  const t = useT();
  if (!local.any) return <p className="settings-description">{t("Open Ovis on the PC itself to add a connection.")}</p>;
  // the hosted shell's page is no address of this PC: its code is typed, as before
  const codeUrl = inRelayShell() ? null : pairUrl;
  const sectionClass = "connect-section flex flex-col gap-2 [.connect-section+&]:pt-3 [.connect-section+&]:border-t [.connect-section+&]:border-border";
  return (
    <>
      {local.address !== null && (
        <section className={sectionClass} aria-label="Tailscale">
          <p className="settings-label">Tailscale</p>
          <PhonePanel url={local.address} phone={phone} />
        </section>
      )}
      {local.tailscaleStep !== null && (
        <section className={sectionClass} aria-label="Tailscale" data-tailscale={local.tailscaleStep.kind}>
          <p className="settings-label">Tailscale</p>
          <TailscaleStep step={local.tailscaleStep} platform={platform} onAccess={onAccess} />
        </section>
      )}
      {local.code && (
        <section className={sectionClass} aria-label={t("Pairing code")}>
          <p className="settings-label">{t("Pairing code")}</p>
          {codeUrl === null && <p className="settings-description">{t("Type it on the other device where it opens this PC's Ovis: at its Portal address, through a proxy, or from another PC adding this one by its address.")}</p>}
          {/* the hosted shell makes its code on a press: opening the sheet there asks the PC for nothing */}
          <CodeRoute pairUrl={codeUrl} startAtOnce={!inRelayShell()} phone={phone} compact />
        </section>
      )}
      {local.portal && (
        <section className={sectionClass} aria-label="Portal">
          {/* the hosted shell is no local window of this PC: its Portal controls stay read-only there */}
          <PortalPanel readOnly={readOnly || inRelayShell()} />
        </section>
      )}
    </>
  );
}

const tailscaleStepKind = (plan: PhonePlan): boolean => plan.kind === "missing" || plan.kind === "stopped" || plan.kind === "command";

/**
 * While `active` (a Tailscale step is on screen), reads this PC's Tailscale again every TAILSCALE_POLL_MS and whenever
 * the window comes back to the front, so turning Tailscale on or signing in moves the step on with nothing else to do.
 * It stops when the step is gone or the dialog closes.
 */
function useTailscaleWatch(active: boolean, onAccess: (access: RemoteAccess) => void) {
  useEffect(() => {
    if (!active) return;
    let live = true;
    const read = () => { fetchRemoteAccess().then((access) => { if (live) onAccess(access); }, () => undefined); };
    const timer = window.setInterval(read, TAILSCALE_POLL_MS);
    window.addEventListener("focus", read);
    return () => { live = false; window.clearInterval(timer); window.removeEventListener("focus", read); };
  }, [active, onAccess]);
}

/**
 * The one Tailscale step that would give a phone an address, each one press with no terminal: get Tailscale (its
 * download for this PC's platform), open the Tailscale app to turn it on and sign in (macOS and Windows; Linux has no
 * app, so one line says so), or have this PC's server serve Ovis on the tailnet. Only a serve Tailscale refused shows
 * the command, as the way left.
 */
function TailscaleStep({ step, platform, onAccess }: { step: NonNullable<LocalWays["tailscaleStep"]>; platform: string | undefined; onAccess: (access: RemoteAccess) => void }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ operator: boolean; ownerUnknown: boolean } | null>(null);
  const [noApp, setNoApp] = useState(false);
  if (step.kind === "missing") return (
    <>
      <p className="settings-description">{t("Tailscale isn't installed.")}</p>
      <div className="phone-actions flex gap-2"><ExternalLink kind="link" className="btn" href={TAILSCALE_DOWNLOADS[platform ?? ""] ?? TAILSCALE_DOWNLOAD}>{t("Get Tailscale")}</ExternalLink></div>
    </>
  );
  if (step.kind === "stopped") {
    if (noApp || (platform !== "darwin" && platform !== "win32")) return <p className="settings-description">{t("Turn on Tailscale and sign in.")}</p>;
    const open = () => {
      setBusy(true);
      void openTailscaleApp().catch(() => false).then((opened) => { setBusy(false); if (!opened) setNoApp(true); });
    };
    return (
      <>
        <p className="settings-description">{t("Tailscale on this PC is off or not signed in.")}</p>
        <div className="phone-actions flex gap-2"><button type="button" className="btn" disabled={busy} onClick={open}>{t("Open Tailscale")}</button></div>
      </>
    );
  }
  const serve = () => {
    setBusy(true);
    setRefused(null);
    void serveOnTailscale().catch(() => ({ ok: false as const, code: null, operator: false })).then((answer) => {
      setBusy(false);
      if (answer.ok) onAccess(answer.access);
      else setRefused({ operator: answer.operator, ownerUnknown: answer.code === "tailscale_owner_unknown" });
    });
  };
  return (
    <>
      <p className="settings-description">{t("Tailscale is on, but Ovis is not open at a Tailscale address yet.")}</p>
      <div className="phone-actions flex gap-2">
        <button type="button" className="btn" disabled={busy} aria-busy={busy} onClick={serve}>{busy ? t("Opening…") : t("Open with Tailscale")}</button>
      </div>
      {/* this PC's Tailscale login is not known: no serve, and no command that would serve it anyway */}
      {refused?.ownerUnknown === true && <p className="settings-description" role="status" data-testid="tailscale-owner-unknown">{t("This PC's Tailscale login can't be confirmed, so it can't be opened. Check the sign-in in the Tailscale app.")}</p>}
      {refused !== null && !refused.ownerUnknown && (
        <div data-testid="tailscale-serve-refused">
          <p className="settings-description" role="status">{t("Tailscale didn't allow it. Run this once on this PC:")}</p>
          <CommandToCopy command={step.command} />
          {refused.operator && (
            <>
              <p className="settings-hint">{t("Or allow it once, then press Open with Tailscale again:")}</p>
              <CommandToCopy command={TAILSCALE_OPERATOR} />
            </>
          )}
        </div>
      )}
    </>
  );
}

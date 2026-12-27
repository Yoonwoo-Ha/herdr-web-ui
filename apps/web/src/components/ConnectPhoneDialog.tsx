import { useEffect, useId, useRef, useState, type FormEvent, type MutableRefObject } from "react";
import { X } from "lucide-react";

import "./ConnectPhoneDialog.css";
import "./DevicesPanel.css";
import { segmentedClasses } from "./ui/segmented.ts";
import { ADDRESS_PC_FAILURES, PC_CODE, type AddressPcFailure, type Machine } from "../../../../packages/protocol/machines.ts";
import { type AccountProvider } from "../../../../packages/account/store.ts";
import { type PcAccountStatus } from "../lib/account/join.ts";
import type { AddConnectionTab } from "../lib/addConnectionRequest.ts";
import { ACCOUNT_QR_WATCH_EVENT, accountQrNoticeWaiting } from "../lib/accountQrWatch.ts";
import { addAddressPc, fetchRemoteAccess, openTailscaleApp, serveOnTailscale } from "../lib/api.ts";
import { ApiError } from "@ovis/sdk/host";
import { useT } from "../lib/i18n.ts";
import { tailscalePlan, type PhonePlan } from "../../../../next/bridge/lib/phone.ts";
import { useIntervalRead } from "../lib/useIntervalRead.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { inRelayShell, type RelayState } from "../lib/useRelay.ts";
import type { PairedDevice } from "../../../../packages/protocol/access.ts";
import type { RemoteAccess } from "../../../../packages/protocol/protocol.ts";
import { CommandToCopy } from "./CommandToCopy.tsx";
import { RelayTab, type RelayAccount } from "./ConnectPhoneRelayTab.tsx";
import { PhonePanel } from "./PhonePanel.tsx";
import { SettingsQuery } from "./SettingsControls.tsx";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { TOUCH_QUERY, type SharedCode, CodeRoute } from "./ConnectPhoneParts.tsx";
import { UiDialog, UiDialogBody, UiDialogHeader } from "./ui/Dialog.tsx";

/**
 * The ways to connect are the tabs (the relay, a typed address): each adds a PC its own way. What a phone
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

const PHONE_QUERY = "(pointer: coarse), (max-width: 768px)";

export const relayOffered = (relay: RelayState): boolean => !relay.unsupported && relay.status !== null && !inRelayShell();

/**
 * the relay's first state is still on its way on a page that may offer it: the tab may come, so nothing is drawn in its
 * stead. A read that failed is no longer pending, so a relay that never answers leaves the account card in place.
 */
export const relayPending = (relay: RelayState): boolean => !relay.unsupported && relay.status === null && !relay.readFailed && !inRelayShell();

/**
 * The relay's tab is the owner's on a direct page of a PC that has the relay; Address adds another PC's Ovis by its https
 * address, the owner's on a page of this PC (not the hosted shell, not a device that only watches).
 */
export function connectTabs({ relay, readOnly }: { relay: RelayState; readOnly: boolean }): ConnectTab[] {
  if (readOnly) return [];
  return [...(relayOffered(relay) ? ["relay" as const] : []), ...(inRelayShell() ? [] : ["address" as const])];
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
  /** what Tailscale alone offers a phone (tailscalePlan), for the Address tab; `plan` when omitted */
  tailscale?: PhonePlan;
  /** the platform this PC's server reports (RemoteAccess.platform): which Tailscale download and app this PC takes */
  platform?: string | undefined;
  pairUrl: string | null;
  relay: RelayState;
  /** a watching device: it reads, and starts nothing */
  readOnly: boolean;
  /** turning the relay on closes the open device gate */
  closesGate: boolean;
  /** a device in through the relay may be one the PC lets start no pairing code (startsCodes) */
  canPair: boolean;
  signedIn: boolean;
  accountId?: string | null;
  /** how this page is signed in: the relay tab's QR code for a PC in this account opens that sign-in on the phone */
  provider?: AccountProvider | null;
  /** Signed in, with this PC in that account and its relay on: a new device connects by signing in. */
  joinBySignIn: boolean;
  account: RelayAccount | null;
  machines: readonly Machine[];
  onConnectMachine: (machine: Machine) => void;
  /** this PC's own window, signed in to the account this PC is in (ownWindowOfAccount): the relay tab's top pairs from here too */
  ownWindow?: boolean;
  /**
   * The relay tab's QR code may put this PC in an account, and the dialog then says which and by which device, and asks
   * about a device nobody vouched for: while that can still come, or is on screen, a device that pairs does not close
   * the dialog (`held`).
   */
  onPairingHeld?: (held: boolean) => void;
  onRevokedAll?: () => void;
  onClose: () => void;
}

export function ConnectPhoneDialog({ asked = null, plan: givenPlan, tailscale: givenTailscale = givenPlan, platform: givenPlatform, pairUrl, relay, readOnly, closesGate, canPair, signedIn, accountId = null, provider = null, joinBySignIn, account, machines, onConnectMachine, ownWindow = false, pcAddFromAccount, onAccountSetup, onPairingHeld, onRevokedAll, onClose }: ConnectPhoneDialogProps) {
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
  const tabs = connectTabs({ relay, readOnly });
  const hasAccount = account !== null;
  // until a tab is picked, the opening one follows the tabs as they arrive (the relay's state comes a moment later)
  const [chosen, setChosen] = useState<ConnectTab | null>(() => asked ?? (accountQrNoticeWaiting() && hasAccount ? "relay" : null));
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
  const label: Record<ConnectTab, string> = { relay: t("Ovis relay"), address: t("Address") };
  const local = localWays({ plan, readOnly, canPair });
  // the one step this PC's own Tailscale still needs, at the top of the Address tab
  const tailnetStep = localWays({ plan: tailscale, readOnly, canPair }).tailscaleStep;
  // the dialog's one six-digit code, kept while the view that shows it changes (Pair with a code, the relay tab's top)
  const sharedCode = useRef<SharedCode>({ code: null, wanted: false });
  // the six-digit code a device types where it opens this PC's Ovis: under the relay tab, else under Address. Where the
  // relay tab's top offers it beside the account QR code (AccountQr `pairHere`: online, this PC's relay ID known, and
  // not on a touch screen, which is shown no QR code), that is its one place
  const codeTab: ConnectTab = tabs.includes("relay") ? "relay" : "address";
  const pairHere = ownWindow && tabs.includes("address");
  const codeOnTop = !touch && pairHere && relay.status?.phase === "online" && relay.status.blocked === null
    && machines.some((machine) => machine.kind === "local" && machine.server_id !== undefined);
  const pairByCode = local.code && <PairByCode shared={sharedCode} phone={phone} />;
  useTailscaleWatch(!waiting && ((tab === "address" && tailnetStep !== null) || (tab === null && local.tailscaleStep !== null)), setFresh);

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
          {tab === null && !waiting && <LocalWay pairUrl={pairUrl} local={local} phone={phone} platform={platform} onAccess={setFresh} />}
          {opened.current.has("address") && tabs.includes("address") && (
            <div className="connect-tab flex flex-col gap-3 min-w-0 [&_p]:m-0 [&[hidden]]:hidden" data-tab-panel="address" hidden={tab !== "address"}>
              {tailnetStep !== null && <div className="connect-tailscale-step flex flex-col gap-2 pb-3 border-b border-border" data-tailscale={tailnetStep.kind}><TailscaleStep step={tailnetStep} platform={platform} onAccess={setFresh} /></div>}
              <AddressPcForm onConnectMachine={onConnectMachine} />
              {codeTab === "address" && pairByCode}
            </div>
          )}
          {opened.current.has("relay") && tabs.includes("relay") && (
            <div className="connect-tab flex flex-col gap-3 min-w-0 [&_p]:m-0 [&[hidden]]:hidden" data-tab-panel="relay" hidden={tab !== "relay"}>
              <RelayTab relay={relay} closesGate={closesGate} signedIn={signedIn} accountId={accountId} provider={provider} joinBySignIn={joinBySignIn} account={account} phone={phone}
                pcAddFromAccount={pcAddFromAccount} onAccountSetup={onAccountSetup}
                active={tab === "relay"} onPairingHeld={onPairingHeld} onRevokedAll={onRevokedAll} machines={machines} onConnectMachine={onConnectMachine} ownWindow={pairHere} pairShared={sharedCode} />
              {codeTab === "relay" && !codeOnTop && pairByCode}
            </div>
          )}
        </UiDialogBody>
      </UiDialog>
    </SettingsQuery.Provider>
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
    case "no_answer": return t("That PC did not answer. A code works once, for ten minutes: make a new one there, and see that both PCs are online.");
    case "no_way": return t("This PC cannot use such a code. Add the other one by its https address.");
    case undefined:
    default: return t("That PC could not be added. Try again.");
  }
}

/**
 * Add by address: another PC's Ovis by its https address takes the six-digit code that PC shows and opens it in this
 * window once this PC's server paired with it (apps/host/services/machines/address-pc.ts); the code stays in its input alone.
 */
function AddressPcForm({ onConnectMachine }: { onConnectMachine: (machine: Machine) => void }) {
  const t = useT();
  const id = useId();
  const [typed, setTyped] = useState("");
  const [adding, setAdding] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  // a second press before the first one's render would spend the same code twice
  const pairing = useRef(false);
  // what the pairing in flight was asked for: its answer is dropped once the address changes or the tab closes
  const asked = useRef<string | null>(null);
  useEffect(() => () => { asked.current = null; }, []);
  // the code admits whoever holds it: it is typed only where it cannot cross the network in clear
  const secretAllowed = window.isSecureContext;
  const address = typed.trim();
  // the code that a PC shows for another one has the six digits in it
  const whole = address.startsWith(PC_CODE);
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
    <form className="connect-address-form flex flex-col gap-2" onSubmit={add}>
      <p className="settings-description">{t("Add another PC from this one")}</p>
      <label className="settings-label" htmlFor={`${id}-input`}>{t("PC address")}</label>
      <input id={`${id}-input`} className="input" type="url" inputMode="url" value={typed} placeholder="https://my-pc.example.com" autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(event) => {
        // a code typed for one PC is never sent to another
        if (codeRef.current) codeRef.current.value = "";
        asked.current = null;
        setFailure(null);
        setTyped(event.target.value);
      }} />
      <label className="settings-label" htmlFor={`${id}-code`} hidden={whole}>{t("Pairing code")}</label>
      <div className="connect-address-field flex gap-2 [&>.input]:flex-1 [&>.input]:min-w-0">
        <input ref={codeRef} id={`${id}-code`} className="input connect-address-code" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={7} placeholder="000000" hidden={whole} required={!whole} pattern="\d{3} ?\d{3}" spellCheck={false} disabled={adding || !secretAllowed} />
        <button type="submit" className="btn" disabled={address === "" || adding || !secretAllowed}>{t("Connect")}</button>
      </div>
      {!whole && <p className="settings-hint" data-address-kind="ovis">{t("The code is on that PC under Pair with a code.")}</p>}
      {!secretAllowed && <p className="settings-hint">{t("Needs HTTPS or localhost.")}</p>}
      {failure !== null && <p className="settings-hint" role="alert">{failure}</p>}
    </form>
  );
}

/**
 * Whether a PC lets the device that asks through the relay start a pairing code: one in an account takes it only from a
 * device paired there and linked to that account (`own`, its row there), never from one that account's list let in, as a
 * phone that signed in is (device-requests.ts). A row not known yet counts as yes, and the PC then answers.
 */
export function startsCodes(own: Pick<PairedDevice, "through_account" | "account"> | undefined, pcAccount: string | null): boolean {
  return own === undefined || (own.through_account !== true && (pcAccount === null || own.account === pcAccount));
}

/** What pairing a device without signing in can offer on this page; `any` is false when it offers nothing. */
export interface LocalWays {
  /** the address a phone opens, as a QR code */
  address: string | null;
  /** this PC's Tailscale is one step from giving a phone an address: the step to show (owner's page of this PC only) */
  tailscaleStep: Extract<PhonePlan, { kind: "missing" | "stopped" | "command" }> | null;
  /**
   * a six-digit code: with a QR code where the page knows an address a phone opens, else typed where this PC's Ovis is
   * open another way (a proxy, another PC adding it by its address)
   */
  code: boolean;
  any: boolean;
}

/**
 * The ways to pair a device without signing in: an address a phone opens, the pairing code, and with no
 * address the one Tailscale step that would make one.
 */
export function localWays({ plan, readOnly, canPair }: { plan: PhonePlan; readOnly: boolean; canPair: boolean }): LocalWays {
  const shell = inRelayShell();
  const address = plan.kind === "here" || plan.kind === "served" ? plan.url : null;
  const tailscaleStep = address === null && !readOnly && !shell && (plan.kind === "missing" || plan.kind === "stopped" || plan.kind === "command") ? plan : null;
  const code = canPair && !readOnly;
  return { address, tailscaleStep, code, any: address !== null || tailscaleStep !== null || code };
}

/**
 * Pair with a code: the six-digit code a device types where it opens this PC's Ovis (its Tailscale address, a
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

/** With no way to add a PC on this page (a phone's page, the hosted shell, a device that only watches), what pairs a device without signing in. */
function LocalWay({ pairUrl, local, phone, platform, onAccess }: { pairUrl: string | null; local: LocalWays; phone: boolean; platform: string | undefined; onAccess: (access: RemoteAccess) => void }) {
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
          {codeUrl === null && <p className="settings-description">{t("Type it on the other device where it opens this PC's Ovis: through a proxy, or from another PC adding this one by its address.")}</p>}
          {/* the hosted shell makes its code on a press: opening the sheet there asks the PC for nothing */}
          <CodeRoute pairUrl={codeUrl} startAtOnce={!inRelayShell()} phone={phone} compact />
        </section>
      )}
    </>
  );
}

const tailscaleStepKind = (plan: PhonePlan): boolean => plan.kind === "missing" || plan.kind === "stopped" || plan.kind === "command";

/**
 * While `active` (a Tailscale step is on screen), reads this PC's Tailscale again every TAILSCALE_POLL_MS and whenever
 * the window comes back to the front, so turning Tailscale on or signing in moves the step on with nothing else to do.
 * It stops when the step is gone or the dialog closes, and rests while the page is hidden.
 */
function useTailscaleWatch(active: boolean, onAccess: (access: RemoteAccess) => void) {
  const [fronted, setFronted] = useState(0);
  useEffect(() => {
    if (!active) return;
    const front = () => setFronted((times) => times + 1);
    window.addEventListener("focus", front);
    return () => window.removeEventListener("focus", front);
  }, [active]);
  useIntervalRead(active ? fetchRemoteAccess : null, TAILSCALE_POLL_MS, onAccess, fronted);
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

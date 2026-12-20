import { isRemoteRosterPc } from "../lib/relay/pcSession.ts";
import { rowOnline, rowSessionUp, type PcRow } from "../lib/relay/pcRow.ts";
import { CheckOpenAgain, AddBack, useLinkPcs, useMachineRow, usePagePcs } from "./PagePcs.tsx";
import { pcRemovalReason, pcRouteText, pcWordText } from "./relayPcState.tsx";
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download, EyeOff, Pencil, Plug, Plus, RefreshCw, Trash2, Unplug } from "lucide-react";

import type { AddPcPreset } from "../lib/actions.ts";
import { useInstallPrompt } from "../lib/install.ts";
import { changePc, inNativeApp } from "../lib/nativeApp.ts";
import { demoBuild } from "../lib/demo.ts";
import { loadSavedPcs } from "../lib/relay/savedPcs.ts";
import { failureText, inRelayShell, useRelay, type RelayState } from "../lib/useRelay.ts";
import { serverIdOfPath, shellMode } from "../lib/shellMode.ts";
import { useSettings } from "../lib/settings.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { ListReason } from "./ListReason.tsx";
import { SettingsFold, SettingsGroup, SettingsQuery, SettingsRow, Toggle } from "./SettingsControls.tsx";
import { PcLoadSetting } from "./MachineStats.tsx";
import { pairedPc, type Machine, type MachineSettings } from "../../../../packages/protocol/machines.ts";
import { canHideMachine, isMachineShown, setHiddenMachines, useHiddenMachines, withMachineHidden } from "../lib/hiddenMachines.ts";
import { fetchRemoteAccess, requestRelayOffer, machineRequest } from "../lib/api.ts";
import { isLoopbackHost, labelDevice, phonePlan, tailnetHost, tailscalePlan } from "../lib/phone.ts";
import type { HealthAuth, RemoteAccess } from "../../../../packages/protocol/protocol.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import { DevicesPanel } from "./DevicesPanel.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { createDeviceListStore, RelayOrbitMap, useOrbitSelection } from "./RelayOrbitMap.tsx";
import { SignOutRow } from "./SignOutRow.tsx";
import { openOwnOffer, RelayDirectRow, statusText } from "./RelayPanel.tsx";
import { RelayUsageGroup } from "./RelayUsage.tsx";
import { AccountSection, type AccountState } from "./AccountSection.tsx";
import { AccountHead, HostedAccountGroup } from "./AccountHead.tsx";
import { useAccountRowHint } from "../lib/account/accountRowHint.ts";
import { useAccountDevices } from "../lib/account/removeDevice.ts";
import { shellAccountActions, useHostedAccount } from "../lib/account/hostedSignIn.ts";
import { AccountPcRows, NameTail, NoAccountPcHint } from "./AccountPcs.tsx";
import { nameTails, tailedName } from "../lib/pcNames.ts";
import { machineStatusDot } from "./machineStatusDot.ts";
import { manageActions } from "./MachineSidebar.tsx";
import { RowMenu, type RowMenuItem } from "./RowMenu.tsx";
import { StatusDot } from "./StatusDot.tsx";
import { pcWay, usePcWayWord } from "../lib/pcWay.ts";
import { usePressMenu } from "../lib/usePressMenu.ts";
import { AccountPcError, pcAccountStatus, type PcAccountStatus } from "../lib/account/join.ts";
import { accountServiceHere } from "../lib/account/ownWindow.ts";
import { sshAddListed } from "../lib/account/sshAdd.ts";
import { apiFetch } from "../lib/host.ts";
import type { MyPc } from "../lib/account/myPcs.ts";
import { closedBySignIn, ConnectPhoneDialog, relayOffered, relayPending } from "./ConnectPhoneDialog.tsx";
import { ACCOUNT_QR_WATCH_EVENT, accountQrNoticeWaiting } from "../lib/accountQrWatch.ts";
import { ADD_CONNECTION_EVENT, takeAddConnection, type AddConnectionTab } from "../lib/addConnectionRequest.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { otherPcServer } from "../lib/relay/otherPcs.ts";
import { SAVED_PCS_CHANGED_EVENT, watchSavedDeviceWrites } from "../lib/relay/device.ts";


function deviceKind(label: string, t: ReturnType<typeof useT>): string | null {
  const device = labelDevice(label);
  if (device === null) return null;
  if (device === "iPhone" || device === "Android") return t("Phone");
  if (device === "iPad") return t("Tablet");
  return t("Browser");
}

/** What the app's Change PC row says of this page: the demo only where the demo build marked it (lib/demo.ts) */
export function changePcDescription(t: Translate, demo: boolean, host: string): string {
  return demo ? t("This is the demo. Go back to the app's list of PCs to open yours.") : t("This app shows {address}. Go back to its list of PCs to open another.", { address: host });
}

export const DEVICES_SECTION = "devices";

const noAction = (): void => {};

export function DevicesPage({ auth, security, onSignOut, onRevokedAll, machines, pcSettings, pcSettingsError, onPcSettings, openAddPc, connectPc, onHome, onShowDevicesFromSearch, opensAll, withdrawn }: {
  /** closes Settings onto the main screen, after a sign-in in the sheet the setup checklist opened (closedBySignIn) */
  onHome: () => void;
  onShowDevicesFromSearch: () => void;
  opensAll?: (() => boolean) | undefined;
  withdrawn?: (() => boolean) | undefined;
  auth: HealthAuth | null; security: SecurityFacts; onSignOut: (() => Promise<void>) | null; onRevokedAll: () => void;
  machines: readonly Machine[]; pcSettings: MachineSettings | null; pcSettingsError: string | null; onPcSettings: (patch: Partial<MachineSettings>) => void; openAddPc: (preset?: AddPcPreset) => void; connectPc: (machine: Machine, update?: boolean) => void;
}) {
  const { settings, update } = useSettings();
  const t = useT();
  const installPrompt = useInstallPrompt();
  const nativeApp = inNativeApp();
  const relayPc = shellMode() === "relay" ? serverIdOfPath(window.location.pathname) : null;
  const [confirmForget, setConfirmForget] = useState(false);
  const [access, setAccess] = useState<RemoteAccess | null | undefined>(undefined);
  const loadAccess = useCallback(() => {
    setAccess(undefined);
    fetchRemoteAccess().then(setAccess, () => setAccess(null));
  }, []);
  useEffect(() => { loadAccess(); }, [loadAccess]);
  const plan = phonePlan({ protocol: window.location.protocol, hostname: window.location.hostname, origin: window.location.origin, secure: window.isSecureContext, shell: inRelayShell() }, access ?? null);
  const pairUrl = plan.kind === "here" || plan.kind === "served" ? plan.url : isLoopbackHost(window.location.hostname) ? null : window.location.origin;
  // the Tailscale tab's own address: this page's where it is open at one, else what Tailscale serves, never a proxy's
  const tailscale = plan.kind === "here" && tailnetHost(window.location.hostname) ? plan : tailscalePlan(access ?? null);
  const wakeLockProblem = !window.isSecureContext ? t("Needs HTTPS or localhost.") : !("wakeLock" in navigator) ? t("This browser can't keep the screen on.") : null;
  const relay = useRelay();
  const relayReadOnly = auth?.role === "watch" || auth?.via === "portal";
  const closesGate = security.state === "known" && security.summary.pairing_gate === "open" && !security.summary.token_configured;
  const [connecting, setConnecting] = useState(false);
  const [connectAsked, setConnectAsked] = useState<AddConnectionTab | null>(null);
  const [account, setAccount] = useState<AccountState>({ signedIn: false, account: null, pcs: null, provider: null, noPcs: false, reachable: true, loading: true });
  const [accountChecks, setAccountChecks] = useState(0);
  // AccountSection, drawn below, reads the account's state for the relay card and the PCs
  // the setup checklist's Connect your phone: Add a connection, on the tab it asked for, as soon as this page is up
  useEffect(() => {
    const open = (): void => {
      const tab = takeAddConnection();
      if (tab === null) return;
      setConnectAsked(tab);
      setConnecting(true);
      setAccountChecks((count) => count + 1);
    };
    open();
    window.addEventListener(ADD_CONNECTION_EVENT, open);
    return () => window.removeEventListener(ADD_CONNECTION_EVENT, open);
  }, []);
  const searching = useContext(SettingsQuery).length > 0;
  const [devicesMore, setDevicesMore] = useState<HTMLDivElement | null>(null);
  const [devicesCheck, setDevicesCheck] = useState<HTMLDivElement | null>(null);
  const closeConnect = useCallback(() => setConnecting(false), []);
  const pairingHeld = useRef(false);
  const holdPairing = useCallback((held: boolean) => { pairingHeld.current = held; }, []);
  const closeConnectOnPair = useCallback(() => { if (!pairingHeld.current) setConnecting(false); }, []);
  const accountService = accountServiceHere();
  const hosted = useHostedAccount();
  const hostedSignIn = hosted.signIn;
  const { refreshOwnId, accountCheck } = usePagePcs();
  const accountList = useAccountDevices(!relayReadOnly || accountCheck !== null, undefined, accountCheck?.account);
  const tellsQrNotice = accountService !== null && account.reachable && relayOffered(relay) && !relayReadOnly;
  useEffect(() => {
    if (!tellsQrNotice) return;
    const open = () => { if (accountQrNoticeWaiting()) setConnecting(true); };
    open();
    window.addEventListener(ACCOUNT_QR_WATCH_EVENT, open);
    return () => window.removeEventListener(ACCOUNT_QR_WATCH_EVENT, open);
  }, [tellsQrNotice]);
  // a new device joins by signing in only to a PC in the account this browser is signed in to (docs/account.md
  // "A device joins by signing in")
  const [pcAccount, setPcAccount] = useState<string | null>(null);
  const [pcAddFromAccount, setPcAddFromAccount] = useState<PcAccountStatus["pcAddFromAccount"]>();
  useEffect(() => {
    if (!connecting && account.account === null) { setPcAccount(null); setPcAddFromAccount(undefined); return; }
    let live = true;
    pcAccountStatus(apiFetch).then((status) => {
      if (live) { setPcAccount(status.account); setPcAddFromAccount(status.pcAddFromAccount); }
    }, (error: unknown) => {
      if (live) { setPcAccount(null); setPcAddFromAccount(error instanceof AccountPcError && error.code === "strict" ? "unavailable" : undefined); }
    });
    return () => { live = false; };
  }, [account.account, connecting]);
  const joinBySignIn = account.account !== null && pcAccount === account.account && relay.status?.phase === "online";
  // where Add PC over SSH adds the PC to the account (MachineDialog asks the same), the relay tab lists the PCs to add
  const addsOverSsh = sshAddListed({ pcAddFromAccount, auth, signedInAccount: account.signedIn ? account.account : null, pcAccount });
  // the PCs in the account, which the relay tab's list says so of: one only listed or admitted is still offered Add
  const accountPcs = useMemo(() => account.pcs?.filter((pc) => pc.listed && pc.joined === true).map((pc) => pc.server_id) ?? [], [account.pcs]);
  const openAccount = useCallback(() => {
    setConnecting(false);
    const group = document.querySelector<HTMLElement>('.settings-dialog [data-section="account"]');
    group?.scrollIntoView({ block: "start" });
    group?.querySelector<HTMLElement>("button")?.focus();
  }, []);
  const readAccountAgain = useCallback(() => setAccountChecks((count) => count + 1), []);
  const touchPhone = useMediaQuery("(pointer: coarse)");
  const selfRelay = touchPhone && relayOffered(relay) && relay.status?.phase === "online" && !relayReadOnly ? <UseRelayHere /> : null;
  const connectProps = {
    asked: connectAsked, plan, tailscale, platform: access?.platform, pairUrl,
    relay, readOnly: relayReadOnly, closesGate, canPair: auth?.via !== "portal",
    signedIn: account.signedIn, accountId: account.account, provider: account.provider, joinBySignIn,
    pcAddFromAccount, onAccountSetup: openAccount,
    account: accountService !== null && account.reachable ? { service: accountService, onOpen: openAccount, onSignedIn: (home: boolean) => {
      readAccountAgain();
      const closed = closedBySignIn(home, connectAsked);
      if (closed !== "nothing") setConnecting(false);
      if (closed === "settings") onHome();
    }, ...(opensAll === undefined ? {} : { opensAll }) } : null,
    onAddPc: (preset?: AddPcPreset) => { setConnecting(false); openAddPc(preset); }, machines, addsOverSsh, accountPcs,
    onConnectMachine: (machine: Machine) => { setConnecting(false); connectPc(machine); },
    onPairingHeld: holdPairing, onRevokedAll,
  };
  const watching = auth?.role === "watch";
  const [pairedDevices] = useState(createDeviceListStore);
  const [selectedOrbit, selectOrbit] = useOrbitSelection();
  const devicesGroup = useRef<HTMLElement>(null);
  const showDevices = useCallback(() => {
    devicesGroup.current?.focus({ preventScroll: true });
    devicesGroup.current?.scrollIntoView({ block: "start" });
  }, []);
  const accountGroups = <>
    {/* a PC page the hosted app opened has no PC sign-in of its own: the hosted one, with its Sign out and Manage account */}
    {accountService === null && <HostedAccountGroup signIn={hostedSignIn} watching={watching} />}
    <AccountSection watching={watching} onAccount={setAccount} recheck={accountChecks} signInElsewhere={(relayOffered(relay) || relayPending(relay)) && !relayReadOnly} {...(opensAll === undefined ? {} : { opensAll })} {...(withdrawn === undefined ? {} : { withdrawn })} />
  </>;
  // while this page's first read of the stored sign-in is out, the row the last read showed holds its place, drawn
  // hidden (accountRowHint.ts); a later state (signing in again, adding a way in) holds nothing
  const rowHint = useAccountRowHint();
  const firstRead = accountService !== null ? account.loading : shellAccountActions() !== null && !hosted.read;
  const heldRow = firstRead && rowHint !== null ? rowHint : null;

  // the released app's Devices and PCs: the account, then one card of this PC, the PCs it reaches and the devices on
  // it, with one Add a connection whose sheet holds every way (the relay, Tailscale, SSH)
  const addConnection = (): void => { setConnectAsked(null); setConnecting(true); setAccountChecks((count) => count + 1); };
  return (
    <>
      {/* a search lists the page's groups as its own children, so its account group stands alone there */}
      {searching ? accountGroups : (
        <div className="settings-account-slot">
          {accountGroups}
          {heldRow !== null && (
            <div className="settings-account-held" aria-hidden="true" inert>
              <SettingsGroup><AccountHead provider={heldRow} onManage={noAction} onSignOut={noAction} /></SettingsGroup>
            </div>
          )}
        </div>
      )}

      {/* above the list, in a place it keeps from the page's first frame whatever is read: reading the devices moves nothing under it */}
      <RelayOrbitMap machines={machines} devices={pairedDevices} accountDevices={accountList.devices?.rows} relayStatus={relay.status} watching={watching} guest={auth?.via === "portal"} openGate={auth?.via === "open"} viaTailscale={auth?.via === "tailscale"}
        selectedTarget={selectedOrbit} onSelectTarget={selectOrbit} onShowList={searching ? onShowDevicesFromSearch : showDevices} />

      <SettingsGroup section={DEVICES_SECTION} ref={devicesGroup}>
        <ListReason />
        <div className="settings-item my-devices">
          <MyPcRows machines={machines} accountPcs={account.pcs} accountReachable={account.reachable} onAccountChanged={readAccountAgain} watching={watching}
            selectedMachineId={selectedOrbit?.kind === "machine" ? selectedOrbit.id : null} selectedAccountId={selectedOrbit?.kind === "account" ? selectedOrbit.id : null}
            selectedLinkId={selectedOrbit?.kind === "link" ? selectedOrbit.id : null} relayKey={relay.status?.phase ?? ""} onSetup={connectPc} selfAction={setDevicesCheck}>
            <DevicesPanel accountList={relayReadOnly ? undefined : accountList} onDevicePaired={closeConnectOnPair} auth={auth} onRevokedAll={onRevokedAll} onDevices={pairedDevices.set} selectedDeviceId={selectedOrbit?.kind === "device" ? selectedOrbit.id : null} kindOf={(label) => deviceKind(label, t)} currentAction={selfRelay} more={devicesMore} checkSlot={devicesCheck} />
          </MyPcRows>
          {account.noPcs && account.provider !== null && <NoAccountPcHint provider={account.provider} />}
        </div>
        {/* how anything else gets connected: one button, its sheet picks the way; a search finds it as a row by every way it holds */}
        {searching ? (
          <SettingsRow label={t("Add a connection")} keywords={t("phone browser PC pair pairing code QR relay Tailscale Wi-Fi SSH Portal add PC remote PCs")}>
            <button type="button" className="btn btn-primary" onClick={addConnection}><Plus aria-hidden="true" />{t("Add a connection")}</button>
          </SettingsRow>
        ) : (
          <div className="settings-item devices-add">
            <button type="button" className="btn btn-primary" onClick={addConnection}><Plus aria-hidden="true" />{t("Add a connection")}</button>
          </div>
        )}
        <DamagedPcFiles pcSettings={pcSettings} />
      </SettingsGroup>

      <SettingsFold kind="more" keys={["pcLoad", "keepScreenOn"]}>
        <SidebarPcsGroup machines={machines} />
        <RemotePcsMore machines={machines} pcSettings={pcSettings} pcSettingsError={pcSettingsError} onPcSettings={onPcSettings} />
        {(nativeApp || relayPc !== null) && (
          <SettingsGroup title={t("This app")} section="this-app">
            {nativeApp && (
              <SettingsRow label={t("Change PC")} description={changePcDescription(t, demoBuild(), window.location.host)}>
                <button type="button" className="btn" onClick={() => void changePc()}>{t("Change PC")}</button>
              </SettingsRow>
            )}
            {relayPc !== null && (
              <>
                <SettingsRow label={t("Forget this PC")} description={t("Deletes this phone's key for this PC. Pairing again takes a new QR code from the PC.")}>
                  <button type="button" className="btn" onClick={() => setConfirmForget(true)}>{t("Forget this PC")}</button>
                </SettingsRow>
                {confirmForget && (
                  <ConfirmDialog title={t("Forget this PC?")}
                    body={t("This phone's key for it is deleted here, and the PC keeps listing this phone until it is revoked there. Pairing again takes a new QR code from the PC.")}
                    confirmLabel={t("Forget")} onClose={() => setConfirmForget(false)}
                    onConfirm={async () => { await (await loadSavedPcs()).forgetSavedPc(relayPc); window.location.assign("/"); }} />
                )}
              </>
            )}
          </SettingsGroup>
        )}

        <SettingsGroup title={t("Devices and access")} section="devices-more" className="[&:not(:has(.settings-row,.settings-hint,.settings-description,button))]:hidden">
          {/* in the hosted shell too (a phone reaching this PC through the relay or directly), there without the switch */}
          {(relayOffered(relay) || inRelayShell()) && <RelayDirectRow relay={relay} readOnly={relayReadOnly || inRelayShell()} />}
          {/* strict mode: one row with its switch; what it ends is said when it is turned on */}
          <div className="settings-item" ref={setDevicesMore} />
          {onSignOut && <SignOutRow viaPortal={auth?.via === "portal"} oidc={auth?.portal?.method === "oidc"} onSignOut={onSignOut} label={t("Sign out of this PC")} />}
          <RemoteActionLogRow />
        </SettingsGroup>
        <SettingsGroup title={t("This device")} section="phone-more">
          <SettingsRow label={t("Keep screen on")} description={<>{t("Keeps this device's screen from turning off while a terminal or chat pane is open and the app is in front.")}{wakeLockProblem !== null && <span className="settings-condition">{wakeLockProblem}</span>}</>}>
            <Toggle label={t("Keep screen on")} checked={settings.keepScreenOn} onChange={(keepScreenOn) => update({ keepScreenOn })} />
          </SettingsRow>
          {/* only where this browser can install the app now */}
          {!installPrompt.installed && installPrompt.canInstall && <SettingsRow label={t("Install")}>
            <button type="button" className="btn btn-primary" onClick={() => void installPrompt.install()}>{t("Install app")}</button>
          </SettingsRow>}
        </SettingsGroup>
        {relayOffered(relay) && !relayReadOnly && <RelayControls relay={relay} closesGate={closesGate} onReset={() => refreshOwnId(true)} />}
        <RelayUsageGroup machines={machines} />
      </SettingsFold>

      {connecting && <ConnectPhoneDialog {...connectProps} onClose={closeConnect} />}
    </>
  );
}

/**
 * The remote action log (docs/remote-audit.md) is always on: this row says so, and where its file is, which the PC tells
 * its own window alone (GET /api/audit). Another device is told to read it on the PC.
 */
export function RemoteActionLogRow() {
  const t = useT();
  // undefined while asked; null where this PC tells only its own window
  const [log, setLog] = useState<{ path: string; failure: string | null } | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    apiFetch("/api/audit").then(async (response) => {
      const body = response.ok ? await response.json() as { path?: unknown; last_error?: { code?: unknown } | null } : null;
      const failure = typeof body?.last_error?.code === "string" ? body.last_error.code : null;
      if (live) setLog(typeof body?.path === "string" ? { path: body.path, failure } : null);
    }).catch(() => { if (live) setLog(null); });
    return () => { live = false; };
  }, []);
  return (
    <SettingsRow label={t("Remote action log")} keywords={t("audit security log history")}
      description={t("What other devices, PCs and MCP or SDK clients do on this PC is written to a file on it that only you can read, and is never sent anywhere. Typed text, messages and file contents are left out, and so is what you do at this PC's own screen.")}
      condition={log === undefined ? undefined : <span className="settings-condition" role="status">
        {log === null ? t("Run ovis audit on that PC to see it.") : <code className="[overflow-wrap:anywhere]">{log.path}</code>}
        {log?.failure != null && <>{" "}{t("Its last write failed ({code}), so actions are not being logged.", { code: log.failure })}</>}
      </span>}>
      <span className="text-text-dim">{log?.failure != null ? t("Not writing") : t("Always on")}</span>
    </SettingsRow>
  );
}

function UseRelayHere() {
  const t = useT();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <button type="button" className="btn" disabled={opening} title={t("Pairs this phone through the relay, so Ovis keeps working away from home.")} onClick={() => {
        setError(null);
        setOpening(true);
        requestRelayOffer().then((offer) => openOwnOffer(offer.url)).catch((reason: unknown) => setError(failureText(reason))).finally(() => setOpening(false));
      }}>{t("Use the relay")}</button>
      {error !== null && <span className="settings-hint relay-error" role="alert">{error}</span>}
    </>
  );
}

function RelayControls({ relay, closesGate, onReset }: { relay: RelayState; closesGate: boolean; onReset: () => void }) {
  const t = useT();
  // the English name stays the one the scripts know
  const switchLabel = t("Ovis relay|relay switch");
  const { status, pending, request } = relay;
  const [error, setError] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const resetButton = useRef<HTMLButtonElement>(null);
  if (status === null) return null;
  const on = status.blocked === null && status.phase !== "off";
  const run = async (action: "start" | "stop") => {
    setError(null);
    try { await request(action); } catch (reason) { setError(failureText(reason)); }
  };
  return (
    <SettingsGroup title={t("Ovis relay")} section="relay">
      <SettingsRow label={switchLabel} keywords={t("Ovis relay")} description={statusText(t, status)}>
        {status.blocked === null && <Toggle label={switchLabel} checked={on} onChange={(next) => { if (!pending) void run(next ? "start" : "stop"); }} />}
      </SettingsRow>
      {closesGate && !on && status.blocked === null && <p className="settings-item settings-condition">{t("Turning on the relay closes the device gate: a new browser then needs a pairing code or the access token.")}</p>}
      {error !== null && <p className="settings-item settings-hint relay-error" role="alert">{error}</p>}
      {/* a serve-only install refuses the reset too; an unreadable identity is what the reset mends */}
      {status.blocked !== "serve_only" && (
        <SettingsRow label={t("Reset relay identity")} description={t("Gives this PC a new identity on the relay. Phones paired through the relay will then need to scan a new code.")}>
          <button ref={resetButton} type="button" className="btn" title={t("Reset relay identity")} disabled={pending} onClick={() => setConfirmingReset(true)}>{t("Reset")}</button>
        </SettingsRow>
      )}
      {confirmingReset && (
        <ConfirmDialog title={t("Reset the relay identity?")} body={t("Phones paired through the relay will need to scan a new code.")}
          confirmLabel={t("Reset")} onClose={() => setConfirmingReset(false)} onConfirm={async () => {
            await request("reset-identity");
            setConfirmingReset(false);
            onReset();
            window.requestAnimationFrame(() => resetButton.current?.focus());
          }} />
      )}
    </SettingsGroup>
  );
}

interface SavedPairing {
  readonly serverId: string;
  readonly deviceId: string;
  readonly publicSpki: string;
}

export function MyPcRows({ machines, accountPcs, accountReachable, onAccountChanged, relayKey, watching, selectedMachineId = null, selectedAccountId = null, selectedLinkId = null, onSetup, selfAction, children }: { machines: readonly Machine[]; accountPcs: readonly MyPc[] | null; relayKey: string;
  /** the account service answered: a list it could not give is no list to find a PC missing from */
  accountReachable: boolean;
  onAccountChanged: () => void;
  /** a watching device: the server refuses it a change, so only hiding is offered */
  watching: boolean;
  selectedMachineId?: string | null;
  selectedAccountId?: string | null;
  selectedLinkId?: string | null;
  onSetup: (machine: Machine, update: boolean) => void;
  /** takes the end of this PC's own row, on the line of its name: the place of an action on everything listed under it (DevicesPanel `checkSlot`) */
  selfAction?: (slot: HTMLDivElement | null) => void;
  children?: ReactNode }) {
  const t = useT();
  const [removing, setRemoving] = useState<{ readonly machine: Machine; readonly name: string; readonly saved?: SavedPairing } | null>(null);
  const [savedPairings, setSavedPairings] = useState<ReadonlyMap<string, SavedPairing>>(() => new Map());
  useEffect(() => watchSavedDeviceWrites(), []);
  useEffect(() => {
    let live = true;
    let seq = 0;
    const loadSaved = (): void => {
      const mine = ++seq;
      void import("../lib/relay/device.ts")
        .then(({ indexedDeviceStore }) => indexedDeviceStore.list())
        .then((rows) => {
          if (!live || mine !== seq) return;
          const next = new Map<string, SavedPairing>();
          for (const row of rows) {
            if (row.device_id !== null) next.set(row.server_id, { serverId: row.server_id, deviceId: row.device_id, publicSpki: row.public_spki });
          }
          setSavedPairings((prev) => prev.size === next.size && [...prev].every(([id, old]) => {
            const current = next.get(id);
            return current?.deviceId === old.deviceId && current.publicSpki === old.publicSpki;
          }) ? prev : next);
        })
        .catch(() => { /* IndexedDB unavailable */ });
    };
    const onVisibility = (): void => { if (typeof document === "undefined" || !document.hidden) loadSaved(); };
    loadSaved();
    window.addEventListener(SAVED_PCS_CHANGED_EVENT, loadSaved);
    window.addEventListener("focus", loadSaved);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      live = false;
      window.removeEventListener(SAVED_PCS_CHANGED_EVENT, loadSaved);
      window.removeEventListener("focus", loadSaved);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  const page = usePagePcs();
  const links = useLinkPcs(machines);
  const local = machines.find((machine) => machine.kind === "local");
  const { refreshOwnId, refreshAccount } = page;
  useEffect(() => { refreshOwnId(); }, [relayKey, refreshOwnId]);
  // Settings may discover a sign-in the page hasn't seen. Its directory read wakes the shared rows, never replaces them.
  useEffect(() => { if (accountPcs !== null) refreshAccount(); }, [accountPcs, refreshAccount]);
  const id = page.ownId ?? local?.server_id;
  const others = machines.filter(isRemoteRosterPc);
  const fromAccount = page.accountPcs;
  // two PCs of one name, among the rows this list draws, are told apart by the start of their relay IDs, as in the sidebar
  const tails = nameTails([
    ...(local === undefined ? [] : [{ key: `machine:${local.id}`, name: local.name, serverId: id }]),
    ...others.map((machine) => ({ key: `machine:${machine.id}`, name: machine.name, serverId: machine.relay?.server_id ?? machine.server_id })),
    ...links.pcs.map((pc) => ({ key: `link:${pc.server_id}`, name: pc.name ?? "", serverId: pc.server_id })),
    ...fromAccount.map(({ pc }) => ({ key: pc.server_id, name: pc.name, serverId: pc.server_id })),
  ]);
  const outside = (machine: Machine): boolean => machine.kind === "ssh" && accountReachable && accountPcs !== null && machine.server_id !== undefined && !accountPcs.some((pc) => pc.listed && pc.server_id === machine.server_id);
  // this PC's name atop one list: the devices on it (children), then the PCs it reaches and the account's not here yet
  return (
    <>
      {local !== undefined && (
        <ul className="devices-list my-pc-self">
          <li className="devices-row my-device-self" data-testid="this-pc">
            <div className="devices-name">
              <span className="settings-label">{local.name}<NameTail tail={tails.get(`machine:${local.id}`)} /><span className="devices-kind is-self">{t("This PC")}</span></span>
            </div>
            {selfAction !== undefined && <div className="devices-actions my-device-check" ref={selfAction} />}
          </li>
        </ul>
      )}
      {children}
      {(others.length > 0 || links.pcs.length > 0 || fromAccount.length > 0) && <ul className="devices-list my-pcs">
        {others.map((machine) => {
          const tail = tails.get(`machine:${machine.id}`);
          const selected = selectedMachineId === machine.id;
          const otherServer = otherPcServer(machine.id);
          // A browser-saved pairing can be removed from this browser; account-opened rows are managed via the account.
          if (otherServer !== null) {
            const saved = savedPairings.get(otherServer);
            const items: RowMenuItem[] = !watching && saved
              ? [{ id: "remove", label: t("Remove PC…"), icon: Trash2, danger: true, run: () => setRemoving({ machine, name: tailedName(machine.name, tail), saved }) }]
              : [];
            return <MyPcRow key={machine.id} machine={machine} tail={tail} outside={false} selected={selected} items={items} />;
          }
          return <ManagedPcRow key={machine.id} machine={machine} machines={machines} tail={tail} outside={outside(machine)} watching={watching} selected={selected} onSetup={onSetup} onRemove={() => setRemoving({ machine, name: tailedName(machine.name, tail) })} />;
        })}
        {links.pcs.map((pc) => {
          const key = `link:${pc.server_id}`;
          const row = links.rowOf(pc.server_id);
          return <li key={key} className={`devices-row${row.word === "on" ? "" : " is-away"}${selectedAccountId === pc.server_id || selectedLinkId === pc.server_id ? " is-orbit-selected" : ""}`} data-pc-state={row.word} data-pc-link={pc.server_id}>
            <div className="devices-name">
              <span className="settings-label">{pc.name ?? t("Unnamed PC")}<NameTail tail={tails.get(key)} /><span className="devices-kind">PC</span></span>
              <span className="settings-description">{pcWordText(row.word, t)}</span>
              <RemovalReason row={row} />
            </div>
            <CheckOpenAgain retry={!watching && row.actions.recheck ? () => links.recheck(pc.server_id) : undefined} />
            <AddBack run={row.word === "removed" ? links.addBack(pc.server_id) : undefined} />
          </li>;
        })}
        <AccountPcRows rows={fromAccount} onChanged={onAccountChanged} tails={tails} selected={selectedAccountId} />
      </ul>}
      {removing !== null && <ConfirmDialog title={t("Remove PC {name}?", { name: removing.name })} body={t(removing.saved !== undefined || pairedPc(removing.machine) ? "Removes this PC here. To end its access too, revoke it under Settings → PCs & devices on that PC." : "Removes this registration. Remote sessions keep running.")} confirmLabel={t("Remove PC")}
        onConfirm={async () => {
          if (removing.saved !== undefined) {
            const { indexedDeviceStore } = await import("../lib/relay/device.ts");
            // Another window may have paired this PC again while the dialog was open.
            const { serverId, deviceId, publicSpki } = removing.saved;
            await indexedDeviceStore.removeRow(serverId, deviceId, publicSpki);
          } else {
            await machineRequest(`/${encodeURIComponent(removing.machine.id)}`, "DELETE");
          }
          setRemoving(null);
        }} onClose={() => setRemoving(null)} />}
    </>
  );
}

/** Why a Removed row is removed, as the sidebar's rows say it (pcRemovalReason). */
function RemovalReason({ row }: { row: Pick<PcRow, "removedBy"> }) {
  const t = useT();
  const reason = pcRemovalReason(row, t);
  return reason === null ? null : <span className="settings-description">{reason}</span>;
}

/**
 * A PC this one reaches (Settings → PCs & devices): its state dot, its name with the way it is reached beside it, its
 * terminal runtime once connected. `outside`: an SSH PC the signed-in account does not list, which a press on its tag
 * says how to bring in. Its `items` are in its menu: a right click or a held press on the row, or its menu button,
 * drawn only while the keyboard is on it (a screen reader reads it as any button). `rename`: its name is being edited.
 */
export function MyPcRow({ machine, outside, items, rename = null, tail, selected = false }: { machine: Machine; outside: boolean; items: readonly RowMenuItem[]; rename?: ((name: string | null) => void) | null; tail?: string | undefined; selected?: boolean }) {
  const t = useT();
  const wayWord = usePcWayWord();
  const way = pcWay(machine);
  const [menu, setMenu] = useState<{ anchor: HTMLElement; point: { x: number; y: number } | undefined } | null>(null);
  const pressMenu = usePressMenu((anchor, point) => setMenu({ anchor, point }));
  const menuButton = useRef<HTMLButtonElement>(null);
  const [why, setWhy] = useState(false);
  const managed = items.length > 0 && rename === null;
  // the runtime only once the PC said which: an older one says nothing, and is not taken for herdr TUI
  const row = useMachineRow()(machine);
  const directory = usePagePcs().directoryRows;
  const dot = machineStatusDot(machine, row, directory);
  // the row recedes unless it is On, the word its green dot is drawn from, as the map counts it and as this list's link rows recede
  const online = rowOnline(row);
  const runtime = rowSessionUp(machine, row) && machine.runtime !== undefined ? [machine.runtime === "herdr-core" ? "herdr-core" : "herdr TUI", machine.herdr?.version].filter(Boolean).join(" ") : null;
  return (
    <>
    <li className={`devices-row [&>.status-dot]:self-center ${online ? "" : "is-away"} ${managed ? "has-press-menu" : ""} ${selected ? "is-orbit-selected" : ""}`} data-way={way ?? undefined} data-machine={machine.id}
      {...(managed ? { ...pressMenu, title: t("Right-click or press and hold for its menu") } : {})}>
      {dot && <StatusDot state={dot} size="inline" />}
      <div className="devices-name">
        {rename !== null
          ? <input className="input devices-pc-rename w-[min(100%,16rem)]" defaultValue={machine.name} maxLength={100} autoFocus aria-label={t("Rename {name}", { name: machine.name })} spellCheck={false} autoComplete="off"
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === "Enter") rename(event.currentTarget.value);
              if (event.key === "Escape") { event.stopPropagation(); rename(null); }
            }}
            onBlur={() => rename(null)} />
          : <span className="settings-label">{machine.name}<NameTail tail={tail} /><span className="devices-kind">{way === null ? "PC" : wayWord(way)}</span>
            {outside && <button type="button" className="devices-kind is-outside" aria-expanded={why} onClick={() => setWhy(!why)}>{t("Outside the account")}</button>}</span>}
        <span className="settings-description">{pcWordText(row.word, t)}</span>
        {row.route !== undefined && <span className="settings-description">{pcRouteText(row.route, row.routeWay ?? way, t)}</span>}
        <RemovalReason row={row} />
        {runtime !== null && <span className="settings-description">{runtime}</span>}
        {why && <span className="settings-description devices-outside-why">{t("Sign in to this account in that PC's own Ovis, and it is reached through the relay instead.")}</span>}
      </div>
      <CheckOpenAgain retry={row.retryOpen} />
      <AddBack run={row.addBack} />
      {managed && <div className="devices-actions">
        <button ref={menuButton} type="button" className="btn btn-ghost devices-row-menu" aria-haspopup="menu" aria-expanded={menu !== null}
          onClick={(event) => setMenu({ anchor: event.currentTarget, point: undefined })}>{t("Manage {name}", { name: machine.name })}</button>
      </div>}
    </li>
    {/* beside the row, not in it: a press held on the menu (portaled, but a React child) would reach the row's own */}
    {menu && <RowMenu anchor={menu.anchor} point={menu.point} restoreFocusTo={menuButton.current?.isConnected ? menuButton.current : null} title={machine.name} onClose={() => setMenu(null)} items={[...items]} />}
    </>
  );
}

/**
 * One PC of Settings → PCs & devices with the actions the sidebar's Manage PC offers (manageActions): rename, connect
 * or disconnect, set up or update its bridge, hide it on this device, remove it. A watching device only hides.
 */
function ManagedPcRow({ machine, machines, tail, outside, watching, selected = false, onSetup, onRemove }: { machine: Machine; machines: readonly Machine[]; tail: string | undefined; outside: boolean; watching: boolean; selected?: boolean; onSetup: (machine: Machine, update: boolean) => void; onRemove: () => void }) {
  const t = useT();
  const hidden = useHiddenMachines();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const change = async (body: unknown): Promise<void> => {
    setBusy(true);
    try { await machineRequest(`/${encodeURIComponent(machine.id)}`, "PATCH", body); setError(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };
  const items = manageActions(machine, { busy, canHide: canHideMachine(machines, hidden, machine.id) })
    // a PC this device only watches, or watches here, is changed by no one but hiding it on this device
    .filter(({ id }) => !(watching || machine.view_only === true) || id === "hide")
    .map(({ id, disabled }): RowMenuItem => {
      switch (id) {
        case "rename": return { id, disabled, label: t("Rename…"), icon: Pencil, run: () => setRenaming(true) };
        case "toggle": return { id, disabled, label: t(machine.enabled ? "Disconnect" : "Connect"), icon: machine.enabled ? Unplug : Plug, run: () => void change({ enabled: !machine.enabled }) };
        case "setup": return { id, disabled, label: t("Reconnect / setup"), icon: RefreshCw, run: () => onSetup(machine, false) };
        case "update": return { id, disabled, label: t("Update bridge…"), icon: Download, run: () => onSetup(machine, true) };
        case "hide": return { id, disabled, label: t("Hide on this device"), icon: EyeOff, run: () => setHiddenMachines(withMachineHidden(machines, hidden, machine.id, true)) };
        case "remove": return { id, disabled, label: t("Remove PC…"), icon: Trash2, danger: true, divider: true, run: onRemove };
      }
    });
  const done = (name: string | null): void => {
    setRenaming(false);
    const typed = name?.trim() ?? "";
    if (typed !== "" && typed !== machine.name) void change({ name: typed });
  };
  return <>
    <MyPcRow machine={machine} outside={outside} items={items} rename={renaming ? done : null} tail={tail} selected={selected} />
    {error !== null && <li className="settings-hint devices-row-error" role="alert">{error}</li>}
  </>;
}

function SidebarPcsGroup({ machines }: { machines: readonly Machine[] }) {
  const t = useT();
  const hidden = useHiddenMachines();
  if (machines.length < 2) return null;
  const listed = [...machines].sort((a, b) => Number(b.kind === "local") - Number(a.kind === "local"));
  return (
    <SettingsGroup title={t("Show in sidebar")} section="sidebar-pcs" note={t("Only on this device. A hidden PC stays connected, and a link or an alert still opens its panes. One PC is always shown.")}>
      {listed.map((machine) => {
        const shown = isMachineShown(machines, hidden, machine.id);
        return (
          <SettingsRow key={machine.id} label={machine.name} description={machine.kind === "local" ? t("The Host: the computer this app runs on") : undefined}>
            <Toggle label={t("Show {name} in sidebar", { name: machine.name })} checked={shown} disabled={shown && !canHideMachine(machines, hidden, machine.id)} onChange={(show) => setHiddenMachines(withMachineHidden(machines, hidden, machine.id, !show))} />
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}

const heldAddedPcs = (name: string): boolean => name.startsWith("machines.json.");

function DamagedPcFiles({ pcSettings }: { pcSettings: MachineSettings | null }) {
  const t = useT();
  return (
    <>
      {pcSettings?.set_aside?.some(heldAddedPcs) && <p className="settings-item settings-hint">
        {t("Saved PC data was damaged and could not be read when the app started. It was set aside as {files}; add any missing PC again.", { files: pcSettings.set_aside.filter(heldAddedPcs).join(", ") })}
      </p>}
      {pcSettings?.set_aside?.some((name) => !heldAddedPcs(name)) && <p className="settings-item settings-hint">
        {t("The permission to connect to the PCs saved in herdr was damaged and could not be read when the app started. It was set aside as {files}; choose Connect on those PCs again.", { files: pcSettings.set_aside.filter((name) => !heldAddedPcs(name)).join(", ") })}
      </p>}
    </>
  );
}

function RemotePcsMore({ machines, pcSettings, pcSettingsError, onPcSettings }: { machines: readonly Machine[]; pcSettings: MachineSettings | null; pcSettingsError: string | null; onPcSettings: (patch: Partial<MachineSettings>) => void }) {
  const t = useT();
  return (
    <SettingsGroup section="remote-more">
      {/* the switch is the server's and waits for its answer; Add PC never does */}
      {pcSettings && (
        <SettingsRow label={t("Update PC bridges automatically")} description={t("When an app update needs a newer bridge, PCs that connect with their saved key are updated in the background. PCs that need a password ask first.")}>
          <Toggle label={t("Update PC bridges automatically")} checked={pcSettings.auto_update_bridges} onChange={(auto_update_bridges) => onPcSettings({ auto_update_bridges })} />
        </SettingsRow>
      )}
      {/* a refused change of the switch above, beside it: in a search too */}
      {pcSettingsError && <p className="settings-item settings-hint" role="alert">{pcSettingsError}</p>}
      <PcLoadSetting machines={machines} />
    </SettingsGroup>
  );
}

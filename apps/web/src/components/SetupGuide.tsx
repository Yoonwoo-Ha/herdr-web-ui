import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type ReactNode } from "react";
import { ArrowRight, Bell, BellRing, Check, ChevronLeft, Circle, CircleCheck, TriangleAlert, Folder, Gauge, Info, KeyRound, LoaderCircle, Play, RotateCw, Smartphone, X } from "lucide-react";

import type { AgentCatalogEntry, AgentCatalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import type { HealthAuth } from "../../../../packages/protocol/protocol.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import { ApiError } from "@ovis/sdk/host";
import { fetchAgentCatalog, fetchUsage } from "../lib/api.ts";
import { host } from "../lib/host.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { createRequest, newSessionLaunch } from "../lib/newSession.ts";
import { isLoopbackHost } from "../lib/phone.ts";
import { recentDirectories } from "../lib/recent-directories.ts";
import { useSettings } from "../lib/settings.ts";
import type { Settings } from "../lib/settings-model.ts";
import { useAlertFilters } from "../lib/alertFilters.ts";
import { alertMeWhenChips } from "./AlertChips.tsx";
import { pageNotifications, showTestNotification, type NotificationState } from "../lib/notifications.ts";
import { refreshPushHealth, usePushHealth, type PushActionResult } from "../lib/pushHealth.ts";
import { pickTheme, rowFor, THEME_IDS, type Mode, type ThemeId } from "../lib/themes.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { agentRows, checkList, foundAgents, installedHere, phoneBoxOpensFirst, openInFolder, preferredAgent, settleDelay, setupView, signedInAgents, turnsUsageOn, type CheckStatus, type GuideEvent, type GuideState, type PcCheck, type PhoneBoxOpening } from "../lib/setupGuideFlow.ts";
import { focusInOtherModal, nativeModalOver, useFocusTrap } from "../lib/useFocusTrap.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { browserStorage, USAGE_ARMED_KEY, usageReadAllowed } from "../lib/firstHints.ts";
import { useOtherDevice, useSignedInUsage } from "../lib/useSetupGuide.ts";
import { userErrorMessage, userFailure } from "../lib/userError.ts";
import { AgentMark } from "./AgentMark.tsx";
import { AgentTile } from "./AgentTile.tsx";
import { OvisMark } from "./OvisMark.tsx";
import { ChipToggles, Segmented } from "./SettingsControls.tsx";
import { ThemeCard, THEME_NAMES } from "./ThemeCard.tsx";
import { themeLabel } from "./ThemeFiles.tsx";
import { repairFailureText } from "./PushHealthNotice.tsx";
import { inNativeApp } from "../lib/nativeApp.ts";
import { desktopUpdateBridge } from "../lib/desktopUpdate.ts";
import { alertsFailed, alertsHere, alertsSurfaces, type AlertsHere as AlertsAnswer } from "../lib/setupGuideFlow.ts";
import { pushSupported, registeredPushEndpoint } from "../lib/push.ts";
import { confirmation } from "../lib/pushConfirm.ts";
import { AlertsChecking, ALERTS_CHECK_GIVE_UP_MS, useLongerThan } from "./AlertsChecking.tsx";
import { chosenTheme } from "../lib/customThemes.ts";
import { TelemetryNotice } from "./TelemetryControls.tsx";
import { UsageSignInDialog } from "./UsageSignInDialog.tsx";
import "./SetupGuide.css";
import { PhoneBox, PhonePanel } from "./SetupGuidePhone.tsx";

type KnownAgent = Pick<AgentCatalogEntry, "id" | "name" | "kind">;
const HOME = "~";

export interface SetupGuideProps {
  state: GuideState;
  hidden?: boolean;
  dispatch: (event: GuideEvent) => void;
  onClose: () => void;
  onOpenTerminal: (paneId: string) => void;
  onOpenSettings: (page: "environments") => void;
  onOpenTelemetry: () => void;
  /** how this browser got in: one in only because nothing is paired yet pairs itself first (Connect your phone) */
  auth: HealthAuth | null;
  /** the server's access facts: whether turning the relay on closes the open device gate (Connect your phone) */
  security: SecurityFacts;
  onPaired: () => void;
  onEnableAlerts: () => Promise<PushActionResult>;
  settingsOpen?: boolean | undefined;
  pushOn?: boolean | undefined;
  /** the server's shared settings were read (lib/preferencesSync.ts `known`): plan usage this browser saw on may be off by now */
  sharedSettingsKnown?: boolean | undefined;
  notifications: NotificationState;
  onStarting?: (() => void) | undefined;
  onOpened: (paneId: string, agentStarted: boolean) => void;
  /** this PC lists account-opens-all/1: the relay box warns a relay-only PC (RelayOnlyWarning) */
  opensAll?: boolean | undefined;
}

export function SetupGuide(props: SetupGuideProps) {
  const { state, onClose, hidden = false } = props;
  const t = useT();
  const machineId = useMachineId();
  const [catalog, setCatalog] = useState<AgentCatalogRow[] | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [known, setKnown] = useState<readonly KnownAgent[]>([]);
  const [ready, setReady] = useState<readonly string[]>([]);
  const [phoneClosed, setPhoneClosed] = useState(false);
  const [announced, setAnnounced] = useState("");
  const asked = useRef(0);
  const settle = useRef<number | undefined>(undefined);
  const loadCatalog = (): void => {
    const ask = ++asked.current;
    const startedAt = Date.now();
    window.clearTimeout(settle.current);
    setCatalog(null);
    setCatalogError(null);
    setReady([]);
    setAnnounced("");
    setChecking(true);
    import("../../../../packages/protocol/agent-catalog.ts").then((module) => setKnown(module.AGENT_CATALOG), () => {});
    fetchAgentCatalog(machineId).then((answer) => {
      if (ask !== asked.current) return;
      setCatalog(answer.agents);
      settle.current = window.setTimeout(() => {
        if (ask !== asked.current) return;
        setChecking(false);
        setAnnounced(foundAgents(answer.agents).length > 0 ? t("Pick an agent") : t("Install an agent"));
      }, settleDelay(startedAt, Date.now()));
    }, (error: unknown) => {
      if (ask !== asked.current) return;
      setCatalogError(userFailure(error).kind === "unknown" ? t("Couldn't load the agents.") : userErrorMessage(error).message);
      setChecking(false);
    });
  };
  const agentInstalled = (agent: string): void => {
    if (ready.includes(agent)) return;
    setReady((list) => list.includes(agent) ? list : [...list, agent]);
    setAnnounced(t("{agent} is ready", { agent: catalog?.find((row) => row.id === agent)?.name ?? agent }));
    const ask = ++asked.current;
    fetchAgentCatalog(machineId).then((answer) => { if (ask === asked.current) setCatalog(answer.agents); }, () => { /* Start works without the version */ });
  };
  useEffect(() => {
    loadCatalog();
    return () => { asked.current += 1; window.clearTimeout(settle.current); };
  }, [machineId]); // eslint-disable-line react-hooks/exhaustive-deps
  const check: PcCheck = { checking, catalog, failed: catalogError !== null };
  const [page, setPage] = useState<GuidePage>(state.at ?? "agent");
  useEffect(() => { if (state.at !== undefined && page !== state.at) props.dispatch({ type: "moved" }); }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = setupView(check);

  const firstFocus = useRef<HTMLElement | null>(null);
  const surface = useFocusTrap<HTMLElement>(!hidden, { initialFocus: firstFocus });
  usePhoneSheetBack(onClose, !hidden);
  useEffect(() => {
    if (hidden) return;
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (focusInOtherModal(surface.current) || nativeModalOver(surface.current)) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [hidden, onClose, surface]);
  const stepBefore = useRef(state.step);
  useEffect(() => {
    if (stepBefore.current === state.step) return;
    stepBefore.current = state.step;
    if (!hidden) firstFocus.current?.focus({ preventScroll: true });
  }, [state.step, hidden]);
  const viewBefore = useRef(view);
  const headHanded = useRef(false);
  useEffect(() => {
    if (viewBefore.current === view) return;
    viewBefore.current = view;
    // a dialog over the guide (Settings, a sign-in) keeps the keyboard: Escape there must not close the guide
    if (focusInOtherModal(surface.current)) return;
    const active = document.activeElement;
    const inHead = active !== null && active.closest(".setup-head") !== null;
    if (!hidden && (active === null || active === document.body || !surface.current?.contains(active) || (inHead && !headHanded.current))) document.getElementById("setup-step-title")?.focus({ preventScroll: true });
    headHanded.current = true;
  }, [view, hidden, surface]);

  const notice = <TelemetryNotice inline enabled={!hidden} onOpen={props.onOpenTelemetry} />;
  let body: ReactNode;
  if (view === "agents" && catalog !== null) body = <Steps page={page} setPage={setPage} onEnableAlerts={props.onEnableAlerts} notifications={props.notifications} settingsOpen={props.settingsOpen} pushOn={props.pushOn} sharedSettingsKnown={props.sharedSettingsKnown} catalog={catalog} ready={ready} machineId={machineId} onClose={onClose} onInstalled={agentInstalled} onLookAgain={loadCatalog} onOpenTerminal={props.onOpenTerminal} onOpened={props.onOpened} onOpenSettings={props.onOpenSettings} auth={props.auth} security={props.security} opensAll={props.opensAll} onStarting={props.onStarting} onPaired={props.onPaired} usageOn={turnsUsageOn(props.state)} phoneFirst={!phoneClosed && phoneBoxOpensFirst(props.state, isLoopbackHost(window.location.hostname))} onPhoneClosed={() => setPhoneClosed(true)} notice={notice} firstFocus={firstFocus} />;
  else body = <CheckStep onClose={onClose} notice={notice} firstFocus={firstFocus}>{view === "failed" ? <CheckFailed error={catalogError} onLookAgain={loadCatalog} /> : <Checking known={known} catalog={catalog} />}</CheckStep>;

  return (
    <div className="modal-scrim setup-scrim" hidden={hidden}>
      {/* stepped aside (hidden) it is no dialog: the app's checks for an open modal (typing, the drawer, Escape) must not
          find it, as the drawer and the docked WebPanel drop theirs */}
      <section ref={surface} className="modal setup-dialog" role={hidden ? undefined : "dialog"} aria-modal={hidden ? undefined : true} aria-labelledby={hidden ? undefined : "setup-dialog-name"} tabIndex={-1}>
        <header className="modal-header setup-head">
          <span className="setup-brand" id="setup-dialog-name"><OvisMark width={24} height={24} />{t("Set up Ovis")}</span>
          {/* the steps' list sits here once the guide has more than one step */}
          {<StepList page={page} agent={catalog !== null && agentRows(catalog, ready).some((row) => installedHere(row, ready))} />}
          <button type="button" className="icon-button" aria-label={t("Close setup")} title={t("Close setup")} onClick={onClose}><X aria-hidden="true" /></button>
        </header>
        <p className="visually-hidden" role="status">{announced}</p>
        {body}
      </section>
    </div>
  );
}

type FirstFocus = MutableRefObject<HTMLElement | null>;

function StepTitle({ children, firstFocus }: { children: ReactNode; firstFocus: FirstFocus }) {
  const ref = useCallback((node: HTMLHeadingElement | null) => { firstFocus.current = node; }, [firstFocus]);
  return <h2 ref={ref} id="setup-step-title" className="setup-title" tabIndex={-1}>{children}</h2>;
}

function CheckStep({ onClose, notice, firstFocus, children }: { onClose: () => void; notice: ReactNode; firstFocus: FirstFocus; children: ReactNode }) {
  const t = useT();
  return (
    <>
      <div className="modal-body setup-body setup-body-single">
        <div className="setup-main">
          {children}
          {notice}
        </div>
      </div>
      <footer className="modal-footer setup-foot">
        <button type="button" className="btn btn-ghost setup-later" title={t("Reopen it in Settings → Agents.")} onClick={onClose}>{t("Set up later")}</button>
        <button type="button" className="btn btn-primary" disabled>{t("Continue")}<ArrowRight aria-hidden="true" /></button>
      </footer>
      {/* the title lives in the children; the check's own heading takes the focus */}
      <FocusTitle firstFocus={firstFocus} />
    </>
  );
}

function FocusTitle({ firstFocus }: { firstFocus: FirstFocus }) {
  useLayoutEffect(() => { firstFocus.current = document.getElementById("setup-step-title"); });
  return null;
}

function checkLine(t: Translate, status: CheckStatus): ReactNode {
  switch (status.kind) {
    case "looking": return <><LoaderCircle aria-hidden="true" className="setup-spin" /><span className="visually-hidden">{t("Looking")}</span></>;
    case "installed": return <><Check aria-hidden="true" />{status.version === null ? t("Installed") : t("Installed · v{version}", { version: status.version })}</>;
    case "missing": return t("Not installed");
    case "unknown": return t("Can't tell");
  }
}

function Checking({ known, catalog }: { known: readonly KnownAgent[]; catalog: readonly AgentCatalogRow[] | null }) {
  const t = useT();
  const lines = checkList(known, catalog);
  return (
    <>
      <h2 id="setup-step-title" className="setup-title" tabIndex={-1}>{t("Looking for agents…")}</h2>
      {lines.length > 0 && (
        <ul className="setup-check" aria-busy={catalog === null}>
          {lines.map((line) => (
            <li key={line.id} data-status={line.status.kind}>
              <AgentMark agent={line.id} size={18} />
              <span className="setup-check-name">{line.name}</span>
              <span className="setup-check-status">{checkLine(t, line.status)}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function CheckFailed({ error, onLookAgain }: { error: string | null; onLookAgain: () => void }) {
  const t = useT();
  return (
    <>
      <h2 id="setup-step-title" className="setup-title" tabIndex={-1}>{t("Couldn't look for agents")}</h2>
      {error !== null && <p className="setup-error" role="alert">{error}</p>}
      <div className="setup-actions">
        <button type="button" className="btn btn-primary" onClick={onLookAgain}><RotateCw aria-hidden="true" />{t("Look again")}</button>
      </div>
    </>
  );
}

interface StepsProps extends Pick<StepState, "page" | "setPage">, Pick<SetupGuideProps, "onEnableAlerts" | "notifications" | "settingsOpen" | "pushOn" | "sharedSettingsKnown" | "onOpenTerminal" | "onOpened" | "onOpenSettings" | "auth" | "security" | "onStarting" | "onPaired" | "onClose" | "opensAll"> {
  notice: ReactNode;
  usageOn: boolean;
  phoneFirst: boolean;
  onPhoneClosed: () => void;
  catalog: readonly AgentCatalogRow[];
  ready: readonly string[];
  machineId: string;
  onInstalled: (agent: string) => void;
  onLookAgain: () => void;
  firstFocus: FirstFocus;
}

function Steps({ page, setPage, onEnableAlerts, notifications, settingsOpen = false, pushOn = false, sharedSettingsKnown = false, catalog, ready, machineId, notice, onClose, onInstalled, onLookAgain, onOpenTerminal, onOpened, onOpenSettings, auth, security, onStarting, onPaired, usageOn, phoneFirst, onPhoneClosed, firstFocus, opensAll = false }: StepsProps) {
  const t = useT();
  const { settings, update } = useSettings();
  const agents = agentRows(catalog, ready);
  const installed = agents.filter((agent) => installedHere(agent, ready));
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = installed.find((agent) => agent.id === picked) ?? preferredAgent(installed, ready.at(-1) ?? null);
  const pageBefore = useRef(page);
  useEffect(() => { if (page === "done" && chosen === null) setPage("agent"); }, [page, chosen]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (pageBefore.current === page) return;
    pageBefore.current = page;
    document.getElementById("setup-step-title")?.focus({ preventScroll: true });
  }, [page]);
  // plan usage: nothing is read from the PC's sign-ins, nor turned on, before the user's own press on the agent step
  // (Continue); Set up later from the first step reads nothing
  // (usageReadAllowed: once usage is on, the guide reads it only while it stays on, as the server's settings say)
  const [usageArmed, setUsageArmed] = useState(() => browserStorage()?.getItem(USAGE_ARMED_KEY) ?? null);
  useEffect(() => { if (settings.showUsage && usageArmed === "1") setUsageArmed("on"); }, [settings.showUsage, usageArmed]);
  const armUsage = (): void => {
    const armed = settings.showUsage ? "on" : "1";
    setUsageArmed(armed);
    try { browserStorage()?.setItem(USAGE_ARMED_KEY, armed); } catch { /* not kept: the next press arms it again */ }
  };
  const signedIn = useSignedInUsage(ready, (refresh) => fetchUsage(refresh).then((report) => signedInAgents(report.providers)), settings.showUsage || !usageOn, () => update({ showUsage: true }), usageReadAllowed(usageArmed, settings.showUsage, sharedSettingsKnown));
  // Accounts are read on the server's PC, so only its own guide offers it, and a
  // watching device signs in to nothing
  const [signedHere, setSignedHere] = useState<readonly string[]>([]);
  const unsigned = machineId === "local" && auth?.role !== "watch" && signedIn !== null ? installed.filter((agent) => (agent.id === "claude" || agent.id === "codex") && !signedIn.includes(agent.id) && !signedHere.includes(agent.id)) : [];
  const [signingIn, setSigningIn] = useState<{ provider: "claude" | "codex"; default: true } | null>(null);
  // the tiles whose install runs: Look again waits for them (a fresh read would end their watch);
  // Start does not: an install runs on in its tab whatever the guide does
  const [installing, setInstalling] = useState<readonly string[]>([]);
  const busy = installing.length > 0;
  const onRunning = useCallback((id: string, running: boolean): void => setInstalling((list) => running ? (list.includes(id) ? list : [...list, id]) : list.filter((one) => one !== id)), []);
  const [installErrors, setInstallErrors] = useState<Readonly<Record<string, string>>>({});
  const onInstallError = useCallback((id: string, message: string | null): void => setInstallErrors((errors) => {
    if ((errors[id] ?? null) === message) return errors;
    const next = { ...errors };
    if (message === null) delete next[id]; else next[id] = message;
    return next;
  }), []);
  // a missing agent has its Install (the user's tap is the consent: the official installer runs in a terminal tab while a ring turns on the tile)
  const installedFromTile = (id: string): void => { onInstalled(id); setPicked(id); };
  const [moreShown, setMoreShown] = useState(false);
  const others = agents.filter((agent) => !installedHere(agent, ready));
  const listed = installed.length === 0 || moreShown ? agents : agents.filter((agent) => installedHere(agent, ready) || installing.includes(agent.id) || agent.id in installErrors);
  const tilesRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (moreShown) tilesRef.current?.querySelector<HTMLElement>(".setup-tile[data-missing] button:not(:disabled)")?.focus({ preventScroll: true });
  }, [moreShown]); // eslint-disable-line react-hooks/exhaustive-deps
  const folder = recentDirectories.read("local")[0] ?? HOME;
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [madeWithout, setMadeWithout] = useState<string | null>(null);

  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const start = async (): Promise<void> => {
    if (madeWithout !== null) { onOpened(madeWithout, false); return; }
    if (opening || chosen === null) return;
    onStarting?.();
    setOpening(true);
    setError(null);
    const launch = newSessionLaunch({ agent: chosen.id, model: "", effort: "", prompt: "" }, settings);
    if ("fault" in launch) { setOpening(false); setError(t("{agent} can't start here. Use the sidebar.", { agent: chosen.name })); return; }
    try {
      const result = await openInFolder((directory) => host.workspaces.createWorkspace(createRequest({ tab: null, directory, name: "" }, launch, null)), folder, HOME, (reason) => alive.current && reason instanceof ApiError && reason.code === "invalid_cwd");
      if (!alive.current) return;
      if (result.agent_started === false) {
        setOpening(false);
        setMadeWithout(result.pane_id);
        setError(t("{agent} didn't start. Its terminal shows why.", { agent: chosen.name }) + (result.error?.message ? ` (${result.error.message})` : ""));
        return;
      }
      onOpened(result.pane_id, true);
    } catch (reason: unknown) {
      if (!alive.current) return;
      setOpening(false);
      setError(userFailure(reason).kind === "unknown" ? t("Couldn't open the workspace.") : userErrorMessage(reason).message);
    }
  };

  const locked = opening || madeWithout !== null;
  const [phone, setPhoneState] = useState<PhoneBoxOpening | null>(phoneFirst ? "first-run" : null);
  const setPhone = (next: PhoneBoxOpening | null): void => { setPhoneState(next); if (next === null) onPhoneClosed(); };
  const startLabel = madeWithout !== null ? t("Open the workspace") : t("Start");
  const version = chosen?.state.installed === true ? chosen.state.version : null;
  const signInChosen = chosen !== null && unsigned.some((agent) => agent.id === chosen.id);
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const drawnSide: Mode = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;
  const themeSummary = [t(settings.theme === "system" ? "System" : settings.theme === "dark" ? "Dark" : "Light"), drawnThemeName(t, settings, drawnSide)].filter(Boolean).join(" · ");
  const pairedBefore = useOtherDevice((page === "phone" || page === "done") && !settingsOpen, page);
  const [alertsFailure, setAlertsFailure] = useState<string | null>(null);
  const [pairedNow, setPairedNow] = useState<string | null>(null);
  const settingsBefore = useRef(settingsOpen);
  useEffect(() => {
    if (settingsBefore.current && !settingsOpen) setPairedNow(null);
    settingsBefore.current = settingsOpen;
  }, [settingsOpen]);
  const phoneName = pairedNow ?? pairedBefore;
  const alertFilters = useAlertFilters();
  const alertKinds = alertMeWhenChips(t, settings, alertFilters, update, true).filter((chip) => chip.on && !(settings.alertDone === "always" && chip.label === t("Long turn finished"))).map((chip) => chip.label);
  const { health, checked, delivered } = usePushHealth();
  const alerts = alertsHere({ alertsOn: settings.alertsOn, notifications, desktop: desktopUpdateBridge() !== null, pushSupported: pushSupported(), pushOn, push: { checked, problem: health.problem, delivered }, confirmed: confirmation(registeredPushEndpoint()) });
  const uncheckable = useLongerThan(alerts === "checking", ALERTS_CHECK_GIVE_UP_MS);
  const alertsDone = alertsSurfaces(alerts).done;
  const alertsSummary = alertsDone === "done" && alertKinds.length > 0 ? alertKinds.join(", ") : null;
  const usageNote = signedIn !== null && signedIn.length > 0 && (settings.showUsage || usageOn) && <p className="setup-note"><Gauge aria-hidden="true" />{t("Your plan usage shows in the sidebar.")}</p>;
  const errorLine = error !== null && <p className="setup-error" role="alert">{error}</p>;
  const signInDialog = signingIn && <UsageSignInDialog request={signingIn} onOpenTerminal={(paneId) => { setSigningIn(null); onOpenTerminal(paneId); }} onSignedIn={() => setSignedHere((done) => [...done, signingIn.provider])} onClose={() => setSigningIn(null)} />;

  if (page === "theme") return (
    <>
      <ThemeStep firstFocus={firstFocus}>{errorLine}{notice}</ThemeStep>
      <footer className="modal-footer setup-foot">
        <button type="button" className="btn btn-ghost setup-later" title={t("Reopen it in Settings → Agents.")} onClick={onClose}>{t("Set up later")}</button>
        <button type="button" className="btn" disabled={locked} onClick={() => setPage("agent")}><ChevronLeft aria-hidden="true" />{t("Back")}</button>
        {madeWithout !== null
          ? <button type="button" className="btn btn-primary" onClick={() => void start()}><Play aria-hidden="true" />{t("Open the workspace")}</button>
          : <button type="button" className="btn btn-primary" disabled={locked} onClick={() => setPage("phone")}>{t("Continue")}<ArrowRight aria-hidden="true" /></button>}
      </footer>
    </>
  );

  if (page === "phone") return (
    <>
      <div className="modal-body setup-body">
        <div className="setup-main">
          <StepTitle firstFocus={firstFocus}>{t("Stay in touch")}</StepTitle>
          <AlertsPicture alerts={alerts} phoneName={phoneName} />
          <AlertsHere onEnable={onEnableAlerts} notifications={notifications} alerts={alerts} uncheckable={uncheckable} failure={alertsFailure} onFailure={setAlertsFailure} />
          {errorLine}
          {notice}
        </div>
        <aside className="setup-side setup-side-phone" aria-labelledby="setup-phone-label">
          <span className="setup-label" id="setup-phone-label">{t("On your phone")}</span>
          {phoneName !== null && <p className="setup-paired"><CircleCheck aria-hidden="true" />{t("{name} is connected.", { name: phoneName })}</p>}
          <PhonePanel auth={auth} security={security} opensAll={opensAll} onOpenSettings={() => onOpenSettings("environments")} onPaired={onPaired} onPhonePaired={setPairedNow} />
        </aside>
      </div>
      <footer className="modal-footer setup-foot">
        <button type="button" className="btn btn-ghost setup-later" title={t("Reopen it in Settings → Agents.")} onClick={onClose}>{t("Set up later")}</button>
        <button type="button" className="btn" disabled={locked} onClick={() => setPage("theme")}><ChevronLeft aria-hidden="true" />{t("Back")}</button>
        {madeWithout !== null
          ? <button type="button" className="btn btn-primary" onClick={() => void start()}><Play aria-hidden="true" />{t("Open the workspace")}</button>
          : chosen === null
            ? <button type="button" className="btn btn-primary" onClick={onClose}>{t("Done")}</button>
            : <button type="button" className="btn btn-primary" disabled={locked} onClick={() => setPage("done")}>{t("Continue")}<ArrowRight aria-hidden="true" /></button>}
      </footer>
    </>
  );

  if (page === "done" && chosen !== null) return (
    <>
      <div className="modal-body setup-body setup-body-single">
        <div className="setup-main">
          <StepTitle firstFocus={firstFocus}>{t("Ovis is ready")}</StepTitle>
          <p className="setup-lead">{folder === HOME
            ? t("{agent} starts in your home folder.", { agent: chosen.name })
            : t("{agent} starts in {folder}.", { folder, agent: chosen.name })}</p>
          <ul className="setup-list setup-summary">
            <li className="setup-item is-done"><CircleCheck role="img" aria-label={t("Done")} /><span className="setup-summary-row"><span className="setup-summary-name">{t("Agent")}</span><span>{version === null ? chosen.name : `${chosen.name} ${version}`}</span></span></li>
            <li className="setup-item is-done"><CircleCheck role="img" aria-label={t("Done")} /><span className="setup-summary-row"><span className="setup-summary-name">{t("Theme")}</span><span>{themeSummary}</span></span></li>
            <li className={phoneName !== null ? "setup-item is-done" : "setup-item"}>{phoneName !== null ? <CircleCheck role="img" aria-label={t("Done")} /> : <Circle role="img" aria-label={t("Not yet")} />}<span className="setup-summary-row"><span className="setup-summary-name">{t("Phone")}</span>
              {phoneName !== null ? <span>{phoneName}</span> : <span>{t("Later")} <button type="button" className="setup-link" disabled={locked} onClick={() => setPage("phone")}>{t("Connect now")}</button></span>}</span></li>
            <li className={alertsSummary === null ? "setup-item" : "setup-item is-done"}>{alertsSummary === null ? <Circle role="img" aria-label={t("Not yet")} /> : <CircleCheck role="img" aria-label={t("Done")} />}<span className="setup-summary-row"><span className="setup-summary-name">{t("Alerts")}</span><span>{alertsSummary ?? (alertsDone === "checking" ? (uncheckable ? t("Couldn't check alerts.") : t("Checking…")) : alertsDone === "unavailable" ? t("This address can't get alerts.") : t("Alerts off"))}</span></span></li>
          </ul>
          {usageNote}
          {errorLine}
          {notice}
        </div>
      </div>
      <footer className="modal-footer setup-foot">
        <button type="button" className="btn" disabled={locked} onClick={() => setPage("phone")}><ChevronLeft aria-hidden="true" />{t("Back")}</button>
        <button type="button" className="btn btn-primary" disabled={opening} onClick={() => void start()}><Play aria-hidden="true" />{startLabel}</button>
      </footer>
    </>
  );

  return (
    <>
      <div className="modal-body setup-body">
        <div className="setup-main">
          {installed.length > 0 ? (
            <>
              <StepTitle firstFocus={firstFocus}>{t("Pick an agent")}</StepTitle>
              <p className="setup-lead">{t("Found on this PC.")}</p>
            </>
          ) : (
            <>
              <StepTitle firstFocus={firstFocus}>{t("Install an agent")}</StepTitle>
              <p className="setup-lead">{t("Nothing installs until you press Install.")}</p>
            </>
          )}
          <ul ref={tilesRef} className="setup-found" aria-label={t("Agents")}>
            {listed.map((agent) => (
              <AgentTile key={agent.id} agent={agent} has={installedHere(agent, ready)} picked={chosen?.id === agent.id} locked={locked} machineId={machineId}
                onPick={setPicked} onOpenTerminal={onOpenTerminal} onRunning={onRunning} onInstalled={installedFromTile} onError={onInstallError} />
            ))}
          </ul>
          {Object.values(installErrors).map((message) => <p key={message} className="setup-error" role="alert">{message}</p>)}
          {((installed.length > 0 && others.length > 0 && !moreShown) || (!busy && !locked)) && (
            <p className="setup-muted setup-again">
              {installed.length > 0 && others.length > 0 && !moreShown && <button type="button" className="setup-link" onClick={() => setMoreShown(true)}>{t("{count} more agents", { count: others.length })}</button>}
              {!busy && !locked && <span>{t("Installed one already?")} <button type="button" className="setup-link" onClick={onLookAgain}>{t("Look again")}</button></span>}
            </p>
          )}
          {errorLine}
          {notice}
        </div>
        <aside className="setup-side" aria-label={chosen !== null ? chosen.name : t("Agents")}>
          {chosen !== null ? (
            <>
              <div className="setup-agent-head"><AgentMark agent={chosen.id} size={24} /><strong>{chosen.name}</strong></div>
              <ul className="setup-list">
                <li className="setup-item is-done"><CircleCheck aria-hidden="true" /><span>{version === null ? t("Installed") : t("Installed · v{version}", { version })}</span></li>
                {signInChosen && (
                  <li className="setup-item"><KeyRound aria-hidden="true" /><span>{t("{agent} needs a sign-in.", { agent: chosen.name })}{" "}
                    <button type="button" className="setup-link" disabled={locked} onClick={() => setSigningIn({ provider: chosen.id as "claude" | "codex", default: true })}>{t("Sign in to {agent}", { agent: chosen.name })}</button></span></li>
                )}
                <li className="setup-item"><Folder aria-hidden="true" /><span>{folder === HOME ? t("Starts in your home folder.") : t("Starts in {folder}.", { folder })}</span></li>
              </ul>
              {usageNote}
            </>
          ) : (
            <>
              <p className="setup-muted">{t("Install one to begin.")}</p>
              {/* with nothing installed there is no Done yet: the phone can be connected from here meanwhile */}
              <span className="setup-label" id="setup-phone-label">{t("On your phone")}</span>
              <div className="setup-actions">
                <button type="button" className="btn" aria-expanded={phone !== null} onClick={() => setPhone(phone === null ? "tap" : null)}><Smartphone aria-hidden="true" />{t("Connect your phone")}</button>
              </div>
              {phone !== null && <PhoneBox opening={phone} auth={auth} security={security} opensAll={opensAll} onOpenSettings={() => { setPhone(null); onOpenSettings("environments"); }} onPaired={onPaired} onPhonePaired={setPairedNow} onWithdraw={() => setPhone(null)} />}
            </>
          )}
        </aside>
      </div>
      <footer className="modal-footer setup-foot">
        <button type="button" className="btn btn-ghost setup-later" title={t("Reopen it in Settings → Agents.")} onClick={onClose}>{t("Set up later")}</button>
        {madeWithout !== null
          ? <button type="button" className="btn btn-primary" onClick={() => void start()}><Play aria-hidden="true" />{t("Open the workspace")}</button>
          : <button type="button" className="btn btn-primary" disabled={chosen === null || locked || busy} onClick={() => { armUsage(); setPage("theme"); }}>{t("Continue")}<ArrowRight aria-hidden="true" /></button>}
      </footer>
      {signInDialog}
    </>
  );
}

type GuidePage = "agent" | "theme" | "phone" | "done";
interface StepState { page: GuidePage; setPage: (page: GuidePage) => void }
const STEPS: readonly Exclude<GuidePage, "done">[] = ["agent", "theme", "phone"];

function StepList({ page, agent }: { page: GuidePage; agent: boolean }) {
  const t = useT();
  const pages: readonly GuidePage[] = agent ? [...STEPS, "done"] : STEPS;
  const at = Math.max(0, pages.indexOf(page));
  const done = (step: GuidePage, index: number): boolean => index < at && (step !== "agent" || agent);
  const labels: Record<GuidePage, string> = { agent: t("Agent"), theme: t("Theme"), phone: t("Phone and alerts"), done: t("Done") };
  return (
    <div className="setup-steps-bar">
      <ol className="setup-steps" aria-label={t("Steps")}>
        {pages.map((step, index) => (
          <li key={step} className={done(step, index) ? "is-done" : index === at ? "is-current" : undefined} aria-current={index === at ? "step" : undefined}>
            <span className="visually-hidden">{labels[step]}</span>
          </li>
        ))}
      </ol>
      <span className="setup-steps-count" aria-hidden="true">{at + 1} / {pages.length}</span>
    </div>
  );
}

function ThemePreview() {
  const t = useT();
  const rows = [
    { agent: "claude", name: "checkout-api", status: "blocked" },
    { agent: "codex", name: "web-dashboard", status: "working" },
    { agent: "opencode", name: "docs-site", status: "done" },
  ] as const;
  return (
    <div className="setup-preview" aria-hidden="true" inert>
      <div className="setup-preview-side">
        {rows.map((row, index) => (
          <div key={row.name} className={index === 0 ? "setup-preview-row is-selected" : "setup-preview-row"}>
            <AgentMark agent={row.agent} size={14} />
            <span className="setup-preview-name">{row.name}</span>
            <span className={`badge badge-${row.status} sidebar-status`} data-status={row.status}>
              {row.status === "blocked" ? <span className="sidebar-status-mark">?</span> : <span className="sidebar-status-dot" />}
            </span>
          </div>
        ))}
      </div>
      <div className="setup-preview-pane">
        <div className="setup-preview-head">
          <span className="setup-preview-title"><AgentMark agent="claude" size={14} />{t("Idempotent payments")}</span>
          <span className="setup-preview-lens"><span className="is-on">{t("Chat")}</span><span>{t("Terminal")}</span></span>
        </div>
        <div className="setup-preview-chat">
          <p className="setup-preview-user">{t("Nice. Now add a metric for replayed requests.")}</p>
          <p>{t("Adding a counter next to the existing request metrics.")}</p>
          <pre className="setup-preview-code"><span className="is-keyword">const</span> replays = <span className="is-function">counter</span>(<span className="is-string">"replays_total"</span>);{"\n"}replays.<span className="is-function">inc</span>({"{ route }"});</pre>
        </div>
        <pre className="setup-preview-term"><span className="is-dim">$</span> bun test metrics{"\n"}<span className="is-pass">12 pass</span> · 0 fail</pre>
      </div>
    </div>
  );
}

/**
 * The test is the page's own notification, as an open tab of Ovis shows its alerts, so it works in the
 * desktop app too, where web push does not reach; Settings → Alerts' test goes through the push service.
 */
function AlertsHere({ onEnable, notifications: state, alerts, uncheckable, failure, onFailure }: { onEnable: () => Promise<PushActionResult>; notifications: NotificationState; alerts: AlertsAnswer; uncheckable: boolean; failure: string | null; onFailure: (text: string | null) => void }) {
  const t = useT();
  const { settings, update } = useSettings();
  const filters = useAlertFilters();
  const [busy, setBusy] = useState<"enable" | "test" | null>(null);
  const [line, setLine] = useState<"sent" | "failed" | null>(null);
  const enable = async (): Promise<void> => {
    setBusy("enable");
    onFailure(null);
    try {
      const result = await onEnable();
      if (alertsFailed(result, desktopUpdateBridge() !== null) === false) { onFailure(null); return; }
      onFailure(alertsFailureText(t, result));
    } finally { setBusy(null); }
  };
  const test = async (): Promise<void> => {
    setBusy("test");
    setLine(null);
    try { setLine(await showTestNotification(t("Test alert"), t("This is how alerts look.")) ? "sent" : "failed"); } finally { setBusy(null); }
  };
  const shown = alertsSurfaces(alerts).step;
  const on = shown === "send-test";
  return (
    <div className="setup-field setup-alerts">
      {shown === "note" ? <p className="setup-note"><Info aria-hidden="true" />{t("This address can't get alerts.")}</p>
        : state === "denied" ? (
          <>
            <p className="setup-note setup-note-blocked"><TriangleAlert aria-hidden="true" /><span><strong>{t("Alerts are blocked.")}</strong> {inNativeApp() ? t("Allow them in the phone's Settings.") : t("Allow them in your browser settings.")}</span></p>
            {/* the try again: the browser's answer is read anew */}
            <div className="setup-actions">
              <button type="button" className="btn" disabled={busy !== null} onClick={() => void enable()}><Bell aria-hidden="true" />{busy === "enable" ? t("Turning alerts on…") : t("Try again")}</button>
            </div>
          </>
        ) : shown === "checking" ? <AlertsChecking uncheckable={uncheckable} onRetry={() => void refreshPushHealth(true)} />
        : !on && (
          <div className="setup-actions">
            <button type="button" className="btn" disabled={busy !== null} onClick={() => void enable()}><Bell aria-hidden="true" />{busy === "enable" ? t("Turning alerts on…") : t("Turn on alerts")}</button>
          </div>
        )}
      {/* Settings → Alerts' own chips, but Stopped on an error, which stays there */}
      <ChipToggles label={t("Alert me when")} chips={alertMeWhenChips(t, settings, filters, update, false)} />
      {on && pageNotifications() && (
        <div className="setup-actions">
          <button type="button" className="btn" disabled={busy !== null} onClick={() => void test()}><BellRing aria-hidden="true" />{busy === "test" ? t("Sending…") : t("Send test")}</button>
        </div>
      )}
      {/* always in the document, empty until there is something to say: a live region */}
      <p className="setup-muted" role="status">{failure !== null ? failure : line === "sent" ? t("Sent. Check your screen.") : line === "failed" ? t("Couldn't send the test.") : null}</p>
    </div>
  );
}

const THEMES_FIRST = 6;

function alertsFailureText(t: Translate, result: PushActionResult): string | null {
  if (result === "sent") return null;
  if (result === "permission") return inNativeApp() ? t("Allow them in the phone's Settings.") : t("Allow them in your browser settings.");
  if (result === "gone") return t("Alerts stopped here. Turn them on again.");
  if (result === "failed") return t("Couldn't send the test.");
  if (result === "unsupported") return t("This address can't get alerts.");
  return repairFailureText(t, result) ?? t("Couldn't send the test.");
}

function drawnThemeName(t: Translate, settings: Settings, side: Mode): string | null {
  if (settings.customThemes[side] === null) return t(THEME_NAMES[side === "dark" ? settings.darkTheme : settings.lightTheme]);
  const imported = chosenTheme(settings.customThemes, side);
  return imported === undefined ? null : themeLabel(t, imported, settings.customThemes.themes);
}

function ThemeStep({ firstFocus, children }: { firstFocus: FirstFocus; children: ReactNode }) {
  const t = useT();
  const { settings, update } = useSettings();
  const systemDark = useMediaQuery("(prefers-color-scheme: dark)");
  const side: Mode = settings.theme === "system" ? (systemDark ? "dark" : "light") : settings.theme;
  const [all, setAll] = useState(false);
  const cards = useRef<HTMLDivElement>(null);
  const current: ThemeId | null = settings.customThemes[side] === null ? (side === "dark" ? settings.darkTheme : settings.lightTheme) : null;
  const own = THEME_IDS.filter((id) => rowFor(id, side).mode === side);
  const others = THEME_IDS.filter((id) => rowFor(id, side).mode !== side);
  const keptBySide = useRef(new Map<Mode, Set<ThemeId>>());
  const kept = keptBySide.current.get(side) ?? new Set<ThemeId>();
  keptBySide.current.set(side, kept);
  if (current !== null && !own.slice(0, THEMES_FIRST).includes(current)) kept.add(current);
  const shown = all ? [...own, ...others] : own.slice(0, THEMES_FIRST).concat([...own.slice(THEMES_FIRST), ...others].filter((id) => kept.has(id)));
  const pick = (id: ThemeId): void => update((latest) => ({ ...pickTheme(latest, side, id), customThemes: { ...latest.customThemes, [side]: null } }));
  const step = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (delta === 0 && event.key !== "Home" && event.key !== "End") return;
    const list = [...(cards.current?.querySelectorAll<HTMLElement>("[data-theme-card]") ?? [])];
    const at = list.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? shown.length - 1 : (at + delta + shown.length) % shown.length;
    event.preventDefault();
    const id = shown[next];
    if (id !== undefined) pick(id);
    list[next]?.focus();
  };
  const allBefore = useRef(all);
  useEffect(() => {
    if (allBefore.current === all) return;
    allBefore.current = all;
    const first = shown.find((id) => !own.slice(0, THEMES_FIRST).includes(id) && id !== current);
    if (first !== undefined) cards.current?.querySelector<HTMLElement>(`[data-theme-card="${first}"]`)?.focus({ preventScroll: false });
  }, [all]); // eslint-disable-line react-hooks/exhaustive-deps
  const cardsHadFocus = useRef(false);
  const sideBefore = useRef(side);
  useLayoutEffect(() => {
    if (sideBefore.current === side) return;
    sideBefore.current = side;
    const group = cards.current;
    if (!cardsHadFocus.current || group === null || group.contains(document.activeElement)) return;
    (group.querySelector<HTMLElement>("[aria-checked='true']") ?? group.querySelector<HTMLElement>("[data-theme-card]"))?.focus();
  }, [side]);
  const sideLabel = t(side === "dark" ? "Dark theme" : "Light theme");
  return (
    <div className="modal-body setup-body">
      <div className="setup-main">
        <StepTitle firstFocus={firstFocus}>{t("Pick a look")}</StepTitle>
        <p className="setup-lead">{t("Change it later in Settings.")}</p>
        <div className="setup-field">
          <span className="setup-label" aria-hidden="true">{t("Theme")}</span>
          <Segmented label={t("Theme")} value={settings.theme} onChange={(theme) => update({ theme })} options={[{ value: "system", label: t("System") }, { value: "light", label: t("Light") }, { value: "dark", label: t("Dark") }]} />
          <p className="setup-muted">{settings.theme === "system" ? t(side === "dark" ? "Follows this computer. It is dark now." : "Follows this computer. It is light now.") : t("Every device gets this theme.")}</p>
        </div>
        <div className="setup-field">
          <span className="setup-label" aria-hidden="true">{sideLabel}</span>
          <div ref={cards} className="setup-theme-cards" role="radiogroup" aria-label={sideLabel} onKeyDown={step} onFocus={() => { cardsHadFocus.current = true; }} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null) && event.relatedTarget !== null) cardsHadFocus.current = false; }}>
            {shown.map((id, index) => <ThemeCard key={id} card={id} name={t(THEME_NAMES[id])} row={rowFor(id, side)} side={side} checked={current === id} focusable={current === null ? index === 0 : current === id} onPick={() => pick(id)} />)}
          </div>
          {!all && <button type="button" className="setup-link" onClick={() => setAll(true)}>{t("Show all themes")}</button>}
        </div>
        {children}
      </div>
      <aside className="setup-side" aria-labelledby="setup-theme-preview">
        <span className="setup-label" id="setup-theme-preview">{t("Preview")}</span>
        <ThemePreview />
        <p className="setup-text">{[t(side === "dark" ? "Dark" : "Light"), drawnThemeName(t, settings, side)].filter(Boolean).join(" · ")}</p>
      </aside>
    </div>
  );
}

export { SetupGuideResume } from "./SetupGuideResume.tsx";

function AlertsPicture({ alerts, phoneName }: { alerts: AlertsAnswer; phoneName: string | null }) {
  const t = useT();
  return (
    <>
      <div className="setup-alert-sample" role="img" aria-label={t("A sample alert: Claude Code needs your input")}>
        <OvisMark width={28} height={28} />
        <span className="setup-alert-sample-text">
          <span className="setup-alert-sample-title">Claude Code · api-server</span>
          <span>{t("Needs your input")}</span>
        </span>
        <span className="setup-alert-sample-time">{t("now")}</span>
      </div>
      <ul className="setup-alert-where">
        <li><span className="setup-label">{t("This computer")}</span>{alerts === "on" ? t("Alerts are on.") : alerts === "checking" ? t("Checking…") : alerts === "unavailable" ? t("This address can't get alerts.") : t("Alerts are off.")}</li>
        <li><span className="setup-label">{t("Phone")}</span>{phoneName === null ? t("Alerts reach it once connected.") : t("Alerts reach {name} when it allows them.", { name: phoneName })}</li>
      </ul>
    </>
  );
}

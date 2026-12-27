import { Dialog } from "@base-ui/react/dialog";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type ReactNode } from "react";
import { ArrowRight, Bell, BellRing, Check, ChevronLeft, Circle, CircleCheck, TriangleAlert, Folder, Gauge, Info, KeyRound, LoaderCircle, Play, RotateCw, Smartphone, X } from "lucide-react";

import type { AgentCatalogEntry, AgentCatalogRow } from "../../../../packages/protocol/agent-catalog.ts";
import type { HealthAuth } from "../../../../packages/protocol/protocol.ts";
import type { SecurityFacts } from "../lib/useAccess.ts";
import { ApiError } from "@ovis/sdk/host";
import { fetchAgentCatalog, fetchUsage } from "../lib/api.ts";
import { host } from "../../../../next/bridge/lib/host.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { createRequest, newSessionLaunch } from "../lib/newSession.ts";
import { isLoopbackHost } from "../../../../next/bridge/lib/phone.ts";
import { recentDirectories } from "../lib/recent-directories.ts";
import { useSettings } from "../lib/settings.ts";
import type { Settings } from "../lib/settings-model.ts";
import { useAlertFilters } from "../../../../next/bridge/lib/alertFilters.ts";
import { alertMeWhenChips } from "./AlertChips.tsx";
import { pageNotifications, showTestNotification, type NotificationState } from "../../../../next/bridge/lib/notifications.ts";
import { refreshPushHealth, usePushHealth, type PushActionResult } from "../../../../next/bridge/lib/pushHealth.ts";
import { pickTheme, rowFor, THEME_IDS, type Mode, type ThemeId } from "../lib/themes.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { agentRows, checkList, foundAgents, installedHere, phoneBoxOpensFirst, openInFolder, preferredAgent, settleDelay, setupView, signedInAgents, turnsUsageOn, type CheckStatus, type GuideEvent, type GuideState, type PcCheck, type PhoneBoxOpening } from "../lib/setupGuideFlow.ts";
import { focusInOtherModal, nativeModalOver, useFocusTrap } from "../lib/useFocusTrap.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { useSheetSwipe } from "../lib/sheets.ts";
import { browserStorage, USAGE_ARMED_KEY, usageReadAllowed } from "../../../../next/bridge/lib/firstHints.ts";
import { useOtherDevice, useSignedInUsage } from "../lib/useSetupGuide.ts";
import { userErrorMessage, userFailure } from "../lib/userError.ts";
import { AgentMark } from "./AgentMark.tsx";
import { AgentTile } from "./AgentTile.tsx";
import { OvisMark } from "./OvisMark.tsx";
import { ChipToggles, Segmented } from "./SettingsControls.tsx";
import { ThemeCard, THEME_NAMES } from "./ThemeCard.tsx";
import { themeLabel } from "./ThemeFiles.tsx";
import { repairFailureText } from "./PushHealthNotice.tsx";
import { inNativeApp } from "../../../../next/bridge/lib/nativeApp.ts";
import { alertsFailed, alertsHere, alertsSurfaces, type AlertsHere as AlertsAnswer } from "../lib/setupGuideFlow.ts";
import { pushSupported, registeredPushEndpoint } from "../../../../next/bridge/lib/push.ts";
import { confirmation } from "../../../../next/bridge/lib/pushConfirm.ts";
import { AlertsChecking, ALERTS_CHECK_GIVE_UP_MS, useLongerThan } from "./AlertsChecking.tsx";
import { chosenTheme } from "../../../../packages/terminal/themes/customThemes.ts";
import { TelemetryNotice } from "./TelemetryControls.tsx";
import { tally, usageCounters } from "../lib/usageCounters.ts";
import { UsageSignInDialog } from "./UsageSignInDialog.tsx";
import { cn } from "./ui/cn.ts";
import "./SetupGuide.css";
import { onPhone, PhoneBox, PhonePanel } from "./SetupGuidePhone.tsx";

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
  const surface = useRef<HTMLDivElement | null>(null);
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
  }, [view, hidden]);

  const notice = <TelemetryNotice inline enabled={!hidden} onOpen={props.onOpenTelemetry} />;
  let body: ReactNode;
  if (view === "agents" && catalog !== null) body = <Steps page={page} setPage={setPage} onEnableAlerts={props.onEnableAlerts} notifications={props.notifications} settingsOpen={props.settingsOpen} pushOn={props.pushOn} sharedSettingsKnown={props.sharedSettingsKnown} catalog={catalog} ready={ready} machineId={machineId} onClose={onClose} onInstalled={agentInstalled} onLookAgain={loadCatalog} onOpenTerminal={props.onOpenTerminal} onOpened={props.onOpened} onOpenSettings={props.onOpenSettings} auth={props.auth} security={props.security} opensAll={props.opensAll} onStarting={props.onStarting} onPaired={props.onPaired} usageOn={turnsUsageOn(props.state)} phoneFirst={!phoneClosed && phoneBoxOpensFirst(props.state, isLoopbackHost(window.location.hostname))} onPhoneClosed={() => setPhoneClosed(true)} notice={notice} firstFocus={firstFocus} />;
  else body = <CheckStep onClose={onClose} notice={notice} firstFocus={firstFocus}>{view === "failed" ? <CheckFailed error={catalogError} onLookAgain={loadCatalog} /> : <Checking known={known} catalog={catalog} />}</CheckStep>;

  return (
    <Dialog.Root
      open
      modal={false}
      disablePointerDismissal
      onOpenChange={(nextOpen, details) => {
        if (nextOpen) return;
        if (hidden || nativeModalOver(surface.current)) {
          details.cancel();
          details.allowPropagation();
          return;
        }
        if (details.reason === "escape-key") {
          const key = details.event as KeyboardEvent;
          if (key.isComposing === true || key.keyCode === 229 || focusInOtherModal(surface.current)) {
            details.cancel();
            details.allowPropagation();
            return;
          }
          details.event.stopPropagation();
        }
        onClose();
      }}
    >
      <Dialog.Portal>
        <SetupGuidePopup hidden={hidden} onClose={onClose} firstFocus={firstFocus} surfaceRef={surface}>
          <header className="modal-header setup-head grid flex-none grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-[var(--space-4)] h-[56px] py-0 px-[var(--space-8)] max-[640px]:px-[var(--space-5)] border-b [border-bottom-width:var(--hairline)] border-border text-text text-md">
            <span className="setup-brand inline-flex items-center gap-[var(--space-2)] min-w-0 text-text-strong font-semibold whitespace-nowrap [&_img]:flex-none [&_img]:w-[var(--space-6)] [&_img]:h-[var(--space-6)] [&_img]:rounded-sm" id="setup-dialog-name"><OvisMark width={24} height={24} />{t("Set up Ovis")}</span>
            {/* the steps' list sits here once the guide has more than one step */}
            {<StepList page={page} agent={catalog !== null && agentRows(catalog, ready).some((row) => installedHere(row, ready))} />}
            <button type="button" className="icon-button justify-self-end -me-[var(--space-2)]" aria-label={t("Close setup")} title={t("Close setup")} onClick={onClose}><X aria-hidden="true" /></button>
          </header>
          <p className="visually-hidden" role="status">{announced}</p>
          {body}
        </SetupGuidePopup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Mounted inside Dialog.Portal so useFocusTrap and useSheetSwipe run once the portal surface is in the DOM. */
function SetupGuidePopup({ hidden, onClose, firstFocus, surfaceRef, children }: { hidden: boolean; onClose: () => void; firstFocus: FirstFocus; surfaceRef: MutableRefObject<HTMLDivElement | null>; children: ReactNode }) {
  const trapRef = useFocusTrap<HTMLDivElement>(!hidden, { initialFocus: firstFocus });
  useSheetSwipe(trapRef, hidden ? null : onClose);
  usePhoneSheetBack(onClose, !hidden);
  const setSurface = useCallback((node: HTMLDivElement | null) => {
    trapRef.current = node;
    surfaceRef.current = node;
  }, [trapRef, surfaceRef]);
  return (
    <Dialog.Viewport
      hidden={hidden}
      className="modal-scrim setup-scrim fixed inset-0 z-[calc(var(--z-modal)-1)] flex items-center justify-center bg-scrim max-[640px]:items-end max-[640px]:p-0 [&[hidden]]:hidden"
    >
      <Dialog.Popup
        ref={setSurface}
        initialFocus={false}
        finalFocus={false}
        className="modal setup-dialog flex flex-col overflow-hidden rounded-xl border border-border-hairline-active bg-panel shadow-dialog max-[640px]:rounded-b-none [@media(max-width:640px)]:h-[92%] w-[min(100%,1200px)] min-[641px]:h-[min(100%,675px)] focus:outline-none"
        render={(popupProps) => (
          // stepped aside (hidden) it is no dialog: the app's checks for an open modal (typing, the drawer, Escape) must not
          // find it, as the drawer and the docked WebPanel drop theirs
          <section
            {...popupProps}
            role={hidden ? undefined : "dialog"}
            aria-modal={hidden ? undefined : true}
            aria-labelledby={hidden ? undefined : "setup-dialog-name"}
          />
        )}
      >
        {children}
      </Dialog.Popup>
    </Dialog.Viewport>
  );
}

type FirstFocus = MutableRefObject<HTMLElement | null>;

const BODY_TWO_CLS =
  "modal-body setup-body flex-1 min-h-0 overflow-y-auto grid grid-cols-[minmax(0,5fr)_minmax(0,6fr)] max-[960px]:grid-cols-[minmax(0,1fr)] max-[960px]:gap-y-[var(--space-6)] items-start content-start gap-x-[var(--space-8)] p-[var(--space-8)] max-[640px]:p-[var(--space-5)]";
const BODY_SINGLE_CLS =
  "modal-body setup-body setup-body-single flex-1 min-h-0 overflow-y-auto grid grid-cols-[minmax(0,1fr)] items-start p-[var(--space-8)] max-[640px]:p-[var(--space-5)]";
const MAIN_CLS = "setup-main flex flex-col gap-[var(--space-4)] min-w-0";
const SIDE_CLS =
  "setup-side flex flex-col gap-[var(--space-4)] min-w-0 p-[var(--space-6)] border border-border rounded-lg bg-bg";
const FOOT_CLS =
  "modal-footer setup-foot flex flex-none flex-wrap justify-end items-center gap-2 min-h-[64px] border-t border-border py-[var(--space-3)] px-[var(--space-8)] max-[640px]:px-[var(--space-5)] [&_.btn]:inline-flex [&_.btn]:items-center [&_.btn]:gap-[var(--space-1-5)] [&_.btn-primary]:min-w-[var(--btn-submit-min-w)] [&_.btn_svg]:w-[var(--icon-size-sm)] [&_.btn_svg]:h-[var(--icon-size-sm)] max-[640px]:[&_.btn:not(.btn-ghost)]:min-h-[var(--touch-target)]";
const LATER_CLS =
  "btn btn-ghost setup-later -ms-[var(--space-3)] me-auto text-text-dim max-[640px]:flex-[1_1_100%] max-[640px]:justify-start";
const TITLE_CLS = "m-0 text-text-strong text-title font-semibold leading-[var(--lh-tight)] text-balance focus:outline-none";
const LEAD_CLS = "setup-lead m-0 -mt-[var(--space-2)] mb-[var(--space-2)] max-w-[34em] text-text text-lg leading-[var(--lh-base)] text-balance";
const LABEL_CLS = "setup-label block text-text-dim text-sm";
const TEXT_CLS = "setup-text m-0 text-text text-md leading-[var(--lh-base)]";
const MUTED_CLS = "setup-muted m-0 text-text-dim text-sm";
const ERROR_CLS = "setup-error m-0 py-[var(--space-2)] px-[var(--space-3)] rounded-md bg-danger-tint text-danger-text text-sm";
const ITEM_CLS =
  "setup-item flex items-start gap-[var(--space-2)] text-text text-md leading-[var(--lh-base)] [&>svg]:flex-none [&>svg]:w-[var(--icon-size-md)] [&>svg]:h-[var(--icon-size-md)] [&>svg]:mt-[calc((var(--fs-md)*var(--lh-base)-var(--icon-size-md))/2)] [&_.setup-link]:min-h-0 [&_.setup-link]:text-[inherit]";

function StepTitle({ children, firstFocus }: { children: ReactNode; firstFocus: FirstFocus }) {
  const ref = useCallback((node: HTMLHeadingElement | null) => { firstFocus.current = node; }, [firstFocus]);
  return <h2 ref={ref} id="setup-step-title" className={`setup-title ${TITLE_CLS}`} tabIndex={-1}>{children}</h2>;
}

function CheckStep({ onClose, notice, firstFocus, children }: { onClose: () => void; notice: ReactNode; firstFocus: FirstFocus; children: ReactNode }) {
  const t = useT();
  return (
    <>
      <div className={BODY_SINGLE_CLS}>
        <div className={MAIN_CLS}>
          {children}
          {notice}
        </div>
      </div>
      <footer className={FOOT_CLS}>
        <button type="button" className={LATER_CLS} title={t("Reopen it in Settings → Agents.")} onClick={onClose}>{t("Set up later")}</button>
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
      <h2 id="setup-step-title" className={`setup-title ${TITLE_CLS}`} tabIndex={-1}>{t("Looking for agents…")}</h2>
      {lines.length > 0 && (
        <ul className="setup-check grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-y-[var(--space-half)] gap-x-[var(--space-4)] m-0 py-[var(--space-3)] px-[var(--space-4)] border border-border rounded-lg bg-panel list-none" aria-busy={catalog === null}>
          {lines.map((line) => (
            <li key={line.id} data-status={line.status.kind} className="flex items-center gap-[var(--space-2)] min-h-[var(--avatar-size)] text-sm">
              <AgentMark agent={line.id} size={18} />
              <span className="setup-check-name flex-1 min-w-0 overflow-hidden text-text text-ellipsis whitespace-nowrap">{line.name}</span>
              <span className={cn("setup-check-status inline-flex items-center gap-[var(--space-1)] whitespace-nowrap [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]", line.status.kind === "installed" ? "text-status-done" : "text-text-dim")}>{checkLine(t, line.status)}</span>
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
      <h2 id="setup-step-title" className={`setup-title ${TITLE_CLS}`} tabIndex={-1}>{t("Couldn't look for agents")}</h2>
      {error !== null && <p className={ERROR_CLS} role="alert">{error}</p>}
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
      setError(userFailure(reason).kind === "unknown" && !(reason instanceof ApiError && reason.code === "permission_denied") ? t("Couldn't open the workspace.") : userErrorMessage(reason).message);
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
  const alerts = alertsHere({ alertsOn: settings.alertsOn, notifications, pushSupported: pushSupported(), pushOn, push: { checked, problem: health.problem, delivered }, confirmed: confirmation(registeredPushEndpoint()) });
  const uncheckable = useLongerThan(alerts === "checking", ALERTS_CHECK_GIVE_UP_MS);
  const alertsDone = alertsSurfaces(alerts).done;
  const alertsSummary = alertsDone === "done" && alertKinds.length > 0 ? alertKinds.join(", ") : null;
  const usageNote = signedIn !== null && signedIn.length > 0 && (settings.showUsage || usageOn) && <p className="setup-note"><Gauge aria-hidden="true" />{t("Your plan usage shows in the sidebar.")}</p>;
  const errorLine = error !== null && <p className={ERROR_CLS} role="alert">{error}</p>;
  const signInDialog = signingIn && <UsageSignInDialog request={signingIn} onOpenTerminal={(paneId) => { setSigningIn(null); onOpenTerminal(paneId); }} onSignedIn={() => setSignedHere((done) => [...done, signingIn.provider])} onClose={() => setSigningIn(null)} />;

  if (page === "theme") return (
    <>
      <ThemeStep firstFocus={firstFocus}>{errorLine}{notice}</ThemeStep>
      <footer className={FOOT_CLS}>
        <button type="button" className={LATER_CLS} title={t("Reopen it in Settings → Agents.")} onClick={onClose}>{t("Set up later")}</button>
        <button type="button" className="btn" disabled={locked} onClick={() => setPage("agent")}><ChevronLeft aria-hidden="true" />{t("Back")}</button>
        {madeWithout !== null
          ? <button type="button" className="btn btn-primary" onClick={() => void start()}><Play aria-hidden="true" />{t("Open the workspace")}</button>
          : <button type="button" className="btn btn-primary" disabled={locked} onClick={() => setPage("phone")}>{t("Continue")}<ArrowRight aria-hidden="true" /></button>}
      </footer>
    </>
  );

  if (page === "phone") return (
    <>
      <div className={BODY_TWO_CLS}>
        <div className={MAIN_CLS}>
          <StepTitle firstFocus={firstFocus}>{t("Stay in touch")}</StepTitle>
          <AlertsPicture alerts={alerts} phoneName={phoneName} />
          <AlertsHere onEnable={onEnableAlerts} notifications={notifications} alerts={alerts} uncheckable={uncheckable} failure={alertsFailure} onFailure={setAlertsFailure} />
          {errorLine}
          {notice}
        </div>
        <aside className="setup-side setup-side-phone flex flex-col gap-[var(--space-3)] min-w-0 p-[var(--space-5)] border border-border rounded-lg bg-bg" aria-labelledby="setup-phone-label">
          <span className={LABEL_CLS} id="setup-phone-label">{t("On your phone")}</span>
          {phoneName !== null && <p className="setup-paired inline-flex items-center gap-[var(--space-1)] m-0 text-status-done [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)]"><CircleCheck aria-hidden="true" />{t("{name} is connected.", { name: phoneName })}</p>}
          <PhonePanel auth={auth} security={security} opensAll={opensAll} onOpenSettings={() => onOpenSettings("environments")} onPaired={onPaired} onPhonePaired={setPairedNow} />
        </aside>
      </div>
      <footer className={FOOT_CLS}>
        <button type="button" className={LATER_CLS} title={t("Reopen it in Settings → Agents.")} onClick={onClose}>{t("Set up later")}</button>
        <button type="button" className="btn" disabled={locked} onClick={() => setPage("theme")}><ChevronLeft aria-hidden="true" />{t("Back")}</button>
        {madeWithout !== null
          ? <button type="button" className="btn btn-primary" onClick={() => void start()}><Play aria-hidden="true" />{t("Open the workspace")}</button>
          : chosen === null
            ? <button type="button" className="btn btn-primary" onClick={() => { tally(() => usageCounters.count("setup_guide_done")); onClose(); }}>{t("Done")}</button>
            : <button type="button" className="btn btn-primary" disabled={locked} onClick={() => setPage("done")}>{t("Continue")}<ArrowRight aria-hidden="true" /></button>}
      </footer>
    </>
  );

  if (page === "done" && chosen !== null) return (
    <>
      <div className={BODY_SINGLE_CLS}>
        <div className={MAIN_CLS}>
          <StepTitle firstFocus={firstFocus}>{t("Ovis is ready")}</StepTitle>
          <p className={LEAD_CLS}>{folder === HOME
            ? t("{agent} starts in your home folder.", { agent: chosen.name })
            : t("{agent} starts in {folder}.", { folder, agent: chosen.name })}</p>
          <ul className="setup-list setup-summary flex flex-col gap-[var(--space-3)] m-0 p-0 list-none">
            <li className={`${ITEM_CLS} is-done [&>svg]:text-status-done`}><CircleCheck role="img" aria-label={t("Done")} /><span className="setup-summary-row flex flex-wrap gap-y-[var(--space-1)] gap-x-[var(--space-4)]"><span className="setup-summary-name min-w-[6em] text-text-dim">{t("Agent")}</span><span>{version === null ? chosen.name : `${chosen.name} ${version}`}</span></span></li>
            <li className={`${ITEM_CLS} is-done [&>svg]:text-status-done`}><CircleCheck role="img" aria-label={t("Done")} /><span className="setup-summary-row flex flex-wrap gap-y-[var(--space-1)] gap-x-[var(--space-4)]"><span className="setup-summary-name min-w-[6em] text-text-dim">{t("Theme")}</span><span>{themeSummary}</span></span></li>
            <li className={cn(ITEM_CLS, phoneName !== null ? "is-done [&>svg]:text-status-done" : "[&>svg]:text-text-dim")}>{phoneName !== null ? <CircleCheck role="img" aria-label={t("Done")} /> : <Circle role="img" aria-label={t("Not yet")} />}<span className="setup-summary-row flex flex-wrap gap-y-[var(--space-1)] gap-x-[var(--space-4)]"><span className="setup-summary-name min-w-[6em] text-text-dim">{t("Phone")}</span>
              {phoneName !== null ? <span>{phoneName}</span> : <span>{t("Later")} <button type="button" className="setup-link" disabled={locked} onClick={() => setPage("phone")}>{t("Connect now")}</button></span>}</span></li>
            <li className={cn(ITEM_CLS, alertsSummary === null ? "[&>svg]:text-text-dim" : "is-done [&>svg]:text-status-done")}>{alertsSummary === null ? <Circle role="img" aria-label={t("Not yet")} /> : <CircleCheck role="img" aria-label={t("Done")} />}<span className="setup-summary-row flex flex-wrap gap-y-[var(--space-1)] gap-x-[var(--space-4)]"><span className="setup-summary-name min-w-[6em] text-text-dim">{t("Alerts")}</span><span>{alertsSummary ?? (alertsDone === "checking" ? (uncheckable ? t("Couldn't check alerts.") : t("Checking…")) : alertsDone === "unavailable" ? t("This address can't get alerts.") : t("Alerts off"))}</span></span></li>
          </ul>
          {usageNote}
          {errorLine}
          {notice}
        </div>
      </div>
      <footer className={FOOT_CLS}>
        <button type="button" className="btn" disabled={locked} onClick={() => setPage("phone")}><ChevronLeft aria-hidden="true" />{t("Back")}</button>
        <button type="button" className="btn btn-primary" disabled={opening} onClick={() => void start()}><Play aria-hidden="true" />{startLabel}</button>
      </footer>
    </>
  );

  return (
    <>
      <div className={BODY_TWO_CLS}>
        <div className={MAIN_CLS}>
          {installed.length > 0 ? (
            <>
              <StepTitle firstFocus={firstFocus}>{t("Pick an agent")}</StepTitle>
              <p className={LEAD_CLS}>{t("Found on this PC.")}</p>
            </>
          ) : (
            <>
              <StepTitle firstFocus={firstFocus}>{t("Install an agent")}</StepTitle>
              <p className={LEAD_CLS}>{t("Nothing installs until you press Install.")}</p>
            </>
          )}
          <ul ref={tilesRef} className="setup-found" aria-label={t("Agents")}>
            {listed.map((agent) => (
              <AgentTile key={agent.id} agent={agent} has={installedHere(agent, ready)} picked={chosen?.id === agent.id} locked={locked} machineId={machineId}
                onPick={setPicked} onOpenTerminal={onOpenTerminal} onRunning={onRunning} onInstalled={installedFromTile} onError={onInstallError} />
            ))}
          </ul>
          {Object.values(installErrors).map((message) => <p key={message} className={ERROR_CLS} role="alert">{message}</p>)}
          {((installed.length > 0 && others.length > 0 && !moreShown) || (!busy && !locked)) && (
            <p className={`${MUTED_CLS} setup-again flex flex-wrap items-center gap-y-[var(--space-2)] gap-x-[var(--space-6)] [&>span]:inline-flex [&>span]:items-center [&>span]:gap-[var(--space-2)]`}>
              {installed.length > 0 && others.length > 0 && !moreShown && <button type="button" className="setup-link" onClick={() => setMoreShown(true)}>{t("{count} more agents", { count: others.length })}</button>}
              {!busy && !locked && <span>{t("Installed one already?")} <button type="button" className="setup-link" onClick={onLookAgain}>{t("Look again")}</button></span>}
            </p>
          )}
          {errorLine}
          {notice}
        </div>
        <aside className={SIDE_CLS} aria-label={chosen !== null ? chosen.name : t("Agents")}>
          {chosen !== null ? (
            <>
              <div className="setup-agent-head flex items-center gap-[var(--space-2)] text-text-strong text-lg"><AgentMark agent={chosen.id} size={24} /><strong>{chosen.name}</strong></div>
              <ul className="setup-list flex flex-col gap-[var(--space-3)] m-0 p-0 list-none">
                <li className={`${ITEM_CLS} is-done [&>svg]:text-status-done`}><CircleCheck aria-hidden="true" /><span>{version === null ? t("Installed") : t("Installed · v{version}", { version })}</span></li>
                {signInChosen && (
                  <li className={`${ITEM_CLS} [&>svg]:text-text-dim`}><KeyRound aria-hidden="true" /><span>{t("{agent} needs a sign-in.", { agent: chosen.name })}{" "}
                    <button type="button" className="setup-link" disabled={locked} onClick={() => setSigningIn({ provider: chosen.id as "claude" | "codex", default: true })}>{t("Sign in to {agent}", { agent: chosen.name })}</button></span></li>
                )}
                <li className={`${ITEM_CLS} [&>svg]:text-text-dim`}><Folder aria-hidden="true" /><span>{folder === HOME ? t("Starts in your home folder.") : t("Starts in {folder}.", { folder })}</span></li>
              </ul>
              {usageNote}
            </>
          ) : (
            <>
              <p className={MUTED_CLS}>{t("Install one to begin.")}</p>
              {/* with nothing installed there is no Done yet: the phone can be connected from here meanwhile */}
              <span className={LABEL_CLS} id="setup-phone-label">{t("On your phone")}</span>
              <div className="setup-actions">
                <button type="button" className="btn" aria-expanded={phone !== null} onClick={() => setPhone(phone === null ? "tap" : null)}><Smartphone aria-hidden="true" />{t("Connect your phone")}</button>
              </div>
              {phone !== null && <PhoneBox opening={phone} auth={auth} security={security} opensAll={opensAll} onOpenSettings={() => { setPhone(null); onOpenSettings("environments"); }} onPaired={onPaired} onPhonePaired={setPairedNow} onWithdraw={() => setPhone(null)} />}
            </>
          )}
        </aside>
      </div>
      <footer className={FOOT_CLS}>
        <button type="button" className={LATER_CLS} title={t("Reopen it in Settings → Agents.")} onClick={onClose}>{t("Set up later")}</button>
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
    <div className="setup-steps-bar flex items-center gap-[var(--space-3)]">
      <ol className="setup-steps flex gap-[var(--space-1)] m-0 p-0 list-none max-[640px]:sr-only" aria-label={t("Steps")}>
        {pages.map((step, index) => {
          const isDone = done(step, index);
          const isCurrent = !isDone && index === at;
          return (
            <li key={step} className={cn("h-[var(--relay-step-bar)] rounded-pill", isCurrent ? "is-current w-10 bg-primary" : isDone ? "is-done w-7 bg-text-dim" : "w-7 bg-switch-track shadow-inset")} aria-current={index === at ? "step" : undefined}>
              <span className="visually-hidden">{labels[step]}</span>
            </li>
          );
        })}
      </ol>
      <span className="setup-steps-count text-text-dim text-sm tabular-nums" aria-hidden="true">{at + 1} / {pages.length}</span>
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
    <div className="setup-preview grid grid-cols-[minmax(0,2fr)_minmax(0,5fr)] overflow-hidden border border-border rounded-md bg-bg text-text text-xs leading-[var(--lh-base)]" aria-hidden="true" inert>
      <div className="setup-preview-side flex flex-col gap-[var(--space-half)] min-w-0 p-[var(--space-2)] border-r border-[var(--divider)] bg-nav">
        {rows.map((row, index) => (
          <div key={row.name} className={cn("setup-preview-row flex items-center gap-[var(--space-2)] min-h-[var(--bar-control-h)] pe-[var(--space-1)] ps-[var(--space-2)] rounded-sm", index === 0 ? "is-selected bg-hover text-text-strong font-[var(--fw-selected)]" : "text-text-dim")}>
            <AgentMark agent={row.agent} size={14} />
            <span className="setup-preview-name flex-auto min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{row.name}</span>
            <span className={`badge badge-${row.status} sidebar-status inline-flex items-center ${row.status === "blocked" ? "text-status-blocked" : row.status === "working" ? "text-status-working" : "text-status-done"}`} data-status={row.status}>
              {row.status === "blocked" ? <span className="sidebar-status-mark">?</span> : <span className="sidebar-status-dot" />}
            </span>
          </div>
        ))}
      </div>
      <div className="setup-preview-pane flex flex-col min-w-0">
        <div className="setup-preview-head flex items-center justify-between gap-[var(--space-2)] py-[var(--space-1)] pe-[var(--space-2)] ps-[var(--space-3)] border-b border-[var(--divider)] bg-panel">
          <span className="setup-preview-title inline-flex items-center gap-[var(--space-1-5)] min-w-0 overflow-hidden text-text-strong font-semibold whitespace-nowrap"><AgentMark agent="claude" size={14} />{t("Idempotent payments")}</span>
          <span className="setup-preview-lens inline-flex flex-none p-[var(--space-half)] rounded-sm bg-input text-text-dim"><span className="is-on px-[var(--space-2)] rounded-sm bg-elevated text-text-strong">{t("Chat")}</span><span className="px-[var(--space-2)] rounded-sm">{t("Terminal")}</span></span>
        </div>
        <div className="setup-preview-chat flex flex-auto flex-col gap-[var(--space-2)] p-[var(--space-3)]">
          <p className="setup-preview-user m-0 self-end max-w-[88%] py-[var(--space-1-5)] px-[var(--space-2-5)] border border-[var(--bubble-edge)] rounded-lg bg-[var(--bubble-bg)]">{t("Nice. Now add a metric for replayed requests.")}</p>
          <p className="m-0">{t("Adding a counter next to the existing request metrics.")}</p>
          <pre className="setup-preview-code m-0 overflow-hidden font-mono text-xs leading-[var(--lh-code)] whitespace-pre py-[var(--space-2)] px-[var(--space-2-5)] border border-border rounded-sm bg-panel"><span className="is-keyword text-[var(--syntax-keyword)]">const</span> replays = <span className="is-function text-[var(--syntax-function)]">counter</span>(<span className="is-string text-[var(--syntax-string)]">"replays_total"</span>);{"\n"}replays.<span className="is-function text-[var(--syntax-function)]">inc</span>({"{ route }"});</pre>
        </div>
        <pre className="setup-preview-term m-0 overflow-hidden font-mono text-xs leading-[var(--lh-code)] whitespace-pre py-[var(--space-2)] px-[var(--space-3)] border-t border-[var(--divider)] bg-[var(--term-bg)] text-[var(--term-fg)]"><span className="is-dim text-text-dim">$</span> bun test metrics{"\n"}<span className="is-pass text-status-done">12 pass</span> · 0 fail</pre>
      </div>
    </div>
  );
}

/** The test is the page's own notification, as an open tab of Ovis shows its alerts; Settings → Alerts' test goes through the push service. */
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
      if (!alertsFailed(result)) { onFailure(null); return; }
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
    <div className="setup-field setup-alerts relative flex flex-col items-start gap-[var(--space-2)] [&>.settings-chips]:self-stretch [&>.settings-chips]:justify-start">
      {shown === "note" ? <p className="setup-note"><Info aria-hidden="true" />{t("This address can't get alerts.")}</p>
        : state === "denied" ? (
          <>
            <p className="setup-note setup-note-blocked [&_svg]:text-status-blocked [&_strong]:text-text-strong [&_strong]:font-semibold"><TriangleAlert aria-hidden="true" /><span><strong>{t("Alerts are blocked.")}</strong> {inNativeApp() ? t("Allow them in the phone's Settings.") : t("Allow them in your browser settings.")}</span></p>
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
      {/* Settings → Alerts' own chips, but a task for another agent and Stopped on an error, which stay there */}
      <ChipToggles label={t("Alert me when")} chips={alertMeWhenChips(t, settings, filters, update, false)} />
      {on && pageNotifications() && (
        <div className="setup-actions">
          <button type="button" className="btn" disabled={busy !== null} onClick={() => void test()}><BellRing aria-hidden="true" />{busy === "test" ? t("Sending…") : t("Send test")}</button>
        </div>
      )}
      {/* always in the document, clipped while empty so the live region announces the first status */}
      <p className={`${MUTED_CLS} empty:sr-only`} role="status">{failure !== null ? failure : line === "sent" ? t("Sent. Check your screen.") : line === "failed" ? t("Couldn't send the test.") : null}</p>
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

export function ThemeStep({ firstFocus, children }: { firstFocus: FirstFocus; children: ReactNode }) {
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
  const follows = onPhone() ? t(side === "dark" ? "Follows this device. It is dark now." : "Follows this device. It is light now.")
    : t(side === "dark" ? "Follows this computer. It is dark now." : "Follows this computer. It is light now.");
  return (
    <div className={BODY_TWO_CLS}>
      <div className={MAIN_CLS}>
        <StepTitle firstFocus={firstFocus}>{t("Pick a look")}</StepTitle>
        <p className={LEAD_CLS}>{t("Change it later in Settings.")}</p>
        <div className="setup-field flex flex-col items-start gap-[var(--space-2)]">
          <span className={LABEL_CLS} aria-hidden="true">{t("Theme")}</span>
          <Segmented label={t("Theme")} value={settings.theme} onChange={(theme) => update({ theme })} options={[{ value: "system", label: t("System") }, { value: "light", label: t("Light") }, { value: "dark", label: t("Dark") }]} />
          <p className={MUTED_CLS}>{settings.theme === "system" ? follows : t("Every device gets this theme.")}</p>
        </div>
        <div className="setup-field flex flex-col items-start gap-[var(--space-2)]">
          <span className={LABEL_CLS} aria-hidden="true">{sideLabel}</span>
          <div ref={cards} className="setup-theme-cards grid grid-cols-3 gap-[var(--space-2)] self-stretch [&_.theme-card]:text-sm" role="radiogroup" aria-label={sideLabel} onKeyDown={step} onFocus={() => { cardsHadFocus.current = true; }} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null) && event.relatedTarget !== null) cardsHadFocus.current = false; }}>
            {shown.map((id, index) => <ThemeCard key={id} card={id} name={t(THEME_NAMES[id])} row={rowFor(id, side)} side={side} checked={current === id} focusable={current === null ? index === 0 : current === id} onPick={() => pick(id)} />)}
          </div>
          {!all && <button type="button" className="setup-link" onClick={() => setAll(true)}>{t("Show all themes")}</button>}
        </div>
        {children}
      </div>
      <aside className={SIDE_CLS} aria-labelledby="setup-theme-preview">
        <span className={LABEL_CLS} id="setup-theme-preview">{t("Preview")}</span>
        <ThemePreview />
        <p className={TEXT_CLS}>{[t(side === "dark" ? "Dark" : "Light"), drawnThemeName(t, settings, side)].filter(Boolean).join(" · ")}</p>
      </aside>
    </div>
  );
}

export { SetupGuideResume } from "./SetupGuideResume.tsx";

export function AlertsPicture({ alerts, phoneName }: { alerts: AlertsAnswer; phoneName: string | null }) {
  const t = useT();
  return (
    <>
      <div className="setup-alert-sample flex items-center gap-[var(--space-3)] max-w-[26em] py-[var(--space-2)] px-[var(--space-3)] border border-border rounded-lg bg-panel shadow-card" role="img" aria-label={t("A sample alert: Claude Code needs your input")}>
        <OvisMark width={28} height={28} />
        <span className="setup-alert-sample-text flex flex-1 flex-col min-w-0 text-text text-sm leading-[var(--lh-tight)]">
          <span className="setup-alert-sample-title text-text-strong font-semibold">Claude Code · api-server</span>
          <span>{t("Needs your input")}</span>
        </span>
        <span className="setup-alert-sample-time self-start text-text-dim text-xs">{t("now")}</span>
      </div>
      <ul className="setup-alert-where flex flex-col gap-[2px] m-0 p-0 list-none text-text text-sm">
        <li className="flex gap-[var(--space-2)]"><span className={`${LABEL_CLS} flex-[0_0_7em]`}>{t(onPhone() ? "This device" : "This computer")}</span>{alerts === "on" ? t("Alerts are on.") : alerts === "checking" ? t("Checking…") : alerts === "unavailable" ? t("This address can't get alerts.") : t("Alerts are off.")}</li>
        <li className="flex gap-[var(--space-2)]"><span className={`${LABEL_CLS} flex-[0_0_7em]`}>{t("Phone")}</span>{phoneName === null ? t("Alerts reach it once connected.") : t("Alerts reach {name} when it allows them.", { name: phoneName })}</li>
      </ul>
    </>
  );
}

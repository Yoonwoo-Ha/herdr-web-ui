import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Box, Globe, History, MessagesSquare, Puzzle, SquareTerminal, Star } from "lucide-react";

import { useT } from "../lib/i18n.ts";
import { awaitRestart, restartState, subscribeRestart } from "../lib/runtimeSwitch.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";
import { TerminalCommandRow } from "./TerminalCommandRow.tsx";
import { SharedSessionRow } from "./SharedSessionRow.tsx";
import { SettingsBare, SettingsGroup, SettingsQuery, SettingsRow, Toggle } from "./SettingsControls.tsx";
import { useSettings } from "../lib/settings.ts";
import type { UpdatesModel } from "../lib/updates.ts";
import { MIN_HC_VERSION, supportedHcVersion } from "../../../../packages/protocol/hc-version.ts";
import { LOCAL_MACHINE, type HerdrCoreFacts, type HerdrRuntimeFacts, type RuntimeName } from "../../../../packages/protocol/machines.ts";
import { switchRuntime, fetchBridgeHealth } from "../lib/api.ts";
import type { PluginActions } from "../../../../packages/protocol/protocol.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { useRuntimeMove } from "./RuntimeMove.tsx";
import { HerdrUpdateControls, PreviewAppUpdate, UpdateControls } from "./UpdateControls.tsx";
import { TelemetryControls } from "./TelemetryControls.tsx";
import { DeviceTimingRow } from "./DeviceTimingRow.tsx";
import { ExternalLink } from "../lib/externalLink.ts";

const RUNTIME_HELP = "https://github.com/ovis-sh/ovis/blob/main/docs/guide.md#herdr-app-terminals";

function PluginsGroup() {
  const t = useT();
  const api = useMachineApi();
  const [plugins, setPlugins] = useState<PluginActions[]>([]);
  useEffect(() => {
    let current = true;
    void api.fetchPluginActions().then((list) => { if (current) setPlugins(list); }, () => { if (current) setPlugins([]); });
    return () => { current = false; };
  }, [api]);
  const bare = useContext(SettingsBare);
  if (plugins.length === 0) return null;
  if (bare) return (
    <SettingsGroup className="settings-plugins" section="plugins">
      <SettingsRow label={t("herdr plugins")} description={t("The herdr plugins on this PC, to read only: a plugin is installed, enabled or removed in herdr.")} icon={Puzzle}>
        <span className="settings-fact">{plugins.map((plugin) => `${plugin.name} ${plugin.version}${plugin.enabled ? "" : ` (${t("Disabled")})`}`).join(", ")}</span>
      </SettingsRow>
    </SettingsGroup>
  );
  return (
    <SettingsGroup title={t("herdr plugins")} note={t("The command palette and its plugin actions are not available in the phone touch UI. Use a wider screen or a keyboard's command palette shortcut.")} className="settings-plugins" section="plugins">
      {plugins.map((plugin) => (
        <SettingsRow key={plugin.plugin_id} label={`${plugin.name} ${plugin.version}`} description={plugin.actions.length > 0 ? plugin.actions.map((action) => action.title).join(" · ") : t("No actions")}>
          <span className="settings-hint">{plugin.enabled ? t("Enabled") : t("Disabled")}</span>
        </SettingsRow>
      ))}
    </SettingsGroup>
  );
}

/**
 * the PC's terminal runtime (herdr TUI or the Herdr app's core) and its move: Settings → PCs. `restoreScreen`: this PC's
 * own core takes hc's restore_screen (packages/protocol/machines.ts HerdrIdentity), offered as a switch under it
 */
export function RuntimeFacts({ title, version, runtime, core, facts: healthFacts, bootId, onServerRestarted, onOpenPane, restoreScreen = false }: { title?: string; version: string | null; runtime: "herdr" | "herdr-core" | null; core: HerdrCoreFacts | null; facts: HerdrRuntimeFacts | null; bootId: string | null; onServerRestarted?: (() => void) | undefined; onOpenPane: (machineId: string, paneId: string) => void; restoreScreen?: boolean }) {
  const t = useT();
  const { settings, update } = useSettings();
  // the runtime the switch confirm asks about: the row's target, or herdr-core from the move's plan, whose page facts
  // can still predate a herdr-core the move just installed
  const [confirming, setConfirming] = useState<RuntimeName | null>(null);
  const restarting = useSyncExternalStore(subscribeRestart, restartState);
  const [bridgeFacts, setBridgeFacts] = useState<HerdrRuntimeFacts | null>(null);
  useEffect(() => {
    if (restarting !== null) return;
    let live = true;
    const read = () => fetchBridgeHealth().then((health) => { if (live) setBridgeFacts(health.herdr_runtime ?? null); }, () => {});
    void read();
    const timer = setInterval(() => void read(), 10_000);
    return () => { live = false; clearInterval(timer); };
  }, [restarting, bootId]);
  const facts = bridgeFacts ?? healthFacts;
  const served = facts?.serving ?? runtime;
  const known = served === runtime ? version : null;
  const move = useRuntimeMove({ bootId, onServerRestarted, onOpenPane, onSwitchOnly: () => setConfirming("herdr-core") });
  if (restarting !== null) {
    return (
      <SettingsGroup title={title ?? t("Terminal runtime")} section="runtime">
        <p className="settings-item settings-hint" role="status">{restarting.phase === "not-confirmed" ? t("Ovis is responding, but the restart could not be confirmed. Reload this page to check which runtime is in use.")
          : restarting.phase === "unreachable" ? t("Ovis is not responding. Reload this page in a moment; if it stays away, start Ovis again on this PC.")
          : restarting.to === "herdr-core" ? t("Restarting Ovis on herdr-core…") : t("Restarting Ovis on herdr TUI…")}</p>
        {move.dialog}
      </SettingsGroup>
    );
  }
  if (served === null || (known === null && facts === null)) return null;
  const onCore = served === "herdr-core";
  const target = facts?.switch_to ?? null;
  // The bridge and the move plan can see an update before the page refreshes its core version.
  const outdated = !onCore && core?.version != null && !supportedHcVersion(core.version);
  const offered = target === "herdr-core" || move.offered;
  const coreVersion = outdated && offered ? null : core?.version ?? null;
  const hint = outdated && !offered ? t("Update herdr-core to {version} or newer before switching.", { version: MIN_HC_VERSION })
    : facts?.fallback === "no_herdr_core" ? t("The Herdr app was chosen here, but no herdr-core answered, so herdr TUI is shown.")
    : facts?.fallback === "herdr_core_failed" ? t("Ovis could not start herdr-core, so herdr TUI is shown for this run. Ovis's log says why.")
    : facts?.locked === "desktop" ? (facts.tui.running ? t("herdr TUI's terminals keep running on this PC. To see them, open Ovis in your browser (the herdr plugin).")
      : facts.tui.installed ? t("herdr TUI is installed on this PC but not running. To see its terminals, start herdr and run Ovis as a herdr plugin.")
      : t("The Ovis desktop app always shows its own Herdr app's terminals. To show herdr TUI's terminals, run Ovis as a herdr plugin instead."))
    : facts?.locked === "env" ? t("OVIS_RUNTIME in Ovis's environment decides which terminals this PC shows; change it there to switch.")
    // where the OS does not serve herdr-core, setting OVIS_RUNTIME=herdr-core would stop Ovis: no how-to
    : target !== null || onCore || !coreVersion || facts?.locked === "platform" || move.offered ? null
    : <span>{t("The Herdr app's core (hc {version}) is on this PC too. Ovis can show its terminals instead of herdr's.", { version: coreVersion })} <ExternalLink kind="link" className="settings-link" href={RUNTIME_HELP}>{t("How to switch")}</ExternalLink></span>;
  const toCore = confirming === "herdr-core";
  const coreInstalled = coreVersion !== null;
  const tuiInstalled = facts?.tui.installed ?? !onCore;
  // herdr's own runtime is its TUI, as Settings → Runtime names it
  const name = (runtime: RuntimeName) => runtime === "herdr" ? "herdr TUI" : runtime;
  const versionOf = (runtime: RuntimeName) => (runtime === served ? known ?? (onCore ? coreVersion : null) : runtime === "herdr-core" ? coreVersion : null);
  const installed = (runtime: RuntimeName) => runtime === served || (runtime === "herdr-core" ? coreInstalled : tuiInstalled);
  // the runtime the server would pick by itself on this PC; an older server does not say, and no row is the default
  const defaultRuntime = facts?.default_runtime ?? null;
  // one row per runtime, herdr-core first: the one in use says so, the other offers the switch where it can;
  // while herdr is served and the move (or the install before it) is offered, herdr-core's row offers the move instead,
  // whose plan still offers the plain switch
  // until the move's answer comes, a forward step to herdr-core waits on it: it may be the move, never the plain switch
  const moves = !onCore && move.action !== null && (!move.pending || target === "herdr-core");
  // the desktop app on herdr-core: herdr TUI's row brings its work in, once the server says it is an import
  const imports = onCore && move.importing && move.action !== null;
  return (
    <SettingsGroup title={title ?? t("Terminal runtime")} section="runtime">
      {(["herdr-core", "herdr"] as const).map((runtime) => {
        const isDefault = runtime === defaultRuntime;
        const rest = [runtime === served ? t("In use") : null, installed(runtime) ? versionOf(runtime) : null].filter(Boolean).join(" · ");
        const said = isDefault || rest !== "";
        const fact = <span className="settings-fact">{isDefault && <span data-default-runtime={runtime}>{t("Default")}</span>}{isDefault && rest !== "" && " · "}{rest}</span>;
        return (
          <SettingsRow key={runtime} label={name(runtime)} icon={runtime === "herdr-core" ? Box : SquareTerminal}
            description={runtime === "herdr-core" ? t("The Herdr app's core: terminals run with no herdr window open.") : t("herdr's own terminal app: Ovis shows the terminals it runs.")}
            condition={runtime === "herdr-core" && moves ? move.condition
              : runtime === "herdr" && imports ? move.condition
              : runtime === "herdr" && !onCore && facts?.tui.running === false ? <span className="settings-hint">{t("herdr's TUI server is not running.")}</span> : undefined}>
            {(runtime === "herdr-core" && moves) || (runtime === "herdr" && imports)
              ? <>{said && fact}{move.action}</>
              : runtime === target
              ? <>{said && fact}<button type="button" className="btn" onClick={() => setConfirming(target)}>{t("Use this")}</button></>
              : fact}
          </SettingsRow>
        );
      })}
      {onCore && restoreScreen && <SettingsRow label={t("Keep the last screen")} icon={History} description={t("When a crash stops the terminals, each comes back as a shell under what it showed. The Herdr app's setting too.")} reset={["restoreLostScreen"]}>
        <Toggle label={t("Keep the last screen")} checked={settings.restoreLostScreen} onChange={(restoreLostScreen) => update({ restoreLostScreen })} />
      </SettingsRow>}
      {onCore && facts?.locked === "desktop" && <SharedSessionRow />}
      {onCore && core?.newer_waiting === true && <p className="settings-item settings-hint" data-newer-hc>{t("A newer terminal engine is installed; it will be used the next time the engine starts.")}</p>}
      {onCore && core?.login_env_missing === true && <p className="settings-item settings-hint" data-login-env>{t("Terminals pick up your login environment the next time the engine starts.")}</p>}
      {hint && <p className="settings-item settings-hint">{hint}</p>}
      {move.dialog}
      {confirming !== null && (
        <ConfirmDialog
          title={toCore ? t("Show the Herdr app's terminals?") : t("Show herdr TUI's terminals?")}
          body={toCore
            ? t("Ovis restarts and shows the Herdr app's terminals instead of herdr TUI's; this page reconnects by itself. herdr's panes keep running.")
            : `${t("Ovis restarts and shows herdr TUI's terminals instead of the Herdr app's; this page reconnects by itself. The app's terminals keep running.")}${facts?.tui.running === false ? ` ${t("herdr's TUI server is not running: start herdr after the switch.")}` : ""}`}
          confirmLabel={t("Switch and restart")}
          onConfirm={async () => {
            const from = await fetchBridgeHealth().then((health) => health.web_ui?.boot_id ?? bootId, () => bootId);
            await switchRuntime(confirming);
            paneLifetimes.runtimeSwitched(LOCAL_MACHINE);
            setConfirming(null);
            awaitRestart(confirming, {
              from,
              boot: () => fetchBridgeHealth().then((health) => ({ id: health.web_ui?.boot_id ?? null, accepted: health.accepted === true })),
              onBack: () => { paneLifetimes.runtimeSwitched(LOCAL_MACHINE); onServerRestarted?.(); },
            });
          }}
          onClose={() => setConfirming(null)}
        />
      )}
    </SettingsGroup>
  );
}

export function AboutPage({ updates, herdrVersion, herdrRuntime, herdrRuntimeFacts, bridgesFollow }: { updates: UpdatesModel; herdrVersion: string | null; herdrRuntime: "herdr" | "herdr-core" | null; herdrRuntimeFacts: HerdrRuntimeFacts | null; bridgesFollow: boolean }) {
  const t = useT();
  const searching = useContext(SettingsQuery).length > 0;
  const joined = <>
    <PreviewAppUpdate />
    <UpdateControls updates={updates} bridgesFollow={bridgesFollow} />
    {/* herdr's own version and update: on herdr-core there is no herdr TUI here, and Terminals names the core */}
    {herdrRuntime !== "herdr-core" && <HerdrUpdateControls enabled herdrVersion={herdrVersion} showVersion={(herdrRuntimeFacts?.serving ?? herdrRuntime) === null} />}
    <PluginsGroup />
    <TerminalCommandRow />
    <TelemetryControls />
  </>;
  return (
    <SettingsBare.Provider value={true}>
      {/* the facts read as one list, as herdr-app's About; search unwraps it so matched sections stay direct children */}
      {searching ? joined : <div className="settings-joined">{joined}</div>}
      <SettingsGroup title={t("About")} className="settings-about" section="about">
        <DeviceTimingRow />
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-label-line"><Globe className="settings-row-icon" aria-hidden="true" /><ExternalLink kind="link" className="settings-link" href="https://ovis.sh/">ovis.sh</ExternalLink></span>
          </div>
          <ExternalLink kind="link" className="btn" href="https://github.com/ovis-sh/ovis"><Star aria-hidden="true" />{t("Star on GitHub")}</ExternalLink>
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-label-line"><MessagesSquare className="settings-row-icon" aria-hidden="true" />{t("Questions and chat")}</span>
          </div>
          <ExternalLink kind="link" className="btn" href="https://ovis.sh/discord">{t("Join Discord")}</ExternalLink>
        </div>
      </SettingsGroup>
    </SettingsBare.Provider>
  );
}

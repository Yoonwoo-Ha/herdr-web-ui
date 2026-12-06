import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, Ban, ExternalLink as ExternalLinkIcon, Globe, Server, UserRound, Wrench } from "lucide-react";

import { WEB_LINK_TARGETS } from "../lib/webPanel.ts";
import { useSettings } from "../lib/settings.ts";
import { useT } from "../lib/i18n.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { FILE_PANEL_DOCK_QUERY } from "../lib/filePanelWidth.ts";
import { canReuseExternalLinkTab } from "../lib/externalLink.ts";
import { builtInBrowserForAgents, hasDesktopBrowser, inDesktopApp, useServerBrowserOffer } from "../lib/desktopBrowser.ts";
import { CHROME_DOWNLOAD_POLL_MS, chromeDownload } from "../lib/serverBrowser.ts";
import { useOwnBrowsers } from "../lib/ownBrowsers.ts";
import type { ChromeDownloadState } from "../../shared/protocol.ts";
import { browserBlockedSites } from "../../shared/browser-policy.ts";
import { OVIS_AGENT_BROWSER, ownBrowser, type OwnBrowserId, type OwnBrowserState } from "../../shared/browser-own.ts";
import { BROWSER_TOOL_AGENTS, BROWSER_TOOL_IDS, BROWSER_TOOLS, BUILT_IN_BROWSER_TOOL, withBuiltInBrowserTool, type BrowserToolChoice } from "../../shared/browser-tools.ts";
import { LinkBrowserRow } from "./LinkBrowserRow.tsx";
import { BrowserToolRow } from "./AgentsSettings.tsx";
import { AgentMark } from "./AgentMark.tsx";
import { StatusDot } from "./StatusDot.tsx";
import { ChipToggles, Segmented, SettingsBare, SettingsGroup, SettingsRadio, SettingsRow, SettingsSelect, Toggle } from "./SettingsControls.tsx";
import { useMachineId } from "../lib/machineContext.tsx";

const AGENT_NAMES: Readonly<Record<(typeof BROWSER_TOOL_AGENTS)[number], string>> = { claude: "Claude Code", codex: "Codex", copilot: "GitHub Copilot", omo: "OmO" };

/**
 * Settings → Browser: where web addresses open, the app's own browser, the browser agents use, and the browser tool each
 * agent gets (T3 Code's Browser page). `pcName`: the PC's name where this page is another device's, as the browsers
 * listed are that PC's and never this device's. `appPc`: that PC's server is part of the desktop app there, whose
 * built-in browser is then its Ovis browser.
 */
export function BrowserPage({ pcName = null, appPc = false }: { pcName?: string | null; appPc?: boolean }) {
  const t = useT();
  const { settings, update } = useSettings();
  const filePanelAvailable = useMediaQuery(FILE_PANEL_DOCK_QUERY);
  const local = useMachineId() === "local";
  // the tool Apply gives every agent at once (each row still changes and resets alone)
  const [every, setEvery] = useState<BrowserToolChoice | "">("");
  // the browser this PC's server runs for its agents, where no desktop app lends its built-in one. A PC lists that
  // feature for the person's own browser too (server/index.ts), so a desktop app's PC is not asked, from any device
  const browserOffer = useServerBrowserOffer(inDesktopApp() || appPc ? null : "local");
  const serverBrowser = browserOffer === "server-browser";
  const builtInOn = settings.builtInBrowser && (builtInBrowserForAgents() || serverBrowser);
  // the Ovis browser tool drives whichever browser agents use: the Ovis one while it is on, or the person's own
  const own = ownBrowser(settings.agentBrowser);
  const offersOvisTool = builtInOn || own !== null;
  const offered = BROWSER_TOOL_IDS.filter((tool) => tool !== BUILT_IN_BROWSER_TOOL || offersOvisTool);
  // each offered tool by the name its choice shows: a search finds the row by it too
  const toolName = (known: (typeof offered)[number]): string => known !== BUILT_IN_BROWSER_TOOL ? BROWSER_TOOLS[known].name : own !== null ? t("Your {browser}", { browser: own.name }) : t("Ovis built-in browser");
  const filledOnOpen = useRef(false);
  useEffect(() => {
    if (filledOnOpen.current || !local || !builtInOn) return;
    filledOnOpen.current = true;
    // Installations that already had the browser on never passed through the toggle.
    if (BROWSER_TOOL_AGENTS.some((agent) => settings.agentBrowserTools[agent] === undefined)) {
      update((current) => ({
        agentBrowserTools: withBuiltInBrowserTool(current.agentBrowserTools, current.builtInBrowser),
      }));
    }
  }, [local, builtInOn, settings.agentBrowserTools, update]);
  const bulkChoice = every === "none" || (every !== "" && offered.includes(every)) ? every : "";
  return <SettingsBare.Provider value="rows">
    <SettingsGroup section="links">
      <SettingsRow icon={Globe} label={t("Web links")} description={t(filePanelAvailable ? "Where a web address opens when you click it; Shift-click opens it the other way. Only a page this PC serves, such as a dev server on localhost, can open beside the pane: any other site opens in a new tab." : "Where a web address opens when you press it; Shift-click opens it the other way. Only a page this PC serves, such as a dev server on localhost, can open in the app: any other site opens in a new tab.")} wide reset={["webLinks"]}>
        <Segmented label={t("Web links")} value={settings.webLinks} onChange={(webLinks) => update({ webLinks })} options={WEB_LINK_TARGETS.map((webLinks) => ({ value: webLinks, label: webLinks === "panel" ? t(filePanelAvailable ? "Beside the pane" : "In the app") : t("In a new tab") }))} />
      </SettingsRow>
      <LinkBrowserRow />
      {(hasDesktopBrowser() || serverBrowser) && <BuiltInBrowserRow server={serverBrowser} />}
      {!hasDesktopBrowser() && browserOffer === "server-browser-download" && <ChromeDownloadRow />}
      {canReuseExternalLinkTab() && <SettingsRow icon={ExternalLinkIcon} label={t("Reuse tab for external links")} description={t("Links that open outside Ovis reuse one browser tab and do not open a new one each time.")} reset={["reuseExternalLinkTab"]}
        condition={<span className="settings-condition">{t("The site in that tab can see and navigate this Ovis tab.")}</span>}>
        <Toggle label={t("Reuse tab for external links")} checked={settings.reuseExternalLinkTab} onChange={(reuseExternalLinkTab) => update({ reuseExternalLinkTab })} />
      </SettingsRow>}
    </SettingsGroup>
    {/* the desktop app's own window is on its PC, whatever let it in */}
    <AgentBrowserGroup pcName={hasDesktopBrowser() ? null : pcName} app={hasDesktopBrowser() || appPc} builtInRow={hasDesktopBrowser() || serverBrowser} />
    {local && <SettingsGroup section="browser-tool-all">
      <SettingsRow icon={Wrench} label={t("Browser tool for every agent")} keywords={[t("None"), ...offered.map(toolName)].join(" ")} wide>
        <span className="models-controls">
          <SettingsSelect aria-label={t("Browser tool for every agent")} value={bulkChoice} onChange={(event) => setEvery(event.target.value === "none" ? "none" : offered.find((known) => known === event.target.value) ?? "")}>
            <option value="" disabled>{t("Choose…")}</option>
            <option value="none">{t("None")}</option>
            {offered.map((known) => <option key={known} value={known}>{toolName(known)}</option>)}
          </SettingsSelect>
          <button type="button" className="btn" disabled={bulkChoice === ""} onClick={() => {
            if (bulkChoice !== "") update({ agentBrowserTools: Object.fromEntries(BROWSER_TOOL_AGENTS.map((agent) => [agent, bulkChoice])) });
          }}>{t("Apply")}</button>
        </span>
      </SettingsRow>
    </SettingsGroup>}
    {local && <SettingsGroup title={t("Browser tool")} section="agent-browser-tools">
      {BROWSER_TOOL_AGENTS.map((agent) => <BrowserToolRow key={agent} agent={agent} label={AGENT_NAMES[agent]} mark={<AgentMark agent={agent} size={16} />} />)}
    </SettingsGroup>}
  </SettingsBare.Provider>;
}

/**
 * The desktop app's built-in browser (app/electron/src/browserTabs.ts), or, on a PC without the app, the browser its
 * server runs for its agents (`server`, server/browser-host/host.ts).
 */
function BuiltInBrowserRow({ server }: { server: boolean }) {
  const t = useT();
  const { settings, update } = useSettings();
  return <SettingsRow icon={AppWindow} label={t("Built-in browser")} description={server
    ? t("This PC runs a browser without a window for the agents Ovis starts here, one you choose as an agent's browser tool: it signs in to nothing you use elsewhere, and keeps what you sign in to for the next agent.")
    : t(builtInBrowserForAgents()
    ? "Opens web pages in tabs inside this app: they are listed under Browser in the sidebar and open beside the pane. Agents you start from Ovis afterwards browse here too (Settings → Browser → Browser tool). Its tabs are signed in to nothing you use elsewhere, and an agent's tabs keep cookies of their own."
    : "Opens web pages in tabs inside this app: they are listed under Browser in the sidebar and open beside the pane. Its tabs are signed in to nothing you use elsewhere, and an agent's tabs keep cookies of their own.")} reset={["builtInBrowser"]}>
    <Toggle label={t("Built-in browser")} checked={settings.builtInBrowser} onChange={(builtInBrowser) => update((current) => ({ builtInBrowser, ...(builtInBrowser ? { agentBrowserTools: withBuiltInBrowserTool(current.agentBrowserTools, builtInBrowserForAgents() || server) } : {}) }))} />
  </SettingsRow>;
}

/**
 * Settings → Browser → Browser agents use: the browser the agents' browser calls drive on this PC (the shared
 * `agentBrowser` setting, shared/browser-own.ts), as two choices. My browser: a browser of the person's that the PC's
 * server found, one chip each, with how the chosen one stands, and its one-time step until that is done (the switch
 * Chrome DevTools MCP's auto-connect asks for). Or the Ovis browser: the desktop app's built-in one (`app`), else the
 * one the PC's server runs; `builtInRow` says its switch is on this page. A PC with no browser of the person's has no
 * choice to make, so the two rows are left out there. Blocked sites holds for whichever browser is chosen.
 */
function AgentBrowserGroup({ pcName, app, builtInRow }: { pcName: string | null; app: boolean; builtInRow: boolean }) {
  const t = useT();
  const { settings, update } = useSettings();
  const machineId = useMachineId();
  const local = machineId === "local";
  const chosen = ownBrowser(settings.agentBrowser);
  const found = useOwnBrowsers(local ? machineId : null, settings.agentBrowser);
  // the chosen one stays listed where the PC finds it no longer, or has not answered yet: agents are still sent to it
  const browsers: { id: OwnBrowserId; name: string; state: OwnBrowserState | null }[] = chosen === null || found?.some((browser) => browser.id === chosen.id)
    ? found ?? []
    : [...(found ?? []), { id: chosen.id, name: chosen.name, state: found === null ? null : "needs_step" }];
  const state = chosen === null ? null : browsers.find((browser) => browser.id === chosen.id)?.state ?? null;
  const choices = local && browsers.length > 0;
  // the built-in browser of a PC's desktop app is on there whether or not its switch is on this device's page
  const blocked = chosen !== null || ((builtInRow || app) && settings.builtInBrowser);
  if (!choices && !blocked) return null;
  const choose = (id: OwnBrowserId) => update({ agentBrowser: id });
  return <SettingsGroup title={t("Browser agents use")} where={pcName} section="agent-browser">
    {choices && <SettingsRow icon={UserRound} label={t("My browser")} htmlFor="settings-agent-browser-own" keywords={browsers.map((browser) => browser.name).join(" ")}
      description={t("Agents browse in a browser of yours on this PC, signed in as you. Each gets a window of its own and never sees your tabs.")}
      lead={<SettingsRadio id="settings-agent-browser-own" name="settings-agent-browser" checked={chosen !== null} onChoose={() => choose(browsers[0]!.id)} />}>
      {state === "connected" ? <span className="settings-fact settings-state" role="status"><StatusDot state="ready" size="inline" />{t("Connected")}</span>
        : state === "ready" ? <span className="settings-fact settings-state" role="status">{t("Ready")}</span> : null}
      <div className="settings-row-under">
        {/* one of them at most is pressed: a press on any chooses it, on the chosen one too */}
        <ChipToggles label={t("My browser")} chips={browsers.map((browser) => ({ label: browser.name, on: browser.id === chosen?.id, onChange: () => choose(browser.id) }))} />
        {chosen !== null && state === "needs_step" && <OneTimeStep name={chosen.name} />}
      </div>
    </SettingsRow>}
    {choices && <SettingsRow icon={app ? AppWindow : Server} label={app ? t("Ovis built-in browser") : t("PC server browser")} htmlFor="settings-agent-browser-ovis"
      description={app
        ? t("Agents browse in tabs of their own inside the Ovis app, signed in to nothing you use elsewhere.")
        : t("Agents browse in a browser this PC runs without a window, signed in to nothing you use elsewhere.")}
      condition={chosen === null && builtInRow && !settings.builtInBrowser ? <span className="settings-condition">{t("Turn on Built-in browser above")}</span> : undefined}
      lead={<SettingsRadio id="settings-agent-browser-ovis" name="settings-agent-browser" checked={chosen === null} onChoose={() => update({ agentBrowser: OVIS_AGENT_BROWSER })} />} />}
    {blocked && <BlockedSitesRow />}
  </SettingsGroup>;
}

/**
 * What a browser of the person's needs once before agents can use it (shared/browser-own.ts `needs_step`): its own
 * switch for remote debugging, then its ask to let Ovis in. The page to open is no link (a page cannot open
 * chrome:// addresses): it is text of its own in the sentence, taken whole by one press, to paste in that browser.
 */
function OneTimeStep({ name }: { name: string }) {
  const t = useT();
  const [open = "", then = ""] = t("Open {address} in {name} and turn on “Allow remote debugging for this browser instance”.", { name }).split("{address}");
  return <div className="settings-steps" role="status">
    <p className="settings-steps-title">{t("One-time step")}</p>
    <ol>
      <li>{open}<span className="settings-steps-address">chrome://inspect/#remote-debugging</span>{then}</li>
      <li>{t("Press Allow when {name} asks, the first time Ovis connects.", { name })}</li>
    </ol>
    <p>{t("If {name} asks again while Ovis is connected, it is not Ovis asking.", { name })}</p>
  </div>;
}

/** The sites no agent's tab loads, in whichever browser agents use; the built-in browser keeps them from the person's own tabs too. */
function BlockedSitesRow() {
  const t = useT();
  const { settings, update } = useSettings();
  // what is typed in the blocked-sites box is kept when it goes away too (Settings closed with Escape before a blur);
  // a box only replaced (the list saved, or reset to its default) has no edit of its own to keep
  const update$ = useRef(update);
  update$.current = update;
  const holdBlockedBox = useCallback((box: HTMLTextAreaElement | null) => {
    if (box === null) return;
    return () => {
      if (box.dataset["edited"] === "true") update$.current({ browserBlockedSites: browserBlockedSites(box.value.split("\n")) });
    };
  }, []);
  return <SettingsRow icon={Ban} label={t("Blocked sites")} description={t("Ovis never loads these sites or their subdomains for agents, in its browser or yours; a browser tool an agent runs itself is not covered. The built-in browser keeps them from your tabs too. One site per line.")} wide reset={["browserBlockedSites"]}>
    <textarea ref={holdBlockedBox} key={settings.browserBlockedSites.join("\n")} className="input settings-blocked-sites" rows={4} aria-label={t("Blocked sites")} placeholder="bank.example" defaultValue={settings.browserBlockedSites.join("\n")}
      autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} onInput={(event) => { event.currentTarget.dataset["edited"] = "true"; }} onBlur={(event) => {
        // what is kept, shown as kept: lines that are not a site are dropped from the box too
        const kept = browserBlockedSites(event.currentTarget.value.split("\n"));
        event.currentTarget.value = kept.join("\n");
        delete event.currentTarget.dataset["edited"];
        update({ browserBlockedSites: kept });
      }} />
  </SettingsRow>;
}

/**
 * A PC without Chrome or Edge, whose server would run its agents' browser (server/browser-host/download.ts): its owner
 * downloads Chrome for Testing for it here, once. When that is in, the PC lists its browser and the rows above take this
 * one's place.
 */
function ChromeDownloadRow() {
  const t = useT();
  const [status, setStatus] = useState<ChromeDownloadState>({ state: "idle" });
  const busy = status.state === "downloading" || status.state === "installing";
  useEffect(() => {
    let alive = true;
    // a press made meanwhile has the newer word
    void chromeDownload().then((next) => { if (alive) setStatus((current) => current.state === "idle" ? next : current); });
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!busy) return;
    let alive = true;
    const timer = setInterval(() => void chromeDownload().then((next) => { if (alive) setStatus(next); }), CHROME_DOWNLOAD_POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [busy]);
  const percent = status.state === "downloading" && status.total > 0 ? Math.floor(status.received / status.total * 100) : 0;
  return <>
    <SettingsRow icon={AppWindow} label={t("Built-in browser")} description={t("This PC has no Chrome or Edge for the browser Ovis runs for its agents. Ovis can download Chrome for Testing from Google for it, once (about 200 MB), apart from every browser you use.")}>
      <button type="button" className="btn" disabled={busy} onClick={() => { setStatus({ state: "downloading", received: 0, total: 0 }); void chromeDownload(true).then(setStatus); }}>
        {status.state === "downloading" ? t("Downloading {percent}%", { percent: String(percent) })
          : status.state === "installing" ? t("Installing…")
          : status.state === "failed" ? t("Try again") : t("Download Chrome")}
      </button>
    </SettingsRow>
    {status.state === "failed" && status.error !== "" && <p className="settings-item settings-hint" role="alert">{status.error}</p>}
  </>;
}

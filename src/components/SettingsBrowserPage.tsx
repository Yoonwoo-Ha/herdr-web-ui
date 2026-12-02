import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, Ban, ExternalLink as ExternalLinkIcon, Globe, Wrench } from "lucide-react";

import { WEB_LINK_TARGETS } from "../lib/webPanel.ts";
import { useSettings } from "../lib/settings.ts";
import { useT } from "../lib/i18n.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { FILE_PANEL_DOCK_QUERY } from "../lib/filePanelWidth.ts";
import { canReuseExternalLinkTab } from "../lib/externalLink.ts";
import { builtInBrowserForAgents, hasDesktopBrowser, inDesktopApp, useServerBrowserOffer } from "../lib/desktopBrowser.ts";
import { CHROME_DOWNLOAD_POLL_MS, chromeDownload } from "../lib/serverBrowser.ts";
import type { ChromeDownloadState } from "../../shared/protocol.ts";
import { browserBlockedSites } from "../../shared/browser-policy.ts";
import { BROWSER_TOOL_AGENTS, BROWSER_TOOL_IDS, BROWSER_TOOLS, BUILT_IN_BROWSER_TOOL, withBuiltInBrowserTool, type BrowserToolChoice } from "../../shared/browser-tools.ts";
import { LinkBrowserRow } from "./LinkBrowserRow.tsx";
import { BrowserToolRow } from "./AgentsSettings.tsx";
import { AgentMark } from "./AgentMark.tsx";
import { Segmented, SettingsBare, SettingsGroup, SettingsRow, SettingsSelect, Toggle } from "./SettingsControls.tsx";
import { useMachineId } from "../lib/machineContext.tsx";

const AGENT_NAMES: Readonly<Record<(typeof BROWSER_TOOL_AGENTS)[number], string>> = { claude: "Claude Code", codex: "Codex", copilot: "GitHub Copilot", omo: "OmO" };

/** Settings → Browser: where web addresses open, the app's own browser, and the browser each agent can drive (T3 Code's Browser page) */
export function BrowserPage() {
  const t = useT();
  const { settings, update } = useSettings();
  const filePanelAvailable = useMediaQuery(FILE_PANEL_DOCK_QUERY);
  const local = useMachineId() === "local";
  // the tool Apply gives every agent at once (each row still changes and resets alone)
  const [every, setEvery] = useState<BrowserToolChoice | "">("");
  // the browser this PC's server runs for its agents, where no desktop app lends its built-in one
  const browserOffer = useServerBrowserOffer(inDesktopApp() ? null : "local");
  const serverBrowser = browserOffer === "server-browser";
  const offersBuiltIn = settings.builtInBrowser && (builtInBrowserForAgents() || serverBrowser);
  const offered = BROWSER_TOOL_IDS.filter((tool) => tool !== BUILT_IN_BROWSER_TOOL || offersBuiltIn);
  const filledOnOpen = useRef(false);
  useEffect(() => {
    if (filledOnOpen.current || !local || !offersBuiltIn) return;
    filledOnOpen.current = true;
    // Installations that already had the browser on never passed through the toggle.
    if (BROWSER_TOOL_AGENTS.some((agent) => settings.agentBrowserTools[agent] === undefined)) {
      update((current) => ({
        agentBrowserTools: withBuiltInBrowserTool(current.agentBrowserTools, current.builtInBrowser),
      }));
    }
  }, [local, offersBuiltIn, settings.agentBrowserTools, update]);
  const bulkChoice = every === "none" || (every !== "" && offered.includes(every)) ? every : "";
  return <SettingsBare.Provider value="rows">
    <SettingsGroup section="links">
      <SettingsRow icon={Globe} label={t("Web links")} description={t(filePanelAvailable ? "Where a web address opens when you click it; Shift-click opens it the other way. Only a page this PC serves, such as a dev server on localhost, can open beside the pane: any other site opens in a new tab." : "Where a web address opens when you press it; Shift-click opens it the other way. Only a page this PC serves, such as a dev server on localhost, can open in the app: any other site opens in a new tab.")} wide reset={["webLinks"]}>
        <Segmented label={t("Web links")} value={settings.webLinks} onChange={(webLinks) => update({ webLinks })} options={WEB_LINK_TARGETS.map((webLinks) => ({ value: webLinks, label: webLinks === "panel" ? t(filePanelAvailable ? "Beside the pane" : "In the app") : t("In a new tab") }))} />
      </SettingsRow>
      <LinkBrowserRow />
      {(hasDesktopBrowser() || serverBrowser) && <BuiltInBrowserRows server={serverBrowser} />}
      {!hasDesktopBrowser() && browserOffer === "server-browser-download" && <ChromeDownloadRow />}
      {canReuseExternalLinkTab() && <SettingsRow icon={ExternalLinkIcon} label={t("Reuse tab for external links")} description={t("Links that open outside Ovis reuse one browser tab and do not open a new one each time.")} reset={["reuseExternalLinkTab"]}
        condition={<span className="settings-condition">{t("The site in that tab can see and navigate this Ovis tab.")}</span>}>
        <Toggle label={t("Reuse tab for external links")} checked={settings.reuseExternalLinkTab} onChange={(reuseExternalLinkTab) => update({ reuseExternalLinkTab })} />
      </SettingsRow>}
    </SettingsGroup>
    {local && <SettingsGroup section="browser-tool-all">
      <SettingsRow icon={Wrench} label={t("Browser tool for every agent")} wide>
        <span className="models-controls">
          <SettingsSelect aria-label={t("Browser tool for every agent")} value={bulkChoice} onChange={(event) => setEvery(event.target.value === "none" ? "none" : offered.find((known) => known === event.target.value) ?? "")}>
            <option value="" disabled>{t("Choose…")}</option>
            <option value="none">{t("None")}</option>
            {offered.map((known) => <option key={known} value={known}>{known === BUILT_IN_BROWSER_TOOL ? t("Ovis built-in browser") : BROWSER_TOOLS[known].name}</option>)}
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
function BuiltInBrowserRows({ server }: { server: boolean }) {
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
  return <>
    <SettingsRow icon={AppWindow} label={t("Built-in browser")} description={server
      ? t("This PC runs a browser without a window for the agents Ovis starts here, one you choose as an agent's browser tool: it signs in to nothing you use elsewhere, and keeps what you sign in to for the next agent.")
      : t(builtInBrowserForAgents()
      ? "Opens web pages in tabs inside this app: they are listed under Browser in the sidebar and open beside the pane. Agents you start from Ovis afterwards browse here too (Settings → Browser → Browser tool). Its tabs are signed in to nothing you use elsewhere, and an agent's tabs keep cookies of their own."
      : "Opens web pages in tabs inside this app: they are listed under Browser in the sidebar and open beside the pane. Its tabs are signed in to nothing you use elsewhere, and an agent's tabs keep cookies of their own.")} reset={["builtInBrowser"]}>
      <Toggle label={t("Built-in browser")} checked={settings.builtInBrowser} onChange={(builtInBrowser) => update((current) => ({ builtInBrowser, ...(builtInBrowser ? { agentBrowserTools: withBuiltInBrowserTool(current.agentBrowserTools, builtInBrowserForAgents() || server) } : {}) }))} />
    </SettingsRow>
    {settings.builtInBrowser && <SettingsRow icon={Ban} label={t("Blocked sites")} description={t("The built-in browser never loads these sites or their subdomains, in your tabs or an agent's. One site per line.")} wide reset={["browserBlockedSites"]}>
      <textarea ref={holdBlockedBox} key={settings.browserBlockedSites.join("\n")} className="input settings-blocked-sites" rows={4} aria-label={t("Blocked sites")} placeholder="bank.example" defaultValue={settings.browserBlockedSites.join("\n")}
        autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} onInput={(event) => { event.currentTarget.dataset["edited"] = "true"; }} onBlur={(event) => {
          // what is kept, shown as kept: lines that are not a site are dropped from the box too
          const kept = browserBlockedSites(event.currentTarget.value.split("\n"));
          event.currentTarget.value = kept.join("\n");
          delete event.currentTarget.dataset["edited"];
          update({ browserBlockedSites: kept });
        }} />
    </SettingsRow>}
  </>;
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

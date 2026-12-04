import { useEffect, useState } from "react";
import { AppWindow, ChevronRight, Download, Globe, Image as ImageIcon, Maximize2, X } from "lucide-react";

import "./BrowserSidePanel.css";

import { usePaneArtifacts } from "./Artifacts.tsx";
import { BrowserPopup } from "./BrowserPopup.tsx";
import { formatBytes } from "../lib/bridgeProgress.ts";
import { formatChatTimestamp } from "../lib/chatTimestamp.ts";
import { browserAgentPanes, browserTabThumbnail, closeBrowserTab, revealBrowserResult, type DesktopBrowser, type DesktopBrowserResult } from "../lib/desktopBrowser.ts";
import { useBrowserSteps } from "../lib/browserSteps.ts";
import { useLocale, useT } from "../lib/i18n.ts";
import { agentName } from "../lib/runtimeMove.ts";
import { useSettings } from "../lib/settings.ts";
import { BROWSER_TOOL_AGENTS, BUILT_IN_BROWSER_TOOL, isBrowserToolAgent } from "../../shared/browser-tools.ts";
import { OVIS_AGENT_BROWSER, ownBrowser } from "../../shared/browser-own.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { downloadServerBrowserResult, serverBrowserPicture, showServerBrowserTab, type ServerBrowserResult, type ServerBrowserTab } from "../lib/serverBrowser.ts";
import type { AgentStatus, BrowserStep } from "../../shared/protocol.ts";

/** how often a card's picture is taken again while the panel shows it */
const CARD_PICTURE_MS = 4000;
/** pictures missed in a row after which a card shows none rather than an old one */
const CARD_PICTURE_MISSES = 3;
/** how long after its last step an agent's card says it is using the browser */
const STEPPING_MS = 60_000;

export interface BrowserSidePanelPane {
  id: string;
  agent: string | null;
  status: AgentStatus | undefined;
}

/** the agents' tabs of another source than this app: the browser a PC's server runs for them (src/lib/serverBrowser.ts) */
export interface ServerBrowserTabs {
  machineId: string;
  /** the PC's name, shown beside the heading when it is not this one */
  name: string | null;
  tabs: ServerBrowserTab[];
  /** what its agents' tabs downloaded, kept on that PC */
  results?: ServerBrowserResult[];
  /** the person's own browser those tabs are windows of, while its agents use that one; null for the Ovis browser */
  browser?: string | null;
  /** this device only watches that PC: it is offered no action on its tabs */
  watching?: boolean;
}

/** a card's tab, wherever it runs */
interface CardTab {
  key: string;
  title: string;
  address: string;
  loading: boolean;
  held: boolean;
  agent: string | null;
  /** the pane whose agent opened it */
  owner: string | null;
  picture: () => Promise<string | null>;
  close?: () => void;
  open?: () => void;
  /** an agent's window in the person's own browser: that browser's name, and, for a device that may drive, bringing the window to the front on its PC (false: it did not come) */
  shown?: { browser: string; show?: () => Promise<boolean> };
}

/** one agent's card: its tabs, the one it acts on first, and what it did, newest first */
interface AgentCard {
  key: string;
  agent: string | null;
  tabs: CardTab[];
  steps: BrowserStep[];
}

/** an address as both a tab and a step tell it: without its query and fragment */
const bare = (address: string): string => address.replace(/[?#].*$/, "");

/** the agents' cards: one for each pane's tabs (a tab of no known pane is a card of its own), each with its pane's steps */
function agentCards(tabs: readonly CardTab[], steps: ReadonlyMap<string, { agent: string | null; steps: BrowserStep[] }>): AgentCard[] {
  const cards = new Map<string, AgentCard>();
  for (const tab of tabs) {
    const key = tab.owner ?? `tab:${tab.key}`;
    const card = cards.get(key);
    if (card) card.tabs.push(tab);
    else {
      const told = tab.owner === null ? undefined : steps.get(tab.owner);
      cards.set(key, { key, agent: tab.agent ?? told?.agent ?? null, tabs: [tab], steps: told?.steps ?? [] });
    }
  }
  // the tab of its newest step first: by its id where the browser lists its tabs by it (a PC's own); else (the desktop
  // app's, whose tab numbers are not the ids its agents see) by its address and title, two tabs a query apart being two
  // pages; else by its address alone; else the one it opened last
  for (const card of cards.values()) {
    // a step on no page (a tab closed) tells nothing of where the agent is
    const newest = card.steps.find((step) => step.tab !== null || step.address !== "");
    const atAddress = (tab: CardTab) => newest !== undefined && newest.address !== "" && bare(tab.address) === newest.address;
    const matches = [(tab: CardTab) => newest?.tab != null && tab.key === newest.tab, (tab: CardTab) => atAddress(tab) && tab.title === newest?.title, atAddress];
    const current = matches.map((match) => card.tabs.findIndex(match)).find((index) => index >= 0) ?? -1;
    const first = current >= 0 ? current : card.tabs.length - 1;
    card.tabs = [card.tabs[first]!, ...card.tabs.filter((_, index) => index !== first)];
  }
  return [...cards.values()];
}

/**
 * The right panel of the built-in browser (shown only while it is on): what came out of the work (the files the
 * browser kept, an agent's screenshots, the pages the selected Claude Code pane published) and the tabs the agents
 * drive, as small cards: the desktop app's own, or those of the browser the selected PC's server runs. Like the Claude
 * and Codex apps' artifact rail, it lists outputs beside the conversation rather than inside it. A narrow window shows
 * it as a sheet that `onClose` puts away.
 */
export function BrowserSidePanel({ browser, server = null, pane, agentOf, onOpen, onOpenServer, onClose }: { browser: DesktopBrowser | null; server?: ServerBrowserTabs | null; pane: BrowserSidePanelPane | null; agentOf: (paneId: string) => string | null; onOpen: (tab: number) => void; onOpenServer?: (tab: string) => void; onClose?: () => void }) {
  const t = useT();
  const locale = useLocale();
  const artifacts = usePaneArtifacts(pane?.agent === "claude" ? pane.id : null, pane?.status, false);
  // in the person's own browser an agent's tab is a window there, which a device that may drive brings to the front
  const own = server?.browser ?? null;
  const serverTabs: CardTab[] = server === null ? [] : server.tabs.map((tab) => ({ key: tab.id, title: tab.title, address: tab.address, loading: false, held: false, agent: tab.agent, owner: tab.owner, picture: () => serverBrowserPicture(server.machineId, tab.id), ...(onOpenServer ? { open: () => onOpenServer(tab.id) } : {}),
    ...(own !== null ? { shown: { browser: own, ...(server.watching !== true ? { show: () => showServerBrowserTab(server.machineId, tab.id) } : {}) } } : {}) }));
  // this PC's own built-in browser keeps the tabs of agents started on it before the person chose their own browser
  const builtInTabs: CardTab[] = server !== null && server.machineId !== "local" ? [] : (browser?.tabs ?? []).filter((tab) => tab.profile === "agent").map((tab) => ({
    key: String(tab.id), title: tab.title, address: tab.address, loading: tab.loading, held: tab.held, agent: tab.owner === null ? null : agentOf(tab.owner), owner: tab.owner,
    picture: () => browserTabThumbnail(tab.id), close: () => closeBrowserTab(tab.id), open: () => onOpen(tab.id),
  }));
  const tabs = [...serverTabs, ...builtInTabs];
  // what the agents did is told by the PC that drives the browser for them: the one whose own browser this is, else this one
  const steps = useBrowserSteps(tabs.length === 0 ? null : server?.machineId ?? "local");
  const cards = agentCards(tabs, steps);
  // the agents told to browse here (Settings → Browser → Browser tool), so it is plain which one opens its pages in this panel
  const { settings } = useSettings();
  const users = BROWSER_TOOL_AGENTS.filter((agent) => settings.agentBrowserTools[agent] === BUILT_IN_BROWSER_TOOL).map(agentName);
  // the person's own browser agents use: this PC's setting names it (the server names only the one it holds, also one
  // chosen before), another PC's server the one it holds
  const thisPc = server === null || server.machineId === "local";
  const ownName = thisPc ? ownBrowser(settings.agentBrowser)?.name ?? null : own;
  // the selected pane's agent told to browse here but started without the tool (before the setting, or from a terminal):
  // its own browser tools are all it has, so the person is told to start a new one rather than wonder why it browses elsewhere
  const [lookup, setLookup] = useState<{ readonly paneId: string; readonly hasTool: boolean } | null>(null);
  // not while agents use the person's own browser: the desktop app, which is asked, knows only who holds its built-in one
  const told = settings.agentBrowser === OVIS_AGENT_BROWSER && pane !== null && pane.agent !== null && isBrowserToolAgent(pane.agent) && settings.agentBrowserTools[pane.agent] === BUILT_IN_BROWSER_TOOL ? pane : null;
  const paneId = told?.id;
  useEffect(() => {
    if (paneId === undefined) return;
    let current = true;
    void browserAgentPanes().then((panes) => {
      if (current) setLookup(panes === null ? null : { paneId, hasTool: panes.includes(paneId) });
    });
    return () => { current = false; };
  }, [paneId, pane?.status, tabs.length]);
  const without = told?.agent != null && lookup?.paneId === told.id && !lookup.hasTool ? agentName(told.agent) : null;
  const kept = browser?.results ?? [];
  const fromServer = server?.results ?? [];
  const results = artifacts.length + kept.length + fromServer.length;
  const now = Date.now();
  const when = (at: string | null) => formatChatTimestamp(at, now, locale, t);
  const panel = (
    <aside className="browser-side-panel" aria-label={t("Browser panel")}>
      <section className="browser-side-section" aria-labelledby="browser-side-results">
        <h2 className="browser-side-heading" id="browser-side-results"><span>{t("Results")}</span><span className="browser-side-count">{results}</span></h2>
        {results === 0
          ? <p className="browser-side-empty">{t("Files the browser downloads, screenshots and published pages show here.")}</p>
          : <ul className="browser-side-results">
            {kept.map((result) => <ResultRow key={result.id} result={result} time={when(new Date(result.at).toISOString())} />)}
            {server !== null && fromServer.map((result) => <ServerResultRow key={result.id} machineId={server.machineId} result={result} time={when(new Date(result.at).toISOString())} />)}
            {artifacts.map((artifact) => {
              const time = when(artifact.at);
              return <li key={artifact.url}>
                <ExternalLink kind="link" className="browser-side-result" href={artifact.url} title={[artifact.title ?? artifact.url, t("Published page"), time?.label].filter(Boolean).join(" · ")}>
                  <span className="browser-side-result-tile"><AppWindow aria-hidden="true" /></span>
                  <span className="browser-side-result-name">{artifact.title ?? artifact.url}</span>
                </ExternalLink>
              </li>;
            })}
          </ul>}
      </section>
      <section className="browser-side-section" aria-labelledby="browser-side-tabs">
        <h2 className="browser-side-heading" id="browser-side-tabs">
          <span>{t("Tabs the agents use")}</span>
          {server?.name && <span className="browser-side-pc">{server.name}</span>}
          <span className="browser-side-count">{tabs.length}</span>
        </h2>
        {without !== null && <p className="browser-side-empty" role="status">{t("This {agent} was started without the Ovis browser, so it uses its own browser tools. Start a new {agent} from Ovis to give it this one.", { agent: without })}</p>}
        {cards.length === 0
          ? <p className="browser-side-empty">{ownName !== null
            // the person's own browser, chosen for agents: the tool to choose is named after it (Settings → Browser)
            ? users.length === 0 || !thisPc
              ? t("No agent browses in your {browser} yet: choose “Your {browser}” as its browser tool in Settings → Browser.", { browser: ownName })
              : t("{agents} browses in your {browser} from its next start. Ask it to open a page.", { agents: users.join(", "), browser: ownName })
            : users.length === 0 || server !== null
            ? t("No agent uses this browser yet: choose Ovis built-in browser as its browser tool in Settings → Browser.")
            : t("{agents} browses here from its next start. Ask it to open a page.", { agents: users.join(", ") })}</p>
          : cards.map((card) => <AgentTabsCard key={card.key} card={card} now={now} when={when} />)}
      </section>
    </aside>
  );
  if (onClose === undefined) return panel;
  return (
    <BrowserPopup label={t("Browser")} className="browser-side-popup" onClose={onClose}>
      <header className="modal-header">
        <h2 className="modal-title">{t("Browser")}</h2>
        <button type="button" className="icon-button" aria-label={t("Close")} title={t("Close")} onClick={onClose}><X aria-hidden="true" /></button>
      </header>
      {panel}
    </BrowserPopup>
  );
}

function ResultRow({ result, time }: { result: DesktopBrowserResult; time: ReturnType<typeof formatChatTimestamp> }) {
  const t = useT();
  const Icon = result.kind === "screenshot" ? ImageIcon : Download;
  const meta = [
    result.kind === "screenshot" ? t("Screenshot") : result.done ? t("Download") : t("Downloading…"),
    result.bytes === null ? null : formatBytes(result.bytes),
    time?.label,
  ].filter(Boolean).join(" · ");
  return <li>
    <button type="button" className="browser-side-result" disabled={!result.done} aria-label={`${result.name}, ${meta}`} title={`${t("Show in folder")}: ${result.name} · ${meta}`} onClick={() => revealBrowserResult(result.id)}>
      <span className="browser-side-result-tile"><Icon aria-hidden="true" /></span>
      <span className="browser-side-result-name">{result.name}</span>
    </button>
  </li>;
}

/** a file an agent's tab of a PC's own browser downloaded: kept on that PC, fetched to this device when pressed */
function ServerResultRow({ machineId, result, time }: { machineId: string; result: ServerBrowserResult; time: ReturnType<typeof formatChatTimestamp> }) {
  const t = useT();
  const [failed, setFailed] = useState<"too-large" | "failed" | null>(null);
  const why = failed === "too-large" ? t("Too large to save through the relay: save it on that PC") : failed === "failed" ? t("Could not save it") : null;
  const meta = [why ?? (result.done ? t("Download") : t("Downloading…")), result.bytes === null ? null : formatBytes(result.bytes), time?.label].filter(Boolean).join(" · ");
  return <li>
    <button type="button" className="browser-side-result" disabled={!result.done} aria-label={`${result.name}, ${meta}`} title={`${t("Save to this device")}: ${result.name} · ${meta}`}
      onClick={() => void downloadServerBrowserResult(machineId, result).then((saved) => setFailed(saved === "saved" ? null : saved))}>
      <span className="browser-side-result-tile"><Download aria-hidden="true" /></span>
      <span className="browser-side-result-name">{result.name}</span>
    </button>
    {why !== null && <span className="visually-hidden" role="alert">{why}</span>}
  </li>;
}

type Translate = ReturnType<typeof useT>;

const hostOf = (address: string): string => {
  try {
    return new URL(address).host;
  } catch {
    return "";
  }
};

/** a step as one short line of what the agent does: the call, what it acts on, and on which page */
export function stepLine(step: BrowserStep, t: Translate): string {
  const page = step.title || hostOf(step.address) || t("a page");
  const target = step.target ?? "";
  switch (step.call) {
    case "open": return t("Opening {page}", { page });
    case "back": return t("Going back to {page}", { page });
    case "snapshot":
    case "evaluate": return t("Reading {page}", { page });
    case "click": return target ? t("Clicking “{target}” on {page}", { target, page }) : t("Clicking on {page}", { page });
    case "hover": return target ? t("Pointing at “{target}” on {page}", { target, page }) : t("Pointing on {page}", { page });
    case "type": return target ? t("Typing in “{target}” on {page}", { target, page }) : t("Typing on {page}", { page });
    case "select": return target ? t("Choosing in “{target}” on {page}", { target, page }) : t("Choosing on {page}", { page });
    case "press": return target ? t("Pressing {key} on {page}", { key: target, page }) : t("Pressing a key on {page}", { page });
    case "wait": return t("Waiting on {page}", { page });
    case "screenshot": return t("Taking a screenshot of {page}", { page });
    case "tab_new": return t("Opening a new tab");
    case "tab_select": return t("Switching to {page}", { page });
    case "tab_close": return t("Closing a tab");
  }
}

/** a live picture of `tab`: taken when the page settles and every few seconds after; main takes it on request and keeps none */
function useTabPicture(tab: CardTab): string | null {
  // a picture is its tab's: another tab shown in the card has none until its own comes
  const [taken, setTaken] = useState<{ key: string; picture: string | null }>({ key: tab.key, picture: null });
  const key = tab.key;
  const setPicture = (picture: string | null) => setTaken({ key, picture });
  useEffect(() => {
    if (tab.loading) return;
    let alive = true;
    // nothing to look at while the app is hidden or minimised; a new picture at once when it shows again
    // a picture that no longer comes (the app could not draw the tab) is not kept as if it were live
    let missed = 0;
    // showing again asks for no picture while one is on its way: main answers asks that overlap with one capture,
    // which would count one miss as several
    let taking = false;
    const take = () => {
      if (document.visibilityState === "hidden") return;
      taking = true;
      void tab.picture().then((next) => {
        if (!alive) return;
        missed = next === null ? missed + 1 : 0;
        if (next !== null) setPicture(next);
        else if (missed >= CARD_PICTURE_MISSES) setPicture(null);
      }).finally(() => { taking = false; });
    };
    take();
    const timer = setInterval(take, CARD_PICTURE_MS);
    const shown = () => { if (!taking) take(); };
    document.addEventListener("visibilitychange", shown);
    return () => { alive = false; clearInterval(timer); document.removeEventListener("visibilitychange", shown); };
  }, [tab.key, tab.loading, tab.address]);
  return taken.key === tab.key ? taken.picture : null;
}

/**
 * An agent's card: the page it acts on as a picture, which opens it large (where a person takes control), and one line of
 * what it does now, its earlier steps folded behind it; its other tabs below.
 */
function AgentTabsCard({ card, now, when }: { card: AgentCard; now: number; when: (at: string | null) => ReturnType<typeof formatChatTimestamp> }) {
  const t = useT();
  const [unfolded, setUnfolded] = useState(false);
  const [tab, ...others] = card.tabs as [CardTab, ...CardTab[]];
  const picture = useTabPicture(tab);
  const name = card.agent ? agentName(card.agent) : t("An agent");
  const [latest, ...past] = card.steps;
  const line = latest ? stepLine(latest, t) : tab.title || tab.address;
  const time = (step: BrowserStep | undefined) => step === undefined ? null : <time dateTime={new Date(step.at).toISOString()}>{when(new Date(step.at).toISOString())?.label}</time>;
  const pageName = tab.title || tab.address;
  const shot = <span className="browser-side-card-shot">
    {picture !== null && <img src={picture} alt="" />}
    {tab.address !== "" && <span className="browser-side-card-address">{[tab.shown?.browser, hostOf(tab.address) || tab.address].filter(Boolean).join(" · ")}</span>}
    {tab.open && <span className="browser-side-card-chip"><Maximize2 aria-hidden="true" />{t("Enlarge · take control")}</span>}
  </span>;
  const doing = <><span className="browser-side-card-line" title={line}>{line}</span>{time(latest)}</>;
  return (
    <article className="browser-side-card" aria-label={name}>
      <header className="browser-side-card-head">
        <Globe aria-hidden="true" />
        <span className="browser-side-card-title">{name}</span>
        {tab.held
          ? <span className="browser-side-card-status is-held">{t("You have control")}</span>
          : latest !== undefined && now - latest.at < STEPPING_MS && <span className="browser-side-card-status is-stepping">{t("Using the browser")}</span>}
        {tab.close && <button type="button" className="icon-button browser-side-card-close" aria-label={t("Close tab")} title={t("Close tab")} onClick={tab.close}><X aria-hidden="true" /></button>}
      </header>
      {tab.open
        ? <button type="button" className="browser-side-card-open" aria-label={`${t("Enlarge · take control")}: ${pageName}`} title={tab.address} onClick={tab.open}>{shot}</button>
        : <div className="browser-side-card-open" title={tab.address}>{shot}</div>}
      {past.length > 0
        ? <button type="button" className="browser-side-card-doing" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}><ChevronRight aria-hidden="true" />{doing}</button>
        : <p className="browser-side-card-doing">{doing}</p>}
      {tab.shown?.show && <ShowInBrowser browser={tab.shown.browser} show={tab.shown.show} />}
      {unfolded && past.length > 0 && <ol className="browser-side-card-past">
        {past.map((step, index) => <li key={`${step.at}:${index}`}><span className="browser-side-card-line">{stepLine(step, t)}</span>{time(step)}</li>)}
      </ol>}
      {others.length > 0 && <ul className="browser-side-card-tabs">
        {others.map((other) => <li key={other.key}>
          {other.open
            ? <button type="button" className="browser-side-card-tab" title={other.address} onClick={other.open}><Globe aria-hidden="true" /><span>{other.title || other.address}</span></button>
            : <span className="browser-side-card-tab" title={other.address}><Globe aria-hidden="true" /><span>{other.title || other.address}</span></span>}
          {other.close && <button type="button" className="icon-button browser-side-card-close" aria-label={t("Close tab")} title={t("Close tab")} onClick={other.close}><X aria-hidden="true" /></button>}
        </li>)}
      </ul>}
    </article>
  );
}

/** Show in <browser>: the agent's window comes to the front on its PC; one request at a time, and one that did not come is said beside it */
function ShowInBrowser({ browser, show }: { browser: string; show: () => Promise<boolean> }) {
  const t = useT();
  const [showing, setShowing] = useState<"asked" | "failed" | null>(null);
  const press = () => {
    if (showing === "asked") return;
    setShowing("asked");
    void show().then((came) => setShowing(came ? null : "failed"));
  };
  return <div className="browser-side-card-foot">
    {/* aria-disabled while it is asked, not disabled: the keyboard's focus stays on the button */}
    <button type="button" className="browser-side-card-show" aria-disabled={showing === "asked" || undefined} onClick={press}>{t("Show in {browser}", { browser })}</button>
    {showing === "failed" && <span className="browser-side-card-failed" role="alert">{t("Could not show it")}</span>}
  </div>;
}

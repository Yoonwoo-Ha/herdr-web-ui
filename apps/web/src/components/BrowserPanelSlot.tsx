/**
 * The web panel's place in the app: the page lib/useWebPanel.ts shows, drawn by WebPanel, as the browser panel
 * lib/useBrowserPanel.ts makes of it. It names the PC beside a page that is not this one's, says in the page's
 * place why another PC's page is not shown yet, and holds the page's details in the header. While an agent drives the
 * page, the agent browser's frames take the page's place; a site is drawn by nothing else, and says so meanwhile.
 */
import { useState, type ReactNode } from "react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import { pageLabel, siteOf } from "../lib/webPanel.ts";
import { useT } from "../lib/i18n.ts";
import { tabLabel } from "../lib/tabName.ts";
import { useBrowserControl } from "../lib/useBrowserControl.ts";
import { useBrowserPanel, type BrowserPanelOptions } from "../lib/useBrowserPanel.ts";
import { BrowserControlView } from "./BrowserControlView.tsx";
import { BrowserPanelDetails, BrowserPanelNotice, BrowserSiteNotice, type PanelFacts } from "./BrowserPanelFacts.tsx";
import { WebPanel } from "./WebPanel.tsx";

export interface BrowserPanelSlotProps extends Omit<BrowserPanelOptions, "machines" | "panels" | "drawn"> {
  machines: readonly Machine[];
  covered: boolean;
  panelStart?: ReactNode;
}

export function BrowserPanelSlot({ covered, panelStart, ...options }: BrowserPanelSlotProps) {
  const t = useT();
  const { page, hidden, docked, machines, close } = options;
  // the page whose frame has loaded, forgotten with the frame: the same page opened again loads again
  const [loaded, setLoaded] = useState<string | null>(null);
  if (loaded !== null && (loaded !== page || hidden)) setLoaded(null);
  const panel = useBrowserPanel({ ...options, drawn: loaded === page });
  // a page of this PC the server keeps may be driven by an agent of its tab: while it is, its page takes the frame's place
  const driven = useBrowserControl(page !== null && panel !== null && panel.remote === null && !hidden ? panel.held?.panelId ?? null : null);
  if (page === null || panel === null || hidden) return null;
  const { servedBy, held, remote, reload } = panel;
  const site = siteOf(page) !== null;
  const machine = machines.find((candidate) => candidate.id === servedBy);
  const tab = held === null ? undefined : machine?.snapshot?.tabs.find((candidate) => candidate.tab_id === held.tabId);
  const facts: PanelFacts = {
    address: pageLabel(remote === null && !site ? page : panel.address), pc: machine?.name ?? servedBy, forwarded: remote !== null, site,
    tab: held === null ? null : {
      name: tab === undefined ? held.tabId : tabLabel(tab, t),
      workspace: tab === undefined ? null : machine?.snapshot?.workspaces.find((workspace) => workspace.workspace_id === tab.workspace_id)?.label ?? null,
    },
  };
  const details = (className: string, modal: boolean): ReactNode => <BrowserPanelDetails facts={facts} className={className} modal={modal} />;
  if (remote === null && driven.state?.control) {
    const agentDetails = (className: string, modal: boolean): ReactNode => <BrowserPanelDetails facts={{ ...facts, agent: true }} className={className} modal={modal} />;
    return <WebPanel key={page} url={site ? panel.address : page} details={agentDetails} docked={docked} covered={covered} onClose={() => close()} panelStart={panelStart} frame={null}
      notice={<BrowserControlView state={driven.state} onInput={driven.input} onHandBack={driven.handBack} />} />;
  }
  if (site) {
    return <WebPanel key={page} url={panel.address} details={details} docked={docked} covered={covered} onClose={() => close()} panelStart={panelStart} frame={null}
      notice={<BrowserSiteNotice url={panel.address} pc={facts.pc} />} />;
  }
  if (remote === null) {
    return <WebPanel key={page} url={page} details={details} docked={docked} covered={covered} onClose={() => close()} onLoad={() => setLoaded(page)} panelStart={panelStart} />;
  }
  return <WebPanel key={page} url={panel.address} frame={remote.frame} source={facts.pc} details={details} onReload={reload}
    notice={<BrowserPanelNotice address={facts.address} pc={facts.pc} failure={remote.failure} onRetry={reload} />}
    docked={docked} covered={covered} onClose={() => close()} panelStart={panelStart} />;
}

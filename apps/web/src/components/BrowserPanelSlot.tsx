/**
 * The web panel's place in the app: the page lib/useWebPanel.ts shows, drawn by WebPanel, as the browser panel
 * lib/useBrowserPanel.ts makes of it. It names the PC beside a page that is not this one's, says in the page's
 * place why another PC's page is not shown yet, and holds the page's details in the header.
 */
import { useState, type ReactNode } from "react";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import { useT } from "../lib/i18n.ts";
import { tabLabel } from "../lib/tabName.ts";
import { useBrowserPanel, type BrowserPanelOptions } from "../lib/useBrowserPanel.ts";
import { BrowserPanelDetails, BrowserPanelNotice, type PanelFacts } from "./BrowserPanelFacts.tsx";
import { WebPanel } from "./WebPanel.tsx";

export interface BrowserPanelSlotProps extends Omit<BrowserPanelOptions, "machines" | "panels" | "drawn"> {
  machines: readonly Machine[];
  covered: boolean;
  panelStart?: ReactNode;
}

const pageLabel = (address: string): string => {
  const { host, pathname, search } = new URL(address);
  return `${host}${pathname === "/" ? "" : pathname}${search}`;
};

export function BrowserPanelSlot({ covered, panelStart, ...options }: BrowserPanelSlotProps) {
  const t = useT();
  const { page, hidden, docked, machines, close } = options;
  // the page whose frame has loaded, forgotten with the frame: the same page opened again loads again
  const [loaded, setLoaded] = useState<string | null>(null);
  if (loaded !== null && (loaded !== page || hidden)) setLoaded(null);
  const panel = useBrowserPanel({ ...options, drawn: loaded === page });
  if (page === null || panel === null || hidden) return null;
  const { servedBy, held, remote, reload } = panel;
  const machine = machines.find((candidate) => candidate.id === servedBy);
  const tab = held === null ? undefined : machine?.snapshot?.tabs.find((candidate) => candidate.tab_id === held.tabId);
  const facts: PanelFacts = {
    address: pageLabel(remote === null ? page : panel.address), pc: machine?.name ?? servedBy, forwarded: remote !== null,
    tab: held === null ? null : {
      name: tab === undefined ? held.tabId : tabLabel(tab, t),
      workspace: tab === undefined ? null : machine?.snapshot?.workspaces.find((workspace) => workspace.workspace_id === tab.workspace_id)?.label ?? null,
    },
  };
  const details = (className: string, modal: boolean): ReactNode => <BrowserPanelDetails facts={facts} className={className} modal={modal} />;
  if (remote === null) {
    return <WebPanel key={page} url={page} details={details} docked={docked} covered={covered} onClose={() => close()} onLoad={() => setLoaded(page)} panelStart={panelStart} />;
  }
  return <WebPanel key={page} url={panel.address} frame={remote.frame} source={facts.pc} details={details} onReload={reload}
    notice={<BrowserPanelNotice address={facts.address} pc={facts.pc} failure={remote.failure} onRetry={reload} />}
    docked={docked} covered={covered} onClose={() => close()} panelStart={panelStart} />;
}

/**
 * A page as the app shows it, the popup's (lib/useWebPanel.ts) or one beside a pane: drawn by WebPanel, as the browser
 * panel lib/useBrowserPanel.ts makes of it. It names the PC beside a page that is not this one's, says in the page's
 * place why another PC's page is not shown, and holds the page's details in the header. While an agent drives the
 * page, the agent browser's frames take the page's place; a site is drawn by nothing else, and says so meanwhile. A
 * paired PC's own panel (lib/browserPanels.ts) is drawn by the agent's browser on that PC alone, a page of its
 * localhost too: its frames, the control row and the person's input all go through that PC's own Ovis.
 */
import { useState, type ReactNode } from "react";

import { isLocalhostPage } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import { browserPanels } from "../lib/browserPanels.ts";
import { pageLabel, siteOf } from "../lib/webPanel.ts";
import { useT } from "../lib/i18n.ts";
import { useShownCount } from "../lib/usageCounters.ts";
import { tabLabel } from "../lib/tabName.ts";
import { useBrowserControl } from "../lib/useBrowserControl.ts";
import { useBrowserPanel, type BrowserPanelOptions } from "../lib/useBrowserPanel.ts";
import { BrowserControlView } from "./BrowserControlView.tsx";
import { BrowserPanelDetails, BrowserPanelNotice, BrowserSiteNotice, type PanelFacts } from "./BrowserPanelFacts.tsx";
import { WebPanel } from "./WebPanel.tsx";

export interface BrowserPanelSlotProps extends Omit<BrowserPanelOptions, "machines" | "panels" | "drawn"> {
  machines: readonly Machine[];
  /** a dialog stands over the popup */
  covered?: boolean;
  /**
   * The page is in view, not behind another tab of its pane's panel (components/DocPanel.tsx keeps it mounted there):
   * a paired PC's frames cross the relay only while it is. True where left out.
   */
  inView?: boolean;
}

export function BrowserPanelSlot({ covered = false, inView = true, ...options }: BrowserPanelSlotProps) {
  const t = useT();
  const { page, machines, close } = options;
  // the page whose frame has loaded, forgotten with the frame: the same page opened again loads again
  const [loaded, setLoaded] = useState<string | null>(null);
  if (loaded !== null && loaded !== page) setLoaded(null);
  const panel = useBrowserPanel({ ...options, drawn: loaded === page });
  // a page of this PC the server keeps may be driven by an agent of its tab: while it is, its page takes the frame's
  // place. So may a paired PC's own panel, whose control is asked of that PC (lib/browserPanels.ts) while it is in view,
  // that PC is connected and this window shows, once this window reads that PC's own panels
  const keeper = panel?.keeper ?? null;
  const pcAsks = keeper === null ? null : browserPanels.pcRequestsOf(keeper);
  const reachable = keeper === null || (inView && pcAsks !== null && panel?.keeperLive === true);
  const read = page !== null && panel !== null && panel.remote === null && reachable;
  const driven = useBrowserControl(read ? panel.held?.panelId ?? null : null, pcAsks ?? undefined, keeper !== null);
  useShownCount("browser_control", inView && driven.state?.control != null, keeper ?? LOCAL_MACHINE);
  if (page === null || panel === null) return null;
  const { servedBy, held, remote, reload } = panel;
  // a paired PC's page is drawn by the agent's browser there alone, a site as a localhost page of that PC
  const pcPage = keeper !== null;
  const site = siteOf(page) !== null || (pcPage && !isLocalhostPage(panel.address));
  const machine = machines.find((candidate) => candidate.id === servedBy);
  const tab = held === null ? undefined : machine?.snapshot?.tabs.find((candidate) => candidate.tab_id === held.tabId);
  const facts: PanelFacts = {
    address: pageLabel(remote === null && !site && !pcPage ? page : panel.address), pc: machine?.name ?? servedBy, site,
    tab: held === null ? null : {
      name: tab === undefined ? held.tabId : tabLabel(tab, t),
      workspace: tab === undefined ? null : machine?.snapshot?.workspaces.find((workspace) => workspace.workspace_id === tab.workspace_id)?.label ?? null,
    },
    ...(pcPage ? { agent: true } : {}),
  };
  const details = (className: string, modal: boolean): ReactNode => <BrowserPanelDetails facts={facts} className={className} modal={modal} />;
  const named = pcPage ? { source: facts.pc } : {};
  if (remote === null && driven.state?.control) {
    const agentDetails = (className: string, modal: boolean): ReactNode => <BrowserPanelDetails facts={{ ...facts, agent: true }} className={className} modal={modal} />;
    // a window in front of the page may be another site's sign-in: it says its own address, as in any browser
    const control = driven.state.control, address = control.window ? control.url || "about:blank" : site || pcPage ? panel.address : page;
    return <WebPanel key={page} url={address} {...named} details={agentDetails} covered={covered} onClose={() => close()}
      notice={<BrowserControlView state={driven.state} onInput={driven.input} onHandBack={driven.handBack} />} />;
  }
  if (site) {
    return <WebPanel key={page} url={panel.address} {...named} details={details} covered={covered} onClose={() => close()}
      notice={<BrowserSiteNotice url={panel.address} pc={facts.pc} />} />;
  }
  // a page a paired PC serves on its own localhost: no window here reaches it, the agent's browser there draws it
  if (pcPage) {
    return <WebPanel key={page} url={panel.address} {...named} details={details} covered={covered} onClose={() => close()}
      notice={<BrowserPanelNotice address={facts.address} pc={facts.pc} failure="pc_page" onRetry={reload} />} />;
  }
  if (remote === null) {
    return <WebPanel key={page} url={page} details={details} covered={covered} onClose={() => close()} onLoad={() => setLoaded(page)} />;
  }
  return <WebPanel key={page} url={panel.address} source={facts.pc} details={details} onReload={reload}
    notice={<BrowserPanelNotice address={facts.address} pc={facts.pc} failure={remote.failure} onRetry={reload} />}
    covered={covered} onClose={() => close()} />;
}

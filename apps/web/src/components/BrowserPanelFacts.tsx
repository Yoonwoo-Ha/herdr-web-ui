/**
 * What a browser panel says about itself (packages/protocol/browser-panel.ts): the PC that serves the page, the
 * window and profile it is drawn in, the tab that holds it and what closing it ends. And the one sentence drawn in
 * the page's place while there is no page to frame: it is being opened, the server said why it cannot be shown, or it
 * is a site, which only the agent's browser draws.
 */
import { Globe, Info, Lock, TriangleAlert, WifiOff } from "lucide-react";

import type { PanelFailure } from "../lib/browserPanels.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";

export interface PanelFacts {
  /** the page as its PC names it, without the scheme: `localhost:5173/app` */
  address: string;
  pc: string;
  /** a page of an SSH PC, reached through a port the server forwards while a tab holds it */
  forwarded: boolean;
  /** the tab that holds it on the server; null for a page of this window alone */
  tab: { name: string; workspace: string | null } | null;
  /** an agent drives it: the panel shows the agent's own browser on that PC, not this window's page */
  agent?: boolean;
  /** a site, not a page the PC serves: only the agent's browser on that PC draws it */
  site?: boolean;
}

function closing(t: Translate, { forwarded, tab }: PanelFacts): string {
  if (tab === null) return t("Closes the page in this window. What serves the page keeps running.");
  return forwarded
    ? t("Ends the page for that tab, and closes the SSH port Ovis opened for it once nothing else shows that port. What serves the page keeps running.")
    : t("Ends the page for that tab. What serves the page keeps running.");
}

export function BrowserPanelDetails({ facts, className, modal }: { facts: PanelFacts; className: string; modal: boolean }) {
  const t = useT();
  const { address, pc, forwarded, tab, agent = false, site = false } = facts;
  const label = t("About this page");
  return (
    <UiPopover>
      <UiPopoverTrigger type="button" className={className} aria-label={label} title={label}><Info aria-hidden="true" /></UiPopoverTrigger>
      {/* region, not dialog: a read-only card holds no focus and must not count as a surface over the pane */}
      <UiPopoverContent side="bottom" align="end" role="region" aria-label={label} initialFocus={false} finalFocus={false} overModal={modal}
        className="browser-panel-facts flex w-[min(var(--popover-w),calc(100vw-var(--space-4)))] flex-col gap-[var(--space-2)] px-[var(--space-3)] pt-[var(--space-2-5)] pb-[var(--space-3)] text-meta leading-[var(--lh-base)] whitespace-normal">
        <header className="browser-panel-facts-head truncate border-b border-border-hairline pb-[var(--space-2)] font-mono text-meta font-semibold text-text-strong" title={address}>{address}</header>
        <dl className="m-0 flex flex-col divide-y divide-border-hairline [&_dd]:m-0 [&_dd]:wrap-anywhere [&_dd]:text-text [&_dt]:text-text-dim">
          {!site && (
            <div className="grid grid-cols-[auto_1fr] gap-x-[var(--space-3)] py-[var(--space-1-5)] first:pt-0 last:pb-0">
              <dt>{t("Served by")}</dt><dd>{forwarded ? t("{pc}, over SSH", { pc }) : pc}</dd>
            </div>
          )}
          <div className="grid grid-cols-[auto_1fr] gap-x-[var(--space-3)] py-[var(--space-1-5)] first:pt-0 last:pb-0">
            <dt>{t("Shown in")}</dt><dd>{agent || site ? t("The agent's browser on {pc}, with a profile of its own: not this browser's cookies or sign-ins", { pc }) : t("This window, with this browser's own cookies and sign-ins")}</dd>
          </div>
          <div className="grid grid-cols-[auto_1fr] gap-x-[var(--space-3)] py-[var(--space-1-5)] first:pt-0 last:pb-0">
            <dt>{t("Held by tab")}</dt>
            <dd>{tab === null ? t("None: this window alone shows it") : tab.workspace === null ? tab.name : t("{tab} in {workspace}", { tab: tab.name, workspace: tab.workspace })}</dd>
          </div>
          <div className="grid grid-cols-[auto_1fr] gap-x-[var(--space-3)] py-[var(--space-1-5)] first:pt-0 last:pb-0">
            <dt>{t("Closing it")}</dt><dd>{closing(t, facts)}</dd>
          </div>
        </dl>
      </UiPopoverContent>
    </UiPopover>
  );
}

/** Failures another try can end: the request went unanswered, or the PC or its port was not there just then. */
const RETRIED: ReadonlySet<PanelFailure> = new Set(["unanswered", "machine_offline", "machine_not_found", "browser_forward_failed"]);

function refusal(t: Translate, failure: PanelFailure, pc: string): string {
  switch (failure) {
    case "browser_panel_closed": return t("This page was closed.");
    case "browser_panels_full": return t("{pc} already keeps as many pages as Ovis shows for one PC. Close one first.", { pc });
    case "browser_pc_unsupported": return t("Ovis shows pages of this PC and of PCs connected over SSH. {pc} is reached another way.", { pc });
    case "browser_relay_unsupported": return t("A page on a PC's localhost cannot be shown through the relay. Open Ovis at the PC's own address.");
    case "browser_viewer_elsewhere": return t("This page is forwarded to the PC that runs Ovis. Open Ovis on that PC to see it.");
    case "browser_forward_failed": return t("Ovis could not open an SSH port to {pc} for this page.", { pc });
    case "pane_not_found": return t("The pane this page was opened from is closed.");
    case "machine_offline":
    case "machine_not_found": return t("{pc} is disconnected.", { pc });
    case "owner_only": return t("Only the owner's own signed-in or paired devices can open a page of an SSH PC.");
    case "read_only": return t("This device can only watch.");
    case "unoffered": return t("Update Ovis to open pages of other PCs.");
    case "pc_page": return t("A page on {pc}'s own localhost shows here while an agent there drives it. Open Ovis at {pc}'s own address to see it at other times.", { pc });
    case "browser_not_web":
    case "browser_wrong_pc":
    case "browser_profile_not_shared":
    case "browser_control_unavailable":
    case "browser_control_not_yours":
    case "browser_control_held":
    case "browser_control_elsewhere":
    case "browser_control_person_only":
    case "browser_control_paused":
    case "browser_control_ended":
    case "browser_action_failed":
    case "unanswered": return t("The page could not be opened.");
  }
}

const NOTICE_ICON_CLASS = "flex-none w-[var(--avatar-size)] h-[var(--avatar-size)] text-text-dim";

/** In a site's place while no agent drives it: no window frames a site, the agent's browser on `pc` draws it. */
export function BrowserSiteNotice({ url, pc }: { url: string; pc: string }) {
  const t = useT();
  return (
    <div className="web-panel-notice m-auto flex max-w-[var(--popover-w)] flex-col items-center gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-6)] text-center text-sm text-text-dim" data-site="">
      <Globe aria-hidden="true" className={NOTICE_ICON_CLASS} />
      <p className="m-0" role="status">{t("The agent's browser on {pc} shows this site while an agent drives it.", { pc })}</p>
      <ExternalLink kind="link" className="btn" href={url}>{t("Open in a new tab")}</ExternalLink>
    </div>
  );
}

export function BrowserPanelNotice({ address, pc, failure, onRetry }: { address: string; pc: string; failure: PanelFailure | null; onRetry: () => void }) {
  const t = useT();
  const Glyph = failure === null
    ? Globe
    : failure === "owner_only" || failure === "read_only"
      ? Lock
      : failure === "machine_offline" || failure === "machine_not_found"
        ? WifiOff
        : TriangleAlert;
  return (
    <div className="web-panel-notice m-auto flex max-w-[var(--popover-w)] flex-col items-center gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-6)] text-center text-sm text-text-dim" data-failure={failure ?? undefined}>
      <Glyph aria-hidden="true" className={NOTICE_ICON_CLASS} />
      {failure === null
        ? <p className="m-0" role="status">{t("Opening {address} on {pc}…", { address, pc })}</p>
        : <p className="m-0" role="alert">{refusal(t, failure, pc)}</p>}
      {failure !== null && RETRIED.has(failure) && <button type="button" className="btn" onClick={onRetry}>{t("Try again")}</button>}
    </div>
  );
}

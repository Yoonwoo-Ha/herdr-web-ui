import { useContext, useEffect, useId, useRef, useState } from "react";
import { AppWindow, ExternalLink as ExternalLinkIcon } from "lucide-react";

import "./BackgroundTasks.css";

import { cn } from "./ui/cn.ts";
import { MENU_HEADING_CLS } from "./ui/menuClasses.ts";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";
import { formatChatTimestamp } from "../lib/chatTimestamp.ts";
import { useLocale, useT } from "../lib/i18n.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { useSettingsSelector } from "../lib/settingsSelectors.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { PaneShownContext } from "../lib/paneSubmitContext.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { tally, usageCounters, useShownCount } from "../lib/usageCounters.ts";
import type { AgentStatus, ClaudeArtifact } from "../../../../packages/protocol/protocol.ts";

/**
 * The status line's chip for the pages a Claude Code session published with its Artifact tool
 * (GET /api/pane/artifacts), beside the background tasks chip, whose look it takes
 * (BackgroundTasks.css). A page is published during a turn, so the list is read when the pane is
 * shown, when its status changes and when the list opens; the chip shows only once there is a page.
 */
export function Artifacts(props: { paneId: string; status: AgentStatus | undefined }) {
  const composerArtifacts = useSettingsSelector((settings) => settings.composerArtifacts);
  return composerArtifacts ? <ArtifactsChip {...props} /> : null;
}

function usePaneArtifacts(paneId: string, refresh: unknown): ClaudeArtifact[] {
  const { fetchPaneArtifacts } = useMachineApi();
  const machineId = useMachineId();
  const [artifacts, setArtifacts] = useState<ClaudeArtifact[]>([]);
  useEffect(() => { setArtifacts([]); }, [paneId, machineId]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Session discovery may outlast the route's one-second budget even for an idle pane.
    // Keep asking while empty: there is no chip to reopen and no later status edge is promised.
    const load = (): void => {
      fetchPaneArtifacts(paneId).then((found) => {
        if (!alive) return;
        setArtifacts(found);
        if (found.length === 0) timer = setTimeout(load, 3000);
      }, () => undefined);
    };
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [fetchPaneArtifacts, paneId, refresh]);
  return artifacts;
}

function ArtifactsChip({ paneId, status }: { paneId: string; status: AgentStatus | undefined }) {
  const t = useT();
  const locale = useLocale();
  const machineId = useMachineId();
  const [open, setOpen] = useState(false);
  const paneShown = useContext(PaneShownContext);
  const artifacts = usePaneArtifacts(paneId, `${status ?? ""}:${open}`);
  const root = useRef<HTMLSpanElement>(null);
  const id = useId();
  usePhoneSheetBack(() => setOpen(false), open && paneShown);
  useEffect(() => { if (!paneShown) setOpen(false); }, [paneShown]);
  useEffect(() => { setOpen(false); }, [paneId, machineId]);

  useShownCount("composer_artifacts", artifacts.length > 0 && paneShown, machineId);

  if (artifacts.length === 0) return null;
  const name = t(artifacts.length === 1 ? "{n} artifact" : "{n} artifacts", { n: artifacts.length });
  const now = Date.now();
  const surfaceAnchor = open && paneShown ? root.current?.closest<HTMLElement>(".composer-surface") ?? null : null;
  return <span className="bg-tasks" ref={root}>
    <UiPopover
      open={open && paneShown}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen && document.querySelector('[aria-modal="true"], dialog:modal') !== null) {
          details.allowPropagation();
          details.cancel();
          return;
        }
        if (nextOpen) tally(() => usageCounters.paneUse("composer_artifacts", machineId));
        setOpen(nextOpen);
      }}
      onClose={() => setOpen(false)}
    >
      <UiPopoverTrigger className="bg-tasks-toggle is-idle aria-expanded:text-text-strong" aria-label={name} title={name}>
        <AppWindow aria-hidden="true" /><span className="bg-tasks-label">{name}</span><span className="bg-tasks-count" aria-hidden="true">{artifacts.length}</span>
      </UiPopoverTrigger>
      <UiPopoverContent
        id={id}
        anchor={surfaceAnchor ?? undefined}
        side="top"
        align="start"
        sideOffset={8}
        role="dialog"
        aria-label={t("Artifacts")}
        className={cn(
          "menu bg-tasks-menu flex flex-col [&.bg-tasks-menu]:shadow-menu static inset-auto p-1 whitespace-normal overflow-y-auto max-h-[max(var(--row-h),min(calc(var(--row-h)*9),var(--available-height,100dvh)))]",
          surfaceAnchor !== null ? "w-[var(--anchor-width)]" : "min-w-[var(--menu-w)]",
        )}
      >
        <div className={MENU_HEADING_CLS}>{t("Artifacts")}</div>
        <ul className="bg-task-list">{artifacts.map((artifact) => {
          const when = formatChatTimestamp(artifact.at, now, locale, t);
          return <li key={artifact.url} className="bg-task is-openable">
            <ExternalLink kind="link" className="bg-task-open no-underline" href={artifact.url}>
              <AppWindow className="bg-task-icon" aria-hidden="true" />
              <span className="bg-task-main">
                <span className="bg-task-title">{artifact.title ?? artifact.url}</span>
                {when && <span className="bg-task-meta" title={when.full}>{when.label}</span>}
              </span>
              <ExternalLinkIcon className="bg-task-caret w-[var(--icon-size-sm)] h-[var(--icon-size-sm)] flex-none self-center text-text-dim" aria-hidden="true" />
            </ExternalLink>
          </li>;
        })}</ul>
      </UiPopoverContent>
    </UiPopover>
  </span>;
}

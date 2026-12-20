import { useEffect, useRef, useState } from "react";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { WorkspaceAgents } from "./WorkspaceAgents.tsx";
import { Columns2, ListChecks, Maximize2, MessagesSquare, MonitorPlay, X } from "lucide-react";
import type { FapSurfaceLink } from "../lib/fapSurface.ts";
import { useT } from "../lib/i18n.ts";
import type { FapTab } from "../lib/useFapSurface.ts";
import { cn } from "./ui/cn.ts";
import { UiSegmentedControl, UiSegmentedItem } from "./ui/SegmentedControl.tsx";
import { FapLiveViews, useViewsAvailable } from "./FapLiveViews.tsx";
import { FapTaskTree } from "./FapTaskTree.tsx";
import { FapThreadView, type FapThreadViewProps } from "./FapThreadView.tsx";

export interface FapWorkspaceProps extends Omit<FapThreadViewProps, "threadId" | "harness" | "onThreadChange"> {
  readonly link: FapSurfaceLink;
  readonly snapshot?: SessionSnapshot | null | undefined;
  readonly from?: string | null | undefined;
  readonly tabs: readonly FapTab[];
  readonly workspaceId?: string | undefined;
  readonly readOnly: boolean;
  readonly owner: boolean;
  readonly docked: boolean;
  readonly onToggleDock?: (() => void) | undefined;
  readonly onNavigate: (threadId: string | undefined, harness?: string, title?: string, tasks?: boolean) => void;
  readonly onDismiss: (threadId: string) => void;
  readonly onOpenPane: (paneId: string) => boolean;
}

const control = "inline-flex shrink-0 items-center justify-center gap-[var(--space-1-5)] h-[var(--bar-control-h)] pointer-coarse:h-[var(--touch-target-header)] rounded-md border-0 bg-transparent px-[var(--space-2)] text-text-dim text-xs cursor-pointer hover-fine:hover:text-text-strong hover-fine:hover:bg-hover aria-pressed:bg-elevated aria-pressed:text-text-strong [&_svg]:size-[var(--icon-size-sm)]";
const icon = cn(control, "w-[var(--bar-control-h)] pointer-coarse:w-[var(--touch-target-header)] px-0");

/** Only the foreground thread holds a stream. Switching panels or dismissing a tab never stops the worker. */
export function FapWorkspace({ link, tabs, workspaceId, snapshot, from, readOnly, owner, docked, onToggleDock, onNavigate, onDismiss, onOpenPane, ...view }: FapWorkspaceProps) {
  const t = useT();
  const selected = useRef<HTMLButtonElement>(null);
  const [monitor, setMonitor] = useState(false);
  const offered = useViewsAvailable(owner && !readOnly && tabs.length > 0 ? view.bootId : undefined, view);
  const live = offered && monitor;
  const showTasks = link.tasks === true && !live;
  useEffect(() => { setMonitor(false); }, [view.bootId, workspaceId, link.threadId, link.tasks, offered]);
  const navigate: typeof onNavigate = (...args) => { setMonitor(false); onNavigate(...args); };
  const dockAction = docked ? t("Expand background panel") : t("Show next to the terminal");
  useEffect(() => {
    selected.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [link.threadId, showTasks, docked]);

  return (
    <section aria-label={t("Agents")} className="flex flex-auto min-w-0 min-h-0 flex-col bg-bg text-text">
      <nav className="flex items-center gap-[var(--space-1)] py-[var(--space-1)] px-[var(--space-2)] border-b border-border-hairline bg-nav" aria-label={t("Agents")}>
        <div className="flex flex-auto min-w-0 items-center gap-[var(--space-1-5)] overflow-x-auto overscroll-x-contain">
          <UiSegmentedControl shadow="thumb" size="toolbar" className="shrink-0" aria-label={t("Agents")}>
            <UiSegmentedItem
              data-testid="fap-directory-tab"
              ref={!showTasks && !link.threadId ? selected : null}
              active={!live && !showTasks && !link.threadId}
              onClick={() => navigate(undefined)}
            >
              <MessagesSquare aria-hidden="true" />{t("Agents")}
            </UiSegmentedItem>
            {workspaceId && (
              <UiSegmentedItem
                data-testid="fap-tasks-tab"
                ref={showTasks ? selected : null}
                active={showTasks}
                onClick={() => navigate(undefined, undefined, undefined, true)}
              >
                <ListChecks aria-hidden="true" />{t("Tasks")}
              </UiSegmentedItem>
            )}
          </UiSegmentedControl>
          {tabs.map(tab => {
            const active = !live && link.threadId === tab.id;
            const name = tab.title || (tab.harness ? `${tab.harness} · ${tab.id.slice(-6)}` : tab.id);
            return (
              <div key={tab.id} className={cn("flex shrink-0 items-center rounded-md", active && "bg-elevated shadow-[var(--tab-open-shadow)]")}>
                <button type="button" className={control} ref={active ? selected : null} title={name} aria-pressed={active}
                  data-thread-tab={tab.id} onClick={() => navigate(tab.id, tab.harness, tab.title)}>
                  <span className="truncate max-w-[18ch]">{name}</span>
                </button>
                <button type="button" className={icon} aria-label={t("Close {name} tab", { name })} title={t("Close tab")}
                  onClick={() => onDismiss(tab.id)}>
                  <X aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
        {offered && <button type="button" className={control} title={t("Live views")} aria-label={t("Live views")} data-testid="fap-live-toggle"
          aria-pressed={live} onClick={() => setMonitor(value => !value)}><MonitorPlay aria-hidden="true" />{!docked && t("Live views")}</button>}
        {onToggleDock && <button type="button" className={icon} title={dockAction} aria-label={dockAction} data-testid="fap-dock" onClick={onToggleDock}>
          {docked ? <Maximize2 aria-hidden="true" /> : <Columns2 aria-hidden="true" />}
        </button>}
        {showTasks && <button type="button" className={icon} title={t("Close")} aria-label={t("Close")} onClick={view.onSwitchToTerminal}>
          <X aria-hidden="true" />
        </button>}
      </nav>
      <div className="flex flex-col flex-auto min-w-0 min-h-0">
        <FapThreadView {...view} workspaceAgents={workspaceId && snapshot && from ? (
          <WorkspaceAgents key={JSON.stringify([workspaceId, view.bootId, snapshot.herdr_lifetime, from, owner, readOnly])}
            snapshot={snapshot} workspace={workspaceId} from={from} owner={owner && !readOnly} transport={view.transport}
            onOpen={onOpenPane} onAssigned={() => navigate(undefined, undefined, undefined, true)} />
        ) : null} suspended={showTasks || live} threadId={link.threadId} harness={link.harness} onThreadChange={onNavigate} />
        {live && view.bootId && <FapLiveViews key={JSON.stringify([view.bootId, workspaceId])} bootId={view.bootId}
          client={view.client} transport={view.transport} tabs={tabs} selected={link.threadId} onBack={() => setMonitor(false)}
          onThread={tab => navigate(tab.id, tab.harness, tab.title)} onShowTerminal={view.onShowTerminal} />}
        {showTasks && (workspaceId && view.bootId
          ? <FapTaskTree key={JSON.stringify([view.bootId, workspaceId, owner, readOnly])} owner={owner} workspaceId={workspaceId} bootId={view.bootId} readOnly={readOnly} transport={view.transport}
              onThreadChange={onNavigate} onOpenPane={onOpenPane} />
          : <p role="status" className="p-[var(--space-3)] text-sm text-text-dim">{t("Select a workspace on this PC to see its tasks.")}</p>)}
      </div>
    </section>
  );
}

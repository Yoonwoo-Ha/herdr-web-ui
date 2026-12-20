import { hasStatusMark, type MarkedStatus } from "../../../../packages/protocol/agent-status.ts";
import { PanelLeftOpen, Plus, Search, Settings, Terminal } from "lucide-react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { rosterPanes } from "../lib/dagPane.ts";
import { useT } from "../lib/i18n.ts";
import { machineOnline } from "../lib/relay/pcSession.ts";
import { useRosterMachines } from "../lib/rosterStore.ts";
import { useSettingsSelector } from "../lib/settingsSelectors.ts";
import { useSidebarActivity, type SidebarActivity } from "../lib/sidebarActivity.tsx";
import { knownStatus } from "../lib/status.ts";
import { AgentMark } from "./AgentMark.tsx";
import { useMachineRow } from "./PagePcs.tsx";
import { pcWordText } from "./relayPcState.tsx";
import { displayPaneTitle, statusDescription } from "./SidebarParts.tsx";
import { StatusMark } from "./StatusMark.tsx";
import { cn } from "./ui/cn.ts";

// A finger's hit box. On a coarse pointer a rail button keeps its drawn --control-h square and takes taps over
// --touch-target through an invisible ::before. Each column's gap grows by what the square lacks, so neighbouring
// hit boxes meet and share no point; the list's padding and the rail's own gap are half of that, one hit box's
// reach, so the list clips none and none crosses into it. The rail turns content-box so its divider stays outside
// the --sidebar-rail-w column those hit boxes fill.
const RAIL_ITEM_CLASS = "sidebar-rail-item group relative inline-flex items-center justify-center flex-none w-[var(--control-h)] h-[var(--control-h)] p-0 border-0 rounded-md bg-transparent text-text-dim cursor-pointer [&>svg]:w-[var(--icon-size-md)] [&>svg]:h-[var(--icon-size-md)] [&_.agent-mark]:inline-flex aria-[current=true]:bg-[var(--side-selected)] aria-[current=true]:text-text-strong focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] hover:enabled:bg-[var(--side-hover)] hover:enabled:text-text-strong disabled:opacity-45 disabled:cursor-default [@media(pointer:coarse)]:before:content-[''] [@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:inset-[min(0px,calc((100%-var(--touch-target))/2))]";

const RAIL_COLUMN_CLASS = "flex flex-col items-center gap-[var(--space-1)] [@media(pointer:coarse)]:gap-[calc(var(--touch-target)-var(--control-h))]";

const RAIL_STATUS_COLOR: Record<MarkedStatus, string> = {
  working: "text-status-working",
  waiting: "text-status-working",
  blocked: "text-status-blocked",
  failed: "text-status-blocked",
  done: "text-status-done",
};

export interface SidebarRailProps {
  readonly machines: readonly Machine[];
  readonly selectedMachineId: string;
  readonly selectedPaneId: string | null;
  readonly activity?: SidebarActivity | undefined;
  readonly newDisabled: boolean;
  readonly onExpand: () => void;
  readonly onNew: () => void;
  readonly onSelect: (machineId: string, paneId: string | null) => void;
  readonly onPalette: () => void;
  readonly onSettings: () => void;
}

interface RailEntry {
  readonly key: string;
  readonly machineId: string;
  readonly paneId: string;
  readonly label: string;
  readonly agent: string | null;
  readonly status: MarkedStatus | null;
  readonly disabled: boolean;
  readonly current: boolean;
}

/**
 * Compact 44px desktop icon rail shown when the full sidebar is collapsed: keeps workspace/agent
 * switching, status visibility, new session, command palette and settings one click away.
 */
export function SidebarRail({
  machines,
  selectedMachineId,
  selectedPaneId,
  activity,
  newDisabled,
  onExpand,
  onNew,
  onSelect,
  onPalette,
  onSettings,
}: SidebarRailProps) {
  const t = useT();
  const statusIndicators = useSettingsSelector((settings) => settings.statusIndicators);
  const liveMachines = useRosterMachines(machines);
  const contextActivity = useSidebarActivity();
  const resolvedActivity = activity ?? contextActivity;
  const machineRow = useMachineRow();
  const entries: RailEntry[] = [];

  for (const machine of liveMachines) {
    const snapshot = machine.snapshot;
    if (!snapshot) continue;
    const online = machineOnline(machine);
    const offlineWord = online ? null : pcWordText(machineRow(machine).word, t);
    for (const workspace of snapshot.workspaces) {
      const workspacePanes = rosterPanes(
        snapshot.panes.filter((pane) => pane.workspace_id === workspace.workspace_id),
        machine.id === selectedMachineId ? selectedPaneId : null,
      );
      for (const pane of workspacePanes) {
        const known = online && pane.agent != null ? knownStatus(resolvedActivity.status(machine.id, pane)) : null;
        const status = hasStatusMark(known) ? known : null;
        const title = displayPaneTitle(pane);
        const stateNote = !online ? offlineWord : status !== null ? statusDescription(status, t) : null;
        const label = [title, title !== workspace.label ? workspace.label : null, machine.name, stateNote]
          .filter(Boolean)
          .join(" · ");
        entries.push({
          key: `${machine.id}:${pane.pane_id}`,
          machineId: machine.id,
          paneId: pane.pane_id,
          label,
          agent: pane.agent ?? null,
          status,
          disabled: !online,
          current: machine.id === selectedMachineId && pane.pane_id === selectedPaneId,
        });
      }
    }
  }

  return (
    <nav
      className="sidebar-rail flex flex-col items-center gap-[var(--space-1)] w-[var(--sidebar-rail-w)] flex-[0_0_var(--sidebar-rail-w)] min-h-0 py-[var(--space-2)] px-0 bg-nav [border-right:var(--hairline)_solid_var(--divider)] [@media(max-width:768px)]:hidden [@media(pointer:coarse)]:box-content [@media(pointer:coarse)]:gap-[calc((var(--touch-target)-var(--control-h))/2)]"
      aria-label={t("Workspace list")}
    >
      <div className={cn("sidebar-rail-group flex-none", RAIL_COLUMN_CLASS)}>
        <button
          type="button"
          className={cn("icon-button", RAIL_ITEM_CLASS)}
          aria-label={t("Show workspace list")}
          title={t("Show workspace list")}
          onClick={onExpand}
        >
          <PanelLeftOpen aria-hidden="true" />
        </button>
        <button
          type="button"
          className={cn("icon-button", RAIL_ITEM_CLASS)}
          aria-label={t("New workspace")}
          title={t("New workspace")}
          disabled={newDisabled}
          onClick={onNew}
        >
          <Plus aria-hidden="true" />
        </button>
      </div>

      <div className="sidebar-rail-divider w-[var(--space-5)] h-[var(--hairline)] my-[var(--space-1)] mx-0 bg-border-hairline flex-none" aria-hidden="true" />

      <div className={cn("sidebar-rail-list flex-auto w-full min-h-0 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [@media(pointer:coarse)]:py-[calc((var(--touch-target)-var(--control-h))/2)]", RAIL_COLUMN_CLASS)}>
        {entries.map((entry) => (
          <button
            key={entry.key}
            type="button"
            className={RAIL_ITEM_CLASS}
            aria-label={entry.label}
            title={entry.label}
            disabled={entry.disabled}
            aria-current={entry.current ? "true" : undefined}
            onClick={() => onSelect(entry.machineId, entry.paneId)}
          >
            {entry.agent ? <AgentMark agent={entry.agent} size={16} /> : <Terminal aria-hidden="true" />}
            {entry.status !== null && (
              <span
                className={cn(
                  "sidebar-rail-status pointer-events-none absolute right-[calc(var(--hairline)*2)] bottom-[calc(var(--hairline)*2)] inline-flex items-center justify-center min-w-[var(--icon-size-xs)] h-[var(--icon-size-xs)] px-[calc(var(--hairline)*2)] py-0 rounded-pill bg-nav [box-shadow:0_0_0_var(--hairline)_var(--bg-nav)] group-aria-[current=true]:bg-side-selected group-aria-[current=true]:[box-shadow:0_0_0_var(--hairline)_var(--side-selected)] [&_.sidebar-status-mark]:text-2xs [&_.sidebar-status-mark]:font-[var(--fw-bold)] [&_.sidebar-status-mark]:leading-none [&_.sidebar-status-glyph]:text-2xs [&_.sidebar-status-glyph]:font-[var(--fw-bold)] [&_.sidebar-status-glyph]:leading-none",
                  RAIL_STATUS_COLOR[entry.status],
                  entry.status === "done"
                    ? "[&>.sidebar-status-dot]:w-[var(--space-1)] [&>.sidebar-status-dot]:h-[var(--space-2)] [&>.sidebar-status-dot]:mt-[calc(-1*var(--hairline))]"
                    : "[&_.sidebar-status-dot]:w-[var(--dot-size-sm)] [&_.sidebar-status-dot]:h-[var(--dot-size-sm)]",
                  entry.status === "failed" && "[&>.sidebar-status-alert]:w-[var(--icon-size-xs)] [&>.sidebar-status-alert]:h-[var(--icon-size-xs)]",
                )}
                data-status={entry.status}
                aria-hidden="true"
              >
                <StatusMark status={entry.status} indicators={statusIndicators} />
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="sidebar-rail-divider w-[var(--space-5)] h-[var(--hairline)] my-[var(--space-1)] mx-0 bg-border-hairline flex-none" aria-hidden="true" />

      <div className={cn("sidebar-rail-footer flex-none", RAIL_COLUMN_CLASS)}>
        <button
          type="button"
          className={cn("icon-button", RAIL_ITEM_CLASS)}
          aria-label={t("Command palette")}
          title={t("Command palette")}
          onClick={onPalette}
        >
          <Search aria-hidden="true" />
        </button>
        <button
          type="button"
          className={cn("icon-button", RAIL_ITEM_CLASS)}
          aria-label={t("Settings")}
          title={t("Settings")}
          onClick={onSettings}
        >
          <Settings aria-hidden="true" />
        </button>
      </div>
    </nav>
  );
}

import { PanelLeftOpen, Plus, Search, Settings, Terminal } from "lucide-react";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { rosterPanes } from "../lib/dagPane.ts";
import { useT } from "../lib/i18n.ts";
import { machineOnline } from "../lib/relay/pcSession.ts";
import { useRosterMachines } from "../lib/rosterStore.ts";
import { useSettings } from "../lib/settings.ts";
import { useSidebarActivity, type SidebarActivity } from "../lib/sidebarActivity.tsx";
import { knownStatus } from "../lib/status.ts";
import { AgentMark } from "./AgentMark.tsx";
import { useMachineRow } from "./PagePcs.tsx";
import { pcWordText } from "./relayPcState.tsx";
import { displayPaneTitle, statusDescription } from "./SidebarParts.tsx";
import { StatusMark } from "./StatusMark.tsx";
import "./SidebarRail.css";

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

type RailStatus = "working" | "blocked" | "done" | "failed" | "waiting";

interface RailEntry {
  readonly key: string;
  readonly machineId: string;
  readonly paneId: string;
  readonly label: string;
  readonly agent: string | null;
  readonly status: RailStatus | null;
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
  const { settings } = useSettings();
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
        const status: RailStatus | null =
          known === "working" || known === "blocked" || known === "done" || known === "failed" || known === "waiting"
            ? known
            : null;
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
    <nav className="sidebar-rail" aria-label={t("Workspace list")}>
      <div className="sidebar-rail-group">
        <button
          type="button"
          className="icon-button sidebar-rail-item"
          aria-label={t("Show workspace list")}
          title={t("Show workspace list")}
          onClick={onExpand}
        >
          <PanelLeftOpen aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-button sidebar-rail-item"
          aria-label={t("New workspace")}
          title={t("New workspace")}
          disabled={newDisabled}
          onClick={onNew}
        >
          <Plus aria-hidden="true" />
        </button>
      </div>

      <div className="sidebar-rail-divider" aria-hidden="true" />

      <div className="sidebar-rail-list">
        {entries.map((entry) => (
          <button
            key={entry.key}
            type="button"
            className="sidebar-rail-item"
            aria-label={entry.label}
            title={entry.label}
            disabled={entry.disabled}
            aria-current={entry.current ? "true" : undefined}
            onClick={() => onSelect(entry.machineId, entry.paneId)}
          >
            {entry.agent ? <AgentMark agent={entry.agent} size={16} /> : <Terminal aria-hidden="true" />}
            {entry.status !== null && (
              <span className="sidebar-rail-status" data-status={entry.status} aria-hidden="true">
                <StatusMark status={entry.status} indicators={settings.statusIndicators} />
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="sidebar-rail-footer">
        <button
          type="button"
          className="icon-button sidebar-rail-item"
          aria-label={t("Command palette")}
          title={t("Command palette")}
          onClick={onPalette}
        >
          <Search aria-hidden="true" />
        </button>
        <button
          type="button"
          className="icon-button sidebar-rail-item"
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

/**
 * The pane column's bottom line from 769px, as the Herdr app's status bar (herdr-app
 * defaults/mods/workspace-status, Apache-2.0, THIRD_PARTY_NOTICES.md): where the open pane is (PC,
 * workspace, folder) and its branch on the left; a watching device's View only, the jump to the next
 * session waiting for you and the connection on the right.
 */
import type { ReactNode } from "react";
import { CircleHelp, GitBranch, Monitor } from "lucide-react";
import type { LogoutWarning } from "../../../../packages/protocol/protocol.ts";

import "./StatusBar.css";

import { useT } from "../lib/i18n.ts";
import { DETACHED, usePaneBranch } from "../lib/paneBranch.ts";
import { logoutWarningText, MachineLogoutMark } from "./MachineLogoutMark.tsx";
import { cn } from "./ui/cn.ts";

export interface StatusBarProps {
  machineId: string;
  workspaceId: string;
  machine: string;
  logoutWarning?: LogoutWarning | undefined;
  place: string;
  path: string | null;
  session: string | null;
  pcLoad?: ReactNode;
  watching: boolean;
  waiting: number;
  onNextWaiting: (() => void) | null;
  connection: "live" | "reconnecting" | "failed" | "connected" | "lost";
  connectionWord: string;
}

export function StatusBar({ machineId, workspaceId, machine, logoutWarning, place, path, session, pcLoad, watching, waiting, onNextWaiting, connection, connectionWord }: StatusBarProps) {
  const t = useT();
  const branch = usePaneBranch(machineId, workspaceId);
  const lost = connection === "reconnecting" || connection === "failed" || connection === "lost";
  return (
    <footer className="status-bar flex items-center gap-[var(--space-3)] flex-none h-[var(--bar-control-h)] px-[var(--space-3)] bg-surface-chrome border-t [border-top-width:var(--hairline)] border-border-hairline text-text-dim text-meta tabular-nums whitespace-nowrap overflow-hidden [@media(max-width:768px)]:hidden">
      <span className="status-bar-item status-bar-place flex-[0_1_auto]" title={path ?? undefined}>
        <Monitor aria-hidden="true" />
        <span className="status-bar-text"><span className="machine-context-name">{machine}</span><MachineLogoutMark text={logoutWarningText(logoutWarning, t)} /> › {place}</span>
      </span>
      {branch !== null && <span className="status-bar-item">
        <GitBranch aria-hidden="true" />
        <span className="status-bar-text">{branch === DETACHED ? t("Detached HEAD") : branch}</span>
      </span>}
      {session !== null && <span className="status-bar-item status-bar-text">{session}</span>}
      {pcLoad}
      <span className="status-bar-end inline-flex items-center gap-[var(--space-3)] flex-none ml-auto">
        {watching && <span className="status-bar-item status-bar-watch text-text-strong">{t("View only")}</span>}
        {/* with no other session to open it stays a button (aria-disabled, not disabled), so the press that
            opened the last one does not drop the keyboard's focus */}
        {waiting > 0 && <button
          type="button"
          className="status-bar-item status-bar-waiting h-[var(--pointer-target)] min-h-[var(--pointer-target)] px-[var(--space-2)] border-0 rounded-pill bg-[color-mix(in_srgb,var(--status-blocked)_14%,transparent)] shadow-[var(--surface-highlight)] text-text-strong tabular-nums cursor-pointer transition-[background-color,color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none aria-disabled:cursor-default [&_svg]:text-status-blocked [&:not([aria-disabled='true'])]:hover:bg-[color-mix(in_srgb,var(--status-blocked)_24%,transparent)] [&:not([aria-disabled='true'])]:active:bg-[color-mix(in_srgb,var(--status-blocked)_30%,transparent)] forced-colors:border forced-colors:border-solid"
          aria-disabled={onNextWaiting === null || undefined}
          onClick={() => onNextWaiting?.()}
          title={t("Open the next session waiting for you")}
        >
          <CircleHelp aria-hidden="true" />
          <span className="status-bar-text">{t("{count} waiting for you", { count: waiting })}</span>
        </button>}
        <span className={cn("status-bar-item status-bar-conn", lost && "is-lost text-status-reconnecting")} data-state={connection}>
          <span className={cn("status-bar-dot w-[var(--dot-size-sm)] h-[var(--dot-size-sm)] rounded-pill", lost ? "bg-status-reconnecting" : "bg-status-done shadow-[0_0_6px_color-mix(in_srgb,var(--status-done)_55%,transparent)]")} aria-hidden="true" />
          {connectionWord}
        </span>
      </span>
    </footer>
  );
}

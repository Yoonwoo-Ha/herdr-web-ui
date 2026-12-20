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
import { badgeClasses } from "./ui/Badge.tsx";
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
    <footer className="status-bar flex items-center gap-[var(--space-3)] flex-none h-[var(--status-bar-h)] px-[var(--space-3)] bg-surface-chrome border-t [border-top-width:var(--hairline)] border-border-hairline text-text-dim text-meta tabular-nums whitespace-nowrap overflow-hidden [@media(max-width:768px)]:hidden">
      <span className="status-bar-item status-bar-place flex-[0_1_auto] text-text [&>svg]:text-text-dim" title={path ?? undefined}>
        <Monitor aria-hidden="true" />
        <span className="status-bar-text"><span className="machine-context-name text-text font-medium">{machine}</span><MachineLogoutMark text={logoutWarningText(logoutWarning, t)} /> › {place}</span>
      </span>
      {branch !== null && <span className="status-bar-item status-bar-branch font-mono text-text [&>svg]:text-text-dim">
        <GitBranch aria-hidden="true" />
        <span className="status-bar-text">{branch === DETACHED ? t("Detached HEAD") : branch}</span>
      </span>}
      {(session !== null || pcLoad != null) && (
        <span className="status-bar-telemetry inline-flex items-center gap-[var(--space-3)] flex-[0_1_auto] min-w-0 empty:hidden before:content-[''] before:h-3 before:w-px before:shrink-0 before:bg-border-hairline">
          {session !== null && <span className="status-bar-item status-bar-text">{session}</span>}
          {pcLoad}
        </span>
      )}
      <span className="status-bar-end inline-flex items-center gap-[var(--space-3)] flex-none ml-auto">
        {watching && <span className="status-bar-item status-bar-watch text-text-strong">{t("View only")}</span>}
        {/* with no other session to open it stays a button (aria-disabled, not disabled), so the press that
            opened the last one does not drop the keyboard's focus */}
        {waiting > 0 && <button
          type="button"
          className={badgeClasses(
            "status-bar-item status-bar-waiting h-[var(--pointer-target)] min-h-[var(--pointer-target)] text-text-strong transition-[background-color,color] duration-[var(--dur-fast)] ease-out motion-reduce:transition-none aria-disabled:cursor-default [&_svg]:text-status-blocked hover-fine:[&:not([aria-disabled='true'])]:hover:bg-[color-mix(in_srgb,var(--status-blocked)_24%,transparent)] hover-fine:[&:not([aria-disabled='true'])]:active:bg-[color-mix(in_srgb,var(--status-blocked)_30%,transparent)] forced-colors:border forced-colors:border-solid",
            { tone: "danger", radius: "pill" },
          )}
          aria-disabled={onNextWaiting === null || undefined}
          onClick={() => onNextWaiting?.()}
          title={t("Open the next session waiting for you")}
        >
          <CircleHelp aria-hidden="true" />
          <span className="status-bar-text">{t("{count} waiting for you", { count: waiting })}</span>
        </button>}
        <span className={cn("status-bar-item status-bar-conn", lost && "is-lost text-status-reconnecting")} data-state={connection}>
          <span className={cn("status-bar-dot w-[var(--dot-size-sm)] h-[var(--dot-size-sm)] rounded-pill", lost ? "bg-status-reconnecting" : "bg-status-done")} aria-hidden="true" />
          <span className="status-bar-text">{connectionWord}</span>
        </span>
      </span>
    </footer>
  );
}

import { useEffect, useState } from "react";
import { GitPullRequest, X } from "lucide-react";

import { useT } from "../lib/i18n.ts";
import type { WorkspacePrSelection } from "../lib/useSidebarPullRequests.ts";
import { PullRequestPanel } from "./PullRequestPanel.tsx";
import { aggregatePrimaryPr, prPresentation, prStateText } from "./WorkspacePrBadge.tsx";
import { cn } from "./ui/cn.ts";
import { UiDialog, UiDialogBody, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";

export interface WorkspacePullRequestsDialogProps {
  target: WorkspacePrSelection;
  machineName?: string | undefined;
  onClose: () => void;
}

/**
 * Focused PR dialog scoped exclusively to the clicked worktree:
 * - Shows a compact switcher of ONLY this worktree's PRs when multiple exist
 * - Displays the selected PR's live checks, review threads, Send to agent, and Merge controls
 *   without opening the full Files dialog or unrelated repository PRs.
 */
export function WorkspacePullRequestsDialog({ target, machineName, onClose }: WorkspacePullRequestsDialogProps) {
  const t = useT();
  const resolveInitial = (): number | undefined =>
    target.initialPrNumber ?? aggregatePrimaryPr(target.prs)?.number ?? target.prs[0]?.number;
  const [selectedNumber, setSelectedNumber] = useState<number | undefined>(resolveInitial);

  useEffect(() => {
    setSelectedNumber(target.initialPrNumber ?? aggregatePrimaryPr(target.prs)?.number ?? target.prs[0]?.number);
  }, [target.machineId, target.paneId, target.checkoutPath, target.initialPrNumber, target.prs]);

  const selectedPr = target.prs.find((item) => item.number === selectedNumber) ?? target.prs[0];
  const branch = selectedPr?.head_ref ?? target.branch;

  return (
    <UiDialog
      open
      onClose={onClose}
      className="workspace-pr-dialog w-[min(100%,var(--dialog-w))]"
    >
      <UiDialogHeader className="flex items-center gap-[var(--space-2)] border-b border-border px-[var(--space-5)] py-[var(--space-4)]">
        <GitPullRequest className="h-4 w-4 flex-none text-text-dim" aria-hidden="true" />
        <UiDialogTitle className="m-0 min-w-0 flex-1 truncate text-base font-semibold text-text-strong">
          {target.workspaceTitle}
        </UiDialogTitle>
        {branch && (
          <span
            className="hidden sm:inline-flex max-w-[200px] truncate rounded bg-elevated px-2 py-0.5 font-mono text-[11px] text-text-dim"
            title={branch}
            dir="ltr"
          >
            {branch}
          </span>
        )}
        <span className="flex-none rounded-full bg-elevated px-2 py-0.5 font-mono text-[11px] text-text-dim">
          {target.prs.length}
        </span>
        <button
          type="button"
          className="icon-button flex-none"
          aria-label={t("Close")}
          title={t("Close")}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      </UiDialogHeader>

      <UiDialogBody className="flex flex-col gap-3 min-h-[260px] max-h-[75dvh] overflow-hidden px-[var(--space-5)] py-[var(--space-4)]">
        {target.prs.length > 1 && (
          <div
            className="workspace-pr-switcher flex-none flex flex-col gap-1.5 max-h-40 overflow-y-auto pr-0.5"
            role="group"
            aria-label={t("Pull requests on this worktree")}
          >
            {target.prs.map((item) => {
              const p = prPresentation(item);
              const ItemIcon = p.Icon;
              const active = selectedNumber === item.number;
              return (
                <button
                  key={`${item.repo}#${item.number}`}
                  type="button"
                  aria-pressed={active}
                  className={cn(
                    "flex w-full flex-none items-center gap-2 rounded-md border px-2.5 py-1.5 text-left cursor-pointer focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(-1*var(--ring-offset))]",
                    active
                      ? "border-accent bg-accent-tint/40"
                      : "border-border bg-surface-raised hover:bg-hover",
                  )}
                  onClick={() => setSelectedNumber(item.number)}
                >
                  <ItemIcon className={cn("h-3.5 w-3.5 flex-none", p.iconClass)} aria-hidden />
                  <span className="flex-none font-mono text-xs text-text-dim">#{item.number}</span>
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-strong">
                    {item.title}
                  </span>
                  <span className={cn("flex-none rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium", p.badgeClass)}>
                    {prStateText(item, t)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <PullRequestPanel
            key={`${target.machineId}:${target.paneId}:${target.checkoutPath}:${selectedPr?.repo ?? ""}:${selectedNumber ?? ""}`}
            paneId={target.paneId}
            directory={target.checkoutPath}
            prNumber={selectedNumber}
            prRepo={selectedPr?.repo}
            machineName={machineName}
          />
        </div>
      </UiDialogBody>
    </UiDialog>
  );
}

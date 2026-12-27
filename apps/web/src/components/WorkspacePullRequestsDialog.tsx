import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ChevronRight, ExternalLink as ExternalLinkIcon, GitPullRequest, X } from "lucide-react";

import type { PullRequestOverviewItem } from "../../../../packages/protocol/pull-request.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { useT } from "../lib/i18n.ts";
import type { WorkspacePrSelection } from "../lib/useSidebarPullRequests.ts";
import { PullRequestPanel } from "./PullRequestPanel.tsx";
import { prPresentation, prStateText } from "./WorkspacePrBadge.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { UiDialog, UiDialogBody, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

export interface WorkspacePullRequestsDialogProps {
  target: WorkspacePrSelection;
  machineName?: string | undefined;
  onClose: () => void;
}

function prKey(item: Pick<PullRequestOverviewItem, "repo" | "number">): string {
  return `${item.repo.toLowerCase()}#${item.number}`;
}

function resolveInitialKey(target: WorkspacePrSelection): string | null {
  if (!target.initialPr) return null;
  const wanted = prKey(target.initialPr);
  const match = target.prs.find((item) => prKey(item) === wanted);
  return match ? prKey(match) : null;
}

/**
 * Focused PR dialog scoped exclusively to the clicked worktree:
 * - Opens on a compact list of ONLY this worktree's PRs (without dumping CI checks immediately)
 * - Clicking a PR drills into its live PullRequestPanel (CI checks, review threads, Send to agent, Merge)
 *   with a Back button to return to the worktree's PR list.
 */
export function WorkspacePullRequestsDialog({ target, machineName, onClose }: WorkspacePullRequestsDialogProps) {
  const t = useT();
  const [selectedKey, setSelectedKey] = useState<string | null>(() => resolveInitialKey(target));
  const rowRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const returnFocusKeyRef = useRef<string | null>(null);

  useEffect(() => {
    setSelectedKey(resolveInitialKey(target));
  }, [target]);

  useEffect(() => {
    if (selectedKey !== null || returnFocusKeyRef.current === null) return;
    const key = returnFocusKeyRef.current;
    returnFocusKeyRef.current = null;
    const frame = requestAnimationFrame(() => {
      rowRefs.current.get(key)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedKey]);

  const selectedPr = selectedKey === null
    ? null
    : target.prs.find((item) => prKey(item) === selectedKey) ?? null;
  const branch = selectedPr?.head_ref ?? target.branch ?? target.prs[0]?.head_ref;

  return (
    <UiDialog
      open
      onClose={onClose}
      className="workspace-pr-dialog w-[min(100%,var(--dialog-w))]"
    >
      <UiDialogHeader bordered className="flex items-center gap-[var(--space-2)] px-[var(--space-5)] py-[var(--space-4)]">
        {selectedPr ? (
          <button
            type="button"
            className="workspace-pr-back icon-button flex-none"
            aria-label={t("Back to pull requests")}
            title={t("Back to pull requests")}
            onClick={() => {
              returnFocusKeyRef.current = prKey(selectedPr);
              setSelectedKey(null);
            }}
          >
            <ArrowLeft aria-hidden="true" />
          </button>
        ) : (
          <GitPullRequest className="h-4 w-4 flex-none text-text-dim" aria-hidden="true" />
        )}
        <UiDialogTitle className="m-0 min-w-0 flex-1 truncate text-base font-semibold text-text-strong">
          {target.workspaceTitle}
        </UiDialogTitle>
        {selectedPr ? (
          <span className={badgeClasses("font-mono tabular-nums", { tone: "neutral", radius: "sm" })}>
            #{selectedPr.number}
          </span>
        ) : (
          <>
            {branch && (
              <span
                className={badgeClasses("hidden sm:inline-flex max-w-[200px] truncate font-mono", { tone: "neutral", radius: "sm" })}
                title={branch}
                dir="ltr"
              >
                {branch}
              </span>
            )}
            <span className={badgeClasses("font-mono tabular-nums", { tone: "neutral", radius: "pill" })}>
              {target.prs.length}
            </span>
          </>
        )}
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

      <UiDialogBody
        className={cn(
          "flex flex-col gap-3 max-h-[75dvh] px-[var(--space-5)] py-[var(--space-4)]",
          selectedPr === null ? "overflow-y-auto" : "min-h-[260px] overflow-hidden",
        )}
      >
        {selectedPr === null ? (
          <UiFrame>
            <UiFramePanel className="overflow-hidden">
              <ul
                className="workspace-pr-list m-0 flex flex-col divide-y divide-border-hairline p-0 list-none"
                aria-label={t("Pull requests on this worktree")}
              >
                {target.prs.map((item) => {
                  const key = prKey(item);
                  const p = prPresentation(item);
                  const ItemIcon = p.Icon;
                  const showChecksDetail = /\d/.test(item.checks_label);
                  return (
                    <li
                      key={key}
                      className="flex items-center transition-colors hover-fine:hover:bg-hover"
                    >
                      <button
                        ref={(node) => {
                          if (node) rowRefs.current.set(key, node);
                          else rowRefs.current.delete(key);
                        }}
                        type="button"
                        className="workspace-pr-row flex min-w-0 flex-1 items-start gap-2.5 border-0 bg-transparent px-3 py-2.5 text-left cursor-pointer focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(-1*var(--ring-offset))]"
                        onClick={() => setSelectedKey(key)}
                      >
                        <ItemIcon className={cn("mt-0.5 h-4 w-4 flex-none", p.iconClass)} aria-hidden />
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="line-clamp-2 text-sm font-medium leading-snug text-text-strong">
                            <span className="mr-1.5 font-mono text-meta text-text-dim tabular-nums">#{item.number}</span>
                            {item.title}
                          </span>
                          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-text-dim">
                            <span className={badgeClasses("font-medium", { tone: p.tone })}>
                              {prStateText(item, t)}
                            </span>
                            {showChecksDetail && (
                              <span className="font-mono text-meta tabular-nums">{item.checks_label}</span>
                            )}
                            <span className="min-w-0 truncate font-mono text-meta" dir="ltr">
                              {item.head_ref} → {item.base_ref}
                            </span>
                            {item.author && (
                              <span className="font-mono text-meta">@{item.author}</span>
                            )}
                          </span>
                        </span>
                        <ChevronRight className="mt-1 h-4 w-4 flex-none text-text-dim" aria-hidden="true" />
                      </button>
                      <ExternalLink
                        href={item.url}
                        kind="link"
                        className="icon-button mr-1.5 flex-none text-text-dim"
                        aria-label={t("Open #{number} on GitHub", { number: item.number })}
                        title={t("Open #{number} on GitHub", { number: item.number })}
                      >
                        <ExternalLinkIcon className="h-3.5 w-3.5" aria-hidden="true" />
                      </ExternalLink>
                    </li>
                  );
                })}
              </ul>
            </UiFramePanel>
          </UiFrame>
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <PullRequestPanel
              key={`${target.machineId}:${target.paneId}:${target.checkoutPath}:${selectedPr.repo}:${selectedPr.number}`}
              paneId={target.paneId}
              directory={target.checkoutPath}
              prNumber={selectedPr.number}
              prRepo={selectedPr.repo}
              machineName={machineName}
              embedded
            />
          </div>
        )}
      </UiDialogBody>
    </UiDialog>
  );
}

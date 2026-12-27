import { useEffect, useRef, useState, type ComponentType } from "react";
import { ExternalLink as ExternalLinkIcon, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react";
import type { PullRequestOverviewItem } from "../../../../packages/protocol/pull-request.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { useT } from "../lib/i18n.ts";
import { useMachineId } from "../lib/machineContext.tsx";
import { useShownCount } from "../lib/usageCounters.ts";
import { isPrNeedingAttention } from "../lib/useSidebarPullRequests.ts";
import { badgeClasses, type BadgeTone } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from "./ui/Popover.tsx";

const MAX_PREVIEW_ITEMS = 8;

export interface PrPresentation {
  Icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>;
  tone: BadgeTone;
  badgeClass: string;
  iconClass: string;
}

export function prPresentation(item: PullRequestOverviewItem): PrPresentation {
  if (item.state === "merged") {
    return {
      Icon: GitMerge,
      tone: "meta",
      badgeClass: badgeClasses("tabular-nums", { tone: "meta" }),
      iconClass: "text-[var(--syntax-meta)]",
    };
  }
  if (item.state === "closed") {
    return {
      Icon: GitPullRequestClosed,
      tone: "neutral",
      badgeClass: badgeClasses("tabular-nums", { tone: "neutral" }),
      iconClass: "text-text-dim",
    };
  }
  if (item.draft) {
    return {
      Icon: GitPullRequestDraft,
      tone: "neutral",
      badgeClass: badgeClasses("tabular-nums", { tone: "neutral" }),
      iconClass: "text-text-dim",
    };
  }
  if (isPrNeedingAttention(item)) {
    return {
      Icon: GitPullRequest,
      tone: "danger",
      badgeClass: badgeClasses("tabular-nums", { tone: "danger" }),
      iconClass: "text-status-blocked",
    };
  }
  if (item.checks_state === "pending") {
    return {
      Icon: GitPullRequest,
      tone: "warning",
      badgeClass: badgeClasses("tabular-nums", { tone: "warning" }),
      iconClass: "text-notice",
    };
  }
  return {
    Icon: GitPullRequest,
    tone: "success",
    badgeClass: badgeClasses("tabular-nums", { tone: "success" }),
    iconClass: "text-status-done",
  };
}

function prPriority(item: PullRequestOverviewItem): number {
  if (item.state === "closed") return 6;
  if (item.state === "merged") return 5;
  if (item.draft) return 4;
  if (item.checks_state === "fail") return 0;
  if (item.review_decision === "CHANGES_REQUESTED") return 1;
  if (item.checks_state === "pending") return 2;
  return 3;
}

export function aggregatePrimaryPr(prs: readonly PullRequestOverviewItem[]): PullRequestOverviewItem | undefined {
  let best = prs[0];
  if (!best) return undefined;
  let bestPriority = prPriority(best);
  for (let i = 1; i < prs.length; i += 1) {
    const candidate = prs[i]!;
    const priority = prPriority(candidate);
    if (priority < bestPriority) {
      best = candidate;
      bestPriority = priority;
    }
  }
  return best;
}

export function prStateText(item: PullRequestOverviewItem, t: ReturnType<typeof useT>): string {
  if (item.state === "merged") return t("merged");
  if (item.state === "closed") return t("closed");
  if (item.draft) return t("draft");
  if (item.checks_state === "fail") return t("checks failing");
  if (item.review_decision === "CHANGES_REQUESTED") return t("changes requested");
  if (item.checks_state === "pending") return t("checks pending");
  if (item.checks_state === "pass") return t("checks passing");
  return t("open");
}

export interface WorkspacePrBadgeProps {
  prs: readonly PullRequestOverviewItem[];
  onOpenPanel: (pr?: { repo: string; number: number }) => void;
}

/**
 * Compact per-worktree PR badge with hover mini-card preview (matching t3code's badge + hover list):
 * - Single PR: icon + `#number`
 * - Multiple PRs: aggregate icon + `+N`
 * - Hovering opens an interactive mini-list of up to 8 PRs (titles, statuses, direct GitHub links)
 * - Clicking the badge opens this worktree's focused PR list dialog.
 */
export function WorkspacePrBadge({ prs, onOpenPanel }: WorkspacePrBadgeProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const focusPreviewOnOpenRef = useRef(false);

  useEffect(() => {
    if (!open || !focusPreviewOnOpenRef.current) return;
    focusPreviewOnOpenRef.current = false;
    const frame = requestAnimationFrame(() => {
      popupRef.current?.querySelector<HTMLElement>("a[href], button")?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const primary = aggregatePrimaryPr(prs);
  useShownCount("pr_badge", primary !== null, useMachineId());
  if (!primary) return null;

  const presentation = prPresentation(primary);
  const { Icon } = presentation;
  const multiple = prs.length > 1;
  const state = prStateText(primary, t);
  const label = multiple
    ? t("{count} pull requests on this worktree ({state})", { count: prs.length, state })
    : t("PR #{number} ({state}): {title}", { number: primary.number, state, title: primary.title });
  const visiblePrs = prs.slice(0, MAX_PREVIEW_ITEMS);
  const hiddenCount = Math.max(0, prs.length - visiblePrs.length);

  return (
    <UiPopover
      open={open}
      onOpenChange={(next, details) => {
        if (details.reason === "trigger-press") return;
        if (!next && details.reason === "escape-key") {
          details.event.stopPropagation();
          requestAnimationFrame(() => triggerRef.current?.focus());
        }
        setOpen(next);
      }}
    >
      <UiPopoverTrigger
        ref={triggerRef}
        openOnHover
        delay={160}
        closeDelay={180}
        className={badgeClasses(
          "workspace-pr-badge ml-[var(--space-1)] mr-[var(--space-1)] font-mono font-semibold tabular-nums transition-opacity duration-[var(--dur-fast)] hover-fine:hover:opacity-85",
          { tone: presentation.tone, radius: "sm", interactive: true },
        )}
        aria-label={label}
        aria-keyshortcuts="ArrowDown"
        onPointerDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            if (open) {
              popupRef.current?.querySelector<HTMLElement>("a[href], button")?.focus();
            } else {
              focusPreviewOnOpenRef.current = true;
              setOpen(true);
            }
          }
        }}
        onClick={(event) => {
          event.stopPropagation();
          setOpen(false);
          onOpenPanel();
        }}
      >
        <Icon className="h-3 w-3 flex-none" aria-hidden />
        <span className="tabular-nums">{multiple ? `+${prs.length}` : `#${primary.number}`}</span>
      </UiPopoverTrigger>

      <UiPopoverContent
        ref={popupRef}
        role="region"
        aria-label={label}
        side="right"
        align="start"
        sideOffset={8}
        constrainHeight
        className="w-[320px] max-w-[calc(100vw-2rem)] rounded-lg border border-border-hairline-active bg-surface-overlay p-2 text-left shadow-menu"
        onClick={(event) => event.stopPropagation()}
      >
        <ul className="m-0 flex flex-col gap-1 p-0 list-none">
          {visiblePrs.map((item) => {
            const p = prPresentation(item);
            const ItemIcon = p.Icon;
            return (
              <li key={`${item.repo}#${item.number}`} className="group/prlink flex items-start gap-1 rounded-md transition-colors hover-fine:hover:bg-hover">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-start gap-2 rounded-md border-0 bg-transparent px-2 py-1.5 text-left text-inherit cursor-pointer focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(-1*var(--ring-offset))]"
                  onClick={(event) => {
                    event.stopPropagation();
                    setOpen(false);
                    onOpenPanel({ repo: item.repo, number: item.number });
                  }}
                >
                  <ItemIcon className={cn("mt-0.5 h-3.5 w-3.5 flex-none", p.iconClass)} aria-hidden />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="line-clamp-2 text-xs font-medium leading-snug text-text-strong">
                      <span className="mr-1 font-mono text-text-dim tabular-nums">#{item.number}</span>
                      {item.title}
                    </span>
                    <span className="truncate font-mono text-meta text-text-dim tabular-nums">
                      {item.checks_label}
                      {item.author ? ` · @${item.author}` : ""}
                    </span>
                  </span>
                </button>
                <ExternalLink
                  href={item.url}
                  kind="link"
                  className="mt-1 mr-1 inline-flex h-6 w-6 flex-none items-center justify-center rounded text-text-dim opacity-60 transition-opacity hover-fine:hover:bg-elevated hover-fine:hover:text-text-strong group-hover/prlink:opacity-100 focus-visible:opacity-100 focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(-1*var(--ring-offset))]"
                  aria-label={t("Open #{number} on GitHub", { number: item.number })}
                  title={t("Open #{number} on GitHub", { number: item.number })}
                >
                  <ExternalLinkIcon className="h-3 w-3" aria-hidden="true" />
                </ExternalLink>
              </li>
            );
          })}
        </ul>
        {hiddenCount > 0 && (
          <p className="m-0 px-2 pt-1 text-meta text-text-dim tabular-nums">
            {t("+{count} more", { count: hiddenCount })}
          </p>
        )}
        <div className="mt-1.5 border-t border-border-hairline pt-1.5">
          <button
            type="button"
            className="flex w-full items-center justify-between rounded-md border-0 bg-transparent px-2 py-1 text-xs font-medium text-accent cursor-pointer transition-colors hover-fine:hover:bg-hover focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(-1*var(--ring-offset))]"
            onClick={(event) => {
              event.stopPropagation();
              setOpen(false);
              onOpenPanel();
            }}
          >
            <span>{t("Open PR panel")}</span>
            <span aria-hidden="true">→</span>
          </button>
        </div>
      </UiPopoverContent>
    </UiPopover>
  );
}

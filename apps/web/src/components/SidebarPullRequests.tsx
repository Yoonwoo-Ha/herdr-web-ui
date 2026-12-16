import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { PullRequestOverviewItem, PullRequestsOverviewResponse } from "../../../../packages/protocol/pull-request.ts";
import { useT } from "../lib/i18n.ts";
import { isPrNeedingAttention } from "../lib/useSidebarPullRequests.ts";
import { cn } from "./ui/cn.ts";

const FOLD_KEY = "ovis:sidebar-prs-folded";
const MAX_INLINE_ITEMS = 5;

function readFolded(): boolean {
  try {
    const stored = localStorage.getItem(FOLD_KEY);
    return stored === null ? true : stored === "1";
  } catch {
    return true;
  }
}

function dotTone(item: PullRequestOverviewItem): string {
  if (isPrNeedingAttention(item)) return "bg-status-blocked";
  if (item.checks_state === "pending") return "bg-status-working";
  if (item.checks_state === "pass") return "bg-status-done";
  return "bg-status-idle";
}

export interface SidebarPullRequestsProps {
  data: PullRequestsOverviewResponse | null;
  machineId: string;
  onOpenOverview: () => void;
  onSelectPane: (machineId: string, paneId: string) => void;
  onOpenGitUrl: (url: string) => void;
  closeDrawer?: (() => void) | undefined;
}

export function SidebarPullRequests({
  data,
  machineId,
  onOpenOverview,
  onSelectPane,
  onOpenGitUrl,
  closeDrawer,
}: SidebarPullRequestsProps) {
  const t = useT();
  const [folded, setFolded] = useState(readFolded);

  const items = data?.items ?? [];
  const attentionCount = useMemo(
    () => items.filter((item) => isPrNeedingAttention(item)).length,
    [items],
  );

  if (!data || (data.repos_checked === 0 && !data.cli_warning)) return null;
  if (items.length === 0 && !data.cli_warning) return null;

  const toggle = () => {
    const next = !folded;
    setFolded(next);
    try { localStorage.setItem(FOLD_KEY, next ? "1" : "0"); } catch {}
  };

  // Prioritize items needing attention, then items with an open worktree, then remaining open PRs.
  const preview = [...items]
    .sort((a, b) => {
      const aAtt = isPrNeedingAttention(a) ? 0 : 1;
      const bAtt = isPrNeedingAttention(b) ? 0 : 1;
      if (aAtt !== bAtt) return aAtt - bAtt;
      const aOpen = a.pane_id ? 0 : 1;
      const bOpen = b.pane_id ? 0 : 1;
      if (aOpen !== bOpen) return aOpen - bOpen;
      return 0;
    })
    .slice(0, MAX_INLINE_ITEMS);

  return (
    <section className="sidebar-prs mt-[var(--space-2)] border-t [border-top-width:var(--hairline)] border-[var(--divider)] px-[var(--side-gutter)] pt-[var(--space-1)]" aria-label={t("Pull requests")}>
      <div className="flex items-center justify-between gap-1 min-h-[var(--side-row)]">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm border-0 bg-transparent px-1 py-1 text-left text-xs font-semibold text-text-dim cursor-pointer hover:bg-[var(--side-hover)] hover:text-text focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(-1*var(--ring-offset))]"
          aria-expanded={!folded}
          onClick={toggle}
        >
          {folded ? <ChevronRight className="h-3.5 w-3.5 flex-none" aria-hidden="true" /> : <ChevronDown className="h-3.5 w-3.5 flex-none" aria-hidden="true" />}
          <span className="truncate">{t("Pull requests")}</span>
          {attentionCount > 0 && (
            <span className="flex-none rounded-full bg-status-blocked-tint px-1.5 py-[1px] font-mono text-[10px] font-semibold leading-tight text-status-blocked">
              {t("{count} failing", { count: attentionCount })}
            </span>
          )}
        </button>
        <button
          type="button"
          className="flex-none rounded-sm border-0 bg-transparent px-1.5 py-1 text-[11px] font-medium text-accent cursor-pointer hover:bg-[var(--side-hover)] focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(-1*var(--ring-offset))]"
          onClick={() => { closeDrawer?.(); onOpenOverview(); }}
        >
          {items.length > 0 ? t("All {count}", { count: items.length }) : t("View")}
        </button>
      </div>

      {!folded && (
        <ul className="m-0 mt-0.5 flex max-h-[248px] flex-col gap-0.5 overflow-y-auto overscroll-contain p-0 pb-1 list-none">
          {data.cli_warning ? (
            <li className="px-2 py-1.5 text-xs text-text-dim">
              <button
                type="button"
                className="w-full rounded-md border border-border bg-elevated px-2 py-1.5 text-left text-xs text-text-dim cursor-pointer hover:border-border-strong hover:text-text"
                onClick={() => { closeDrawer?.(); onOpenOverview(); }}
              >
                {data.cli_warning.message}
              </button>
            </li>
          ) : (
            preview.map((item) => (
              <li key={`${item.repo}#${item.number}`}>
                <button
                  type="button"
                  className={cn(
                    "flex w-full min-w-0 items-center gap-2 rounded-md border-0 px-2 py-1.5 text-left cursor-pointer transition-colors hover:bg-[var(--side-hover)] focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(-1*var(--ring-offset))]",
                    item.pane_id ? "bg-elevated/70" : "bg-transparent",
                  )}
                  title={`#${item.number} · ${item.title} · ${item.checks_label}`}
                  onClick={() => {
                    closeDrawer?.();
                    if (item.pane_id) onSelectPane(machineId, item.pane_id);
                    else onOpenGitUrl(item.url);
                  }}
                >
                  <span className={cn("h-1.5 w-1.5 flex-none rounded-full", dotTone(item))} aria-hidden="true" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-xs font-medium text-text-strong leading-tight">{item.title}</span>
                    <span className="truncate font-mono text-[10.5px] text-text-dim leading-tight">
                      {item.repo_name} #{item.number} · {item.checks_label}
                    </span>
                  </span>
                  {item.pane_id && (
                    <span className="flex-none rounded bg-accent-tint px-1.5 py-[1px] text-[10px] font-semibold text-accent">
                      {t("Open|pr worktree")}
                    </span>
                  )}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </section>
  );
}

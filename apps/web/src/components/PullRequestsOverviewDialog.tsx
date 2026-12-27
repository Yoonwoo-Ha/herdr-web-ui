import { useCallback, useEffect, useState } from "react";
import { ExternalLink as ExternalLinkIcon, GitPullRequest, RefreshCw, X } from "lucide-react";

import type { PullRequestOverviewItem, PullRequestsOverviewResponse } from "../../../../packages/protocol/pull-request.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { useT } from "../lib/i18n.ts";
import { userErrorMessage, type UserError } from "../lib/userError.ts";
import { prPresentation, prStateText } from "./WorkspacePrBadge.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { UiDialog, UiDialogBody, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

export interface PullRequestsOverviewDialogProps {
  open: boolean;
  machineName?: string;
  onClose: () => void;
  onSelectPane: (paneId: string) => void;
  onOpenGitUrl: (url: string) => void;
  onOpenNewWorkspace: () => void;
}

function needsAttention(item: PullRequestOverviewItem): boolean {
  return item.checks_state === "fail" || item.review_decision === "CHANGES_REQUESTED";
}

export function PullRequestsOverviewDialog({
  open,
  machineName,
  onClose,
  onSelectPane,
  onOpenGitUrl,
  onOpenNewWorkspace,
}: PullRequestsOverviewDialogProps) {
  const t = useT();
  const machineId = useMachineId();
  const { fetchPullRequestsOverview } = useMachineApi();
  const [data, setData] = useState<PullRequestsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<UserError | null>(null);

  const load = useCallback((refresh: boolean) => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void fetchPullRequestsOverview(refresh, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setData(res);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        setError(userErrorMessage(reason));
        setLoading(false);
      });
    return () => controller.abort();
  }, [fetchPullRequestsOverview]);

  useEffect(() => {
    if (!open) return;
    return load(false);
  }, [open, machineId, load]);

  if (!open) {
    return (
      <UiDialog open={false} onClose={onClose}>
        {null}
      </UiDialog>
    );
  }

  const title = machineName ? `${t("Pull requests")} · ${machineName}` : t("Pull requests");
  const items = (data?.items ?? []).filter((item) => item.state !== "merged" && item.state !== "closed");
  const groups = [
    { key: "attention", label: t("Needs attention"), list: items.filter((item) => needsAttention(item)) },
    { key: "ready", label: t("Ready"), list: items.filter((item) => !needsAttention(item) && !item.draft && item.checks_state !== "pending") },
    { key: "pending", label: t("Checks running"), list: items.filter((item) => !needsAttention(item) && item.checks_state === "pending") },
    { key: "draft", label: t("Draft"), list: items.filter((item) => !needsAttention(item) && item.draft && item.checks_state !== "pending") },
  ].filter((g) => g.list.length > 0);

  return (
    <UiDialog
      open={open}
      onClose={onClose}
      className="w-[min(100%,var(--dialog-w-form))] max-[640px]:w-full"
      aria-labelledby="pr-overview-title"
    >
      <UiDialogHeader>
        <UiDialogTitle id="pr-overview-title" className="flex items-center gap-2">
          <GitPullRequest className="h-4 w-4 flex-none text-text-dim" aria-hidden="true" />
          <span>{title}</span>
        </UiDialogTitle>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="icon-button"
            aria-label={t("Refresh pull requests")}
            title={t("Refresh")}
            disabled={loading}
            onClick={() => { load(true); }}
          >
            <span
              className={cn(
                "inline-flex items-center justify-center",
                loading && "animate-[boot-spin_var(--dur-spin)_steps(8)_infinite] motion-reduce:animate-none",
              )}
              aria-hidden="true"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
            </span>
          </button>
          <button type="button" className="icon-button" aria-label={t("Close dialog")} onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </div>
      </UiDialogHeader>

      <UiDialogBody className="flex flex-col gap-3 pb-4">
        {loading && data === null && (
          <p className="py-6 text-center text-sm text-text-dim" role="status">
            {t("Reading open pull requests via this PC's gh…")}
          </p>
        )}

        {error && (
          <div className="rounded-lg border border-[color-mix(in_srgb,var(--status-blocked)_28%,transparent)] bg-danger-tint p-3 text-sm text-text-strong" role="alert">
            <p className="m-0 font-medium">{error.message}</p>
            {error.detail && <p className="mt-1 mb-0 font-mono text-meta text-text-dim">{error.detail}</p>}
          </div>
        )}

        {data?.cli_warning && (
          <div className="flex flex-col gap-3 rounded-lg border border-border-hairline bg-accent-tint p-3.5 text-sm text-text-strong" role="status">
            <p className="m-0 leading-relaxed">{data.cli_warning.message}</p>
            <p className="m-0 text-meta text-text-dim">
              {t("Ovis stores no GitHub tokens. Cloning a repository with git still works in New workspace.")}
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => { onClose(); onOpenNewWorkspace(); }}
              >
                {t("Open New workspace")}
              </button>
            </div>
          </div>
        )}

        {!loading && !error && !data?.cli_warning && data !== null && items.length === 0 && (
          <div className="flex flex-col items-center gap-2 py-6 text-center text-sm text-text-dim">
            <p className="m-0 text-text-strong">
              {data.repos_checked === 0
                ? t("No open GitHub repositories on this PC yet.")
                : t("No open pull requests in your open repositories.")}
            </p>
            <button
              type="button"
              className="btn mt-1"
              onClick={() => { onClose(); onOpenNewWorkspace(); }}
            >
              {t("Clone or start from URL")}
            </button>
          </div>
        )}

        {groups.map((group) => (
          <section key={group.key} className="flex flex-col">
            <UiFrame>
              <div className="flex items-center justify-between px-[var(--space-2)] py-[var(--space-1)] text-meta font-semibold text-text-dim">
                <span>{group.label}</span>
                <span className="font-mono font-normal tabular-nums">{group.list.length}</span>
              </div>
              <UiFramePanel className="overflow-hidden">
                <ul className="m-0 flex flex-col divide-y divide-border-hairline p-0 list-none">
                  {group.list.map((item) => {
                    const p = prPresentation(item);
                    const ItemIcon = p.Icon;
                    const showChecksDetail = /\d/.test(item.checks_label);
                    return (
                      <li
                        key={`${item.repo}#${item.number}`}
                        className="flex items-center justify-between gap-2 px-3 py-2.5 transition-colors hover-fine:hover:bg-hover"
                      >
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-start gap-2 border-0 bg-transparent p-0 text-left text-inherit cursor-pointer focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]"
                          onClick={() => {
                            onClose();
                            if (item.pane_id) onSelectPane(item.pane_id);
                            else onOpenGitUrl(item.url);
                          }}
                        >
                          <ItemIcon className={cn("mt-0.5 h-4 w-4 flex-none", p.iconClass)} aria-hidden />
                          <span className="flex min-w-0 flex-1 flex-col gap-1">
                            <span className="truncate text-sm font-medium text-text-strong">{item.title}</span>
                            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-text-dim">
                              <span className={badgeClasses("font-medium", { tone: p.tone })}>
                                {prStateText(item, t)}
                              </span>
                              <span className="font-mono tabular-nums">{item.repo_name} #{item.number}</span>
                              {showChecksDetail && <span className="font-mono tabular-nums">{item.checks_label}</span>}
                              {item.author && <span className="font-mono">@{item.author}</span>}
                              <span className="ml-auto font-medium text-accent">
                                {item.pane_id ? t("Open worktree →") : t("Start in worktree →")}
                              </span>
                            </span>
                          </span>
                        </button>
                        <ExternalLink
                          href={item.url}
                          kind="link"
                          className="icon-button flex-none text-text-dim"
                          aria-label={t("Open PR #{number} in browser", { number: item.number })}
                          title={t("Open in browser")}
                        >
                          <ExternalLinkIcon className="h-3.5 w-3.5" aria-hidden="true" />
                        </ExternalLink>
                      </li>
                    );
                  })}
                </ul>
              </UiFramePanel>
            </UiFrame>
          </section>
        ))}
      </UiDialogBody>
    </UiDialog>
  );
}

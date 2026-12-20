import { useCallback, useEffect, useState } from "react";
import { ExternalLink as ExternalLinkIcon, GitPullRequest, RefreshCw, X } from "lucide-react";

import type { PullRequestOverviewItem, PullRequestsOverviewResponse } from "../../../../packages/protocol/pull-request.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { useT } from "../lib/i18n.ts";
import { userErrorMessage, type UserError } from "../lib/userError.ts";
import { cn } from "./ui/cn.ts";
import { UiDialog, UiDialogBody, UiDialogHeader, UiDialogTitle } from "./ui/Dialog.tsx";

export interface PullRequestsOverviewDialogProps {
  open: boolean;
  machineName?: string;
  onClose: () => void;
  onSelectPane: (paneId: string) => void;
  onOpenGitUrl: (url: string) => void;
  onOpenNewWorkspace: () => void;
}

function dotTone(item: PullRequestOverviewItem): string {
  if (item.checks_state === "fail" || item.review_decision === "CHANGES_REQUESTED") return "bg-status-blocked";
  if (item.checks_state === "pending") return "bg-status-working";
  if (item.checks_state === "pass") return "bg-status-done";
  return "bg-status-idle";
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
      className="w-[min(100%,520px)] max-[640px]:w-full"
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
            <span className={cn("inline-flex", loading && "animate-spin")} aria-hidden="true">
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
          <div className="rounded-lg border border-status-blocked/40 bg-status-blocked-tint p-3 text-sm text-text-strong" role="alert">
            <p className="m-0 font-medium">{error.message}</p>
            {error.detail && <p className="mt-1 mb-0 font-mono text-xs text-text-dim">{error.detail}</p>}
          </div>
        )}

        {data?.cli_warning && (
          <div className="flex flex-col gap-3 rounded-lg border border-accent/35 bg-accent-tint p-3.5 text-sm text-text-strong" role="status">
            <p className="m-0 leading-relaxed">{data.cli_warning.message}</p>
            <p className="m-0 text-xs text-text-dim">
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
          <section key={group.key} className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between px-1 text-xs font-semibold text-text-dim">
              <span>{group.label}</span>
              <span className="font-mono">{group.list.length}</span>
            </div>
            {group.list.map((item) => (
              <div
                key={`${item.repo}#${item.number}`}
                className="flex items-start justify-between gap-2 rounded-lg border border-border bg-elevated p-2.5 transition-colors hover:border-border-strong hover:bg-hover"
              >
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col gap-1 border-0 bg-transparent p-0 text-left text-inherit cursor-pointer focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]"
                  onClick={() => {
                    onClose();
                    if (item.pane_id) onSelectPane(item.pane_id);
                    else onOpenGitUrl(item.url);
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className={cn("h-2 w-2 flex-none rounded-full", dotTone(item))} aria-hidden="true" />
                    <span className="truncate text-sm font-medium text-text-strong">{item.title}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pl-4 text-xs text-text-dim">
                    <span className="font-mono">{item.repo_name} #{item.number}</span>
                    <span>·</span>
                    <span>{item.checks_label}</span>
                    {item.author && <><span>·</span><span>@{item.author}</span></>}
                    <span className="ml-auto font-medium text-accent">
                      {item.pane_id ? t("Open worktree →") : t("Start in worktree →")}
                    </span>
                  </div>
                </button>
                <ExternalLink
                  href={item.url}
                  kind="link"
                  className="icon-button flex-none"
                  aria-label={t("Open PR #{number} in browser", { number: item.number })}
                  title={t("Open in browser")}
                >
                  <ExternalLinkIcon className="h-3.5 w-3.5" aria-hidden="true" />
                </ExternalLink>
              </div>
            ))}
          </section>
        ))}
      </UiDialogBody>
    </UiDialog>
  );
}

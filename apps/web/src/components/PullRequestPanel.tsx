import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { CircleCheck, CircleDot, CircleMinus, CircleX, ExternalLink as ExternalLinkIcon, GitBranch, GitMerge, MessageSquare, RefreshCw } from "lucide-react";

import { ConfirmDialog } from "./ConfirmDialog.tsx";
import { Skeleton } from "./Skeleton.tsx";
import { badgeClasses, type BadgeTone } from "./ui/Badge.tsx";
import { Button } from "./ui/Button.tsx";
import { cn } from "./ui/cn.ts";
import { UiFrame, UiFramePanel } from "./ui/Frame.tsx";

import { LOCAL_MACHINE, paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { PullRequestCheck, PullRequestCheckState, PullRequestThread, PullRequestView } from "../../../../packages/protocol/pull-request.ts";
import { blockIntoComposer } from "../lib/chatQuote.ts";
import { useLocale, useT } from "../lib/i18n.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { skeletonRows } from "../lib/skeleton.ts";
import { checkDraft, mergeBlockedWord, mergeLabel, pullRequestErrorMessage, threadDraft } from "../lib/pullRequest.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";

export interface PullRequestPanelProps {
  paneId: string;
  directory: string;
  prNumber?: number | undefined;
  prRepo?: string | undefined;
  machineName?: string | undefined;
  embedded?: boolean | undefined;
}

type Load = { status: "pending" } | { status: "failed"; error: unknown } | { status: "ready"; view: PullRequestView };
const PENDING: Load = { status: "pending" };

type Sent = "sending" | "added" | "added_without_log" | "too_long";

const STATE_ICON: Record<PullRequestCheckState, typeof CircleCheck> = { pass: CircleCheck, fail: CircleX, pending: CircleDot, skipped: CircleMinus, neutral: CircleMinus };

/**
 * The pull request of the pane's branch, as the PC running it reads it through its own gh sign-in
 * (the layout follows GitHub's mobile app: the title and state, then checks, then conversations):
 * read when the tab opens and on Refresh, never polled. Send to agent puts a failing check's log, or
 * a review comment, into the pane's draft and sends nothing. Merge asks first, and merges only the
 * head that was shown, with the repository's default method.
 */
export function PullRequestPanel({ paneId, directory, prNumber, prRepo, machineName, embedded = false }: PullRequestPanelProps) {
  const t = useT();
  const locale = useLocale();
  const machineId = useMachineId();
  const { fetchPullRequest, fetchPullRequestLog, mergePullRequest } = useMachineApi();
  const target = useMemo(() => ({ paneId, directory, ...(prNumber === undefined ? {} : { prNumber }), ...(prRepo ? { prRepo } : {}) }), [paneId, directory, prNumber, prRepo]);
  const [load, setLoad] = useState<Load>(PENDING);
  const [sent, setSent] = useState<ReadonlyMap<string, Sent>>(() => new Map());
  const [confirming, setConfirming] = useState(false);
  const request = useRef(0);
  const checksId = useId();
  const threadsId = useId();

  const read = useCallback(() => {
    const id = ++request.current;
    setLoad(PENDING);
    setSent(new Map());
    fetchPullRequest(target).then(
      (view) => { if (id === request.current) setLoad({ status: "ready", view }); },
      (error: unknown) => { if (id === request.current) setLoad({ status: "failed", error }); },
    );
  }, [fetchPullRequest, target]);
  useEffect(() => { read(); return () => { request.current += 1; }; }, [read]);

  const paneKey = paneStorageId(machineId, paneId);
  const mark = (key: string, value: Sent): void => setSent((current) => new Map(current).set(key, value));
  const sendCheck = async (view: PullRequestView, check: PullRequestCheck, key: string): Promise<void> => {
    mark(key, "sending");
    let log = null;
    if (check.job_id !== null) log = await fetchPullRequestLog(target, check.job_id, new URL(view.url).host).catch(() => null);
    const added = blockIntoComposer(paneKey, checkDraft(view, check, log));
    mark(key, !added ? "too_long" : check.job_id !== null && log === null ? "added_without_log" : "added");
  };
  const sendThread = (view: PullRequestView, thread: PullRequestThread, key: string): void => {
    mark(key, blockIntoComposer(paneKey, threadDraft(view, thread)) ? "added" : "too_long");
  };

  const sentNote = (key: string) => {
    const state = sent.get(key);
    if (state === undefined || state === "sending") return null;
    const text = state === "too_long" ? t("Too long for the message box; shorten the draft first.")
      : state === "added_without_log" ? t("Added to the message box without its log, which could not be read.")
      : t("Added to the message box. Review it, then press Send.");
    return (
      <p
        className={cn(
          "pull-request-sent m-0 mb-1 ml-[calc(1rem+var(--space-2))] text-xs",
          state === "too_long" ? "text-status-blocked" : "text-text-dim",
        )}
        role="status"
        data-state={state}
      >
        {text}
      </p>
    );
  };
  const sendButton = (key: string, run: () => void) => (
    <Button className="pull-request-send flex-none [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" disabled={sent.get(key) === "sending"} onClick={run}>{t("Send to agent")}</Button>
  );

  const view = load.status === "ready" ? load.view : null;
  const failing = view?.checks.filter((check) => check.state === "fail").length ?? 0;
  const pending = view?.checks.filter((check) => check.state === "pending").length ?? 0;
  const passed = view?.checks.filter((check) => check.state === "pass").length ?? 0;
  const blocked = view === null ? null : mergeBlockedWord(t, view);
  const stateWord = view === null ? "" : view.state === "merged" ? t("Merged") : view.state === "closed" ? t("Closed without merging") : view.draft ? t("Draft") : t("Ready for review");
  const pcName = machineName ?? (machineId !== LOCAL_MACHINE ? machineId : null);
  const pcPrefix = pcName !== null ? `${pcName} · ` : "";
  const fallbackHeading = load.status === "pending"
    ? `${pcPrefix}${t("Loading…")}`
    : `${pcPrefix}${directory || t("Pull request")}`;

  const badgeState = view === null ? null : view.draft && view.state === "open" ? "draft" : view.state;
  const badgeTone: BadgeTone =
    badgeState === "merged"
      ? "meta"
      : badgeState === "draft" || badgeState === "closed"
        ? "neutral"
        : "success";
  const noteClass = "pull-request-note m-0 px-3 py-2.5 text-text-dim text-sm [@media(pointer:coarse)]:text-reading";

  return (
    <div
      className={cn(
        "pull-request flex flex-col gap-3",
        !embedded && "rounded-lg border [border-width:var(--hairline)] border-border-hairline bg-surface-frame-panel p-3 overflow-hidden",
      )}
      role="group"
      aria-label={t("Pull request")}
      aria-busy={load.status === "pending"}
    >
      <div
        className={cn(
          "pull-request-bar flex items-center justify-between gap-2 [&>.pull-request-heading]:min-w-0 [&>.pull-request-heading]:truncate [&>.pull-request-heading]:font-semibold [&>.pull-request-heading]:text-md",
          !embedded && "pb-2 border-b border-border-hairline",
        )}
      >
        {view === null
          ? <span className="pull-request-heading" title={directory || undefined}><span dir="ltr">{fallbackHeading}</span></span>
          : <ExternalLink kind="link" className="pull-request-heading pull-request-title flex items-center gap-1.5 text-text-strong no-underline hover-fine:hover:text-accent [&_svg]:flex-none [&_svg]:w-[0.9em] [&_svg]:h-[0.9em] [&_svg]:text-text-dim" href={view.url} title={view.title}>
            {!embedded && <span className="pull-request-number flex-none font-mono text-text-dim tabular-nums">#{view.number}</span>}
            <span className="truncate">{view.title}</span>
            <ExternalLinkIcon aria-hidden="true" />
          </ExternalLink>}
        <Button variant="icon" className="flex-none [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" aria-label={t("Refresh pull request")} title={t("Refresh pull request")} disabled={load.status === "pending"} onClick={read}>
          <RefreshCw aria-hidden="true" />
        </Button>
      </div>
      {load.status === "pending" && <div className="pull-request-loading flex flex-col gap-2 py-1" role="status">
        <span className="visually-hidden">{t("Loading…")}</span>
        {skeletonRows(4).map((width, index) => <Skeleton key={index} width={width} />)}
      </div>}
      {load.status === "failed" && <p className="pull-request-note pull-request-error m-0 rounded-md border border-[color-mix(in_srgb,var(--status-blocked)_28%,transparent)] bg-danger-tint px-3 py-2 text-status-blocked text-sm [@media(pointer:coarse)]:text-reading" role="alert">{pullRequestErrorMessage(t, load.error, pcName ?? undefined)}</p>}
      {view !== null && <>
        <p className="pull-request-branches m-0 flex flex-wrap items-center gap-2 text-text-dim text-meta">
          <span
            className={badgeClasses("pull-request-state font-semibold", { tone: badgeTone })}
            data-state={badgeState ?? undefined}
          >
            {stateWord}
          </span>
          <span className="pull-request-refs inline-flex items-center gap-1 min-w-0 truncate font-mono text-meta [&_svg]:flex-none [&_svg]:w-[1em] [&_svg]:h-[1em]" dir="ltr"><GitBranch aria-hidden="true" />{view.head_ref} → {view.base_ref}</span>
        </p>
        <section className="pull-request-section" aria-labelledby={checksId}>
          <UiFrame>
            <h3 className="pull-request-section-title m-0 flex items-baseline justify-between gap-2 px-[var(--space-2)] py-[var(--space-1)] text-meta font-semibold text-text-dim" id={checksId}>
              <span>{t("Checks")}</span>
              {view.checks.length > 0 && <span className="pull-request-count text-text-dim font-normal text-meta tabular-nums">{t("{failing} failing, {pending} pending, {passed} passed", { failing: failing.toLocaleString(locale), pending: pending.toLocaleString(locale), passed: passed.toLocaleString(locale) })}</span>}
            </h3>
            <UiFramePanel className="overflow-hidden">
              {view.checks.length === 0
                ? <p className={noteClass}>{t("No checks have run on this pull request.")}</p>
                : <ul className="pull-request-list m-0 divide-y divide-border-hairline p-0 list-none">
                  {view.checks.map((check, index) => {
                    const Icon = STATE_ICON[check.state];
                    const key = `check:${index}`;
                    const iconColor = check.state === "pass" ? "text-status-done"
                      : check.state === "fail" ? "text-status-blocked"
                      : check.state === "pending" ? "text-notice"
                      : "text-text-dim";
                    return <li key={key} className="pull-request-row py-1.5 px-3" data-state={check.state}>
                      <div className="pull-request-row-main flex items-center gap-2 min-h-[var(--control-h)]">
                        <Icon className={cn("pull-request-check-icon flex-none w-4 h-4", iconColor)} aria-hidden="true" />
                        <span className="visually-hidden">{checkStateWord(t, check.state)}</span>
                        <span className="pull-request-check-name flex-auto min-w-0 truncate text-sm text-text-strong">{check.workflow !== null && <span className="pull-request-workflow text-text-dim">{check.workflow} / </span>}{check.name}</span>
                        {check.url !== null && <ExternalLink kind="link" className="icon-button pull-request-link flex-none text-text-dim" href={check.url} aria-label={t("Open {name} on GitHub", { name: check.name })} title={t("Open on GitHub")}><ExternalLinkIcon aria-hidden="true" /></ExternalLink>}
                        {check.state === "fail" && sendButton(key, () => void sendCheck(view, check, key))}
                      </div>
                      {sentNote(key)}
                    </li>;
                  })}
                </ul>}
            </UiFramePanel>
          </UiFrame>
        </section>
        <section className="pull-request-section" aria-labelledby={threadsId}>
          <UiFrame>
            <h3 className="pull-request-section-title m-0 flex items-baseline justify-between gap-2 px-[var(--space-2)] py-[var(--space-1)] text-meta font-semibold text-text-dim" id={threadsId}>
              <span>{t("Open review threads")}</span>
              {view.threads.length > 0 && <span className="pull-request-count text-text-dim font-normal text-meta tabular-nums">{view.threads.length.toLocaleString(locale)}</span>}
            </h3>
            <UiFramePanel className="overflow-hidden">
              {view.threads.length === 0
                ? <p className={noteClass}>{t("No open review threads.")}</p>
                : <ul className="pull-request-list m-0 divide-y divide-border-hairline p-0 list-none">
                  {view.threads.map((thread, index) => {
                    const key = `thread:${index}`;
                    return <li key={key} className="pull-request-row pull-request-thread py-1.5 px-3">
                      <div className="pull-request-row-main flex items-center gap-2 min-h-[var(--control-h)]">
                        <MessageSquare className="pull-request-check-icon flex-none w-4 h-4 text-text-dim" aria-hidden="true" />
                        <span className="pull-request-thread-place flex-auto min-w-0 overflow-hidden text-ellipsis font-mono text-sm whitespace-normal" dir="ltr">{breakAfterSlashes(thread.line === null ? thread.path : `${thread.path}:${thread.line}`)}</span>
                        {thread.outdated && <span className={badgeClasses("pull-request-tag flex-none", { tone: "neutral", radius: "sm" })}>{t("Outdated")}</span>}
                        {thread.url !== null && <ExternalLink kind="link" className="icon-button pull-request-link flex-none text-text-dim" href={thread.url} aria-label={t("Open this thread on GitHub")} title={t("Open on GitHub")}><ExternalLinkIcon aria-hidden="true" /></ExternalLink>}
                        {sendButton(key, () => sendThread(view, thread, key))}
                      </div>
                      <p className="pull-request-comment m-0 mb-1 ml-[calc(1rem+var(--space-2))] line-clamp-4 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {thread.author !== null && <span className="pull-request-author mr-1 text-text-dim font-semibold">@{thread.author}</span>}
                        {thread.body}
                      </p>
                      {thread.comments > 1 && <p className="pull-request-replies m-0 mb-1 ml-[calc(1rem+var(--space-2))] text-text-dim text-meta tabular-nums">{t("{count} more on GitHub", { count: (thread.comments - 1).toLocaleString(locale) })}</p>}
                      {sentNote(key)}
                    </li>;
                  })}
                </ul>}
              {view.threads_truncated && <p className={noteClass} role="status">{t("Only the first {count} threads are listed.", { count: view.threads.length.toLocaleString(locale) })}</p>}
            </UiFramePanel>
          </UiFrame>
        </section>
        {view.state === "open" && <div className="pull-request-merge flex flex-col items-end gap-1.5 pt-1 [@media(max-width:480px)]:items-stretch">
          {blocked !== null && <p className="pull-request-note m-0 p-0 text-text-dim text-sm text-end [@media(max-width:480px)]:text-start">{blocked}</p>}
          <Button variant="primary" className="[&_svg]:w-4 [&_svg]:h-4 [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" disabled={!view.mergeable} onClick={() => setConfirming(true)}>
            <GitMerge aria-hidden="true" />{mergeLabel(t, view.merge_method)}
          </Button>
        </div>}
        {confirming && <ConfirmDialog title={t("Merge pull request #{number}?", { number: view.number })}
          body={t("GitHub merges {head} into {base} as it was shown here. This cannot be undone.", { head: view.head_ref, base: view.base_ref })}
          confirmLabel={mergeLabel(t, view.merge_method)}
          onConfirm={async () => {
            await mergePullRequest(target, { number: view.number, head_oid: view.head_oid, base_ref: view.base_ref, method: view.merge_method });
            setConfirming(false);
            read();
          }}
          onClose={() => setConfirming(false)} />}
      </>}
    </div>
  );
}

function breakAfterSlashes(path: string): ReactNode[] {
  return path.split("/").flatMap((part, index, parts) => index === parts.length - 1 ? [part] : [`${part}/`, <wbr key={index} />]);
}

function checkStateWord(t: ReturnType<typeof useT>, state: PullRequestCheckState): string {
  switch (state) {
    case "pass": return t("Passed");
    case "fail": return t("Failed");
    case "pending": return t("Pending");
    case "skipped": return t("Skipped");
    case "neutral": return t("Neutral");
  }
}

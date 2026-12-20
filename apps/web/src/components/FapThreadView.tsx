import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { ArrowLeft, Plus, RefreshCw, Square } from "lucide-react";
import { FapTerminalJump, type ShowFapTerminal } from "./FapTerminalJump.tsx";

import { ModelFieldButton, type ModelPickerData } from "./ModelPicker.tsx";
import { modelOptions, modelOptionText, modelText } from "../lib/modelName.ts";
import { useT } from "../lib/i18n.ts";
import { isImeComposingKey } from "../lib/ime.ts";
import { badgeClasses, type BadgeTone } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { frameClasses, framePanelClasses, UiFrame, UiFramePanel } from "./ui/Frame.tsx";

const FAP_THREAD_ROOT =
  "fap-thread flex flex-col h-full min-h-0 min-w-0 overflow-hidden bg-bg text-text font-sans text-sm";
const FAP_HEADER =
  "fap-header flex flex-wrap items-center gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-2)] border-b border-border-hairline bg-panel";
const FAP_HEADER_IDENTITY = "fap-header-identity flex items-center gap-[var(--space-2)] min-w-0 mr-auto";
const FAP_HEADER_CONTROLS = "fap-header-controls flex min-w-0 max-w-full flex-wrap items-center gap-[var(--space-2)]";
const FAP_HARNESS_BADGE = badgeClasses("fap-harness-badge font-mono font-semibold uppercase", { tone: "accent" });
const FAP_THREAD_TITLE = "fap-thread-title overflow-hidden text-ellipsis whitespace-nowrap text-text-strong font-semibold";
const FAP_PICKER = "fap-picker inline-flex items-center gap-[var(--space-1)] text-text-dim text-meta";
const FAP_SELECT = "fap-select select text-xs";
const FAP_BANNER_BASE =
  "fap-banner flex flex-wrap items-center gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-2)] border-b border-border-hairline text-xs";
const FAP_BANNER_ACTION = "fap-banner-action btn ml-auto min-h-[var(--bar-control-h)] pointer-coarse:min-h-[var(--touch-target)] px-[var(--space-2)] text-xs";
const FAP_TIMELINE =
  "fap-timeline flex-auto min-h-0 overflow-y-auto flex flex-col gap-[var(--space-3)] p-[var(--space-3)]";
const FAP_REQUEST_INPUT = "fap-request-input input flex-auto min-w-0 text-xs";
const FAP_EMPTY = "fap-empty text-text-dim text-meta py-[var(--space-4)] px-[var(--space-3)]";
const FAP_MESSAGE_BODY = "fap-message-body m-0 whitespace-pre-wrap break-words leading-normal";

function fapBtnClass(variant: "default" | "primary" | "stop" = "default", compact = false): string {
  return cn(
    "fap-btn btn gap-[var(--space-1)] text-xs",
    compact && "fap-btn-compact min-h-[var(--bar-control-h)] pointer-coarse:min-h-[var(--touch-target)] px-[var(--space-2)]",
    variant === "primary"
      ? "fap-btn-primary btn-primary"
      : variant === "stop"
        ? "fap-btn-stop btn-danger"
        : undefined,
  );
}

function fapStatusPillClass(status: string): string {
  const tone: BadgeTone =
    status === "running"
      ? "info"
      : status === "interrupting"
        ? "warning"
        : status === "unavailable" || status === "blocked" || status === "failed"
          ? "danger"
          : "neutral";
  return badgeClasses("fap-status-pill", { tone });
}

function fapSubagentStateClass(state: string): string {
  const tone: BadgeTone =
    state === "running"
      ? "info"
      : state === "completed"
        ? "success"
        : state === "failed" || state === "cancelled"
          ? "danger"
          : "neutral";
  return badgeClasses("fap-subagent-state", { tone });
}

function fapToolStatusClass(status: string): string {
  const tone: BadgeTone =
    status === "completed"
      ? "success"
      : status === "failed" || status === "cancelled"
        ? "danger"
        : status === "in_progress"
          ? "info"
          : "neutral";
  return badgeClasses("fap-tool-status ml-auto", { tone });
}
import {
  formatRequestSubject,
  isApprovalBlocked,
  isDeclineRequestOption,
  isFapTurnFailure,
  useFapThread,
  type FapPlanItem,
  type FapRequestAnswerInput,
  type FapRequestItem,
  type FapUsageSnapshot,
  type LinkUnavailable,
  type UseFapThreadOptions,
  type UseFapThreadResult,
} from "../lib/fap/useFapThread.ts";
import { useFapThreads, type FapLaunchSurface } from "../lib/fap/useFapThreads.ts";

export interface FapThreadViewProps extends Omit<UseFapThreadOptions, "threadId" | "bootId"> {
  readonly onShowTerminal?: ShowFapTerminal | undefined;
  /** Keep drafts in memory while another panel is open, without holding a stream or starting a link. */
  readonly suspended?: boolean | undefined;
  readonly workspaceAgents?: ReactNode;
  readonly threadId?: string | undefined;
  /** This PC's server lifetime, once its health has said it: undefined until then. */
  readonly bootId?: string | undefined;
  readonly cwd?: string | undefined;
  readonly className?: string | undefined;
  readonly onSwitchToTerminal?: (() => void) | undefined;
  readonly onThreadChange?: ((threadId: string | undefined, harness?: string, title?: string) => void) | undefined;
  /** The PC the agent link runs threads on, named so a launch from another PC's pane says where it lands. */
  readonly hostName?: string | undefined;
}

function formatCompactCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return String(count);
}

function formatUsageLabel(usage: FapUsageSnapshot): { summary: string; cost?: string | undefined } {
  const parts: string[] = [];
  if (usage.contextUsed !== undefined && usage.contextSize !== undefined && usage.contextSize > 0) {
    const pct = Math.round((usage.contextUsed / usage.contextSize) * 100);
    parts.push(`${formatCompactCount(usage.contextUsed)} / ${formatCompactCount(usage.contextSize)} (${pct}%)`);
  } else if (usage.totalTokens !== undefined) {
    parts.push(`${formatCompactCount(usage.totalTokens)} tok`);
  } else if (usage.inputTokens !== undefined || usage.outputTokens !== undefined) {
    const total = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
    parts.push(`${formatCompactCount(total)} tok`);
  }
  const cost = usage.costUsd !== undefined ? `$${usage.costUsd.toFixed(usage.costUsd < 0.01 ? 4 : 3)}` : undefined;
  return { summary: parts.join(" · "), cost };
}

function describeUnavailable(why: LinkUnavailable | undefined): { title: string; body: string; detail?: string | undefined } {
  if (why === undefined) {
    return {
      title: "Agent link unavailable",
      body: "Structured agent mode is unavailable on this host. Your existing terminal and chat views remain available.",
    };
  }
  const detail = "detail" in why ? why.detail : undefined;
  switch (why.reason) {
    case "not_offered":
      return {
        title: "Structured agent mode not offered on this host",
        body: "This PC's Ovis host does not expose the structured agent bridge yet. Existing terminal and chat views remain available.",
      };
    case "not_installed":
      return {
        title: "Agent bridge not installed on this host",
        body: "Install or enable the agent bridge on this PC to use the structured agent view. Existing terminal and chat views remain available.",
        detail,
      };
    case "runtime_missing":
      return {
        title: "Agent runtime missing on this host",
        body: "The required agent runtime was not found on this PC. Existing terminal and chat views remain available.",
        detail,
      };
    case "app_outdated":
      return {
        title: "App update required",
        body: "This host speaks a newer agent protocol version than this browser client. Reload or update the app, or continue using the terminal view.",
      };
    case "link_version":
    case "link_serve_missing":
      return {
        title: "Host agent bridge update required",
        body: "The agent bridge on this PC speaks an incompatible protocol version. Update it on the host, or continue using the terminal view.",
        detail,
      };
    case "bad_command":
    case "start_failed":
    case "hello_failed":
    case "lost":
    case "closed":
      return {
        title: "Agent link disconnected",
        body: "Could not reach the structured agent link on this host right now. Existing terminal and chat views remain available.",
        detail,
      };
  }
}

function roleLabel(role: string): string {
  switch (role) {
    case "user":
      return "You";
    case "assistant":
      return "Assistant";
    case "thought":
      return "Thought";
    case "system":
      return "System";
    default:
      return role;
  }
}

function PlanPanel({ plan }: { readonly plan: FapPlanItem }) {
  const completed = plan.entries.filter((entry) => entry.status === "completed").length;
  const total = plan.entries.length;
  const label = total > 0 ? `Plan (${completed}/${total})` : "Plan";

  return (
    <UiFrame>
      <UiFramePanel padded>
        <details className="fap-plan" open>
          <summary className="fap-plan-summary cursor-pointer text-text-strong font-semibold text-meta tabular-nums">{label}</summary>
          {plan.entries.length > 0 ? (
            <ul className="fap-plan-list list-none mt-[var(--space-2)] mb-0 mx-0 p-0 flex flex-col gap-[var(--space-1)]">
              {plan.entries.map((entry) => (
                <li
                  key={entry.id}
                  className={cn(
                    "fap-plan-entry flex items-baseline gap-[var(--space-2)] text-xs",
                    entry.status === "completed" && "text-status-done",
                    entry.status === "in_progress" && "text-status-working",
                  )}
                  data-status={entry.status}
                >
                  <span aria-hidden="true" className="font-mono">
                    {entry.status === "completed" ? "[x]" : entry.status === "in_progress" ? "[~]" : "[ ]"}
                  </span>
                  <span>{entry.text}</span>
                </li>
              ))}
            </ul>
          ) : (
            plan.markdown !== undefined && <p className={FAP_MESSAGE_BODY}>{plan.markdown}</p>
          )}
        </details>
      </UiFramePanel>
    </UiFrame>
  );
}

function RequestCard({
  request,
  disabled,
  onAnswer,
}: {
  readonly request: FapRequestItem;
  readonly disabled: boolean;
  readonly onAnswer: (shown: FapRequestItem, answer: FapRequestAnswerInput) => Promise<void>;
}) {
  const [textAnswer, setTextAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const formattedSubject = formatRequestSubject(request.subject);
  const approvalBlocked = isApprovalBlocked(request);

  const submitOption = async (optionId: string) => {
    setSubmitting(true);
    try {
      await onAnswer(request, optionId);
    } finally {
      setSubmitting(false);
    }
  };

  const submitText = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = textAnswer.trim();
    if (trimmed.length === 0 || approvalBlocked) return;
    setSubmitting(true);
    try {
      await onAnswer(request, { answer: { text: trimmed } });
      setTextAnswer("");
    } finally {
      setSubmitting(false);
    }
  };

  const isDisabled = disabled || submitting;
  const isQuestion = request.approvalKind === "question" || request.options.length === 0;

  return (
    <section
      className={frameClasses("fap-request-card", { radius: "lg" })}
      aria-label={request.title}
      data-request-id={request.requestId}
    >
      <div className="fap-request-head flex flex-wrap items-center gap-[var(--space-2)] px-[var(--space-2)] py-[var(--space-1)]">
        <span className={badgeClasses("fap-request-kind uppercase", { tone: "accent" })}>
          {request.approvalKind ?? request.requestKind}
        </span>
        <span className="fap-request-title text-text-strong font-semibold">{request.title}</span>
        {request.digest !== undefined && (
          <span
            className={badgeClasses("fap-request-digest ml-auto font-mono tabular-nums", { tone: "neutral" })}
            data-testid="fap-request-digest"
          >
            {request.digest}
          </span>
        )}
      </div>
      <UiFramePanel padded className="flex flex-col gap-[var(--space-2)]">
        {request.description !== undefined && <p className="fap-request-desc m-0 text-text text-sm">{request.description}</p>}
        {formattedSubject !== undefined && (
          <pre
            className="fap-request-subject m-0 p-[var(--space-2)] rounded-sm bg-surface-well text-text-strong font-mono text-xs whitespace-pre-wrap break-words overflow-x-auto"
            data-testid="fap-request-subject"
          >
            {formattedSubject}
          </pre>
        )}
        {approvalBlocked && (
          <p
            className="fap-request-warning m-0 py-[var(--space-1-5)] px-[var(--space-2)] rounded-sm bg-danger-tint text-danger-text text-xs font-semibold"
            role="status"
            data-testid="fap-request-unshowable"
          >
            Cannot approve: request details could not be shown.
          </p>
        )}
        {request.options.length > 0 && (
          <div className="fap-request-options flex flex-wrap gap-[var(--space-2)]">
            {request.options.map((option) => {
              const optionBlocked = approvalBlocked && !isDeclineRequestOption(option);
              return (
                <button
                  key={option.id}
                  type="button"
                  className={fapBtnClass()}
                  disabled={isDisabled || optionBlocked}
                  onClick={() => void submitOption(option.id)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        )}
        {isQuestion && (
          <form className="fap-request-form flex gap-[var(--space-2)]" onSubmit={(event) => void submitText(event)}>
            <input
              type="text"
              className={FAP_REQUEST_INPUT}
              aria-label={`Answer for ${request.title}`}
              placeholder="Type your response..."
              value={textAnswer}
              disabled={isDisabled || approvalBlocked}
              onChange={(event) => setTextAnswer(event.target.value)}
            />
            <button
              type="submit"
              className={fapBtnClass("primary")}
              disabled={isDisabled || approvalBlocked || textAnswer.trim().length === 0}
            >
              Submit
            </button>
          </form>
        )}
      </UiFramePanel>
    </section>
  );
}

function FapUnavailableCard({
  why,
  onRetry,
  onSwitchToTerminal,
}: {
  readonly why: LinkUnavailable | undefined;
  readonly onRetry: () => void;
  readonly onSwitchToTerminal?: (() => void) | undefined;
}) {
  const info = describeUnavailable(why);
  return (
    <section
      className={frameClasses("fap-unavailable max-w-[560px]", { radius: "lg" })}
      role="status"
      data-testid="fap-unavailable"
    >
      <UiFramePanel padded className="flex flex-col gap-[var(--space-2)]">
        <h2 className="fap-unavailable-title m-0 text-text-strong text-md font-semibold">{info.title}</h2>
        <p className="fap-unavailable-body m-0 text-text-dim leading-normal">{info.body}</p>
        {info.detail !== undefined && <p className="fap-unavailable-detail m-0 text-text-dim leading-normal font-mono text-meta">{info.detail}</p>}
        <div className="fap-unavailable-actions flex gap-[var(--space-2)] mt-[var(--space-1)]">
          <button type="button" className={fapBtnClass()} onClick={onRetry}>
            Retry
          </button>
          {onSwitchToTerminal !== undefined && (
            <button type="button" className={fapBtnClass("primary")} onClick={onSwitchToTerminal}>
              Open Terminal View
            </button>
          )}
        </div>
      </UiFramePanel>
    </section>
  );
}

interface FapThreadLauncherProps extends Omit<FapThreadViewProps, "threadId" | "onThreadChange" | "bootId"> {
  readonly bootId: string;
  readonly onSelectThread: (threadId: string, harness?: string, offeredHarnesses?: readonly string[], title?: string) => void;
}

function FapThreadLauncher({
  workspaceAgents,
  className,
  hostName,
  cwd: initialCwd,
  harness: initialHarness,
  onSwitchToTerminal,
  onSelectThread,
  bootId,
  terminalConnected,
  transport,
  support,
  client,
}: FapThreadLauncherProps) {
  const t = useT();
  const presetLabels: Record<FapLaunchSurface["presets"][number], string> = {
    "read-only": t("Read only"),
    "accept-edits": t("Accept edits"),
    "auto": t("Auto"),
    "full-access": t("Full access"),
  };

  const directory = useFapThreads({
    bootId,
    harness: initialHarness,
    cwd: initialCwd,
    terminalConnected,
    transport,
    support,
    client,
  });

  const [chosenAgent, setChosenAgent] = useState<string>();
  const [chosenSurface, setChosenSurface] = useState<string>();
  const [chosenPreset, setChosenPreset] = useState<string>();
  const [folder, setFolder] = useState<string>();
  const [confirmed, setConfirmed] = useState(false);
  const cwdInput = folder ?? initialCwd ?? "";
  const { choices, unavailable } = directory.catalog;
  const selectedAgent = choices.find(row => row.id === (chosenAgent ?? initialHarness))
    ?? (chosenAgent === undefined ? choices[0] : undefined);
  // A terminal takes over an actual PTY. Only a user's explicit selection may ask for it.
  const surfaces = selectedAgent?.surfaces ?? [];
  const surface = chosenSurface === undefined
    ? surfaces.find(row => row.id === undefined || (row.id !== "terminal" && row.id !== "terminal-interactive" && row.presets[0] !== "full-access"))
    : surfaces.find(row => row.id === chosenSurface);
  const presets = surface?.presets ?? [];
  const preset = chosenPreset === undefined
    ? presets.find(option => option !== "full-access")
    : presets.find(option => option === chosenPreset);
  const interactive = surface?.id === "terminal-interactive";

  // Reconnecting, refreshing or changing the requested agent clears the previous grant.
  useEffect(() => {
    setChosenSurface(undefined);
    setChosenPreset(undefined);
    setConfirmed(false);
  }, [directory.catalog, selectedAgent?.id, initialCwd]);

  const statusTag = directory.connectionStatus;
  const statusLabel =
    directory.connectionStatus === "unavailable"
      ? t("Unavailable")
      : directory.connectionStatus === "connecting"
        ? t("Connecting…")
        : t("Connected");

  const choicesDisabled = !directory.canCreate || directory.creating || directory.loading || !choices.length;
  const fieldsDisabled = choicesDisabled || !selectedAgent;
  const createDisabled = fieldsDisabled || !surface || !preset || (preset === "full-access" && !confirmed);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (createDisabled) return;
    const created = await directory.createThread({
      harness: selectedAgent?.id,
      surface: surface?.id,
      permission: preset,
      confirmFullAccess: confirmed,
      cwd: cwdInput,
    });
    setConfirmed(false);
    if (created !== undefined) {
      onSelectThread(created.threadId, created.harness, directory.harnesses, created.title);
    }
  };

  return (
    <div className={cn(FAP_THREAD_ROOT, className)} data-testid="fap-launcher">
      <header className={FAP_HEADER}>
        <div className={FAP_HEADER_IDENTITY}>
          <span className={FAP_THREAD_TITLE}>{t("Agents on {pc}", { pc: hostName ?? t("this PC") })}</span>
          <span className={fapStatusPillClass(statusTag)} data-status={statusTag}>
            {statusLabel}
          </span>
        </div>

        <div className={FAP_HEADER_CONTROLS}>
          {directory.connectionStatus === "connected" && (
            <button
              type="button"
              className={fapBtnClass()}
              disabled={directory.loading || directory.creating}
              onClick={() => void directory.refresh()}
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>{directory.loading ? t("Loading…") : t("Refresh")}</span>
            </button>
          )}
          {onSwitchToTerminal !== undefined && (
            <button
              type="button"
              className={fapBtnClass()}
              data-testid="fap-close-btn"
              onClick={onSwitchToTerminal}
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>{t("Back to Terminals")}</span>
            </button>
          )}
        </div>
      </header>

      {directory.readOnly && (
        <div className={cn(FAP_BANNER_BASE, "fap-banner-readonly bg-elevated text-text-dim")} role="status" data-testid="fap-readonly-banner">
          <span>{t("Read-only sessions cannot start agents.")}</span>
        </div>
      )}

      {directory.error !== undefined && (
        <div className={cn(FAP_BANNER_BASE, "fap-banner-error bg-danger-tint text-danger-text")} role="alert">
          <span>{directory.error}</span>
          <button type="button" className={FAP_BANNER_ACTION} onClick={directory.clearError}>
            {t("Dismiss")}
          </button>
        </div>
      )}

      <main className={FAP_TIMELINE}>
        {workspaceAgents}
        {directory.connectionStatus === "unavailable" ? (
          <FapUnavailableCard
            why={directory.unavailable}
            onRetry={directory.retry}
            onSwitchToTerminal={onSwitchToTerminal}
          />
        ) : (
          <div className="fap-launcher-body flex flex-col gap-[var(--space-3)] max-w-[760px] w-full">
            <UiFrame>
              <form
                className={framePanelClasses("fap-launcher-create flex flex-wrap items-center gap-[var(--space-2)]", { padded: true })}
                data-testid="fap-create-form"
                onSubmit={(event) => void handleCreate(event)}
              >
              <label className={FAP_PICKER}>
                <span>{t("Harness")}</span>
                <select
                  className={FAP_SELECT}
                  aria-label={t("Harness")}
                  data-testid="fap-harness-select"
                  value={selectedAgent?.id ?? ""}
                  disabled={choicesDisabled}
                  onChange={(event) => {
                    setConfirmed(false);
                    setChosenAgent(event.target.value);
                  }}
                >
                  {!selectedAgent && <option disabled value="">{t("Harness")}</option>}
                  {choices.map(({ id: option }) => (
                    <option key={option} value={option}>{option}</option>
                  ))}
                </select>
              </label>

              {surfaces.some(row => row.id !== undefined) && (
                <label className={cn(FAP_PICKER, "min-w-0 max-w-full")}>
                  <span>{t("Execution method")}</span>
                  <select
                    className={cn(FAP_SELECT, "min-w-0 max-w-[210px]")}
                    aria-label={t("Execution method")}
                    data-testid="fap-surface-select"
                    value={surface?.id ?? ""}
                    disabled={fieldsDisabled}
                    onChange={(event) => {
                      setChosenSurface(event.target.value);
                      setChosenPreset(undefined);
                      setConfirmed(false);
                    }}
                  >
                    {!surface && <option disabled value="">{t("Choose a method")}</option>}
                    {surfaces.map(row => <option key={row.id} value={row.id}>{row.id === row.label ? row.id : `${row.id} · ${row.label}`}</option>)}
                  </select>
                </label>
              )}

              <label className={FAP_PICKER}>
                <span>{t("Permissions")}</span>
                <select
                  className={FAP_SELECT}
                  aria-label={t("Permissions")}
                  data-testid="fap-preset-select"
                  value={preset ?? ""}
                  disabled={fieldsDisabled || !surface}
                  onChange={(event) => {
                    setChosenPreset(event.target.value);
                    setConfirmed(false);
                  }}
                >
                  {!preset && <option disabled value="">{t("Choose permissions")}</option>}
                  {presets.map(option => <option key={option} value={option}>{presetLabels[option]}</option>)}
                </select>
              </label>

              <label className="fap-launcher-cwd flex flex-[1_1_220px] items-center gap-[var(--space-2)] min-w-0">
                <span className={FAP_PICKER}>{t("Directory")}</span>
                <input
                  type="text"
                  className={FAP_REQUEST_INPUT}
                  aria-label={t("Working directory")}
                  data-testid="fap-cwd-input"
                  placeholder={t("Optional working directory")}
                  value={cwdInput}
                  disabled={fieldsDisabled}
                  onChange={(event) => {
                    setConfirmed(false);
                    setFolder(event.target.value);
                  }}
                />
              </label>

              <button
                type="submit"
                className={fapBtnClass("primary")}
                data-testid="fap-new-thread-btn"
                disabled={createDisabled}
              >
                <Plus size={13} aria-hidden="true" />
                <span>{directory.creating ? t("Creating…") : t("Start agent")}</span>
              </button>
              {preset === "full-access" && (
                <label className="flex w-full items-start gap-[var(--space-2)] text-xs text-notice">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    disabled={fieldsDisabled}
                    data-testid="fap-confirm-full-access"
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  <span>{interactive
                    ? t("I allow the full access ceiling for this terminal. The agent uses its own permissions. Review prompts in Terminal.")
                    : t("I allow this agent to run commands and change files without asking.")}</span>
                </label>
              )}
              {!directory.loading && !directory.readOnly && (!choices.length || !directory.canCreate) && (
                <span className="w-full text-meta text-text-dim" role="status">
                  {directory.canCreate ? t("No agent is available. Check the installation on this PC and refresh.") : t("This host cannot start agents.")}
                </span>
              )}
              </form>
            </UiFrame>
            {unavailable.length > 0 && (
              <details className="text-meta text-text-dim">
                <summary className="cursor-pointer">{t("Unavailable methods ({count})", { count: unavailable.length })}</summary>
                <ul className="mt-[var(--space-2)] break-words">
                  {unavailable.map((row, index) => (
                    <li key={row.id + index}><strong>{row.id}</strong> — {row.reason}</li>
                  ))}
                </ul>
              </details>
            )}

            <section className="fap-launcher-list flex flex-col" aria-label={t("Background agents")} data-testid="fap-thread-list">
              <UiFrame>
                <div className="fap-launcher-list-head flex items-center gap-[var(--space-2)] px-[var(--space-2)] py-[var(--space-1)]">
                  <h2 className="fap-launcher-heading m-0 text-text-dim text-meta font-semibold">{t("Background agents")}</h2>
                  <span className={badgeClasses("fap-launcher-count font-mono tabular-nums", { tone: "neutral" })}>{directory.threads.length}</span>
                </div>

                <UiFramePanel className="overflow-hidden">
                  {directory.loading && directory.threads.length === 0 ? (
                    <div className={FAP_EMPTY}>
                      {t("Loading…")}
                    </div>
                  ) : directory.threads.length === 0 ? (
                    <div className={FAP_EMPTY}>{t("No background agents.")}</div>
                  ) : (
                    <div className="fap-thread-rows flex flex-col divide-y divide-border-hairline">
                      {directory.threads.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          className="fap-thread-row flex items-center justify-between gap-[var(--space-2)] w-full px-[var(--space-3)] py-[var(--space-2)] border-0 bg-transparent text-text text-left cursor-pointer transition-colors hover-fine:hover:bg-hover focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)]"
                          data-testid="fap-thread-item"
                          data-thread-id={item.id}
                          onClick={() => onSelectThread(item.id, item.harness, directory.harnesses, item.title)}
                        >
                          <div className="fap-thread-row-main flex flex-col gap-[2px] min-w-0">
                            <span className="fap-thread-row-title text-text-strong font-semibold overflow-hidden text-ellipsis whitespace-nowrap">{item.title}</span>
                            {(item.model || item.cwd) && <span className="flex min-w-0 items-baseline gap-1 text-meta text-text-dim">
                              {item.model && <span className="fap-thread-row-model truncate" title={item.model}>{modelText(item.model)}</span>}
                              {item.model && item.cwd && <span aria-hidden="true">·</span>}
                              {item.cwd && <span className="fap-thread-row-cwd truncate font-mono text-meta">{item.cwd}</span>}
                            </span>}
                          </div>
                          <div className="fap-thread-row-meta flex items-center gap-[var(--space-1-5)] shrink-0">
                            {item.harness !== undefined && <span className={FAP_HARNESS_BADGE}>{item.harness}</span>}
                            {item.status !== undefined && (
                              <span className={fapStatusPillClass(item.status)} data-status={item.status}>
                                {item.status}
                              </span>
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </UiFramePanel>
              </UiFrame>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}

interface FapActiveThreadViewProps extends UseFapThreadOptions {
  readonly onShowTerminal?: ShowFapTerminal | undefined;
  readonly className?: string | undefined;
  readonly initialDraft: string;
  readonly onDraftChange: (threadId: string, value: string) => void;
  /** The revision of the thread's kept draft now, for a send to name the draft it sent. */
  readonly draftRevision: (threadId: string) => number | undefined;
  /** Clears the thread's kept draft only if it is still that revision; true when it did. */
  readonly clearDraftIf: (threadId: string, revision: number | undefined) => boolean;
  readonly onSwitchToTerminal?: (() => void) | undefined;
  readonly onBackToThreads?: (() => void) | undefined;
}

/** Display state is independent of permission to send or interrupt. */
function threadStatus({ connectionStatus, state }: UseFapThreadResult) {
  if (connectionStatus !== "connected") return connectionStatus;
  if (state.interrupting) return "interrupting";
  if (state.pendingRequests.some(request => request.blocking && (!request.turnId || !state.activeTurnId || request.turnId === state.activeTurnId))) return "blocked";
  if (state.turnStatus === "running") return "running";
  if (isFapTurnFailure(state.lastTurnStatus)) return "failed";
  if (state.lastTurnStatus === "lost" || state.lastTurnStatus?.startsWith("_")) return "unknown";
  return "connected";
}

function FapActiveThreadView({
  className,
  initialDraft,
  onDraftChange,
  draftRevision,
  clearDraftIf,
  onShowTerminal,
  onSwitchToTerminal,
  onBackToThreads,
  ...options
}: FapActiveThreadViewProps) {
  const t = useT();
  const thread = useFapThread(options);
  const { state } = thread;
  const [draft, setDraft] = useState(initialDraft);
  const [sending, setSending] = useState(false);

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const composingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const updateDraft = useCallback(
    (next: string | ((current: string) => string)) => {
      const resolved = typeof next === "function" ? next(draftRef.current) : next;
      draftRef.current = resolved;
      onDraftChange(options.threadId, resolved);
      if (mountedRef.current) {
        setDraft(resolved);
      }
    },
    [onDraftChange, options.threadId],
  );

  const writesDisabled = thread.connectionStatus !== "connected" || thread.readOnly;
  const { availableModels, availableReasoning, modelLabels } = state.config;
  const models = useMemo(() => modelOptions(availableModels.map((id) => ({ id, label: modelLabels.get(id) ?? id }))), [availableModels, modelLabels]);
  const pending = thread.pendingConfig;
  const model = pending?.field === "model" ? pending.value : state.config.model;
  const reasoning = pending?.field === "reasoning" ? pending.value : state.config.reasoning;
  const selected = models.find((row) => row.id === model);
  const picker: ModelPickerData = {
    agent: options.harness ?? null,
    models: thread.canSetModel ? models : [],
    efforts: thread.canSetReasoning ? availableReasoning.map((id) => ({ id, label: id })) : [],
    current: { model: model ?? null, effort: reasoning ?? null },
    onPick: (change) => {
      if (writesDisabled || pending) return;
      if ("model" in change) void thread.setModel(change.model);
      else void thread.setReasoning(change.effort);
    },
  };
  const isWorking = state.turnStatus === "running" || state.interrupting;
  const statusTag = threadStatus(thread);
  const statusLabel = {
    connecting: "Connecting...", connected: "Idle", unavailable: t("Unavailable"),
    interrupting: "Interrupting...", running: "Running", blocked: t("Needs you"),
    failed: t("Failed|agent state"), unknown: t("Status unknown"),
  }[statusTag];

  const usageDisplay = state.usage !== undefined ? formatUsageLabel(state.usage) : undefined;
  const messagesById = new Map(state.messages.map((item) => [item.id, item]));
  const toolCallsById = new Map(state.toolCalls.map((item) => [item.id, item]));
  const noticesById = new Map(state.notices.map((item) => [item.id, item]));

  const handleSend = async (event?: FormEvent) => {
    event?.preventDefault();
    const trimmed = draftRef.current.trim();
    if (trimmed.length === 0 || writesDisabled || sending) return;
    const sentRevision = draftRevision(options.threadId);
    setSending(true);
    try {
      const sent = await thread.send(trimmed);
      // text typed while the send was out (here, or in this thread reopened since) is the person's next message,
      // even if it reads the same: only the draft that was sent is cleared
      if (sent && clearDraftIf(options.threadId, sentRevision) && mountedRef.current) {
        draftRef.current = "";
        setDraft("");
      }
    } finally {
      if (mountedRef.current) setSending(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposingKey(event, composingRef.current)) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void handleSend();
    }
  };

  return (
    <div className={cn(FAP_THREAD_ROOT, className)} data-testid="fap-thread-view">
      <header className={FAP_HEADER}>
        <div className={FAP_HEADER_IDENTITY}>
          {onBackToThreads !== undefined && (
            <button
              type="button"
              className={fapBtnClass("default", true)}
              data-testid="fap-threads-back-btn"
              onClick={onBackToThreads}
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>{t("Agents")}</span>
            </button>
          )}
          {options.harness !== undefined && <span className={FAP_HARNESS_BADGE}>{options.harness}</span>}
          <span className={FAP_THREAD_TITLE}>{state.title ?? options.threadId}</span>
          <span className={fapStatusPillClass(statusTag)} data-status={statusTag}>
            {statusLabel}
          </span>
        </div>

        <div className={FAP_HEADER_CONTROLS}>
          {onShowTerminal && thread.terminalHostId && (
            <FapTerminalJump
              className={fapBtnClass("default", true)}
              hostId={thread.terminalHostId}
              bootId={options.bootId}
              thread={options.threadId}
              turn={state.activeTurnId}
              transport={options.transport}
              client={options.client}
              show={onShowTerminal}
            />
          )}
          <div className="fap-model-fields">
            <ModelFieldButton picker={picker} part="model" label={t("Model")} busy={pending?.field === "model"}
              text={selected ? modelOptionText(selected) : model ?? t("Default")}
              disabled={writesDisabled || !!pending || !picker.models.some((row) => row.id !== model)} />
            <ModelFieldButton picker={picker} part="effort" label={t("Reasoning")} busy={pending?.field === "reasoning"}
              text={reasoning || t("Default")}
              disabled={writesDisabled || !!pending || !picker.efforts.some((row) => row.id !== reasoning)} />
          </div>

          {usageDisplay !== undefined && (usageDisplay.summary.length > 0 || usageDisplay.cost !== undefined) && (
            <span
              className={badgeClasses("fap-usage-badge gap-[var(--space-2)] font-mono tabular-nums", { tone: "neutral" })}
              data-testid="fap-usage-badge"
            >
              {usageDisplay.summary.length > 0 && <span>{usageDisplay.summary}</span>}
              {usageDisplay.cost !== undefined && <span className="fap-usage-cost text-accent">{usageDisplay.cost}</span>}
            </span>
          )}

          {onSwitchToTerminal !== undefined && (
            <button
              type="button"
              className={fapBtnClass("default", true)}
              data-testid="fap-close-btn"
              onClick={onSwitchToTerminal}
            >
              Back to Terminals
            </button>
          )}
        </div>
      </header>

      <main className={FAP_TIMELINE}>
        {thread.connectionStatus === "unavailable" ? (
          <FapUnavailableCard
            why={thread.unavailable}
            onRetry={thread.retry}
            onSwitchToTerminal={onSwitchToTerminal}
          />
        ) : (
          <>
            {state.plans.map((plan) => (
              <PlanPanel key={plan.id} plan={plan} />
            ))}

            {state.subagents.length > 0 && (
              <section className="fap-subagents flex flex-col" aria-label="Subagents">
                <UiFrame>
                  <UiFramePanel className="overflow-hidden divide-y divide-border-hairline">
                    {state.subagents.map((subagent) => (
                      <div
                        key={subagent.id}
                        className="fap-subagent-row flex items-center gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-2)]"
                        data-subagent-id={subagent.id}
                      >
                        <div className="fap-subagent-meta flex flex-col min-w-0 mr-auto">
                          <span className="fap-subagent-title text-text-strong font-semibold text-sm">{subagent.title}</span>
                          {subagent.description !== undefined && (
                            <span className="fap-subagent-desc text-text-dim text-meta">{subagent.description}</span>
                          )}
                        </div>
                        <span className={fapSubagentStateClass(subagent.state)} data-state={subagent.state}>
                          {subagent.state}
                        </span>
                        {subagent.cancellable && (
                          <button
                            type="button"
                            className={fapBtnClass("default", true)}
                            disabled={writesDisabled}
                            onClick={() => void thread.cancelEntity(subagent.id, "subagent")}
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    ))}
                  </UiFramePanel>
                </UiFrame>
              </section>
            )}

            {state.timeline.length === 0 && state.pendingRequests.length === 0 && (
              <div className={FAP_EMPTY}>
                {thread.connectionStatus === "connecting" ? t("Connecting to agent…") : t("No events yet.")}
              </div>
            )}

            {state.timeline.map((entry) => {
              if (entry.kind === "message") {
                const message = messagesById.get(entry.id);
                if (message === undefined) return null;
                return (
                  <article
                    key={`msg-${message.id}`}
                    className={cn(
                      "fap-message flex flex-col gap-[var(--space-1)] px-[var(--space-3)] py-[var(--space-2)] border [border-width:var(--hairline)] rounded-md",
                      message.role === "user"
                        ? "border-border-hairline-active bg-elevated"
                        : message.role === "thought"
                          ? "border-border-hairline border-dashed bg-surface-well text-text-dim"
                          : "border-border-hairline bg-surface-frame-panel",
                    )}
                    data-role={message.role}
                  >
                    <div className="fap-message-head flex items-center gap-[var(--space-2)] text-meta text-text-dim uppercase">
                      <span>{message.name ?? roleLabel(message.role)}</span>
                      {message.streaming && <span className="fap-message-streaming text-status-working">Streaming...</span>}
                    </div>
                    <p className={FAP_MESSAGE_BODY}>{message.text}</p>
                  </article>
                );
              }

              if (entry.kind === "tool_call") {
                const tool = toolCallsById.get(entry.id);
                if (tool === undefined) return null;
                return (
                  <details
                    key={`tool-${tool.id}`}
                    className="fap-tool-call border [border-width:var(--hairline)] border-border-hairline rounded-md bg-surface-frame-panel px-[var(--space-3)] py-[var(--space-2)]"
                    data-tool-status={tool.status}
                  >
                    <summary className="fap-tool-head flex items-center gap-[var(--space-2)] cursor-pointer text-xs">
                      <span className="fap-tool-name font-mono text-text-strong font-semibold">{tool.name}</span>
                      {tool.title !== undefined && (
                        <span className="fap-tool-title text-text-dim overflow-hidden text-ellipsis whitespace-nowrap">{tool.title}</span>
                      )}
                      <span className={fapToolStatusClass(tool.status)} data-status={tool.status}>
                        {tool.status}
                      </span>
                    </summary>
                    {tool.outputText.length > 0 && (
                      <pre className="fap-tool-output mt-[var(--space-2)] mb-0 mx-0 p-[var(--space-2)] rounded-sm bg-surface-well text-text font-mono text-xs whitespace-pre-wrap overflow-x-auto">
                        {tool.outputText}
                      </pre>
                    )}
                  </details>
                );
              }

              const notice = noticesById.get(entry.id);
              if (notice === undefined) return null;
              return (
                <div
                  key={`notice-${notice.id}`}
                  className={cn(
                    "fap-notice px-[var(--space-3)] py-[var(--space-2)] border [border-width:var(--hairline)] rounded-md text-xs",
                    notice.severity === "warning"
                      ? "border-border-hairline bg-notice-tint text-notice"
                      : notice.severity === "error"
                        ? "border-[color-mix(in_srgb,var(--status-blocked)_28%,transparent)] bg-danger-tint text-danger-text"
                        : "border-border-hairline bg-elevated",
                  )}
                  data-severity={notice.severity}
                  role="status"
                >
                  <strong>{notice.title}</strong>
                  {notice.description !== undefined && <span> — {notice.description}</span>}
                </div>
              );
            })}

            {state.pendingRequests.map((request) => (
              <RequestCard
                key={request.requestId}
                request={request}
                disabled={writesDisabled}
                onAnswer={thread.answerRequest}
              />
            ))}
          </>
        )}
      </main>

      <footer className="fap-composer flex flex-col border-t border-border-hairline bg-panel">
        {thread.readOnly && (
          <div className={cn(FAP_BANNER_BASE, "fap-banner-readonly bg-elevated text-text-dim")} role="status" data-testid="fap-readonly-banner">
            <span>Read-only session: sending messages and changing settings are disabled.</span>
          </div>
        )}

        {thread.actionError !== undefined && (
          <div className={cn(FAP_BANNER_BASE, "fap-banner-error bg-danger-tint text-danger-text")} role="alert">
            <span>{thread.actionError}</span>
            <button type="button" className={FAP_BANNER_ACTION} onClick={thread.clearError}>
              Dismiss
            </button>
          </div>
        )}

        <form className="fap-composer-row flex items-end gap-[var(--space-2)] px-[var(--space-3)] py-[var(--space-2)]" onSubmit={(event) => void handleSend(event)}>
          <textarea
            className="fap-composer-input input flex-auto min-w-0 h-auto min-h-[44px] max-h-[160px] resize-y py-[var(--space-2)] text-sm"
            aria-label="Message"
            placeholder={
              thread.readOnly
                ? "Read-only session"
                : "Send a message to the agent..."
            }
            value={draft}
            disabled={writesDisabled}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false;
              updateDraft(event.currentTarget.value);
            }}
            onChange={(event) => updateDraft(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          {isWorking && (
            <button
              type="button"
              className={fapBtnClass("stop")}
              disabled={state.interrupting || writesDisabled}
              onClick={() => void thread.interrupt()}
            >
              <Square size={12} aria-hidden="true" />
              <span>{state.interrupting ? "Interrupting..." : "Stop"}</span>
            </button>
          )}
          <button
            type="submit"
            className={fapBtnClass("primary")}
            disabled={writesDisabled || sending || draft.trim().length === 0}
          >
            Send
          </button>
        </form>
      </footer>
    </div>
  );
}

/** The boot drafts are filed under before the PC's health has named one. */
const PENDING_BOOT = "";

/** Unsent drafts by thread, filed under the host lifetime they were typed on. */
interface DraftShelf {
  readonly drafts: Map<string, { readonly text: string; readonly revision: number }>;
  boot: string;
  /** Moves only on a host restart: the thread view starts over on the new lifetime. */
  epoch: number;
  /** One count for every edit of every draft, so a revision is never reused. */
  revisions: number;
}

function draftKey(shelf: DraftShelf, threadId: string): string {
  return `${shelf.boot}\u0000${threadId}`;
}

/**
 * Learns the host lifetime: the first one named takes the drafts typed while it was unknown (the same PC, which had
 * not said its id yet); a later, different one is a restart, which keeps nothing from before.
 */
function fileDraftsUnder(shelf: DraftShelf, bootId: string | undefined): void {
  if (bootId === undefined || bootId === PENDING_BOOT || bootId === shelf.boot) return;
  if (shelf.boot === PENDING_BOOT) {
    for (const [key, draft] of [...shelf.drafts]) {
      shelf.drafts.delete(key);
      shelf.drafts.set(`${bootId}${key}`, draft);
    }
  } else {
    shelf.epoch += 1;
  }
  shelf.boot = bootId;
}

/**
 * Coexisting structured Agent Surface component rendering either a thread directory + 1-click
 * launcher (when `threadId` is omitted, e.g. `?fap=1`) or a live V2 thread timeline with
 * instant model/reasoning pickers, usage badge, subagent cancellation, V2 approval/question
 * request cards, and optimistic interrupt controls.
 */
export function FapThreadView({
  workspaceAgents,
  suspended,
  threadId,
  harness,
  cwd,
  className,
  onSwitchToTerminal,
  onThreadChange,
  hostName,
  bootId,
  ...rest
}: FapThreadViewProps) {
  const [syncedProp, setSyncedProp] = useState<{
    readonly id?: string | undefined;
    readonly harness?: string | undefined;
  }>(() => ({ id: threadId, harness }));
  const [selected, setSelected] = useState<{ readonly id?: string | undefined; readonly harness?: string | undefined }>(
    () => ({ id: threadId, harness }),
  );
  const [openedFromLauncher, setOpenedFromLauncher] = useState(threadId === undefined);
  const shelfRef = useRef<DraftShelf>({ drafts: new Map(), boot: PENDING_BOOT, epoch: 0, revisions: 0 });
  const shelf = shelfRef.current;
  fileDraftsUnder(shelf, bootId);
  /** The harnesses the launcher's host listed, good only for that host lifetime. */
  const offeredHarnessesRef = useRef<{ readonly epoch: number; readonly list: readonly string[] } | undefined>(undefined);

  if (syncedProp.id !== threadId || syncedProp.harness !== harness) {
    setSyncedProp({ id: threadId, harness });
    setSelected({ id: threadId, harness });
  }

  const activeThreadId = selected.id;
  const activeHarness = selected.harness ?? harness;

  const handleDraftChange = useCallback((targetThreadId: string, value: string) => {
    const current = shelfRef.current;
    current.revisions += 1;
    if (value.length === 0) {
      current.drafts.delete(draftKey(current, targetThreadId));
    } else {
      current.drafts.set(draftKey(current, targetThreadId), { text: value, revision: current.revisions });
    }
  }, []);

  const draftRevision = useCallback(
    (targetThreadId: string) => shelfRef.current.drafts.get(draftKey(shelfRef.current, targetThreadId))?.revision,
    [],
  );

  const clearDraftIf = useCallback((targetThreadId: string, revision: number | undefined) => {
    const current = shelfRef.current;
    const key = draftKey(current, targetThreadId);
    if (revision === undefined || current.drafts.get(key)?.revision !== revision) return false;
    current.drafts.delete(key);
    return true;
  }, []);

  const handleSelectThread = useCallback(
    (nextThreadId: string, nextHarness?: string, offeredHarnesses?: readonly string[], title?: string) => {
      if (offeredHarnesses !== undefined) {
        offeredHarnessesRef.current = { epoch: shelfRef.current.epoch, list: offeredHarnesses };
      }
      const resolvedHarness = nextHarness ?? harness;
      setOpenedFromLauncher(true);
      setSelected({ id: nextThreadId, harness: resolvedHarness });
      onThreadChange?.(nextThreadId, resolvedHarness, title);
    },
    [harness, onThreadChange],
  );

  const handleBackToThreads = useCallback(() => {
    setSelected({ id: undefined, harness });
    onThreadChange?.(undefined, harness);
  }, [harness, onThreadChange]);

  if (suspended) return null;
  if (activeThreadId === undefined) {
    return (
      <FapThreadLauncher
        {...rest}
        workspaceAgents={workspaceAgents}
        bootId={shelf.boot}
        hostName={hostName}
        harness={activeHarness}
        cwd={cwd}
        className={className}
        onSwitchToTerminal={onSwitchToTerminal}
        onSelectThread={handleSelectThread}
      />
    );
  }

  return (
    <FapActiveThreadView
      key={`${shelf.epoch}\u0000${activeThreadId}`}
      {...rest}
      bootId={shelf.boot}
      threadId={activeThreadId}
      harness={activeHarness}
      offeredHarnesses={offeredHarnessesRef.current?.epoch === shelf.epoch ? offeredHarnessesRef.current.list : undefined}
      initialDraft={shelf.drafts.get(draftKey(shelf, activeThreadId))?.text ?? ""}
      onDraftChange={handleDraftChange}
      draftRevision={draftRevision}
      clearDraftIf={clearDraftIf}
      className={className}
      onSwitchToTerminal={onSwitchToTerminal}
      onBackToThreads={openedFromLauncher || onThreadChange !== undefined ? handleBackToThreads : undefined}
    />
  );
}

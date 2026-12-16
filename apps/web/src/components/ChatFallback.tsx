import { layoutScroll } from "../lib/layoutScroll.ts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SquareTerminal } from "lucide-react";
import { CopyButton, type OutcomeActions, OutcomeChip, OutcomeRow, Turn } from "./ChatTurn.tsx";
import { CHAT_COPY_ERROR_CLS, CHAT_META_BTN_CLS, CHAT_OUTCOME_ACTION_CLS } from "./chatClasses.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import type { TranscriptMessage } from "../lib/transcript.ts";
import type { SkillMatcher } from "../lib/skillMentions.ts";
import { agentDisplayLabel } from "../lib/compose.ts";
import { agentName } from "../lib/runtimeMove.ts";
import { outcomeRows } from "../lib/outcomeChip.ts";
import type { CommandOutcome, ConversationResponse, ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { offersRetry, userFailure, type UserFailure } from "../lib/userError.ts";

export function FailureLine({ action, failure, onRetry }: { action: string; failure: UserFailure; onRetry: () => void }) {
  const t = useT();
  const slow = failure.kind === "slow";
  const line = slow ? t("The PC isn't responding") : failure.cause === null ? action : `${action} · ${failure.cause}`;
  return <div className="chat-inline-error chat-failure flex flex-wrap items-center gap-x-[var(--space-3)] gap-y-[var(--space-1)] m-0 text-xs" role="alert">
    <span className="chat-failure-line min-w-0 wrap-anywhere">{line}</span>
    {offersRetry(failure) && <button type="button" className="btn chat-failure-retry" onClick={onRetry}>{t("Try again")}</button>}
    {(failure.advice !== null || failure.detail !== null) && <details className="chat-failure-details basis-full text-text-dim [&>p]:mt-[var(--space-1)] [&>p]:mb-0 [&>code]:block [&>code]:mt-[var(--space-1)]">
      <summary className="relative inline-block cursor-pointer min-w-[var(--pointer-target)] py-[calc((var(--pointer-target)-1lh)/2)] my-[calc((1lh-var(--pointer-target))/2)] [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:py-[calc((var(--touch-target)-1lh)/2)] [@media(pointer:coarse)]:my-[calc((1lh-var(--touch-target))/2)] [@media(pointer:coarse)]:touch-manipulation">{t("Details")}</summary>
      {failure.advice !== null && <p>{failure.advice}</p>}
      {failure.detail !== null && <code>{failure.detail}</code>}
    </details>}
  </div>;
}

export const TRANSCRIPT_LINES = 400;
export const PROMPT_POLL_MS = 2000;

function fallbackTurn(message: TranscriptMessage): ConversationTurn {
  return { role: message.role === "user" ? "user" : "assistant", ts: null, parts: [{ kind: "text", text: message.text }] };
}

export function ChatFallback({ paneId, agent, visible, messages, scrollback, outcomes, restored, actions, skills, unavailable, onOpenTerminal, onViewCodex }: {
  paneId: string; agent: string | null; visible: boolean; messages: readonly TranscriptMessage[]; outcomes: readonly CommandOutcome[];
  scrollback?: string | undefined;
  onViewCodex?: (() => void) | undefined;
  unavailable?: ConversationResponse["unavailable"];
  onOpenTerminal?: (() => void) | undefined;
  restored: string | null; actions: OutcomeActions | null; skills: SkillMatcher | null;
}) {
  const turns = useMemo(() => messages.filter((message) => message.role !== "status").map(fallbackTurn), [messages]);
  const rows = useMemo(() => outcomeRows(turns, outcomes, { restored }), [turns, outcomes, restored]);
  if (agent === null && scrollback !== undefined) return <>
    {scrollback.trim() !== "" && <TerminalSnapshot text={scrollback} />}
    {rows.map((row) => row.outcome !== null && <OutcomeChip key={`outcome:${row.outcome.id}`} outcome={row.outcome} actions={actions} snapshot={scrollback} />)}
  </>;
  return <>
    {agent !== null && unavailable !== undefined && <UnavailableReason agent={agent} reason={unavailable} onOpenTerminal={onOpenTerminal} />}
    {onViewCodex && <CodexHistoryButton onClick={onViewCodex} />}
    {agent !== null && <TerminalFallback key={paneId} paneId={paneId} visible={visible} explained={unavailable !== undefined} />}
    {rows.map((row) => row.kind === "sent"
      ? <OutcomeRow key={`outcome:${row.outcome.id}`} outcome={row.outcome} actions={actions} skills={skills} />
      : <Turn key={row.index} paneId={paneId} turn={turns[row.index]!} rowKey={`fallback:${row.index}`} live={false} waiting={false} showThinking={false} outcome={row.outcome} outcomeActions={actions} />)}
  </>;
}

export function CodexHistoryButton({ onClick }: { onClick: () => void }) {
  const t = useT();
  return <button type="button" className={`${CHAT_OUTCOME_ACTION_CLS} self-center`} onClick={onClick}>{t("View Codex history by ID")}</button>;
}

function UnavailableReason({ agent, reason, onOpenTerminal }: { agent: string; reason: NonNullable<ConversationResponse["unavailable"]>; onOpenTerminal?: (() => void) | undefined }) {
  const t = useT();
  const listed = agentName(agent);
  const name = listed === agent ? agentDisplayLabel(agent) : listed;
  const words = (() => {
    switch (reason) {
      case "not_found": return agent === "codex"
        ? t("Ovis can't confirm which conversation Codex has open. Check Terminal before sending. For local Codex on Linux or macOS, try enabling thread-id in /statusline.")
        : t("{agent} has not recorded a conversation Ovis can find for this pane yet. Before the first message this is normal; if it stays, use the terminal.", { agent: name });
      case "no_reader": return t("Ovis can't read {agent} conversations yet. Use the terminal to work with it.", { agent: name });
      case "unreadable": return t("Ovis couldn't find or read the file {agent} keeps this conversation in. Use the terminal.", { agent: name });
      case "no_integration": return t("{agent} chat needs herdr's {agent} integration, which is not installed on this PC. Settings → Agents shows the command that installs it; then start {agent} again in this pane.", { agent: name });
      case "no_folder": return t("herdr has not said which folder this pane is in, so Ovis can't find its conversation. Use the terminal.");
    }
  })();
  return <p className="chat-inline-state chat-unavailable-reason" role="status">
    {words}
    {onOpenTerminal && <> <button type="button" className={CHAT_OUTCOME_ACTION_CLS} onClick={onOpenTerminal}>{t("Open Terminal")}</button></>}
  </p>;
}

function TerminalSnapshot({ text }: { text: string }) {
  const t = useT();
  const [copyFailed, setCopyFailed] = useState(false);
  const section = useRef<HTMLElement>(null);
  // a new read replaces the whole text and would drop a selection in it: while one touches the snapshot, the
  // text on screen is pinned and the newer read waits; otherwise each read renders at once, so the chat's
  // follow of its end measures the new height in the same commit
  const [pinned, setPinned] = useState<string | null>(null);
  const followOnRelease = useRef(false);
  useEffect(() => {
    const update = () => {
      const selection = document.getSelection();
      const node = section.current;
      const held = selection !== null && !selection.isCollapsed && node !== null && selection.containsNode(node, true);
      if (!held) {
        const view = node?.closest<HTMLElement>(".chat-view");
        followOnRelease.current = view != null && view.scrollHeight - view.scrollTop - view.clientHeight <= 2;
      }
      setPinned((current) => held ? current ?? node?.querySelector("pre")?.textContent ?? null : null);
    };
    document.addEventListener("selectionchange", update);
    return () => document.removeEventListener("selectionchange", update);
  }, []);
  const shown = pinned ?? text;
  useLayoutEffect(() => {
    if (pinned !== null || !followOnRelease.current) return;
    followOnRelease.current = false;
    const view = section.current?.closest<HTMLElement>(".chat-view");
    if (view) layoutScroll(view, () => { view.scrollTop = view.scrollHeight; });
  }, [pinned]);
  return <section ref={section} className="chat-terminal-snapshot min-w-0 w-full text-text" aria-label={t("Terminal")} data-newer-read={shown !== text ? "" : undefined}>
    <div className="chat-terminal-snapshot-head flex flex-wrap items-center justify-between gap-[var(--space-2)] text-text-dim text-xs [&>span]:flex [&>span]:items-center [&>span]:gap-[var(--space-2)] [&_svg]:w-[var(--fs-sm)] [&_svg]:h-[var(--fs-sm)]"><span><SquareTerminal aria-hidden="true" />{t("Terminal")}</span>
      <CopyButton className={CHAT_META_BTN_CLS} text={shown} label={t("Copy as plain text")} onResult={(ok) => setCopyFailed(!ok)}><span>{t("Copy")}</span></CopyButton>
    </div>
    <pre className="min-w-0 max-w-full mt-[var(--space-2)] mb-0 font-mono text-[length:var(--chat-fs-sm)] whitespace-pre-wrap wrap-anywhere">{shown}</pre>
    {copyFailed && <p className={CHAT_COPY_ERROR_CLS} role="alert">{t("Couldn't copy. Select the text and copy it manually.")}</p>}
  </section>;
}

/** Optional terminal output must never hold initial display or transcript polling. */
function TerminalFallback({ paneId, visible, explained = false }: { paneId: string; visible: boolean; explained?: boolean }) {
  const { fetchPaneTranscript } = useMachineApi();
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<UserFailure | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  useEffect(() => {
    if (!open || !visible) return;
    let cancelled = false;
    let timer: number | undefined;
    const read = async (): Promise<void> => {
      try {
        const result = await fetchPaneTranscript(paneId, TRANSCRIPT_LINES);
        if (cancelled) return;
        setText(result.text);
        setError(null);
      } catch (cause) {
        if (!cancelled) setError(userFailure(cause));
      } finally {
        if (!cancelled) timer = window.setTimeout(() => void read(), PROMPT_POLL_MS);
      }
    };
    void read();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [paneId, open, visible, fetchPaneTranscript, retryKey]);
  return <details className="chat-terminal-fallback text-text-dim text-sm [&_pre]:whitespace-pre-wrap [&_pre]:wrap-anywhere" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
    {/* a snapshot of the terminal's last lines, read again every few seconds: not the live terminal the header's Terminal opens */}
    <summary className="py-[calc((var(--pointer-target)-1lh)/2)] [@media(pointer:coarse)]:py-[calc((var(--touch-target)-1lh)/2)] [@media(pointer:coarse)]:touch-manipulation cursor-pointer">{explained ? t("Show a terminal output preview") : t("Conversation unavailable — show a terminal output preview")}</summary>
    {text !== null && <TerminalSnapshot text={text} />}
    {text === null && error === null && <p className="chat-inline-state" role="status">{t("Loading…")}</p>}
    {error !== null && <FailureLine action={t("Couldn't load the terminal output")} failure={error} onRetry={() => setRetryKey((key) => key + 1)} />}
  </details>;
}

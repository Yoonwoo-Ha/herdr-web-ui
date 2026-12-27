import { useRef, useState } from "react";
import { ArrowUp, Copy, Pencil, X } from "lucide-react";
import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import type { PendingMessageView } from "../lib/pendingMessages.ts";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { grokQueueNote, openCodeRefusalNote, startingName, submitNote } from "../lib/compose.ts";
import { useT, type Vars } from "../lib/i18n.ts";
import { CHAT_BUBBLE_BASE_CLS } from "./chatClasses.ts";

const PENDING_NOTE_CLASS = "pending-message-note m-0 text-text-dim text-meta [overflow-wrap:anywhere]";
const PENDING_ACTION_CLASS =
  "icon-button pending-message-action text-text-dim [@media(max-width:480px)]:min-w-[var(--touch-target)] [@media(max-width:480px)]:min-h-[var(--touch-target)]";
const PENDING_SEND_CLASS =
  "icon-button pending-message-action pending-message-send inline-flex items-center justify-center gap-[var(--space-1)] w-auto px-[var(--space-2)] py-0 text-text text-xs [@media(max-width:480px)]:min-w-[var(--touch-target)] [@media(max-width:480px)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]";

interface Props {
  messages: PendingMessageView[];
  active?: boolean;
  connected: boolean;
  agent?: string | null;
  agentStatus?: AgentStatus | undefined;
  /** a background task's title while Agy works with background work running: Agy holds what is queued until it is ready */
  agyBackground?: string | null;
  blocked: boolean;
  /** Chat cannot send to this conversation: a message that waits is only copied or discarded */
  readOnly?: boolean;
  inert?: boolean;
  unsaved: boolean;
  isBusy: (id: string) => boolean;
  onSendNow: (id: string) => Promise<void>;
  onEdit: (id: string) => Promise<void>;
  onDiscard: (id: string, displayOnly: boolean) => Promise<void>;
}

/**
 * A held message waits for Send now only while this connection holds it on the bridge: a copy
 * restored from storage (another tab's live hold, or one from before a reload) is reviewed first,
 * since the tab that held it may still send it.
 */
export function pendingStatus(message: Pick<PendingMessageView, "state" | "error" | "serverOwned" | "waiting" | "request_id">, busy: boolean, t: (text: string, vars?: Vars) => string, agyBackground: string | null = null,
  agent: string | null = null, agentStatus?: AgentStatus): string {
  // Only of a row the bridge still has: a copy kept after the connection dropped keeps the field it was last
  // told, and the bridge sends nothing of it by itself
  if (message.waiting === "omp_starting" && message.serverOwned && (message.state === "queued" || message.state === "sending")) return t("Waiting for {agent} to start…", { agent: "omp" });
  if (busy) return t("Sending…");
  // The first message of an agent this page started (request_id < 0) goes as that agent is ready: it waits for no turn
  if (message.state === "queued" && message.request_id < 0 && message.serverOwned && agentStatus !== "working")
    return agentStatus === "blocked" ? t("Waiting for your answer") : t("Waiting for {agent} to start…", { agent: startingName(agent, t) });
  if (message.state === "queued") return agyBackground === null ? t("Next turn") : t("Waits for Agy to be ready · background: {task} · Send now delivers it at once", { task: agyBackground });
  if (message.error?.code === "pi_transcript_pending") return t("Sent to Pi · waiting for transcript");
  if (message.error?.code === "transcript_unconfirmed" || message.error?.code === "pi_transcript_target_changed") return t("Sent to Pi · transcript confirmation unavailable");
  if (message.state === "held" && !message.error && message.serverOwned) return t("Waits for Send now");
  if (message.state === "uncertain") {
    if (message.error?.code === "pasted_not_sent") return submitNote(message.error.code, message.error.message);
    if (message.error?.code === "agy_send_now_queued") return t("Not confirmed as sent now · if Agy queued it, it sends when Agy is ready");
    return (message.error ? openCodeRefusalNote(message.error.code, message.error.message, t) ?? grokQueueNote(message.error.code, message.error.message, t) : null)
      ?? t("Not confirmed. Check the terminal before sending again.");
  }
  return t("Held message — review and send");
}

/** Pending text is separate from the transcript; Send now acts on its ID, never on its text. */
export function PendingMessages({ messages, active = true, connected, agent, agentStatus, agyBackground = null, blocked, readOnly = false, inert = false, unsaved, isBusy, onSendNow, onEdit, onDiscard }: Props) {
  const t = useT();
  const activeRef = useRef(active);
  activeRef.current = active;
  const rootRef = useRef<HTMLOListElement | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const restoreFocus = (keyboard: boolean, target: HTMLButtonElement, stack: Element | null, owner: string | null): void => {
    const root = rootRef.current;
    if (!activeRef.current || !keyboard || target.isConnected || !stack?.isConnected || stack.getAttribute("data-pane-owner") !== owner) return;
    const next = root?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?? stack.querySelector<HTMLTextAreaElement>(".composer-text");
    next?.focus({ preventScroll: true });
  };
  return <ol ref={rootRef} className="pending-messages flex-[0_1_auto] min-h-0 max-h-[var(--pending-max-h)] w-[min(calc(100%-2*var(--space-4)),var(--chat-w))] [@media(max-width:480px)]:w-[calc(100%-2*var(--space-2))] mx-auto my-0 py-[var(--space-2)] px-0 list-none overflow-y-auto [font-family:var(--font-chat,var(--font-ui))] text-[length:calc(var(--fs-md)*var(--chat-scale,1))]" aria-label={t("Queued messages")} inert={inert || undefined}>
    {unsaved && <li className={PENDING_NOTE_CLASS} role="status">{t("Queue could not be saved. Keep this tab open or copy the messages before reloading.")}</li>}
    {messages.map((message) => {
      const busy = isBusy(message.id) || message.state === "sending";
      const uncertain = message.state === "uncertain";
      const sent = message.error?.code === "pi_transcript_pending" || message.error?.code === "transcript_unconfirmed" || message.error?.code === "pi_transcript_target_changed";
      const status = readOnly && !uncertain && !sent && !busy ? null : pendingStatus(message, busy, t, agyBackground, agent, agentStatus);
      return <li key={message.id} className="pending-message flex flex-col items-end mt-[var(--space-2)] first:mt-0" data-state={message.state}>
        <div className={`pending-message-bubble ${CHAT_BUBBLE_BASE_CLS} block min-h-[var(--control-h)] text-text-strong whitespace-pre-wrap text-start cursor-text select-text`} aria-busy={busy || undefined}>{message.text}</div>
        {/* what it waits for and its buttons stay in view under a long message, such as a Collie's first one */}
        <div className="pending-message-foot sticky bottom-[calc(-1*var(--space-2))] z-[1] self-stretch flex flex-col items-end bg-surface-card">
          <div className="pending-message-meta flex items-center justify-end gap-[var(--space-1)] max-w-full">
            {status !== null && <span className={PENDING_NOTE_CLASS} role="status">{status}</span>}
            {!readOnly && !uncertain && !sent && message.error?.code !== "first_message_unverified" && <button type="button" className={PENDING_SEND_CLASS}
              aria-label={`${t("Send now")}: ${message.text}`} aria-busy={busy || undefined} title={t("Send now")}
              disabled={!connected || blocked || busy} onClick={(event) => {
                const target = event.currentTarget, keyboard = event.detail === 0, stack = target.closest(".terminal-stack"), owner = stack?.getAttribute("data-pane-owner") ?? null;
                void onSendNow(message.id).finally(() => restoreFocus(keyboard, target, stack, owner));
              }}><ArrowUp aria-hidden="true" /><span>{t("Send now")}</span></button>}
            {!readOnly && !uncertain && !sent && message.serverOwned && <button type="button" className={PENDING_ACTION_CLASS}
              aria-label={`${t("Edit queued message")}: ${message.text}`} title={t("Edit queued message")}
              disabled={busy || message.resendInFlight || message.serverOwned && !connected} onClick={(event) => {
                const target = event.currentTarget, stack = target.closest(".terminal-stack"), owner = stack?.getAttribute("data-pane-owner");
                void onEdit(message.id).then(() => {
                  if (activeRef.current && !target.isConnected && stack?.isConnected && stack.getAttribute("data-pane-owner") === owner)
                    stack.querySelector<HTMLTextAreaElement>(".composer-text")?.focus({ preventScroll: true });
                });
              }}><Pencil aria-hidden="true" /></button>}
            {(readOnly || uncertain || sent) && <button type="button" className={PENDING_ACTION_CLASS} aria-label={copied === message.id ? t("Copied") : t("Copy message")}
              title={t("Copy message")} onClick={(event) => {
                const text = event.currentTarget.closest(".pending-message")?.querySelector<HTMLElement>(".pending-message-bubble");
                void copyText(message.text, text).then((ok) => { if (ok) setCopied(message.id); });
              }}><Copy aria-hidden="true" /></button>}
            {(!sent || message.error?.code !== "pi_transcript_pending") && <button type="button" className={PENDING_ACTION_CLASS} aria-label={uncertain || sent ? t("Discard saved copy") : t("Discard")}
              title={uncertain || sent ? t("Discard saved copy") : t("Discard")} disabled={busy || !uncertain && message.serverOwned && !connected}
              onClick={(event) => {
                const target = event.currentTarget, keyboard = event.detail === 0, stack = target.closest(".terminal-stack"), owner = stack?.getAttribute("data-pane-owner") ?? null;
                void onDiscard(message.id, uncertain).finally(() => restoreFocus(keyboard, target, stack, owner));
              }}><X aria-hidden="true" /></button>}
          </div>
          {message.error && !uncertain && !sent && <p className={PENDING_NOTE_CLASS} role="status">{message.error.code === "still_open" ? message.error.message
            : (message.error.code === "input_draft" || message.error.code === "held_input" || message.error.code === "not_transmitted" || message.error.code === "capabilities_unknown" || message.error.code === "rewind_dialog_open" || message.error.code === "first_message_unattended" || message.error.code === "first_message_launch_ended" || message.error.code === "pending_target_changed" || message.error.code === "agent_blocked" || message.error.code === "typed_while_waiting" || message.error.code === "agent_not_ready") ? submitNote(message.error.code, message.error.message, agent) : t("Not sent: {message}", { message: message.error.message })}</p>}
        </div>
      </li>;
    })}
  </ol>;
}

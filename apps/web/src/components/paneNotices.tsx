import { ArrowUp, ClipboardCheck, Clock, SquareTerminal, Trash2, TriangleAlert, Unplug } from "lucide-react";
import { pageAddress, reloadOnPlainClick } from "../lib/pageQuery.ts";
import { draftIsEmpty, type InputDraft } from "../lib/draft.ts";
import type { StillOpen } from "../lib/paneTerminalShared.ts";
import type { Translate } from "../lib/i18n.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import { COMPOSER_NOTICE_ACTION_CLASS, type ComposerNoticeRow } from "./ComposerNotices.tsx";

// Page-lifetime store of refused answers whose text may have been typed into Codex's input,
// keyed by paneStorageId(machineId, paneId) with a monotonic counter so same-ms refusals
// get distinct revisions and warnings/dismissals survive machine switches and tab eviction.
const answerLeftByPane = new Map<string, number>();
const answerLeftListeners = new Set<() => void>();
let answerLeftSeq = 0;

function notifyAnswerLeft(): void {
  for (const listener of answerLeftListeners) listener();
}

export function noteAnswerLeft(machineId: string, paneId: string): void {
  const owner = paneStorageId(machineId, paneId);
  answerLeftByPane.delete(owner);
  answerLeftByPane.set(owner, ++answerLeftSeq);
  if (answerLeftByPane.size > 128) answerLeftByPane.delete(answerLeftByPane.keys().next().value!);
  notifyAnswerLeft();
}

export function clearAnswerLeft(owner: string): void {
  if (!answerLeftByPane.delete(owner)) return;
  notifyAnswerLeft();
}

export function answerLeftFor(owner: string | null): number | null {
  if (owner === null) return null;
  return answerLeftByPane.get(owner) ?? null;
}

export function subscribeAnswerLeft(listener: () => void): () => void {
  answerLeftListeners.add(listener);
  return () => { answerLeftListeners.delete(listener); };
}

export function resetAnswerLeftForTest(): void {
  answerLeftByPane.clear();
  answerLeftSeq = 0;
  notifyAnswerLeft();
}

function reconnectHref(machineId: string, paneId: string): string {
  return pageAddress(window.location.pathname, `?machine=${encodeURIComponent(machineId)}&pane=${encodeURIComponent(paneId)}`, "");
}

export interface PaneNoticeInputs {
  paneId: string | null;
  machineId: string;
  observing: boolean;
  canTakeOver: boolean;
  onOpenHere: (pane: string) => void;
  held: boolean;
  outputError: string | null;
  ended: boolean;
  connected: boolean;
  draft: InputDraft;
  secretActive: boolean;
  sendDraft: () => void;
  discardDraft: () => void;
  clipboardNote: string | null;
  pendingCopy?: { id?: number; copy: () => void; dismiss: () => void } | null;
  stillOpen: StillOpen | null;
  showStillOpen: () => void;
  /** an answer refused after its text was typed into the agent (`owner`: the pane, paneStorageId; `at`: when) */
  answerLeft: { owner: string; at: number } | null;
  t: Translate;
}

/** The rows the chat lens docks over its composer in place of the terminal's banners. */
export function paneNoticeItems({ paneId, machineId, observing, canTakeOver, onOpenHere, held, outputError, ended, connected, draft, secretActive, sendDraft, discardDraft, clipboardNote, pendingCopy = null, stillOpen, showStillOpen, answerLeft, t }: PaneNoticeInputs): ComposerNoticeRow[] {
  const noticeItems: ComposerNoticeRow[] = [];
  if (paneId !== null) {
    const owner = paneStorageId(machineId, paneId);
    const takeOver = !observing && canTakeOver;
    if (held) noticeItems.push({
      id: `${owner}:held`, priority: "urgent", revision: takeOver ? "open-here" : "", warning: true, mark: <Unplug />,
      text: t("Another app has this pane open. It connects here as soon as that app lets go."),
      actions: takeOver && <button type="button" className={COMPOSER_NOTICE_ACTION_CLASS} title={t("Take this pane from another web app or terminal attach. That connection will close.")} onClick={() => onOpenHere(paneId)}>{t("Open here")}</button>,
    });
    if (outputError) noticeItems.push({
      id: `${owner}:output`, priority: "urgent", revision: outputError, warning: true, mark: <TriangleAlert />, text: outputError,
      actions: <a className={COMPOSER_NOTICE_ACTION_CLASS} href={reconnectHref(machineId, paneId)} onClick={(event) => reloadOnPlainClick(event)}>{t("Reconnect")}</a>,
    });
    if (!ended && connected && !draftIsEmpty(draft)) noticeItems.push({
      id: `${owner}:draft`, priority: "activity", revision: `${draft.truncated ? "…" : ""}${draft.text}`, warning: false, mark: <Clock />,
      text: <>
        <span className="visually-hidden">{t("Input held:")}</span>
        {draft.text.length > 0 && <code title={draft.text}>{draft.text}</code>}
        {draft.truncated && <> {t("Some input was too long to hold and was left out.")}</>}
      </>,
      actions: <>
        <button type="button" className="icon-button" aria-label={t("Send held input")} title={t("Send held input")} disabled={draft.text.length === 0 || observing || secretActive || held} onClick={sendDraft}><ArrowUp aria-hidden="true" /></button>
        <button type="button" className="icon-button" aria-label={t("Discard held input")} title={t("Discard held input")} onClick={discardDraft}><Trash2 aria-hidden="true" /></button>
      </>,
    });
    if (pendingCopy) noticeItems.push({
      id: `${owner}:pending-copy`, priority: "notice", revision: String(pendingCopy.id ?? "pending-copy"), warning: false, mark: <ClipboardCheck />,
      text: t("Copy terminal text to this device?"),
      actions: <>
        <button type="button" className={COMPOSER_NOTICE_ACTION_CLASS} onClick={pendingCopy.copy}>{t("Copy")}</button>
        <button type="button" className={COMPOSER_NOTICE_ACTION_CLASS} onClick={pendingCopy.dismiss}>{t("Dismiss")}</button>
      </>,
    });
    if (clipboardNote) noticeItems.push({ id: `${owner}:clipboard`, priority: "notice", revision: clipboardNote, warning: false, mark: <ClipboardCheck />, text: clipboardNote });
    // a peek ended by hand over a screen still open in the terminal: the next message would land in it
    if (stillOpen !== null && stillOpen.pane === paneId) noticeItems.push({
      id: `${owner}:still-open`, priority: "urgent", revision: stillOpen.named ? stillOpen.command : "", warning: false, mark: <SquareTerminal />,
      text: stillOpen.named ? t("{command} is still open in the terminal", { command: stillOpen.command }) : t("A screen is still open in the terminal"),
      actions: <button type="button" className={COMPOSER_NOTICE_ACTION_CLASS} onClick={showStillOpen}>{t("Show terminal")}</button>,
    });
    // a refused answer whose text was typed first: it may stand in the agent's input, where the next message would join it
    if (answerLeft !== null && answerLeft.owner === owner) noticeItems.push({
      id: `${owner}:answer-left`, priority: "urgent", revision: String(answerLeft.at), warning: true, mark: <TriangleAlert />,
      text: t("The answer could not be confirmed as sent. A draft may be left in the agent's input: check it before you send anything next."),
    });
  }
  return noticeItems;
}

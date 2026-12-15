import { useRef } from "react";
import { ArrowUp, ClipboardPaste, LoaderCircle, Plus, Square } from "lucide-react";

import type { AgentStatus, PlanSummary } from "../../../../packages/protocol/protocol.ts";
import { isTaskAgent } from "../../../../packages/protocol/task-agents.ts";
import { useT } from "../lib/i18n.ts";
import { Artifacts } from "./Artifacts.tsx";
import { BackgroundTasks } from "./BackgroundTasks.tsx";
import {
  COMPOSER_CONTROLS_LEFT_CLS,
  COMPOSER_CONTROLS_RIGHT_CLS,
  COMPOSER_ICON_BTN_CLS,
  COMPOSER_QUICK_CLS,
  COMPOSER_QUICK_REPLY_CLS,
  COMPOSER_SEND_BUSY_CLS,
  COMPOSER_SEND_IDLE_CLS,
  COMPOSER_STOP_CLS,
  COMPOSER_SUGGESTION_CLS,
} from "./composerClasses.ts";
import { OmpBtw } from "./OmpBtw.tsx";
import { MicButton, type useDictation } from "./VoiceInput.tsx";

export interface ComposerQuickRowsProps {
  /** the agent's suggestion, drawn as a chip that fills the box; null draws none */
  suggestion: string | null;
  onSuggestion: () => void;
  /** the quick replies, or none while Settings keeps them hidden */
  replies: readonly string[];
  repliesDisabled: boolean;
  onReply: (reply: string) => void;
}

/** The rows above the box: the suggestion chip and the quick replies. */
export function ComposerQuickRows({ suggestion, onSuggestion, replies, repliesDisabled, onReply }: ComposerQuickRowsProps) {
  const t = useT();
  return <>
    {/* no Tab key on a phone: the suggestion can be a chip there that fills the box, when Settings asks for it; a tap
        on the grey words in the box only focuses it, so the tap that starts the user's own reply never takes it */}
    {suggestion !== null && (
      <div className={`${COMPOSER_QUICK_CLS} composer-suggestion-row [@media(pointer:fine)]:hidden`}>
        <button type="button" className={COMPOSER_SUGGESTION_CLS} title={t("Use the suggestion")} onClick={onSuggestion}>
          <span aria-hidden="true">↹ </span>{suggestion}
        </button>
      </div>
    )}

    {replies.length > 0 && (
      <div className={COMPOSER_QUICK_CLS} role="group" aria-label={t("Quick replies")}>
        {replies.map((reply, index) => (
          <button
            key={`${index}:${reply}`}
            type="button"
            className={COMPOSER_QUICK_REPLY_CLS}
            title={t("Send “{reply}”", { reply })}
            disabled={repliesDisabled}
            onClick={() => onReply(reply)}
          >
            {reply}
          </button>
        ))}
      </div>
    )}
  </>;
}

export interface ComposerLeftControlsProps {
  viewOnly: boolean;
  connected: boolean;
  uploading: boolean;
  onPick: (files: File[]) => void;
  onAttach: (openPicker: () => void) => void;
  pasteSendShown: boolean;
  pasteReading: boolean;
  pasteSendDisabled: boolean;
  onPasteSend: () => void;
  dictation: ReturnType<typeof useDictation>;
  paneId: string;
  agent: string | null;
  kind: string | null;
  backgroundTasks: number;
  plan: PlanSummary | null;
  agentStatus: AgentStatus | undefined;
  backgroundWait: boolean;
}

/** The card's last row, left of the status: attach, paste and send, the microphone, background tasks and the agent's own panels. */
export function ComposerLeftControls({
  viewOnly, connected, uploading, onPick, onAttach, pasteSendShown, pasteReading, pasteSendDisabled, onPasteSend, dictation,
  paneId, agent, kind, backgroundTasks, plan, agentStatus, backgroundWait,
}: ComposerLeftControlsProps) {
  const t = useT();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  return (
    <div className={COMPOSER_CONTROLS_LEFT_CLS}>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const picked = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          onPick(picked);
        }}
      />
      <button
        type="button"
        className={`${COMPOSER_ICON_BTN_CLS} composer-attach`}
        aria-label={t("Attach files")}
        title={t("Attach files")}
        disabled={viewOnly || !connected || uploading}
        onClick={() => onAttach(() => fileInputRef.current?.click())}
      >
        <Plus aria-hidden="true" />
      </button>
      {/* only once this device turned it on (Settings → Chat → Composer): the composer's row stays minimal */}
      {pasteSendShown && (
        <button
          type="button"
          className={`${COMPOSER_ICON_BTN_CLS} composer-paste-send`}
          aria-label={t("Paste and send")}
          title={t("Paste and send")}
          aria-busy={pasteReading || undefined}
          disabled={pasteSendDisabled}
          onPointerDown={(event) => event.preventDefault()}
          onClick={onPasteSend}
        >
          <ClipboardPaste aria-hidden="true" />
        </button>
      )}
      {dictation.shown && <MicButton dictation={dictation} disabled={viewOnly} />}
      <BackgroundTasks paneId={paneId} count={backgroundTasks} omo={kind === "omo"} subagents={kind === "claude" || kind === "opencode" || isTaskAgent(kind)} plan={plan} agentStatus={agentStatus} backgroundWait={backgroundWait} />
      {agent === "claude" && <Artifacts paneId={paneId} status={agentStatus} />}
      {agent === "omp" && <OmpBtw paneId={paneId} />}
    </div>
  );
}

export interface ComposerSendStopProps {
  /** Send, or Stop while the agent works and nothing waits to go */
  sendShown: boolean;
  sending: boolean;
  stopDisabled: boolean;
  sendDisabled: boolean;
  onStop: () => void;
  onSend: () => void;
}

/** The card's last row, right of the status: Send, or Stop in the same place. */
export function ComposerSendStop({ sendShown, sending, stopDisabled, sendDisabled, onStop, onSend }: ComposerSendStopProps) {
  const t = useT();
  return (
    <div className={COMPOSER_CONTROLS_RIGHT_CLS}>
      {!sendShown ? (
        <button
          type="button"
          className={COMPOSER_STOP_CLS}
          aria-label={t("Stop agent")}
          title={t("Stop agent")}
          disabled={stopDisabled}
          // focus stays in the text box, as for Send: this button turns into a disabled Send in
          // the same node when the turn stops, and a focused node that is disabled drops focus
          onPointerDown={(event) => event.preventDefault()}
          onClick={onStop}
        >
          <Square aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          className={sending ? COMPOSER_SEND_BUSY_CLS : COMPOSER_SEND_IDLE_CLS}
          aria-label={t("Send message")}
          title={sending ? t("Sending…") : t("Send message")}
          aria-busy={sending || undefined}
          disabled={sendDisabled}
          // focus stays in the text box: leaving it closes the soft keyboard and moves the button
          // out from under the tap before the click lands
          onPointerDown={(event) => event.preventDefault()}
          onClick={onSend}
        >
          {sending ? <LoaderCircle className="composer-send-progress" aria-hidden="true" /> : <ArrowUp aria-hidden="true" />}
        </button>
      )}
    </div>
  );
}

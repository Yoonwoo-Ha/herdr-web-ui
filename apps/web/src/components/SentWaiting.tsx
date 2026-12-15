import { useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { CircleAlert, Clock, X } from "lucide-react";

import type { ConversationPart } from "../../../../packages/protocol/protocol.ts";
import { agentDisplayLabel } from "../lib/compose.ts";
import { useT } from "../lib/i18n.ts";
import { agentName } from "../lib/runtimeMove.ts";
import { shouldFoldUserMessage } from "../lib/userMessageFold.ts";
import { ChatPaneContext, ImageGallery, useUserImages } from "./ChatWork.tsx";
import {
  CHAT_BUBBLE_BODY_CAPPED_CLS,
  CHAT_BUBBLE_WAITING_CLS,
  CHAT_META_BTN_CLS,
  CHAT_OUTCOME_ACTION_CLS,
  CHAT_TURN_META_WAITING_CLS,
  CHAT_TURN_USER_CLS,
  CHAT_USER_ROW_CLS,
  CHAT_USER_ROW_META_CLS,
} from "./chatClasses.ts";
import { ImageChip } from "./Markdown.tsx";
import { clearMachineWaitingSends, currentWaitingSends, dismissWaitingSend, expireWaitingSends, markUnanswered, restingSince, subscribeWaitingSends, WAITING_HINT_MS, WAITING_SEND_MS, WAITING_STUCK_MS, waitingKey, type WaitingSend } from "../lib/sentWaiting.ts";

/**
 * The sends this browser made to a pane that its transcript does not hold yet. A lost connection
 * lets the PC's go, before paint: what became of them is the transcript's to say once it is read
 * again, and nothing is sent again.
 */
export function useWaitingSends(machineId: string, paneId: string, connected: boolean): readonly WaitingSend[] {
  const key = waitingKey(machineId, paneId);
  useLayoutEffect(() => {
    if (!connected) clearMachineWaitingSends(machineId);
  }, [connected, machineId]);
  return useSyncExternalStore(subscribeWaitingSends, () => currentWaitingSends(key));
}

const NO_PARTS: ConversationPart[] = [];

/**
 * What the user sent, as its turn will draw it (ChatTurn.tsx): the images it names above, drawn at once from
 * this page's own copy, and its words with their chips, so the turn takes its place without a jump.
 */
function SentMessage({ text, capped = false, waiting = false, children }: { text: string; capped?: boolean; waiting?: boolean; children?: ReactNode }) {
  const { images, inline, words } = useUserImages(useContext(ChatPaneContext) ?? "", NO_PARTS, text);
  const rowCls = waiting
    ? `${CHAT_USER_ROW_CLS} [@media(pointer:coarse)]:flex-row-reverse [@media(pointer:coarse)]:justify-start [@media(pointer:coarse)]:gap-[var(--space-2)]`
    : CHAT_USER_ROW_CLS;
  const bubbleCls = `${CHAT_BUBBLE_WAITING_CLS}${capped ? " is-capped" : ""}${waiting ? " [@media(pointer:coarse)]:shrink-0" : ""}`;
  return <>
    {images.length > 0 && <ImageGallery images={images} className="chat-user-images" numbered />}
    <div className={rowCls}>
      {words && <div className={bubbleCls}><div className={`chat-bubble-body${capped ? ` ${CHAT_BUBBLE_BODY_CAPPED_CLS}` : ""}`}>
        {inline === null ? text : inline.split(inline.source).map((piece, index) => typeof piece === "string" ? piece : <ImageChip key={index} mention={piece} onOpen={inline.open} />)}
      </div></div>}
      {children}
    </div>
  </>;
}

export function SentWaitingList({ sends, paneKey, resting = false, agent = null, onOpenTerminal }: {
  sends: readonly WaitingSend[]; paneKey?: string; resting?: boolean; agent?: string | null; onOpenTerminal?: (() => void) | undefined;
}) {
  const t = useT();
  const [now, setNow] = useState(Date.now);
  const watching = paneKey !== undefined && resting;
  const nextHint = sends.reduce((soonest, send) => {
    const hint = send.at + WAITING_HINT_MS;
    const due = send.unanswered === true || paneKey === undefined || hint > now ? hint
      : watching && send.at + WAITING_SEND_MS > now ? send.at + WAITING_SEND_MS : send.at + WAITING_STUCK_MS;
    return due > now && due < soonest ? due : soonest;
  }, Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    if (paneKey === undefined) return;
    restingSince(paneKey, resting ? Date.now() : null);
    return () => { restingSince(paneKey, null); };
  }, [paneKey, resting]);
  useEffect(() => {
    if (paneKey === undefined) return;
    markUnanswered(paneKey);
    expireWaitingSends(paneKey);
  }, [paneKey, resting, now]);
  useEffect(() => {
    if (nextHint === Number.POSITIVE_INFINITY) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, nextHint - Date.now()));
    return () => clearTimeout(timer);
  }, [nextHint]);
  const late = t("Sent · waiting for the agent's next turn");
  const name = agent === null ? null : agentName(agent) === agent ? agentDisplayLabel(agent) : agentName(agent);
  const unanswered = name === null ? t("Not in the conversation. If the agent showed an error, it is in the terminal.")
    : t("Not in the conversation. If {agent} showed an error, it is in the terminal.", { agent: name });
  return <div className="chat-sent-waiting-list flex flex-col self-stretch">
    {sends.map((send) => {
      const capped = shouldFoldUserMessage(send.text);
      if (send.unanswered === true) return <div key={send.id} className={`${CHAT_TURN_USER_CLS} chat-turn-unanswered`} data-unanswered-send={send.id}>
        <SentMessage text={send.text} />
        <p className="chat-unanswered-note flex flex-wrap items-center justify-end gap-[var(--space-2)] m-0 text-text-dim text-[length:var(--chat-fs-xs)]"><span className="chat-unanswered-words text-end [&>svg]:w-[1em] [&>svg]:h-[1em] [&>svg]:me-[var(--space-1)] [&>svg]:align-[-0.125em] [&>svg]:text-status-blocked"><CircleAlert aria-hidden="true" />{unanswered}</span>
          {onOpenTerminal && <button type="button" className={CHAT_OUTCOME_ACTION_CLS} onClick={onOpenTerminal}>{t("Open Terminal")}</button>}
          {paneKey !== undefined && <button type="button" className={`${CHAT_META_BTN_CLS} chat-unanswered-dismiss`} aria-label={t("Dismiss")} title={t("Dismiss")} onClick={() => dismissWaitingSend(paneKey, send.id)}><X aria-hidden="true" /></button>}
        </p>
      </div>;
      return <div key={send.id} className={`${CHAT_TURN_USER_CLS} chat-turn-waiting`} data-timed-send={send.timing === undefined ? undefined : send.id}>
        <SentMessage text={send.text} capped={capped} waiting>
          {now - send.at >= WAITING_HINT_MS && <div className={`${CHAT_TURN_META_WAITING_CLS} ${CHAT_USER_ROW_META_CLS}`}>
            <span className="chat-sent-late inline-flex text-text-dim text-[length:var(--chat-fs-xs)] [&_svg]:w-[1em] [&_svg]:h-[1em]" role="img" aria-label={late} title={late}><Clock aria-hidden="true" /></span>
          </div>}
        </SentMessage>
      </div>;
    })}
  </div>;
}

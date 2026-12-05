import { useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { CircleAlert, Clock, X } from "lucide-react";

import type { ConversationPart } from "../../shared/protocol.ts";
import { agentDisplayLabel } from "../lib/compose.ts";
import { useT } from "../lib/i18n.ts";
import { agentName } from "../lib/runtimeMove.ts";
import { shouldFoldUserMessage } from "../lib/userMessageFold.ts";
import { ChatPaneContext, ImageGallery, useUserImages } from "./ChatWork.tsx";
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
function SentMessage({ text, capped = false, children }: { text: string; capped?: boolean; children?: ReactNode }) {
  const { images, inline, words } = useUserImages(useContext(ChatPaneContext) ?? "", NO_PARTS, text);
  return <>
    {images.length > 0 && <ImageGallery images={images} className="chat-user-images" numbered />}
    <div className="chat-user-row">
      {words && <div className={capped ? "chat-bubble is-capped" : "chat-bubble"}><div className="chat-bubble-body">
        {inline === null ? text : inline.split(inline.source).map((piece, index) => typeof piece === "string" ? piece : <ImageChip key={index} mention={piece} onOpen={inline.open} />)}
      </div></div>}
      {children}
    </div>
  </>;
}

export function SentWaitingList({ sends, paneKey, resting = false, agent = null, onOpenTerminal }: {
  sends: readonly WaitingSend[]; paneKey?: string; resting?: boolean; agent?: string | null; onOpenTerminal?: () => void;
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
  return <div className="chat-sent-waiting-list">
    {sends.map((send) => {
      const capped = shouldFoldUserMessage(send.text);
      if (send.unanswered === true) return <div key={send.id} className="chat-turn chat-turn-user chat-turn-unanswered" data-unanswered-send={send.id}>
        <SentMessage text={send.text} />
        <p className="chat-unanswered-note"><span className="chat-unanswered-words"><CircleAlert aria-hidden="true" />{unanswered}</span>
          {onOpenTerminal && <button type="button" className="chat-outcome-action" onClick={onOpenTerminal}>{t("Open Terminal")}</button>}
          {paneKey !== undefined && <button type="button" className="chat-meta-btn chat-unanswered-dismiss" aria-label={t("Dismiss")} title={t("Dismiss")} onClick={() => dismissWaitingSend(paneKey, send.id)}><X aria-hidden="true" /></button>}
        </p>
      </div>;
      return <div key={send.id} className="chat-turn chat-turn-user chat-turn-waiting" data-timed-send={send.timing === undefined ? undefined : send.id}>
        <SentMessage text={send.text} capped={capped}>
          {now - send.at >= WAITING_HINT_MS && <div className="chat-turn-meta">
            <span className="chat-sent-late" role="img" aria-label={late} title={late}><Clock aria-hidden="true" /></span>
          </div>}
        </SentMessage>
      </div>;
    })}
  </div>;
}

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { WAITING_SEND_MS, type WaitingSend, type settleWaitingSends } from "../lib/sentWaiting.ts";
import { turnRevision } from "../lib/turnRevision.ts";

interface ReplyWait {
  scope: string;
  send: WaitingSend;
  recorded: string | null;
  /** `undefined` until the first loaded snapshot establishes a baseline tail; `null` when that snapshot was empty. */
  beforeTail: string | null | undefined;
}

// Consumed or cancelled receipts stay dismissed across ChatView remounts (e.g. pane switches)
// without retaining references once sentWaiting drops them.
const dismissed = new WeakSet<WaitingSend>();

function latestPendingSend(sends: readonly WaitingSend[]): WaitingSend | undefined {
  for (let i = sends.length - 1; i >= 0; i--) {
    const send = sends[i]!;
    if (send.unanswered !== true && !dismissed.has(send)) return send;
  }
  return undefined;
}

/** A confirmed send stays waiting while its provisional bubble becomes Hermes's recorded user turn. */
export function useHermesReplyWait({ scope, enabled, loaded = true, sends, matches, tail }: {
  scope: string;
  enabled: boolean;
  loaded?: boolean;
  sends: readonly WaitingSend[];
  matches: RefObject<ReturnType<typeof settleWaitingSends>>;
  tail: ConversationTurn | undefined;
}): boolean {
  const seen = useRef(0);
  const [wait, setWait] = useState<ReplyWait | null>(null);

  useLayoutEffect(() => {
    const latest = latestPendingSend(sends);
    const fresh = latest !== undefined && latest.id > seen.current;
    if (fresh) {
      seen.current = latest.id;
      if (wait !== null && wait.send !== latest) dismissed.add(wait.send);
      for (const send of sends) if (send !== latest && send.id < latest.id) dismissed.add(send);
    }
    const tailKey = tail === undefined ? null : turnRevision(tail, true);
    let next = fresh ? { scope, send: latest, recorded: null, beforeTail: loaded ? tailKey : undefined } : wait;
    if (next !== null) {
      const match = matches.current?.get(next.send);
      const tailRevision = tail?.role === "user" ? tailKey : null;
      const recorded = match !== undefined && match === tail ? tailRevision : next.recorded;
      const beforeTail = next.beforeTail === undefined && loaded ? tailKey : next.beforeTail;
      const newAssistantReply = recorded === null && loaded && beforeTail !== undefined && tail?.role === "assistant" && tailKey !== beforeTail;
      const awaiting = match !== undefined ? match === tail : recorded === null
        ? sends.includes(next.send) && next.send.unanswered !== true && !newAssistantReply
        : tailRevision === recorded;
      if (!enabled || next.scope !== scope || !awaiting || Date.now() >= next.send.at + WAITING_SEND_MS) {
        dismissed.add(next.send);
        next = null;
      } else if (recorded !== next.recorded || beforeTail !== next.beforeTail) {
        next = { ...next, recorded, beforeTail };
      }
    }
    if (next !== wait) setWait(next);
  }, [enabled, loaded, matches, scope, sends, tail, wait]);

  useLayoutEffect(() => {
    if (wait === null) return;
    const timer = window.setTimeout(() => {
      dismissed.add(wait.send);
      setWait(null);
    }, Math.max(0, wait.send.at + WAITING_SEND_MS - Date.now()));
    return () => window.clearTimeout(timer);
  }, [wait]);

  return enabled && wait?.scope === scope;
}

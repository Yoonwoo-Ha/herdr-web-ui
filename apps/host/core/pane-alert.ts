/**
 * What web push hears of a pane's status. An agent that handed a web page over to its person (browser-control.ts) is at rest, and no status says that
 * it asks: web push hears it as any agent that waits for an answer. The pages are told nothing here.
 */
import { isAgentBusy } from "../../../packages/protocol/agent-status.ts";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import type { CardWaits } from "../panes/card-waits.ts";
import type { PushService } from "../services/notify/push-payload.ts";

export type PaneAlert = ReturnType<typeof createPaneAlert>;

export function createPaneAlert({ push, logPushError, display, cards, asking }: {
  push: Pick<PushService, "onStatus" | "closed" | "assume">;
  logPushError: (error: unknown) => void;
  /** the status as it is shown: a turn that failed is none that finished */
  display: (paneId: string, status: AgentStatus) => AgentStatus;
  /** the prompts read from the screens now: a replaced runtime has others */
  cards: () => Pick<CardWaits, "alerted">;
  /** whether a question card waits in the pane */
  asking: (paneId: string) => boolean;
}) {
  /** panes whose agent stopped at a prompt of its own beside its waiting question card: one more question, told as such */
  const prompted = new Set<string>();
  /** What web push hears of a pane whose agent told `reported`. */
  const hears = (paneId: string, reported: AgentStatus): AgentStatus => asking(paneId) ? "blocked" : cards().alerted(paneId, reported);
  const alert = (paneId: string, status: AgentStatus): void => {
    const reported = display(paneId, status);
    if (!asking(paneId) || cards().alerted(paneId, reported) !== "blocked") prompted.delete(paneId);
    else if (!prompted.has(paneId)) {
      prompted.add(paneId);
      push.onStatus(paneId, "working", "local", reported).catch(logPushError);
    }
    push.onStatus(paneId, hears(paneId, reported), "local", reported).catch(logPushError);
  };
  /**
   * A question card began to wait in the pane, whose agent told `told`, or stopped. Each is a question of its own, also
   * beside another: push hears the agent's own status between the two, or that it works on where that is a prompt of its
   * own. The end tells nothing: the person was there, or the agent works on.
   */
  const askChanged = (paneId: string, waiting: boolean, told: AgentStatus): void => {
    if (waiting) push.onStatus(paneId, told === "blocked" ? "working" : told, "local", told).catch(logPushError);
    if (waiting || asking(paneId) || isAgentBusy(cards().alerted(paneId, told))) { alert(paneId, told); return; }
    push.closed(paneId);
    push.assume(paneId, told);
  };
  const moved = (from: string, to: string): void => { if (prompted.delete(from)) prompted.add(to); };
  /** The runtime was replaced, and its pane IDs name others now. */
  const reset = (): void => { prompted.clear(); };
  return Object.assign(alert, { hears, asking, askChanged, moved, reset });
}

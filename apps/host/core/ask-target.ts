/**
 * The conversation a question belongs to. A question waits for days, while a send's binding holds only as long as nothing
 * around it moves: it names the pane, and for Claude Code and Antigravity a token of this host's memory. So a question keeps
 * the conversation's own ID, and each send still goes with the full binding, verified again at that moment.
 */
import { boundConversation } from "../../../packages/protocol/live-session.ts";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { readAgyStore } from "../agents/agy/agy-store.ts";
import type { AskRoster } from "./asks.ts";
import { agentOf, pinTarget } from "./delegation-target.ts";

export interface AskTarget { readonly paneId: string; readonly binding: string; readonly conversation: string }

/** An Antigravity binding is a digest: its session is read before and after it, and one that changed in between is no target. */
const SESSION_BESIDE: Readonly<Record<string, (paneId: string) => Promise<string | undefined>>> = {
  agy: async (paneId) => (await readAgyStore({ agent: "agy", pane_id: paneId }))?.session,
};

export async function askTarget(snapshot: SessionSnapshot, paneId: string): Promise<(AskTarget & { readonly agent: string; readonly terminal: string }) | null> {
  const beside = SESSION_BESIDE[agentOf(snapshot, paneId) ?? ""];
  const before = await beside?.(paneId);
  const target = await pinTarget(snapshot, paneId);
  if (!target) return null;
  const { binding, terminal } = target.pin;
  const { agent } = target;
  if (!beside) return { paneId, binding, conversation: boundConversation(binding), agent, terminal };
  const session = await beside(paneId);
  return session === undefined || session !== before ? null : { paneId, binding, conversation: JSON.stringify([terminal, agent, session]), agent, terminal };
}

export const askRoster = ({ herdr_lifetime, panes }: Pick<SessionSnapshot, "herdr_lifetime" | "panes">): AskRoster =>
  ({ lifetime: herdr_lifetime, panes: new Map(panes.flatMap(({ terminal_id, pane_id }) => terminal_id ? [[terminal_id, pane_id] as const] : [])) });

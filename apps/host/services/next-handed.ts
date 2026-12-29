import { agentOf } from "../../../packages/agents/index.ts";
import type { Host } from "../../../packages/api/index.ts";
import type { Handed } from "../../../packages/wire/v1.ts";
import { DELEGATION_ENDED, type Delegation } from "../../../packages/protocol/delegation.ts";

/** What is asked of the book that keeps them (core/delegations.ts). */
interface Book { list(pane: string): Delegation[]; get(id: string): Delegation | undefined; cancel(id: string, by: string | undefined, takeBack: boolean): Promise<Delegation> }

const STATES: Record<Delegation["state"], Handed["state"]> = {
  sent: "sent", accepted: "sent", working: "runs", done: "done", failed: "failed", cancelled: "cancelled", released: "released", unknown: "ended",
};

/** The tasks that agents hand to each other, for the new screens. */
export const nextTasks = (book: Book): NonNullable<Host["tasks"]> => ({
  of: (pane) => book.list(pane).map(({ id, from, from_agent, to, to_agent, summary, state, waiting, created_at, updated_at }) => {
    const out = from === pane, agent = out ? to_agent : from_agent;
    return { id, out, pane: out ? to : from, agent: agent === null ? null : { id: agent, name: agentOf(agent)?.name ?? agent }, title: summary, state: waiting ? "asks" : STATES[state], began: created_at, ended: DELEGATION_ENDED.has(state) ? updated_at : null };
  }),
  async takeBack(pane, task) {
    if (book.get(task)?.from !== pane) return false;
    await book.cancel(task, undefined, false);
    return true;
  },
});

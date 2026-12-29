import { agentNamed } from "../../../packages/agents/index.ts";
import type { Host } from "../../../packages/api/index.ts";
import type { StoppedSessionsOutcome, StoppedSessionsResponse } from "../../../packages/protocol/stopped-sessions.ts";

type Answers = (restart: string, panes: readonly string[], access?: AbortSignal) => Promise<StoppedSessionsOutcome>;

const RESULTS = { started: "started", dismissed: "left", refused: "refused", unconfirmed: "unsure" } as const;

/** What a restart of the runtime stopped, for the new client (next/): from the one record both clients offer from. */
export const nextStopped = (service: { offers(): StoppedSessionsResponse; restore: Answers; dismiss: Answers }): NonNullable<Host["stopped"]> => ({
  offers() {
    const { restart, sessions } = service.offers();
    return restart === null ? undefined : { restart, panes: sessions.map(({ pane_id, agent, last_seen_at }) => ({ pane: pane_id, agent: agentNamed(agent), at: last_seen_at })) };
  },
  async again({ restart, do: what, panes }, access) {
    const { results } = await (what === "start" ? service.restore(restart, panes, access) : service.dismiss(restart, panes, access));
    return { panes: results.map(({ pane_id, outcome, error }) => ({ pane: pane_id, result: RESULTS[outcome], ...error && { why: error.message } })) };
  },
});

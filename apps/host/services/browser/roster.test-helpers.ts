/** Panes and rosters for tests of the browser panels, and the agents in them. */
import { boundConversation, sessionBinding } from "../../../../packages/protocol/live-session.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

export const pane = (pane_id: string, tab_id: string, terminal_id: string): HerdrPane => ({ pane_id, tab_id, terminal_id, workspace_id: "w1", agent_status: "idle", focused: false, revision: 0 });
export const roster = (panes: HerdrPane[], herdr_lifetime: string | undefined = "life-1"): SessionSnapshot =>
  ({ agents: [], layouts: [], panes, protocol: 1, tabs: [], version: "test", workspaces: [], ...(herdr_lifetime === undefined ? {} : { herdr_lifetime }) });
/** This PC with such a roster: null for one that is not read. */
export const pc = (panes: HerdrPane[] | null, herdr_lifetime?: string): Machine => ({ id: "local", name: "local", kind: "local", enabled: true, state: "connected", error: null, snapshot: panes && roster(panes, herdr_lifetime) });
/** An agent in a pane, in the conversation `value`, which this server has found itself by a `look`. */
export const talks = (value: string, agent: "claude" | "codex" = "claude", look = "look-1"): Partial<HerdrPane> => ({ agent, agent_session: { agent, kind: "id", source: `ovis:${agent}`, value, selection: look } });
/** What a server confirms itself: here all that is in the roster. */
export const conversation = async ({ panes }: SessionSnapshot, id: string): Promise<string | null> => {
  const known = sessionBinding(panes.find(({ pane_id }) => pane_id === id)!, "now");
  return known && boundConversation(known);
};

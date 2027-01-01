/** Who is in a pane of this PC, as its roster has it: whose page it is that they drive (browser-control.ts), and whom a person has let into their own Chrome (own-chromes.ts). */
import type { ControlAgent } from "../../../../packages/protocol/browser-control.ts";
import { boundConversation, sessionBinding } from "../../../../packages/protocol/live-session.ts";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";

/** A pane as the roster has it. */
export interface InPane {
  /** the agent's pane, or the one a person opened the page beside */
  agent: ControlAgent;
  /** the kind of agent that was in the pane then: another one that comes into it drives nothing */
  kind: string | undefined;
  /** the conversation that it was in, null where that is not known for sure */
  conversation: string | null;
  /** The same as the roster names it: this server's own look (browser-control.ts) may have another name for it. */
  named: string | null;
  /** the herdr that it was in: another one may give its terminal ID to another pane */
  lifetime?: string | undefined;
  /** whether the kept roster has shown this pane, or one read for it no longer does (`asksAnew`): until then the kept one may be behind, and proves nothing */
  rosterSeen: boolean;
}

export const sameAgent = (a: ControlAgent, b: ControlAgent): boolean =>
  a.terminal_id !== undefined && b.terminal_id !== undefined && a.terminal_id === b.terminal_id;
export const terminalOf = ({ terminal_id, pane_id }: ControlAgent): string => terminal_id ?? pane_id;
export const agentIn = ({ tab_id, pane_id, terminal_id }: HerdrPane): ControlAgent => ({ tab_id, pane_id, ...(terminal_id ? { terminal_id } : {}) });
export const inPane = (pane: HerdrPane, rosterSeen = true): InPane => {
  const known = sessionBinding(pane, "now"), named = known && boundConversation(known);
  return { agent: agentIn(pane), kind: pane.agent ?? undefined, conversation: named, named, rosterSeen };
};

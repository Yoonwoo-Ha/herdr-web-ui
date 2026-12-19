/**
 * The target of a delegated task, pinned once on the host that runs it: the conversation binding a send to that pane
 * must still match (the same facts sessions.list gives an SDK: the host's own check for Claude Code, Antigravity and Pi, the
 * runtime's report for Codex), the terminal and the agent's process in front. Only agents whose plain Chat text can be
 * bound to one conversation take a task; any other is refused before anything is recorded or sent.
 */
import { sidebarAgents } from "../../../packages/protocol/agent-roster.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { paneProcessInfo } from "../herdr/client.ts";
import { agentProcessInFront } from "../panes/agent-process.ts";
import type { DelegationPin } from "./delegations.ts";
import { confirmedTargets } from "./session-targets.ts";

/**
 * The agents whose plain Chat text takes a session target (pending-frames.ts matchesTarget, the Pi branch). OpenCode's
 * driver binds commands to a session, not plain text (composer.ts). Agy uses its live process and visit.
 */
const BOUND_SENDS: ReadonlySet<string> = new Set(["codex", "claude", "pi", "agy"]);

export interface PinnedTarget {
  readonly pin: DelegationPin;
  /** the roster's name for the agent, as Chat shows it */
  readonly agent: string;
  readonly status: string;
}

/** The pane's target now, or null when it has none a task can be bound to. */
export async function pinTarget(snapshot: SessionSnapshot, paneId: string): Promise<PinnedTarget | null> {
  const row = sidebarAgents(snapshot).find(({ pane }) => pane.pane_id === paneId);
  const agent = row?.canonicalAgent ?? null;
  const pane = row?.pane;
  if (!pane || agent === null || !BOUND_SENDS.has(agent) || !pane.agent || !pane.terminal_id) return null;
  const binding = agent !== "codex" ? (await confirmedTargets({ ...snapshot, panes: [pane] }))[paneId] : sessionBinding(pane, snapshot.herdr_lifetime);
  if (!binding) return null;
  const front = agentProcessInFront(await paneProcessInfo(paneId).catch(() => undefined), pane.agent);
  return { pin: { binding, terminal: pane.terminal_id, agent: pane.agent, pid: front?.pid ?? null }, agent, status: pane.agent_status };
}

export function agentOf(snapshot: SessionSnapshot, paneId: string): string | null {
  return sidebarAgents(snapshot).find(({ pane }) => pane.pane_id === paneId)?.canonicalAgent ?? null;
}

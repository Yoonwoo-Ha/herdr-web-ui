/**
 * The target of a delegated task, pinned once on the host that runs it: the conversation binding a send to that pane
 * must still match (the same facts sessions.list gives an SDK: the host's own check for Claude Code, Antigravity and Pi, the
 * runtime's report for Codex), the terminal and the agent's process in front. Only agents whose plain Chat text can be
 * bound to one conversation take a task; any other is refused before anything is recorded or sent.
 */
import { sidebarAgents } from "../../../packages/protocol/agent-roster.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { codexProcessesOf } from "../agents/codex/codex-processes.ts";
import { paneProcessInfo } from "../herdr/client.ts";
import { agentProcessInFront } from "../panes/agent-process.ts";
import { exitedUnreaped } from "../platform/process-owner.ts";
import { processAlive, processStartIdentity, processStartUpperBound } from "../platform/process-start.ts";
import { descendantProcesses, windowsProcessStarted, windowsProcessTable } from "../platform/windows-processes.ts";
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

/** One run of an agent: its pid, what tells it from a later process with that pid, and a time it had begun by. */
export interface AgentRun { readonly pid: number; readonly start: number | null; readonly begunBy: number | null }

/** The agent's process in front of the pane. `null`: only other programs are there. `undefined`: the read says nothing. */
export async function agentInFront(paneId: string, agent: string, pid?: number, platform = process.platform, table = windowsProcessTable): Promise<AgentRun | null | undefined> {
  const info = await paneProcessInfo(paneId).catch(() => null);
  if (!info) return undefined;
  let listed: { pid: number; name: string; argv?: string[] | null }[] = info.foreground_processes ?? [];
  if (platform === "win32" && info.shell_pid && !info.other_machine) {
    // Windows has no foreground group: the runtime can name the pane's shell alone, and the agent runs below it
    const rows = await table().catch(() => null);
    if (!rows?.length) return undefined;
    listed = [...listed, ...descendantProcesses(rows, info.shell_pid).map(row => ({ ...row, name: "" }))];
  } else if (!listed.length && agent === "codex") {
    // herdr-core on Linux names no process for a Codex that keeps other programs from reading it
    const codex = await codexProcessesOf(paneId, info).catch(() => null);
    listed = (codex?.list ?? []).map(row => ({ pid: row.pid, name: agent }));
  }
  if (!listed.length) return undefined;
  const front = agentProcessInFront({ ...info, foreground_processes: listed }, agent, pid);
  if (!front) return null;
  const started = windowsProcessStarted(front.pid);
  return { pid: front.pid, start: started ?? processStartIdentity(front.pid), begunBy: started ?? processStartUpperBound(front.pid) };
}

/** The pane's target now, or null when it has none a task can be bound to. */
export async function pinTarget(snapshot: SessionSnapshot, paneId: string): Promise<PinnedTarget | null> {
  const row = sidebarAgents(snapshot).find(({ pane }) => pane.pane_id === paneId);
  const agent = row?.canonicalAgent ?? null;
  const pane = row?.pane;
  if (!pane || agent === null || !BOUND_SENDS.has(agent) || !pane.agent || !pane.terminal_id) return null;
  const binding = agent !== "codex" ? (await confirmedTargets({ ...snapshot, panes: [pane] }))[paneId] : sessionBinding(pane, snapshot.herdr_lifetime);
  if (!binding) return null;
  const run = await agentInFront(paneId, pane.agent);
  return { pin: { binding, terminal: pane.terminal_id, agent: pane.agent, pid: run?.pid ?? null, start: run?.start ?? null }, agent, status: pane.agent_status };
}

/**
 * Whether the very process `pin` names still runs. A process that has ended and is not reaped yet runs no more, and one
 * with another start only took the number over. `undefined`: this PC cannot tell, as for an agent on another PC.
 */
export function workerRuns({ pid, start }: DelegationPin): boolean | undefined {
  if (pid === null || start === null) return undefined;
  if (!processAlive(pid) || exitedUnreaped(pid)) return false;
  const now = windowsProcessStarted(pid) ?? processStartIdentity(pid);
  return now === null ? undefined : now === start;
}

/**
 * Whether two bindings name one conversation in one terminal, whatever pane ID, process and branch each was read with.
 * Agy's names the visit of its process, not the conversation: `undefined`.
 */
function sameConversation(a: string, b: string): boolean | undefined {
  const named = (binding: string): string | null => {
    try {
      const [lifetime, , occupant] = JSON.parse(binding) as [string, string, string];
      const [terminal, , key] = JSON.parse(occupant) as [string, string, string];
      const [agent, kind, , value] = JSON.parse(key) as string[];
      return JSON.stringify([lifetime, terminal, agent, kind, value]);
    } catch { return null; }
  };
  const before = named(a), now = named(b);
  return before === null || now === null ? undefined : before === now;
}

/**
 * Who has the terminal of a worker whose process ended (DelegationPorts.successor). Only a shell, another program or
 * another conversation there is nobody; an agent of its kind whose conversation is not confirmed proves nothing yet.
 */
export async function successorOf(snapshot: SessionSnapshot, pin: DelegationPin): Promise<DelegationPin | null | undefined> {
  const pane = snapshot.panes.find(({ terminal_id }) => terminal_id === pin.terminal);
  if (!pane) return undefined;
  const front = await agentInFront(pane.pane_id, pin.agent);
  if (!front) return front;
  const target = await pinTarget(snapshot, pane.pane_id);
  const same = target?.pin.agent === pin.agent ? sameConversation(pin.binding, target.pin.binding) : undefined;
  return same ? target!.pin : same === false ? null : undefined;
}

export function agentOf(snapshot: SessionSnapshot, paneId: string): string | null {
  return sidebarAgents(snapshot).find(({ pane }) => pane.pane_id === paneId)?.canonicalAgent ?? null;
}

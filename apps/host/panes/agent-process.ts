import { agentProcesses } from "./transcript-paths.ts";
import { codexProcessesOf } from "../agents/codex/codex-processes.ts";
import { paneProcessInfo, type ProcessInfo } from "../herdr/client.ts";
import { descendantProcesses, windowsProcessTable } from "../platform/windows-processes.ts";

type ForegroundProcess = NonNullable<ProcessInfo["foreground_processes"]>[number];

/**
 * `bound` (the process a send was bound to, or the one its launch reported) while herdr still lists it, else
 * `held` (the OmO process that holds a session, heldOmoProcess, which an argv-silent custom OmO is known by alone),
 * else the agent's own program (agentProcesses: its native binary before an interpreter or launcher running it),
 * else none. Never the shell.
 */
export function agentProcessInFront(info: ProcessInfo | null | undefined, agent: string | null | undefined, bound?: number | null, held?: number | null): ForegroundProcess | null {
  const foreground = info?.foreground_processes ?? [];
  const listed = (pid: number | null | undefined) => pid == null ? undefined : foreground.find((entry) => entry.pid === pid);
  return listed(bound) ?? listed(held) ?? (agent ? agentProcesses(foreground, agent)[0] ?? null : null);
}

/** The pane's shell and what runs in front of it, also where the runtime names less. `undefined`: the read says nothing. */
export async function processesInFront(paneId: string, agent: string | null | undefined, platform = process.platform, table = windowsProcessTable): Promise<ProcessInfo | undefined> {
  const info = await paneProcessInfo(paneId).catch(() => null);
  if (!info) return undefined;
  let listed: ForegroundProcess[] = info.foreground_processes ?? [];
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
  return listed.length ? { ...info, foreground_processes: listed } : undefined;
}

/**
 * The process a confirmed launch just put in front of the pane: the agent's own program, else the job it runs in (a
 * launcher of the person's own, which agentProcessInFront cannot name). Later on, another program can be that job.
 */
export function launchedInFront(info: ProcessInfo, agent: string | null | undefined): ForegroundProcess | null {
  const jobs = (info.foreground_processes ?? []).filter(({ pid }) => pid !== info.shell_pid);
  return agentProcessInFront(info, agent) ?? jobs.find(({ pid }) => pid === info.foreground_process_group_id) ?? jobs[0] ?? null;
}

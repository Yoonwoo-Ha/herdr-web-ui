import { terminalPlatform } from "../../../packages/hc/snapshot.ts";
import { paneFarProcesses, type ProcessInfo } from "../herdr/client.ts";
import { agentProcessInFront } from "../panes/agent-process.ts";
import { takesKeysOn } from "./keyed-paste.ts";
import { isKnownShellForeground } from "./target-guard.ts";

/**
 * The program in front of a pane on another PC that this PC's herdr-core reaches, for an agent that takes its text as keys
 * there (keyed-paste.ts). That PC's core names it with its pid, as this PC's core does for a Windows pane here, so the text
 * and its Enter are held to one program as they are here. The pid says nothing about the processes of this PC: it stands
 * under `far`, away from every reader that looks a pid up here. Codex's box alone is no proof: hc goes on calling a Codex
 * that was killed idle, and its box stays on the screen around the shell's new prompt.
 */

/** `processes` with what the pane's own PC names in front, asked only for a pane whose folder says Windows. */
export async function withFarProgram(paneId: string, agent: string | null, folder: string | null | undefined, processes: ProcessInfo | undefined): Promise<ProcessInfo | undefined> {
  if (!processes?.other_machine || !takesKeysOn(agent, "win32") || terminalPlatform(folder ?? undefined, "elsewhere") !== "windows") return processes;
  return { ...processes, far: await paneFarProcesses(paneId) };
}

/**
 * That program's pid; null where a shell is in front, or nothing is named; undefined for every other pane. A program of
 * another name may be what runs the agent (`wsl.exe`, `ssh.exe`, npm's `cmd.exe /c codex.cmd`), so it is held to by its pid
 * as on this PC, and the agent's empty box has to be on the screen.
 */
export function farPidOf(far: ProcessInfo["far"], agent: string | null): number | null | undefined {
  if (!far) return far;
  const own = agentProcessInFront(far, agent), front = far.foreground_processes?.[0];
  if (own || !front) return own?.pid ?? null;
  return front.pid === far.shell_pid || isKnownShellForeground(far, front.pid) ? null : front.pid;
}

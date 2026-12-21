import { OPENCODE_LAST_SEEN_SOURCE } from "../../../../packages/protocol/opencode-session.ts";
import { claudeForegroundSession, isClaudeProcess } from "../../agents/claude/claude-sessions.ts";
import { openRollouts } from "../../agents/codex/codex-processes.ts";
import { defaultCodexHome } from "../../agents/codex/codex-home.ts";
import { rolloutHeader } from "../../agents/codex/codex-rollout-paths.ts";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { userHome } from "../../../../packages/protocol/user-home.ts";
import { readAgyStore } from "../../agents/agy/agy-store.ts";
import { defaultOmoAgentDir, omoForegroundSession } from "../../agents/omo/omo.ts";
import { paneGet, paneProcessInfo } from "../../herdr/client.ts";

// Earlier sessions and the destination launcher both use the server's stores.
export function moveStore(agent: "agy" | "omo"): string {
  if (agent === "agy") return join(userHome(), ".gemini", "antigravity-cli");
  return process.env["OMO_CODING_AGENT_DIR"] || process.env["SENPI_CODING_AGENT_DIR"] || process.env["PI_CODING_AGENT_DIR"] || defaultOmoAgentDir(userHome());
}

export function sameStore(root: string, expected: string): boolean {
  try { return realpathSync(root) === realpathSync(expected); } catch { return false; }
}

/** The process holding this conversation now, on the source by default or the move's explicit destination socket. */
export async function resumedAgentPid(agent: "agy" | "omo", paneId: string, sessionId: string, socket?: string, expectedStore = moveStore(agent)): Promise<number | null> {
  if (agent === "agy") {
    const store = await readAgyStore({ pane_id: paneId, agent }, socket);
    return store?.session === sessionId && sameStore(store.root, expectedStore) ? store.pid : null;
  }
  try {
    const [pane, info] = await Promise.all([paneGet(paneId, socket), paneProcessInfo(paneId, socket)]);
    if (pane.pane_id !== paneId || info?.pane_id !== paneId || info.other_machine) return null;
    // A move has no preferred holder. Two holders in one job leave the visible session unclear.
    let owner: number | null = null;
    for (const entry of info.foreground_processes ?? []) {
      const held = await omoForegroundSession(pane, [entry]);
      if (held.state === "none") continue;
      if (owner !== null || held.state !== "held" || held.sessionId !== sessionId || !sameStore(held.agentDir, expectedStore)) return null;
      owner = held.pid;
    }
    return owner;
  } catch { return null; }
}

/** A launch argument is only a request. Check what the foreground process actually opened. */
export async function confirmedSessionPid(agent: string, paneId: string, id: string, socket?: string): Promise<number | null> {
  if (agent === "agy" || agent === "omo") return resumedAgentPid(agent, paneId, id, socket);
  const info = await paneProcessInfo(paneId, socket);
  if (!info || info.other_machine || info.pane_id !== paneId) return null;
  const front = info.foreground_processes ?? [];
  if (agent === "claude") {
    const active = front.filter(({ name, argv0, argv }) => isClaudeProcess({ name, argv0: argv0 ?? undefined, argv: argv ?? undefined }));
    return active.length === 1 && await claudeForegroundSession(active) === id ? active[0]!.pid : null;
  }
  if (agent === "codex") {
    const { open, complete, codexProcesses } = await openRollouts(paneId, defaultCodexHome(), info);
    if (!complete || open.size !== 1 || codexProcesses.length !== 1) return null;
    const [path] = open;
    return path && rolloutHeader(path)?.["id"] === id ? codexProcesses[0]!.pid : null;
  }
  const pane = await paneGet(paneId, socket);
  const session = pane.agent_session;
  return pane.pane_id === paneId && pane.agent === agent && session?.agent === agent && session.kind === "id" && session.value === id
    && session.source !== OPENCODE_LAST_SEEN_SOURCE && front.length === 1 ? front[0]!.pid : null;
}

export async function confirmReopened(paneId: string, session: string, agent: string, socket?: string): Promise<boolean> {
  let seen: { pid: number; at: number } | null = null;
  for (const deadline = Date.now() + 20_000; Date.now() < deadline;) {
    const pid = await confirmedSessionPid(agent, paneId, session, socket).catch(() => null);
    if (!pid) {
      if (seen !== null) return false;
    } else if (seen === null) {
      seen = { pid, at: Date.now() };
    } else if (seen.pid !== pid) return false;
    else if (Date.now() - seen.at >= 3_000) return true;
    await Bun.sleep(250);
  }
  return false;
}

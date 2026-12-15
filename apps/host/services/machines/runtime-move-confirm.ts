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

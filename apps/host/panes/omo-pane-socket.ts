import { samePaneSession } from "../../../packages/protocol/live-session.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { omoControlSocket } from "../agents/omo/omo-control.ts";
import { paneGet } from "../herdr/client.ts";
import { paneProcessRoots } from "./transcript-paths.ts";

/**
 * The control socket of the OmO process `pane` runs (omo-control.ts), while herdr still reports the pane's terminal and
 * session as `pane` says them; null otherwise.
 */
export async function omoPaneSocket(pane: HerdrPane): Promise<string | null> {
  const roots = await paneProcessRoots(pane.pane_id, "omo");
  const agentDir = roots.omo?.agentDir;
  const socket = roots.pid !== null && agentDir ? omoControlSocket(roots.pid, agentDir) : null;
  if (socket === null) return null;
  // a pane herdr cannot name now is no pane to send to: no socket, as if none were found
  const now = await paneGet(pane.pane_id).catch(() => null);
  return samePaneSession(pane, now) ? socket : null;
}

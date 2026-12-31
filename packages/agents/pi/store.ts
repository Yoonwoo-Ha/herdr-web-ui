import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Running } from "../agent.ts";
import { homeIn, toldTo } from "../homes.ts";

/** The person's folder as the Pi of a pane finds it, the one that it keeps all in, and that of its conversations. It goes by those that it was given, which may begin with `~` or be an address as a browser has one. */
export async function placeOf({ folder, processes: [front] }: Pick<Running, "folder" | "processes">): Promise<{ home: string; agent: string; sessions: string }> {
  const told = await toldTo(front), home = homeIn(told);
  const at = (given: string): string => {
    let path = given.replace(/^~(?=[\\/]|$)/, () => home);
    if (/^file:\/\//.test(path)) try { path = fileURLToPath(path); } catch { /* Pi starts with no address of another PC */ }
    return resolve(folder, path);
  };
  const agent = at(told("PI_CODING_AGENT_DIR") || join(home, ".pi", "agent")), sessions = told("PI_CODING_AGENT_SESSION_DIR");
  return { home, agent, sessions: sessions ? at(sessions) : join(agent, "sessions") };
}

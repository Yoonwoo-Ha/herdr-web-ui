import { join, resolve } from "node:path";
import type { Running } from "../agent.ts";
import { homeIn, type Surroundings, toldTo } from "../homes.ts";

/** The first of these that OmO was given is the folder it keeps all in, or the usual one where that is empty. */
const MOVED = ["OMO_CODING_AGENT_DIR", "SENPI_CODING_AGENT_DIR", "PI_CODING_AGENT_DIR"];
/** What the OmO of a pane was told, the person's folder as it finds that, and the one that it keeps all in. */
export async function placeOf({ folder, processes: [front] }: Pick<Running, "folder" | "processes">): Promise<{ told: Surroundings; home: string; agent: string }> {
  const told = await toldTo(front), home = homeIn(told), agent = MOVED.map(told).find((given) => given !== undefined) || join(home, ".omo", "agent");
  return { told, home, agent: resolve(folder, agent.replace(/^~(?=[\\/]|$)/, () => home)) };
}

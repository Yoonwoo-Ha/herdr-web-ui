import { setTimeout as after } from "node:timers/promises";
import type { Launched, Runtime } from "./collies.ts";

/** 6 s in all. */
const TRIES = 40;
const GAP_MS = 150;

/**
 * The process a launch started, as soon as it stands in front of its pane: Herdr 1 answers while the shell still runs its
 * startup file, and a helper of that file is gone a moment later. So the job there counts only when no agent came, as with a
 * launcher that names none.
 */
export async function launchedAgent(runtime: Runtime, paneId: string, tries = TRIES, gapMs = GAP_MS): Promise<Launched | null> {
  for (let tried = 1; tried <= tries; tried += 1) {
    if (tried > 1) await after(gapMs);
    const roster = await runtime.roster().catch(() => null);
    const pane = roster?.panes.find((candidate) => candidate.pane_id === paneId);
    const front = pane && await runtime.front(pane);
    const pid = front?.agent ?? (tried === tries ? front?.job : null);
    if (roster && pane && pid != null) return { roster, pane, pid };
  }
  return null;
}

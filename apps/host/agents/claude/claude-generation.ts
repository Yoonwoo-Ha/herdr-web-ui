import { withCheck } from "../../herdr/channel.ts";
import { HerdrError } from "../../herdr/client.ts";

/** A read of the pane's Claude that ended after another one and tells something else: which of the two is newer is not known. */
class ClaudeReadOvertaken extends HerdrError {
  constructor() {
    super("cancelled", "Claude selection changed during the foreground read");
    withCheck(this, "claude-read-overtaken");
  }
}

/**
 * `read`, made anew when another read of the same Claude overtook it, three times in all: for a roster and a send's own
 * checks, which ask what is in front now. `again`: take nothing over from before the first read. Not for a check that
 * holds a hook, a card or a key to the conversation it began in: an overtaken read may have seen another one there.
 */
export async function unlessOvertaken<T>(read: (again: boolean) => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try { return await read(tries > 1); }
    catch (error) { if (tries === 3 || !(error instanceof ClaudeReadOvertaken)) throw error; }
  }
}

export interface ClaudeChoice {
  readonly pid: number;
  readonly value: string;
  readonly selection: string;
}

interface ObservationSlot {
  reads: number;
  since: number;
  choice: ClaudeChoice | null;
  choiceEpoch: number;
  latestStart: number;
  clearedAt: number;
  clearedReads: number;
}

let observationEpoch = 0;
const observations = new Map<string, ObservationSlot>();

export function claudeObservationEpoch(): number {
  return observationEpoch;
}

export function observeClaude(paneId: string) {
  const startedEpoch = ++observationEpoch;
  let slot = observations.get(paneId);
  if (slot === undefined) {
    slot = { reads: 0, since: 0, choice: null, choiceEpoch: 0, latestStart: startedEpoch, clearedAt: 0, clearedReads: 0 };
    observations.set(paneId, slot);
  } else {
    slot.latestStart = startedEpoch;
  }
  const started = slot.reads;
  return (pid: number | undefined, value: string | null): ClaudeChoice | null => {
    const current = slot.choice;
    const same = current === null ? pid === undefined || !value : current.pid === pid && current.value === value;
    const base = startedEpoch > slot.clearedAt ? Math.max(started, slot.clearedReads) : started;
    const uninterrupted = base === slot.reads || (same && slot.since <= base + 1);
    if (observations.get(paneId) !== slot || startedEpoch <= slot.clearedAt || !uninterrupted) {
      throw new ClaudeReadOvertaken();
    }
    slot.reads++;
    slot.choiceEpoch = Math.max(slot.choiceEpoch, startedEpoch);
    if (same) return current;
    slot.since = slot.reads;
    slot.choice = pid !== undefined && value ? { pid, value, selection: crypto.randomUUID() } : null;
    return slot.choice;
  };
}

export function claudeGeneration(paneId: string, value?: string): string | undefined {
  const current = observations.get(paneId)?.choice;
  return value === undefined || current?.value === value ? current?.selection : undefined;
}

export function forgetAbsentClaudePanes(panes: readonly { agent?: string | null; pane_id: string }[], beforeEpoch = Infinity): void {
  const live = new Set(panes.filter(pane => pane.agent === "claude").map(pane => pane.pane_id));
  for (const [id, slot] of observations) {
    if (live.has(id)) continue;
    if (slot.latestStart <= beforeEpoch) {
      observations.delete(id);
      continue;
    }
    slot.clearedAt = Math.max(slot.clearedAt, beforeEpoch);
    if (slot.choiceEpoch <= beforeEpoch) {
      slot.choice = null;
      slot.clearedReads = slot.reads;
    }
  }
}

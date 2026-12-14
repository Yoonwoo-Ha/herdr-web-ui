import { HerdrError } from "../../herdr/client.ts";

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
      throw new HerdrError("cancelled", "Claude selection changed during the foreground read");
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

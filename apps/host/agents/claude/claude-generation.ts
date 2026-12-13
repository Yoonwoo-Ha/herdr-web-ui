import { HerdrError } from "../../herdr/client.ts";

export interface ClaudeChoice {
  readonly pid: number;
  readonly value: string;
  readonly selection: string;
}

const observations = new Map<string, { reads: number; since: number; choice: ClaudeChoice | null }>();

export function observeClaude(paneId: string) {
  const slot = observations.get(paneId) ?? { reads: 0, since: 0, choice: null };
  observations.set(paneId, slot);
  const started = slot.reads;
  return (pid: number | undefined, value: string | null): ClaudeChoice | null => {
    const current = slot.choice;
    const same = current === null ? pid === undefined || !value : current.pid === pid && current.value === value;
    const uninterrupted = started === slot.reads || (same && slot.since <= started + 1);
    if (observations.get(paneId) !== slot || !uninterrupted) {
      throw new HerdrError("cancelled", "Claude selection changed during the foreground read");
    }
    slot.reads++;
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

export function forgetAbsentClaudePanes(panes: readonly { agent?: string | null; pane_id: string }[]): void {
  const live = new Set(panes.filter(pane => pane.agent === "claude").map(pane => pane.pane_id));
  for (const id of observations.keys()) if (!live.has(id)) observations.delete(id);
}

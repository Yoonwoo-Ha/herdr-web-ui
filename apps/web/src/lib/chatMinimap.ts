import type { ConversationTurn } from "../../../../packages/protocol/protocol.ts";

export const MINIMAP_MIN_TURNS = 4;
export const MINIMAP_GUTTER_PX = 32;

export const MINIMAP_TICK_MIN_PX = 4;

export interface MinimapRow {
  readonly turn: ConversationTurn | null;
}

export function minimapTurnRows(rows: readonly MinimapRow[]): number[] {
  const result: number[] = [];
  rows.forEach(({ turn }, row) => {
    if (turn?.role !== "user" || turn.parts.some((part) => part.kind === "compact" || part.kind === "notice" || part.kind === "task_result" || part.kind === "goal_wait")) return;
    result.push(row);
  });
  return result;
}

const previews = new WeakMap<ConversationTurn, string>();

export function minimapPreview(turn: ConversationTurn): string {
  const known = previews.get(turn);
  if (known !== undefined) return known;
  const text = turn.parts.map((part) => part.kind === "text" ? part.text : part.kind === "shell" ? `!${part.command}` : "").join(" ").replace(/\s+/g, " ").trim();
  const preview = text.length > 120 ? `${text.slice(0, 119)}…` : text;
  previews.set(turn, preview);
  return preview;
}

export function minimapTop(index: number, count: number): number {
  return count <= 1 ? 0 : (Math.max(0, Math.min(index, count - 1)) / (count - 1)) * 100;
}

export function minimapCurrent(turnRows: readonly number[], firstVisible: number, lastVisible: number): number | null {
  let before: number | null = null;
  for (const [index, row] of turnRows.entries()) {
    if (row >= firstVisible && row <= lastVisible) return index;
    if (row < firstVisible) before = index;
  }
  return before;
}

export function minimapSlots(count: number, railPx: number): number {
  if (!(railPx > 0)) return count;
  return Math.min(count, Math.floor(railPx / MINIMAP_TICK_MIN_PX) + 1);
}

export function minimapSlotTurn(slot: number, slots: number, count: number): number {
  return slots >= count ? slot : Math.floor((slot * count) / slots);
}

export function minimapSlotTarget(slot: number, slots: number, count: number): number {
  return slot === slots - 1 ? count - 1 : minimapSlotTurn(slot, slots, count);
}

export function minimapTurnSlot(turn: number, slots: number, count: number): number {
  if (slots >= count) return turn;
  return Math.min(slots - 1, Math.floor(((turn + 1) * slots - 1) / count));
}

export function minimapFits(viewWidth: number, columnWidth: number): boolean {
  return (viewWidth - Math.min(viewWidth, columnWidth)) / 2 >= MINIMAP_GUTTER_PX;
}

export function minimapStep(from: number, count: number, key: string): number | null {
  if (count === 0) return null;
  if (key === "ArrowUp") return Math.max(0, from - 1);
  if (key === "ArrowDown") return Math.min(count - 1, from + 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

/** So many pixels lie between two ticks of a chat's map where there is room, and at least; fewer than so many ticks say nothing. */
export const GAP = 8, FEW = 4;
const LEAST = 4;

/**
 * To which of the `count` things that a person said in a chat each tick of its map leads, on one that is at most `room` pixels high.
 * Where not each has room for a tick of its own, one stands for some that follow each other: it leads to the first of them, and the
 * last one to the last.
 */
export function ticksIn(count: number, room: number): number[] {
  const many = Math.min(count, Math.floor(room / LEAST) + 1);
  return many < FEW ? [] : Array.from({ length: many }, (_, tick) => tick === many - 1 ? count - 1 : Math.floor(tick * count / many));
}
/** Which of `many` ticks stands for that one of them; the first where none is meant (-1). */
export const tickOf = (one: number, count: number, many: number): number => Math.max(0, Math.floor(((one + 1) * many - 1) / count));
/** How high the map is. */
export const highOf = (count: number, room: number): number => Math.min((count - 1) * GAP, room);

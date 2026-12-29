import type { Edge, Shape } from "./v1.ts";

export const panesIn = (shape: Shape): string[] => "pane" in shape ? [shape.pane] : [...panesIn(shape.first), ...panesIn(shape.second)];

/** Whether `panes`, all of one part, are the very neighbour of `beside`, on that side of it, and where a `share` is given have that much of the room of both. */
export function isBeside(shape: Shape, panes: readonly string[], beside: string, side: Edge, share?: number): boolean {
  if ("pane" in shape) return false;
  const { split, first, second } = shape, isFirst = side === "left" || side === "up", [mine, theirs] = isFirst ? [first, second] : [second, first], own = panesIn(mine);
  return (split === (side === "left" || side === "right" ? "right" : "down") && "pane" in theirs && theirs.pane === beside && own.length === panes.length && own.every((pane) => panes.includes(pane)) && (share === undefined || Math.abs((isFirst ? shape.share : 1 - shape.share) - fair(share)) < 0.01))
    || isBeside(first, panes, beside, side, share) || isBeside(second, panes, beside, side, share);
}

/** No pane gets so little that nothing of it is seen, and half where nothing sensible was said. */
export const fair = (share: number): number => Number.isFinite(share) ? Math.min(0.9, Math.max(0.1, share)) : 0.5;

/** `shape` with all of `part` at that side of `pane`, and `share` of the room of both. */
export function putAt(shape: Shape, pane: string, part: Shape, side: Edge, share: number): Shape {
  if (!("pane" in shape)) return { ...shape, first: putAt(shape.first, pane, part, side, share), second: putAt(shape.second, pane, part, side, share) };
  if (shape.pane !== pane) return shape;
  const split = side === "left" || side === "right" ? "right" : "down";
  return side === "left" || side === "up" ? { split, share: fair(share), first: part, second: shape } : { split, share: fair(1 - share), first: shape, second: part };
}

/** `shape` with another share for the split at the end of `path`: false for `first`, true for `second`. */
export function shareAt(shape: Shape, [second, ...path]: readonly boolean[], share: number): Shape {
  if ("pane" in shape) throw new Error("There is no such split in this tab");
  if (second === undefined) return { ...shape, share: fair(share) };
  return second ? { ...shape, second: shareAt(shape.second, path, share) } : { ...shape, first: shareAt(shape.first, path, share) };
}

import type { PaneDirection, SplitPaneDirection } from "./pane-layout.ts";
import type { PaneLayoutRect, PaneLayoutSplit } from "./runtime-api.ts";

export const LAYOUT_AREA: PaneLayoutRect = Object.freeze({ x: 0, y: 0, width: 1000, height: 1000 });

export type SplitDirection = SplitPaneDirection;
export type { PaneDirection };
export type LayoutNode = { leaf: string } | { split: SplitDirection; ratio: number; first: LayoutNode; second: LayoutNode };
export interface Placed { panes: { pane_id: string; rect: PaneLayoutRect }[]; splits: PaneLayoutSplit[] }

const MIN_RATIO = 0.1;
const MAX_RATIO = 0.9;
export const clampRatio = (ratio: number): number => Math.min(MAX_RATIO, Math.max(MIN_RATIO, ratio));

export function leaves(node: LayoutNode): string[] {
  return "leaf" in node ? (node.leaf ? [node.leaf] : []) : [...leaves(node.first), ...leaves(node.second)];
}

export function prune(node: LayoutNode, keep: (leaf: string) => boolean): LayoutNode | null {
  if ("leaf" in node) return node.leaf && keep(node.leaf) ? node : null;
  const first = prune(node.first, keep);
  const second = prune(node.second, keep);
  if (!first || !second) return first ?? second;
  return { ...node, first, second };
}

function minimum(node: LayoutNode, axis: SplitDirection): number {
  if ("leaf" in node) return 1;
  const first = minimum(node.first, axis);
  const second = minimum(node.second, axis);
  return node.split === axis ? first + second : Math.max(first, second);
}

function sides(node: Extract<LayoutNode, { split: SplitDirection }>, rect: PaneLayoutRect): readonly [PaneLayoutRect, PaneLayoutRect] {
  const horizontal = node.split === "right";
  const extent = horizontal ? rect.width : rect.height;
  const first = Math.max(minimum(node.first, node.split), Math.min(extent - minimum(node.second, node.split), Math.round(extent * node.ratio)));
  return horizontal
    ? [{ ...rect, width: first }, { ...rect, x: rect.x + first, width: extent - first }]
    : [{ ...rect, height: first }, { ...rect, y: rect.y + first, height: extent - first }];
}

// herdr's stable split path ids: `split_<n>_root`, `split_<n>_01` (0 the first side, 1 the second)
export function place(root: LayoutNode, area: PaneLayoutRect = LAYOUT_AREA): Placed {
  const placed: Placed = { panes: [], splits: [] };
  const walk = (node: LayoutNode, rect: PaneLayoutRect, path: string): void => {
    if ("leaf" in node) { placed.panes.push({ pane_id: node.leaf, rect }); return; }
    placed.splits.push({ id: `split_${placed.splits.length}_${path || "root"}`, direction: node.split, ratio: node.ratio, rect });
    const [first, second] = sides(node, rect);
    walk(node.first, first, `${path}0`);
    walk(node.second, second, `${path}1`);
  };
  walk(root, area, "");
  return placed;
}

/** Replaces leaf `target` with a split holding `target` first and `made` second; null if `target` is absent. */
export function splitNode(root: LayoutNode, target: string, made: string, direction: SplitDirection, ratio = 0.5): LayoutNode | null {
  let found = false;
  const walk = (node: LayoutNode): LayoutNode => {
    if ("leaf" in node) {
      if (node.leaf !== target) return node;
      found = true;
      return { split: direction, ratio, first: node, second: { leaf: made } };
    }
    return { ...node, first: walk(node.first), second: walk(node.second) };
  };
  const next = walk(root);
  return found ? next : null;
}

export function swapLeaves(root: LayoutNode, a: string, b: string): LayoutNode {
  const walk = (node: LayoutNode): LayoutNode => {
    if ("leaf" in node) return node.leaf === a ? { leaf: b } : node.leaf === b ? { leaf: a } : node;
    return { ...node, first: walk(node.first), second: walk(node.second) };
  };
  return walk(root);
}

function withRatio(root: LayoutNode, path: readonly boolean[], ratio: number): LayoutNode | null {
  if (path.length === 0) return "leaf" in root ? null : { ...root, ratio };
  if ("leaf" in root) return null;
  const [second, ...rest] = path;
  const child = withRatio(second ? root.second : root.first, rest, ratio);
  if (!child) return null;
  return second ? { ...root, second: child } : { ...root, first: child };
}

/** herdr's `layout.set_split_ratio`: [] the root split, false the first side, true the second; null where no split is. */
export function setRatio(root: LayoutNode, path: readonly boolean[], ratio: number): LayoutNode | null {
  return withRatio(root, path, clampRatio(ratio));
}

const OPPOSITE: Record<PaneDirection, PaneDirection> = { left: "right", right: "left", up: "down", down: "up" };

/**
 * herdr's `pane.resize`, measured on herdr 0.9.3: the split whose cut the pane stands against on
 * that side, else on the other, moves by `amount` of its own extent (capped at 0.5, the ratio
 * held to 0.1..0.9, and optionally clamped by subtree minimum sizes); right and down add to the
 * ratio, left and up take off. null when no border of the pane moves.
 */
export function resizeLeaf(root: LayoutNode, pane: string, direction: PaneDirection, amount: number, options?: { area?: PaneLayoutRect; clampToMinimum?: boolean }): LayoutNode | null {
  interface Step { path: boolean[]; node: Extract<LayoutNode, { split: SplitDirection }>; second: boolean; rect: PaneLayoutRect; child: PaneLayoutRect }
  const steps: Step[] = [];
  let paneRect: PaneLayoutRect | null = null;
  const walk = (node: LayoutNode, rect: PaneLayoutRect, path: boolean[]): boolean => {
    if ("leaf" in node) { if (node.leaf === pane) paneRect = rect; return node.leaf === pane; }
    const rects = sides(node, rect);
    for (const second of [false, true]) {
      const step: Step = { path, node, second, rect, child: rects[second ? 1 : 0] };
      steps.push(step);
      if (walk(second ? node.second : node.first, step.child, [...path, second])) return true;
      steps.pop();
    }
    return false;
  };
  if (!walk(root, options?.area ?? LAYOUT_AREA, [])) return null;
  const at = paneRect as PaneLayoutRect | null;
  if (!at) return null;
  const cut = (nav: PaneDirection): Step | undefined => {
    const axis: SplitDirection = nav === "left" || nav === "right" ? "right" : "down";
    const second = nav === "left" || nav === "up";
    const horizontal = axis === "right";
    return [...steps].reverse().find((step) => step.node.split === axis && step.second === second && (second
      ? (horizontal ? at.x === step.child.x : at.y === step.child.y)
      : (horizontal ? at.x + at.width === step.child.x + step.child.width : at.y + at.height === step.child.y + step.child.height)));
  };
  const step = cut(direction) ?? cut(OPPOSITE[direction]);
  if (!step) return null;
  const delta = Math.min(0.5, Math.abs(amount));
  const requested = clampRatio(step.node.ratio + (direction === "right" || direction === "down" ? delta : -delta));
  let ratio = requested;
  if (options?.clampToMinimum) {
    const extent = step.node.split === "right" ? step.rect.width : step.rect.height;
    ratio = Math.min(1 - minimum(step.node.second, step.node.split) / extent, Math.max(minimum(step.node.first, step.node.split) / extent, requested));
  }
  if (ratio === step.node.ratio) return null;
  return withRatio(root, step.path, ratio);
}

export function neighbour(root: LayoutNode, pane: string, direction: PaneDirection, area: PaneLayoutRect = LAYOUT_AREA): string | null {
  const { panes } = place(root, area);
  const from = panes.find((entry) => entry.pane_id === pane)?.rect;
  if (!from) return null;
  const horizontal = direction === "left" || direction === "right";
  let best: { id: string; overlap: number } | null = null;
  for (const { pane_id, rect } of panes) {
    if (pane_id === pane) continue;
    const touches = direction === "right" ? rect.x === from.x + from.width
      : direction === "left" ? rect.x + rect.width === from.x
      : direction === "down" ? rect.y === from.y + from.height
      : rect.y + rect.height === from.y;
    if (!touches) continue;
    const overlap = horizontal
      ? Math.min(rect.y + rect.height, from.y + from.height) - Math.max(rect.y, from.y)
      : Math.min(rect.x + rect.width, from.x + from.width) - Math.max(rect.x, from.x);
    if (overlap > 0 && (!best || overlap > best.overlap)) best = { id: pane_id, overlap };
  }
  return best?.id ?? null;
}

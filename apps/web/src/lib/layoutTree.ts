/**
 * The demo edits one binary split tree. The browser also uses a private copy to project a split
 * receipt or a close until the next server layout arrives.
 */
import type { PaneDirection, PaneLayoutRect, PaneLayoutSnapshot } from "../../../../packages/protocol/protocol.ts";
import { type LayoutNode, leaves, place, prune, resizeLeaf, setRatio, type SplitDirection, splitNode, swapLeaves } from "../../../../packages/protocol/layout-tree.ts";

type LayoutPane = PaneLayoutSnapshot["panes"][number];

const trees = new WeakMap<PaneLayoutSnapshot, LayoutNode>();
const start = (rect: PaneLayoutRect, direction: SplitDirection): number => (direction === "right" ? rect.x : rect.y);
const end = (rect: PaneLayoutRect, direction: SplitDirection): number => (direction === "right" ? rect.x + rect.width : rect.y + rect.height);

function cutLine(panes: LayoutPane[], rect: PaneLayoutRect, direction: SplitDirection): number | null {
  const lines = [...new Set(panes.map((pane) => end(pane.rect, direction)))]
    .filter((line) => line > start(rect, direction) && line < end(rect, direction))
    .sort((a, b) => a - b);
  return lines.find((line) => panes.every((pane) => end(pane.rect, direction) <= line || start(pane.rect, direction) >= line)) ?? null;
}

function build(panes: LayoutPane[], rect: PaneLayoutRect, splits: Map<string, PaneLayoutSnapshot["splits"][number]>, path = ""): LayoutNode | null {
  if (panes.length === 0) return null;
  if (panes.length === 1) return { leaf: panes[0]!.pane_id };
  const recorded = splits.get(path);
  const directions: SplitDirection[] = recorded?.direction === "right" ? ["right"] : recorded?.direction === "down" ? ["down"] : ["right", "down"];
  for (const direction of directions) {
    const extent = direction === "right" ? rect.width : rect.height;
    const line = recorded ? start(rect, direction) + Math.round(extent * recorded.ratio) : cutLine(panes, rect, direction);
    if (line === null) continue;
    const horizontal = direction === "right";
    const firstRect = horizontal ? { ...rect, width: line - rect.x } : { ...rect, height: line - rect.y };
    const secondRect = horizontal ? { ...rect, x: line, width: rect.x + rect.width - line } : { ...rect, y: line, height: rect.y + rect.height - line };
    const left = panes.filter((pane) => end(pane.rect, direction) <= line);
    const right = panes.filter((pane) => start(pane.rect, direction) >= line);
    // If a server's rounded cut crosses a pane, wait for its next layout instead of losing that leaf.
    if (left.length + right.length !== panes.length || !left.length || !right.length) continue;
    const first = build(left, firstRect, splits, `${path}0`);
    const second = build(right, secondRect, splits, `${path}1`);
    if (!first || !second) return null;
    return { split: direction, ratio: recorded?.ratio ?? (line - start(rect, direction)) / extent, first, second };
  }
  return null;
}

function tree(layout: PaneLayoutSnapshot): LayoutNode | null {
  const existing = trees.get(layout);
  if (existing) return existing;
  const splits = new Map<string, PaneLayoutSnapshot["splits"][number]>();
  for (const split of layout.splits) {
    const path = /^split_\d+_(root|[01]+)$/.exec(split.id)?.[1];
    if (path !== undefined) splits.set(path === "root" ? "" : path, split);
  }
  const root = build(layout.panes, layout.area, splits);
  if (root) trees.set(layout, root);
  return root;
}

function render(layout: PaneLayoutSnapshot, root: LayoutNode): LayoutPane[] {
  trees.set(layout, root);
  const placed = place(root, layout.area);
  const relaid = new Map(placed.panes.map((pane) => [pane.pane_id, pane.rect]));
  layout.splits = placed.splits;
  return layout.panes.map((pane) => ({ ...pane, rect: relaid.get(pane.pane_id) ?? pane.rect }));
}

export function splitLayout(layout: PaneLayoutSnapshot, paneId: string, made: LayoutPane, direction: SplitDirection): boolean {
  const root = tree(layout);
  const leaf = root && place(root, layout.area).panes.find((pane) => pane.pane_id === paneId);
  if (!root || !leaf) return false;
  const extent = direction === "right" ? leaf.rect.width : leaf.rect.height;
  if (extent < 2) return false;
  const next = splitNode(root, paneId, made.pane_id, direction, Math.floor(extent / 2) / extent);
  if (!next) return false;
  layout.panes.push(made);
  layout.panes = render(layout, next);
  return true;
}

export function closeLayoutPane(layout: PaneLayoutSnapshot, paneId: string): void {
  const root = tree(layout);
  if (!root) return;
  const remaining = prune(root, (leaf) => leaf !== paneId);
  layout.panes = layout.panes.filter((pane) => pane.pane_id !== paneId);
  if (!remaining) { trees.delete(layout); return; }
  layout.panes = render(layout, remaining);
}

/**
 * A pane moved beside another of its tab, as herdr-core moves it: it leaves the tree as a close
 * takes it, then halves the target as a split does, so the target's room is measured once the
 * pane has left. With no room there, the tab stays as it was.
 */
export function moveLayoutPane(layout: PaneLayoutSnapshot, paneId: string, targetId: string, direction: SplitDirection): boolean {
  const root = tree(layout);
  const moving = layout.panes.find((pane) => pane.pane_id === paneId);
  if (!root || !moving || paneId === targetId) return false;
  const saved = { root, panes: layout.panes, splits: layout.splits };
  closeLayoutPane(layout, paneId);
  if (splitLayout(layout, targetId, moving, direction)) return true;
  trees.set(layout, saved.root);
  layout.panes = saved.panes;
  layout.splits = saved.splits;
  return false;
}

export function swapLayoutPanes(layout: PaneLayoutSnapshot, paneId: string, otherId: string): void {
  const root = tree(layout);
  if (!root) return;
  const present = new Set(leaves(root));
  if (!present.has(paneId) || !present.has(otherId)) return;
  layout.panes = render(layout, swapLeaves(root, paneId, otherId));
}

/** herdr's layout.set_split_ratio: [] names the root, false the first child, true the second. */
export function setLayoutSplitRatio(layout: PaneLayoutSnapshot, path: readonly boolean[], ratio: number): boolean {
  const root = tree(layout);
  const next = root && Number.isFinite(ratio) ? setRatio(root, path, ratio) : null;
  if (!next) return false;
  layout.panes = render(layout, next);
  return true;
}

export function resizeLayout(layout: PaneLayoutSnapshot, paneId: string, direction: PaneDirection, amount: number): LayoutPane[] | null {
  const pane = layout.panes.find((candidate) => candidate.pane_id === paneId);
  const root = pane && tree(layout);
  const next = root ? resizeLeaf(root, paneId, direction, amount, { area: layout.area, clampToMinimum: true }) : null;
  return next ? render(layout, next) : null;
}

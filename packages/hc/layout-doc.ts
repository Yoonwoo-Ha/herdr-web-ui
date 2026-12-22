import { clampRatio, LAYOUT_AREA, type LayoutNode, leaves, neighbour, type PaneDirection, place, type Placed, prune, resizeLeaf, setRatio, type SplitDirection, splitNode, swapLeaves } from "../protocol/layout-tree.ts";
import { isRecord } from "./record.ts";
import { AdapterError } from "./errors.ts";

export { clampRatio, LAYOUT_AREA, type LayoutNode, leaves, neighbour, type PaneDirection, place, type Placed, resizeLeaf, setRatio, type SplitDirection, swapLeaves };

/**
 * Which tab a terminal is in stays in its `herdr.space` and `herdr.tab` labels, so a Herdr app
 * started later adopts it.
 *
 * Geometry flows top down: a tab is a fixed LAYOUT_AREA square cut by its splits' ratios, never
 * the terminals' own grids (a viewer sizes the terminal to its cell, and a grid read back as the
 * cell made panes shrink each other, #2812).
 */

export const OVIS_LAYOUT_DOC = "ovis-layout";
export const OVIS_LAYOUT_SCHEMA = 1;

/**
 * `passthrough`: the tab's panes whose right press goes to the program that asked for the mouse instead of opening the
 * terminal screen's menu (herdr's "Send right-clicks to pane"); absent when none. The browser reads nothing of it. The
 * setting is the pane's: `reconcile` lists it under whichever tab holds the pane now.
 */
export interface TabLayout { id: string; root: LayoutNode; zoomed: string | null; passthrough?: string[] | undefined }
/** `collapsed`: a repository's workspace whose worktree workspaces the terminal screen's sidebar folds; absent when not. */
export interface WorkspaceLayout { id: string; tabs: TabLayout[]; collapsed?: true }
export interface OvisLayout { schema: typeof OVIS_LAYOUT_SCHEMA; workspaces: WorkspaceLayout[] }

export interface Grouping { id: string; tabs: { id: string; panes: readonly string[] }[] }

function parseNode(value: unknown): LayoutNode | null {
  if (!isRecord(value)) return null;
  if (typeof value["leaf"] === "string" && value["leaf"] !== "") return { leaf: value["leaf"] };
  const split = value["split"];
  const ratio = value["ratio"];
  if ((split !== "right" && split !== "down") || typeof ratio !== "number" || !Number.isFinite(ratio)) return null;
  const first = parseNode(value["first"]);
  const second = parseNode(value["second"]);
  if (!first || !second) return first ?? second;
  return { split, ratio: clampRatio(ratio), first, second };
}

export function parseOvisLayout(value: unknown): OvisLayout | null {
  if (!isRecord(value) || value["schema"] !== OVIS_LAYOUT_SCHEMA || !Array.isArray(value["workspaces"])) return null;
  const workspaces: WorkspaceLayout[] = [];
  for (const workspace of value["workspaces"]) {
    if (!isRecord(workspace) || typeof workspace["id"] !== "string" || !Array.isArray(workspace["tabs"])) continue;
    const tabs: TabLayout[] = [];
    for (const tab of workspace["tabs"]) {
      if (!isRecord(tab) || typeof tab["id"] !== "string") continue;
      const root = parseNode(tab["root"]) ?? { leaf: "" };
      const passthrough = Array.isArray(tab["passthrough"]) ? tab["passthrough"].filter((pane): pane is string => typeof pane === "string" && pane !== "") : [];
      tabs.push({ id: tab["id"], root, zoomed: typeof tab["zoomed"] === "string" ? tab["zoomed"] : null, ...(passthrough.length > 0 ? { passthrough } : {}) });
    }
    workspaces.push({ id: workspace["id"], tabs, ...(workspace["collapsed"] === true ? { collapsed: true as const } : {}) });
  }
  return { schema: OVIS_LAYOUT_SCHEMA, workspaces };
}

export function foreignLayout(value: unknown): boolean {
  return value !== null && value !== undefined && parseOvisLayout(value) === null;
}

export function sideBySide(panes: readonly string[]): LayoutNode {
  if (panes.length === 1) return { leaf: panes[0]! };
  return { split: "right", ratio: clampRatio(1 / panes.length), first: { leaf: panes[0]! }, second: sideBySide(panes.slice(1)) };
}

export function reconcile(doc: OvisLayout | null, shown: readonly Grouping[]): OvisLayout {
  const order = <T extends { id: string }, S extends { id: string }>(kept: readonly T[], live: readonly S[]): { live: S; kept: T | undefined }[] => {
    const byId = new Map(live.map((entry) => [entry.id, entry]));
    const known = kept.filter((entry) => byId.has(entry.id));
    const ids = new Set(known.map((entry) => entry.id));
    return [...known.map((entry) => ({ live: byId.get(entry.id)!, kept: entry })), ...live.filter((entry) => !ids.has(entry.id)).map((entry) => ({ live: entry, kept: undefined }))];
  };
  // a pane moves to another tab by its labels alone, and no writer of this document hears of it: what is kept for a
  // pane is read from whichever tab listed it and written under the tab that holds it now
  const passing = new Set((doc?.workspaces ?? []).flatMap((workspace) => workspace.tabs.flatMap((tab) => tab.passthrough ?? [])));
  return {
    schema: OVIS_LAYOUT_SCHEMA,
    workspaces: order(doc?.workspaces ?? [], shown).map(({ live, kept }) => ({
      id: live.id,
      ...(kept?.collapsed ? { collapsed: true as const } : {}),
      tabs: order(kept?.tabs ?? [], live.tabs).filter(({ live: tab }) => tab.panes.length > 0).map(({ live: tab, kept: stored }) => {
        const panes = new Set(tab.panes);
        const seen = new Set<string>();
        let root = stored ? prune(stored.root, (leaf) => panes.has(leaf) && !seen.has(leaf) && Boolean(seen.add(leaf))) : null;
        const held = new Set(root ? leaves(root) : []);
        const orphans = tab.panes.filter((pane) => !held.has(pane));
        if (!root) root = sideBySide(orphans);
        else if (orphans.length > 0) {
          const before = held.size;
          root = { split: "right", ratio: clampRatio(before / (before + orphans.length)), first: root, second: sideBySide(orphans) };
        }
        const zoomed = stored?.zoomed && panes.has(stored.zoomed) ? stored.zoomed : null;
        const own = (stored?.passthrough ?? []).filter((pane) => panes.has(pane));
        const passthrough = [...own, ...tab.panes.filter((pane) => passing.has(pane) && !own.includes(pane))];
        return { id: tab.id, root, zoomed, ...(passthrough.length > 0 ? { passthrough } : {}) };
      }),
    })),
  };
}

/** The pane's leaf turned into a split: the pane first, `made` second, half each (herdr's split). */
export function splitLeaf(root: LayoutNode, target: string, made: string, direction: SplitDirection): LayoutNode | null {
  // Reconciliation already placed the new shell by its labels. On a retry it
  // may have closed or moved to another tab. Never put it back from a stale edit.
  let shared = false;
  const without = prune(root, (leaf) => {
    if (leaf !== made) return true;
    shared = true;
    return false;
  });
  if (!shared) throw new AdapterError("conflict", `pane ${made} no longer shares a tab with ${target}`);
  return without ? splitNode(without, target, made, direction, 0.5) : null;
}

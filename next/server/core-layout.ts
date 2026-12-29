import * as z from "zod/mini";
import { fair } from "../protocol/shape.ts";
import type { Edge, Shape, Tab } from "../protocol/v1.ts";

/** A workspace as a document of herdr-core says it: the Herdr app's `herdr-app`, or Ovis's own `ovis-layout` (docs/herdr-core-layout.md). */
export interface Kept { id: string; name: string | null; folder: string | null; tabs: { id: string; name: string | null; shape: Shape | null; alone: string | null }[] }

/** A tab's id says its workspace too: two of them may have a tab 1 each. `alone`: the terminal it is for, where that is in no tab. */
export const tabId = (workspace: string, tab: string, alone = ""): string => [workspace, tab, ...alone ? [alone] : []].map(encodeURIComponent).join(":");
/** What the labels and the document call it. */
export const ownId = (id: string): string => decodeURIComponent(id.split(":")[1]!);

/** The checkout Ovis opened a workspace on, which it writes on the workspace's terminals. */
const Checkout = z.object({ repo_key: z.string(), checkout_path: z.string(), is_linked_worktree: z.boolean() });
export function checkoutOf({ labels }: { labels: Record<string, string> }): z.infer<typeof Checkout> | undefined {
  try { return Checkout.parse(JSON.parse(labels["ovis.worktree"] ?? "")); } catch { return undefined; }
}

/** The workspace of the terminals no workspace names. The old Ovis has this id for it too. */
export const OTHER = "hc-other";
/** `1` on a terminal that somebody moved there: it stays there though the one that started it stands elsewhere (docs/herdr-core-layout.md). */
export const APART = "ovis.other";

type Part = { shape: Shape; weight: number };
type Node = Record<string, unknown>;
const listOf = (value: unknown): Node[] => Array.isArray(value) ? value.filter((one) => one !== null && typeof one === "object") as Node[] : [];
const textOf = (value: unknown): string | null => typeof value === "string" && value ? value : null;

/** Parts beside or under each other, each with its share of the whole. */
function row([first, ...rest]: readonly Part[], split: "right" | "down" = "right"): Shape | null {
  const second = rest.length ? row(rest, split) : null;
  if (!first || !second) return first?.shape ?? null;
  return { split, share: fair(first.weight / rest.reduce((sum, { weight }) => sum + weight, first.weight)), first: first.shape, second };
}

/** A tab of Ovis's document: `{leaf}`, or `{split, ratio, first, second}`. */
function ownShape(node: Node | undefined): Shape | null {
  const pane = textOf(node?.["leaf"]);
  if (pane || !node) return pane ? { pane } : null;
  const [first, second] = [ownShape(node["first"] as Node), ownShape(node["second"] as Node)];
  return first && second ? { split: node["split"] === "down" ? "down" : "right", share: fair(Number(node["ratio"]) || 0.5), first, second } : first ?? second;
}
const ownNode = (shape: Shape): Node => "pane" in shape ? { leaf: shape.pane } : { split: shape.split, ratio: shape.share, first: ownNode(shape.first), second: ownNode(shape.second) };

/** The app says some widths and heights in pixels and not of how many. The old Ovis takes them of so many too. */
const WINDOW = { right: 1_000, down: 1_000 };
const terminalOf = (node: Node): string | null => textOf((node["content"] as Node | undefined)?.["terminal"]);
/**
 * A tab of the app's: a terminal, or a column or a row of nodes with a weight or a size each. What it stacks or hides
 * stands beside the rest here, in reach. What is not `here` has no part in the shares.
 */
function appShape(node: Node, here: (terminal: string) => boolean, size = WINDOW): Shape | null {
  const pane = terminalOf(node);
  if (pane) return here(pane) ? { pane } : null;
  const split = node["type"] === "column" ? "down" : "right";
  const shows = (child: Node): boolean => { const terminal = terminalOf(child); return terminal ? here(terminal) : listOf(child["children"]).some(shows); };
  // what says nothing sensible of its size is as large as the others
  const children = listOf(node["children"]).filter(shows).map((child) => {
    const { px, weight } = (child["size"] ?? {}) as Node;
    return { child, px: Number(px) > 0 ? Number(px) : 0, weight: Number(weight) > 0 ? Number(weight) : 1 };
  });
  // those with a size take it, and the others share out what it leaves
  const left = children.reduce((rest, { px }) => rest - px, size[split]), weights = children.reduce((sum, { px, weight }) => px ? sum : sum + weight, 0);
  return row(children.flatMap(({ child, px, weight }) => {
    const length = px || Math.max(left, size[split] / 10) * weight / (weights || 1), shape = appShape(child, here, { ...size, [split]: length });
    return shape ? [{ shape, weight: length }] : [];
  }), split);
}

/** null where no Herdr app arranges this core. `here`: whether that terminal is there to be shown. */
export const appLayout = (document: unknown, here: (terminal: string) => boolean): Kept[] | null => document === null || document === undefined ? null : listOf((document as Node)["spaces"]).map((space) => ({
  id: String(space["id"]), name: textOf(space["name"]), folder: textOf(space["folder"]),
  tabs: listOf(space["tabs"]).map((tab) => ({ id: String(tab["id"]), name: textOf(tab["name"]), shape: appShape((tab["root"] ?? {}) as Node, here), alone: null })),
}));

/** Whether that document is one to read and to write, not a newer Ovis's. */
export const isOwn = (document: unknown): boolean => document === null || document === undefined || (document as Node)["schema"] === 1;
export const ownLayout = (document: unknown): Kept[] | null => !isOwn(document) ? null : listOf((document as Node | null | undefined)?.["workspaces"]).map((workspace) => ({
  id: String(workspace["id"]), name: null, folder: null,
  tabs: listOf(workspace["tabs"]).map((tab) => ({ id: String(tab["id"]), name: null, shape: ownShape(tab["root"] as Node | undefined), alone: textOf(tab["zoomed"]) })),
}));
export const ownDocument = (workspaces: readonly { id: string; tabs: readonly Tab[] }[]): Node => ({
  schema: 1, workspaces: workspaces.map(({ id, tabs }) => ({ id, tabs: tabs.map(({ id: tab, shape, alone }) => ({ id: ownId(tab), zoomed: alone, root: ownNode(shape) })) })),
});

/** The shape of a tab with these panes: as it was kept, without those that are gone, and with those it does not know at its right. */
export function withPanes(kept: Shape | null | undefined, panes: readonly string[]): Shape {
  const left = new Set(panes);
  const still = (shape: Shape): Shape | null => {
    if ("pane" in shape) return left.delete(shape.pane) ? shape : null;
    const first = still(shape.first), second = still(shape.second);
    return first && second ? { ...shape, first, second } : first ?? second;
  };
  const known = kept ? still(kept) : null;
  return row([...known ? [{ shape: known, weight: panes.length - left.size }] : [], ...[...left].map((pane) => ({ shape: { pane }, weight: 1 }))])!;
}

/** `shape` with two of its panes in each other's place. */
export function swapped(shape: Shape, one: string, other: string): Shape {
  if ("pane" in shape) return { pane: shape.pane === one ? other : shape.pane === other ? one : shape.pane };
  return { ...shape, first: swapped(shape.first, one, other), second: swapped(shape.second, one, other) };
}

/** `shape` with all of `part` at that side of `pane`, and `share` of the room of both. */
export function putAt(shape: Shape, pane: string, part: Shape, side: Edge, share: number): Shape {
  if (!("pane" in shape)) return { ...shape, first: putAt(shape.first, pane, part, side, share), second: putAt(shape.second, pane, part, side, share) };
  if (shape.pane !== pane) return shape;
  const split = side === "left" || side === "right" ? "right" : "down";
  return side === "left" || side === "up" ? { split, share: fair(share), first: part, second: shape } : { split, share: fair(1 - share), first: shape, second: part };
}

/** `shape` with `made` right of or under `pane`, half each. */
export function splitAt(shape: Shape, pane: string, made: string, split: "right" | "down"): Shape {
  if ("pane" in shape) return shape.pane === pane ? { split, share: 0.5, first: shape, second: { pane: made } } : shape;
  return { ...shape, first: splitAt(shape.first, pane, made, split), second: splitAt(shape.second, pane, made, split) };
}

import type { Pin, PinChange, Workspace } from "../../../packages/wire/v1.ts";
import { change, type Outcome } from "./layout.ts";
import { within } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { canBegin, isOn, ownOf, panesOf, pinKey, pinsIn, tabsOf, workspacesOf } from "./pcs.ts";
import { arrange } from "./placing.ts";
import { refused } from "./refused.ts";
import { fetch } from "./way.ts";
import { t } from "./words.ts";
import { pinnedFirst, treeOf } from "./workspaces.ts";

/** Where somebody else says which tab a terminal is in, there is no order to change here. */
export const mayOrder = (pcs: readonly PcView[], pc: PcView): boolean => isOn(pc) && canBegin(pcs, pc) && workspacesOf(pc).some((workspace) => tabsOf(pc, workspace).some((tab) => !tab.fixed));

const listed = (pc: PcView): Workspace[] => workspacesOf(pc).filter((workspace) => panesOf(pc, workspace).length > 0);
/** `one` before another of `all`, or behind the last of its `peers`: what else stands there keeps its place. */
function before<T>(all: readonly T[], one: T, next: T | undefined, peers: readonly T[]): T[] {
  const rest = all.filter((other) => other !== one), at = next === undefined ? rest.indexOf(peers.filter((other) => other !== one).at(-1)!) + 1 : rest.indexOf(next);
  return [...rest.slice(0, at), one, ...rest.slice(at)];
}

/**
 * The workspaces among which `id` goes to another place, in the order of the list: a pinned one among those that are
 * pinned on its PC, a worktree among those of its repository, any other among those that stand by themselves. None where
 * its place is not to be changed here.
 */
export function peersOf(pcs: readonly PcView[], pc: PcView, id: string): string[] {
  const all = listed(pc), pins = pinsIn(pcs).flatMap((pin) => pin.on === pc && pin.kind === "workspace" && all.some((one) => one.id === pin.id) ? [pin.id] : []);
  // of all PCs the one the page belongs to keeps the pins
  if (pins.includes(id)) return isOn(ownOf(pcs)) && canBegin(pcs, pc) ? pins : [];
  if (!mayOrder(pcs, pc)) return [];
  const branches = pinnedFirst(treeOf(all), pins), ids = (workspaces: readonly Workspace[]): string[] => workspaces.map((workspace) => workspace.id);
  return [ids(branches.flatMap(({ workspace }) => workspace.loose || pins.includes(workspace.id) ? [] : [workspace])), ...branches.map(({ under }) => ids(under))].find((peers) => peers.includes(id)) ?? [];
}

/** The workspaces of a PC stand in this order at once, and it hears of that by `ask`, after what was asked of it before. */
export const orderAll = (pc: PcView, order: readonly string[], ask: () => Promise<Outcome>): Promise<Outcome | null> => arrange(`${pc.address} workspaces`, order, ask);

async function pinBefore(pin: Pin, next: Pin | undefined): Promise<Outcome> {
  const bare = ({ pc, kind, id }: Pin): Pin => ({ ...pc !== undefined && { pc }, kind, id });
  const answer = await fetch("/v1/pin", { method: "POST", headers: { "x-herdr-machine": "1", "content-type": "application/json" }, body: JSON.stringify({ pin: bare(pin), on: true, before: next ? bare(next) : null } satisfies PinChange), signal: within(30_000) });
  if (answer.status === 204) return { failed: t.tooOld };
  return answer.ok ? { pane: null } : { failed: (await refused(await answer.json())).message };
}

/** Puts a workspace with its worktrees before another one of its peers, or behind them all: at once here, and for every device once its PC has heard of it. null: there is nothing to say of it. */
export async function putRow(pcs: readonly PcView[], pc: PcView, id: string, ahead: string | null): Promise<Outcome | null> {
  const peers = peersOf(pcs, pc, id);
  if (!peers.includes(id) || ahead === id || (ahead !== null && !peers.includes(ahead))) return null;
  const pins = pinsIn(pcs), own = pins.filter((pin) => pin.on === pc && pin.kind === "workspace" && peers.includes(pin.id)), pinned = own.find((pin) => pin.id === id);
  if (pinned) {
    const order = before(pins, pinned, own.find((pin) => pin.id === ahead), own);
    return arrange("pins", order.map(pinKey), () => pinBefore(pinned, order[order.indexOf(pinned) + 1]));
  }
  const all = listed(pc), tree = treeOf(all), top = tree.find(({ workspace }) => workspace.id === id);
  const moved = top ? before(tree, top, tree.find(({ workspace }) => workspace.id === ahead), tree.filter(({ workspace }) => peers.includes(workspace.id))) : tree.map((branch) => {
    const one = branch.under.find((other) => other.id === id);
    return one ? { ...branch, under: before(branch.under, one, branch.under.find((other) => other.id === ahead), branch.under.filter((other) => peers.includes(other.id))) } : branch;
  });
  const order = moved.flatMap(({ workspace, under }) => [workspace, ...under]).map((workspace) => workspace.id);
  // one that shows no terminal stays behind the one it stands behind
  workspacesOf(pc).forEach((one, i, told) => { if (!order.includes(one.id)) order.splice(i && order.indexOf(told[i - 1]!.id) + 1, 0, one.id); });
  return orderAll(pc, order, () => change(pc.address, { do: "order_workspaces", workspaces: order }));
}

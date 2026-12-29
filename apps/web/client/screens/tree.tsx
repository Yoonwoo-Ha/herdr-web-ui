import { Pin } from "lucide-react";
import type { ReactNode } from "react";
import type { Workspace } from "../../../../packages/wire/v1.ts";
import { familiesOf, inOrder, isOrdered, type Order } from "../agent-order.ts";
import { More } from "../more.tsx";
import { joins } from "../moves.ts";
import { Mark } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkToAsked } from "../pcs.ts";
import { PullMark } from "../pull.tsx";
import { saved, subscribeSettings } from "../settings.ts";
import { t } from "../words.ts";
import { type Branch, branchNote, nameOf } from "../workspaces.ts";
import { AgentRow, type Given, type Group, rankIn, urgentIn, useRows } from "./agent-row.tsx";
import { BRANCH, keyOf, type Place, STEP } from "./rows.tsx";

/** Whether the agents stand under their workspaces on this device: beside the list of all of them, or alone. */
export const treeNow = (): "beside" | "alone" | null => saved("ovis:sidebar-agent-tree") !== true ? null : saved("ovis:sidebar-hide-agents-list") === true ? "alone" : "beside";
export const onTree = subscribeSettings;
/** Alone they go by the order somebody chose, and until then as their tabs stand, as in today's Ovis. */
export const orderIn = (tree: "beside" | "alone", order: Order): Order => tree === "alone" && isOrdered() ? order : { ...order, by: "workspace" };

/** How they stood when the pointer or a finger came: where each stood, whom there was, and who asked. */
export interface Held { at: ReadonlyMap<string, number>; known: ReadonlySet<string>; asking: ReadonlySet<string> }
/** An agent and its helpers in the same workspace, of whom `seen` have a row. */
interface Family { agent: Place; helpers: readonly Place[]; seen: readonly Place[]; /** Whether somebody unfolded them. */ open: boolean }
/** What stands under a workspace: one of its agents, or one of its worktrees with those in it. */
export interface Twig { key: string; workspace?: Workspace; families: readonly Family[]; /** Those in the worktree that have no row. */ hidden: readonly Place[]; /** It has more than one agent that no other in it has started, and whether they show. */ several: boolean; open: boolean }

interface Seen {
  agentsOf: (workspace: Workspace) => readonly Place[]; groupOf: (place: Place) => Group; order: Order; /** By their keys: those stand first. */ pinned: readonly string[];
  chosen: string | undefined; held: Held | null; /** Whether what stands under this one shows. */ isOpen: (workspace: Workspace) => boolean; /** The same of an agent's helpers. */ unfolds: (agent: Place) => boolean;
}
export const agentKey = (place: Place): string => `agent:${keyOf(place)}`;
export const workspaceKey = (pc: PcView, { id }: Workspace): string => `workspace:${pc.address}|${id}`;

/** What stands under a workspace now, and the agents that have no row there: the workspace speaks for them. */
export function twigsOf(pc: PcView, { workspace, under }: Branch, { agentsOf, groupOf, order, pinned, chosen, held, isOpen, unfolds }: Seen): { twigs: Twig[]; /** All that there would be, folded or not, in their order. */ keys: readonly string[]; hidden: Place[] } {
  const isHere = (place: Place): boolean => keyOf(place) === chosen, open = isOpen(workspace);
  // whoever comes while a pointer is over the rows has a row once it is gone
  const isLate = (place: Place): boolean => held !== null && !held.known.has(agentKey(place)) && !isHere(place), asks = (place: Place): boolean => held ? held.asking.has(agentKey(place)) : groupOf(place) === "blocked";
  // a helper that somebody pinned stands by itself, as in the list of the agents
  const familiesIn = (one: Workspace): Place[][] => { const all = agentsOf(one); return familiesOf(all, (place) => pinned.includes(keyOf(place)) ? undefined : all.find(({ pane }) => pane.id === place.pane.parent)); };
  const seenOf = (families: readonly Place[][], shows: boolean): Family[] => families.flatMap(([first, ...helpers]) => {
    const agent = first!, seen = helpers.filter((place) => isHere(place) || (shows && !isLate(place) && (asks(place) || unfolds(agent))));
    return (shows && !isLate(agent)) || isHere(agent) || seen.length > 0 ? [{ agent, helpers, seen, open: unfolds(agent) }] : [];
  });
  const hiddenIn = (families: readonly Place[][], seen: readonly Family[], shows: boolean): Place[] => {
    const rows = new Set(seen.flatMap(({ agent, seen }) => [agent, ...seen]));
    // of the helpers that somebody folded away one still comes out while it asks
    return families.flat().filter((place) => !rows.has(place) && (!shows || isLate(place) || groupOf(place) === "blocked"));
  };
  const compare = inOrder(order), at = ({ key }: { key: string }): number => held?.at.get(key) ?? Number.MAX_SAFE_INTEGER;
  /** Each stands by its agent, and by its own name where that has another row under it. */
  const sort = <T extends { key: string; all: readonly Place[]; name?: string | undefined }>(those: readonly T[]): T[] => {
    const stands = new Map(those.map((one) => {
      const now = urgentIn(one.all, groupOf), stood = one.name === undefined ? one.all[0] : one.all.find((place) => groupOf(place) === now);
      return [one, { rank: one.all.some((place) => pinned.includes(keyOf(place))) ? -1 : rankIn(order, now), ranked: { title: one.name ?? stood?.pane.title ?? "", since: stood?.pane.since, asks: now === "blocked" } }] as const;
    }));
    return those.toSorted((a, b) => { const [one, other] = [stands.get(a)!, stands.get(b)!]; return held ? at(a) - at(b) : one.rank - other.rank || compare(one.ranked, other.ranked); });
  };
  const own = familiesIn(workspace), ownSeen = own.map((family) => { const families = seenOf([family], open); return { key: agentKey(family[0]!), all: family, families, hidden: [] as Place[], open: true, shows: families.length > 0, several: false, within: [] as string[] }; });
  const worktrees = under.map((one) => {
    const families = sort(familiesIn(one).map((all) => ({ key: agentKey(all[0]!), all }))).map(({ all }) => all), known = families.filter((family) => !family.every(isLate)), several = known.length > 1, key = workspaceKey(pc, one);
    const isNew = held !== null && !held.known.has(key), here = one.panes.some((pane) => chosen === `${pc.address}|${pane}`), shows = several ? open && isOpen(one) : open || here, seen = seenOf(families, shows);
    // in one row with its agent it cannot speak for another one
    return { key, workspace: one, all: families.flat(), families: seen, hidden: several ? hiddenIn(families, seen, shows) : [], open: shows, shows: here || (open && !isNew), several, name: several ? nameOf(one) : undefined, within: families.map(([agent]) => agentKey(agent!)) };
  });
  const all = [...ownSeen, ...worktrees], sorted = sort(all);
  const twigs = sorted.filter(({ shows }) => shows);
  const told = new Set(twigs.flatMap((one) => [...one.families.flatMap(({ agent, seen }) => [agent, ...seen]), ...one.hidden]));
  return { twigs, keys: sorted.flatMap(({ key, within }) => [key, ...within]), hidden: all.flatMap((one) => one.all.filter((place) => !told.has(place) && (!open || !one.shows || isLate(place) || groupOf(place) === "blocked"))) };
}

/** The rows under a workspace. `head` is the row of a worktree with several agents, or with none. */
export function Twigs({ twigs, given, menuOf, fold, head, isPinned }: {
  twigs: readonly Twig[]; given: Given; menuOf: (workspace: Workspace) => string | undefined; fold: (agent: Place, open: boolean) => void; head: (twig: Twig) => ReactNode; /** Where no other part of the list says so. */ isPinned: (place: Place) => boolean;
}) {
  const rows = useRows(given), pin = <Pin size={12} className="flex-none text-faint" role="img" aria-label={t.pinned} />;
  const helpersAt = (step: 2 | 3, seen: readonly Place[]): ReactNode => seen.length > 0 && <ul>{seen.map((place) => <li key={keyOf(place)} ref={joins} className={`${BRANCH} ${STEP[step]}`}><AgentRow {...{ rows, place, step }} of="twig" helps /></li>)}</ul>;
  const family = ({ agent, helpers, seen, open }: Family, step: 1 | 2, worktree?: Workspace): ReactNode => {
    // the row of a worktree stands for its terminals too
    const isHere = (id: string): boolean => given.chosen === `${agent.pc.address}|${id}`, lit = isHere(agent.pane.id) || (worktree?.panes.some(isHere) === true && !seen.some(({ pane }) => isHere(pane.id)));
    return <><AgentRow {...{ rows, step, lit }} place={agent} of="twig" faint folds={helpers.length > 0 ? { open, turn: () => fold(agent, !open) } : undefined}
      behind={[worktree && nameOf(worktree), worktree && branchNote(worktree), agent.pane.topic]} {...worktree && { menu: menuOf(worktree) }}>{isPinned(agent) && pin}{worktree?.pulls && <PullMark pulls={worktree.pulls} of={agent.pc.watch ? undefined : `${agent.pc.address}|${worktree.id}`} small />}</AgentRow>{helpersAt(step === 1 ? 2 : 3, seen)}</>;
  };
  return <ul>{twigs.map((twig) => {
    const { workspace, families } = twig, one = workspace && !twig.several && families[0];
    return <li key={twig.key} ref={joins} className={`${BRANCH} ${STEP[1]}`}>{!workspace ? family(families[0]!, 1) : one ? family(one, 1, workspace) : <>
      {head(twig)}{families.length > 0 && <ul>{families.map((each) => <li key={keyOf(each.agent)} ref={joins} className={`${BRANCH} ${STEP[2]}`}>{family(each, 2)}</li>)}</ul>}</>}</li>;
  })}</ul>;
}

/** Whoever waits for somebody, where no list of the agents says so: a press lists them, and leads to one. */
export const Waits = ({ places }: { places: readonly Place[] }) => places.length === 0 ? null : <More label={t.needYou(places.length)} align="end" look="grid h-7 min-w-7 flex-none place-items-center rounded-sm hover:bg-hover aria-expanded:bg-hover touch:size-11"
  trigger={<b className="min-w-4 rounded-full bg-blocked px-1 text-center text-xs/4 font-semibold text-bg">{places.length}</b>}
  choices={places.map(({ pc, workspace, pane }, i) => ({ id: `${pc.address}|${pane.id}`, icon: () => <Mark agent={pane.agent} size={16} tint="text-text" />, label: pane.title, hint: nameOf(workspace), href: linkToAsked(pc, pane.id), ...i === 0 && { part: t.groups.blocked } }))} />;

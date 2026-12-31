import { recall, remember } from "./remember.ts";
import type { Place } from "./screens/rows.tsx";
import { saved } from "./settings.ts";

/** How the agents of the list stand: in groups by how they do or by their workspace, or in one row by who waits, what changed or their names. */
export interface Order { by: "state" | "workspace" | "waiting" | "activity" | "name"; /** Within a state: what changed last or waits longest first, or by name. */ within: "recent" | "wait" | "name"; /** Names from Z to A, or the oldest change first. */ reverse: boolean }

const KEPT = "ovis:next-agent-order";
const fields = (key: string): Record<string, unknown> => { const kept = saved(key); return typeof kept === "object" && kept !== null ? kept as Record<string, unknown> : {}; };

/** What somebody chose here, and until then what they had in today's Ovis. That says "waiting" also for whoever never chose, so it counts as no choice. */
export function orderNow(): Order {
  if (recall(KEPT) !== null) {
    const { by, within, reverse } = fields(KEPT);
    return { by: by === "workspace" || by === "waiting" || by === "activity" || by === "name" ? by : "state", within: within === "wait" || within === "name" ? within : "recent", reverse: reverse === true };
  }
  const groups = saved("ovis:agent-groups") === true, sort = fields("ovis:agent-sort"), order = fields("ovis:settings")["agentOrder"], within = saved("ovis:agent-group-sort");
  return {
    by: groups ? "state" : sort["by"] === "name" ? "name" : order === "workspace" || order === "activity" ? order : "state",
    // grouped there, whoever never chose had the longest wait first
    within: !groups || within === "recent" ? "recent" : within === "name" ? within : "wait",
    reverse: sort["reverse"] === true,
  };
}

/** null is what they had in today's Ovis. */
export const keepOrder = (order: Order | null): void => remember(KEPT, order && JSON.stringify(order));
export const isOrdered = (): boolean => recall(KEPT) !== null;

/** One agent as its order sees it: what it is called, since when it stands as it does, and whether it waits for somebody. */
export interface Ranked { title: string; since: number | undefined; asks: boolean }
/** By name as people read them: 2 comes before 10. */
const names = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const byName = (a: Ranked, b: Ranked): number => names.compare(a.title, b.title);
/** Whose change nobody knows comes last. */
const newest = (a: Ranked, b: Ranked): number => (b.since ?? 0) - (a.since ?? 0);
const oldest = (a: Ranked, b: Ranked): number => (a.since ?? Number.MAX_SAFE_INTEGER) - (b.since ?? Number.MAX_SAFE_INTEGER);
const asksFirst = (a: Ranked, b: Ranked): number => Number(b.asks) - Number(a.asks);

/** How two of them stand to each other; where neither comes first they stay as the list has them, by PC and workspace. */
export function inOrder({ by, within, reverse }: Order): (a: Ranked, b: Ranked) => number {
  switch (by) {
    case "state": return { recent: newest, wait: oldest, name: byName }[within];
    case "workspace": return () => 0;
    case "waiting": return asksFirst;
    case "activity": return (a, b) => asksFirst(a, b) || (reverse ? oldest : newest)(a, b);
    case "name": return (a, b) => byName(a, b) * (reverse ? -1 : 1);
  }
}

/** Every one that no other of `all` has started, each with those it did and those they did after it. */
export function familiesOf<T>(all: readonly T[], starterOf: (one: T) => T | undefined): T[][] {
  const rootOf = (one: T): T => {
    const passed = new Set([one]);
    for (let up = starterOf(one), root = one; ; root = up, up = starterOf(up)) {
      if (up === undefined) return root;
      // two that name each other stand each by itself, and a third with the one that started it
      if (passed.has(up)) return up;
      passed.add(up);
    }
  };
  const families = new Map(all.filter((one) => rootOf(one) === one).map((one) => [one, [one]]));
  for (const one of all) { const root = rootOf(one); if (root !== one) families.get(root)?.push(one); }
  return [...families.values()];
}
/** The agents that the list has, each with its helpers, but for one that somebody pinned. A terminal, which is there while somebody looks for it, stands by itself and has none: an agent that was started in one is nobody's helper. */
export function familiesIn(places: readonly Place[], isPinned: (place: Place) => boolean): Place[][] {
  const agents = new Map(places.flatMap((place) => place.pane.agent ? [[`${place.pc.address}|${place.pane.id}`, place] as const] : []));
  return familiesOf(places, (place) => !place.pane.agent || isPinned(place) ? undefined : agents.get(`${place.pc.address}|${place.pane.parent}`));
}

import { ChevronDown, ChevronRight, Clock } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { Status } from "../../../../packages/wire/v1.ts";
import { familiesIn, inOrder, keepOrder, type Order, orderNow } from "../agent-order.ts";
import { settings, settingsVersion, subscribeSettings } from "../settings.ts";
import { FOLDED, foldedGroups, groupNameOf, groupsNow, REGROUPED } from "../groups.ts";
import { later } from "../later.ts";
import { More } from "../more.tsx";
import { joins } from "../moves.ts";
import type { Sent } from "../outbox.ts";
import { useSigns } from "../parts.tsx";
import { remember } from "../remember.ts";
import { shows, use } from "../used.ts";
import { isOwn } from "../way.ts";
import { t } from "../words.ts";
import { nameOf } from "../workspaces.ts";
import { AgentRow, type Group, groupIn, GROUPS, rankIn, URGENCY, urgentIn, useRows } from "./agent-row.tsx";
import { useHold } from "./hold.ts";
import { drop } from "./picks.ts";
import { BUTTON, keyOf, type Place, ROW, SMALL, State, TREE } from "./rows.tsx";

const INK: Record<Group, string> = { blocked: "text-blocked", done: "text-done", working: "text-working", unknown: "text-dim", idle: "text-dim" };

/** An agent and the helpers it has started, and how the one of them stands that most needs somebody. */
interface Family { agent: Place; helpers: Place[]; now: Group }

/** Who came while the rows are held stands here, below all others and without a head. */
const NEW = "new";
/** What somebody pinned stands here, above all others. */
const PINNED = "pinned";
/** Before the name of a group that somebody made, or before nothing for the agents in none. */
const NAMED = "group:";
/** Terminals that somebody looks for stand here: nobody knows how one does. */
const TERMINALS = "terminals";
/** Where an agent stood, and whether its row was there to be seen. */
interface Stood { part: string; at: number; seen: boolean }
/** The rows as they stood when the pointer or a finger came, and what somebody has unfolded since: where each agent stood, whom there was, and who showed though it was folded away. */
interface Held { at: Map<string, Stood>; /** Whoever comes stands behind all of those. */ next: number; /** The heads there were. */ heads: ReadonlySet<string>; known: ReadonlySet<string>; asking: ReadonlySet<string>; chosen: string | undefined }

/** Every agent, by how it stands or as somebody chose, each with its helpers under it. `searching`: what is looked for shows also where it was folded away. */
export function Agents({ places, pinned, statusOf, chosen, searching, sent, open: shown, turn, isOpen, fold, menuOf, asks }: {
  places: readonly Place[]; /** By their keys, in their order. */ pinned: readonly string[]; statusOf: (place: Place) => Status; chosen: string | undefined; searching: boolean; sent: readonly Sent[];
  open: boolean; turn: () => void; isOpen: (key: string, usual?: boolean) => boolean; fold: (key: string, open: boolean) => void; menuOf: (place: Place) => string | undefined; /** That menu is here. */ asks: boolean;
}) {
  const rows = useRows({ statusOf, chosen, sent, menuOf, asks }), [order, reorder] = useOrder(), herdr = useSigns() === "herdr";
  const [groups] = useOfSettings(groupsNow), [folded, setFolded] = useOfSettings(foldedGroups);
  const foldGroup = (name: string, open: boolean): void => { const next = [...foldedGroups().filter((one) => one !== name), ...open ? [] : [name]]; remember(FOLDED, JSON.stringify(next)); setFolded(next); };
  // whoever puts one into another group sees it go at once
  useEffect(() => {
    const went = (event: Event): void => { free(); foldGroup((event as CustomEvent<string | null>).detail ?? "", true); };
    addEventListener(REGROUPED, went);
    return () => removeEventListener(REGROUPED, went);
  }, []);
  // what nobody sees any more is not closed by a key
  useEffect(() => { if (!shown) drop(); }, [shown]);
  useEffect(() => drop, []);
  const { held, free, part, over } = useHold((): Held => ({
    at: new Map(parts.flatMap(({ part, those }) => those.map((family, at) => [keyOf(family.agent), { part, at, seen: isSeen(part, family) }] as const))), next: places.length, heads: new Set(parts.map(({ part }) => part)),
    known: new Set(places.map(keyOf)), asking: new Set(places.filter((place) => groupOf(place) === "blocked").map(keyOf)), chosen,
  }));
  // what was found is not all that there is
  useLayoutEffect(() => { free(); }, [searching]);
  const groupOf = groupIn(statusOf), foldHelpers = settings.foldHelpers;
  const isPinned = (place: Place): boolean => pinned.includes(keyOf(place));
  const families = familiesIn(places, isPinned).map(([agent, ...helpers]): Family => ({ agent: agent!, helpers, now: urgentIn([agent!, ...helpers], groupOf) }));
  const asking = places.filter((place) => groupOf(place) === "blocked").length;
  /** A helper that begins to ask while the rows are held has no row before that is over, and in this choice no workspace speaks for it: the head does. */
  const isLateAsking = herdr && held !== null && places.some((place) => place.pane.parent !== undefined && groupOf(place) === "blocked" && !held.asking.has(keyOf(place)));
  /** What is open beside the list stays in sight, and while the rows are held also what was. */
  const isHere = (place: Place): boolean => [chosen, held?.chosen].includes(keyOf(place));
  const hasHere = ({ agent, helpers }: Family): boolean => [agent, ...helpers].some(isHere);

  const inGroup = new Map(families.map((family) => [family, groups && groupNameOf(groups, family.agent.pc, family.agent.pane)]));
  /** The heads are those of the groups once one of them has an agent, and the order holds within each. */
  const named = [...inGroup.values()].some((name) => name !== null) ? groups!.names : null, by = named ? null : order.by;
  /** Under which head an agent stands; without a name there is none. */
  const partOf = (family: Family): string => !family.agent.pane.agent ? TERMINALS : named ? NAMED + (inGroup.get(family) ?? "") : ofOrder(family);
  const ofOrder = ({ agent, now }: Family): string => order.by === "state" ? now : order.by === "workspace" ? `${agent.pc.address}|${agent.workspace.id}` : order.by === "waiting" && now === "idle" ? now : "";
  const isPartOpen = (part: string): boolean => searching || (part === "idle" ? isOpen("ready", false) : part.startsWith(NAMED) ? !folded.includes(part.slice(NAMED.length)) : isOpen(`agents:${part}`));
  const compare = inOrder(order), ranked = ({ agent: { pane }, now }: Family) => ({ title: pane.title, since: pane.since, asks: now === "blocked" });
  const rank = ({ now }: Family): number => named ? rankIn(order, now) : 0;
  const stand = [...families].sort((a, b) => rank(a) - rank(b) || compare(ranked(a), ranked(b))).map((family) => {
    // whoever pins one, or no more, sees it go at once
    if (isPinned(family.agent)) return { family, part: PINNED, at: pinned.indexOf(keyOf(family.agent)) };
    const part = partOf(family), stood = held?.at.get(keyOf(family.agent));
    if (stood?.part === PINNED) return { family, part, at: Number.MAX_SAFE_INTEGER };
    // one in a closed part is not seen, and comes out below all others when it begins to need somebody
    return stood && (stood.seen || stood.part === part) ? { family, part: stood.part, at: stood.at } : { family, part: held && isPartOpen(part) ? NEW : part, at: Number.MAX_SAFE_INTEGER };
  });
  /** While the rows are held their heads stand as they stood, one that comes stands below them all, and that of the ready ones stays though the last has begun to work. */
  const isLate = (part: string): boolean => held !== null && part !== NEW && part !== PINNED && !held.heads.has(part);
  const parts: { part: string; those: Family[] }[] = [...new Set([PINNED, ...held?.heads ?? [], ...named ? [...named, ""].map((name) => NAMED + name) : by === "state" ? GROUPS : by === "waiting" ? ["", "idle"] : [], ...stand.map(({ part }) => part).filter((part) => part !== NEW), NEW])].sort((a, b) => Number(isLate(a)) - Number(isLate(b)))
    .map((part) => ({ part, those: stand.filter((one) => one.part === part).sort((a, b) => a.at - b.at).map(({ family }) => family) })).filter(({ part, those }) => those.length > 0 || (part === "idle" && held?.heads.has(part)));

  const isSeen = (part: string, family: Family): boolean => part === NEW || isPartOpen(part) || hasHere(family);
  // who has come since or was unfolded keeps that place too
  useEffect(() => {
    if (held) for (const { part, those } of parts) for (const family of those) {
      const key = keyOf(family.agent), stood = held.at.get(key);
      held.at.set(key, { part, at: stood?.part === part ? stood.at : held.next++, seen: isSeen(part, family) });
    }
  });

  const row = (place: Place, said: boolean, helpers?: readonly Place[], open = false): ReactNode => {
    const { pc, workspace, pane } = place, helps = helpers === undefined;
    return <AgentRow {...{ rows, place, helps, said }} step={helps ? 1 : 0} faint={helps || (groupOf(place) === "idle" && (isPinned(place) || (by !== "state" && by !== "waiting")))} behind={[...by === "workspace" && !isPinned(place) ? [] : [nameOf(workspace), pc.id !== null && pc.name], pane.topic]}
      folds={helpers?.length ? { open, turn: () => fold(`helpers:${keyOf(place)}`, !open) } : undefined} />;
  };
  const family = ({ agent, helpers }: Family, said: boolean): ReactNode => {
    const key = keyOf(agent), open = searching || isOpen(`helpers:${key}`, !foldHelpers);
    // folded away, one still comes out while it asks
    const seen = helpers.filter((place) => (!held || held.known.has(keyOf(place))) && (open || isHere(place) || (held ? held.asking.has(keyOf(place)) : groupOf(place) === "blocked")));
    return <li key={key} ref={joins}>{row(agent, said, helpers, open)}{seen.length > 0 && <ul>{seen.map((place) => <li key={keyOf(place)} ref={joins} className={TREE}>{row(place, said)}</li>)}</ul>}</li>;
  };

  const Arrow = shown ? ChevronDown : ChevronRight;
  return <section ref={part} className={`agents flex flex-col ${shown ? "min-h-22.5 flex-1 basis-0" : "flex-none"}`} {...over}>
    <div className="flex h-9 flex-none items-center px-2 text-dim touch:h-12">
      <h2 className="min-w-0 flex-1"><button type="button" {...use("list_fold")} className={`group h-7 hover:bg-row-hover touch:h-11 ${ROW} ${SMALL}`} aria-expanded={shown} onClick={turn}>{t.agents}<span className="text-faint tabular-nums">{families.filter(({ agent }) => agent.pane.agent).length}</span>
        {/* folded, it still says at once that somebody asks, and where they do not stand on top */}
        {shown && asking > 0 && (isLateAsking || (by !== "state" && by !== "waiting")) && <span className="text-blocked">{t.needYou(asking)}</span>}
        <Arrow size={14} className={shown ? "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" : ""} />
        {!shown && asking > 0 && <b className="ml-auto min-w-4 rounded-full bg-blocked px-1 text-center text-xs/4 font-semibold text-bg" role="img" aria-label={t.needYou(asking)}>{asking}</b>}</button></h2>
      <Arrange order={order} arrange={(change) => { reorder(change); free(); }} />
    </div>
    {/* Chrome would scroll all rows up for one that comes below them */}
    {shown && <div className={`scrolls min-h-0 flex-1 pb-2 pl-2 ${held ? "[overflow-anchor:none]" : ""}`}>{parts.map(({ part, those }) => {
      const open = part === NEW || isPartOpen(part), group = GROUPS.find((one) => one === part), name = part.startsWith(NAMED) ? part.slice(NAMED.length) : null, space = by === "workspace" && name === null && ![NEW, PINNED, TERMINALS].includes(part) ? those[0]?.agent : undefined, title = part === TERMINALS ? t.terminal : name === null ? space && nameOf(space.workspace) : name || t.noGroup, Arrow = open ? ChevronDown : ChevronRight;
      const urgent = those.flatMap(({ agent, helpers }) => [agent, ...helpers]).sort((a, b) => URGENCY.indexOf(groupOf(a)) - URGENCY.indexOf(groupOf(b)))[0]!, count = <span className="text-faint tabular-nums">{those.length}</span>;
      const head = `min-h-6.5 hover:bg-row-hover touch:min-h-11 ${ROW} ${SMALL} text-dim`;
      return <section key={part} {...part === PINNED && those.some(({ agent }) => isOwn(agent.pc.address)) && shows("agent_pinned")} className={`not-first:pt-1 ${part === "" ? "not-first:mt-1 not-first:border-t not-first:border-hair" : ""}`} aria-label={group ? t.groups[group] : part === PINNED ? t.pinned : title ?? t.agents}>
        {group === "idle" ? <h3><button type="button" {...use("list_fold")} className={head} aria-expanded={open} onClick={() => fold("ready", !open)}>{t.groups.idle}{count}<Arrow size={14} className="-mr-px ml-auto" /></button></h3>
          : group || part === PINNED ? <h3 className={group === "done" && herdr ? "text-behind" : group ? INK[group] : "text-dim"}><button type="button" {...use("list_fold")} className={`group min-h-6.5 hover:bg-row-hover touch:min-h-11 ${ROW} ${SMALL}`} aria-expanded={open} onClick={() => fold(`agents:${part}`, !open)}>{group ? t.groups[group] : t.pinned}{count}<Arrow size={14} className={`-mr-px ml-auto text-dim ${open ? "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 touch:opacity-100" : ""}`} /></button></h3>
          : title !== undefined && <h3><button type="button" {...use("list_fold")} className={`group ${head}`} aria-expanded={open} onClick={() => name === null ? fold(`agents:${part}`, !open) : foldGroup(name, !open)}><span className="min-w-0 truncate">{title}</span>{space && space.pc.id !== null && <span className="flex-none text-faint">{space.pc.name}</span>}{(!open || name !== null) && count}
            <span className="ml-auto flex items-center gap-2">{!open && <State place={urgent} status={statusOf(urgent)} sent={sent} />}<Arrow size={14} className={`-mx-px ${open ? "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 touch:opacity-100" : ""}`} /></span></button></h3>}
        <ul>{those.filter((each) => open || hasHere(each)).map((each) => family(each, group === "blocked"))}</ul>
      </section>;
    })}</div>}
  </section>;
}

export const useArrange = later(() => import("./arrange.tsx"));
/** What `read` says of the settings, and what puts something in its place until they change. An effect hears of them only a moment after the first picture, in which the PC may have told what holds there. */
function useOfSettings<T>(read: () => T): [is: T, put: (is: T) => void] {
  const version = useSyncExternalStore(subscribeSettings, settingsVersion), [kept, keep] = useState(() => ({ version, is: read() })), now = kept.version === version ? kept : { version, is: read() };
  if (now !== kept) keep(now);
  // the settings may have changed since this was drawn: what somebody presses now comes after that
  return [now.is, (is) => keep({ version: settingsVersion(), is })];
}
/** The order somebody chose for the agents, and what changes it. */
export function useOrder(): [order: Order, reorder: (change: Partial<Order>) => void] {
  // the settings lie over the list, and have the same choice
  const [order, setOrder] = useOfSettings(orderNow);
  return [order, (change) => { const next = { ...order, ...change }; setOrder(next); keepOrder(next); }];
}
/** The clock at the head of the agents: how they stand, and what there is to say more of the order that holds. */
export function Arrange({ order, arrange }: { order: Order; arrange: (change: Partial<Order>) => void }) {
  const part = useArrange(), Now = part ? part.ICONS[order.by] : order.by === "state" && Clock;
  return <More label={`${t.sortAgents}: ${t.orders[order.by]}`} align="start" look={`${BUTTON} aria-expanded:bg-hover`} trigger={Now && <Now size={16} />} choices={part?.choicesOf(order, arrange) ?? []} />;
}

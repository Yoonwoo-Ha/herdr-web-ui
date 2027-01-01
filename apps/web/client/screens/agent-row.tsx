import { BellOff, ChevronDown, ChevronRight, ListChecks } from "lucide-react";
import { type ReactNode, useSyncExternalStore } from "react";
import { leftOf } from "../../../../packages/wire/context.ts";
import type { Status } from "../../../../packages/wire/v1.ts";
import type { Order } from "../agent-order.ts";
import { later } from "../later.ts";
import type { Sent } from "../outbox.ts";
import { Mark, useNow } from "../parts.tsx";
import { linkToAsked, questionIn } from "../pcs.ts";
import { nameOf } from "../workspaces.ts";
import { saved, settings, subscribeSettings } from "../settings.ts";
import { awayAt, use, Whose } from "../used.ts";
import { age, t } from "../words.ts";
import type { AskedRow } from "./list-menu.tsx";
import { usePicks } from "./picks.ts";
import { Asks, Behind, keyOf, type Place, ROW, SMALL, State, Time } from "./rows.tsx";

/** How agents stand, as they are grouped: who waits for somebody first. */
export const GROUPS = ["blocked", "done", "working", "unknown", "idle"] as const;
export type Group = typeof GROUPS[number];
/** An agent stands with its helpers where the one of them stands that most needs somebody; what still works is not done. */
export const URGENCY: readonly Group[] = ["blocked", "working", "done", "unknown", "idle"];
export const groupIn = (statusOf: (place: Place) => Status) => (place: Place): Group => place.pane.failed ? "blocked" : statusOf(place);
export const urgentIn = (places: readonly Place[], groupOf: (place: Place) => Group): Group => URGENCY.find((group) => places.some((place) => groupOf(place) === group)) ?? "idle";
/** What else has parts of its own comes in the order of those. */
export const rankIn = ({ by }: Order, now: Group): number => by === "state" ? GROUPS.indexOf(now) : by === "waiting" ? Number(now === "idle") : 0;

/** The words of what is left of its context. */
const useTold = later(() => import("../ring.tsx"));
const showsContext = (): boolean => saved("ovis:sidebar-context") === true;

/** What all rows of agents go by. */
export interface Given { statusOf: (place: Place) => Status; chosen: string | undefined; sent: readonly Sent[]; menuOf: (place: Place) => string | undefined; /** That menu is here. */ asks: boolean; /** The worktree row whose context menu is open now. */ asked?: AskedRow | undefined }
type Rows = Given & { now: number; shares: boolean; told: ReturnType<typeof useTold>; picks: ReturnType<typeof usePicks> };
export function useRows(given: Given): Rows {
  const now = useNow(), shares = useSyncExternalStore(subscribeSettings, showsContext);
  return { ...given, now, shares, told: useTold(shares), picks: usePicks() };
}

/** What it waits for, in a few lines. */
function asksOf({ pc, pane }: Place): string {
  const asks = pc.connection === "live" ? questionIn(pc, pane.id) : undefined, text = [asks?.text, asks?.about].filter(Boolean).join("\n") || (pane.handed ? `“${pane.handed.reason}”` : "");
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

/** How far it is with its plan, under the link of its row: that says the rest where a pointer rests. */
const Plan = ({ done, total }: NonNullable<Place["pane"]["plan"]>) => <small role="img" aria-label={t.planOf(done, total)} className={`flex flex-none items-center gap-1 text-dim tabular-nums ${SMALL}`}><ListChecks size={12} className={done === total ? "text-done" : "text-working"} />{done}/{total}</small>;

/** Where a row begins: at the edge, or one, two or three steps in. */
const STEPS = ["min-h-7", "min-h-6.5 pl-8", "min-h-6.5 pl-14", "min-h-6.5 pl-20"] as const;

/** The row of an agent, wherever it stands. */
export function AgentRow({ rows, place, of = "agent", step = 0, helps = false, faint = helps, behind = [], lit = rows.chosen === keyOf(place), menu, folds, said = false, children }: {
  rows: Rows; place: Place; /** Begins the name of its link, which no other row has. */ of?: string; step?: 0 | 1 | 2 | 3; /** Another one has started it. */ helps?: boolean; faint?: boolean; behind?: readonly (string | false | null | undefined)[]; lit?: boolean; /** That of its worktree, whose row this is as well: the menu has the choices of both. */ menu?: string | undefined;
  /** It has helpers under it, which that folds away. */ folds?: { open: boolean; turn: () => void } | undefined; /** The heading above it says that it needs somebody. */ said?: boolean; /** Signs of its workspace. */ children?: ReactNode;
}) {
  const { pane, pc } = place, { now, shares, told, sent } = rows, status = rows.statusOf(place), picked = rows.picks.has(keyOf(place)), onMenu = menu !== undefined && rows.asked?.key === menu && rows.asked.agent === pane.id, own = rows.menuOf(place), id = `${of}-${encodeURIComponent(keyOf(place))}`;
  const about = behind.filter((text) => text && text !== pane.title).join(" · "), time = pane.since !== undefined && status !== "unknown" && age(now - pane.since), context = shares ? pane.context : undefined, left = context && leftOf(context), notes = helps ? undefined : pane.notes?.join(" · ");
  // the link lies over all of the row, and under the button in it
  return <Whose address={pc.address}><div {...awayAt(pc.address)} data-menu={menu ?? own} data-agent={menu && pane.id} data-asked={onMenu ? "" : undefined} data-row={keyOf(place)} className={`group/row ${ROW} relative data-drawn:opacity-55 touch:min-h-11 ${picked || onMenu ? `bg-accent-soft text-strong shadow-[inset_0_0_0_1px_var(--accent)] ${lit ? "font-semibold" : ""}` : lit ? "bg-row font-semibold text-strong" : "hover:bg-row-hover"} ${STEPS[step]} ${notes ? "flex-wrap gap-y-0 py-1" : ""}`}>
    <a {...use("list_agent")} id={id} href={linkToAsked(pc, pane.id)} aria-labelledby={`${id} ${id}-now`} aria-current={lit ? "page" : undefined} title={[[pane.title, about, time].filter(Boolean).join(" · "), pane.plan && [t.planOf(pane.plan.done, pane.plan.total), pane.plan.current].filter(Boolean).join(" · "), context && told?.says(context), notes, asksOf(place)].filter(Boolean).join("\n")} className={`flex min-w-0 flex-1 items-center gap-2 rounded-md after:absolute after:inset-0 after:rounded-md [&>small]:relative [&>small]:z-1 ${lit || picked || onMenu ? "" : faint ? "text-name" : "text-text"}`}>
      {picked && <span className="sr-only">{t.picked} · </span>}<Mark agent={pane.agent} size={step > 0 ? 14 : 16} tint="text-text" />{settings.twoRows ? <span className="min-w-0">
        <span className="title block truncate leading-5">{pane.title}</span>
        <small className="block truncate pb-0.5 text-xs text-dim">{nameOf(place.workspace)}{pane.topic && pane.topic !== pane.title && ` · ${pane.topic}`}</small>
      </span> : <span className="title min-w-0 truncate leading-5">{pane.title}</span>}<Behind lit={lit || onMenu} time={shares && !helps && time}>{!settings.twoRows && !helps && about}</Behind>{children}
    </a>
    {rows.asks && own && <Asks name={pane.title} />}
    {folds && <button type="button" {...use("list_helpers")} className="relative -mx-1 grid size-6 flex-none place-items-center rounded-sm text-dim hover:bg-hover touch:size-11" aria-label={t.helpersOf(pane.title)} aria-expanded={folds.open} onClick={folds.turn}>{folds.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>}
    <span id={`${id}-now`} className="contents">{pane.quiet && <BellOff size={12} className="flex-none text-faint" role="img" aria-label={t.muted} />}{pane.plan && <Plan {...pane.plan} />}{!shares && !helps && time && <Time lit={lit || onMenu}>{time}</Time>}
      {/* behind a time its place is kept where nobody knows it, so that those stand in one line */}
      {shares && (left !== undefined || (!helps && time)) && <small className={`flex-none text-right tabular-nums ${SMALL} ${!helps && time ? "min-w-[2.85em]" : ""} ${left !== undefined && left <= 20 ? "text-blocked" : "text-dim"}`} {...context && { role: "img", "aria-label": told?.says(context) }}>{left !== undefined && `${left}%`}</small>}<State place={place} status={status} sent={sent} said={said} /></span>
    {notes && <small className={`order-3 w-full truncate pl-6 text-dim ${SMALL}`}>{notes}</small>}
  </div></Whose>;
}

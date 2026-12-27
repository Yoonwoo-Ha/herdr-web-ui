import { Ellipsis } from "lucide-react";
import type { ReactNode } from "react";
import type { Pane, Status, Workspace } from "../../protocol/v1.ts";
import { isTrouble, type Sent } from "../outbox.ts";
import { StatusSign, useSigns } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { t } from "../words.ts";

/** A pane where it stands. */
export interface Place { pc: PcView; workspace: Workspace; pane: Pane }
export const keyOf = ({ pc, pane }: Place): string => `${pc.address}|${pane.id}`;

// Two sizes of type: names have that of the list, all else in it this share of it.
// And two lines where things begin: signs at 16px and the names behind them at 40; one step in, signs at 40 and names at 62.
export const SMALL = "text-[.885em]/5 font-normal";
export const ROW = "flex w-full items-center gap-2 rounded-md px-2 text-left";
/** The place of the sign before a name. */
export const SIGN = "grid w-4 flex-none place-items-center";
/** A button that is only its icon, in a row of the list. */
export const BUTTON = "grid size-7 flex-none place-items-center rounded-sm hover:bg-hover touch:size-11";
/** What a row can do, at its end for a finger, which knows nothing of resting on it, and before the signs there once a mouse or the keys are at the row (`group/row`); or over the row, at `at`, where that is `of` a menu but not around the button. */
// it leaves the focus where one types: the menu gives it back there
export const Asks = ({ name, of, at }: { name: string } & ({ of: string; at: string } | { of?: never; at?: never })) => <button type="button" data-asks data-menu={of} aria-haspopup="menu" aria-label={t.tabActions(name)} title={t.tabActions(name)} onMouseDown={(event) => event.preventDefault()} className={`grid flex-none place-items-center rounded-sm text-dim opacity-0 group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 hover:bg-hover hover:text-strong touch:opacity-100 ${of ? `absolute inset-y-0 my-auto ${at}`
  : "absolute h-6 w-0 overflow-hidden group-hover/row:relative group-hover/row:w-6 group-has-focus-visible/row:relative group-has-focus-visible/row:w-6 touch:relative touch:order-2 touch:-mx-2 touch:h-11 touch:w-11"}`}><Ellipsis size={16} /></button>;
/** The lines from a row to those under it: one down along them, one across to each. */
export const TREE = "relative before:absolute before:top-0 before:bottom-0 before:left-4 before:w-px before:bg-hair-strong first:before:-top-1.5 last:before:bottom-1/2 after:absolute after:top-1/2 after:left-4 after:h-px after:w-2.75 after:bg-hair-strong";

/** The same where rows stand under one of those again: across to the first row in it, one, two or three steps in. */
export const BRANCH = "relative before:pointer-events-none before:absolute before:top-0 before:bottom-0 before:z-1 before:w-px before:bg-hair-strong first:before:-top-1.5 last:before:bottom-auto last:before:h-3.25 first:last:before:h-4.75 after:pointer-events-none after:absolute after:top-3.25 after:h-px after:w-2.75 after:bg-hair-strong touch:last:before:h-5.5 touch:first:last:before:h-7 touch:after:top-5.5";
export const STEP = ["", "before:left-4 after:left-4", "before:left-9.75 after:left-9.75", "before:left-15.75 after:left-15.75"] as const;

/** Since when one stands as it does. */
export const Time = ({ lit, className = "", children }: { lit: boolean; className?: string; children: string }) => <small className={`flex-none tabular-nums ${SMALL} ${lit ? "text-dim" : "text-faint"} ${className}`}>{children}</small>;

/** What stands dim behind a name, up to the end of the row. It gives way first, and what is left of it goes when that is only a few letters: it falls below the line, unseen. */
// the first in it has the type of the name, whose line the smaller type then stands on. With a `time` that gives way next, and stands at the end: the words fall below it
export const Behind = ({ lit, time, children }: { lit: boolean; time?: string | false | undefined; children?: ReactNode }) => <span className={`-ml-2 flex h-5 min-w-0 flex-[1_99999999_auto] flex-wrap items-baseline overflow-hidden pl-2 leading-5 ${time ? "flex-row-reverse" : ""}`}><i aria-hidden className="w-0">{"\u200b"}</i>
  {time && <Time lit={lit} className="pl-2">{time}</Time>}{children && <span className={`${time ? "mr-auto" : ""} max-w-max min-w-0 flex-[1_1_4.5em] truncate ${SMALL} ${lit ? "text-dim" : "text-faint"}`}>{children}</span>}</span>;

export const troubleIn = (sent: readonly Sent[], { pc, pane }: Omit<Place, "workspace">): boolean => sent.some((item) => item.address === pc.address && item.pane === pane.id && isTrouble(item));
export const openIn = (sent: readonly Sent[], { pc, pane }: Omit<Place, "workspace">): boolean => sent.some((item) => item.address === pc.address && item.pane === pane.id && item.state === "waiting");

/** `said`: the heading it stands under says already that it needs somebody. */
export function State({ place, status, sent, said = false }: { place: Place; status: Status; sent: readonly Sent[]; said?: boolean }): ReactNode {
  const pill = useSigns() === "herdr" && status === "blocked" && !place.pane.failed && !said;
  if (troubleIn(sent, place)) return <small className={`flex-none text-blocked ${SMALL}`}>{t.notHandedOver}</small>;
  if (openIn(sent, place)) return <small className={`flex-none ${SMALL}`}>{t.unsent}</small>;
  // nobody tells the status of a plain terminal
  return place.pane.agent && <span className={`grid flex-none place-items-center ${pill || place.pane.backgroundCount ? "" : "w-3"}`}><StatusSign pill={pill} status={status} failed={place.pane.failed} background={place.pane.background} count={place.pane.backgroundCount} /></span>;
}

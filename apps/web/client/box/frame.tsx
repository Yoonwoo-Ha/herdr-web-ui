import { Ellipsis, type LucideIcon } from "lucide-react";
import { createContext, type PointerEventHandler, type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { type Choice, More } from "../more.tsx";
import { CARD, SMALL } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { type Shown, shows } from "../used.ts";
import { t } from "../words.ts";

/** What the tab in sight says of its box: `title` is all of where it is, and `count` how much there is of it. */
export interface InSight { name: string; icon: LucideIcon; title?: string | undefined; count?: ReactNode }

/** A picture in a tab. */
export interface Neighbour { id: number; pane: Pane; path: string }

/** What stands at the two ends of a box's title, by where it is shown: the way back on a phone, the pin and the cross on a PC. */
export interface Ends {
  before?: ReactNode; after?: ReactNode;
  /** Goes where the way back on a phone leads. */
  back?: () => void;
  /** Told while somebody writes in it, so that nothing else takes its place. */
  editing?: (on: boolean) => void;
  /** Told what is to be done once somebody closes it, and null for nothing. */
  leaves?: (does: (() => void) | null) => void;
  /** Shows another thing in this very box. `meant`: what its name stands for. */
  show: (at: string, meant?: boolean) => void;
  /** Takes a file from its box to the whole page: a row of its menu, as a narrow box has no room for one more button. */
  large?: (() => void) | undefined;
  /** Opens the box again that was closed last, where there is one. */
  reopen?: (() => void) | undefined;
  /** The tabs that stand over it in place of its title. Its size and its place are in its menu then. */
  rail?: ((shown?: InSight) => ReactNode) | undefined;
  /** What its menu does with the box itself. */
  more?: readonly Choice[];
  /** The pictures that stand in the tabs beside it, of which it is the one with `id`; `bring` shows the tab of one. */
  pictures?: { id: number; all: readonly Neighbour[]; bring: (id: number) => void } | undefined;
  /** The address at which a link in it shows another file, where that is not a box of the pane. */
  linkFor?: (at: string) => string;
}

/** On a phone the page is the box, and its tools are those of a header. */
export const TOOL = `${SMALL} max-wide:size-8.5 max-wide:text-text`;

/** What can be done with the box itself, where what it shows has no menu of its own. */
export const BoxMenu = ({ more = [] }: { more: Ends["more"] | undefined }): ReactNode => more.length > 0 && <More label={t.more} look={TOOL} trigger={<Ellipsis size={18} />} choices={more} />;

/** The files that stand in the boxes of this workspace, by their paths, and whether each is in sight. */
export const OpenFiles = createContext<ReadonlyMap<string, boolean>>(new Map());

/** `covered`: something lies over it, as the open list on a phone. */
export interface BoxProps { pc: PcView; pane: Pane; ends: Ends; covered?: boolean }

/** The row over a box with tabs, which is no part of its card, as the tabs of the workspace are none of a pane's. The switch goes below where it would leave them no room. */
export const Rail = ({ before, tabs, tools, after }: Pick<Ends, "before" | "after"> & { tabs: ReactNode; tools?: ReactNode }) => <header className="@container flex-none bg-chrome pb-0.75">
  <div className="flex min-h-8.5 items-center @max-[389px]:has-[>nav]:flex-wrap @max-[389px]:has-[>nav]:gap-y-1 @max-[389px]:[&>nav]:order-last @max-[389px]:[&>nav]:basis-full @max-[389px]:[&>nav>*]:flex-1 @max-[389px]:[&>nav>*]:justify-center">
    {before}{tabs}<span className="w-1 flex-none" />{tools}{after}
  </div>
</header>;

/** The button of a head that had the keyboard as that went, and where its box stood. */
let left: { place: Element | null; button: string } | null = null;
/** Which button of a head it is: by its tab and its place in that, as two files may have one name, and any other by its words. */
function buttonOf(one: Element): string {
  const tab = one.closest<HTMLElement>("[data-file]");
  return tab ? `${tab.dataset["file"]} ${Array.from(tab.querySelectorAll("button")).indexOf(one as HTMLButtonElement)}` : one.getAttribute("aria-label") ?? one.textContent;
}
/**
 * What a box shows is drawn by another part as soon as it is known, with a head of its own: whoever had the keyboard at a button there has it at the same one of the new head.
 * That is as it is drawn: a folder takes the keyboard next, unless somebody has gone elsewhere.
 */
function useSameButton(): RefObject<HTMLElement | null> {
  const box = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const own = box.current!, place = own.parentElement, had = left?.place === place ? left.button : null;
    if (had !== null && document.activeElement === document.body) [...own.querySelectorAll<HTMLElement>("header button")].find((one) => buttonOf(one) === had)?.focus({ preventScroll: true });
    return () => {
      const has = document.activeElement;
      if (!has?.closest("header button") || !own.contains(has)) return;
      left = { place, button: buttonOf(has) };
      // the new one is drawn in this very moment, or none is
      queueMicrotask(() => { left = null; });
    };
  }, []);
  return box;
}

/** A box that hangs on a pane: what it shows, by name and place, and its tools. On a phone a place without room beside the name is left out, and no crumb of it stays. */
export const Frame = ({ icon: Icon, name, is, on, place, whole, tabs, tools, said, before, after, rail, onPointerDown, children }: Pick<Ends, "before" | "after" | "rail"> & { icon: LucideIcon; name: string; /** What it shows, as that is counted. */ is?: Shown; /** Whether somebody is in it: one of which nobody asks that is lit as it is. */ on?: boolean; place?: ReactNode; /** All of the path that `place` is a part of. */ whole?: string; /** They stand where its name and its sign would, which one of them says already. */ tabs?: ReactNode; tools?: ReactNode; said?: string | null; onPointerDown?: PointerEventHandler | undefined; children: ReactNode }) => { const box = useSameButton(); return rail ? (
  <section ref={box} {...is && shows(is)} className="box flex h-full min-h-0 min-w-0 flex-1 flex-col" aria-label={name} onPointerDown={onPointerDown}>
    <Rail before={before} tabs={rail({ name, icon: Icon, title: whole, count: whole === undefined && place })} tools={tools} after={after} />
    <div data-card className={CARD}>
      <p role="status" className="flex-none border-b border-hair px-safe-3 py-2 text-xs text-dim empty:hidden">{said}</p>
      {children}
    </div>
  </section>
) : (
  <section ref={box} {...is && shows(is)} data-on={on || undefined} className={`box h-full min-h-0 min-w-0 flex-1 ${CARD}`} aria-label={name} onPointerDown={onPointerDown}>
    <header className={`@container flex-none border-b border-hair pt-safe wide:pt-0 ${on ? "bg-tab" : "bg-chrome"}`}>
      {/* where a switch would leave no room for the name or the cross it stands below, on a small phone or in a narrow box */}
      <div className="flex h-12.75 items-center gap-1 px-safe-3 @max-[389px]:has-[>nav]:h-auto! @max-[389px]:has-[>nav]:flex-wrap @max-[389px]:has-[>nav]:gap-y-1.5 @max-[389px]:has-[>nav]:py-2 @max-[389px]:[&>nav]:order-last @max-[389px]:[&>nav]:basis-full @max-[389px]:[&>nav>*]:flex-1 @max-[389px]:[&>nav>*]:justify-center wide:h-8 wide:pr-0.75 wide:pl-2.5 wide:text-xs wide:touch:h-11">
        {before || !tabs && <Icon size={16} className="mr-1 flex-none text-dim wide:size-3.5" />}
        {tabs ? <div data-title className="flex min-w-0 flex-1"><h2 className="sr-only">{name}</h2>{tabs}</div> : <h2 data-title className={`flex min-w-0 flex-1 items-baseline gap-2 font-semibold tracking-tight max-wide:h-[1lh] max-wide:flex-wrap max-wide:overflow-hidden ${on === false ? "text-dim" : "text-strong"}`}><span className="max-w-full flex-none truncate">{name}</span>{place && <small className="min-w-0 truncate max-wide:flex-1 max-wide:basis-12 font-mono text-xs font-normal text-dim" title={whole}>{place}</small>}</h2>}
        {tools}{after}
      </div>
    </header>
    <p role="status" className="flex-none border-b border-hair px-safe-3 py-2 text-xs text-dim empty:hidden">{said}</p>
    {children}
  </section>
); };

export const Note = ({ children }: { children: ReactNode }) => <p className="m-auto min-h-0 max-w-full overflow-y-auto p-8 text-center text-dim">{children}</p>;
/** The two or more faces of one box, one tap apart. */
export const Switch = ({ label, children }: { label: string; children: ReactNode }) => <nav aria-label={label} className="flex flex-none gap-0.5 rounded-md bg-key p-0.5 shadow-[inset_0_0_0_1px_var(--hair)]">{children}</nav>;
export const PART_OF_SWITCH = "flex h-6 items-center gap-1.5 rounded-sm px-3 text-xs font-semibold tracking-tight whitespace-nowrap text-dim aria-pressed:bg-tab aria-pressed:text-strong aria-pressed:shadow-[inset_0_0_0_1px_var(--hair-strong)] touch:h-9";
export const ROW = "flex min-h-7 w-full items-center gap-2 rounded-md pr-2 text-left text-sm hover:bg-row-hover touch:min-h-11 touch:text-base";

import { panesIn } from "../../../../packages/wire/shape.ts";
import type { Change, Pane, Tab, Workspace } from "../../../../packages/wire/v1.ts";
import type { PcView } from "../pc.ts";
import { paneOf, workspacesOf } from "../pcs.ts";
import { runOf } from "../run.ts";
import { carry, type Carries } from "../tiles/carry.ts";
import { inHead, onScreen, screenNow } from "../tiles/show.ts";
import { puts } from "../tiles/targets.ts";
import { draw, goes, NOWHERE, type Onto, takesUp, type There } from "./draw.ts";
import type { Layout } from "./tabs.tsx";

/** A tab of a workspace, and the pane of it that a press on it opens. */
export interface Drawn { /** All PCs as they are at any later moment, also once this tab is gone. */ pcs: () => readonly PcView[]; pc: PcView; workspace: Workspace; tab: Tab; front: Pane; label: string; layout: Layout }

/** Where a tab goes besides to another place in its `row`: beside a pane on the screen or onto a workspace of the list, for everybody. On what is only shown there it is shown too, and stays; and so it is on all of the screen where the PC cannot put it there, whose tabs go only onto a workspace, and with one pane. `now` tells of it anew each time: somebody may divide it meanwhile. */
function ontoOf(row: HTMLElement, tab: HTMLElement, now: () => Drawn | undefined): Onto | undefined {
  const one = now();
  if (!one) return undefined;
  const run = runOf(one.pc), screen = onScreen({ key: `${one.pc.address}|${one.front.id}`, run, name: one.label, sign: tab.querySelector("a > :first-child"), among: row });
  /** That pane is still there: it may end while the tab goes on with the others in it. */
  const stays = (): boolean => { const it = now(); return it !== undefined && runOf(it.pc) === run && paneOf(it.pc, one.front.id) !== undefined; };
  const moves = (on: HTMLElement | null | undefined): Change | undefined => {
    const it = now(), menu = on?.dataset["menu"], shape = it?.tab.shape, to = it?.layout.may ? workspacesOf(it.pc).find(({ id }) => id !== it.workspace.id && menu === `workspace:${it.pc.address}|${id}`) : undefined;
    return shape && "pane" in shape && to ? { do: "to_workspace", pane: shape.pane, workspace: to.id } : undefined;
  };
  const moving = carry(one.pcs, () => { const it = now(); return it && it.layout.may && stays() ? { ...it, pane: it.front, all: true } : undefined; }, { name: one.label, sign: tab.querySelector("a > :first-child"), rowOf: row, among: true });
  /** Whether it moves there; as it began, or a quick look of the PC would make another thing of what is held. */
  const really = one.layout.may && puts(one.pc) && !one.tab.fixed, overShown = (x: number, y: number): boolean => document.elementFromPoint(x, y)?.closest("[data-box]")?.querySelector("[data-agent-box]") != null;
  let to: Onto = screen;
  if (really) return {
    at: (x, y) => {
      const next = overShown(x, y) ? screen : moving, other = next === screen ? moving : screen;
      to = next;
      const its = other.at(...NOWHERE), lit = next.at(...next !== screen || stays() ? [x, y] as const : NOWHERE);
      return lit ?? its;
    },
    put: (on) => to.put(on),
    off: () => { moving.off(); screen.off!(); },
  };
  return {
    at: (x, y) => { const lit = screen.at(...stays() ? [x, y] as const : NOWHERE), on = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-menu]"); return moves(on) ? on! : lit; },
    put: (on) => { const does = moves(on); if (does) void now()!.layout.change(does); else screen.put(on); },
    off: () => screen.off!(),
  };
}

/**
 * The tabs in `row` (`data-tab`, their id) are drawn to another place with a mouse, and with Alt, Shift and an arrow. The
 * arrows alone, Home and End go from one to the next. `put` places a tab before another, or last, and is told whether the
 * keys did it; false: nobody may. One
 * that is `data-fixed` has its place from somebody else, and the pinned ones (`data-pinned`) stay among themselves. `of` tells of a tab what else it can be let go of on. A pane goes by its own head, to all of these places and among the tabs. A finger moves the row itself; it has the menu of a tab.
 */
export function orders(row: HTMLElement, put: false | ((tab: string, before: string | null, byKeys: boolean) => void), of: (tab: string) => Drawn | undefined): () => void {
  const stop = new AbortController(), { signal } = stop;
  const all = (): HTMLElement[] => [...row.querySelectorAll<HTMLElement>("[data-tab]")], idOf = (tab: HTMLElement | undefined): string | null => tab?.dataset["tab"] ?? null;
  /** Those among which one goes, that have a place of their own, and the last one there, behind which is behind them all. */
  const peers = (of: HTMLElement): { peers: HTMLElement[]; last: HTMLElement | undefined } => { const tabs = all().filter((one) => one.dataset["pinned"] === of.dataset["pinned"]); return { peers: tabs.filter((one) => one.dataset["fixed"] === undefined), last: tabs.at(-1) }; };

  row.addEventListener("keydown", (event) => {
    const { key, altKey, shiftKey, ctrlKey, metaKey } = event, link = event.target as Element, tab = link.parentElement!, tabs = all(), at = tabs.indexOf(tab), by = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
    if (!link.matches("a") || at < 0 || ctrlKey || metaKey || altKey !== shiftKey) return;
    if (altKey) {
      if (!by || !put) return;
      event.preventDefault();
      const { peers: movable, last } = peers(tab), there: There | undefined = goes(tab, movable, last, movable.indexOf(tab) + (by > 0 ? 2 : -1));
      if (there && !event.repeat) put(idOf(tab)!, idOf(there.before), true);
      return;
    }
    const next = by ? tabs[at + by] : key === "Home" ? tabs[0] : key === "End" ? tabs.at(-1) : undefined;
    if (!next && !by) return;
    event.preventDefault();
    next?.querySelector("a")?.focus();
    // a browser leaves one where it is of which it sees a part
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, { signal });

  let ends = (): void => {};
  /** By its head a pane that is alone in its tab is that tab, and any other goes by itself. */
  const byHead = (press: PointerEvent): void => {
    const on = press.target as Element, section = on.closest<HTMLElement>("[data-pane]"), tab = row.querySelector<HTMLElement>("[data-tab][data-on]");
    if (!section || !tab || !put || press.pointerType !== "mouse" || press.button !== 0 || press.ctrlKey || press.metaKey || press.shiftKey || !inHead(on) || on.closest("button, input")) return;
    const id = section.dataset["pane"]!, one = of(idOf(tab)!), begun = one && runOf(one.pc);
    if (!one || !puts(one.pc) || one.tab.fixed || !panesIn(one.tab.shape).includes(id)) return;
    if ("pane" in one.tab.shape) return drawTab(press, tab);
    const held = () => { const it = of(one.tab.id), pane = it && runOf(it.pc) === begun ? paneOf(it.pc, id) : undefined; return it && pane && panesIn(it.tab.shape).includes(id) ? { ...it, pane, all: false } : undefined; };
    const moving: Carries = carry(one.pcs, held, { name: paneOf(one.pc, id)?.title ?? "", sign: section.querySelector("header > :first-child"), rowOf: row });
    // the pinned ones stay among themselves, and what comes out of one of them is not pinned
    const among = () => { const tabs = all().filter((each) => each.dataset["pinned"] === undefined); return { peers: tabs.filter((each) => each.dataset["fixed"] === undefined), last: tabs.at(-1) ?? all().at(-1) }; };
    ends = draw(press, section, { way: "x", scrolls: row, room: row.parentElement!, comes: true, peers: among, put: ({ before }) => { moving.between(idOf(before)); }, onto: moving });
  };
  const drawTab = (press: PointerEvent, tab: HTMLElement): void => {
    // the room beside the last tab is after it
    ends = draw(press, tab, { way: "x", scrolls: row, room: row.parentElement!, peers: () => put ? peers(tab) : { peers: [], last: undefined }, put: ({ before }) => { if (put) put(idOf(tab)!, idOf(before), false); }, onto: ontoOf(row, tab, () => of(idOf(tab)!)) });
  };
  const begins = (press: PointerEvent): void => {
    const tab = (press.target as Element).closest<HTMLElement>("[data-tab]");
    if (press.pointerType !== "mouse" || press.button !== 0 || press.ctrlKey || !tab || (press.target as Element).closest("button, input")) return;
    drawTab(press, tab);
  };
  row.addEventListener("pointerdown", begins, { signal });
  document.addEventListener("pointerdown", byHead, { signal });
  takesUp(row, begins);
  const screen = screenNow();
  if (screen) takesUp(screen, byHead);
  return () => { stop.abort(); ends(); };
}

import type { Change, Pane, Tab, Workspace } from "../../protocol/v1.ts";
import type { PcView } from "../pc.ts";
import { paneOf, workspacesOf } from "../pcs.ts";
import { runOf } from "../run.ts";
import { onScreen } from "../tiles/show.ts";
import { draw, goes, NOWHERE, type Onto, takesUp, type There } from "./draw.ts";
import type { Layout } from "./tabs.tsx";

/** A tab of a workspace, and the pane of it that a press on it opens. */
export interface Drawn { pc: PcView; workspace: Workspace; tab: Tab; front: Pane; label: string; layout: Layout }

/** Where a tab goes besides to another place in its `row`: onto the screen, where its pane is shown, and with that alone in it onto a workspace of the list. herdr moves no other. `now` tells of it anew each time: somebody may divide it meanwhile. */
function ontoOf(row: HTMLElement, tab: HTMLElement, now: () => Drawn | undefined): Onto | undefined {
  const one = now();
  if (!one) return undefined;
  const run = runOf(one.pc), screen = onScreen({ key: `${one.pc.address}|${one.front.id}`, run, name: one.label, sign: tab.querySelector("a > :first-child"), among: row });
  /** That pane is still there: it may end while the tab goes on with the others in it. */
  const stays = (): boolean => { const it = now(); return it !== undefined && runOf(it.pc) === run && paneOf(it.pc, one.front.id) !== undefined; };
  const moves = (on: HTMLElement | null | undefined): Change | undefined => {
    const it = now(), menu = on?.dataset["menu"], shape = it?.tab.shape, to = it?.layout.may ? workspacesOf(it.pc).find(({ id, loose }) => id !== it.workspace.id && !loose && menu === `workspace:${it.pc.address}|${id}`) : undefined;
    return shape && "pane" in shape && to ? { do: "to_workspace", pane: shape.pane, workspace: to.id } : undefined;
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
 * that is `data-fixed` has its place from somebody else, and the pinned ones (`data-pinned`) stay among themselves. `of` tells of a tab what else it can be let go of on. A finger moves the row itself; it has the menu of a tab.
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
  const begins = (press: PointerEvent): void => {
    const tab = (press.target as Element).closest<HTMLElement>("[data-tab]");
    if (press.pointerType !== "mouse" || press.button !== 0 || press.ctrlKey || !tab || (press.target as Element).closest("button, input")) return;
    // the room beside the last tab is after it
    ends = draw(press, tab, { way: "x", scrolls: row, room: row.parentElement!, peers: () => put ? peers(tab) : { peers: [], last: undefined }, put: ({ before }) => { if (put) put(idOf(tab)!, idOf(before), false); }, onto: ontoOf(row, tab, () => of(idOf(tab)!)) });
  };
  row.addEventListener("pointerdown", begins, { signal });
  takesUp(row, begins);
  return () => { stop.abort(); ends(); };
}

import { draw, goes, type Onto, type There } from "./draw.ts";

/**
 * The tabs in `row` (`data-tab`, their id) are drawn to another place with a mouse, and with Alt, Shift and an arrow. The
 * arrows alone, Home and End go from one to the next. `put` places a tab before another, or last, and is told whether the
 * keys did it; false: nobody may. One
 * that is `data-fixed` has its place from somebody else, and the pinned ones (`data-pinned`) stay among themselves. `onto`: what else a tab can be let go of on. A finger moves the row itself; it has the menu of a tab.
 */
export function orders(row: HTMLElement, put: false | ((tab: string, before: string | null, byKeys: boolean) => void), onto?: (tab: string) => Onto | undefined): () => void {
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
  if (put) row.addEventListener("pointerdown", (press) => {
    const tab = (press.target as Element).closest<HTMLElement>("[data-tab]");
    if (press.pointerType !== "mouse" || press.button !== 0 || press.ctrlKey || !tab || (press.target as Element).closest("button, input")) return;
    const to = onto?.(idOf(tab)!);
    if (tab.dataset["fixed"] !== undefined && !to) return;
    // the room beside the last tab is after it
    ends = draw(press, tab, { way: "x", scrolls: row, room: row.parentElement!, peers: () => peers(tab), put: ({ before }) => put(idOf(tab)!, idOf(before), false), onto: to });
  }, { signal });
  return () => { stop.abort(); ends(); };
}

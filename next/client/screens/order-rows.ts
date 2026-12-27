import { draw, goes, type There } from "./draw.ts";

const ROWS = "[data-menu^='workspace:']";
/** The line of the list that a row of a workspace is in, with its worktrees, and by what it is known: its `data-menu`. */
const lineOf = (within: Element): HTMLElement | null => within.closest(ROWS)?.closest("li") ?? null;
const keyOf = (line: Element): string => line.querySelector<HTMLElement>(ROWS)?.dataset["menu"] ?? "";

/**
 * The workspaces in `list` are drawn to another place with a mouse, or go there with Alt and an arrow: `peers` names those
 * among which one goes, and `put` places it before another, or behind them all.
 */
export function ordersRows(list: HTMLElement, peers: (key: string) => readonly string[], put: (key: string, before: string | null) => void): () => void {
  const stop = new AbortController(), { signal } = stop;
  const among = (line: HTMLElement) => (): { peers: HTMLElement[]; last: HTMLElement | undefined } => {
    // a worktree that is folded away has no line
    const lines = [...line.parentElement?.children ?? []] as HTMLElement[], keys = peers(keyOf(line)), all = keys.flatMap((key) => lines.find((one) => keyOf(one) === key) ?? []);
    return { peers: all, last: all.at(-1) };
  };
  const place = (line: HTMLElement, { before }: There): void => put(keyOf(line), before ? keyOf(before) : null);

  list.addEventListener("keydown", (event) => {
    const { key, altKey, shiftKey, ctrlKey, metaKey } = event, by = key === "ArrowUp" ? -1 : key === "ArrowDown" ? 1 : 0, line = lineOf(event.target as Element);
    if (!line || !by || !altKey || shiftKey || ctrlKey || metaKey) return;
    const { peers: all, last } = among(line)(), there = goes(line, all, last, all.indexOf(line) + (by > 0 ? 2 : -1));
    if (all.length < 2) return;
    event.preventDefault();
    if (!there || event.repeat) return;
    place(line, there);
    // it has the keys still, and goes on where it stands now
    requestAnimationFrame(() => { if (line.contains(document.activeElement)) document.activeElement!.scrollIntoView({ block: "nearest" }); });
  }, { signal });

  let ends = (): void => {};
  list.addEventListener("pointerdown", (press) => {
    const line = lineOf(press.target as Element), scrolls = line?.closest<HTMLElement>(".scrolls");
    if (press.pointerType !== "mouse" || press.button !== 0 || press.ctrlKey || !line || !scrolls || among(line)().peers.length < 2) return;
    ends();
    // a browser would draw the link itself, and mark the words
    const none = (event: Event): void => event.preventDefault(), over = new AbortController();
    for (const own of ["dragstart", "selectstart"]) list.addEventListener(own, none, { signal: over.signal });
    for (const done of ["pointerup", "pointercancel"]) addEventListener(done, () => over.abort(), { signal: over.signal });
    const drawn = draw(press, line, { way: "y", scrolls, room: scrolls, peers: among(line), put: (there) => place(line, there) });
    ends = (): void => { over.abort(); drawn(); };
  }, { signal });
  return () => { stop.abort(); ends(); };
}

import { useLayoutEffect, useRef, type RefObject } from "react";
import type { LayoutCell } from "./layoutMap.ts";
import { beginLayoutResize, isLayoutResizing } from "./resizeHold.ts";
import { useMediaQuery } from "./useMediaQuery.ts";

/** The pane after a split owns the seam, so a 1px gutter never adds a half pixel to a grid's origin. */
export function paneCardStyle(left: number, top: number, width: number, height: number): { left: string; top: string; width: string; height: string } {
  const gutterLeft = "var(--pane-gutter)";
  const gutterRight = left + width >= 99.99 ? "var(--pane-gutter)" : "0px";
  const gutterTop = top <= 0.01 ? "var(--pane-gutter-top, var(--pane-gutter))" : "var(--pane-gutter)";
  const gutterBottom = top + height >= 99.99 ? "var(--pane-gutter)" : "0px";
  return {
    left: `calc(${left}% + ${gutterLeft})`,
    top: `calc(${top}% + ${gutterTop})`,
    width: `calc(${width}% - ${gutterLeft} - ${gutterRight})`,
    height: `calc(${height}% - ${gutterTop} - ${gutterBottom})`,
  };
}

/** The width a list alone takes from the right end of its pane's cell (PaneCanvas.css), never more than half of it. */
const listWidth = (width: number): string => `min(var(--panel-list-w), ${width / 2}%)`;

/** A pane beside a list alone: its card, short of the list. */
export function besideListStyle({ left, top, width, height }: Pick<LayoutCell, "left" | "top" | "width" | "height">): Box {
  return { ...paneCardStyle(left, top, width, height), width: `calc(${width}% - ${listWidth(width)} - var(--pane-gutter))` };
}

/** The list itself, at the right end of the cell. */
export function listAloneStyle({ left, top, width, height }: Pick<LayoutCell, "left" | "top" | "width" | "height">): Box {
  const right = left + width >= 99.99 ? "var(--pane-gutter)" : "0px";
  return {
    ...paneCardStyle(left, top, width, height),
    left: `calc(${left + width}% - ${listWidth(width)} + var(--pane-gutter))`,
    width: `calc(${listWidth(width)} - var(--pane-gutter) - ${right})`,
  };
}

type Box = ReturnType<typeof paneCardStyle>;
const card = (cell: LayoutCell): Box => paneCardStyle(cell.left, cell.top, cell.width, cell.height);
// --dur-base and --ease-out (styles.css)
const timing = { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" };

function sameBox(a: LayoutCell, b: LayoutCell): boolean {
  return a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;
}

/** Start at the outside edge of the pane being split, including when it is still opening. */
function entering(cell: LayoutCell, before: readonly LayoutCell[], moving: ReadonlyMap<string, Box>): Box | null {
  const x = cell.left + cell.width / 2, y = cell.top + cell.height / 2;
  const source = before.find((old) => old.left <= x && old.left + old.width > x && old.top <= y && old.top + old.height > y);
  if (!source) return null;
  const box = moving.get(source.paneId) ?? card(source);
  if (cell.width / source.width < cell.height / source.height) {
    return { ...box, left: cell.left > source.left ? `calc(${box.left} + ${box.width})` : box.left, width: "0px" };
  }
  return { ...box, top: cell.top > source.top ? `calc(${box.top} + ${box.height})` : box.top, height: "0px" };
}

interface Move {
  frames: HTMLElement[];
  finished: Promise<unknown>;
  stop(): void;
}

/**
 * Animate only the clipping boxes. The WebGL text of every terminal is on one canvas underneath
 * them, so creating a stacking context on a frame (even temporarily) would hide its text. The
 * backdrop reads the same moving boxes each frame. Only the settled grid may resize the PTY.
 */
function play(canvas: HTMLElement, before: readonly LayoutCell[], cells: readonly LayoutCell[], current: Move | null): Move | null {
  const moving = new Map<string, Box>();
  const headers = new Map<HTMLElement, string>();
  // Explicit end keyframes keep the current presentation readable even after React wrote the next layout.
  for (const frame of current?.frames ?? []) {
    if (!frame.isConnected) continue;
    const { left, top, width, height } = getComputedStyle(frame);
    moving.set(frame.dataset.layoutPane!, { left, top, width, height });
    const head = frame.querySelector<HTMLElement>(":scope > .pane-frame-head");
    if (head) headers.set(frame, getComputedStyle(head).marginTop);
  }
  current?.stop();
  const old = new Map(before.map((cell) => [cell.paneId, cell]));
  const frames = new Map(Array.from(canvas.querySelectorAll<HTMLElement>(":scope > .pane-frame[data-layout-pane]"),
    (frame) => [frame.dataset.layoutPane!, frame]));
  const moves = cells.flatMap((cell) => {
    const frame = frames.get(cell.paneId);
    const prior = old.get(cell.paneId);
    const drawn = moving.get(cell.paneId);
    if (!frame || (!drawn && prior && sameBox(prior, cell))) return [];
    const from = drawn ?? (prior ? card(prior) : entering(cell, before, moving));
    if (!from) return [];
    // The new terminal attaches and fits at its destination. Keep that box behind the moving
    // frame's overflow clip, even if the font finishes loading halfway through the reveal.
    const body = frame.querySelector<HTMLElement>(":scope > .pane-frame-body");
    const size = body && (!prior || drawn) ? body.getBoundingClientRect() : null;
    return [{ frame, from, to: card(cell), body, size, prior }];
  });
  if (!moves.length) return null;

  const animations: Animation[] = [];
  for (const { frame, from, to, body, size, prior } of moves) {
    animations.push(frame.animate([from, to], timing));
    if (body && size) {
      const fixed = { minWidth: `${size.width}px`, minHeight: `${size.height}px` };
      animations.push(body.animate([fixed, fixed], timing));
    }
    // A single pane has no title bar. Bring its terminal along as that row appears or goes.
    const marginTop = before.length === 1 ? "calc(-1 * var(--pane-bar-h))" : headers.get(frame);
    if (prior && marginTop && marginTop !== "0px") {
      const head = frame.querySelector<HTMLElement>(":scope > .pane-frame-head");
      if (head) animations.push(head.animate([{ marginTop }, { marginTop: "0px" }], timing));
    } else if (body && cells.length === 1) {
      animations.push(body.animate([{ marginTop: "var(--pane-bar-h)" }, { marginTop: "0px" }], timing));
    }
  }
  const release = beginLayoutResize();
  canvas.setAttribute("data-pane-motion", "");
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    window.removeEventListener("resize", stop);
    document.removeEventListener("visibilitychange", stop);
    for (const animation of animations) animation.cancel();
    canvas.removeAttribute("data-pane-motion");
    release();
  };
  window.addEventListener("resize", stop);
  document.addEventListener("visibilitychange", stop);
  return { frames: moves.map(({ frame }) => frame), finished: Promise.all(animations.map((item) => item.finished)), stop };
}

/** A change within one visible tab. Focus changes, cached tabs, zoom and divider drags never start a move. */
export function usePaneMotion(canvas: RefObject<HTMLElement | null>, scope: string | null, cells: readonly LayoutCell[]): void {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const last = useRef({ scope, cells });
  const playing = useRef<Move | null>(null);
  useLayoutEffect(() => {
    const before = last.current;
    last.current = { scope, cells };
    const root = canvas.current;
    if (!root || !scope || scope !== before.scope || !before.cells.length || !cells.length || reduced || document.hidden) {
      playing.current?.stop();
      playing.current = null;
      return;
    }
    if (before.cells.length === cells.length) {
      // A focus change leaves the move alone. If herdr rounded a cut differently, retarget
      // the moving edges from where they are now. A swap takes effect immediately.
      if (!playing.current) return;
      if (cells.some((cell, i) => cell.paneId !== before.cells[i]!.paneId)) {
        playing.current.stop();
        playing.current = null;
        return;
      }
      if (cells.every((cell, i) => sameBox(cell, before.cells[i]!))) return;
    }
    if (typeof root.animate !== "function" || (!playing.current && isLayoutResizing())) return;
    const move = play(root, before.cells, cells, playing.current);
    playing.current = move;
    if (!move) return;
    const finish = (): void => {
      if (playing.current !== move) return;
      playing.current = null;
      move.stop();
    };
    // All boxes share one timeline. A cancelled transition releases its hold too.
    void move.finished.then(finish, finish);
  });
  useLayoutEffect(() => () => {
    playing.current?.stop();
    playing.current = null;
    last.current = { scope: null, cells: [] };
  }, []);
}

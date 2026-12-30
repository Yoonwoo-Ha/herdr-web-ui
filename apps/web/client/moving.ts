import { still } from "./moves.ts";

/** Where a card is: all that is shown of it, in the window. */
interface Place { x: number; y: number; width: number; height: number }
interface Move { from: Place; to: Place; size: { width: number; height: number }; shown: Animation; end: () => void }

const TIMING = { duration: 180, easing: "cubic-bezier(.2, 0, 0, 1)" };
const SIDES = ["x", "y", "width", "height"] as const;

/** Every card in the window, and where it was when that was last looked at; null: it is new. */
const cards = new Map<HTMLElement, Place | null>(), moves = new Map<HTMLElement, Move>();

const placeOf = (card: HTMLElement): Place => { const { x, y, width, height } = card.getBoundingClientRect(); return { x, y, width, height }; };
const same = (a: Place, b: Place): boolean => SIDES.every((side) => Math.abs(a[side] - b[side]) < 1);
const between = (a: Place, b: Place, part: number): Place => Object.fromEntries(SIDES.map((side) => [side, a[side] + (b[side] - a[side]) * part])) as unknown as Place;

/** It is not shown: a tab behind another one. */
const isAway = ({ width, height }: Place): boolean => width === 0 && height === 0;

/** How much of the window both cover. */
const shared = (a: Place, b: Place): number => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/** A new card comes from the edge where the one that stood there gives it room; where none stood that is left, or that one went behind it as a tab, it is there at once. */
function comesFrom(to: Place, others: readonly { from: Place; to: Place }[]): Place | undefined {
  const other = others.filter(({ from }) => shared(from, to) > 1).sort((a, b) => shared(b.from, to) - shared(a.from, to))[0];
  if (!other || isAway(other.to) || /* it lies over that one, which gave it no room */ same(other.from, other.to)) return undefined;
  const { from: was, to: is } = other;
  if (is.x + is.width <= to.x) return { ...to, x: was.x + was.width, width: 0 };
  if (to.x + to.width <= is.x) return { ...to, width: 0 };
  return is.y + is.height <= to.y ? { ...to, y: was.y + was.height, height: 0 } : { ...to, height: 0 };
}

/**
 * Shows a card on its way. It has its last size from the start, and so has what is in it: a terminal is told of one
 * change. Only `transform` and `clip-path` move, for which nothing is laid out again; what it had more of before is
 * given to its edge, without a word to what is in it.
 */
function start(card: HTMLElement, from: Place, to: Place): void {
  const right = Math.max(0, from.width - to.width), down = Math.max(0, from.height - to.height), { style } = card, { borderRadius: round, paddingRight, paddingBottom } = getComputedStyle(card);
  // a column that scrolls would cut what comes from beside it, and take what goes in it for more to scroll
  const room = card.parentElement!;
  if (getComputedStyle(room).overflowY === "auto" && room.scrollHeight <= room.clientHeight) room.style.overflow = "visible";
  style.zIndex = right > 0 || down > 0 ? "1" : "";
  style.margin = `0 ${-right}px ${-down}px 0`;
  style.paddingRight = `calc(${paddingRight} + ${right}px)`;
  style.paddingBottom = `calc(${paddingBottom} + ${down}px)`;
  const cut = ({ width, height }: Place): string => `inset(0 ${to.width + right - width}px ${to.height + down - height}px 0 round ${round})`;
  const shown = card.animate([{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px)`, clipPath: cut(from) }, { transform: "none", clipPath: cut(to) }], TIMING);
  const end = (): void => { shown.cancel(); style.margin = style.padding = style.zIndex = room.style.overflow = ""; moves.delete(card); };
  shown.onfinish = end;
  moves.set(card, { from, to, size: { width: to.width + right, height: to.height + down }, shown, end });
}

/** How much lower `inside` is seen than it stands, while the card it is in is on its way: by the same look as where it is seen, as WebKit's clock runs ahead of what it shows. */
export function offBy(inside: Element): number {
  for (const [card, { to }] of moves) if (card.contains(inside)) return card.getBoundingClientRect().y - to.y;
  return 0;
}

let due = false;
/** Cards came or went: those that stay go from where they are seen to where they stand now. */
function move(): void {
  due = false;
  const seen = new Map([...cards].map(([card, place]) => { const it = moves.get(card); return [card, it ? between(it.from, it.to, it.shown.effect?.getComputedTiming().progress ?? 1) : place]; }));
  for (const { end } of [...moves.values()]) end();
  look();
  if (still()) return;
  const stayed = [...cards].flatMap(([card, to]) => { const from = seen.get(card); return from ? [{ card, from, to: to! }] : []; });
  const came = [...cards].flatMap(([card, to]) => { const from = seen.get(card) ? undefined : comesFrom(to!, stayed); return from ? [{ card, from, to: to! }] : []; });
  for (const { card, from, to } of [...stayed, ...came]) if (!same(from, to) && !isAway(from) && !isAway(to)) start(card, from, to);
}
const look = (): void => { for (const card of cards.keys()) if (!moves.has(card)) cards.set(card, placeOf(card)); };

/** An edge that is drawn, or a window that is made larger, is followed at once. */
const sizes = new ResizeObserver(() => {
  for (const [card, { size, end }] of [...moves]) if (Math.abs(card.offsetWidth - size.width) > 1 || Math.abs(card.offsetHeight - size.height) > 1) end();
  look();
});

/** A column that is scrolled takes its cards along. */
addEventListener("scroll", ({ target }) => { if ([...cards.keys()].some((card) => (target as Node).contains(card))) look(); }, { capture: true, passive: true });

/** From now on it is moved with the others; what is given back takes it out again. */
export function add(card: HTMLElement): () => void {
  const later = (): void => { if (!due) { due = true; queueMicrotask(move); } };
  cards.set(card, null);
  sizes.observe(card);
  later();
  return () => { moves.get(card)?.end(); cards.delete(card); sizes.unobserve(card); later(); };
}

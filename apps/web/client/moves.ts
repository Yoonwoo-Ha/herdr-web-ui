/** What moves the cards. It comes once there is one, after the first picture; until then they stand where they are. */
let moving: typeof import("./moving.ts") | undefined, coming: Promise<void> | undefined;
/** Every card in the window, and what takes it out of those that are moved. */
const cards = new Map<HTMLElement, (() => void) | undefined>();

export const still = (): boolean => document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches;

/** How much lower `inside` is seen than it stands, while the card it is in is on its way. */
export const offBy = (inside: Element): number => moving?.offBy(inside) ?? 0;

/** The `ref` of a card: what stands in the window beside others, and takes room from them or leaves it to them. */
export function stands(card: HTMLElement | null): (() => void) | undefined {
  if (!card) return undefined;
  cards.set(card, moving?.add(card));
  // without a connection the next one asks again
  coming ??= import("./moving.ts").then((part) => { moving = part; for (const card of cards.keys()) cards.set(card, part.add(card)); }, () => { coming = undefined; });
  return () => { cards.get(card)?.(); cards.delete(card); };
}

const there = new WeakSet<Element>();
/** The `ref` of a tab or of a line in a list: one that comes to others is not there from one moment to the next. All of them at once are. */
export function joins(one: HTMLElement | null): void {
  if (!one) return;
  if ([...one.parentElement!.children].some((other) => there.has(other)) && !still()) one.animate([{ opacity: 0 }, {}], { duration: 120, easing: "ease-out" });
  queueMicrotask(() => there.add(one));
}

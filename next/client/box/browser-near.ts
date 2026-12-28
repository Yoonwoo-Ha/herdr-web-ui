import { drags, type Point } from "../fingers.ts";

/** How a page lies in its box: so much larger than it fits, and moved by so much. */
export interface View { by: number; x: number; y: number }
interface Size { width: number; height: number }

const WHOLE: View = { by: 1, x: 0, y: 0 };
const NEAREST = 5;
/** So far to the right one finger goes back to the chat, where all of the page is seen. */
const BACK = 80;
/** So much only a keyboard takes from the box. */
const KEYBOARD = 100;

/**
 * No side of the page leaves its edge of the box for nothing: what is smaller than the box stands in its middle, and at its top.
 * Its lower side goes no higher than where that was as all was seen: else a page that is lower than the box would not stay
 * under two fingers.
 */
export function held({ by, x, y }: View, page: Size, box: Size): View {
  const left = (box.width - page.width) / 2, free = box.width - page.width * by, below = Math.min(page.height, box.height) - page.height * by;
  return { by, x: free >= 0 ? free / 2 - left : Math.min(-left, Math.max(free - left, x)), y: Math.min(0, Math.max(below, y)) };
}

/** What lies over the page and takes its own fingers. */
const OVER = "button, input, form, [role=listbox], [role=dialog], [role=alertdialog]";

/** The page of an agent on a phone: all of it, until a finger moves it or two make it larger. Its size there is nobody's business but this one's. */
export class Near {
  #parts: { box: HTMLElement; page: HTMLElement } | null = null;
  #view = WHOLE;
  /** How far down the page a finger was put last, as it is unenlarged. */
  #pressed = 0;
  /** How high the box was then. A keyboard may come in several steps. */
  #height = 0;

  constructor(private readonly given: {
    /** To the chat. */ back: () => void;
    /** Whether what fingers do is meant for the page: then one that has nothing to move here turns that. */ uses: () => boolean;
    turns: (at: Point, across: number, down: number) => void;
  }) {}

  get by(): number { return this.#view.by; }

  /** `page` lies in `box` until what this returns is called. */
  stands(box: HTMLElement, page: HTMLElement): () => void {
    const over = new AbortController(), fingers = new Map<number, Point>(), hears = <T extends "pointerdown" | "pointermove" | "pointerup" | "pointercancel">(type: T, does: (event: PointerEvent) => void): void => box.addEventListener(type, does, { signal: over.signal });
    this.#parts = { box, page };
    /** Where one finger began that may go back, and whether it has moved anything. */
    let from: Point | null = null, goes = false;
    hears("pointerdown", ({ pointerId, pointerType, clientX: x, clientY: y, target }) => {
      goes = false;
      // a mouse on such a device is the page's, as on any other
      if (pointerType === "mouse" || (target as Element).closest(OVER)) return;
      fingers.set(pointerId, { x, y });
      this.#pressed = (y - box.getBoundingClientRect().top - this.#view.y) / this.#view.by;
      this.#height = box.clientHeight;
      from = fingers.size === 1 && this.#view.by === 1 && !this.given.uses() ? { x, y } : null;
      goes = fingers.size > 1;
    });
    hears("pointermove", ({ pointerId, clientX: x, clientY: y }) => {
      const before = fingers.get(pointerId);
      // one that rests trembles
      if (!before || (!goes && Math.hypot(x - before.x, y - before.y) < 5)) return;
      goes = true;
      const { page: size, box: room } = this.#sizes()!;
      // where all of it is seen one finger has nothing to move but the page as a whole, to the chat behind it
      if (from && (size.height <= room.height || Math.abs(x - from.x) > Math.abs(y - from.y))) { page.style.transform = `translate(${Math.max(0, x - from.x)}px, ${this.#view.y}px)`; return; }
      from = null;
      const { across, down, by, at } = drags(fingers, pointerId, { x, y })!, { left, top } = box.getBoundingClientRect(), view = this.#view;
      const next = Math.max(1, Math.min(NEAREST, view.by * by)), real = next / view.by, middle = { x: at.x - left - (room.width - size.width) / 2, y: at.y - top };
      const to = { by: next, x: middle.x - (middle.x - view.x) * real + across, y: middle.y - (middle.y - view.y) * real + down }, stands = held(to, size, room);
      this.#draws(stands);
      if (fingers.size === 1 && this.given.uses()) this.given.turns({ x, y }, to.x - stands.x, to.y - stands.y);
    });
    for (const type of ["pointerup", "pointercancel"] as const) hears(type, ({ pointerId, clientX: x, clientY: y }) => {
      if (!fingers.delete(pointerId) || !from) return;
      const across = x - from.x, leads = type === "pointerup" && across > BACK && across > 2 * Math.abs(y - from.y);
      from = null;
      // the page may have become theirs under the finger
      if (leads && !this.given.uses()) this.given.back();
      else this.#draws(this.#view);
    });
    // Safari makes a press of two fingers that are lifted together, between them
    for (const type of ["mousemove", "mousedown", "mouseup", "click"]) box.addEventListener(type, (event) => { if (goes) { event.preventDefault(); event.stopPropagation(); } }, { capture: true, signal: over.signal });
    return () => { over.abort(); this.#parts = null; };
  }

  /** Another page is seen as a whole at first. */
  whole(): void { if (this.#parts) this.#draws(WHOLE); }
  /** The keyboard has come: what was pressed last is to be seen over it. */
  #shows(): void {
    const { page, box } = this.#sizes()!, { by, x, y } = this.#view, at = y + this.#pressed * by;
    if (at > box.height * .75) this.#draws(held({ by, x, y: y + box.height / 2 - at }, page, box));
  }

  /** The page or its box has another size. */
  resized(): void {
    const { page, box } = this.#sizes()!;
    this.#draws(held(this.#view, page, box));
    if (this.#height - box.height < KEYBOARD) return;
    this.#height = box.height;
    this.#shows();
  }

  #sizes(): { page: Size; box: Size } | null {
    const all = this.#parts;
    return all && { page: { width: all.page.offsetWidth, height: all.page.offsetHeight }, box: { width: all.box.clientWidth, height: all.box.clientHeight } };
  }
  #draws(view: View): void {
    const { page } = this.#parts!;
    this.#view = view;
    page.style.transform = view.by === 1 && !view.y ? "" : `translate(${view.x}px, ${view.y}px) scale(${view.by})`;
    page.style.setProperty("--near", `${view.by}`);
  }
}

import EmblaCarousel from "embla-carousel";
import { WheelGesturesPlugin } from "embla-carousel-wheel-gestures";
import { goesAside, Swipe } from "./across.ts";
import { still } from "./moves.ts";
import { type Use, usedIn } from "./used.ts";

/** Things that lie side by side, of which one is in sight. */
export interface Row {
  /** What a swipe to another one is counted as. */
  uses: Use;
  all: () => number; at: () => number;
  /** Shows the one at that place: it was swiped into sight. */
  go: (at: number) => void;
  /** Whether a swipe that begins there moves them. */
  may: (on: Element) => boolean;
  /** What is moved of the one at that place, where it is drawn. */
  part: (at: number) => HTMLElement | null;
  /** They are on their way, and those beside the one in sight are to be drawn; or they stand again. */
  moves: (on: boolean) => void;
}

/** So far a swipe goes at least to lead to the next one. */
const NEAR = 80;

/** Over how many of those that are swiped the pointer is. */
let over = 0;
const keepPage = (by: 1 | -1): void => { over += by; document.documentElement.style.overscrollBehaviorX = over > 0 ? "none" : ""; };

/**
 * Two fingers on a trackpad move what lies in `on` to the side: it goes with them, and on to its place once they leave. As
 * long as the pointer is over it the browser goes back to no page by a swipe, also where there is no other one.
 *
 * Embla reckons how they move, on a row of its own that nobody sees: what is shown stands where React has it, one of them
 * in the page and the others only on the way. `follow` is to be called once there are others, another one is in sight, or those beside it are drawn or gone.
 */
export function slides(on: HTMLElement, row: Row): { follow: () => void; stop: () => void } {
  const track = document.createElement("div"), line = track.appendChild(document.createElement("div"));
  track.ariaHidden = "true";
  track.style.cssText = "position:absolute;inset:0 0 auto;height:1px;overflow:hidden;visibility:hidden;pointer-events:none";
  line.style.cssText = "display:flex;height:1px";
  const fill = (): void => line.replaceChildren(...Array.from({ length: row.all() }, () => { const one = document.createElement("i"); one.style.cssText = "flex:0 0 100%"; return one; }));
  fill();
  on.append(track);
  let embla: ReturnType<typeof EmblaCarousel>;
  // where it cannot run nothing is swiped, and all else goes on
  try { embla = EmblaCarousel(track, { align: "start", containScroll: false, watchSlides: false, watchFocus: false, startIndex: Math.max(0, row.at()) }, [WheelGesturesPlugin()]); } catch { track.remove(); return { follow: () => {}, stop: () => {} }; }

  let frame = 0, /** Where the fingers came and how far they have gone since, which one was in sight then, and to which side they went last. */ from = 0, far = 0, start = 0, side = 0;
  const moved = new Set<HTMLElement>();
  const put = (): void => {
    const width = track.clientWidth, by = embla.internalEngine().offsetLocation.get();
    for (let at = 0; at < row.all(); at++) { const part = row.part(at); if (part) { moved.add(part); part.style.transform = `translateX(${at * width + by}px)`; } }
  };
  // the one in sight stands again at once, and those beside it only when they are not drawn any more: they would lie over it for a picture
  const stand = (all = true): void => { const own = row.part(row.at()); for (const part of moved) if (all || part === own) { part.style.transform = ""; moved.delete(part); } };
  const end = (): void => { cancelAnimationFrame(frame); frame = 0; stand(false); row.moves(false); };
  // one that is read only now is drawn anew on the way, and is to stand where the one before it stood
  const go = (): void => {
    const { dragHandler, scrollBody, scrollBounds } = embla.internalEngine();
    if (!dragHandler.pointerDown() && scrollBody.settled() && !scrollBounds.shouldConstrain()) return end();
    put();
    frame = requestAnimationFrame(go);
  };
  // a busy page may draw nothing of it before they have left, so what is drawn does not tell that
  for (const kind of ["mousedown", "mousemove", "mouseup"] as const) track.addEventListener(kind, ({ clientX }) => { if (kind === "mousedown") from = clientX; far = clientX - from; });
  embla.on("pointerDown", () => { start = embla.selectedScrollSnap(); if (!frame) { row.moves(true); frame = requestAnimationFrame(go); } });
  embla.on("pointerUp", () => {
    const at = embla.selectedScrollSnap();
    // Embla asks for half of the way or for some haste, and over a whole window a gentle swipe has neither
    if (at === start && Math.abs(far) > Math.min(NEAR, track.clientWidth * .15) && Math.sign(far) === -side) embla.scrollTo(at + side);
    if (still()) embla.scrollTo(embla.selectedScrollSnap(), true);
  });
  embla.on("select", () => { const at = embla.selectedScrollSnap(); if (at === row.at()) return; usedIn(on, row.uses); row.go(at); });

  const swipe = new Swipe(), wheel = (event: WheelEvent): void => {
    if (track.contains(event.target as Node) || !swipe.takes(event, () => row.may(event.target as Element) && !goesAside(event.target as Element, on))) return;
    event.preventDefault();
    event.stopPropagation();
    if (row.all() < 2) return;
    side = Math.sign(event.deltaX) || side;
    const { deltaX, deltaY, deltaMode, clientX, clientY, timeStamp } = event, told = new WheelEvent("wheel", { deltaX, deltaY, deltaMode, clientX, clientY, bubbles: true, cancelable: true });
    // a new Chrome says itself when the fingers have left; elsewhere that is told by how it gets slower, and by when each turn came
    for (const [name, value] of Object.entries({ timeStamp, ..."momentum" in event && { momentum: event.momentum } })) Object.defineProperty(told, name, { value });
    line.dispatchEvent(told);
  };
  // Embla is told of a swipe as of a mouse that draws, which is nothing to anybody else
  for (const kind of ["wheel", "mousedown"]) track.addEventListener(kind, (event) => event.stopPropagation());
  let isOver = false;
  const lies = (now: boolean) => (): void => { if (isOver !== now) { isOver = now; keepPage(now ? 1 : -1); } }, comes = lies(true), leaves = lies(false);
  on.addEventListener("pointerover", comes);
  on.addEventListener("pointerleave", leaves);
  // before what lies there: a picture is made larger by a wheel
  on.addEventListener("wheel", wheel, { passive: false, capture: true });
  return {
    follow: () => {
      const at = Math.max(0, row.at());
      if (line.childElementCount !== row.all()) { fill(); embla.reInit({ startIndex: at }); if (frame) end(); }
      else if (embla.selectedScrollSnap() !== at) embla.scrollTo(at, true);
      // one that is drawn from now on is nowhere else first
      if (frame) put(); else stand();
    },
    stop: () => {
      leaves();
      if (frame) end();
      stand();
      on.removeEventListener("pointerover", comes); on.removeEventListener("pointerleave", leaves); on.removeEventListener("wheel", wheel, { capture: true });
      embla.destroy();
      track.remove();
    },
  };
}

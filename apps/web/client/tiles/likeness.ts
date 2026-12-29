/** What goes with the mouse or over a finger: the sign and the name of what was taken, small, so that what lies under it is seen. Nobody can press or read it. */
export function likeness(...parts: readonly (Node | string)[]): HTMLElement {
  const box = document.body.appendChild(document.createElement("div"));
  box.className = "pointer-events-none fixed top-0 left-0 z-50 flex h-7.5 max-w-56 items-center gap-2 rounded-md border border-hair-strong bg-raised px-2 text-sm font-medium text-strong shadow-menu transition-opacity touch:h-10 touch:text-base";
  box.inert = true;
  box.ariaHidden = "true";
  box.dataset["lifted"] = "";
  box.append(...parts);
  return box;
}
/** How far words of two lines go down from their `middle`, or up, for a hand at that height: what goes along with it stands under a mouse and over a finger, and neither lies on them. They stay in a window that is so `tall`. */
export const makesWay = (y: number, middle: number, tall: number): number => { const hand = y - middle; return Math.max(44 - middle, Math.min(tall - 44 - middle, hand < 0 ? Math.max(0, hand + 84) : Math.min(0, hand - 112))); };
/** It goes there: beside a mouse, at its left where the right has no room for it, or over a finger, and never out of the window. It says where it stands. */
export function follow(box: HTMLElement, x: number, y: number, finger = false): [x: number, y: number] {
  const { offsetWidth: width, offsetHeight: height } = box, at = (want: number, size: number, room: number): number => Math.max(4, Math.min(room - size - 4, want));
  const stood: [number, number] = [at(x + (finger ? -width / 2 : x + width + 16 > innerWidth ? -width - 6 : 12), width, innerWidth), at(y + (finger ? -height - 26 : 8), height, innerHeight)];
  box.style.translate = `${stood[0]}px ${stood[1]}px`;
  return stood;
}

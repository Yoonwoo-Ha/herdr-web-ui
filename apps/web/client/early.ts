import { useEffect, useRef } from "react";

/** Text that is marked on the page, and not in a terminal, lies under the pointer. */
export function onMarked({ clientX: x, clientY: y }: MouseEvent): boolean {
  const selection = getSelection();
  return selection !== null && !selection.isCollapsed && [...selection.getRangeAt(0).getClientRects()].some(({ left, right, top, bottom }) => left <= x && x <= right && top <= y && y <= bottom);
}

/**
 * What asks for a menu (asked.tsx) before the part that has it is here: at a first visit that comes seconds after the first picture. The press is
 * kept, the part is asked for at once, and hears of it as if it came only now. Any other press meanwhile takes its place.
 * `ownerOf`: the PC and its run that a `data-menu` is of now. Under another one the same name is something else, and nothing is asked for.
 * What it gives asks for the menu of `on` in the same way: the sheet of another menu leads there.
 */
export function useEarlyMenu(isHere: boolean, get: () => Promise<unknown>, ownerOf: (menu: string) => string, ...kinds: readonly string[]): (on: HTMLElement) => void {
  const owner = useRef(ownerOf), kept = useRef<{ target: Element; of: string; owner: string; clientX: number; clientY: number; button: number; pointerType: string } | null>(null);
  owner.current = ownerOf;
  const give = (): void => {
    const press = kept.current;
    kept.current = null;
    // its row may have been drawn anew meanwhile
    const stands = press?.target.isConnected && press.target.closest<HTMLElement>("[data-menu]")?.dataset["menu"] === press.of;
    if (press && press.owner === ownerOf(press.of)) (stands ? press.target : document.querySelector(`[data-menu="${CSS.escape(press.of)}"]`))?.dispatchEvent(new PointerEvent("contextmenu", { bubbles: true, cancelable: true, clientX: press.clientX, clientY: press.clientY, button: press.button, pointerType: press.pointerType }));
  };
  useEffect(() => {
    // the part listens by now: what is within it has run first
    if (isHere) return give();
    const over = new AbortController(), early = { capture: true, signal: over.signal };
    let byMouse = false;
    document.addEventListener("pointerdown", ({ pointerType }) => { kept.current = null; byMouse = pointerType === "mouse"; }, early);
    // what a key asks for begins at its first row, which a press would not
    document.addEventListener("keydown", () => { kept.current = null; byMouse = false; }, early);
    document.addEventListener("contextmenu", (event) => {
      const at = event.target instanceof Element ? event.target : null, on = at?.closest<HTMLElement>("[data-menu]");
      // where one types, and over marked text, the browser has its own
      if (!on || !byMouse || !kinds.some((kind) => on.dataset["menu"]!.startsWith(`${kind}:`)) || at!.closest("input, textarea:not(.xterm-helper-textarea), [contenteditable]") || onMarked(event)) return;
      event.preventDefault();
      kept.current = { target: at!, of: on.dataset["menu"]!, owner: owner.current(on.dataset["menu"]!), clientX: event.clientX, clientY: event.clientY, button: event.button, pointerType: "" };
      get().catch(() => {});
    }, early);
    return () => over.abort();
  }, [isHere]);
  return (on) => {
    const { left: clientX, bottom: clientY } = on.getBoundingClientRect(), of = on.dataset["menu"]!;
    kept.current = { target: on, of, owner: ownerOf(of), clientX, clientY, button: 0, pointerType: "touch" };
    if (isHere) give(); else get().catch(() => {});
  };
}

/** The press that is still held, and the last that was heard of where it is by now: for the parts that draw things, which come after the first picture (`takesUp`, screens/draw.ts). */
export let inHand: readonly PointerEvent[] = [];
for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "keydown"]) addEventListener(type, (event) => {
  const [press] = inHand, now = event as PointerEvent;
  // a move without a button tells of a release that the page of somebody else in a box heard, and nobody here
  inHand = type === "pointerdown" ? [now] : press && now.buttons ? [press, now] : [];
}, true);

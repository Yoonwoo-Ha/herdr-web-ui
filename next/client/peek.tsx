import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { composes } from "./keys.ts";

/** So long a mouse rests on the button until the list comes, and is gone from both until that goes. */
const COMES_MS = 150, GOES_MS = 300;
const FIELD = "input:not([type=checkbox], [type=radio], [type=button]), textarea, select, [contenteditable=true]";

/** What somebody has begun and would lose with the `list`: a row that is drawn, a menu, a question. */
const begun = (list: Element | null): boolean => document.querySelector("[data-drawn], [data-lifted], [role=menu], [aria-modal=true], dialog[open]") !== null || list?.querySelector("[aria-haspopup][aria-expanded=true]") != null;

/**
 * The list that is folded away, over the screen: it comes as a mouse rests on the button that shows it (`data-unfolds`),
 * which stands beside this, and goes once the mouse has left both.
 */
export function Peek({ peeks, setPeeks, width, children }: { peeks: boolean; setPeeks: (now: boolean) => void; width: string; children: ReactNode }) {
  const mark = useRef<HTMLSpanElement>(null), own = useRef<HTMLDivElement>(null), /** The mouse is on the button, which was answered: put away by Escape, the list comes again only once it has left. */ rests = useRef(false);
  useEffect(() => () => setPeeks(false), []);
  // from the moment the list is seen: an Escape right after that would go to the agent
  useLayoutEffect(() => {
    const both = mark.current!.parentElement!, over = new AbortController(), early = { capture: true, signal: over.signal };
    const button = (): HTMLElement | null => both.querySelector<HTMLElement>("[data-unfolds]");
    /** The field of the list that somebody writes in. */
    const writesIn = (): Element | null => { const at = document.activeElement; return at && own.current?.contains(at) && at.matches(FIELD) ? at : null; };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = (): void => { clearTimeout(timer); timer = undefined; };
    const hide = (): void => {
      // the keyboard is not left on nothing
      if (own.current?.contains(document.activeElement)) button()?.focus({ preventScroll: true });
      setPeeks(false);
    };
    const leaves = (): void => { timer ??= setTimeout(() => { timer = undefined; if (begun(own.current) || writesIn()) leaves(); else hide(); }, GOES_MS); };
    /** The mouse is over `on`, or out of the window. A menu of the list is drawn elsewhere, and may go from under it. */
    const looks = (on: Node | null, buttons: number): void => {
      const now = button()?.contains(on) === true, was = rests.current;
      rests.current = now;
      if (peeks) { if (both.contains(on)) stop(); else leaves(); return; }
      if (now === was) return;
      stop();
      // one that draws or marks something comes there with its button held
      if (now && buttons === 0) timer = setTimeout(() => setPeeks(true), COMES_MS);
    };
    window.addEventListener("pointerover", ({ pointerType, target, buttons }) => { if (pointerType === "mouse") looks(target as Node, buttons); }, early);
    window.addEventListener("pointerout", ({ pointerType, relatedTarget, buttons }) => { if (pointerType === "mouse" && relatedTarget === null) looks(null, buttons); }, early);
    if (!peeks) window.addEventListener("pointerdown", stop, early);
    else window.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || composes(event) || begun(own.current)) return;
      // what is open elsewhere on the page has the first one
      if (document.querySelector("[aria-haspopup][aria-expanded=true]") || document.activeElement?.closest("[role=dialog], [role=alertdialog]")) return;
      const field = writesIn();
      if (field && !(field instanceof HTMLInputElement && field.type === "search" && field.value === "")) return;
      hide();
      // it stops no agent as well; in a terminal it is the program's too
      if ((event.target as Element).closest(".terminal")) return;
      event.preventDefault();
      event.stopPropagation();
    }, early);
    return () => { over.abort(); stop(); };
  }, [peeks]);
  return <>
    <span ref={mark} hidden />
    {peeks && <div ref={own} data-peek className="absolute inset-y-0 left-full border-r border-hair bg-chrome pt-safe shadow-menu" style={{ width }}>{children}</div>}
  </>;
}

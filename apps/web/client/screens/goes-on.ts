import { useEffect, useLayoutEffect, useRef } from "react";
import { press } from "../keys.ts";

/** What stands over the panes of a phone: the row of the tabs, and the head, whose menu lists the panes of a tab that has no row. */
const ABOVE = "main > :is(header, nav)";

/** On a phone, whoever writes in a pane and chooses another one of its tab goes on writing in that. `pane` is the open one and `tab` all of its tab, each as `address|id`. */
export function useGoesOn(pane: string | undefined, tab: readonly string[], narrow: boolean): void {
  /** The pane in which somebody wrote as they pressed something up there, for as long as they press nothing but what that lists. */
  const wrote = useRef<string>(undefined);
  useEffect(() => {
    if (!narrow) return;
    const over = new AbortController();
    addEventListener("pointerdown", ({ target }) => {
      const on = target as Element, isAbove = on.closest(ABOVE) !== null;
      // the list of a phone is a dialog too
      if (isAbove || !on.closest("[role=menu], [role=dialog]:not(:has(.list))")) wrote.current = isAbove && document.activeElement?.matches("[data-pane] :is(textarea, input)") ? pane : undefined;
    }, { capture: true, signal: over.signal });
    return () => over.abort();
  }, [narrow, pane]);
  useLayoutEffect(() => {
    const isOther = wrote.current !== undefined && wrote.current !== pane && tab.includes(wrote.current);
    wrote.current = undefined;
    if (!isOther) return;
    const over = new AbortController(), { signal } = over, had = document.activeElement;
    // it may have no place to write yet, and by the time it has one something else may have the keyboard, as what a key has opened: that keeps it then
    const goOn = (): boolean => press("write", () => !signal.aborted && [document.body, had].includes(document.activeElement));
    // as it comes, for a moment later the phone has taken its keyboard away
    goOn();
    // what it was chosen in may still hand the keyboard back to its button, late on a slow phone, and the next space would press that
    addEventListener("focusin", ({ target }) => { if ((target as Element).matches(`${ABOVE} button`) && !goOn()) (target as HTMLElement).blur(); }, { signal });
    // whoever goes on to something else is not brought back, and whoever types there has arrived
    window.addEventListener("pointerdown", () => over.abort(), { capture: true, signal });
    window.addEventListener("keydown", ({ key, target }) => { if (key === "Tab" || target !== document.body) over.abort(); }, { capture: true, signal });
    return () => over.abort();
  }, [pane]);
}

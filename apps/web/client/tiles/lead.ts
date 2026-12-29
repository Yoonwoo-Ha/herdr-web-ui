import { useLayoutEffect, useRef } from "react";
import { turnsOf } from "../box/agent.tsx";
import { change } from "../box/change.ts";
import { type Open, SHOWN } from "../box/open.ts";
import { cameAlone, enter, isOver, leads, placeNow } from "../go.ts";
import { asksMenu } from "../keys.ts";
import type { PcView } from "../pc.ts";
import { placeAt, seenWith } from "../pcs.ts";
import { runOf } from "../run.ts";
import { drop } from "../screens/picks.ts";
import { TAB } from "./around.ts";
import { keyOf, shown } from "./record.ts";
import { inHead, named } from "./show.ts";

interface Now { pcs: readonly PcView[]; /** The panes of the tab in front, by `address|pane`. */ own: readonly string[]; /** All that is written down as shown around it, and what of it can be seen now. */ all: readonly Open[]; seen: readonly string[] }

/** In what of the screen that is: in the tab, in what is only shown, or in neither, as the row of the tabs. */
function placeOf(on: EventTarget | null): string | undefined {
  const one = on instanceof Element ? on.closest("[data-pane], [data-box]") : null;
  return one ? one.querySelector<HTMLElement>("[data-agent-box]")?.dataset["agentBox"] ?? TAB : undefined;
}

/**
 * Says in what of the screen somebody is, and leads that: from the tab a name of the list brings its own tab in front, as
 * ever; what is only shown makes room for the one that was chosen, which has its place then, and one can go back. What is
 * on the screen already is gone into where it stands. `front` is the pane of the address.
 */
export function Leads({ front, place, ...given }: Now & { front: string; place: string }): null {
  const now = useRef(given), stood = useRef<number>(undefined);
  now.current = given;
  useLayoutEffect(() => {
    const stop = new AbortController(), held = { signal: stop.signal, capture: true };
    /** By the head of what is shown it is also drawn elsewhere: a click on that comes in, and no press. */
    const comes = (byItself: boolean) => (event: PointerEvent | FocusEvent): void => {
      const on = event.target, to = placeOf(on);
      if (to !== undefined && !(event instanceof PointerEvent && asksMenu(event)) && !(on instanceof Element && inHead(on) && !(on.closest("[data-pane]") && on.closest("button, input")))) enter(to, byItself);
    };
    addEventListener("pointerdown", comes(false), held);
    // who comes by the keyboard has it where they are
    addEventListener("focusin", comes(true), held);
    /** A page in a box says nothing of a press in it, but the window has no keyboard then. That nobody has it Firefox says first, and who does a moment later. */
    const framed = (looks: number): void => {
      if (stop.signal.aborted) return;
      const { activeElement: on } = document, to = placeOf(on);
      if (to !== undefined && on instanceof HTMLIFrameElement) enter(to, true); else if (on === document.body && looks > 0) setTimeout(framed, 20, looks - 1);
    };
    addEventListener("blur", ({ target }) => { if (target === window) framed(25); }, held);
    leads.now = (href, link) => {
      const to = named(href), { pcs, own, seen } = now.current;
      // what lies over the screen leads out of it
      if (!to || isOver()) return false;
      const { key, face } = to, at = placeNow(), there = placeAt(pcs, key);
      if (seen.includes(key) && !(link?.matches("[data-replace]") && placeOf(link) !== key)) {
        turnsOf.get(key)?.(face);
        enter(key);
      } else if (at === TAB || own.includes(key) || !there || link?.matches("[data-replace]")) {
        enter(TAB);
        return false;
      } else {
        if (face || there.pane.agent) seenWith(there.pc.address, there.pane.id, face);
        change(SHOWN, (all) => shown(all.filter((box) => keyOf(box) !== key), { key, run: runOf(there.pc) }, { at, side: null }, seen));
        enter(key);
      }
      drop();
      return true;
    };
    return () => { stop.abort(); leads.now = undefined; enter(TAB, true); };
  }, []);
  // whoever went on to another pane is there
  useLayoutEffect(() => { if (!cameAlone()) enter(TAB); }, [front]);
  useLayoutEffect(() => {
    if (!place) return;
    const { all, seen } = given, its = (key: string): Open => all.find((box) => keyOf(box) === key)!;
    if (seen.includes(place)) { stood.current = its(place).id; return; }
    // another one has its place now, or nothing has: what is typed next is for nobody then
    const next = seen.find((key) => its(key).id === stood.current);
    enter(next ?? TAB, next === undefined);
  });
  return null;
}

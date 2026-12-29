import { type FocusEvent, type PointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

interface Hold<T> {
  /** How the rows stood as the pointer or a finger came; null while nothing is over them. */ held: T | null;
  /** They stand anew at once: somebody asked for that. */ free: () => void;
  /** For the part they are in. */ part: RefObject<HTMLDivElement | null>; over: { onPointerEnter: () => void; onPointerMove: (event: PointerEvent) => void; onPointerLeave: (event: PointerEvent) => void; onTouchEnd: () => void; onTouchCancel: () => void; onFocus: (event: FocusEvent) => void; onBlur: (event: FocusEvent) => void };
}

/** The rows of a part of the list do not go from under the pointer or a finger: `take` says how they stand. And one that is made anew elsewhere takes the keyboard along. */
export function useHold<T>(take: () => T): Hold<T> {
  const [held, setHeld] = useState<T | null>(null), letting = useRef<ReturnType<typeof setTimeout>>(undefined), part = useRef<HTMLDivElement>(null), isHeld = held !== null;
  const hold = (): void => { clearTimeout(letting.current); setHeld(take()); };
  /** A finger often comes back at once, so its rows wait a moment longer. */
  const letGo = (ms: number): void => { clearTimeout(letting.current); letting.current = setTimeout(() => setHeld(null), ms); };
  // in Safari a pointer that goes out through the menu of the orders is never said to have left the agents
  useEffect(() => {
    if (!isHeld) return;
    const move = ({ pointerType, clientX: x, clientY: y }: globalThis.PointerEvent): void => {
      const box = part.current?.getBoundingClientRect();
      if (pointerType !== "touch" && box && (x < box.left || x > box.right || y < box.top || y > box.bottom)) letGo(0);
    };
    addEventListener("pointermove", move);
    return () => removeEventListener("pointermove", move);
  }, [isHeld]);
  /** The row the keyboard was at, by the name of its link. */
  const at = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (!at.current || document.activeElement !== document.body) return;
    const link = part.current?.querySelector<HTMLElement>(`#${CSS.escape(at.current)}`);
    if (link) link.focus({ preventScroll: true }); else at.current = undefined;
  });
  return { held, free: () => setHeld(null), part, over: {
    onFocus: ({ target }) => { at.current = target.closest("li")?.querySelector("a")?.id; }, onBlur: ({ target }) => { if (document.activeElement !== target) at.current = undefined; },
    onPointerEnter: hold, onPointerMove: ({ target, currentTarget }) => { if (!held && currentTarget.contains(target as Node)) hold(); }, onPointerLeave: ({ pointerType }) => { if (pointerType !== "touch") letGo(0); },
    onTouchEnd: () => letGo(1_000), onTouchCancel: () => letGo(1_000),
  } };
}

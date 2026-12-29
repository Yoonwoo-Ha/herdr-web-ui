import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";

/** The keys of the bar in one row. Where it has no room for all it is swiped, and what lies beyond either side fades; where there is more, those of a floating bar share it. */
export function KeysRow({ at, floats, count, children }: { at?: RefObject<HTMLDivElement | null>; floats: boolean; count: number; children: ReactNode }) {
  const own = useRef<HTMLDivElement>(null), row = at ?? own;
  const fade = (): void => {
    const { scrollLeft, scrollWidth, clientWidth, style } = row.current!, ends = [scrollLeft, scrollWidth - clientWidth - scrollLeft].map((more) => more >= 1 ? "1.5rem" : "0px");
    const mask = `linear-gradient(to right, transparent, #000 ${ends[0]}, #000 calc(100% - ${ends[1]}), transparent)`;
    for (const name of ["mask-image", "-webkit-mask-image"]) style.setProperty(name, mask);
  };
  useLayoutEffect(() => {
    fade();
    const sizes = new ResizeObserver(fade);
    sizes.observe(row.current!);
    return () => sizes.disconnect();
  }, [count, floats]);
  return <div ref={row} onScroll={fade} className={`flex min-w-0 flex-auto touch-pan-x items-center overflow-x-auto overscroll-x-contain [scrollbar-width:none] ${floats ? "gap-0.5 *:grow" : "gap-1"}`}>{children}</div>;
}

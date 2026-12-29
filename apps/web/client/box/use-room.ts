import { type RefObject, useEffect, useState } from "react";

/** Whether `box` is at least so wide; `there`: whether it stands on the page. */
export function useRoom(box: RefObject<HTMLElement | null>, least: number, there = true): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    if (!there) return;
    const watch = new ResizeObserver(([entry]) => setHas(entry!.contentRect.width >= least));
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, [least, there]);
  return has;
}

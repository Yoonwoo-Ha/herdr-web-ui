import { useLayoutEffect, useState } from "react";

/** Whether the element is at least `min` pixels wide, read again as it resizes; false while there is none. */
export function useWideEnough(element: HTMLElement | null, min: number): boolean {
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    if (element === null) return;
    setWide(element.clientWidth >= min);
    const observer = new ResizeObserver(() => setWide(element.clientWidth >= min));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, min]);
  return wide;
}

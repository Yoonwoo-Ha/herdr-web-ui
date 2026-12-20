import { useEffect, useState } from "react";
import { safeAreaInsets } from "../../lib/safeArea.ts";

export const VIEWPORT_EDGE = 8;

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function safeCollisionPadding(edge = VIEWPORT_EDGE) {
  const safe = safeAreaInsets();
  return {
    top: safe.top + edge,
    right: safe.right + edge,
    bottom: safe.bottom + edge,
    left: safe.left + edge,
  };
}

export function useViewportBoundary(): ViewportRect {
  const [viewport, setViewport] = useState<ViewportRect>(() => ({
    x: 0,
    y: 0,
    width: typeof window === "undefined" ? 0 : window.innerWidth,
    height: typeof window === "undefined" ? 0 : window.innerHeight,
  }));
  useEffect(() => {
    const sync = (): void =>
      setViewport({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  return viewport;
}

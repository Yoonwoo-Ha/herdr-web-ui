/**
 * Shared GPU-composited motion primitives for mobile drawers and bottom sheets
 * (`edgeSwipe.ts` and `sheets.ts`).
 */

export const DRAWER_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const SETTLE_MIN_MS = 90;
const SETTLE_MAX_MS = 240;

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Exponentially smooths instantaneous pointer speed (px/ms) to suppress single-frame timestamp jitter. */
export function smoothVelocity(previous: number, instant: number): number {
  return previous === 0 ? instant : previous * 0.35 + instant * 0.65;
}

/** Scales settle duration to remaining distance and flick speed so short drags and fast flicks feel crisp. */
export function settleDurationMs(remaining: number, speed: number, minMs = SETTLE_MIN_MS, maxMs = SETTLE_MAX_MS): number {
  if (remaining <= 1) return 0;
  return Math.round(Math.min(maxMs, Math.max(minMs, remaining / Math.max(1.1, Math.abs(speed) * 1.15))));
}

export function gpuTranslateX(px: number): string {
  return `translate3d(${px.toFixed(2)}px, 0, 0)`;
}

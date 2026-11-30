/**
 * The terminal's double tap (Settings, off by default): two short, still taps of one finger close
 * together in time and place. A drag, a long press (a selection), a
 * second finger (a pinch) or a slow second tap is no double tap.
 */
export const DOUBLE_TAP_GAP_MS = 300;
export const DOUBLE_TAP_PRESS_MS = 250;
export const DOUBLE_TAP_SLOP_PX = 24;

export interface TapPoint {
  x: number;
  y: number;
  at: number;
}

export interface DoubleTap {
  start: (point: TapPoint, fingers: number) => void;
  /** a touch that strays from where it began is a drag, even one that comes back before it lifts */
  move: (point: TapPoint) => void;
  /** true for the lift that completes a double tap */
  end: (point: TapPoint) => boolean;
  cancel: () => void;
}

function near(a: TapPoint, b: TapPoint): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) <= DOUBLE_TAP_SLOP_PX;
}

export function createDoubleTap(): DoubleTap {
  let down: TapPoint | null = null;
  let last: TapPoint | null = null;
  return {
    start(point, fingers) {
      if (fingers !== 1) {
        down = null;
        last = null;
        return;
      }
      down = point;
    },
    move(point) {
      if (down !== null && !near(down, point)) {
        down = null;
        last = null;
      }
    },
    end(point) {
      const began = down;
      down = null;
      if (began === null || point.at - began.at > DOUBLE_TAP_PRESS_MS || !near(began, point)) {
        last = null;
        return false;
      }
      if (last !== null && point.at - last.at <= DOUBLE_TAP_GAP_MS && near(last, point)) {
        last = null;
        return true;
      }
      last = point;
      return false;
    },
    cancel() {
      down = null;
      last = null;
    },
  };
}

import { useCallback, useEffect, useRef, useState, type Dispatch, type PointerEvent as ReactPointerEvent, type SetStateAction } from "react";

export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 16;
export const STEP = 1.25;
export const PAN_STEP = 80;

export interface View { scale: number; x: number; y: number }
export const FIT: View = { scale: 1, x: 0, y: 0 };

interface Size { width: number; height: number }

const clamp = (value: number, max: number): number => Math.min(max, Math.max(MIN_ZOOM, value));

export function zoomAt(view: View, factor: number, px: number, py: number, max = MAX_ZOOM): View {
  const scale = clamp(view.scale * factor, max);
  const k = scale / view.scale;
  return { scale, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
}

/** A chart that fits its canvas at less than this is opened larger: its words, drawn at 14px, would be under 11px. */
const READABLE_FIT = 0.8;

const fitOf = (chart: Size, canvas: Size): number => Math.min(canvas.width / chart.width, canvas.height / chart.height);

/** How far a chart zooms in: MAX_ZOOM counts from its fit, so one far larger than its canvas goes on to twice its own size. */
export function maxZoom(chart: Size, canvas: Size): number {
  const own = 1 / fitOf(chart, canvas);
  return own > 0 && Number.isFinite(own) ? Math.max(MAX_ZOOM, 2 * own) : MAX_ZOOM;
}

/**
 * The view a chart of `width` by `height`, fitted and centered in `canvas`, opens at: all of it where its words can be
 * read, else at its own size with `spot` (a part of its width and height) in the middle, kept to the chart's edges.
 */
export function readableView(chart: Size, canvas: Size, spot: Point): View {
  const fit = fitOf(chart, canvas);
  if (!(fit > 0) || !Number.isFinite(fit) || fit >= READABLE_FIT) return FIT;
  const scale = 1 / fit;
  const along = (room: number, size: number, part: number): number => {
    const drawn = size * fit * scale;
    const start = ((room - size * fit) / 2) * scale;
    const edge = drawn <= room ? (room - drawn) / 2 : Math.min(0, Math.max(room - drawn, room / 2 - part * drawn));
    return Math.round(edge - start);
  };
  return { scale, x: along(canvas.width, chart.width, spot.x), y: along(canvas.height, chart.height, spot.y) };
}

interface Point { x: number; y: number }

interface PanZoom {
  readonly pointers: { readonly current: ReadonlyMap<number, Point> };
  readonly view: View;
  readonly setView: Dispatch<SetStateAction<View>>;
  readonly dragging: boolean;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLDivElement>) => void;
}

/** Shared wheel zoom, one-pointer pan and two-pointer pinch behavior for full-screen viewers, up to `max` times the fit. */
export function usePanZoom(stage: HTMLDivElement | null, max = MAX_ZOOM): PanZoom {
  const [view, setView] = useState<View>(FIT);
  const [dragging, setDragging] = useState(false);
  const pointers = useRef(new Map<number, Point>());

  useEffect(() => {
    if (stage === null) return;
    // React's synthetic wheel listener may be passive, so prevent page scrolling with a native listener.
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const box = stage.getBoundingClientRect();
      // A trackpad pinch (ctrl) sends small deltas; a mouse wheel notch is a fixed step.
      const factor = Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0015));
      setView((current) => zoomAt(current, factor, event.clientX - box.left, event.clientY - box.top, max));
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [stage, max]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch {}
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    setDragging(true);
  }, []);

  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    const held = pointers.current;
    const before = held.get(event.pointerId);
    if (before === undefined) return;
    const after = { x: event.clientX, y: event.clientY };
    const box = event.currentTarget.getBoundingClientRect();
    if (held.size === 2) {
      const other = [...held.entries()].find(([id]) => id !== event.pointerId)![1];
      const was = Math.hypot(before.x - other.x, before.y - other.y);
      const now = Math.hypot(after.x - other.x, after.y - other.y);
      // Scale about the initial midpoint before applying its movement exactly once.
      const mid = { x: (before.x + other.x) / 2 - box.left, y: (before.y + other.y) / 2 - box.top };
      const shift = { x: (after.x - before.x) / 2, y: (after.y - before.y) / 2 };
      if (was > 0) setView((current) => {
        const zoomed = zoomAt(current, now / was, mid.x, mid.y, max);
        return { ...zoomed, x: zoomed.x + shift.x, y: zoomed.y + shift.y };
      });
    } else {
      setView((current) => ({ ...current, x: current.x + after.x - before.x, y: current.y + after.y - before.y }));
    }
    held.set(event.pointerId, after);
  }, [max]);

  const onPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size === 0) setDragging(false);
  }, []);

  return { pointers, view, setView, dragging, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp };
}

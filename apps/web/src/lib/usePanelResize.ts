import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { clampWidth, filePanel, storeWidth, type PanelWidth } from "./panelWidth.ts";
import { beginLayoutResize } from "./resizeHold.ts";

export interface ResizerProps {
  width: number | null;
  onResize: (width: number | null) => void;
}

interface Drag {
  pointerId: number;
  startX: number;
  startWidth: number;
  next: number | null;
  app: HTMLElement | null;
  previous: string;
  frame: number | null;
  release: () => void;
}

export function usePanelResize(panel: PanelWidth, { width, onResize }: ResizerProps) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [dragging, setDragging] = useState(false);
  const [shown, setShown] = useState(width ?? panel.min);
  const [limit, setLimit] = useState(() => panel.max(window.innerWidth, 0));
  const body = () => panel === filePanel ? ref.current?.closest(".app-body") : null;
  const maxWidth = () => {
    // A peeking sidebar overlays the pane and takes no space from the dock.
    const docked = body()?.querySelector(".sidebar:not(.is-peek)");
    return panel.max(window.innerWidth, docked?.getBoundingClientRect().width ?? 0);
  };
  const measure = () => {
    const actual = ref.current?.parentElement?.getBoundingClientRect().width ?? 0;
    const max = maxWidth();
    const pixels = Math.min(max, panel === filePanel ? Math.floor(actual) : Math.round(actual));
    if (pixels > 0) setShown(pixels);
    setLimit(max);
    return { current: pixels > 0 ? pixels : shown, max };
  };

  useLayoutEffect(() => { measure(); }, [width, panel]);
  useEffect(() => {
    const element = ref.current!.parentElement!;
    // Pinning a peek can resize the pane without changing the sidebar's own width.
    const neighbor = body()?.querySelector(":scope > .pane-column");
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    if (neighbor) observer?.observe(neighbor);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
      const state = drag.current;
      if (!state) return;
      if (state.frame !== null) cancelAnimationFrame(state.frame);
      if (state.next !== null) state.app?.style.setProperty(panel.property, state.previous);
      state.release();
      drag.current = null;
    };
  }, [panel]);

  function commit(value: number | null) {
    storeWidth(panel, value);
    onResize(value);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const { current, max } = measure();
    const step = 16 * panel.direction;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = current - step; break;
      case "ArrowRight": next = current + step; break;
      case "Home": next = panel.min; break;
      case "End": next = max; break;
      default: return;
    }
    event.preventDefault();
    commit(clampWidth(panel, next, max));
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) return;
    const handle = event.currentTarget;
    const app = handle.closest<HTMLElement>(".app");
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    // Start from the rendered width so grabbing either side of the handle never moves the panel.
    drag.current = {
      pointerId: event.pointerId, startX: event.clientX, startWidth: handle.parentElement!.getBoundingClientRect().width,
      next: null, app, previous: app?.style.getPropertyValue(panel.property) ?? "", frame: null, release: beginLayoutResize(),
    };
    setDragging(true);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (state?.pointerId !== event.pointerId) return;
    const next = clampWidth(panel, state.startWidth + (event.clientX - state.startX) * panel.direction, maxWidth());
    if (next === (state.next ?? Math.round(state.startWidth))) return;
    state.next = next;
    if (!state.app) return onResize(next);
    if (state.frame !== null) return;
    state.frame = requestAnimationFrame(() => {
      state.frame = null;
      if (drag.current === state) state.app?.style.setProperty(panel.property, `${state.next}px`);
    });
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (state?.pointerId !== event.pointerId) return;
    drag.current = null;
    if (state.frame !== null) cancelAnimationFrame(state.frame);
    setDragging(false);
    const handle = event.currentTarget;
    if (handle.isConnected && handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
    if (state.next !== null) {
      const next = clampWidth(panel, state.next, maxWidth());
      state.app?.style.setProperty(panel.property, `${next}px`);
      commit(next);
    }
    state.release();
  }

  return {
    dragging,
    handle: {
      ref, role: "separator", tabIndex: 0, "aria-orientation": "vertical" as const,
      "aria-valuemin": Math.min(panel.min, limit), "aria-valuemax": limit, "aria-valuenow": shown,
      onPointerDown, onPointerMove, onPointerUp: endDrag, onPointerCancel: endDrag, onLostPointerCapture: endDrag,
      onDoubleClick: () => commit(null), onFocus: measure, onKeyDown,
    },
  };
}

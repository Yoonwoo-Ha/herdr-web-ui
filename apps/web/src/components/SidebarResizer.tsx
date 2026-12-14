import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { useT } from "../lib/i18n.ts";
import { beginLayoutResize } from "../lib/resizeHold.ts";
import { clampSidebarWidth, keyedSidebarWidth, sidebarMaxWidth, SIDEBAR_MIN_WIDTH, storeSidebarWidth } from "../lib/sidebarWidth.ts";
import { cn } from "./ui/cn.ts";

/** An overlay scrollbar takes no width and is not found. */
function onListScrollbar(sidebar: Element | null | undefined, x: number, y: number): boolean {
  if (!sidebar) return false;
  return document.elementsFromPoint(x, y).some((element) => {
    if (!(element instanceof HTMLElement) || element === sidebar || !sidebar.contains(element) || element.scrollHeight <= element.clientHeight) return false;
    const border = parseFloat(getComputedStyle(element).borderRightWidth) || 0;
    const bar = element.offsetWidth - element.clientWidth - element.clientLeft - border;
    const right = element.getBoundingClientRect().right - border;
    return bar > 0 && x >= right - bar && x < right;
  });
}

export interface SidebarResizerProps {
  width: number | null;
  onResize(width: number | null): void;
}

export function SidebarResizer({ width, onResize }: SidebarResizerProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; left: number; grip: number; width: number; moved: boolean; app: HTMLElement | null; prevStyle: string; frame: number | null; releaseHold: () => void } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [yielding, setYielding] = useState(false);
  const [shown, setShown] = useState(width ?? SIDEBAR_MIN_WIDTH);
  const [limit, setLimit] = useState(() => sidebarMaxWidth(window.innerWidth));
  const measure = (): number => {
    const measured = Math.round(ref.current?.parentElement?.getBoundingClientRect().width ?? shown);
    if (measured > 0) setShown(measured);
    setLimit(sidebarMaxWidth(window.innerWidth));
    return measured;
  };
  useLayoutEffect(() => { measure(); }, [width]);
  useEffect(() => {
    const sidebar = ref.current?.parentElement;
    if (!sidebar || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { measure(); });
    observer.observe(sidebar);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let mouse: { x: number; y: number } | null = null;
    let buttons = 0;
    const check = (): void => {
      const grip = ref.current;
      if (!grip || mouse === null || buttons !== 0) return;
      const box = grip.getBoundingClientRect();
      const over = mouse.x >= box.left && mouse.x < box.right && mouse.y >= box.top && mouse.y < box.bottom;
      setYielding(over && onListScrollbar(grip.parentElement, mouse.x, mouse.y));
    };
    const onPointer = (event: globalThis.PointerEvent): void => {
      if (event.pointerType !== "mouse") { mouse = null; setYielding(false); return; }
      mouse = { x: event.clientX, y: event.clientY };
      buttons = event.buttons;
      check();
    };
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("pointerdown", onPointer, { capture: true, passive: true });
    window.addEventListener("pointerup", onPointer, { capture: true, passive: true });
    window.addEventListener("scroll", check, { capture: true, passive: true });
    window.addEventListener("wheel", check, { passive: true });
    window.addEventListener("resize", check);
    const sidebar = ref.current?.parentElement;
    const observer = sidebar && typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    if (sidebar) observer?.observe(sidebar);
    return () => {
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerdown", onPointer, { capture: true });
      window.removeEventListener("pointerup", onPointer, { capture: true });
      window.removeEventListener("scroll", check, { capture: true });
      window.removeEventListener("wheel", check);
      window.removeEventListener("resize", check);
      observer?.disconnect();
    };
  }, []);
  useEffect(() => {
    const onWindowResize = (): void => { measure(); };
    window.addEventListener("resize", onWindowResize);
    return () => window.removeEventListener("resize", onWindowResize);
  }, []);

  useEffect(() => () => {
    const state = drag.current;
    if (!state) return;
    if (state.frame !== null) cancelAnimationFrame(state.frame);
    if (state.moved && state.app) {
      if (state.prevStyle) state.app.style.setProperty("--sidebar-user-w", state.prevStyle);
      else state.app.style.removeProperty("--sidebar-user-w");
    }
    state.releaseHold();
    drag.current = null;
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || drag.current !== null) return;
    const sidebar = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!sidebar) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const app = event.currentTarget.closest<HTMLElement>(".app");
    const prevStyle = app?.style.getPropertyValue("--sidebar-user-w") ?? "";
    drag.current = { pointerId: event.pointerId, left: sidebar.left, grip: event.clientX - sidebar.right, width: Math.round(sidebar.width), moved: false, app, prevStyle, frame: null, releaseHold: beginLayoutResize() };
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const next = clampSidebarWidth(event.clientX - state.grip - state.left, window.innerWidth);
    if (next === state.width) return;
    state.width = next;
    state.moved = true;
    if (state.app) {
      if (state.frame === null) {
        state.frame = requestAnimationFrame(() => {
          state.frame = null;
          if (drag.current === state) state.app?.style.setProperty("--sidebar-user-w", `${state.width}px`);
        });
      }
      return;
    }
    onResize(next);
  };
  const endDrag = (event: PointerEvent<HTMLDivElement>): void => {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    drag.current = null;
    if (state.frame !== null) cancelAnimationFrame(state.frame);
    setDragging(false);
    if (event.currentTarget.isConnected && event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (state.moved) {
      state.app?.style.setProperty("--sidebar-user-w", `${state.width}px`);
      storeSidebarWidth(state.width);
      onResize(state.width);
    }
    state.releaseHold();
  };
  const reset = (): void => {
    storeSidebarWidth(null);
    onResize(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next = keyedSidebarWidth(measure(), event.key, window.innerWidth);
    if (next === null) return;
    event.preventDefault();
    storeSidebarWidth(next);
    onResize(next);
  };

  return (
    <div
      ref={ref}
      className={cn(
        'sidebar-resizer absolute top-0 right-[calc(var(--space-2)*-1)] bottom-0 z-[var(--z-banner)] hidden min-[769px]:block w-[var(--pointer-target)] cursor-col-resize touch-none after:content-[""] after:absolute after:top-0 after:bottom-0 after:left-[calc(100%-var(--space-2)-var(--hairline))] after:w-[calc(var(--hairline)*2)] after:bg-transparent after:transition-[background-color] after:duration-[var(--dur-fast)] after:ease-out motion-reduce:after:transition-none focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)] focus-visible:after:bg-accent',
        dragging ? "is-dragging after:bg-accent hover:after:bg-accent" : "hover:after:bg-border-strong",
        yielding && "is-yielding pointer-events-none",
      )}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t("Resize sidebar")}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={limit}
      aria-valuenow={shown}
      title={t("Drag to resize · double-click to reset")}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onDoubleClick={reset}
      onFocus={measure}
      onKeyDown={onKeyDown}
    />
  );
}

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import "./FilePanelResizer.css";

import { clampFilePanelWidth, filePanelMaxWidth, FILE_PANEL_MIN_WIDTH, keyedFilePanelWidth, storeFilePanelWidth } from "../lib/filePanelWidth.ts";
import { beginLayoutResize } from "../lib/resizeHold.ts";
import { useT } from "../lib/i18n.ts";

export interface FilePanelResizerProps {
  width: number | null;
  onResize(width: number | null): void;
}

export function FilePanelResizer({ width, onResize }: FilePanelResizerProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; right: number; grip: number; width: number; moved: boolean; app: HTMLElement | null; prevStyle: string; frame: number | null; releaseHold: () => void } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [shown, setShown] = useState(width ?? FILE_PANEL_MIN_WIDTH);
  const [limit, setLimit] = useState(() => filePanelMaxWidth(window.innerWidth));
  const sidebarWidth = (): number => ref.current?.closest(".app-body")?.querySelector(".sidebar")?.getBoundingClientRect().width ?? 0;
  const measure = (): number => {
    const measured = Math.floor(ref.current?.parentElement?.getBoundingClientRect().width ?? shown);
    if (measured > 0) setShown(measured);
    setLimit(filePanelMaxWidth(window.innerWidth, sidebarWidth()));
    return measured > 0 ? measured : shown;
  };
  useLayoutEffect(() => { measure(); }, [width]);
  useEffect(() => {
    const panel = ref.current?.parentElement;
    if (!panel || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { measure(); });
    observer.observe(panel);
    const sidebar = panel.parentElement?.querySelector(".sidebar");
    if (sidebar) observer.observe(sidebar);
    return () => observer.disconnect();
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
      if (state.prevStyle) state.app.style.setProperty("--file-panel-user-w", state.prevStyle);
      else state.app.style.removeProperty("--file-panel-user-w");
    }
    state.releaseHold();
    drag.current = null;
  }, []);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || drag.current !== null) return;
    const panel = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!panel) return;
    // no text selection in the file while the edge moves
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const app = event.currentTarget.closest<HTMLElement>(".app");
    const prevStyle = app?.style.getPropertyValue("--file-panel-user-w") ?? "";
    drag.current = { pointerId: event.pointerId, right: panel.right, grip: event.clientX - panel.left, width: Math.round(panel.width), moved: false, app, prevStyle, frame: null, releaseHold: beginLayoutResize() };
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    const state = drag.current;
    if (!state || state.pointerId !== event.pointerId) return;
    const next = clampFilePanelWidth(state.right - (event.clientX - state.grip), window.innerWidth, sidebarWidth());
    if (next === state.width) return;
    state.width = next;
    state.moved = true;
    if (state.app) {
      if (state.frame === null) {
        state.frame = requestAnimationFrame(() => {
          state.frame = null;
          if (drag.current === state) state.app?.style.setProperty("--file-panel-user-w", `${state.width}px`);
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
      state.app?.style.setProperty("--file-panel-user-w", `${state.width}px`);
      storeFilePanelWidth(state.width);
      onResize(state.width);
    }
    state.releaseHold();
  };
  const reset = (): void => {
    storeFilePanelWidth(null);
    onResize(null);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const next = keyedFilePanelWidth(measure(), event.key, window.innerWidth, sidebarWidth());
    if (next === null) return;
    event.preventDefault();
    storeFilePanelWidth(next);
    onResize(next);
  };

  return (
    <div
      ref={ref}
      className={`file-panel-resizer${dragging ? " is-dragging" : ""}`}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t("Resize file panel")}
      aria-valuemin={Math.min(FILE_PANEL_MIN_WIDTH, limit)}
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

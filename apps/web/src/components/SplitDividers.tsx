import { useCallback, useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { useT } from "../lib/i18n.ts";
import { beginLayoutResize } from "../lib/resizeHold.ts";
import { SPLIT_RATIO_STEP, MIN_SPLIT_RATIO, type SplitDivider } from "../lib/split.ts";

export function SplitDividers({ dividers, areaRef, onResize }: {
  dividers: SplitDivider[];
  areaRef: RefObject<HTMLDivElement | null>;
  onResize: (path: string, ratio: number) => void;
}) {
  const t = useT();
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;
  const topology = dividers.map((divider) => `${divider.path}:${divider.dir}`).join("|");
  const topologyRef = useRef(topology);
  topologyRef.current = topology;
  const drag = useRef<{ pointerId: number; path: string; topology: string; next: number | null; frame: number | null; releaseHold: () => void } | null>(null);
  const finishDrag = useCallback((flush: boolean): void => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (current.frame !== null) cancelAnimationFrame(current.frame);
    if (flush && current.next !== null && topologyRef.current === current.topology) onResizeRef.current(current.path, current.next);
    current.releaseHold();
  }, []);
  const endDrag = (event: PointerEvent<HTMLDivElement>): void => {
    if (!drag.current || drag.current.pointerId !== event.pointerId) return;
    finishDrag(true);
  };
  useEffect(() => {
    if (drag.current && drag.current.topology !== topology) finishDrag(false);
  }, [finishDrag, topology]);
  useEffect(() => () => { finishDrag(true); }, [finishDrag]);
  const ratioAt = (divider: SplitDivider, x: number, y: number): number | null => {
    const box = areaRef.current?.getBoundingClientRect();
    if (!box) return null;
    const { area } = divider;
    return divider.dir === "row"
      ? (x - box.left - area.x * box.width) / (area.w * box.width)
      : (y - box.top - area.y * box.height) / (area.h * box.height);
  };
  return <>{dividers.map((divider) => {
    const { area, dir, ratio, path } = divider;
    const style = dir === "row"
      ? { left: `${(area.x + area.w * ratio) * 100}%`, top: `${area.y * 100}%`, height: `${area.h * 100}%` }
      : { top: `${(area.y + area.h * ratio) * 100}%`, left: `${area.x * 100}%`, width: `${area.w * 100}%` };
    const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
      if (event.button !== 0 || drag.current !== null) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.focus();
      drag.current = { pointerId: event.pointerId, path, topology, next: null, frame: null, releaseHold: beginLayoutResize() };
    };
    const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
      const next = ratioAt(divider, event.clientX, event.clientY);
      if (next === null) return;
      const current = drag.current;
      if (!current || current.pointerId !== event.pointerId || current.path !== path || current.topology !== topology) return;
      current.next = next;
      if (current.frame === null) {
        current.frame = requestAnimationFrame(() => {
          current.frame = null;
          if (drag.current === current && current.next !== null && topologyRef.current === current.topology) {
            const value = current.next;
            current.next = null;
            onResizeRef.current(current.path, value);
          }
        });
      }
    };
    const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
      const back = dir === "row" ? "ArrowLeft" : "ArrowUp";
      const forward = dir === "row" ? "ArrowRight" : "ArrowDown";
      if (event.key !== back && event.key !== forward) return;
      event.preventDefault();
      onResize(path, ratio + (event.key === forward ? SPLIT_RATIO_STEP : -SPLIT_RATIO_STEP));
    };
    return <div key={path} className={`pane-split-divider absolute z-[1] touch-none hover-fine:hover:bg-accent-tint active:bg-accent-tint active:outline-none focus-visible:bg-accent-tint focus-visible:outline-none after:content-[''] after:absolute after:bg-divider after:pointer-events-none after:transition-[background-color,width,height] after:duration-[var(--dur-fast)] after:ease-out motion-reduce:after:transition-none hover-fine:hover:after:bg-accent active:after:bg-accent focus-visible:after:bg-accent ${dir === "row" ? "w-[var(--split-hit-w)] -translate-x-1/2 cursor-col-resize after:inset-y-0 after:left-1/2 after:-translate-x-1/2 after:w-[var(--hairline)] hover-fine:hover:after:w-[var(--space-half)] active:after:w-[var(--space-half)] focus-visible:after:w-[var(--space-half)]" : "h-[var(--split-hit-w)] -translate-y-1/2 cursor-row-resize after:inset-x-0 after:top-1/2 after:-translate-y-1/2 after:h-[var(--hairline)] hover-fine:hover:after:h-[var(--space-half)] active:after:h-[var(--space-half)] focus-visible:after:h-[var(--space-half)]"}`} data-dir={dir} style={style}
      role="separator" tabIndex={0} aria-label={t("Resize the split")}
      aria-orientation={dir === "row" ? "vertical" : "horizontal"}
      aria-valuemin={Math.round(MIN_SPLIT_RATIO * 100)} aria-valuemax={Math.round((1 - MIN_SPLIT_RATIO) * 100)} aria-valuenow={Math.round(ratio * 100)}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag} onKeyDown={onKeyDown} />;
  })}</>;
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { Minus, Plus, Scan, X } from "lucide-react";

import { useT } from "../lib/i18n.ts";
import { nativeModalOver } from "../lib/useFocusTrap.ts";
import { cn } from "./ui/cn.ts";
import { UiDialog } from "./ui/Dialog.tsx";
import { FIT, MAX_ZOOM, maxZoom, MIN_ZOOM, PAN_STEP, readableView, STEP, usePanZoom, zoomAt } from "./usePanZoom.ts";

const TOP_MIDDLE = { x: 0.5, y: 0 };

/**
 * `svg` is markup drawn into the page (Mermaid's own sanitized output); `src` is a figure drawn as an image. A chart
 * too large to read as it fits opens at its own size, around `at`, the part of its width and height that was tapped.
 */
export function MermaidLightbox({ svg, src, at = TOP_MIDDLE, onClose }: ({ svg: string; src?: undefined } | { svg?: undefined; src: string }) & { at?: { x: number; y: number } | undefined; onClose: () => void }) {
  const t = useT();
  const close = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [stageNode, setStageNode] = useState<HTMLDivElement | null>(null);
  const setStage = useCallback((node: HTMLDivElement | null) => {
    stage.current = node;
    setStageNode(node);
  }, []);
  const [max, setMax] = useState(MAX_ZOOM);
  const { view, setView, dragging, onPointerDown, onPointerMove, onPointerUp, onPointerCancel } = usePanZoom(stageNode, max);

  const opened = useRef(false);
  useLayoutEffect(() => {
    const canvas = stageNode?.querySelector<HTMLElement>(".mermaid-lightbox-canvas");
    if (!canvas || opened.current) return;
    opened.current = true;
    const [, , width = 0, height = 0] = canvas.querySelector("svg")?.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number) ?? [];
    const room = { width: canvas.offsetWidth, height: canvas.offsetHeight };
    setMax(maxZoom({ width, height }, room));
    setView(readableView({ width, height }, room, at));
  }, [stageNode, at, setView]);

  const center = (): { x: number; y: number } => {
    const box = stage.current?.getBoundingClientRect();
    return { x: (box?.width ?? 0) / 2, y: (box?.height ?? 0) / 2 };
  };
  const zoomBy = (factor: number): void => { const c = center(); setView((v) => zoomAt(v, factor, c.x, c.y, max)); };

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const node = surface.current;
      if (!node || nativeModalOver(node)) return;
      const dialog = event.target instanceof Element ? event.target.closest('[aria-modal="true"]') : null;
      if (dialog !== null && dialog !== node) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const pan = (dx: number, dy: number): void => setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
      switch (event.key) {
        case "+": case "=": zoomBy(STEP); break;
        case "-": case "_": zoomBy(1 / STEP); break;
        case "0": setView(FIT); break;
        case "ArrowLeft": pan(PAN_STEP, 0); break;
        case "ArrowRight": pan(-PAN_STEP, 0); break;
        case "ArrowUp": pan(0, PAN_STEP); break;
        case "ArrowDown": pan(0, -PAN_STEP); break;
        default: return;
      }
      event.stopPropagation();
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [max]);

  const toggle = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const box = event.currentTarget.getBoundingClientRect();
    setView((v) => v.scale === 1 && v.x === 0 && v.y === 0 ? zoomAt(v, 2, event.clientX - box.left, event.clientY - box.top) : FIT);
  };

  return (
    <UiDialog
      open
      onClose={onClose}
      initialFocus={close}
      surfaceRef={surface}
      disablePointerDismissal
      zIndex="z-[calc(var(--z-modal)+2)]"
      aria-label={t("Diagram")}
      scrimClassName="mermaid-lightbox-scrim [&.mermaid-lightbox-scrim]:p-0 [&.mermaid-lightbox-scrim]:bg-bg [@media(display-mode:window-controls-overlay)]:[-webkit-app-region:no-drag] [@media(display-mode:window-controls-overlay)]:[app-region:no-drag] [html[data-mac-title-bar]_&]:[-webkit-app-region:no-drag] [html[data-mac-title-bar]_&]:[app-region:no-drag]"
      className="mermaid-lightbox relative w-full h-full overflow-hidden [&.mermaid-lightbox]:max-h-none [&.mermaid-lightbox]:rounded-none [&.mermaid-lightbox]:border-0 [&.mermaid-lightbox]:bg-bg [&.mermaid-lightbox]:shadow-none [&.mermaid-lightbox]:pb-0"
    >
      <div className="mermaid-lightbox-bar absolute top-[calc(var(--space-3)+env(safe-area-inset-top,0px))] right-[calc(var(--space-3)+env(safe-area-inset-right,0px))] z-[1] flex items-center gap-[var(--space-1)] p-[var(--space-1)] bg-[var(--card-glass)] [-webkit-backdrop-filter:var(--glass-blur)] [backdrop-filter:var(--glass-blur)] border [border-width:var(--hairline)] border-border-hairline-active bg-clip-padding rounded-lg shadow-menu [@media(display-mode:window-controls-overlay)]:top-[calc(var(--space-3)+env(titlebar-area-y,0px)+env(titlebar-area-height,0px))] [html[data-mac-title-bar]_&]:top-[calc(var(--space-3)+var(--mac-title-bar-h,0px))]">
        <button type="button" className="icon-button" onClick={() => zoomBy(1 / STEP)} disabled={view.scale <= MIN_ZOOM} aria-label={t("Zoom out")}><Minus aria-hidden="true" /></button>
        <span className="mermaid-lightbox-zoom min-w-[4ch] text-center text-text-dim font-mono text-xs tabular-nums" aria-live="off">{Math.round(view.scale * 100)}%</span>
        <button type="button" className="icon-button" onClick={() => zoomBy(STEP)} disabled={view.scale >= max} aria-label={t("Zoom in")}><Plus aria-hidden="true" /></button>
        <button type="button" className="icon-button" onClick={() => setView(FIT)} aria-label={t("Fit to screen")} title={t("Fit to screen")}><Scan aria-hidden="true" /></button>
        <button ref={close} type="button" className="icon-button" onClick={onClose} aria-label={t("Close")}><X aria-hidden="true" /></button>
      </div>
      <div
        ref={setStage}
        className={cn("mermaid-lightbox-stage absolute inset-0 overflow-hidden touch-none select-none", dragging ? "is-dragging cursor-grabbing" : "cursor-grab")}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onDoubleClick={toggle}
      >
        {src === undefined ? (
          <div
            className="mermaid-lightbox-canvas absolute inset-x-[var(--space-4)] top-[var(--space-8)] bottom-[var(--space-4)] origin-top-left [&_svg]:block [&_svg]:w-full [&_svg]:h-full"
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
            dangerouslySetInnerHTML={{ __html: svg ?? "" }}
          />
        ) : (
          <div
            className="mermaid-lightbox-canvas absolute inset-x-[var(--space-4)] top-[var(--space-8)] bottom-[var(--space-4)] origin-top-left [&_img]:block [&_img]:w-full [&_img]:h-full [&_img]:object-contain"
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          >
            <img src={src} alt="" draggable={false} />
          </div>
        )}
      </div>
    </UiDialog>
  );
}

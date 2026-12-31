import { Minus, Plus, Scan } from "lucide-react";
import { type PointerEvent, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { drags, type Point } from "../fingers.ts";
import { TOOL } from "../parts.tsx";
import { use } from "../used.ts";
import { more } from "./more-words.ts";

/** Where the picture lies on its stage: its corner, and how large one of its points is. `whole`: as large as it fits, and again where the stage gets another size. */
interface View extends Point { scale: number; whole: boolean }

const STEP = 1.5, EDGE = 16, MOST = 8, TWICE_MS = 400;
/** A picture made of lines may have no size of its own in a browser. */
const sizeOf = (image: HTMLImageElement): { w: number; h: number } => ({ w: image.naturalWidth || 300, h: image.naturalHeight || 150 });

/** What moves a picture on its stage and makes it larger, for its buttons and the keys. */
export interface Staged {
  stage: RefObject<HTMLDivElement | null>; image: RefObject<HTMLImageElement | null>; view: View | null; begin: () => void;
  zoom: (by: number, at: Point) => void; larger: () => void; smaller: () => void; fit: () => void; move: (x: number, y: number) => void;
  /** Where all of it is seen, it fits again: the stage got another size. */
  refit: () => void;
  /** Whether all of it is seen, so that there is nowhere to move it. */
  isWhole: () => boolean;
}
/** `at`: the part of a drawing that was pressed, whose words can be read there as it comes. `most`: no larger than so many times its own size by itself. */
export function useStage({ at, most = 2 }: { at?: Point | undefined; most?: number } = {}): Staged {
  const stage = useRef<HTMLDivElement>(null), image = useRef<HTMLImageElement>(null), [view, setView] = useState<View | null>(null);
  const fitted = useCallback((): View => {
    const { clientWidth: width, clientHeight: height } = stage.current!, { w, h } = sizeOf(image.current!), scale = Math.min(Math.max(1, width - 2 * EDGE) / w, Math.max(1, height - 2 * EDGE) / h, most);
    return { scale, x: (width - w * scale) / 2, y: (height - h * scale) / 2, whole: true };
  }, [most]);
  /** One whose words could not be read as it fits opens at its own size, where it was pressed. */
  const begin = (): void => {
    const fit = fitted(), { clientWidth: width, clientHeight: height } = stage.current!, { w, h } = sizeOf(image.current!);
    const place = (room: number, size: number, part: number): number => size <= room ? (room - size) / 2 : Math.max(room - size - EDGE, Math.min(EDGE, room / 2 - size * part));
    setView(!at || fit.scale >= .7 ? fit : { scale: 1, x: place(width, w, at.x), y: place(height, h, at.y), whole: false });
  };
  const zoom = useCallback((by: number, { x, y }: Point): void => {
    const least = fitted().scale / 2;
    setView((view) => { if (!view) return view; const scale = Math.max(least, Math.min(MOST, view.scale * by)), real = scale / view.scale; return { scale, x: x - (x - view.x) * real, y: y - (y - view.y) * real, whole: false }; });
  }, [fitted]);
  const middle = (): Point => ({ x: stage.current!.clientWidth / 2, y: stage.current!.clientHeight / 2 });
  const refit = useCallback((): void => setView((view) => view?.whole && stage.current!.clientWidth > 0 ? fitted() : view), [fitted]);
  return {
    stage, image, view, begin, zoom, refit, larger: () => zoom(STEP, middle()), smaller: () => zoom(1 / STEP, middle()), fit: () => setView(fitted()),
    move: (x, y) => setView((view) => view && { ...view, x: view.x + x, y: view.y + y, whole: false }),
    isWhole: () => !view || view.whole || view.scale <= fitted().scale * 1.01,
  };
}

/** The picture on its stage: moved and made larger with two fingers or one, the mouse and its wheel. `rests`: as a whole one finger does not move it, but what lies around it. `beside`: a press next to it. */
export function Stage({ of: { stage, image, view, begin, zoom, refit, fit, move, isWhole }, src, name, look, rests = false, lost, beside }: { of: Staged; src: string; name: string; look: string; rests?: boolean; lost?: (() => void) | undefined; beside?: () => void }) {
  const fingers = useRef(new Map<number, Point>()), moved = useRef(false), [opened] = useState(Date.now), stays = rests && (!view || view.whole);
  const at = ({ clientX, clientY }: { clientX: number; clientY: number }): Point => { const { left, top } = stage.current!.getBoundingClientRect(); return { x: clientX - left, y: clientY - top }; };
  // here and not where it is made: a dialog draws what is in it only after that
  useEffect(() => {
    const on = stage.current!, observer = new ResizeObserver(refit);
    observer.observe(on);
    // two fingers on a trackpad come as a wheel with Ctrl, by which a browser would draw the whole page larger: React's own listener cannot stop that
    const wheel = (event: WheelEvent): void => { event.preventDefault(); zoom(Math.exp(-Math.max(-100, Math.min(100, event.deltaY)) / 300), at(event)); };
    on.addEventListener("wheel", wheel, { passive: false });
    return () => { observer.disconnect(); on.removeEventListener("wheel", wheel); };
  }, [stage, refit, zoom]);
  const onPointerMove = (event: PointerEvent): void => {
    const all = fingers.current, before = all.get(event.pointerId), to = at(event);
    if (!before) return;
    // a finger that rests trembles
    if (!moved.current && all.size === 1 && Math.hypot(to.x - before.x, to.y - before.y) < 5) return;
    moved.current = true;
    const { across, down, by, at: around } = drags(all, event.pointerId, to)!;
    if (stays && all.size === 1) return;
    if (by !== 1) zoom(by, around);
    move(across, down);
  };
  const up = ({ pointerId }: PointerEvent): void => { fingers.current.delete(pointerId); };
  return (
    <div ref={stage} data-larger={view && !view.whole ? "" : undefined} className={`${look} overflow-hidden select-none ${stays ? "touch-pan-y" : "cursor-grab touch-none active:cursor-grabbing"}`} onPointerMove={onPointerMove} onPointerUp={up} onPointerCancel={up}
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); if (!fingers.current.size) moved.current = false; fingers.current.set(event.pointerId, at(event)); }}
      // the second press of two that opened it is not for what stands there now
      onClick={({ clientX: x, clientY: y }) => { if (!beside || Date.now() - opened < TWICE_MS) return; const { left, right, top, bottom } = image.current!.getBoundingClientRect(); if (view && !moved.current && (x < left || x > right || y < top || y > bottom)) beside(); }}
      onDoubleClick={(event) => { if (isWhole()) zoom(2, at(event)); else fit(); }}>
      <img ref={image} src={src} alt={name} draggable={false} onLoad={begin} onError={lost} className="absolute top-0 left-0 max-w-none" style={view && image.current ? { width: sizeOf(image.current).w * view.scale, transform: `translate(${view.x}px, ${view.y}px)` } : { visibility: "hidden" }} />
    </div>
  );
}

/** The buttons of a stage; `children`: what else its picture has. */
export const StageTools = ({ of: { view, larger, smaller, fit }, look, children }: { of: Staged; look: string; children?: ReactNode }) => (
  <div className={`${look} flex items-center rounded-lg border border-hair-strong bg-pop p-1 shadow-menu`}>
    <button type="button" {...use("picture_zoom")} className={TOOL} aria-label={more.smaller} title={more.smaller} onClick={smaller}><Minus size={16} /></button>
    <span className="min-w-12 text-center font-mono text-xs text-dim">{Math.round((view?.scale ?? 1) * 100)}%</span>
    <button type="button" {...use("picture_zoom")} className={TOOL} aria-label={more.larger} title={more.larger} onClick={larger}><Plus size={16} /></button>
    <button type="button" {...use("picture_zoom")} className={TOOL} aria-label={more.fit} title={more.fit} onClick={fit}><Scan size={16} /></button>
    {children}
  </div>
);

import { type CSSProperties, type PointerEvent, useRef, useState } from "react";
import { recall, remember } from "./remember.ts";
import { type Use, usedIn } from "./used.ts";

/** A size somebody gave a box on this device, in pixels; until then the one of the old client, which kept it under `before`. */
export function useSize(key: string, before = key): [size: number | null, resize: (size: number | null) => void] {
  const [size, setSize] = useState(() => Number(recall(key) ?? recall(before)) || null);
  return [size, (size) => { setSize(size); remember(key, String(size ?? "")); }];
}

/** How far past the end one draws on until what lies there goes away. */
const PAST = 40;

/**
 * The edge between two boxes, which stand before and after it. A mouse, a finger or the arrow keys move it and give the
 * first one its size; a double click puts it back. `least` and `most` are what that may be, of the room both have, and with `past`
 * the second one goes away when the edge is drawn on. `between`: the two boxes, where others stand before or after it on the page.
 */
export function Edge({ uses, way, label, size, least, most, between, resize, onMove, past, style, className }: {
  uses: Use; way: "across" | "down"; label: string; size: number | null; least: number | ((room: number) => number); most: (room: number) => number; between?: () => readonly [Element | null, Element | null];
  /** `room`: what both have. */ resize: (size: number | null, room: number) => void; onMove?: () => void; /** Drawn on past the end: what lies there goes away. */ past?: () => void; style?: CSSProperties; className: string;
}) {
  const line = useRef<HTMLDivElement>(null), held = useRef<{ from: number; size: number; moved: boolean } | null>(null);
  const sizeOf = (box: Element | null): number => { const { width, height } = box!.getBoundingClientRect(); return way === "across" ? width : height; };
  const at = (event: PointerEvent): number => way === "across" ? event.clientX : event.clientY;
  const sizes = (): number[] => (between?.() ?? [line.current!.previousElementSibling, line.current!.nextElementSibling]).map(sizeOf);
  const first = (): number => sizes()[0]!, both = (): number => sizes().reduce((sum, size) => sum + size);
  const to = (size: number): void => { const room = both(); resize(Math.round(Math.max(typeof least === "number" ? least : least(room), Math.min(most(room), size))), room); };
  const isPast = (size: number): boolean => past !== undefined && size > most(both()) + PAST;
  const letGo = (): void => { if (held.current?.moved) usedIn(line.current!, uses); held.current = null; };
  const [less, more] = way === "across" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  return (
    <div ref={line} role="separator" tabIndex={0} aria-orientation={way === "across" ? "vertical" : "horizontal"} aria-label={label} aria-valuemin={typeof least === "number" ? least : undefined} aria-valuenow={size ?? undefined} title={label} style={style} className={`touch-none ${className}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        held.current = { from: at(event), size: first(), moved: false };
      }}
      onPointerMove={(event) => {
        const start = held.current, by = start ? at(event) - start.from : 0;
        if (!start || (!start.moved && by === 0)) return;
        start.moved = true;
        if (isPast(start.size + by)) { past!(); return; }
        onMove?.();
        to(start.size + by);
      }}
      onPointerUp={letGo} onPointerCancel={letGo} onLostPointerCapture={letGo}
      onDoubleClick={() => resize(null, both())}
      onKeyDown={(event) => {
        if (event.key !== less && event.key !== more) return;
        event.preventDefault();
        const size = first() + (event.key === more ? 16 : -16);
        if (event.key === more && isPast(size + PAST)) { past!(); return; }
        onMove?.();
        to(size);
      }} />
  );
}

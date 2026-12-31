import { type KeyboardEvent, type PointerEvent, useEffect, useRef } from "react";
import { fair } from "../../../../packages/wire/shape.ts";
import { t } from "../words.ts";
import type { Divider } from "../tiles/around.ts";
import { css } from "./split.tsx";
import "./handle.css";

/** An arrow key is let go of by then. */
const RESTS_MS = 250;

/** What is taken to draw the line of a split aside, by a pointer or with the arrow keys. */
export function Handle({ across, share, area, canvas, onDraw, onDone }: Divider & { canvas: { current: HTMLDivElement | null }; onDraw: (share: number | null) => void; onDone: (share: number) => void }) {
  const to = useRef<number | null>(null), rests = useRef<ReturnType<typeof setTimeout>>(undefined);
  // what the PC has not been told yet when the line is gone is not to be seen here alone
  useEffect(() => () => {
    clearTimeout(rests.current);
    if (rests.current !== undefined || to.current !== null) onDraw(null);
  }, []);
  const move = (event: PointerEvent): void => {
    if (to.current === null) return;
    const box = canvas.current!.getBoundingClientRect();
    to.current = fair(across ? ((event.clientX - box.left) / box.width - area.left) / area.width : ((event.clientY - box.top) / box.height - area.top) / area.height);
    onDraw(to.current);
  };
  const step = (event: KeyboardEvent): void => {
    const by = event.key === (across ? "ArrowLeft" : "ArrowUp") ? -0.05 : event.key === (across ? "ArrowRight" : "ArrowDown") ? 0.05 : 0;
    if (!by) return;
    event.preventDefault();
    // a key that is held draws it on, and the PC is told where it came to rest
    const next = fair(share + by);
    onDraw(next);
    clearTimeout(rests.current);
    rests.current = setTimeout(() => { rests.current = undefined; onDone(next); }, RESTS_MS);
  };
  const at = css(across ? { ...area, left: area.left + area.width * share } : { ...area, top: area.top + area.height * share });
  return (
    <div role="separator" tabIndex={0} aria-label={t.resizeSplit} aria-orientation={across ? "vertical" : "horizontal"} aria-valuenow={Math.round(share * 100)} aria-valuemin={10} aria-valuemax={90}
      style={across ? { left: at.left, top: at.top, height: at.height } : { left: at.left, top: at.top, width: at.width }}
      className={`group absolute z-10 grid touch-none place-items-center outline-none ${across ? "w-2 -translate-x-1/2 cursor-col-resize touch:w-5" : "h-2 -translate-y-1/2 cursor-row-resize touch:h-5"}`}
      onPointerDown={(event) => { if (event.button === 0) { event.preventDefault(); clearTimeout(rests.current); rests.current = undefined; event.currentTarget.setPointerCapture(event.pointerId); to.current = share; } }}
      onPointerMove={move} onPointerCancel={() => { to.current = null; onDraw(null); }} onKeyDown={step}
      onPointerUp={() => { const share = to.current; to.current = null; if (share !== null) onDone(share); }}>
      <i className={`rounded-full bg-accent opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-active:opacity-100 ${across ? "h-9 w-1" : "h-1 w-9"}`} />
    </div>
  );
}

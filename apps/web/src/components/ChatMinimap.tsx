import { memo, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";

import { minimapCurrent, minimapFits, minimapPreview, minimapSlots, minimapSlotTarget, minimapStep, minimapTop, minimapTurnRows, minimapTurnSlot, MINIMAP_MIN_TURNS, type MinimapRow } from "../lib/chatMinimap.ts";
import { useT } from "../lib/i18n.ts";
import { requestShownFrame } from "../lib/shownFrame.ts";
import { cn } from "./ui/cn.ts";

export interface ChatMinimapProps {
  rows: readonly MinimapRow[];
  positions: ReadonlyMap<string, number>;
  scroller: RefObject<HTMLDivElement | null>;
  onJump: (row: number) => void;
  onWheel?: ((deltaY: number) => void) | undefined;
}

const SPACING_PX = 8;
const MARGIN_REM = 12;

export function ChatMinimap({ rows, positions, scroller, onJump, onWheel }: ChatMinimapProps) {
  const [current, setCurrent] = useState<number | null>(null);
  const [fits, setFits] = useState(false);
  const turnRows = useMemo(() => fits ? minimapTurnRows(rows) : [], [fits, rows]);
  const [railPx, setRailPx] = useState(0);
  useEffect(() => {
    const node = scroller.current;
    if (node === null) return;
    let cancel: (() => void) | null = null;
    const measure = (): void => {
      cancel = null;
      const view = node.getBoundingClientRect();
      const column = node.querySelector<HTMLElement>(".chat-transcript");
      const nextFits = column !== null && minimapFits(view.width, column.getBoundingClientRect().width);
      setFits((previous) => previous === nextFits ? previous : nextFits);
      if (!nextFits || turnRows.length < MINIMAP_MIN_TURNS) return;
      let first = Infinity, last = -1;
      for (const row of node.querySelectorAll<HTMLElement>("[data-chat-row]")) {
        const box = row.getBoundingClientRect();
        const index = positions.get(row.dataset.chatRow ?? "");
        if (index === undefined || box.bottom <= view.top || box.top >= view.bottom) continue;
        first = Math.min(first, index); last = Math.max(last, index);
      }
      const next = last < 0 ? null : minimapCurrent(turnRows, first, last);
      setCurrent((previous) => previous === next ? previous : next);
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const nextRail = Math.max(0, Math.min((turnRows.length - 1) * SPACING_PX, view.height - MARGIN_REM * rem));
      setRailPx((previous) => previous === nextRail ? previous : nextRail);
    };
    const schedule = (): void => { cancel ??= requestShownFrame(measure); };
    schedule();
    node.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(node);
    return () => {
      cancel?.();
      node.removeEventListener("scroll", schedule);
      observer.disconnect();
    };
  }, [scroller, positions, turnRows]);

  if (turnRows.length < MINIMAP_MIN_TURNS || !fits || railPx <= 0) return null;
  const count = turnRows.length;
  const slots = minimapSlots(count, railPx);
  if (slots < MINIMAP_MIN_TURNS) return null;
  const currentSlot = current === null ? null : minimapTurnSlot(current, slots, count);
  return <MinimapRail rows={rows} turnRows={turnRows} slots={slots} currentSlot={currentSlot} scroller={scroller} onJump={onJump} onWheel={onWheel} />;
}

type RailProps = Omit<ChatMinimapProps, "positions"> & {
  turnRows: readonly number[];
  slots: number;
  currentSlot: number | null;
};

const MinimapRail = memo(function MinimapRail({ rows, turnRows, slots, currentSlot, scroller, onJump, onWheel }: RailProps) {
  const t = useT();
  const count = turnRows.length;
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const ticks = useRef<(HTMLButtonElement | null)[]>([]);

  const stop = Math.min(focusIndex ?? currentSlot ?? slots - 1, slots - 1);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    const next = minimapStep(stop, slots, event.key);
    if (next === null) return;
    event.preventDefault();
    setFocusIndex(next);
    ticks.current[next]?.focus();
  };
  const previewSlot = hoverIndex ?? focusIndex;
  const previewTurnIndex = previewSlot !== null && previewSlot < slots ? minimapSlotTarget(previewSlot, slots, count) : null;
  const preview = previewTurnIndex === null ? "" : minimapPreview(rows[turnRows[previewTurnIndex]!]!.turn!);
  return <nav
    className="chat-minimap absolute top-1/2 left-[var(--space-2)] z-[var(--z-header)] w-[var(--space-4)] -translate-y-1/2 [@media(max-width:768px)]:hidden"
    aria-label={t("Conversation turns")}
    style={{ height: `min(${(count - 1) * SPACING_PX}px, calc(100% - ${MARGIN_REM}rem))`, "--minimap-steps": slots - 1 } as CSSProperties}
    onKeyDown={onKeyDown}
    onPointerLeave={() => setHoverIndex(null)}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocusIndex(null); }}
    onWheel={(event) => { onWheel?.(event.deltaY); scroller.current?.scrollBy({ top: event.deltaY }); }}
  >
    {Array.from({ length: slots }, (_, index) => {
      const turnIndex = minimapSlotTarget(index, slots, count);
      const row = turnRows[turnIndex]!;
      const isCurrent = index === currentSlot;
      return <button
        key={row}
        ref={(element) => { ticks.current[index] = element; }}
        type="button"
        className={cn(
          "chat-minimap-tick absolute left-0 w-full h-[min(var(--space-2),calc(100%/var(--minimap-steps)))] p-0 border-0 bg-transparent cursor-pointer -translate-y-1/2 before:content-[''] before:absolute before:top-1/2 before:left-0 before:w-[var(--space-2)] before:h-[var(--hairline)] before:origin-left before:transition-[transform,background-color] before:duration-[var(--dur-fast)] before:ease-out motion-reduce:before:transition-none focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)] focus-visible:rounded-sm",
          isCurrent
            ? "before:scale-x-150 before:bg-text-strong"
            : "before:bg-[var(--minimap-tick)] hover:before:scale-x-150 hover:before:bg-text",
        )}
        style={{ top: `${minimapTop(index, slots)}%` }}
        tabIndex={index === stop ? 0 : -1}
        aria-label={t("Go to turn {n}", { n: turnIndex + 1 })}
        aria-description={minimapPreview(rows[row]!.turn!) || undefined}
        aria-current={isCurrent ? "true" : undefined}
        onPointerEnter={(event) => { if (event.pointerType !== "touch") setHoverIndex(index); }}
        onFocus={() => setFocusIndex(index)}
        onClick={() => onJump(row)}
      />;
    })}
    {previewSlot !== null && previewTurnIndex !== null && preview && (
      <div
        className="chat-minimap-preview absolute left-[calc(100%+var(--space-2))] z-[var(--z-popover)] flex flex-col gap-[var(--space-half)] w-60 max-w-[32vw] px-[var(--space-3)] py-[var(--space-2)] border [border-width:var(--hairline)] border-border-hairline-active rounded-lg bg-surface-overlay shadow-menu -translate-y-1/2 pointer-events-none"
        style={{ top: `${minimapTop(previewSlot, slots)}%` }}
        aria-hidden="true"
      >
        <span className="chat-minimap-preview-label text-text-dim text-meta font-semibold">{t("Turn {n}", { n: previewTurnIndex + 1 })}</span>
        <span className="chat-minimap-preview-text line-clamp-2 text-text-strong text-xs leading-[var(--lh-base)] [overflow-wrap:anywhere]">{preview}</span>
      </div>
    )}
  </nav>;
}, (before, after) =>
  before.scroller === after.scroller && before.onJump === after.onJump && before.onWheel === after.onWheel &&
  before.slots === after.slots && before.currentSlot === after.currentSlot &&
  before.turnRows.length === after.turnRows.length &&
  before.turnRows.every((row, i) => row === after.turnRows[i] && before.rows[row]!.turn === after.rows[row]!.turn)
);

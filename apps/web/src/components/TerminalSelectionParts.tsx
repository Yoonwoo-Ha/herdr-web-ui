import { useLayoutEffect, useRef, type RefObject } from "react";
import { ClipboardCheck, ClipboardPaste, Quote, TextSelect } from "lucide-react";
import type { GhosttyTerminal } from "../../../../packages/terminal/ghostty/terminal.ts";
import { MAX_COMPOSER_CHARS } from "../lib/compose.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { appendQuote, formatTerminalQuote } from "../lib/terminalQuote.ts";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { pulseSelection } from "../lib/copyPulse.ts";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { TerminalSelectionOffer } from "../lib/useTerminalMount.ts";
import type { TouchSelectionHandles } from "../../../../packages/terminal/touchSelection.ts";
import { useT } from "../lib/i18n.ts";

export interface TerminalSelectionRowProps {
  paneId: string;
  machineId: string;
  title: string | null;
  selectionQuote: TerminalSelectionOffer;
  paste: { target: string; run: () => void } | undefined;
  touchHandles: TouchSelectionHandles | null;
  paneRef: RefObject<string | null>;
  chatViewRef: RefObject<boolean>;
  termRef: RefObject<GhosttyTerminal | null>;
  cancelTouchRef: RefObject<() => void>;
  captureNativeSelectTextRef: RefObject<(() => string) | null>;
  selectionSheetGeneration: RefObject<number>;
  noteClipboard: (note: string) => void;
  setNativeSelectText: (text: string | null) => void;
  /** the selection may go into the message: false where Chat has no message box (chatReadOnly) */
  quotes: boolean;
}

export function TerminalSelectionRow({ quotes, paneId, machineId, title, selectionQuote, touchHandles, paste, paneRef, chatViewRef, termRef, cancelTouchRef, captureNativeSelectTextRef, selectionSheetGeneration, noteClipboard, setNativeSelectText }: TerminalSelectionRowProps) {
  const t = useT();
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = menu.current;
    const surface = node?.parentElement;
    if (!node || !surface || !touchHandles) return;
    const { start, end } = touchHandles;
    const line = surface.parentElement?.querySelector(".terminal-input");
    const banners = surface.parentElement?.querySelector(".terminal-banners");
    const place = () => {
      const bounds = surface.getBoundingClientRect();
      const notice = banners?.getBoundingClientRect();
      const top = notice?.height ? Math.max(0, notice.bottom - bounds.top + 8) : 0;
      const bottom = Math.min(bounds.bottom, line?.getBoundingClientRect().top ?? bounds.bottom) - bounds.top;
      const x = (start.x + end.x - node.offsetWidth) / 2;
      const above = start.y - start.height - node.offsetHeight - 8;
      const below = end.y + (surface.querySelector<HTMLElement>(".terminal-selection-handle")?.offsetHeight ?? 0);
      const limit = bottom - node.offsetHeight;
      const y = above >= top ? above : below <= limit ? below : (start.y + end.y - node.offsetHeight) / 2;
      node.style.left = `${Math.max(0, Math.min(bounds.width - node.offsetWidth, x))}px`;
      node.style.top = `${Math.max(0, Math.min(limit, Math.max(top, y)))}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(surface);
    observer.observe(node);
    if (line) observer.observe(line);
    if (banners) observer.observe(banners);
    return () => observer.disconnect();
  }, [touchHandles]);
  return (
    <div ref={menu} className={touchHandles ? "terminal-selection-menu" : "terminal-banner-row"}
      role={touchHandles ? "group" : undefined} aria-label={touchHandles ? t("Select text") : undefined}
      onMouseDown={(event) => event.preventDefault()}>
      {quotes && <button type="button" className="terminal-banner terminal-banner-action terminal-quote"
        onClick={() => {
          if (selectionQuote.action === "copy") {
            const host = termRef.current?.element?.parentElement;
            void copyText(selectionQuote.text).then((copied) => {
              if (paneRef.current === paneId && !chatViewRef.current) {
                if (copied) pulseSelection(host);
                noteClipboard(copied ? "copied to clipboard" : "clipboard write blocked by the browser");
              }
            });
            return;
          }
          const block = formatTerminalQuote({ label: title?.trim() || paneId, range: selectionQuote.range, text: selectionQuote.text });
          if (block === null) return;
          const key = `ovis:composer-draft:${paneStorageId(machineId, paneId)}`;
          const next = appendQuote(composerDrafts.read(key).text, block, MAX_COMPOSER_CHARS);
          if (next === null) { noteClipboard(t("Too long for the message draft")); return; }
          composerDrafts.set(key, next, "append");
          termRef.current?.clearSelection();
          noteClipboard(t("Added to the message draft"));
        }}>
        {selectionQuote.action === "copy" ? <><ClipboardCheck aria-hidden="true" />{t("Copy")}</> : <><Quote aria-hidden="true" />{t("Quote in message")}</>}
      </button>}
      {touchHandles && paste && (
        <button type="button" className="terminal-banner terminal-banner-action terminal-quote"
          aria-label={t("Paste")} aria-description={paste.target}
          onClick={() => { cancelTouchRef.current(); paste.run(); }}>
          <ClipboardPaste aria-hidden="true" />
          <span className="flex flex-col leading-tight">{t("Paste")}<span className="text-xs text-text-dim">{paste.target}</span></span>
        </button>
      )}
      {touchHandles && (
        <button type="button" className="terminal-banner terminal-banner-action terminal-quote terminal-select-trigger"
          onClick={() => {
            const snapshot = captureNativeSelectTextRef.current?.() ?? "";
            cancelTouchRef.current();
            if (snapshot) {
              // Invalidate a paste still reading, even if the sheet closes before it answers.
              selectionSheetGeneration.current++;
              setNativeSelectText(snapshot);
            }
          }}>
          <TextSelect aria-hidden="true" />
          {t("Select text")}
        </button>
      )}
    </div>
  );
}

type HandleDrag = (edge: "start" | "end", phase: "start" | "move" | "end" | "cancel", point?: { clientX: number; clientY: number }) => void;

/** The two handles a touch selection is dragged by, over the grid. */
export function TerminalSelectionHandles({ touchHandles, touchHandleDragRef }: { touchHandles: TouchSelectionHandles; touchHandleDragRef: RefObject<HandleDrag | null> }) {
  const t = useT();
  return (["start", "end"] as const).map((edge) => {
          const point = touchHandles[edge];
          return (
            <button
              key={edge}
              type="button"
              className={`terminal-selection-handle is-${edge}`}
              style={{ left: `${point.x}px`, top: `${point.y}px` }}
              aria-label={t(edge === "start" ? "Selection start" : "Selection end")}
              onPointerDown={(event) => {
                event.stopPropagation();
                event.currentTarget.setPointerCapture(event.pointerId);
                touchHandleDragRef.current?.(edge, "start");
              }}
              onPointerMove={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                event.stopPropagation();
                touchHandleDragRef.current?.(edge, "move", { clientX: event.clientX, clientY: event.clientY });
              }}
              onPointerUp={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                event.stopPropagation();
                event.currentTarget.releasePointerCapture(event.pointerId);
                touchHandleDragRef.current?.(edge, "end");
              }}
              onPointerCancel={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                event.stopPropagation();
                touchHandleDragRef.current?.(edge, "cancel");
              }}
            />
          );
        });
}

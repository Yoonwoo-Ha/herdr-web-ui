import { LAYOUT_SCROLL_END, LAYOUT_SCROLL_START, layoutScroll } from "../lib/layoutScroll.ts";
import { useCallback, useEffect, useLayoutEffect } from "react";
import { dropPendingListScroll } from "../lib/followScroll.ts";
import { dismissKeyboardOn } from "../lib/keyboard.ts";
import { useFacesArrived } from "../lib/fontFaces.ts";
import type { ChatViewScope } from "./chatViewScope.ts";

// a touch moving less than this is a tap to Chrome (its touch slop), which scrolls nothing
const TOUCH_SLOP_PX = 10;
// how long after the reader's input a scroll in its direction is that input's
export const SCROLL_INPUT_MS = 500;
// a scroll hold that has seen no scroll for this long lets go: its scroll stopped without a scrollend
const NO_SCROLL_MS = 1_000;
// How far the reader's own upward move may leave the end and still follow: only endpoint rounding.
export const READER_ALLOWANCE_PX = 1;

/** ChatView's follow of its end: on new rows, a resized view, a face that arrived, and the reader's own scroll input. */
export function useScrollFollow({
  ChatTimeline, active, agentStatus, connected, ended, fallbackWaitVisible, followed, lastScrollTop, liveStreamActive,
  manualLayout, markScrollInput, measureEndRef, navigated, onScrollRef, pagingAway, pointerDragAt, prompt, restoring,
  scrollEventHeight, scrollGesture, scrollUpInputAt, scrollbarInputAt, scrollbarPress, scroller, selecting, state, stickToBottom,
  scrollEndUnheard, strokeHold, timeline, tookPlace, upwardScroll, visible
}: Pick<ChatViewScope, "ChatTimeline" | "active" | "agentStatus" | "connected" | "ended" | "fallbackWaitVisible" | "followed" | "lastScrollTop" | "liveStreamActive" | "manualLayout" | "markScrollInput" | "measureEndRef" | "navigated" | "onScrollRef" | "pagingAway" | "pointerDragAt" | "prompt" | "restoring" | "scrollEndUnheard" | "scrollEventHeight" | "scrollGesture" | "scrollUpInputAt" | "scrollbarInputAt" | "scrollbarPress" | "scroller" | "selecting" | "state" | "stickToBottom" | "strokeHold" | "timeline" | "tookPlace" | "upwardScroll" | "visible">): () => void {
  const followNewRows = useCallback(() => {
    const node = scroller.current;
    // a stroke under way keeps its place (a key's or the scrollbar's input window does not: nothing would
    // follow again after it); a tap's release follows the end if the reader still follows it
    if (node !== null && stickToBottom.current && !selecting.current && strokeHold.current === null) {
      if (state.source === "conversation") void timeline.current?.scrollToEnd({ animated: false, layoutScroll: true });
      else layoutScroll(node, () => { node.scrollTop = node.scrollHeight; });
    }
  }, [state.source]);
  useLayoutEffect(followNewRows, [state, liveStreamActive, prompt, agentStatus, connected, ended, fallbackWaitVisible]);

  // A resized composer, a raised keyboard or a narrower window shrinks the view
  // without a scroll event; a reader at the end stays at the end, at once. So does a
  // conversation that rewraps inside an unchanged view: its width or its type changed
  // (Settings → Chat width, Chat font size, Chat font). One that only grew taller did so under
  // the reader's hand (a folded block opened, a whole output asked for): following the end there
  // would jump past what was just opened. New messages follow in the layout effect above, and a
  // footer that grew (a sent message's bubble) in ChatTimeline.
  useEffect(() => {
    const node = scroller.current;
    if (node === null) return;
    let lane = "";
    const observer = new ResizeObserver((entries) => {
      let follow = false;
      for (const entry of entries) {
        if (entry.target === node) { follow = true; continue; }
        const style = getComputedStyle(entry.target);
        const next = `${entry.contentRect.width}|${style.fontSize}|${style.fontFamily}`;
        if (next !== lane) { lane = next; follow = true; }
      }
      if (follow && stickToBottom.current && !selecting.current) {
        // Put the view at the DOM end before paint. A deferred scroll to the list's measured
        // end could undo that write if some of the transcript is still unmeasured.
        dropPendingListScroll(timeline.current);
        layoutScroll(node, () => { node.scrollTop = node.scrollHeight; });
        followed(node.scrollTop);
      }
      measureEndRef.current();
    });
    observer.observe(node);
    if (node.firstElementChild !== null) observer.observe(node.firstElementChild);
    let raf: number | null = null;
    const content = new MutationObserver(() => {
      if (raf !== null) return;
      raf = requestAnimationFrame(() => {
        raf = null;
        measureEndRef.current();
      });
    });
    content.observe(node, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["style"] });
    return () => { if (raf !== null) cancelAnimationFrame(raf); observer.disconnect(); content.disconnect(); };
  }, [state.source, ChatTimeline, followed]);
  // One of the app's faces arrived (font-display: swap; a unicode-range chunk on the first Korean
  // answer): the conversation rewraps with no width, size or family string changed, so the
  // observer above takes it for one that only grew taller. A reader at the end stays at the end.
  const faces = useFacesArrived();
  useLayoutEffect(() => {
    const node = scroller.current;
    if (node !== null && stickToBottom.current && !selecting.current && strokeHold.current === null) {
      if (timeline.current) void timeline.current.scrollToEnd({ animated: false, layoutScroll: true });
      else layoutScroll(node, () => node.scrollTo({ top: node.scrollHeight, behavior: "instant" }));
    }
  }, [faces]);
  useEffect(() => {
    const node = scroller.current;
    return node === null ? undefined : dismissKeyboardOn(node);
  }, [state.source, ChatTimeline]);

  useEffect(() => {
    if (!visible) return;
    let pointer: { x: number; y: number } | null = null;
    let touchY: number | undefined;
    let stroke: { y: number; up: boolean } | null = null;
    let strokeFrom = 0, layoutFrom = 0; // where the stroke found the view, moved by a layout write's own move under a finger
    let settle: ReturnType<typeof setTimeout> | null = null;
    // every element a finger of the stroke began on: each finger's end goes there
    const touched = new Set<EventTarget>();
    // A stroke that scrolled lets go at its scrollend and leaves the view to onScroll: a write there could
    // cancel a wheel's smooth scroll still under way. A touch that scrolled nothing (a tap) lets go at its
    // last finger's end, and a scroll hold that has seen no scroll for a while lets go too; a view either
    // left at the end gets the end that grew under it.
    const release = (follow = false): void => {
      scrollEndUnheard.current = false;
      if (strokeHold.current === null) return;
      strokeHold.current = null;
      if (settle !== null) { clearTimeout(settle); settle = null; }
      for (const target of touched) { target.removeEventListener("touchend", lifted); target.removeEventListener("touchcancel", lifted); }
      touched.clear();
      const node = scroller.current;
      if (!follow || node === null || !stickToBottom.current || manualLayout.current || selecting.current) return;
      if (strokeFrom - node.scrollTop > READER_ALLOWANCE_PX) return;
      if (node.scrollHeight - node.clientHeight - node.scrollTop > READER_ALLOWANCE_PX) layoutScroll(node, () => { node.scrollTop = node.scrollHeight; });
    };
    // a scroll that stopped without a scrollend (the browser scrolled nothing, another element took the stroke)
    const settleLater = (): void => {
      if (settle !== null) clearTimeout(settle);
      settle = setTimeout(() => { settle = null; if (strokeHold.current === "scroll") release(true); }, NO_SCROLL_MS);
    };
    const holdScroll = (node: HTMLDivElement): void => {
      if (strokeHold.current === null) strokeFrom = node.scrollTop;
      strokeHold.current = "scroll";
      settleLater();
    };
    // The clock runs on while a slow page draws nothing, so time alone does not end an upward input: it ends in the
    // first frame after SCROLL_INPUT_MS. A frame hears its scrolls first, and one that went up starts this again.
    let upwardTimer: ReturnType<typeof setTimeout> | null = null;
    let upwardFrame: number | null = null;
    let wentUp = false; // the input under way has scrolled the view up
    let byScrollbar = false; // the input under way is the scrollbar's, which can turn with no input to say so
    const closeUpward = (): void => {
      if (upwardTimer !== null) clearTimeout(upwardTimer);
      if (upwardFrame !== null) cancelAnimationFrame(upwardFrame);
      upwardTimer = null; upwardFrame = null; wentUp = false;
      upwardScroll.current = false;
    };
    const openUpward = (scrollbar = false): void => {
      closeUpward();
      byScrollbar = scrollbar;
      upwardScroll.current = true;
      upwardTimer = setTimeout(() => {
        upwardTimer = null;
        upwardFrame = requestAnimationFrame(closeUpward);
      }, SCROLL_INPUT_MS);
    };
    /** Lets go of a scrollbar press whose end this page did not see, and of the scroll it could still make. */
    const letGo = (): void => {
      if (scrollbarPress.current !== null || scrollbarInputAt.current !== -Infinity) closeUpward();
      scrollbarPress.current = null; scrollbarInputAt.current = -Infinity;
    };
    // Upward wheel and touch gestures cancel queued following before the scroll event (#2594).
    // Paging keys record their direction; the scroll event confirms they moved the transcript.
    const mark = (event: Event): void => {
      const node = scroller.current;
      // every automatic move (the chat's own and the list's) ends here: the chat takes in where it left the view
      if (event.type === LAYOUT_SCROLL_START || event.type === LAYOUT_SCROLL_END) {
        if (node === null || event.target !== node) return;
        if (event.type === LAYOUT_SCROLL_START) { layoutFrom = node.scrollTop; return; }
        tookPlace(node);
        if (strokeHold.current === "touch") strokeFrom += node.scrollTop - layoutFrom;
        return;
      }
      // a scroll that never ended (it moved nothing) lets go at the next input
      if (strokeHold.current === "scroll" && (event.type === "keydown" || event.type === "touchstart" || (event instanceof PointerEvent && event.type === "pointerdown" && event.pointerType !== "touch"))) release();
      if (event instanceof KeyboardEvent) {
        if (!active || event.isComposing || event.keyCode === 229) return;
        if (event.target instanceof Element) {
          if (event.target.closest("input, textarea, select, [contenteditable]")) return;
          // Space activates the focused control, including a retry of the pending restore.
          if (event.key === " " && event.target.closest("button, summary, [role='button'], [role='tab']")) return;
        }
        if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home" || (event.key === " " && event.shiftKey)) { markScrollInput(-1); openUpward(); }
        else if (event.key === "ArrowDown" || event.key === "PageDown" || event.key === "End" || event.key === " ") markScrollInput(1);
        return;
      }
      if (event instanceof PointerEvent && (event.type === "pointerup" || event.type === "pointercancel")) {
        const press = scrollbarPress.current;
        if (event.type === "pointercancel") letGo();
        const dragged = press !== null && event.type === "pointerup" && event.clientY !== press.y;
        // a thumb that went up and is back at the end has no move up to come, wherever the pointer is let go
        const back = press?.movedUp && node !== null && node.scrollHeight - node.clientHeight - node.scrollTop <= READER_ALLOWANCE_PX;
        if (dragged && event.clientY < press.y && !back) openUpward(true);
        if (node !== null && node.scrollTop < lastScrollTop.current) {
          scrollUpInputAt.current = Math.max(scrollUpInputAt.current, dragged ? performance.now() : pointerDragAt.current);
          if (dragged) onScrollRef.current(); // read it now: the list may deliver this scroll a frame late, after layout has followed the end
        } else if (node !== null && dragged && press.movedUp && node.scrollHeight - node.clientHeight - node.scrollTop > READER_ALLOWANCE_PX) {
          navigated();
          if (stickToBottom.current) {
            pagingAway.current = true;
            dropPendingListScroll(timeline.current);
            onScrollRef.current();
          }
        }
        pointer = null; pointerDragAt.current = -Infinity; scrollbarPress.current = null; return;
      }
      // a press released where this page saw no pointerup has no button down by the next pointer
      // event, and a new press is a new gesture
      if (event instanceof PointerEvent && (event.type === "pointerdown" || (event.buttons === 0 && scrollbarPress.current !== null))) letGo();
      if (node === null || !(event.target instanceof Node) || !node.contains(event.target)) return;
      if (event instanceof WheelEvent && event.deltaY !== 0) {
        scrollGesture(event.deltaY < 0 ? -1 : 1);
        if (event.deltaY < 0) openUpward();
        if (event.deltaY < 0 && node.scrollTop > 0 && "onscrollend" in node) holdScroll(node);
      }
      if (event instanceof PointerEvent) {
        if (event.type === "pointerdown") {
          pointer = { x: event.clientX, y: event.clientY };
          pointerDragAt.current = -Infinity;
          // Track and arrow presses can scroll in either direction, even after pointerup.
          if (event.button === 0 && event.target === node && event.clientX >= node.getBoundingClientRect().left + node.clientWidth) {
            restoring.current = null;
            scrollbarInputAt.current = performance.now();
            scrollbarPress.current = { y: event.clientY, movedUp: false };
            openUpward(true);
          }
        }
        else if (pointer !== null && event.buttons !== 0 && (event.clientX !== pointer.x || event.clientY !== pointer.y)) pointerDragAt.current = performance.now();
      }
      if ((event.type === "touchstart" || event.type === "touchmove") && event instanceof TouchEvent) {
        const y = event.touches[0]?.clientY;
        const up = event.type === "touchmove" && y !== undefined && touchY !== undefined && y > touchY;
        if (event.type === "touchmove" && y !== undefined && touchY !== undefined && y !== touchY) scrollGesture(up ? -1 : 1);
        touchY = y;
        if (event.type === "touchstart" && y !== undefined) {
          // a second finger joins the stroke the first began
          if (strokeHold.current !== "touch" || stroke === null) { strokeHold.current = "touch"; stroke = { y, up: false }; strokeFrom = node.scrollTop; }
          // each finger ends a list scroll to the end under way, not a move still waiting: a follow that
          // waited for the list's commit can start after the first finger landed
          timeline.current?.endScrollToEnd();
          // a touch's end goes to the element it began on, even one a render has taken out of the page
          touched.add(event.target);
          event.target.addEventListener("touchend", lifted, { passive: true });
          event.target.addEventListener("touchcancel", lifted, { passive: true });
        }
        // past the browser's touch slop a stroke moving the view up scrolls it (a tap's jitter does not)
        else if (stroke !== null && y !== undefined && y - stroke.y >= TOUCH_SLOP_PX) {
          stroke.up = true;
          if (up) openUpward();
        }
      }
    };
    const lifted = (event: Event): void => {
      // the stroke lasts until its last finger is up
      if (!(event instanceof TouchEvent) || event.touches.length > 0) return;
      for (const target of touched) { target.removeEventListener("touchend", lifted); target.removeEventListener("touchcancel", lifted); }
      touched.clear();
      const node = scroller.current;
      if (strokeHold.current !== "touch" || node === null) return;
      if (stroke?.up && node.scrollTop > 0 && "onscrollend" in node) holdScroll(node);
      else {
        if (!stroke?.up) scrollUpInputAt.current = -Infinity;
        release(true);
      }
      stroke = null;
    };
    // The list hands a scroll to the chat in a frame callback, after its scrollend: a scroll that ended where the chat
    // has not heard it yet keeps the stroke held until the chat has judged that last move (ChatView's onScroll lets it
    // go; with no scroll heard at all, the no-scroll settle does).
    const ended = (event: Event): void => {
      const node = scroller.current;
      if (node === null || event.target !== node) return;
      // a layout write's scroll ends here too, while the reader's is still to come
      if (wentUp && node.scrollTop === lastScrollTop.current) closeUpward();
      if (strokeHold.current !== "scroll") return;
      if (node.scrollTop === lastScrollTop.current) release();
      else scrollEndUnheard.current = true;
    };
    const moved = (event: Event): void => {
      const node = scroller.current;
      if (node === null || event.target !== node) return;
      // the height that made this scroll, if it shrank: the list measures the rows it mounts for the new place
      // before it reports the scroll (3.9), and that later shrink did not move the view
      scrollEventHeight.current = node.scrollHeight;
      if (strokeHold.current === "scroll") settleLater();
      // a scrollbar press opens the window before its direction is known, and a thumb can turn: a move down ends it
      if (byScrollbar && node.scrollTop > lastScrollTop.current) closeUpward();
      // a view kept inside a transcript that got shorter went up too, but only to its end
      if (upwardScroll.current && node.scrollTop < lastScrollTop.current
        && node.scrollHeight - node.clientHeight - node.scrollTop > READER_ALLOWANCE_PX) { openUpward(byScrollbar); wentUp = true; }
    };
    const options = { capture: true, passive: true } as const;
    const types = ["wheel", "touchstart", "touchmove", "pointerdown", "pointermove", "pointerup", "pointercancel", "keydown", LAYOUT_SCROLL_START, LAYOUT_SCROLL_END] as const;
    for (const type of types) document.addEventListener(type, mark, options);
    document.addEventListener("scrollend", ended, options);
    document.addEventListener("scroll", moved, options);
    // a finger that began outside the chat can be the stroke's last one up
    document.addEventListener("touchend", lifted, options);
    document.addEventListener("touchcancel", lifted, options);
    const hidden = (): void => { if (document.visibilityState === "hidden") letGo(); };
    window.addEventListener("blur", letGo);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      for (const type of types) document.removeEventListener(type, mark, options);
      document.removeEventListener("scrollend", ended, options);
      document.removeEventListener("scroll", moved, options);
      document.removeEventListener("touchend", lifted, options);
      document.removeEventListener("touchcancel", lifted, options);
      if (settle !== null) clearTimeout(settle);
      for (const target of touched) { target.removeEventListener("touchend", lifted); target.removeEventListener("touchcancel", lifted); }
      strokeHold.current = null;
      scrollEndUnheard.current = false;
      closeUpward();
      window.removeEventListener("blur", letGo);
      document.removeEventListener("visibilitychange", hidden);
      letGo();
    };
  }, [active, visible, markScrollInput, scrollGesture, tookPlace]);
  return followNewRows;
}

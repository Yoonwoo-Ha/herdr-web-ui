import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type TouchEvent } from "react";

const HOLD_MS = 450;
const SLOP = 8;
/** how long after a held press opened the menu the click its lift may still send is the press's, not the row's */
const LIFT_CLICK_MS = 600;

// A nested link owns its native context menu, modified clicks and held touches.
const nativeTarget = (target: EventTarget) => (target as Element).closest("input, a[href]") !== null;

export type OpenPressMenu = (anchor: HTMLElement, point: { x: number; y: number } | undefined) => void;

/**
 * A row's menu that has no button of its own: a right click or Ctrl+click, a held touch, or the Menu key or
 * Shift+F10 on it opens it. A held press keeps the click its lift sends, so the row's own press (fold, open) does
 * not run as well. Spread the answer on the row's element.
 */
export function usePressMenu(open: OpenPressMenu) {
  const held = useRef<{ timer: number; x: number; y: number; fired: boolean; until: number } | null>(null);
  // a Mac's Ctrl+click opens the menu with a contextmenu, and some browsers then send its click as well; elsewhere
  // Ctrl+click sends only the click, which opens it
  const ctrlMenuAt = useRef(-Infinity);
  const cancel = (): void => {
    if (held.current) window.clearTimeout(held.current.timer);
    held.current = null;
  };
  useEffect(() => () => { if (held.current) window.clearTimeout(held.current.timer); }, []);
  const lift = (): void => {
    const pressed = held.current;
    if (pressed?.fired) pressed.until = performance.now() + LIFT_CLICK_MS;
    else cancel();
  };
  return {
    onContextMenu(event: MouseEvent<HTMLElement>) {
      if (nativeTarget(event.target)) return;
      event.preventDefault();
      const pressed = held.current;
      // Android sends its own contextmenu for a held touch, before or after the timer: one of them opens the menu, once
      if (pressed?.fired) return;
      if (pressed) {
        window.clearTimeout(pressed.timer);
        pressed.fired = true;
        pressed.until = Infinity;
      }
      if (event.ctrlKey && event.button === 0) ctrlMenuAt.current = performance.now();
      open(event.currentTarget, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined);
    },
    // the right button would move the focus out of a field the row holds (its rename) and close the menu it opens
    onMouseDown(event: MouseEvent<HTMLElement>) {
      if ((event.button === 2 || (event.button === 0 && event.ctrlKey)) && !nativeTarget(event.target)) event.preventDefault();
    },
    onPointerDown(event: PointerEvent<HTMLElement>) {
      cancel();
      if (event.pointerType === "mouse" || nativeTarget(event.target)) return;
      const anchor = event.currentTarget;
      const pressed = { x: event.clientX, y: event.clientY, fired: false, until: Infinity, timer: 0 };
      held.current = pressed;
      pressed.timer = window.setTimeout(() => {
        if (held.current !== pressed || !anchor.isConnected) return;
        pressed.fired = true;
        open(anchor, { x: pressed.x, y: pressed.y });
      }, HOLD_MS);
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const pressed = held.current;
      if (pressed && !pressed.fired && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > SLOP) cancel();
    },
    onPointerUp: lift,
    onPointerCancel: lift,
    // the lift of a held press sends no mouse events or click: the focus they move would close the menu it opened
    onTouchEnd(event: TouchEvent<HTMLElement>) { if (!nativeTarget(event.target) && held.current?.fired) event.preventDefault(); },
    onClickCapture(event: MouseEvent<HTMLElement>) {
      if (nativeTarget(event.target)) return;
      if (event.ctrlKey && event.button === 0) {
        event.preventDefault();
        event.stopPropagation();
        if (performance.now() - ctrlMenuAt.current > LIFT_CLICK_MS) open(event.currentTarget, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined);
        ctrlMenuAt.current = -Infinity;
        return;
      }
      const pressed = held.current;
      if (!pressed?.fired) return;
      held.current = null;
      if (performance.now() > pressed.until) return;
      event.preventDefault();
      event.stopPropagation();
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>) {
      if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
      if (nativeTarget(event.target)) return;
      event.preventDefault();
      if (event.repeat) return;
      const box = event.currentTarget.getBoundingClientRect();
      open(event.currentTarget, { x: box.left, y: box.bottom });
    },
  };
}

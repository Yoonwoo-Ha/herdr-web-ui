/*
 * Picking a key up in the key bar editor. A mouse or pen lifts it once the pointer has moved a few
 * pixels with the button down; a finger lifts it by holding still (HOLD_MS), so a swipe still scrolls
 * the palette and the bar's row. A key of a row that runs past its end (`swipes`) is a finger's key
 * under a mouse too: a sideways drag scrolls the row, and a hold or a pull out of the row lifts the
 * key. A finger is followed through touch events, as lib/touchReorder.ts
 * does: once a key is up its moves are cancelled so nothing scrolls under it, which a pointer event
 * cannot do after the touch began.
 *
 * The lifted key is drawn as a copy that follows the pointer; the key itself stays in the document
 * the whole time, because a touch whose target leaves the document stops reaching the page.
 */
import { HOLD_MS } from "./touchReorder.ts";

export interface LiftableKey {
  id: string;
  element: HTMLElement;
  /** the row the key sits in, which a sideways mouse drag over the key scrolls while it runs past its end */
  swipes?: HTMLElement;
}

export interface KeyDragHandlers {
  keyAt: (target: Element) => LiftableKey | null;
  onLift: (key: LiftableKey, x: number, y: number) => void;
  /** every frame while a key is up, so the bar can scroll under a pointer held at its edge */
  onMove: (key: LiftableKey, x: number, y: number) => void;
  onDrop: (key: LiftableKey, x: number, y: number) => void;
  onCancel: () => void;
}

const MOUSE_SLOP_PX = 4;
/** under the 8 px at which a sheet takes a downward drag as its own (lib/sheets.ts): a hold ends before the sheet moves */
const HOLD_STILL_PX = 6;
const LIFT_HAPTIC_MS = 8;

/** the pointer that pressed: a mouse or pen by its pointer id, a finger by its touch identifier */
type Contact = { pointer: number } | { touch: number };

export function watchKeyDrag(root: HTMLElement, handlers: KeyDragHandlers): () => void {
  // `swipe`: the row a mouse pressed on, and where it was scrolled to then; `swiping` once the drag has gone sideways
  let press: { key: LiftableKey; contact: Contact; x: number; y: number; timer: number; swipe?: { row: HTMLElement; left: number; swiping: boolean } } | null = null;
  let lift: { key: LiftableKey; contact: Contact; ghost: HTMLElement; x: number; y: number; grabX: number; grabY: number; frame: number } | null = null;
  // the pointer or finger whose lift was put back (Escape, a second finger) is still down: its release is no tap either
  let spent: Contact | null = null;
  let swallowClick = false;

  const byPointer = (contact: Contact | null | undefined, id: number): boolean => contact != null && "pointer" in contact && contact.pointer === id;
  const ownTouch = (contact: Contact | null | undefined, touches: TouchList): Touch | undefined =>
    contact != null && "touch" in contact ? Array.from(touches).find((touch) => touch.identifier === contact.touch) : undefined;

  const clearPress = (): void => {
    if (press !== null) window.clearTimeout(press.timer);
    press = null;
  };

  const frame = (): void => {
    if (lift === null) return;
    // `translate`, not `transform`: the copy's CSS `scale` would scale a transform's offset with it
    lift.ghost.style.translate = `${lift.x - lift.grabX}px ${lift.y - lift.grabY}px`;
    handlers.onMove(lift.key, lift.x, lift.y);
    lift.frame = window.requestAnimationFrame(frame);
  };

  const pickUp = (): void => {
    if (press === null) return;
    const { key, contact, x, y } = press;
    clearPress();
    if (!key.element.isConnected) return;
    const box = key.element.getBoundingClientRect();
    const ghost = key.element.cloneNode(true) as HTMLElement;
    ghost.removeAttribute("id");
    ghost.className = "key key-bar-editor-ghost";
    ghost.setAttribute("aria-hidden", "true");
    ghost.style.width = `${box.width}px`;
    ghost.style.height = `${box.height}px`;
    ghost.style.borderRadius = window.getComputedStyle(key.element).borderRadius;
    document.body.appendChild(ghost);
    document.getSelection?.()?.removeAllRanges();
    lift = { key, contact, ghost, x, y, grabX: x - box.left, grabY: y - box.top, frame: 0 };
    handlers.onLift(key, x, y);
    frame();
  };

  const putDown = (): LiftableKey | null => {
    if (lift === null) return null;
    window.cancelAnimationFrame(lift.frame);
    lift.ghost.remove();
    const { key } = lift;
    lift = null;
    return key;
  };

  const drop = (x: number, y: number): void => {
    const key = putDown();
    if (key !== null) handlers.onDrop(key, x, y);
  };

  const cancel = (): void => {
    clearPress();
    if (lift !== null) spent = lift.contact;
    if (putDown() !== null) handlers.onCancel();
  };

  // the click a release makes on whatever is under it is not a tap
  const swallowNextClick = (): void => {
    swallowClick = true;
    window.setTimeout(() => { swallowClick = false; }, 0);
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === "touch" || !event.isPrimary || event.button !== 0 || lift !== null) return;
    spent = null;
    const key = event.target instanceof Element ? handlers.keyAt(event.target) : null;
    clearPress();
    if (key === null) return;
    const row = key.swipes !== undefined && key.swipes.scrollWidth > key.swipes.clientWidth ? key.swipes : null;
    press = { key, contact: { pointer: event.pointerId }, x: event.clientX, y: event.clientY, timer: row === null ? 0 : window.setTimeout(pickUp, HOLD_MS),
      ...(row === null ? {} : { swipe: { row, left: row.scrollLeft, swiping: false } }) };
  };
  const onPointerMove = (event: PointerEvent): void => {
    // with another button still down, the primary button's release comes as a move without it: the press ends there,
    // and a key that was up is dropped there, not where that other button is let go
    if ((event.buttons & 1) === 0) {
      if (byPointer(press?.contact, event.pointerId)) clearPress();
      if (byPointer(lift?.contact, event.pointerId)) {
        swallowNextClick();
        drop(event.clientX, event.clientY);
      }
      return;
    }
    if (byPointer(press?.contact, event.pointerId)) {
      const dx = event.clientX - press!.x;
      const dy = event.clientY - press!.y;
      const swipe = press!.swipe;
      if (swipe?.swiping) swipe.row.scrollLeft = swipe.left - dx;
      else if (Math.hypot(dx, dy) > MOUSE_SLOP_PX) {
        if (swipe === undefined || Math.abs(dy) > Math.abs(dx)) pickUp();
        else {
          window.clearTimeout(press!.timer);
          swipe.swiping = true;
          swipe.row.scrollLeft = swipe.left - dx;
        }
      }
    }
    if (lift === null || !byPointer(lift.contact, event.pointerId)) return;
    event.preventDefault();
    lift.x = event.clientX;
    lift.y = event.clientY;
  };
  const onPointerUp = (event: PointerEvent): void => {
    if (byPointer(press?.contact, event.pointerId)) {
      // the release of a drag that scrolled the row picks no key
      if (press!.swipe?.swiping) swallowNextClick();
      clearPress();
    }
    if (byPointer(spent, event.pointerId)) {
      spent = null;
      swallowNextClick();
    }
    if (lift === null || !byPointer(lift.contact, event.pointerId)) return;
    swallowNextClick();
    drop(event.clientX, event.clientY);
  };
  const onPointerCancel = (event: PointerEvent): void => {
    if (byPointer(press?.contact, event.pointerId)) clearPress();
    if (byPointer(lift?.contact, event.pointerId)) cancel();
  };

  const onTouchStart = (event: TouchEvent): void => {
    const touch = event.touches[0];
    // a second finger, or a finger while a mouse carries a key, puts the key back
    if (lift !== null || event.touches.length !== 1 || !touch) {
      cancel();
      return;
    }
    clearPress();
    spent = null;
    const key = event.target instanceof Element ? handlers.keyAt(event.target) : null;
    if (key === null) return;
    press = { key, contact: { touch: touch.identifier }, x: touch.clientX, y: touch.clientY, timer: window.setTimeout(() => {
      if (press === null) return;
      navigator.vibrate?.(LIFT_HAPTIC_MS);
      pickUp();
    }, HOLD_MS) };
  };
  const onTouchMove = (event: TouchEvent): void => {
    const pressed = ownTouch(press?.contact, event.touches);
    if (pressed !== undefined && Math.hypot(pressed.clientX - press!.x, pressed.clientY - press!.y) >= HOLD_STILL_PX) clearPress();
    const carrying = ownTouch(lift?.contact, event.touches);
    if (lift === null || carrying === undefined) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    lift.x = carrying.clientX;
    lift.y = carrying.clientY;
  };
  const onTouchEnd = (event: TouchEvent): void => {
    if (ownTouch(press?.contact, event.changedTouches) !== undefined) clearPress();
    const putBack = ownTouch(spent, event.changedTouches) !== undefined;
    if (putBack) spent = null;
    const carrying = lift !== null && ownTouch(lift.contact, event.changedTouches) !== undefined;
    if (!putBack && !carrying) return;
    // the click a finger that lifted a key would make is not a tap on the key under it
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
    if (carrying) drop(lift!.x, lift!.y);
  };
  const onTouchCancel = (event: TouchEvent): void => {
    if (ownTouch(press?.contact, event.changedTouches) !== undefined) clearPress();
    if (ownTouch(lift?.contact, event.changedTouches) !== undefined) cancel();
  };

  const onClick = (event: MouseEvent): void => {
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // a long press opens no menu while it lifts a key
  const onContextMenu = (event: Event): void => {
    if (press !== null || lift !== null) event.preventDefault();
  };
  // While a key is up the keyboard edits nothing: Escape puts the key back (and does not also close
  // the editor), and every other key waits for the drop.
  const onKeyDown = (event: KeyboardEvent): void => {
    if (lift === null) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === "Escape" && !event.isComposing) cancel();
  };

  root.addEventListener("pointerdown", onPointerDown, true);
  window.addEventListener("pointermove", onPointerMove, true);
  window.addEventListener("pointerup", onPointerUp, true);
  window.addEventListener("pointercancel", onPointerCancel, true);
  root.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
  window.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
  window.addEventListener("touchend", onTouchEnd, { capture: true, passive: false });
  window.addEventListener("touchcancel", onTouchCancel, { capture: true, passive: true });
  window.addEventListener("click", onClick, true);
  root.addEventListener("contextmenu", onContextMenu, true);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("blur", cancel);
  return () => {
    cancel();
    root.removeEventListener("pointerdown", onPointerDown, true);
    window.removeEventListener("pointermove", onPointerMove, true);
    window.removeEventListener("pointerup", onPointerUp, true);
    window.removeEventListener("pointercancel", onPointerCancel, true);
    root.removeEventListener("touchstart", onTouchStart, { capture: true });
    window.removeEventListener("touchmove", onTouchMove, { capture: true });
    window.removeEventListener("touchend", onTouchEnd, { capture: true });
    window.removeEventListener("touchcancel", onTouchCancel, { capture: true });
    window.removeEventListener("click", onClick, true);
    root.removeEventListener("contextmenu", onContextMenu, true);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("blur", cancel);
  };
}

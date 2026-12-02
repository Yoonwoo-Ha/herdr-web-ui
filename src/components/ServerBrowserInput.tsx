import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type RefObject } from "react";

import { MAX_INSERT_BYTES, type BrowserInput } from "../../shared/browser-input.ts";
import { useT } from "../lib/i18n.ts";

const BUTTONS = ["left", "middle", "right"] as const;
/** a second press this soon and this near the one before is a double click */
const CLICK_MS = 500;
const CLICK_PX = 4;
const LINE_PX = 16;
/**
 * Moves and the wheel go at most this often: each is a message, which through the relay wakes its Durable Object
 * several times (server/browser-host/live.ts), and a pointer reports far more often than a picture comes back. Moves go
 * only while a button is down (a drag): a click carries its own place, and hover alone changes nothing worth the cost.
 */
const POINTER_MS = 100;
/** a finger that moves this far scrolls the page rather than tapping it */
const SWIPE_PX = 8;

const modifiers = (event: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
  (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);

/**
 * A person's input on the picture of an agent's tab they hold (ServerBrowserLive.tsx), as the few inputs the PC's server
 * makes in the tab (shared/browser-input.ts): presses, moves and the wheel at their place on the picture, keys, and text
 * composed here, by this device's own input method, which knows the language (Korean, Japanese, Chinese). A copy asks
 * the tab for its selection; a paste sends this device's text.
 */
export function ServerBrowserInput({ picture, onInput }: { picture: RefObject<HTMLImageElement | null>; onInput: (input: BrowserInput) => void }) {
  const t = useT();
  const layer = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const press = useRef<{ at: number; x: number; y: number; clicks: number; button: (typeof BUTTONS)[number] } | null>(null);
  const move = useRef<{ x: number; y: number; modifiers: number } | null>(null);
  const turn = useRef<{ x: number; y: number; dx: number; dy: number; modifiers: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** a button is down on the tab: its release is owed, wherever the pointer goes */
  const down = useRef(false);
  const finger = useRef<{ x: number; y: number; startX: number; startY: number; swiping: boolean } | null>(null);
  const send = useRef(onInput);
  send.current = onInput;

  // where on the picture a point is, as fractions of it: drawn whole (object-fit: contain), centred across, from the top.
  // Outside it, none; or, for a release owed, its nearest edge. `scale`: the page's pixels per pixel of this screen
  const geometry = () => {
    const image = picture.current;
    if (!image || image.naturalWidth === 0) return null;
    const box = image.getBoundingClientRect();
    const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
    return { box, scale, width: image.naturalWidth * scale, height: image.naturalHeight * scale };
  };
  const at = (clientX: number, clientY: number, edge = false): { x: number; y: number } | null => {
    const drawn = geometry();
    if (!drawn) return null;
    const x = (clientX - drawn.box.left - (drawn.box.width - drawn.width) / 2) / drawn.width, y = (clientY - drawn.box.top) / drawn.height;
    if (edge) return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
  };

  useEffect(() => {
    field.current?.focus({ preventScroll: true });
    const surface = layer.current, keys = field.current;
    if (!surface || !keys) return;
    // passive React wheel listeners cannot keep the panel from scrolling
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const point = at(event.clientX, event.clientY);
      if (!point) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? LINE_PX : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? surface.clientHeight : 1;
      const before = turn.current;
      turn.current = { ...point, dx: (before?.dx ?? 0) + event.deltaX * unit, dy: (before?.dy ?? 0) + event.deltaY * unit, modifiers: modifiers(event) };
      soon();
    };
    // a phone's keyboard says nothing in its key events (229): its deletion comes only as this
    const erase = (event: InputEvent) => {
      if (event.inputType !== "deleteContentBackward" || keys.value !== "") return;
      event.preventDefault();
      for (const type of ["down", "up"] as const) send.current({ kind: "key", type, key: "Backspace", code: "Backspace", text: "", modifiers: 0 });
    };
    surface.addEventListener("wheel", wheel, { passive: false });
    keys.addEventListener("beforeinput", erase);
    return () => {
      surface.removeEventListener("wheel", wheel);
      keys.removeEventListener("beforeinput", erase);
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  // what moved and turned since the last time goes now, then nothing for POINTER_MS
  const flush = () => {
    const point = move.current, wheel = turn.current;
    move.current = turn.current = null;
    if (point) send.current({ kind: "mouse", type: "moved", x: point.x, y: point.y, button: down.current ? press.current?.button ?? "left" : "none", clicks: 0, modifiers: point.modifiers });
    if (wheel) send.current({ kind: "wheel", x: wheel.x, y: wheel.y, dx: Math.max(-10_000, Math.min(10_000, wheel.dx)), dy: Math.max(-10_000, Math.min(10_000, wheel.dy)), modifiers: wheel.modifiers });
  };
  function soon(): void {
    timer.current ??= setTimeout(() => {
      timer.current = null;
      flush();
    }, POINTER_MS);
  }

  const pressed = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    field.current?.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    // a finger taps only once it lifts without moving: one that moves scrolls the page, as a phone's finger does
    if (event.pointerType === "touch") {
      finger.current = { x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, swiping: false };
      return;
    }
    press.current = pressAt(event);
  };
  const pressAt = (event: PointerEvent<HTMLDivElement>): typeof press.current => {
    const point = at(event.clientX, event.clientY);
    if (!point) return press.current;
    const button = BUTTONS[event.button] ?? "left";
    const before = press.current;
    const again = before !== null && before.button === button && event.timeStamp - before.at < CLICK_MS && Math.hypot(event.clientX - before.x, event.clientY - before.y) < CLICK_PX;
    const next = { at: event.timeStamp, x: event.clientX, y: event.clientY, clicks: again ? Math.min(3, before.clicks + 1) : 1, button };
    // a move over the page still waiting goes first, as the move it was, never after the press as a drag
    flush();
    down.current = true;
    onInput({ kind: "mouse", type: "pressed", ...point, button, clicks: next.clicks, modifiers: modifiers(event) });
    return next;
  };
  const released = (event: PointerEvent<HTMLDivElement>) => {
    const touch = finger.current;
    finger.current = null;
    if (touch !== null && !touch.swiping && event.type === "pointerup") press.current = pressAt(event);
    flush();
    const held = press.current;
    if (!down.current || held === null) return;
    down.current = false;
    onInput({ kind: "mouse", type: "released", ...at(event.clientX, event.clientY, true)!, button: held.button, clicks: held.clicks, modifiers: modifiers(event) });
  };
  const moved = (event: PointerEvent<HTMLDivElement>) => {
    const touch = finger.current;
    if (touch !== null) {
      touch.swiping ||= Math.hypot(event.clientX - touch.startX, event.clientY - touch.startY) > SWIPE_PX;
      const point = at(event.clientX, event.clientY, true), drawn = geometry();
      if (touch.swiping && point && drawn) {
        const before = turn.current;
        // the page goes the way the finger drags it: a finger moving up scrolls down
        turn.current = { ...point, dx: (before?.dx ?? 0) + (touch.x - event.clientX) / drawn.scale, dy: (before?.dy ?? 0) + (touch.y - event.clientY) / drawn.scale, modifiers: 0 };
        soon();
      }
      touch.x = event.clientX;
      touch.y = event.clientY;
      return;
    }
    // a mouse over the page with no button down moves there too (a hover menu opens), only while over the picture
    const point = at(event.clientX, event.clientY, down.current);
    if (!point) {
      // off the picture: a hover move still waiting there is not sent after the mouse left
      move.current = null;
      return;
    }
    move.current = { ...point, modifiers: modifiers(event) };
    soon();
  };

  const key = (type: "down" | "up") => (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const shortcut = (event.ctrlKey || event.metaKey) && !event.altKey;
    const letter = event.key.toLowerCase();
    // this device's paste event brings its own text; a copy asks the tab for its selection
    if (shortcut && letter === "v") return;
    event.preventDefault();
    if (shortcut && letter === "c") {
      if (type === "down") onInput({ kind: "copy" });
      return;
    }
    if (event.key === "" || event.key.length > 64 || event.code.length > 64) return;
    onInput({ kind: "key", type, key: event.key, code: event.code, text: type === "down" && event.key.length === 1 && !shortcut ? event.key : "", modifiers: modifiers(event) });
  };
  const typed = () => {
    const keys = field.current;
    if (!keys || keys.value === "") return;
    onInput({ kind: "insert", text: keys.value });
    keys.value = "";
  };

  return (
    <div ref={layer} className="browser-panel-input" onPointerDown={pressed} onPointerUp={released} onPointerCancel={released} onPointerMove={moved} onContextMenu={(event) => event.preventDefault()}>
      <textarea ref={field} className="browser-panel-keys" aria-label={t("You have control · the agent waits")} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
        onKeyDown={key("down")} onKeyUp={key("up")}
        onCompositionUpdate={(event) => onInput({ kind: "compose", text: event.data, start: event.data.length, end: event.data.length })}
        onCompositionEnd={(event) => {
          event.currentTarget.value = "";
          onInput(event.data === "" ? { kind: "compose", text: "", start: 0, end: 0 } : { kind: "insert", text: event.data });
        }}
        onInput={(event) => { if (!(event.nativeEvent as InputEvent).isComposing) typed(); }}
        onPaste={(event) => {
          event.preventDefault();
          const text = event.clipboardData.getData("text/plain");
          if (text !== "" && new TextEncoder().encode(text).length <= MAX_INSERT_BYTES) onInput({ kind: "insert", text });
        }} />
    </div>
  );
}

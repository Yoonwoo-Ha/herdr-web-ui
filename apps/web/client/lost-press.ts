import { beganAt } from "./card.tsx";

/**
 * In Safari on a Mac the first press of the mouse while a syllable is open (Korean, Japanese, Chinese) only ends that
 * syllable: the page hears of its end and of the button that is let go, and of no press. Here it is one for what it was on.
 */
const CONTROL = "a, button, summary, label, input, [role=button], [role=tab], [role=menuitem], [role=option]";
const elementOf = (node: EventTarget | null): Element | null => node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
const controlOf = (node: EventTarget | null): Element | null => elementOf(node)?.closest(CONTROL) ?? null;

let isPressed = false, at: { x: number; y: number } | null = null;
let down: { time: number; at: { x: number; y: number }; target: Element | null } | null = null;

window.addEventListener("mousemove", ({ clientX: x, clientY: y, buttons }) => {
  if (buttons === 0) { at = { x, y }; isPressed = false; down = null; }
}, true);
window.addEventListener("compositionend", ({ timeStamp }) => {
  // where it began is where the pointer was seen last: without that nobody knows what was pressed
  down = isPressed || !at ? null : { time: timeStamp, at, target: document.elementFromPoint(at.x, at.y) };
}, true);
window.addEventListener("mousedown", () => { isPressed = true; down = null; }, true);
for (const over of ["keydown", "compositionstart"] as const) window.addEventListener(over, () => { down = null; }, true);
// an unclosed press or another window leaves nothing held
for (const over of ["dragstart", "pointercancel"] as const) window.addEventListener(over, () => { isPressed = false; down = null; }, true);
window.addEventListener("blur", () => { isPressed = false; down = null; });
window.addEventListener("mouseup", (event) => {
  const from = down, pressed = isPressed;
  down = null;
  isPressed = false;
  if (pressed || event.button !== 0 || !from || event.timeStamp - from.time >= 3_000 || !(event.target instanceof Node) || !event.target.isConnected) return;
  const start = controlOf(from.target), end = controlOf(event.target);
  // a drag off what was pressed, or onto another control, is no click
  if (start || end ? start !== end : from.target !== elementOf(event.target) || Math.hypot(event.clientX - from.at.x, event.clientY - from.at.y) > 8) return;
  beganAt(from.time, from.at);
  const { bubbles, cancelable, composed, view, screenX, screenY, clientX, clientY, ctrlKey, altKey, shiftKey, metaKey, button, buttons } = event;
  event.target.dispatchEvent(new MouseEvent("click", { bubbles, cancelable, composed, view, detail: event.detail || 1, screenX, screenY, clientX, clientY, ctrlKey, altKey, shiftKey, metaKey, button, buttons }));
}, true);

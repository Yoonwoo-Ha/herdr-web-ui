import { type HELD_KEYS, keysOf } from "../../../../packages/protocol/browser-control.ts";

/** Input as the DevTools Protocol takes it, its points in the page's CSS pixels. */
export type InputCall = readonly [method: `Input.${string}`, params: Record<string, unknown>];

const KEYS: Record<string, { code: string; keyCode: number; text?: string }> = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" }, Tab: { code: "Tab", keyCode: 9 }, Space: { code: "Space", keyCode: 32, text: " " },
  Backspace: { code: "Backspace", keyCode: 8 }, Delete: { code: "Delete", keyCode: 46 }, Escape: { code: "Escape", keyCode: 27 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 }, ArrowUp: { code: "ArrowUp", keyCode: 38 }, ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 }, Home: { code: "Home", keyCode: 36 }, End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 }, PageDown: { code: "PageDown", keyCode: 34 },
};

const mouse = (type: string, x: number, y: number, more: Record<string, unknown> = {}): InputCall => ["Input.dispatchMouseEvent", { type, x, y, ...more }];
/** The mouse goes to a point, and is pressed and let go there. */
export const hovered = (x: number, y: number): InputCall => mouse("mouseMoved", x, y);
export const clicked = (x: number, y: number): InputCall[] =>
  [hovered(x, y), ...["mousePressed", "mouseReleased"].map((type) => mouse(type, x, y, { button: "left", clickCount: 1 }))];
export const wheeled = (x: number, y: number, deltaX: number, deltaY: number): InputCall => mouse("mouseWheel", x, y, { deltaX, deltaY });
/** The wheel over the middle of a page. */
export const scrolled = (page: { size(): { width: number; height: number } }, dx: number, dy: number): InputCall => wheeled(page.size().width / 2, page.size().height / 2, dx, dy);
/** In so many steps it goes that far, 120 pixels at once: the person's input is honoured between two of them. */
export const stepsOf = (dx: number, dy: number): number => Math.min(100, Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 120)));
export const typed = (text: string): InputCall => ["Input.insertText", { text }];
const SHIFT = 8, META = 4, HOLDS: Record<(typeof HELD_KEYS)[number], number> = { Alt: 1, Control: 2, Meta: META, Shift: SHIFT, ControlOrMeta: 2 };
/** What these do where somebody writes on a Mac, whose system says that to the windows of its own screen alone: a page that has none is told it with the key. */
const ON_A_MAC: Record<string, string> = { a: "selectAll", z: "undo" };
/** Whether what is pressed has a name, or is a shortcut, and is no character that is written. */
export const isNamed = (given: string): boolean => {
  const { key, held } = keysOf(given) ?? { key: given, held: [] };
  return Object.hasOwn(KEYS, key) || held.some((one) => one !== "Shift");
};
/** A key by its name in KEYS, or one character, pressed and let go, while what stands before it with a `+` is held. `mac`: the page is on one. */
export function pressed(given: string, mac = false): InputCall[] {
  const { key: name, held } = keysOf(given) ?? { key: given, held: [] }, modifiers = held.reduce((all, one) => all | (one === "ControlOrMeta" && mac ? META : HOLDS[one]), 0), shift = (modifiers & SHIFT) !== 0;
  const letter = shift ? name.toUpperCase() : name, of = /^[A-Z]$/.test(name.toUpperCase()) ? { code: `Key${name.toUpperCase()}`, keyCode: name.toUpperCase().charCodeAt(0) } : /^\d$/.test(name) ? { code: `Digit${name}`, keyCode: name.charCodeAt(0) } : {};
  const { text: its, keyCode, ...named } = KEYS[name] ?? { text: letter, keyCode: undefined, ...held.length > 0 && of };
  // a key with one of the others is a shortcut, and writes nothing
  const text = modifiers & ~SHIFT ? undefined : its, command = mac && modifiers === META ? ON_A_MAC[name.toLowerCase()] : undefined;
  const key = { key: name === "Space" ? " " : KEYS[name] ? name : letter, ...named, ...(keyCode === undefined ? {} : { windowsVirtualKeyCode: keyCode }), ...modifiers !== 0 && { modifiers } };
  return [["Input.dispatchKeyEvent", { type: text === undefined ? "rawKeyDown" : "keyDown", ...key, ...(text === undefined ? {} : { text, unmodifiedText: text }), ...command !== undefined && { commands: [command] } }], ["Input.dispatchKeyEvent", { type: "keyUp", ...key }]];
}
/** A call's points where Chrome shows a page `dots` times its size, and takes them so; those of a drag alone it takes in the page's own. */
export function inDots(method: string, params: Record<string, unknown>, dots: number): Record<string, unknown> {
  if (dots === 1 || !method.startsWith("Input.") || method === "Input.dispatchDragEvent") return params;
  const point = <Part extends Record<string, unknown>>({ x, y, ...rest }: Part): Record<string, unknown> => ({ ...rest, ...(typeof x === "number" ? { x: x * dots } : {}), ...(typeof y === "number" ? { y: y * dots } : {}) });
  const { touchPoints } = params;
  return { ...point(params), ...(Array.isArray(touchPoints) ? { touchPoints: touchPoints.map(point) } : {}) };
}

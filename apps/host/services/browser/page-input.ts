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
/** What goes on with something that was begun before, and begins nothing itself. */
const GOES_ON = /^(?:mouseMoved|mouseReleased|mouseWheel|keyUp|touchMove|touchEnd|touchCancel)$/;
/** Whether such a call begins something in the page that has it. */
export const begins = (method: string, { type }: Record<string, unknown>): boolean => method.startsWith("Input.") && !GOES_ON.test(String(type));
/** The mouse goes to a point, and is pressed and let go there. */
export const clicked = (x: number, y: number): InputCall[] =>
  [mouse("mouseMoved", x, y), ...["mousePressed", "mouseReleased"].map((type) => mouse(type, x, y, { button: "left", clickCount: 1 }))];
export const wheeled = (x: number, y: number, deltaX: number, deltaY: number): InputCall => mouse("mouseWheel", x, y, { deltaX, deltaY });
/** The wheel over the middle of a page. */
export const scrolled = (page: { size(): { width: number; height: number } }, dx: number, dy: number): InputCall => wheeled(page.size().width / 2, page.size().height / 2, dx, dy);
/** In so many steps it goes that far, 120 pixels at once: the person's input is honoured between two of them. */
export const stepsOf = (dx: number, dy: number): number => Math.min(100, Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 120)));
export const typed = (text: string): InputCall => ["Input.insertText", { text }];
/** Whether a key has a name there, and is no character. */
export const isNamed = (key: string): boolean => Object.hasOwn(KEYS, key);
/** A key by its name in KEYS, or one character, pressed and let go. */
export function pressed(name: string): InputCall[] {
  const { text, keyCode, ...named } = KEYS[name] ?? { text: name, keyCode: undefined };
  const key = { key: name === "Space" ? " " : name, ...named, ...(keyCode === undefined ? {} : { windowsVirtualKeyCode: keyCode }) };
  return [["Input.dispatchKeyEvent", { type: text === undefined ? "rawKeyDown" : "keyDown", ...key, ...(text === undefined ? {} : { text, unmodifiedText: text }) }], ["Input.dispatchKeyEvent", { type: "keyUp", ...key }]];
}
/** A call's points where Chrome shows a page `dots` times its size, and takes them so; those of a drag alone it takes in the page's own. */
export function inDots(method: string, params: Record<string, unknown>, dots: number): Record<string, unknown> {
  if (dots === 1 || !method.startsWith("Input.") || method === "Input.dispatchDragEvent") return params;
  const point = <Part extends Record<string, unknown>>({ x, y, ...rest }: Part): Record<string, unknown> => ({ ...rest, ...(typeof x === "number" ? { x: x * dots } : {}), ...(typeof y === "number" ? { y: y * dots } : {}) });
  const { touchPoints } = params;
  return { ...point(params), ...(Array.isArray(touchPoints) ? { touchPoints: touchPoints.map(point) } : {}) };
}

/**
 * A person taking an agent's tab of a PC's own browser (server/browser-host/host.ts) from its agent. One holder a tab;
 * the agent's commands on it wait meanwhile (host.ts), never fail, and go on once the holder gives it back, its
 * connection ends, or it sent no input for CONTROL_IDLE_MS (a phone put away never stops an agent for good). The
 * holder's input (shared/browser-input.ts) reaches the tab as the CDP commands `cdpInput` makes of it.
 */
import type { BrowserInput } from "../../shared/browser-input.ts";

export const CONTROL_IDLE_MS = 60_000;

export interface HoldClock {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

const realClock: HoldClock = { setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>) };

export class TabHolds {
  private holds = new Map<string, { holder: object; timer: unknown }>();
  private waiting = new Map<string, (() => void)[]>();

  /** `told`: a tab was taken or given back (null) */
  constructor(private told: (tab: string, holder: object | null) => void, private clock: HoldClock = realClock) {}

  holder(tab: string): object | null {
    return this.holds.get(tab)?.holder ?? null;
  }

  /** false: another holds it */
  take(tab: string, holder: object): boolean {
    const held = this.holds.get(tab);
    if (held !== undefined && held.holder !== holder) return false;
    if (held === undefined) {
      this.holds.set(tab, { holder, timer: null });
      this.told(tab, holder);
    }
    return this.touch(tab, holder);
  }

  /** the holder's input: its idle time starts again; false when it does not hold the tab */
  touch(tab: string, holder: object): boolean {
    const held = this.holds.get(tab);
    if (held?.holder !== holder) return false;
    this.clock.clearTimeout(held.timer);
    held.timer = this.clock.setTimeout(() => this.release(tab), CONTROL_IDLE_MS);
    return true;
  }

  give(tab: string, holder: object): void {
    if (this.holds.get(tab)?.holder === holder) this.release(tab);
  }

  /** the holder's connection ended */
  leave(holder: object): void {
    for (const [tab, held] of [...this.holds]) if (held.holder === holder) this.release(tab);
  }

  /** the tab closed, or the browser stopped */
  drop(tab: string): void {
    if (this.holds.has(tab)) this.release(tab);
  }

  /** once nobody holds the tab */
  async free(tab: string): Promise<void> {
    while (this.holds.has(tab)) await new Promise<void>((done) => this.waiting.set(tab, [...(this.waiting.get(tab) ?? []), done]));
  }

  private release(tab: string): void {
    this.clock.clearTimeout(this.holds.get(tab)?.timer);
    this.holds.delete(tab);
    this.told(tab, null);
    const waiting = this.waiting.get(tab) ?? [];
    this.waiting.delete(tab);
    for (const done of waiting) done();
  }
}

export interface CdpCall {
  method: string;
  params: Record<string, unknown>;
}

const BUTTONS = { left: 1, right: 2, middle: 4, none: 0 } as const;
const NAMED_KEYS: Record<string, number> = {
  Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18, Escape: 27, " ": 32, PageUp: 33, PageDown: 34, End: 35, Home: 36,
  ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46, Meta: 91,
};
/** the editing commands a page's own shortcut would run, which a headless browser on Linux does not map from a Mac's Command */
const SHORTCUTS: Record<string, string> = { a: "selectAll", z: "undo", y: "redo" };
const CONTROL = 2, META = 4, SHIFT = 8;

function virtualKey(key: string, code: string): number {
  if (/^Key[A-Z]$/.test(code) || /^Digit[0-9]$/.test(code)) return code.charCodeAt(code.length - 1);
  return NAMED_KEYS[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0);
}

/** the tab's viewport in CSS pixels, which a pointer's fractions of the picture are taken of */
export interface Viewport {
  width: number;
  height: number;
}

/** the CDP command one input of the holder's makes in the tab */
export function cdpInput(input: Exclude<BrowserInput, { kind: "copy" }>, view: Viewport): CdpCall {
  switch (input.kind) {
    case "mouse": {
      const type = input.type === "pressed" ? "mousePressed" : input.type === "released" ? "mouseReleased" : "mouseMoved";
      return {
        method: "Input.dispatchMouseEvent",
        params: { type, x: input.x * view.width, y: input.y * view.height, button: input.button, buttons: input.type === "released" ? 0 : BUTTONS[input.button], clickCount: input.clicks, modifiers: input.modifiers },
      };
    }
    case "wheel":
      return { method: "Input.dispatchMouseEvent", params: { type: "mouseWheel", x: input.x * view.width, y: input.y * view.height, deltaX: input.dx, deltaY: input.dy, modifiers: input.modifiers } };
    case "key": {
      const shortcut = (input.modifiers & (CONTROL | META)) !== 0 ? SHORTCUTS[input.key.toLowerCase()] : undefined;
      const command = shortcut === "undo" && (input.modifiers & SHIFT) !== 0 ? "redo" : shortcut;
      const text = input.type === "down" && command === undefined ? input.text || (input.key === "Enter" ? "\r" : "") : "";
      const type = input.type === "up" ? "keyUp" : text === "" ? "rawKeyDown" : "keyDown";
      const vk = virtualKey(input.key, input.code);
      return {
        method: "Input.dispatchKeyEvent",
        params: { type, key: input.key, code: input.code, text, unmodifiedText: text, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers: input.modifiers, ...(command !== undefined && input.type === "down" ? { commands: [command] } : {}) },
      };
    }
    case "compose":
      return { method: "Input.imeSetComposition", params: { text: input.text, selectionStart: input.start, selectionEnd: input.end } };
    case "insert":
      return { method: "Input.insertText", params: { text: input.text } };
  }
}

/** the page's selected text: a text field's own selection, else the document's */
export const SELECTED_TEXT = `(() => {
  const field = document.activeElement;
  if ((field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.selectionStart !== null) return field.value.slice(field.selectionStart, field.selectionEnd ?? field.selectionStart);
  return String(getSelection() ?? "");
})()`;

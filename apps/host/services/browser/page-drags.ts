/**
 * What somebody drags in a page that has a window. The system carries it there, by a mouse that nobody moves, and it is never dropped. So
 * Chrome tells what they begin to drag (`Input.setInterceptDrags`), and it is carried on and dropped from here, as a headless one does it
 * by itself.
 */
import { inTime } from "./chrome-cdp.ts";
import type { InputCall } from "./page-input.ts";

/** So long the mouse is held down still at most for a page that has not taken its last move yet, which may begin a drag. */
const BEGINS_MS = 200;

export class Drags {
  private carried: { readonly data: unknown; over: boolean } | undefined;
  private moving: Promise<unknown> = Promise.resolve();

  constructor(private readonly send: (call: InputCall, waitMs?: number) => Promise<void>) {}

  /** The last move has begun to drag that. */
  begins(data: unknown): void { this.carried = { data, over: false }; }

  /** Another page has come. */
  ends(): void { this.carried = undefined; }

  async sends(call: InputCall, waitMs?: number): Promise<void> {
    const [method, { type, x, y, buttons, modifiers, key }] = call;
    const drags = (type: string, data: unknown): Promise<void> => this.send(["Input.dispatchDragEvent", { type, x: x ?? 0, y: y ?? 0, data, ...modifiers !== undefined && { modifiers } }], waitMs);
    if (method === "Input.dispatchKeyEvent" && key === "Escape" && type !== "keyUp" && this.carried) {
      // it ends the drag, and is no key for the page
      const { data, over } = this.carried;
      this.carried = undefined;
      return over ? drags("dragCancel", data) : undefined;
    }
    if (method !== "Input.dispatchMouseEvent") return this.send(call, waitMs);
    if (type === "mousePressed") this.carried = undefined;
    // the last move may be what begins it
    if (type === "mouseReleased") await inTime(this.moving, Math.min(waitMs ?? BEGINS_MS, BEGINS_MS)).catch(() => undefined);
    const its = this.carried;
    if (!its || (type !== "mouseMoved" && type !== "mouseReleased")) {
      const sent = this.send(call, waitMs);
      if (type === "mouseMoved" && buttons) this.moving = sent;
      return sent;
    }
    if (!its.over) {
      its.over = true;
      await drags("dragEnter", its.data);
    }
    await drags("dragOver", its.data);
    if (type === "mouseMoved") return;
    this.carried = undefined;
    await drags("drop", its.data);
    // Chrome has the button down still
    await this.send(call, waitMs);
  }
}

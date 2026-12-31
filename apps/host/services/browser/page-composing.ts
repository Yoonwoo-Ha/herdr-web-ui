/**
 * What somebody writes with an input method, as Korean, while the page opens a window. Chrome takes the keyboard from the page for that, and
 * with it ends the word that is being written as it is by then: the next step of it would stand beside that, and not in its place. When it
 * does so nobody hears. So from then on each step goes over the one before, whether that has been ended or not, until the word is whole.
 */
import type { InputCall } from "./page-input.ts";

/** So long after a window was asked for Chrome may still take the keyboard. */
const TAKES_MS = 1_000;

export class Composing {
  /** what is being written, as it was sent last */
  private text = "";
  private disturbed = false;
  private disturbedAt = -Infinity;
  /** what is sent meanwhile waits for it, in its order */
  private turn: Promise<void> | undefined;

  /** `marks` that text where it stands before the caret. */
  constructor(private readonly send: (call: InputCall, waitMs?: number) => Promise<void>, private readonly marks: (text: string) => Promise<void>) {}

  /** The page has asked for a window. */
  disturbs(): void {
    this.disturbedAt = Date.now();
    if (this.text) this.disturbed = true;
  }

  async sends(call: InputCall, waitMs?: number): Promise<void> {
    while (this.turn) await this.turn;
    const [method, { type, text }] = call, before = this.text, composes = method === "Input.imeSetComposition";
    if (!composes && method !== "Input.insertText") {
      // they go on elsewhere
      if (type === "mousePressed" || type === "keyDown" || type === "rawKeyDown") this.ends();
      return this.send(call, waitMs);
    }
    const over = before !== "" && (this.disturbed || Date.now() - this.disturbedAt < TAKES_MS);
    if (composes) this.text = text as string; else this.ends();
    if (!over) return this.send(call, waitMs);
    if (composes) this.disturbed = true;
    const { promise, resolve } = Promise.withResolvers<void>();
    this.turn = promise;
    let sent: Promise<void>;
    try {
      await this.marks(before);
      sent = this.send(call, waitMs);
    } finally {
      this.turn = undefined;
      resolve();
    }
    return sent;
  }

  private ends(): void {
    this.text = "";
    this.disturbed = false;
  }
}

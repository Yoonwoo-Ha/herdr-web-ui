/**
 * Idle-time fallback font warmup for wide CJK/Hangul characters.
 * Scans incoming UTF-8 bytes in 32-bit words (skipping pure ASCII with 0x80808080)
 * and lays out unseen wide characters in 2-char idle slices inside a temporary hidden
 * `contain: strict` node styled with the terminal font so the first scroll into
 * CJK/Hangul scrollback avoids font-fallback stalls.
 */

const FIRST_WIDE = 0x1100;
const FIRST_WIDE_LEAD = 0xe1;
const PER_SLICE = 2;
const SLICE_MS = 12;
const HIGH_BITS = 0x80808080;
const MAX_QUEUED_CHARS = 2048;
const MAX_WARMED_PER_FONT = 8192;

function leadIn(bytes: Uint8Array, from: number, to: number): boolean {
  for (let at = from; at < to; at++) if ((bytes[at] ?? 0) >= FIRST_WIDE_LEAD) return true;
  return false;
}

/** Fast 32-bit word scan checking whether `bytes` contains any UTF-8 lead byte >= 0xE1 (U+1000+). */
export function hasWideLead(bytes: Uint8Array): boolean {
  const head = (4 - (bytes.byteOffset & 3)) & 3;
  const count = bytes.length > head ? (bytes.length - head) >>> 2 : 0;
  if (count === 0) return leadIn(bytes, 0, bytes.length);
  if (leadIn(bytes, 0, head)) return true;
  const words = new Uint32Array(bytes.buffer, bytes.byteOffset + head, count);
  for (let word = 0; word < count; word++) {
    if (((words[word] ?? 0) & HIGH_BITS) !== 0 && leadIn(bytes, head + word * 4, head + word * 4 + 4)) return true;
  }
  return leadIn(bytes, head + count * 4, bytes.length);
}

const warmedByFont = new Map<string, Set<string>>();

export interface WarmupFont {
  readonly fontFamily: string;
  readonly fontSize: number;
  readonly fontWeight?: string | number | undefined;
}

export interface IdleDeadlineLike {
  readonly didTimeout?: boolean;
  timeRemaining(): number;
}
export type IdleScheduler = (work: (deadline: IdleDeadlineLike) => void) => () => void;

const defaultSchedule: IdleScheduler = (work) => {
  if (typeof requestIdleCallback === "function") {
    const id = requestIdleCallback(work, { timeout: 1000 });
    return () => { if (typeof cancelIdleCallback === "function") cancelIdleCallback(id); };
  }
  const id = setTimeout(() => {
    const until = performance.now() + SLICE_MS * 2;
    work({ timeRemaining: () => until - performance.now() });
  }, 50);
  return () => clearTimeout(id);
};

function fontCacheKey(font: WarmupFont): string {
  return `${font.fontSize}|${font.fontWeight ?? ""}|${font.fontFamily}`;
}

export class GlyphWarmup {
  readonly #element: HTMLElement;
  readonly #font: () => WarmupFont;
  readonly #schedule: IdleScheduler;
  readonly #decoder = new TextDecoder();
  readonly #queue: string[] = [];
  readonly #pending = new Set<string>();
  #cancelScheduled: (() => void) | null = null;
  #stopped = false;
  #inMultiByte = false;
  #warmedCount = 0;

  constructor(
    element: HTMLElement,
    font: () => WarmupFont,
    schedule: IdleScheduler = defaultSchedule,
  ) {
    this.#element = element;
    this.#font = font;
    this.#schedule = schedule;
  }

  get pendingCount(): number {
    return this.#queue.length;
  }

  get warmedCount(): number {
    return this.#warmedCount;
  }

  /** Scans a UTF-8 byte chunk; pure ASCII chunks take the 32-bit fast path with zero allocations. */
  note(bytes: Uint8Array): void {
    if (this.#stopped || bytes.length === 0) return;
    const hasWide = hasWideLead(bytes);
    const tailHigh = (bytes[bytes.length - 1] ?? 0) >= 0x80;
    if (!hasWide && !this.#inMultiByte) {
      this.#inMultiByte = tailHigh;
      return;
    }
    const decoded = this.#decoder.decode(bytes, { stream: true });
    this.#inMultiByte = tailHigh;
    if (decoded.length > 0) this.noteText(decoded);
  }

  /** Scans a decoded JS string for unseen wide characters (>= U+1100). */
  noteText(text: string): void {
    if (this.#stopped || text.length === 0 || this.#queue.length >= MAX_QUEUED_CHARS) return;
    let hasWide = false;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) >= FIRST_WIDE) {
        hasWide = true;
        break;
      }
    }
    if (!hasWide) return;
    const done = this.#warmedSet(this.#font());
    if (done.size >= MAX_WARMED_PER_FONT) return;
    for (const char of text) {
      if ((char.codePointAt(0) ?? 0) < FIRST_WIDE || done.has(char) || this.#pending.has(char)) continue;
      if (this.#queue.length >= MAX_QUEUED_CHARS) break;
      this.#pending.add(char);
      this.#queue.push(char);
    }
    this.#wake();
  }

  /** Synchronously drain all queued glyphs (for tests). */
  drainSync(): number {
    if (this.#queue.length === 0) return 0;
    this.#cancelScheduled?.();
    this.#cancelScheduled = null;
    return this.#renderBatch(this.#queue.splice(0, this.#queue.length));
  }

  stop(): void {
    this.#stopped = true;
    this.#queue.length = 0;
    this.#pending.clear();
    this.#cancelScheduled?.();
    this.#cancelScheduled = null;
  }

  #warmedSet(font: WarmupFont): Set<string> {
    const key = fontCacheKey(font);
    let set = warmedByFont.get(key);
    if (!set) {
      set = new Set();
      warmedByFont.set(key, set);
    }
    return set;
  }

  #wake(): void {
    if (this.#queue.length === 0 || this.#cancelScheduled !== null || this.#stopped) return;
    this.#cancelScheduled = this.#schedule((deadline) => this.#slice(deadline));
  }

  #slice(deadline: IdleDeadlineLike): void {
    this.#cancelScheduled = null;
    if (this.#stopped) return;
    if (deadline.didTimeout === true) {
      this.#renderBatch(this.#queue.splice(0, PER_SLICE));
      if (this.#queue.length > 0) this.#wake();
      return;
    }
    if (deadline.timeRemaining() <= SLICE_MS) {
      this.#wake();
      return;
    }
    while (this.#queue.length > 0 && deadline.timeRemaining() > SLICE_MS) {
      this.#renderBatch(this.#queue.splice(0, PER_SLICE));
    }
    if (this.#queue.length > 0) this.#wake();
  }

  #renderBatch(chars: readonly string[]): number {
    if (chars.length === 0) return 0;
    for (const char of chars) this.#pending.delete(char);
    const font = this.#font();
    const done = this.#warmedSet(font);
    const todo = chars.filter((char) => !done.has(char));
    if (todo.length === 0) return 0;
    this.#renderChars(todo, font);
    for (const char of todo) {
      if (done.size < MAX_WARMED_PER_FONT) done.add(char);
    }
    return todo.length;
  }

  #renderChars(chars: readonly string[], font: WarmupFont): void {
    const doc = this.#element.ownerDocument;
    const host = doc.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText =
      "position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden;visibility:hidden;contain:strict;pointer-events:none";
    host.style.fontFamily = font.fontFamily;
    host.style.fontSize = `${font.fontSize}px`;
    host.style.fontWeight = font.fontWeight !== undefined ? String(font.fontWeight) : "";
    // Mount on document.body (outside .xterm-screen) so forcing layout on the probe never
    // disturbs terminal-subtree style/transition state (e.g. .ghostty-cursor under forced-colors).
    const parent = doc.body ?? this.#element;
    parent.appendChild(host);
    try {
      for (const char of chars) {
        const span = doc.createElement("span");
        span.textContent = char;
        host.appendChild(span);
      }
      // Force layout resolution so the browser populates its fallback font cache for these glyphs.
      void host.offsetWidth;
    } finally {
      host.remove();
    }
    this.#warmedCount += chars.length;
  }
}

export function resetWarmupCacheForTest(): void {
  warmedByFont.clear();
}

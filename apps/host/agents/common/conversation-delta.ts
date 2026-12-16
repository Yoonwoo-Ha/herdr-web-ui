import type { ServerMessage } from "../../../../packages/protocol/protocol.ts";

/** Coalescing window for live conversation-delta WebSocket frames (~25 Hz). */
export const CONVERSATION_DELTA_COALESCE_MS = 40;
/** Flush immediately if a single pending delta buffer reaches this UTF-8 byte ceiling. */
export const CONVERSATION_DELTA_MAX_BYTES = 16_384;

export function previewPrefix(text: string): string {
  if (Buffer.byteLength(text) <= CONVERSATION_DELTA_MAX_BYTES) return text;
  const { read } = new TextEncoder().encodeInto(text, new Uint8Array(CONVERSATION_DELTA_MAX_BYTES));
  return text.slice(0, read);
}

export type ConversationDeltaMessage = Extract<ServerMessage, { type: "conversation-delta" }>;

export type ConversationDeltaEvent =
  | { readonly kind: "text" | "thinking"; readonly delta: string; readonly itemId?: string }
  | { readonly reset: true; readonly kind?: "text" | "thinking"; readonly final?: true };

interface PendingDelta {
  kind: "text" | "thinking";
  itemId?: string;
  delta: string;
  bytes: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Coalesces high-frequency agent streaming tokens (ACP chunks, Codex app-server deltas,
 * OpenCode SSE part deltas) into ~40ms WebSocket frames while preserving strict ordering
 * across kind/item boundaries and turn lifecycle resets.
 *
 * - Non-final resets (turn start, session switch, disconnect) drop any unsent pending tokens
 *   before emitting the reset frame so stale tokens never arrive after a reset.
 * - Final resets (turn end) flush any unsent pending tokens first so trailing words are not
 *   lost, then emit `{ reset: true, final: true }`.
 */
export class ConversationDeltaCoalescer {
  private readonly pending = new Map<string, PendingDelta>();
  private stopped = false;

  constructor(
    private readonly emit: (frame: ConversationDeltaMessage) => void,
    private readonly delayMs = CONVERSATION_DELTA_COALESCE_MS,
    private readonly maxBytes = CONVERSATION_DELTA_MAX_BYTES,
  ) {}

  push(paneId: string, event: ConversationDeltaEvent): void {
    if (this.stopped || paneId === "") return;
    if ("reset" in event) {
      const existing = this.pending.get(paneId);
      if (existing !== undefined && (event.kind === undefined || existing.kind === event.kind)) {
        if (event.final === true) this.flushPane(paneId);
        else this.dropPane(paneId);
      }
      this.emit({
        type: "conversation-delta",
        pane_id: paneId,
        reset: true,
        ...(event.kind !== undefined ? { kind: event.kind } : {}),
        ...(event.final === true ? { final: true as const } : {}),
      });
      return;
    }

    if (event.delta === "") return;
    const existing = this.pending.get(paneId);
    if (existing !== undefined && (existing.kind !== event.kind || existing.itemId !== event.itemId)) {
      this.flushPane(paneId);
    }

    const current = this.pending.get(paneId);
    const addedBytes = Buffer.byteLength(event.delta);
    if (current !== undefined) {
      current.delta += event.delta;
      current.bytes += addedBytes;
      if (current.bytes >= this.maxBytes) this.flushPane(paneId);
      return;
    }

    const entry: PendingDelta = {
      kind: event.kind,
      ...(event.itemId !== undefined ? { itemId: event.itemId } : {}),
      delta: event.delta,
      bytes: addedBytes,
      timer: null,
    };
    this.pending.set(paneId, entry);
    if (entry.bytes >= this.maxBytes || this.delayMs <= 0) {
      this.flushPane(paneId);
      return;
    }
    entry.timer = setTimeout(() => {
      if (this.pending.get(paneId) === entry) this.flushPane(paneId);
    }, this.delayMs);
    entry.timer.unref?.();
  }


  stop(): void {
    this.stopped = true;
    for (const id of [...this.pending.keys()]) this.dropPane(id);
  }

  private dropPane(paneId: string): void {
    const entry = this.pending.get(paneId);
    if (entry === undefined) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    this.pending.delete(paneId);
  }

  private flushPane(paneId: string): void {
    const entry = this.pending.get(paneId);
    if (entry === undefined) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    this.pending.delete(paneId);
    if (entry.delta === "") return;
    this.emit({
      type: "conversation-delta",
      pane_id: paneId,
      kind: entry.kind,
      delta: entry.delta,
      ...(entry.itemId !== undefined ? { item_id: entry.itemId } : {}),
    });
  }
}

const listeners = new Set<(frame: ConversationDeltaMessage) => void>();
let coalescer = new ConversationDeltaCoalescer((frame) => {
  for (const listener of [...listeners]) listener(frame);
});

export function publishConversationDelta(paneId: string, event: ConversationDeltaEvent): void {
  if (listeners.size === 0) return;
  coalescer.push(paneId, event);
}

export function onConversationDelta(listener: (frame: ConversationDeltaMessage) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}


export function resetConversationDeltasForTest(): void {
  coalescer.stop();
  listeners.clear();
  coalescer = new ConversationDeltaCoalescer((frame) => {
    for (const listener of [...listeners]) listener(frame);
  });
}

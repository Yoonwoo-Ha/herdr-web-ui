import { randomBytes } from "node:crypto";
import type { FapEvent } from "../../shared/harness-contract.generated.ts";

export type FapEventBody = Omit<FapEvent, "epoch" | "seq" | "at">;
/** How many past events a reconnecting caller can catch up on before it gets `missed` instead (FAP design 1.9). */
const KEPT = 4096;

/**
 * The hub's own numbered events: facts about sessions, never their text. `seq` counts within an `epoch`, one per hub
 * start. A caller that reconnects with the last `{epoch, seq}` it saw gets what it missed, while it is still kept.
 */
export class FapEvents {
  readonly epoch = randomBytes(8).toString("hex");
  private last = 0;
  private readonly kept: FapEvent[] = [];
  private readonly listeners = new Set<(event: FapEvent) => void>();
  get seq(): number { return this.last; }
  emit(body: FapEventBody): void {
    const event: FapEvent = { ...body, epoch: this.epoch, seq: ++this.last, at: new Date().toISOString() };
    this.kept.push(event);
    if (this.kept.length > KEPT) this.kept.shift();
    for (const listener of this.listeners) listener(event);
  }
  listen(listener: (event: FapEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  /** The events after `after`, or null when they are no longer all kept (another epoch, or too old): the caller gets `missed`. */
  since(after: { epoch: string; seq: number } | undefined): FapEvent[] | null {
    if (!after || after.epoch !== this.epoch || after.seq > this.last) return null;
    const oldest = this.kept[0]?.seq ?? this.last + 1;
    return after.seq + 1 < oldest ? null : this.kept.filter(event => event.seq > after.seq);
  }
}

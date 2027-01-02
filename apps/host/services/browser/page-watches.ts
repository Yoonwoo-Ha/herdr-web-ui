/**
 * What has changed of the pages that agents drive (browser-control.ts), by a number that only grows, and the last picture of each: for
 * whoever asks what is there since, or waits until something is so.
 */
import type { ControlFrame } from "../../../../packages/protocol/browser-control.ts";
import type { PageBeside } from "./page-beside.ts";

export interface Watched extends Pick<PageBeside, "drawnAt" | "drawnIn" | "drawnOf"> { seq: number; frame: ControlFrame | null; readonly waiters: Set<() => void> }

export class Watches {
  private readonly all = new Map<string, Watched>();
  /** one count for every panel, so a panel's `seq` never goes back once its entry was dropped and made again */
  private changes = 0;
  private readonly listeners = new Set<() => void>();
  private stopped = false;

  /** The number that the next change gets, of whichever panel. */
  get next(): number { return this.changes + 1; }
  /** What is known of that panel, if anything was. */
  known(panelId: string): Watched | undefined { return this.all.get(panelId); }
  of(panelId: string): Watched {
    let watched = this.all.get(panelId);
    if (watched === undefined) {
      watched = { seq: this.changes, frame: null, waiters: new Set() };
      this.all.set(panelId, watched);
    }
    return watched;
  }

  /** Calls `listener` after each change, until the function it returns is called. */
  listen(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  changed(panelId: string): void {
    const watched = this.of(panelId);
    watched.seq = ++this.changes;
    for (const wake of [...watched.waiters]) wake();
    for (const listener of [...this.listeners]) listener();
  }
  /** Over with a change of the panel by which that `is` so, or after `ms`. */
  until(panelId: string, is: () => boolean, ms: number, signal?: AbortSignal): Promise<void> {
    const { waiters } = this.of(panelId);
    return new Promise((resolve) => {
      const done = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", done); waiters.delete(wake); resolve(); };
      const wake = (): void => { if (this.stopped || is()) done(); }, timer = setTimeout(done, ms);
      waiters.add(wake);
      if (signal?.aborted) done(); else signal?.addEventListener("abort", done, { once: true });
    });
  }
  /** Nothing of a panel without a control is kept that nobody waits for. */
  drops(panelId: string): void {
    const watched = this.all.get(panelId);
    if (watched?.waiters.size === 0 && watched.frame === null) this.all.delete(panelId);
  }
  /** The server is stopping: nobody waits any longer. */
  stop(): void {
    this.stopped = true;
    for (const { waiters } of this.all.values()) for (const wake of [...waiters]) wake();
  }
}

import type { AgentStatus } from "../../../../packages/protocol/protocol.ts";
import { agyStatusRowAtRest } from "../common/start-screen.ts";

const LOOK_MS = 2_000;

interface Watch {
  timer: ReturnType<typeof setInterval>;
  issued: number;
  applied: number;
  pending: number;
  /** Undefined between a submission and the first legible post-submit sample. */
  resting: boolean | undefined;
}

/**
 * Agy can report work while its prompt is already back and a background
 * command runs. Only the live footer can confirm that exception. A missing
 * or ambiguous footer restores the program's report on the next sample.
 */
export class AgyStatus {
  private readonly watches = new Map<string, Watch>();
  private readonly reads = new Set<Promise<void>>();

  constructor(
    private readonly screen: (id: string) => Promise<string>,
    private readonly current: (id: string) => boolean,
    private readonly changed: (id: string, status: "idle" | "working", askedAt: number) => void,
  ) {}

  observe(id: string, agent: string | null | undefined, status: AgentStatus): void {
    if (agent !== "agy" || status !== "working") { this.forget(id); return; }
    if (this.watches.has(id)) return;
    const timer = setInterval(() => this.sample(id), LOOK_MS);
    timer.unref?.();
    this.watches.set(id, { timer, issued: 0, applied: 0, pending: 0, resting: false });
    this.sample(id);
  }

  status(id: string, reported: AgentStatus): AgentStatus {
    return reported === "working" && this.watches.get(id)?.resting ? "idle" : reported;
  }

  /** Herdr can stay at working across two turns. A paste invalidates older
   * samples, but cannot supply either a start or an end to the input queue. */
  submitted(id: string): void {
    const watch = this.watches.get(id);
    if (!watch) return;
    watch.applied = watch.issued;
    watch.resting = undefined;
  }

  forget(id: string): void {
    const watch = this.watches.get(id);
    if (watch) clearInterval(watch.timer);
    this.watches.delete(id);
  }

  stop(): void {
    for (const id of this.watches.keys()) this.forget(id);
    this.reads.clear();
  }

  async settled(): Promise<void> {
    await Promise.all(this.reads);
  }

  private sample(id: string): void {
    const watch = this.watches.get(id);
    // Allow one newer sample to overtake a slow read without building a backlog.
    if (!watch || watch.pending >= 2 || !this.current(id)) return;
    watch.pending++;
    const read = this.read(id, watch, ++watch.issued);
    this.reads.add(read);
    void read.finally(() => { watch.pending--; this.reads.delete(read); });
  }

  private async read(id: string, watch: Watch, seq: number): Promise<void> {
    const askedAt = Date.now();
    let footer: boolean | null = null;
    try { footer = agyStatusRowAtRest(await this.screen(id)); } catch { /* no reliable footer */ }
    if (this.watches.get(id) !== watch || seq <= watch.applied || !this.current(id)) return;
    watch.applied = seq;
    if (watch.resting === undefined && footer === null) return;
    const resting = footer === true;
    if (resting === watch.resting) return;
    watch.resting = resting;
    this.changed(id, resting ? "idle" : "working", askedAt);
  }
}

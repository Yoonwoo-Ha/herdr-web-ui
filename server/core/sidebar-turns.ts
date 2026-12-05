import type { HerdrPane, ServerMessage, SessionSnapshot } from "../../shared/protocol.ts";
import { hcMachine } from "../herdr-core/runtime.ts";
import { HOOK_GRACE_MS, type SidebarObserver, type SidebarSend } from "../agent-tools/sidebar-turn.ts";

interface Window {
  readonly send: SidebarSend;
  readonly epoch: string;
  readonly expires: number;
  readonly timer: ReturnType<typeof setTimeout>;
  confirmed: boolean;
  base: number | undefined;
}
type StatusFrame = Extract<ServerMessage, { type: "pane-status" }>;

/** Display only. No ledger replay: a status hub only knows sends made during its own terminal lifetime. */
export class SidebarTurns implements SidebarObserver {
  private readonly windows = new Map<string, Window>();
  private snapshot: SessionSnapshot | undefined;
  private readonly sinceSnapshot = new Map<string, StatusFrame | null>();
  constructor(private readonly deps: {
    now(): number; epoch(): string; agent(pane: string): string | null | undefined;
    revision(pane: string): number | undefined; publish(frame: StatusFrame): void;
  }) {}

  sending(send: SidebarSend): () => void {
    const { pane } = send;
    // a hint already shown ends here: the new send publishes its own once it is confirmed, and one that fails shows none
    const previous = this.windows.get(pane);
    this.forget(pane);
    if (previous?.confirmed && previous.epoch === this.deps.epoch()) this.changed(pane);
    const expires = send.at + HOOK_GRACE_MS;
    const delay = Math.min(HOOK_GRACE_MS, expires - this.deps.now());
    if (delay <= 0) return () => {};
    const win: Window = { send, base: send.base ?? this.deps.revision(pane), epoch: this.deps.epoch(),
      expires, confirmed: false, timer: setTimeout(() => this.ended(pane, send.id), delay) };
    win.timer.unref?.();
    this.windows.set(pane, win);
    return () => {
      if (this.windows.get(pane) !== win || !this.current(win, this.deps.agent(pane))) return;
      win.confirmed = true;
      this.changed(pane);
    };
  }

  private current(win: Window, agent: string | null | undefined): boolean {
    return hcMachine() === null && this.deps.now() < win.expires && (agent === undefined || win.send.agent === agent) && this.deps.epoch() === win.epoch;
  }
  private active(pane: string, agent: string | null | undefined): boolean {
    const win = this.windows.get(pane);
    return win?.confirmed === true && this.current(win, agent);
  }
  apply(snapshot: SessionSnapshot): SessionSnapshot {
    this.snapshot = snapshot;
    this.sinceSnapshot.clear();
    if (!this.windows.size) return snapshot;
    // a card the pane now waits on ends the hint for good: once answered, the pane is not shown at work on its account
    for (const pane of snapshot.panes) if (pane.agent_status === "blocked") this.forget(pane.pane_id);
    return { ...snapshot, panes: snapshot.panes.map(pane => this.active(pane.pane_id, pane.agent) ? { ...pane, fap_working: true } : pane) };
  }
  frame(message: StatusFrame): StatusFrame {
    this.sinceSnapshot.set(message.pane_id, message);
    if (message.agent_status === "blocked") this.forget(message.pane_id);
    return this.active(message.pane_id, this.deps.agent(message.pane_id)) ? { ...message, fap_working: true } : message;
  }

  /** Re-publish the real frame or snapshot row, never call Finishes or the completion tracker for a display hint. */
  private changed(pane: string): void {
    const epoch = this.deps.epoch();
    const last = this.sinceSnapshot.get(pane);
    if (last && (last.finish_epoch === undefined || last.finish_epoch === epoch)) { this.deps.publish(last); return; }
    const row = last === undefined && this.snapshot?.finish_epoch === epoch ? this.snapshot.panes.find(p => p.pane_id === pane) : undefined;
    this.deps.publish({ type: "pane-status", pane_id: pane, agent_status: row?.agent_status ?? "unknown", finish_epoch: epoch,
      ...(row?.finish_id !== undefined && { finish_id: row.finish_id }), ...(row?.background_wait && { background_wait: true }), ...(row?.turn_failed && { turn_failed: true }) });
  }

  /** Only a read begun after this send can retire it. Events have no read checkpoint. */
  observe(pane: Pick<HerdrPane, "pane_id" | "agent_status"> & { revision?: number }, before?: ReadonlyMap<string, Window>): void {
    const win = this.windows.get(pane.pane_id);
    if (!win || (before && before.get(pane.pane_id) !== win)) return;
    win.base ??= pane.revision;
    if (win.epoch !== this.deps.epoch() || pane.agent_status === "working" || pane.agent_status === "blocked"
      || (pane.revision !== undefined && win.base !== undefined && pane.revision > win.base)) {
      // A live status frame follows onStatus. A snapshot-only change has no such frame.
      if (before) this.ended(pane.pane_id, win.send.id); else this.forget(pane.pane_id);
    }
  }
  checkpoint(): ReadonlyMap<string, Window> { return new Map(this.windows); }
  ended(pane: string, id: string): void {
    const win = this.windows.get(pane);
    if (win?.send.id !== id) return;
    this.forget(pane);
    if (win.confirmed && win.epoch === this.deps.epoch()) this.changed(pane);
  }
  private forget(pane: string): void {
    const win = this.windows.get(pane);
    if (win) { clearTimeout(win.timer); this.windows.delete(pane); }
  }
  vacated(pane: string): void {
    this.forget(pane);
    if (this.snapshot?.panes.some(row => row.pane_id === pane)) this.sinceSnapshot.set(pane, null);
    else this.sinceSnapshot.delete(pane);
  }
  clear(): void { for (const pane of this.windows.keys()) this.forget(pane); this.sinceSnapshot.clear(); this.snapshot = undefined; }
}

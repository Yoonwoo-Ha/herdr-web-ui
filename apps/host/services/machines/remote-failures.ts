import { continuedStatusSession, differentStatusOwner, paneStatus } from "../../../../packages/protocol/agent-status.ts";
import type { PaneStatusMessage } from "../../../../packages/protocol/pane-status.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";

type Baseline = Pick<HerdrPane, "terminal_id" | "agent" | "agent_session"> & { failed: boolean };

/**
 * A roster can show a failure before the socket announces it. Seed the
 * initial status silently, then let only live frames advance the alert
 * baseline for each uninterrupted visit. Keep no entries for unlisted IDs.
 */
export class RemoteFailures {
  private panes = new Map<string, Baseline>();
  private epoch: string | undefined;
  private lifetime: string | undefined;
  private server: string | undefined;

  reset(): void {
    this.panes.clear();
    this.epoch = this.lifetime = this.server = undefined;
  }

  forget(id: string): void { this.panes.delete(id); }

  seed(snapshot: SessionSnapshot): void {
    const sameBridge = this.epoch === snapshot.finish_epoch && this.lifetime === snapshot.herdr_lifetime
      && this.server === snapshot.order_epoch;
    const panes = new Map<string, Baseline>();
    for (const pane of snapshot.panes) {
      if (!pane.agent) continue;
      const old = sameBridge ? this.panes.get(pane.pane_id) : undefined;
      const previous = old && !differentStatusOwner(old, pane) ? old : undefined;
      panes.set(pane.pane_id, {
        agent: pane.agent, terminal_id: pane.terminal_id || previous?.terminal_id || "",
        agent_session: continuedStatusSession(previous?.agent_session, pane.agent_session) ?? null,
        failed: previous?.failed ?? (paneStatus(pane) === "failed"),
      });
    }
    this.panes = panes;
    this.epoch = snapshot.finish_epoch;
    this.lifetime = snapshot.herdr_lifetime;
    this.server = snapshot.order_epoch;
  }

  /** Called after the machine has rejected stale epochs and finish IDs. */
  changed(frame: PaneStatusMessage): boolean {
    const before = this.panes.get(frame.pane_id);
    if (!before) return false;
    if (frame.finish_epoch !== this.epoch) { this.reset(); return false; }
    const failed = frame.agent_status === "idle" && frame.turn_failed === true && !frame.background_wait;
    const alert = failed && !before.failed;
    before.failed = failed;
    return alert;
  }
}

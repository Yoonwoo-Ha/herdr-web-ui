import type { AgentStatus, HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { StatusCollectorHandlers } from "../../../apps/host/herdr-host/collector.ts";

export type Rule = "COL-1" | "COL-2" | "COL-3" | "COL-4" | "COL-5" | "COL-6";
export interface Reading {
  readonly asked: number; // action number, not wall time (two asks can share a millisecond)
  readonly stream: number | undefined; // live status connection when asked
  readonly panes: readonly HerdrPane[];
}

// Only facts observable at the herdr/handler boundaries. A pane revision numbers changes in
// the fake, independently of the order the collector sees them. It is not a collector field.
export class Observations {
  step = 0;
  reading?: Reading;
  event?: HerdrPane | undefined;
  live?: number | undefined;
  outage = false;
  readonly told = new Map<string, AgentStatus>();
  private readonly known = new Map<string, AgentStatus>();
  private readonly closed = new Set<string>();
  private readonly due = new Map<string, number>();
  private readonly delivered = new Map<string, { at: number; revision: number }>();
  readonly failures = new Map<Rule, string>();
  invalid?: string;

  changed(pane: HerdrPane, subscribed: boolean) {
    this.due.delete(pane.pane_id); // an intermediate unread state need not be reconstructible
    if (!this.outage && !subscribed && this.known.get(pane.pane_id) === "working"
      && (pane.agent_status === "idle" || pane.agent_status === "done")) this.due.set(pane.pane_id, pane.revision);
  }

  lost() {
    this.outage = true;
    this.due.clear();
  }

  readonly handlers: StatusCollectorHandlers = {
    onStructureChange() {},
    onFocus() {},
    onPaneEnded() {},
    onPaneClosed: id => { this.closed.add(id); },
    onBaseline: (panes, newer) => {
      for (const p of panes) if (!newer.has(p.pane_id)) {
        this.told.set(p.pane_id, p.agent_status);
        if (!this.known.has(p.pane_id)) this.known.set(p.pane_id, p.agent_status);
      }
    },
    onResync: (panes, newer) => {
      if (!this.outage || this.live === undefined || this.reading?.stream !== this.live)
        this.failures.set("COL-5", "silent resync without a post-start read on the recovering connection");
      this.outage = false;
      for (const p of panes) if (!newer.has(p.pane_id)) {
        this.told.set(p.pane_id, p.agent_status);
        this.known.set(p.pane_id, p.agent_status);
      }
    },
    onStatus: (id, status, _agent, replay) => {
      if (this.closed.has(id)) this.failures.set("COL-6", `${id} told ${status} after its close was delivered`);
      const source = replay ? this.reading?.panes.find(p => p.pane_id === id) : this.event;
      if (!source || source.pane_id !== id || source.agent_status !== status) {
        // reconcile catches exceptions thrown by a handler; fail outside that catch.
        this.invalid = `handler reading has no wire source: ${id}:${status}`;
        return;
      }
      if (replay) {
        if (this.outage) this.failures.set("COL-5", `alert replayed during an unknown outage: ${id}:${status}`);
        const last = this.delivered.get(id);
        if (last && this.reading && last.at > this.reading.asked && last.revision > source.revision)
          this.failures.set("COL-2", `${id} replayed revision ${source.revision} after event ${last.revision}`);
      } else this.delivered.set(id, { at: this.step, revision: source.revision });
      if (this.due.get(id) === source.revision) this.due.delete(id);
      this.told.set(id, status);
      this.known.set(id, status);
    },
  };

  quiet(panes: readonly HerdrPane[], streams: readonly (readonly string[])[]) {
    const expected = panes.map(p => p.pane_id).sort().join(",");
    if (streams.length !== Number(panes.length !== 0) || [...(streams[0] ?? [])].sort().join(",") !== expected)
      this.failures.set("COL-3", `streams ${JSON.stringify(streams)}, herdr lists [${expected}]`);
    if (this.outage && panes.length) this.failures.set("COL-5", "recovered panes never resynced");
    for (const p of panes) {
      if (streams.length && !this.outage && this.told.get(p.pane_id) !== p.agent_status)
        this.failures.set("COL-1", `${p.pane_id} told ${this.told.get(p.pane_id)}, herdr says ${p.agent_status}`);
      if (this.due.has(p.pane_id)) this.failures.set("COL-4", `no onStatus for ${p.pane_id}'s short-gap finish`);
    }
  }
}

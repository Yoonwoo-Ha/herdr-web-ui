import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { CollectorHerdr, StatusCollectorDeps } from "../../../apps/host/herdr-host/collector.ts";
import { HerdrError, type EventFrame } from "../../../apps/host/herdr/client.ts";
import { Clock } from "./clock.ts";
import { Observations } from "./observations.ts";

export interface Bounds {
  readonly initial: 1 | 2;
  readonly changes: number;
  readonly structure: boolean;
  readonly faults: number;
  readonly ticks: number;
  readonly rest: "idle" | "done";
}
type Handlers = Parameters<StatusCollectorDeps["subscribe"]>[1];
type Packet = { frame: EventFrame; pane?: HerdrPane };
interface Connection {
  id: number;
  types: string[];
  ids: string[];
  started: boolean;
  queue: Packet[];
  callbacks: Handlers;
}
type Choice = { label: string; run: () => void };
const pane = (id: string): HerdrPane => ({
  pane_id: id, workspace_id: "w", tab_id: "t", terminal_id: `term-${id}`,
  agent: "claude", agent_status: "working", focused: false, revision: 0,
});

export class FakeHerdr {
  readonly seen = new Observations();
  readonly clock = new Clock();
  readonly connections = new Set<Connection>();
  private serial = 0;
  panes: HerdrPane[];
  private changes = 0;
  private structured = false;
  private faults = 0;
  private ticks = 0;
  refusalOutsideBound = false;
  private request?: {
    asked: number;
    stream?: number | undefined;
    images: HerdrPane[][];
    answer: (value: { panes: HerdrPane[] }) => void;
  } | undefined;

  constructor(readonly bounds: Bounds) {
    this.panes = bounds.initial === 1 ? [pane("p")] : [pane("p"), pane("q")];
  }

  readonly deps: CollectorHerdr & Partial<StatusCollectorDeps> = {
    subscribe: (subs, callbacks) => {
      const c: Connection = {
        id: ++this.serial, types: subs.map(s => s.type),
        ids: subs.flatMap(s => s.type === "pane.agent_status_changed" && s.pane_id ? [s.pane_id] : []),
        started: false, callbacks, queue: [],
      };
      this.connections.add(c);
      return { close: () => this.close(c) };
    },
    snapshot: () => new Promise(resolve => {
      if (this.request) throw new Error("overlapping snapshot requests outside the model");
      this.request = { asked: this.seen.step, stream: this.seen.live, images: [this.panes], answer: resolve };
    }),
    debounceMs: 500, replaySettleMs: 150, backstopMs: 60_000,
    reconnectMinMs: 250, reconnectMaxMs: 5000, snapshotRetryMs: 5000,
  };

  private close(c: Connection) {
    this.connections.delete(c); // unread frames go with the connection; local close has no callback
    if (this.seen.live === c.id) this.seen.live = undefined;
  }

  private start(c: Connection) {
    c.started = true;
    if (c.ids.length) this.seen.live = c.id;
    c.callbacks.onStarted?.();
  }

  startLifecycle() {
    const c = [...this.connections].find(c => c.types.includes("pane.created"));
    if (!c || !c.types.includes("pane.focused") || !c.types.includes("pane.exited")) {
      throw new Error("focus and pane exits must share the lifecycle subscription");
    }
    this.start(c);
  }

  private structure(id: string, open: boolean) {
    this.structured = true;
    this.panes = open ? [...this.panes, pane(id)] : this.panes.filter(p => p.pane_id !== id);
    this.request?.images.push(this.panes);
    const type = open ? "pane.created" : "pane.closed";
    const data = open ? { type: "pane_created", pane: pane(id) } : { type: "pane_closed", pane_id: id };
    for (const c of this.connections) if (c.started && c.types.includes(type))
      c.queue.push({ frame: { event: type, data } });
  }

  private change(before: HerdrPane) {
    const p = { ...before, revision: before.revision + 1,
      agent_status: before.agent_status === "working" ? this.bounds.rest : "working" };
    this.changes++;
    this.panes = this.panes.map(old => old === before ? p : old);
    this.request?.images.push(this.panes);
    const listeners = [...this.connections].filter(c => c.started && c.ids.includes(p.pane_id));
    this.seen.changed(p, listeners.length !== 0);
    for (const c of listeners) c.queue.push({ pane: p, frame: { event: "pane.agent_status_changed",
      data: { pane_id: p.pane_id, agent_status: p.agent_status, agent: p.agent } } });
  }

  choices(): Choice[] {
    const out: Choice[] = [];
    let pending = this.request !== undefined;
    let needsRefusal = false;
    let queuedStatuses = 0;
    const streams: string[][] = [];
    for (const c of this.connections) {
      if (c.started && c.ids.length) {
        streams.push(c.ids);
        queuedStatuses += c.queue.length;
        if (this.faults < this.bounds.faults) out.push({ label: `lose #${c.id}`, run: () => {
          this.faults++;
          this.close(c);
          this.seen.lost();
          c.callbacks.onClose?.(); // events_lost close without the optional error frame
        } });
      }
      if (!c.started) {
        pending = true;
        if (c.ids.every(id => this.panes.some(p => p.pane_id === id))) {
          out.push({ label: `start #${c.id} [${c.ids}]`, run: () => this.start(c) });
        } else if (this.faults < this.bounds.faults) {
          out.push({ label: `refuse #${c.id} [${c.ids}]`, run: () => {
            this.faults++;
            c.callbacks.onError?.(new HerdrError("pane_not_found", "collector explorer refusal"));
            this.close(c);
            c.callbacks.onClose?.();
          } });
        } else needsRefusal = true;
      }
      const packet = c.queue[0];
      if (packet) {
        pending = true;
        out.push({ label: `deliver #${c.id} ${packet.frame.event} ${packet.pane?.pane_id ?? ""}:${packet.pane?.agent_status ?? ""}`, run: () => {
          c.queue.shift();
          this.seen.event = packet.pane;
          c.callbacks.onEvent(packet.frame);
          this.seen.event = undefined;
        } });
      }
    }
    const req = this.request;
    if (req && queuedStatuses <= 1) {
      for (const panes of req.images) out.push({
        label: `answer ask@${req.asked} [${panes.map(p => `${p.pane_id}:${p.agent_status}/${p.revision}`)}]`,
        run: () => {
          this.request = undefined;
          this.seen.reading = { asked: req.asked, stream: req.stream, panes };
          req.answer({ panes });
        },
      });
    }
    const timer = this.clock.next(this.bounds.ticks - this.ticks);
    if (timer) {
      if (!timer.periodic) pending = true;
      out.push({ label: timer.label, run: () => { if (timer.periodic) this.ticks++; timer.run(); } });
    }
    if (!pending) this.seen.quiet(this.panes, streams);
    if (this.changes < this.bounds.changes) for (const p of this.panes)
      out.push({ label: `change ${p.pane_id} from ${p.agent_status}`, run: () => this.change(p) });
    if (this.bounds.structure && !this.structured) {
      if (this.panes.length === 1) out.push({ label: "open q", run: () => this.structure("q", true) });
      for (const p of this.panes) out.push({ label: `close ${p.pane_id}`, run: () => this.structure(p.pane_id, false) });
    }
    if (!out.length && pending) {
      if (!needsRefusal) throw new Error("no enabled input for pending collector work");
      this.refusalOutsideBound = true;
    }
    return out;
  }
}

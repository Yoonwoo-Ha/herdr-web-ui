import type { MuxClock, MuxEngine } from "../../../shared/relay-mux-engine.ts";
import { decodeFrame, FrameType } from "../../../shared/relay-mux.ts";
import { Application, peer, type Scenario, type Side, sides, type Step } from "./application.ts";
import { Violation, WireAccount } from "./oracle.ts";

// Separate local clocks; only a socket close deadline is inside the time bound.
class Clock implements MuxClock {
  private time = 0;
  private readonly tasks = new Map<() => void, number>();
  now(): number { return this.time; }
  setTimeout(callback: () => void, ms: number) {
    this.tasks.set(callback, this.time + ms);
    return () => { this.tasks.delete(callback); };
  }
  get closeDeadline(): boolean { return [...this.tasks.values()].includes(5000); }
  tick(): void {
    this.time = 5000;
    for (const [callback, at] of this.tasks) if (at <= this.time) { this.tasks.delete(callback); callback(); }
  }
}

class Port {
  readonly clock = new Clock();
  readonly account = new WireAccount();
  readonly inbox: Uint8Array[] = [];
}

export class Pair {
  private readonly ports = { client: new Port(), server: new Port() };
  private readonly engines: Record<Side, MuxEngine>;
  private readonly app: Application;
  private error?: Error;

  constructor(Class: typeof MuxEngine, scenario: Scenario) {
    this.app = new Application(scenario);
    const cost = (bytes: Uint8Array) => scenario === "pressure"
      ? Math.max(16 * 1024, Math.ceil((bytes.length + 24) / 3) * 4) : bytes.length + 24;
    const make = (side: Side) => {
      const port = this.ports[side];
      return new Class({
        role: side, clock: port.clock, outboundWireByteLength: cost, routingOverhead: 0,
        maxWireMessageBytes: 32 * 1024, requestTimeoutMs: () => 0,
        close: () => {}, onClose: error => { this.error ??= error; },
        onHttp: stream => this.app.onHttp(stream), onWs: stream => this.app.onWs(stream),
        send: async bytes => {
          // pump catches a thrown observer error as carrier loss. Keep the original failure.
          try {
            const frame = decodeFrame(bytes);
            if (frame.type === FrameType.SESSION_ERROR) throw new Error(`session failed: ${frame.payload.message}`);
            port.account.submitted(frame, cost(bytes));
            port.account.check(this.engines[side], this.app.streams(side));
          } catch (error) {
            if (!(error instanceof Error)) throw error;
            this.error ??= error;
          }
          this.ports[peer(side)].inbox.push(bytes);
        },
      });
    };
    this.engines = { client: make("client"), server: make("server") };
    for (const engine of Object.values(this.engines)) engine.authenticate("0123456789abcdef");
    this.app.open(this.engines.client);
  }

  private delivery(side: Side): Step | undefined {
    const port = this.ports[side];
    const bytes = port.inbox[0];
    if (!bytes) return undefined;
    return { side, label: `receive ${bytes[1]} #${new DataView(bytes.buffer, bytes.byteOffset).getUint32(4)}`, run: () => {
      port.inbox.shift();
      port.account.arriving(decodeFrame(bytes), this.app.streams(side));
      this.engines[side].receive(bytes);
    } };
  }
  choices(setup: boolean): Step[] {
    const steps: Step[] = [];
    for (const side of sides) {
      if (!setup) steps.push(...this.app.choices(side));
      const delivery = this.delivery(side);
      if (delivery) steps.push(delivery);
      const clock = this.ports[side].clock;
      if (!setup && this.app.scenario === "timeout" && !this.app.timedOut && clock.closeDeadline) {
        steps.push({ side, label: "fire close deadline", run: () => { this.app.timedOut = true; clock.tick(); } });
      }
    }
    return steps;
  }
  async settle(): Promise<void> {
    // A task boundary, not N guesses at promise depth: drains both pumps, body pull and app callbacks.
    await new Promise<void>(resolve => setImmediate(resolve));
    if (this.error) throw this.error;
    for (const side of sides) {
      const engine = this.engines[side];
      if (!engine.senderIdle || !engine.active) throw new Error(`${side} pump failed to settle (${engine.failureCode})`);
      this.ports[side].account.check(engine, this.app.streams(side));
      this.ports[side].account.settled();
      this.app.settled(side);
    }
  }
  finish(): void {
    this.app.finish();
    for (const port of Object.values(this.ports)) {
      port.account.finish();
      if (!this.app.timedOut && port.clock.closeDeadline) throw new Violation("Progress", "5 s close timer survived clean finish");
    }
  }
}

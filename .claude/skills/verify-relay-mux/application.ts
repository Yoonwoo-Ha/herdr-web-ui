import type { HttpStream, MuxEngine, WsStream } from "../../../shared/relay-mux-engine.ts";
import { Violation } from "./oracle.ts";

export type Scenario = "http" | "ws" | "mixed" | "stop" | "reset" | "timeout" | "pressure" | "credit" | "ws-window";
export type Side = "client" | "server";
export const sides = ["client", "server"] as const;
export const peer = (side: Side): Side => side === "client" ? "server" : "client";
export type Step = { readonly side: Side; readonly label: string; readonly run: () => void };
export type Stream = HttpStream | WsStream;

// The app owns the next producer operation, one outstanding read and its close notifications.
// No code in these choices changes stream state except by invoking the public API.
class Actor {
  http?: HttpStream;
  ws?: WsStream;
  reader?: ReadableStreamDefaultReader<Uint8Array>;
  reading = false;
  eof = false;
  writes = 0;
  bytesRead = 0;
  wsWrites = 0;
  closing = false;
  messages = 0;
  wsBytes = 0;
  closeCalls = 0;
  clean = false;
  error: unknown;
  releaseCleanup?: () => void;

  attachHttp(stream: HttpStream): void {
    this.http = stream;
    this.reader = stream.body.getReader();
  }
  attachWs(stream: WsStream): void {
    this.ws = stream;
    stream.onClose = (event) => { this.closeCalls++; this.clean = event.clean; };
  }
  read(): void {
    if (!this.reader) throw new Error("missing reader");
    this.reading = true;
    void this.reader.read().then((result) => {
      this.reading = false;
      if (result.done) this.eof = true;
      else this.bytesRead += result.value.length;
    }, (error: unknown) => { this.error = error; this.reading = false; });
  }
  acceptMessage(): void {
    const ws = this.ws;
    if (!ws) throw new Error("missing socket");
    ws.onMessage = (data) => {
      this.messages++;
      this.wsBytes += data.length;
      ws.onMessage = undefined;
    };
  }
}

export class Application {
  readonly actors = { client: new Actor(), server: new Actor() };
  timedOut = false;
  reset = false;
  constructor(readonly scenario: Scenario) {}

  open(client: MuxEngine): void {
    if (!["ws", "timeout", "ws-window"].includes(this.scenario)) {
      const upload = this.scenario === "stop";
      this.actors.client.attachHttp(client.openHttp({
        method: upload ? "POST" : "GET", body: upload ? "stream" : "none", headers: [], target: "/file",
      }));
    }
    if (["ws", "mixed", "pressure", "timeout", "ws-window"].includes(this.scenario)) {
      this.actors.client.attachWs(client.openWs({ target: "/ws", headers: [], protocols: [] }));
    }
  }
  onHttp(stream: HttpStream): void {
    this.actors.server.attachHttp(stream);
    if (this.scenario === "reset") {
      stream.onDispose = () => new Promise<void>(resolve => { this.actors.server.releaseCleanup = resolve; });
    }
    if (this.scenario === "stop") stream.accept();
    stream.headers(200);
  }
  onWs(stream: WsStream): void { this.actors.server.attachWs(stream); stream.accept(); }
  streams(side: Side): Stream[] {
    const { http, ws } = this.actors[side];
    return [...(http ? [http] : []), ...(ws ? [ws] : [])];
  }
  private httpSize(index: number): number {
    // A single real write fragments at the real frame cap.
    return index === 0 && (this.scenario === "credit" || this.scenario === "pressure") ? 320 * 1024 + 1 : index + 1;
  }
  private get wsCount(): number { return this.scenario === "ws-window" ? 2 : 1; }
  private wsSize(side: Side, index: number): number {
    if (this.scenario === "ws-window" && index === 0) return 1024 * 1024;
    return this.scenario === "pressure" && side === "server" ? 128 * 1024 : 2;
  }

  choices(side: Side): Step[] {
    const a = this.actors[side];
    const { http, ws } = a;
    const steps: Step[] = [];
    const add = (label: string, run: () => void) => steps.push({ side, label, run });
    const release = a.releaseCleanup;
    if (release) add("finish HTTP cleanup", () => { a.releaseCleanup = undefined; release(); });
    if (http && !http.cancelled) {
      const producer = side === "server" || this.scenario === "stop";
      if (producer && http.live && !http.endQueued && !(side === "client" && http.stopped)) {
        if (a.writes < 2) add(`write HTTP ${a.writes + 1}`, () => {
          void http.write(new Uint8Array(this.httpSize(a.writes++))).catch((error: unknown) => {
            if (!http.cancelled && !(side === "client" && http.stopped)) a.error = error;
          });
        });
        else add("end HTTP", () => http.end());
      }
      if ((side === "client" || this.scenario === "stop") && !a.reading && !a.eof && !a.error
        && !(side === "server" && http.stopped)) add("read HTTP", () => a.read());
      if (side === "server" && this.scenario === "stop" && !http.endedIn && !http.stopped) {
        add("stop upload", () => http.stopRequest());
      }
      if (this.scenario === "reset" && side === "client" && http.live && !this.reset) {
        add("reset HTTP", () => { this.reset = true; http.reset(); });
      }
    }
    if (ws?.live) {
      if (ws.accepted && a.wsWrites < this.wsCount && !ws.endedOut && !ws.endedIn) add(`write WS ${a.wsWrites + 1}`, () => {
        ws.send(new Uint8Array(this.wsSize(side, a.wsWrites++)));
      });
      if (a.messages < this.wsCount && !ws.onMessage) add("accept WS message", () => a.acceptMessage());
      // Allow a close to cross an unread message, but never cut off the other producer.
      const firstBytes = this.wsCount === 2 ? this.wsSize(peer(side), 0) : 0;
      if (side === "client" && a.wsWrites === this.wsCount && ws.received > BigInt(firstBytes) && !ws.endedOut && !a.closing) {
        add("close WS", () => { a.closing = true; ws.close(); });
      }
    }
    return steps;
  }

  settled(side: Side): void {
    const a = this.actors[side];
    if (a.releaseCleanup && a.http?.retired) throw new Violation("ReservationBalance", `${side} retired before app cleanup completed`);
    if (a.error && !a.http?.cancelled && !(side === "server" && a.http?.stopped)) {
      throw new Violation("Progress", `${side} body operation failed: ${String(a.error)}`);
    }
    if (a.http && a.http.consumed !== BigInt(a.bytesRead) || a.ws && a.ws.consumed !== BigInt(a.wsBytes)) {
      throw new Violation("CreditRespected", `${side} consumption differs from body reads or accepted WS messages`);
    }
  }

  finish(): void {
    for (const side of sides) {
      const a = this.actors[side];
      const other = this.actors[peer(side)];
      for (const stream of this.streams(side)) {
        if (!stream.retired || !stream.endedIn || !stream.endedOut) {
          throw new Violation("Progress", `${side} #${stream.id}: no enabled step, stream not finished`);
        }
      }
      if (a.http && !this.reset) {
        if (a.http.cancelled) throw new Violation("Progress", `${side} unexpectedly reset HTTP`);
        if (side === "client" && (!a.eof || a.bytesRead !== this.httpSize(0) + this.httpSize(1))) {
          throw new Violation("Progress", `HTTP response ended with ${a.bytesRead} bytes, eof=${a.eof}`);
        }
        if (side === "server" && this.scenario === "stop" && !a.http.stopped
          && (!a.eof || a.bytesRead !== 3)) throw new Violation("Progress", "incomplete unstopped upload");
      }
      const expected = this.wsSize(peer(side), 0) + (this.wsCount === 2 ? this.wsSize(peer(side), 1) : 0);
      if (a.ws && (a.closeCalls !== 1 || !this.timedOut && (!a.clean || other.wsWrites !== this.wsCount
        || a.messages !== this.wsCount || a.wsBytes !== expected))) {
        throw new Violation("Progress", `${side} WS close=${a.closeCalls} clean=${a.clean} delivered=${a.wsBytes}`);
      }
    }
  }
}

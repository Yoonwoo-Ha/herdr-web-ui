import type { MuxEngine } from "../../../shared/relay-mux-engine.ts";
import { FrameType, type MuxFrame } from "../../../shared/relay-mux.ts";
import type { Stream } from "./application.ts";

export type Rule = "CreditRespected" | "FlightCaps" | "ReceiptSymmetry" | "Progress" | "ReservationBalance";
export class Violation extends Error {
  constructor(readonly rule: Rule, why: string) { super(why); }
}

// Traffic classes for this workload's /file and /ws routes, independently of select()/fits().
function traffic(frame: MuxFrame) {
  switch (frame.type) {
    case FrameType.HTTP_OPEN: case FrameType.HTTP_DATA: case FrameType.HTTP_HEADERS:
    case FrameType.HTTP_END: case FrameType.HTTP_ACCEPT: return "bulk";
    case FrameType.WS_OPEN: case FrameType.WS_ACCEPT: case FrameType.WS_DATA: return "interactive";
    case FrameType.CREDIT: case FrameType.WS_CLOSE: case FrameType.RESET: case FrameType.HTTP_STOP_REQUEST: return "control";
    default: throw new Error(`unexpected workload frame ${frame.type}`);
  }
}

// One endpoint's view of the wire, independent of when its send promise resolves or its streams retire.
export class WireAccount {
  private readonly log: { traffic: ReturnType<typeof traffic>; wire: number }[] = [];
  private received = 0n;
  private through = 0;
  private reported = 0n;
  private readonly sentData = new Map<number, bigint>();
  private readonly credit = new Map<number, bigint>();
  private readonly grants = new Map<number, bigint>();
  private readonly inbound = new Map<number, bigint>();
  submitted(frame: MuxFrame, wire: number): void {
    if (frame.type === FrameType.RECEIVED) {
      if (frame.payload !== this.received || frame.payload <= this.reported) {
        throw new Violation("ReceiptSymmetry", `sent RECEIVED(${frame.payload}) after ${this.received} counted arrivals`);
      }
      this.reported = frame.payload;
      return;
    }
    this.log.push({ traffic: traffic(frame), wire });
    const size = frame.type === FrameType.HTTP_DATA ? frame.payload.length
      : frame.type === FrameType.WS_DATA ? frame.payload.data.length : 0;
    if (size) this.sentData.set(frame.stream_id, (this.sentData.get(frame.stream_id) ?? 0n) + BigInt(size));
    if (frame.type === FrameType.CREDIT) this.grants.set(frame.stream_id, frame.payload);
  }
  arriving(frame: MuxFrame, streams: readonly Stream[]): void {
    if (frame.type === FrameType.RECEIVED) {
      if (frame.payload > BigInt(this.log.length)) throw new Violation("ReceiptSymmetry", "receipt exceeds wire submissions");
      this.through = Math.max(this.through, Number(frame.payload));
      return;
    }
    this.received++;
    const stream = streams.find(s => s.id === frame.stream_id && s.live);
    if (!stream) return; // crossed retirement: counted for flight, ignored at stream level
    if (frame.type === FrameType.CREDIT) this.credit.set(frame.stream_id, frame.payload);
    if (frame.type === FrameType.HTTP_DATA || frame.type === FrameType.WS_DATA) {
      const bytes = frame.type === FrameType.HTTP_DATA ? frame.payload.length : frame.payload.data.length;
      const next = (this.inbound.get(frame.stream_id) ?? 0n) + BigInt(bytes);
      if (next - (this.grants.get(frame.stream_id) ?? 0n) > BigInt(stream.receiveWindow)) {
        throw new Violation("CreditRespected", `arrival on #${stream.id} exceeds granted credit`);
      }
      this.inbound.set(frame.stream_id, next);
    }
  }
  check(engine: MuxEngine, streams: readonly Stream[]): void {
    const s = engine.stats;
    let reservation = 0;
    for (const stream of streams) {
      const bytes = stream.retired ? 0 : ("body" in stream ? 320 : 1024) * 1024;
      if (stream.reservation !== bytes) throw new Violation("ReservationBalance", `#${stream.id} holds ${stream.reservation}, expected ${bytes}`);
      reservation += bytes;
      if (stream.id === undefined) continue;
      const sent = this.sentData.get(stream.id) ?? 0n;
      const credit = this.credit.get(stream.id) ?? 0n;
      if (stream.sent !== sent || stream.peerConsumed !== credit || credit > sent || sent - credit > BigInt(stream.sendWindow)
        || sent - credit > BigInt(("body" in stream ? 320 : 1024) * 1024) || stream.granted !== (this.grants.get(stream.id) ?? 0n)
        || stream.received !== (this.inbound.get(stream.id) ?? 0n) || stream.granted > stream.consumed) {
        throw new Violation("CreditRespected", `#${stream.id}: DATA=${sent}, peer credit=${credit}, window=${stream.sendWindow}`);
      }
    }
    if (reservation !== s.reservedBytes || s.streams !== streams.filter(stream => !stream.retired).length) {
      throw new Violation("ReservationBalance", `holds ${s.reservedBytes} bytes for ${s.streams} streams, expected ${reservation}`);
    }
    let ordinary = 0, bulk = 0, control = 0;
    for (const entry of this.log.slice(this.through)) {
      if (entry.traffic === "control") control += entry.wire;
      else {
        ordinary += entry.wire;
        if (entry.traffic === "bulk") bulk += entry.wire;
      }
    }
    if (bulk > 384 * 1024 || ordinary > 408 * 1024 || control > 16 * 1024 || ordinary + control > 424 * 1024) {
      throw new Violation("FlightCaps", `protected bytes: bulk=${bulk} ordinary=${ordinary} control=${control}`);
    }
    if (s.submitted !== BigInt(this.log.length) || s.receivedFrames !== this.received || s.acknowledged !== BigInt(this.through)
      || s.ordinaryFlightBytes !== ordinary || s.bulkFlightBytes !== bulk || s.controlFlightBytes !== control) {
      throw new Violation("ReceiptSymmetry", `wire submitted/received/acked=${this.log.length}/${this.received}/${this.through}, engine=${s.submitted}/${s.receivedFrames}/${s.acknowledged}; flight expected ${ordinary}/${bulk}/${control}, got ${s.ordinaryFlightBytes}/${s.bulkFlightBytes}/${s.controlFlightBytes}`);
    }
  }
  finish(): void {
    if (this.through !== this.log.length) throw new Violation("ReceiptSymmetry", `${this.log.length - this.through} frames never acknowledged`);
  }
  settled(): void {
    if (this.reported !== this.received) throw new Violation("Progress", `idle pump owes RECEIVED(${this.received}); last reported ${this.reported}`);
  }
}

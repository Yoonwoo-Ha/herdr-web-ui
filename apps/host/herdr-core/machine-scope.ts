import { type ChannelHandlers, HcConnection, type HcConnectionOptions, HcError, type HcStreamMethod, type HcTransport } from "../../../packages/hc/connection.ts";
import type { HcMethod, HcMethods } from "../../../packages/hc/hc-api.generated.ts";
import { isRecord } from "../../../packages/hc/record.ts";
import { statusTimeSupported } from "../../../packages/hc/snapshot.ts";
import { EVENT_LINE_BYTES } from "../../../packages/hc/event-stream.ts";

/**
 * herdr-core seen from one of the other machines its core reaches (`hc machine add lab`), for the
 * server that shows that machine as a PC of its own (machine-entry.ts). The core lists and reports
 * that machine's terminals as `lab/t3` beside its own `t3`, and reads its documents with `on`; through
 * this connection they are that machine's own again: only `lab/…` terminals, without the prefix, and
 * its own documents, so the adapter and the attach run unchanged, as they would on that machine.
 * Every address goes back to hc under the machine's permanent id (`<id>/t3`, which hc takes as it
 * takes the name), and a new terminal or document is made `on` that id: a name can be given to
 * another machine (`hc machine rename`), the id cannot, so no call reaches another machine. hc still
 * lists and reports terminals by name: each call first checks the name still names this id.
 */

export class MachineScopedConnection extends HcConnection {
  private readonly prefix: string;
  /** the check under way, which calls made meanwhile share: none is kept past its answer, so a rename is heard at the next call */
  private verifying: Promise<boolean> | null = null;

  constructor(spawn: () => HcTransport, readonly machine: string, readonly id: string, options: HcConnectionOptions = {}) {
    super(spawn, options);
    this.prefix = `${machine}/`;
  }

  override async call<M extends HcMethod>(method: M, params: HcMethods[M]["params"], timeoutMs?: number, cancel?: AbortSignal, beforeWrite?: () => void, confirmWrite?: () => Promise<void>): Promise<HcMethods[M]["result"]> {
    const timed = method !== "machine.list" && await this.stillThis(timeoutMs);
    const result = await super.call(method, this.scoped(method, params), timeoutMs, cancel, beforeWrite, confirmWrite);
    return this.mine(method, result, timed);
  }

  override async open<M extends HcStreamMethod>(method: M, params: HcMethods[M]["params"], handlers: ChannelHandlers, timeoutMs?: number, beforeWrite?: () => void) {
    const timed = await this.stillThis(timeoutMs);
    const heard = method === "events.subscribe" ? { ...handlers, onData: this.eventLines(handlers.onData, timed) } : handlers;
    const opened = await super.open(method, this.scoped(method, params), heard, timeoutMs, beforeWrite);
    return { ...opened, result: this.mine(method, opened.result, timed) };
  }

  private async stillThis(timeoutMs?: number): Promise<boolean> {
    if (this.verifying !== null) return this.verifying;
    const check = (async () => {
      const [hello, { machines }] = await Promise.all([this.hello(), super.call("machine.list", {}, timeoutMs)]);
      const machine = machines.find((machine) => machine.name === this.machine && machine.id === this.id);
      // Old hubs update the cached remote status but leave behind its previous timestamp.
      if (machine) return statusTimeSupported(hello.version) && statusTimeSupported(machine.version);
      throw new HcError("closed", `herdr-core no longer calls this machine ${this.machine}: it was renamed or removed`);
    })();
    this.verifying = check;
    try {
      return await check;
    } finally {
      if (this.verifying === check) this.verifying = null;
    }
  }

  address(local: string): string {
    return `${this.id}/${local}`;
  }

  local(address: string): string | null {
    return address.startsWith(this.prefix) ? address.slice(this.prefix.length) : null;
  }

  private scoped<P>(method: string, params: P): P {
    const out: Record<string, unknown> = { ...(params as Record<string, unknown>) };
    for (const key of ["terminal", "parent", "children_of"]) {
      if (typeof out[key] === "string") out[key] = this.address(out[key]);
    }
    // what is made or read without a terminal is this machine's: its terminals, its documents, the programs it runs
    if (method === "terminal.run" || method === "doc.get" || method === "doc.set" || method === "machine.exec") out["on"] = this.id;
    return out as P;
  }

  private record(value: unknown, timed: boolean): unknown {
    if (!isRecord(value)) return value;
    if (typeof value["address"] !== "string") {
      if (timed || !("status_ms" in value)) return value;
      const { status_ms: _time, ...rest } = value;
      return rest;
    }
    const address = this.local(value["address"]);
    if (address === null) return null;
    const { parent, status_ms, ...rest } = value;
    const local = typeof parent === "string" ? this.local(parent) : null;
    return { ...rest, address, ...(timed && status_ms !== undefined ? { status_ms } : {}), ...(local === null ? { parent: null } : { parent: local }) };
  }

  private mine<R>(method: string, result: R, timed: boolean): R {
    if (!isRecord(result)) return result;
    if (Array.isArray(result["terminals"])) {
      // the core's own machine list is the server's business, not this machine's
      const { machines: _machines, ...rest } = result;
      return { ...rest, terminals: result["terminals"].map((terminal) => this.record(terminal, timed)).filter((terminal) => terminal !== null) } as R;
    }
    if (method === "terminal.get" || method === "terminal.run") return this.record(result, timed) as R;
    return result;
  }

  /** hc's event stream (one JSON line each) with only this machine's events, as this machine tells them. */
  private eventLines(onData: (payload: Uint8Array) => void, timed: boolean): (payload: Uint8Array) => void {
    const decoder = new TextDecoder();
    const encoder = new TextEncoder();
    let pending = "";
    return (payload) => {
      pending += decoder.decode(payload, { stream: true });
      if (pending.length > EVENT_LINE_BYTES && !pending.includes("\n")) { onData(encoder.encode(pending)); pending = ""; return; }
      const lines = pending.split("\n");
      pending = lines.pop()!;
      const kept = lines.flatMap((line) => {
        const event = this.event(line, timed);
        return event === null ? [] : [event];
      });
      if (kept.length > 0) onData(encoder.encode(`${kept.join("\n")}\n`));
    };
  }

  private event(line: string, timed: boolean): string | null {
    let message: unknown;
    try { message = JSON.parse(line); } catch { return line; }
    // anything but an event (`missed`) is about the stream itself
    if (!isRecord(message) || message["method"] !== "event" || !isRecord(message["params"])) return line;
    const { terminal, machine, data, ...params } = message["params"];
    let own: Record<string, unknown>;
    if (typeof terminal === "string") {
      const local = this.local(terminal);
      if (local === null) return null;
      own = { ...params, terminal: local };
    } else if (machine === this.machine) {
      // a document of this machine's: told as one of its own
      own = params;
    } else {
      // the core's own, or another machine's
      return null;
    }
    if (data !== undefined) {
      const record = this.record(data, timed);
      // a record of another machine's terminal under this one's event is none of this machine's
      if (record === null) return null;
      own["data"] = record;
    }
    return JSON.stringify({ ...message, params: own });
  }
}

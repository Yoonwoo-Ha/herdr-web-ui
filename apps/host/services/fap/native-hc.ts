import { HcConnection, HcError, HcReplyError, type Channel, type ChannelHandlers, type HcStreamMethod, type HcTransport } from "../../../../packages/hc/connection.ts";
import type { AttachResult, EventsSubscribeParams, HcMethod, HcMethods, SubscribeResult, TerminalAttachParams } from "../../../../packages/hc/hc-api.generated.ts";
import { nativeEnabled, loadNativeModule } from "./native-sdk.ts";

type Frame = { kind: "data"; bytes: Uint8Array } | { kind: "resize"; cols: number; rows: number };
interface Stream {
  readonly closed: Promise<Record<string, unknown> | null>;
  close(): Promise<void>;
}
interface Attached extends Stream {
  result: AttachResult;
  frames: AsyncIterable<Frame>;
  write(data: string | Uint8Array): void;
  answer(data: Uint8Array): void;
  resize(cols: number, rows: number): void;
  focus(focused: boolean): void;
  facts(display: Record<string, unknown>): void;
}
interface LocalCore {
  hello: { core: { id: string }; features: string[] };
  call<M extends HcMethod>(method: M, params: HcMethods[M]["params"], timeoutMs?: number): Promise<HcMethods[M]["result"]>;
  attach(params: TerminalAttachParams): Promise<Attached>;
  subscribe(filter: EventsSubscribeParams): Promise<Stream & { snapshot: SubscribeResult; events: AsyncIterable<unknown> }>;
  close(): void;
}
type Connect = (endpoint: string) => Promise<LocalCore>;

const connect: Connect = async endpoint => {
  const mod = await loadNativeModule("hc") as { connectHc: Connect };
  return mod.connectHc(endpoint);
};

const encoder = new TextEncoder();
async function* eventsOf(events: AsyncIterable<unknown>): AsyncGenerator<Frame> {
  for await (const event of events) yield { kind: "data", bytes: encoder.encode(JSON.stringify(event) + "\n") };
}

/** Pull the next frame only when the renderer has accepted the last one. */
function streamChannel(client: LocalCore, stream: Stream, frames: AsyncIterable<Frame>, handlers: ChannelHandlers, id: number, view?: Attached): Channel {
  let closed = false;
  let owed = 0;
  let wake: (() => void) | undefined;
  const finish = (reason: Record<string, unknown> | null) => {
    if (closed) return;
    closed = true;
    wake?.();
    handlers.onClose(reason);
  };
  const close = async () => {
    try { await stream.close(); finish(await stream.closed); }
    catch { finish({ reason: "connection_lost" }); }
  };
  void stream.closed.then(() => wake?.());
  let ended = false;
  void stream.closed.then(() => { ended = true; });
  const consume = async () => {
    try {
      for await (const frame of frames) {
        if (closed) return;
        if (frame.kind === "resize") { handlers.onResize?.(frame.cols, frame.rows); continue; }
        if (handlers.credit === "manual") owed += frame.bytes.byteLength;
        handlers.onData(frame.bytes);
        if (owed && !closed && !ended) await new Promise<void>(resolve => { wake = resolve; });
      }
      finish(await stream.closed);
    } catch { await close(); }
  };
  void consume();
  return {
    id, automaticInput: !!view?.result.automatic_input && client.hello.features.includes("automatic_input"),
    creditPerFrame: true,
    write: payload => view?.write(payload),
    writeAutomatic: payload => view?.answer(typeof payload === "string" ? encoder.encode(payload) : payload),
    resize: (cols, rows) => view?.resize(cols, rows),
    focus: focused => view?.focus(focused),
    facts: display => view?.facts(display),
    credit(bytes) { owed = Math.max(0, owed - bytes); if (!owed) { wake?.(); wake = undefined; } },
    async confirmInput() {
      if (!view || closed || ended) return false;
      const row = view.result.terminal;
      try {
        const seen = await client.call("terminal.get", { terminal: row.address });
        return !closed && !ended && seen.state === "live" && seen.address === row.address && seen.created_ms === row.created_ms
          && seen.pid === row.pid && seen.identity === row.identity;
      } catch { return false; }
    },
    close,
  };
}

/** Keep the native startup handshake and cancellation-aware write path. The public socket SDK
 * takes over ordinary calls, event subscriptions and terminal views on the same verified core. */
export class NativeHcConnection extends HcConnection {
  private active: Promise<LocalCore> | undefined;
  private readonly endpoint: string;
  private readonly dial: Connect;
  private readonly revoked: () => boolean;

  constructor(spawn: () => HcTransport, endpoint: string, revoked: () => boolean, dial: Connect = connect) {
    super(spawn, { onEnd: () => this.retire() });
    this.endpoint = endpoint;
    this.dial = dial;
    this.revoked = revoked;
  }

  private retire(connection = this.active) {
    if (connection && connection === this.active) {
      this.active = undefined;
      void connection.then(client => client.close(), () => undefined);
    }
  }

  private async ready() {
    const host = await super.hello();
    if (this.revoked()) throw new HcError("closed", "This core is no longer served");
    const line = this.active ??= this.dial(this.endpoint);
    try {
      const client = await line;
      if (line !== this.active || this.revoked() || client.hello.core.id !== host.core.id) throw new Error("The core changed");
      return client;
    } catch {
      this.retire(line);
      throw new HcError("closed", "Could not verify the local HC SDK connection");
    }
  }

  private fail(error: unknown, client: LocalCore): never {
    if (error instanceof Error && error.name === "HcRpcError") {
      const kind = "kind" in error && typeof error.kind === "string" ? error.kind : "error";
      throw new HcReplyError(kind, error.message);
    }
    const line = this.active;
    if (line) void line.then(c => { if (c === client) this.retire(line); }, () => undefined);
    throw new HcError("closed", "The local HC connection was lost");
  }

  override async call<M extends HcMethod>(method: M, params: HcMethods[M]["params"], timeout?: number, cancel?: AbortSignal,
    beforeWrite?: () => void, confirmWrite?: () => Promise<void>): Promise<HcMethods[M]["result"]> {
    // The SDK has no per-request $/cancelRequest or last-moment write confirmation.
    if (cancel || beforeWrite || confirmWrite || method === "hello" || method === "server.restart") {
      return super.call(method, params, timeout, cancel, beforeWrite, confirmWrite);
    }
    // A caller's budget includes the shared handshake. Expiry must not stop another caller's dial.
    const deadline = timeout === undefined ? undefined : performance.now() + timeout;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = () => new HcError("timeout", `hc ${method} timed out`);
    let client: LocalCore;
    try {
      client = timeout === undefined ? await this.ready() : await Promise.race([
        this.ready(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(expired()), timeout); }),
      ]);
    } finally { clearTimeout(timer); }
    const remaining = deadline === undefined ? undefined : deadline - performance.now();
    if (remaining !== undefined && remaining <= 0) throw expired();
    try { return await client.call(method, params, remaining); }
    catch (error) {
      // The pinned SDK expires only this RPC, leaving attached terminals and events alive.
      // Stream opens use different timeout semantics and still retire the connection.
      if (error instanceof Error && error.name === "Error" && error.message === `hc ${method} timed out`) {
        throw new HcError("timeout", error.message);
      }
      return this.fail(error, client);
    }
  }

  override async open<M extends HcStreamMethod>(method: M, params: HcMethods[M]["params"], handlers: ChannelHandlers,
    timeout?: number, beforeWrite?: () => void): Promise<{ result: HcMethods[M]["result"]; channel: Channel }> {
    if (beforeWrite || timeout !== undefined) return super.open(method, params, handlers, timeout, beforeWrite);
    const client = await this.ready();
    try {
      if (method === "terminal.attach" && "terminal" in params && "cols" in params) {
        const view = await client.attach({ ...params, observe: params.observe === true });
        return { result: view.result, channel: streamChannel(client, view, view.frames, handlers, view.result.channel, view) };
      }
      const feed = await client.subscribe(params as EventsSubscribeParams);
      if (!feed.snapshot.channel) throw new Error("Missing event channel");
      return { result: feed.snapshot, channel: streamChannel(client, feed, eventsOf(feed.events), handlers, feed.snapshot.channel) };
    } catch (error) { return this.fail(error, client); }
  }

  override close() { this.retire(); super.close(); }
}

export function localHcConnection(spawn: () => HcTransport, endpoint: string, revoked: () => boolean) {
  return nativeEnabled() ? new NativeHcConnection(spawn, endpoint, revoked) : new HcConnection(spawn);
}

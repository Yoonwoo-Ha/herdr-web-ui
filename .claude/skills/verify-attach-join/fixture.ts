import type { ServerMessage } from "../../../packages/protocol/protocol.ts";
import { ptyFrameText } from "../../../scripts/pty-frame-text.ts";
import { TERMINAL_ZSTD } from "../../../packages/protocol/terminal-zstd.ts";
import { connectionData } from "../../../apps/host/core/connections.ts";
import type { PtySessionOptions } from "../../../apps/host/pty/session.ts";
import { OUTPUT_HIGH_BYTES } from "../../../apps/host/terminal/output-window.ts";
import { Clock, type compile } from "./load.ts";

export type Id = "A" | "B";
export type Backend = "hc" | "cli";
export const header = "STATIONARY-TITLE";
export const screen = `\x1b[2J\x1b[H${header}\x1b[?9001l`;
// Only row two changes. The title is still on the terminal but drops out of a 128 KiB tail.
export const changes = "\x1b[2;1Hx".repeat(19_000);
const pane = "p";
export const turn = () => new Promise<void>(resolve => setImmediate(resolve));

function viewer(readOnly: boolean) {
  const frames: ServerMessage[] = [];
  const decode = ptyFrameText();
  return {
    data: connectionData({ readOnly, deviceId: undefined }), readyState: WebSocket.OPEN,
    buffered: 0, frames,
    getBufferedAmount() { return this.buffered; },
    send(text: string) {
      const frame: ServerMessage = JSON.parse(text);
      frames.push(frame.type === "pty-data" ? { ...frame, data: decode(frame) } : frame);
      return this.buffered ? -1 : text.length;
    },
    close() { throw new Error("fixture socket closed"); },
  };
}

export function fixture(load: ReturnType<typeof compile>, backend: Backend, watch = true) {
  const clock = new Clock();
  const viewers = { A: viewer(false), B: viewer(watch) };
  const starts: string[] = [], resizes: string[] = [];
  const errors: unknown[] = [];
  const active = new Set<object>();
  let maximum = 0, failed = 0, failNext = false, paused = false;
  let session: { data(text: string): void; exit(code: number): void } | undefined;
  const observers = new Set<(bytes: Uint8Array) => void>();
  // A viewer may arrive after a resize but before X. Its screen is still blank.
  let lastPaint = "\x1b[2J\x1b[H\x1b[?9001l";
  let observed = 0;
  let lookup = Promise.withResolvers<void>();
  const start = (cols: number, rows: number) => {
    if (failNext) {
      failNext = false;
      failed++;
      throw new Error("fixture spawn failure");
    }
    starts.push(`${cols}x${rows}`);
    const token = {};
    active.add(token);
    maximum = Math.max(maximum, active.size);
    return () => active.delete(token);
  };
  const resize = (cols: number, rows: number) => { resizes.push(`${cols}x${rows}`); };
  class Pty {
    readonly gone = Promise.withResolvers<void>();
    readonly exited = this.gone.promise;
    readonly retire: () => void;
    constructor(private options: PtySessionOptions) {
      this.retire = start(options.cols, options.rows);
      session = { data: options.onData, exit: code => { this.kill(); options.onExit(code); } };
    }
    resize = resize;
    winch() { clock.set(() => this.options.onData(screen), 1); }
    pause() { paused = true; }
    resume() { paused = false; }
    kill() { this.retire(); this.gone.resolve(); }
    leave() { this.kill(); }
  }
  const hc = {
    open(_method: string, grid: { cols: number; rows: number; observe?: boolean }, handlers: { onData(bytes: Uint8Array): void; onClose(): void }) {
      if (grid.observe) {
        if (active.size !== 1) throw new Error("no live screen to observe");
        observed++;
        const paint = Buffer.from(lastPaint);
        observers.add(handlers.onData);
        queueMicrotask(() => { if (observers.has(handlers.onData)) handlers.onData(paint); });
        return Promise.resolve({ channel: { close: async () => { observers.delete(handlers.onData); }, credit() {} } });
      }
      const retire = start(grid.cols, grid.rows);
      session = { data: text => handlers.onData(Buffer.from(text)), exit: () => { retire(); handlers.onClose(); } };
      return Promise.resolve({ channel: { close: async () => { retire(); }, credit() {}, resize, facts() {} } });
    },
  };
  const registry = load(clock, {
    "apps/host/herdr/client.ts": {
      sessionSnapshot: async () => {
        await lookup.promise;
        return { panes: [{ pane_id: pane, terminal_id: "term", grid: { cols: 90, rows: 25 } }], layouts: [] };
      },
      checkedHerdrSocket: () => "/fixture/never-opened", herdrSocketPath: () => "/fixture/never-opened",
    },
    "apps/host/herdr-core/runtime.ts": { hcBin: () => "/fixture/hc", hcMachine: () => null, coreConnection: () => hc },
    "apps/host/runtime/capabilities.ts": { capabilities: () => ({ attach: backend }) },
    "apps/host/herdr/terminal-select.ts": { herdrTerminalAttach: (options: PtySessionOptions) => new Pty(options) },
  })({
    options: {}, clients: new Set(Object.values(viewers)), stopped: () => false, terminalAttach: async () => true,
    holdFor: 100, heldRetry: 3000, retryFor: 20000, relookupFor: 5000,
    holdPending() {}, holdPendingPane() {}, attached() {}, inputReady() {},
    end(_client, reason) { throw new Error(`unexpected termination: ${reason}`); },
  });
  const frames = registry.terminalFrames;
  return {
    viewers, starts, resizes, clock, errors, registry,
    get maximum() { return maximum; }, get failed() { return failed; }, get paused() { return paused; },
    get observed() { return observed; },
    fail() { failNext = true; },
    resolve() { lookup.resolve(); },
    join(id: Id, compress?: Id) {
      void frames.attach(viewers[id], { type: "attach", pane_id: pane, cols: id === "A" ? 80 : 32,
        rows: id === "A" ? 24 : 12, keep_size: id === "B" && !watch, flow_control: "ack",
        ...(id === compress ? { compress: TERMINAL_ZSTD } : {}) }).catch(error => errors.push(error));
    },
    detach(id: Id) { frames.detach(viewers[id], { type: "detach", pane_id: pane }); },
    resize(id: Id) {
      void frames.resize(viewers[id], { type: "resize", pane_id: pane, cols: 66, rows: 33 }).catch(error => errors.push(error));
    },
    data(text: string) {
      if (!session || !active.size) throw new Error("output without live session");
      if (text === screen) lastPaint = screen;
      if (text === changes) lastPaint = screen.replace(header, header + "\x1b[2;1Hx");
      session.data(text);
      for (const receive of observers) receive(Buffer.from(text));
    },
    exit(displaced = false) {
      if (!session) throw new Error("no session");
      lookup = Promise.withResolvers<void>();
      if (displaced) session.data("\x1b[?1049l\x1b[?25h\x1b[0 qherdr: server shut down: terminal attach taken over\r\n");
      session.exit(displaced ? 1 : 0);
    },
    pressure() { viewers.A.buffered = OUTPUT_HIGH_BYTES; registry.drainOutput(viewers.A); },
    ack() {
      const flow = viewers.A.frames.filter(frame => frame.type === "pty-data").at(-1)?.flow;
      if (!flow) throw new Error("nothing to acknowledge");
      viewers.A.buffered = 0;
      frames["pty-ack"](viewers.A, { type: "pty-ack", pane_id: pane, ...flow });
    },
  };
}
export type Fixture = ReturnType<typeof fixture>;

/**
 * A real libghostty screen standing in for the pane's server side, a manual clock (the `ReadTimers` shape secretScreen.ts
 * reads) and a frame pump, for the echo predictor's tests. Bytes reach the screen only when a test writes them, so an
 * echo arrives exactly as late as the test says. `server` receives live output and parses it at once; `arrive` receives it
 * and `parse` parses what arrived later, as the write queue does; `replay` is an attach's replay of old output.
 */
import { GhosttyVt } from "../ghostty/vt.ts";
import type { ReadTimers } from "../secretScreen.ts";
import { EchoPredictor, type PredictionPatch, type PredictiveEcho, type PredictLease, type PredictScreen } from "./predict.ts";
import { SessionLeases, type LeaseTimers, type TypingLease } from "./typingLease.ts";
import type { LeaseWant } from "./leaseDemand.ts";
import type { LeaseClientFrame, LeaseServerFrame } from "../../../../../packages/protocol/typing-lease.ts";

/** bash's prompt as readline draws it: bracketed paste on while the line editor reads the line */
export const PROMPT = "\x1b[?2004h$ ";
/** Enter at that prompt: readline turns bracketed paste off before the command runs */
export const RUN = "\x1b[?2004l\r\n";

/**
 * `advance` runs the timers due on the way; `skip` moves the elapsed clock without running any (a throttled page's timers
 * come late), and `jump` moves only the wall clock (the elapsed one stood still while the page slept).
 */
export function manualClock(): { timers: LeaseTimers & ReadTimers; advance(ms: number): void; skip(ms: number): void; jump(ms: number): void; now(): number; pending(): number } {
  let now = 0;
  let wall = 1_000_000;
  let next = 0;
  const pending = new Map<number, { at: number; run: () => void }>();
  return {
    timers: {
      now: () => now,
      wall: () => wall + now,
      setTimeout: (run, ms) => { const id = ++next; pending.set(id, { at: now + ms, run }); return id; },
      clearTimeout: (id) => { pending.delete(id as number); },
    },
    skip(ms: number): void { now += ms; },
    jump(ms: number): void { wall += ms; },
    pending: () => pending.size,
    advance(ms: number): void {
      const end = now + ms;
      for (;;) {
        let first: [number, { at: number; run: () => void }] | null = null;
        for (const entry of pending) if (entry[1].at <= end && (first === null || entry[1].at < first[1].at)) first = entry;
        if (first === null) break;
        pending.delete(first[0]);
        now = Math.max(now, first[1].at);
        first[1].run();
      }
      now = end;
    },
    now: () => now,
  };
}

export interface Drawn {
  readonly patch: PredictionPatch;
  /** each row as the frame shows it: the server's cells with the predicted ones over them, trailing blanks cut */
  readonly rows: string[];
  readonly cursor: { x: number; y: number };
}

export interface PredictHarness {
  readonly vt: GhosttyVt;
  readonly predictor: EchoPredictor;
  readonly clock: ReturnType<typeof manualClock>;
  /** what the screen and the mount say now: the setting, a view scrolled back, a gate the mount closes, frames asked
   *  for, the rows read (one a decision), and the pane's lifetime (a reset, input this page did not type) */
  readonly state: {
    mode: PredictiveEcho; scrolledBack: boolean; closed: boolean; shared: boolean; frames: number; rowReads: number; lifetime: number;
    /** the terminal has the keyboard's focus */
    focused: boolean;
    /** input this page did not type, another client sizing the pane: the sole-viewer count where no lease is granted */
    typists: number;
    /** input this page sent outside its typing (an input row's Enter, the composer): ends a line with or without a lease */
    untyped: number;
    /** the pane's typing lease, or null where the PC (or a forwarder on the way) grants none */
    lease: PredictLease | null;
  };
  server(bytes: string): void;
  arrive(bytes: string): void;
  parse(): void;
  replay(bytes: string): void;
  type(data: string, predictable?: boolean): void;
  frame(): Drawn;
  /** the server's own rows, as libghostty holds them */
  screen(): string[];
  dispose(): void;
}

export async function predictHarness({ cols = 40, rows = 6, mode = "always" as PredictiveEcho } = {}): Promise<PredictHarness> {
  const vt = await GhosttyVt.create(cols, rows);
  const clock = manualClock();
  const state: PredictHarness["state"] = { mode, scrolledBack: false, closed: false, shared: false, frames: 0, rowReads: 0, lifetime: 0, focused: true, typists: 0, untyped: 0, lease: null };
  let received = 0;
  let parsed = 0;
  let editorEnds = 0;
  let editorStarted = 0;
  const queued: { seq: number; bytes: string }[] = [];
  // bracketed paste switched off and on, as the terminal's parser sees it: a sequence split across writes counts once,
  // in the write that completes it (the tail of the last write carries over)
  let carry = "";
  const write = (bytes: string, seq: number, live = true): void => {
    vt.write(bytes);
    const seen = carry + bytes;
    editorEnds += seen.split("\x1b[?2004l").length - 1;
    if (live && seen.includes("\x1b[?2004h")) editorStarted = seq;
    carry = seen.slice(-7);
    parsed = Math.max(parsed, seq);
  };
  const cells = (y: number) => vt.rowCells(vt.history().scrollback + y);
  const screen: PredictScreen = {
    cursor: () => state.scrolledBack ? null : vt.screenCursor(),
    row: (y) => { state.rowReads++; return cells(y) ?? []; },
    open: () => !state.closed && !vt.alternate() && vt.cursorShown() && !vt.syncOutput(),
    lineEditor: () => vt.modes().bracketedPaste,
    lineEditorEnds: () => editorEnds,
    received: () => received,
    parsed: () => parsed,
    lifetime: () => state.lifetime,
    typists: () => state.typists,
    untyped: () => state.untyped,
    lease: () => state.lease,
    lineEditorStarted: () => editorStarted,
    focused: () => state.focused,
    shared: () => state.shared,
    mode: () => state.mode,
    requestFrame: () => { state.frames++; },
  };
  const predictor = new EchoPredictor(screen, clock.timers);
  const serverRows = (): string[][] => Array.from({ length: vt.rows }, (_, y) =>
    Array.from({ length: vt.cols }, (_, x) => cells(y)?.[x]?.text || " "));
  const text = (grid: string[][]): string[] => grid.map((row) => row.join("").trimEnd());
  return {
    vt, predictor, clock, state,
    server: (bytes) => write(bytes, ++received),
    arrive: (bytes) => { queued.push({ seq: ++received, bytes }); },
    parse: () => { for (const { seq, bytes } of queued.splice(0)) write(bytes, seq); },
    replay: (bytes) => { const seq = ++received; predictor.drop(); write(bytes, seq, false); },
    type: (data, predictable = true) => predictor.typed(data, predictable),
    frame(): Drawn {
      const patch = predictor.frame();
      // the renderer paints the patch in the same draw
      predictor.painted();
      const grid = serverRows();
      for (const [y, row] of patch.rows) for (const cell of row) grid[y]![cell.x] = cell.text;
      const { x, y } = vt.screenCursor();
      return { patch, rows: text(grid), cursor: patch.cursor ?? { x, y } };
    },
    screen: () => text(serverRows()),
    dispose: () => vt.dispose(),
  };
}

/** What a program on the pty answers each key with, as bytes the test hands the screen when it chooses. */
export interface ServerModel {
  readonly prompt: string;
  key(data: string): string;
  /** output nobody typed for (a clock), or "" */
  tick(): string;
}

export const LINE_MAX = 26;

/** bash's readline, as far as the keys typed here go: inserts, Backspace, the arrows, Home, End, Enter, Ctrl+C */
export function readline(prompt = PROMPT): ServerModel {
  let line: string[] = [];
  let cur = 0;
  const rest = (): string => line.slice(cur).join("");
  const insert = (text: string): string => {
    let out = "";
    for (const char of text) {
      if (line.length >= LINE_MAX) return out + "\x07";
      line.splice(cur, 0, char);
      cur++;
      out += char + rest() + "\b".repeat(rest().length);
    }
    return out;
  };
  return {
    prompt,
    key(data) {
      switch (data) {
        case "\x7f": {
          if (cur === 0) return "\x07";
          line.splice(cur - 1, 1);
          cur--;
          return `\b${rest()} ${"\b".repeat(rest().length + 1)}`;
        }
        case "\x1b[D": if (cur === 0) return "\x07"; cur--; return "\b";
        case "\x1b[C": if (cur === line.length) return "\x07"; cur++; return line[cur - 1]!;
        case "\x1b[H": { const back = "\b".repeat(cur); cur = 0; return back; }
        case "\x1b[F": { const ahead = rest(); cur = line.length; return ahead; }
        case "\r": line = []; cur = 0; return `${RUN}${prompt}`;
        case "\x03": line = []; cur = 0; return `^C${RUN}${prompt}`;
        default: return insert(data);
      }
    },
    tick: () => "",
  };
}

/** a page that can be put away: the document's visibility and its events, and the window's */
export function fakePage(): { document: EventTarget & { visibilityState: DocumentVisibilityState }; window: EventTarget; hide(): void; freeze(): void; leave(): void } {
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  const window = new EventTarget();
  return {
    document, window,
    hide: () => { document.visibilityState = "hidden"; document.dispatchEvent(new Event("visibilitychange")); },
    freeze: () => { document.dispatchEvent(new Event("freeze")); },
    leave: () => { window.dispatchEvent(new Event("pagehide")); },
  };
}

export const LEASE_PANE = "p1";

/** a terminal that can always draw the pane's guesses: the want of the lease's own tests */
export const TYPIST: LeaseWant = { eligible: () => true };

/**
 * The pane's typing lease wired to the harness's predictor as the mount wires it (a connection's SessionLeases, the
 * predictor drawing the pane), its frames to the PC recorded and frames from the PC handed in by `receive`.
 */
export function leaseRig(h: PredictHarness): {
  lease: TypingLease; sent: LeaseClientFrame[]; page: ReturnType<typeof fakePage>; requested(): number;
  receive(frame: LeaseServerFrame): void; grant(seq: number, ttl?: number): void;
} {
  const sent: LeaseClientFrame[] = [];
  const page = fakePage();
  let frames: (frame: LeaseServerFrame) => void = () => {};
  const leases = new SessionLeases({
    send: (frame) => { sent.push(frame); return true; },
    listen: (onFrame) => { frames = onFrame; return () => {}; },
  }, h.clock.timers, page);
  leases.attach({ pane: () => LEASE_PANE, lose: (then) => h.predictor.lose(then) });
  const lease = leases.lease(LEASE_PANE);
  h.state.lease = lease;
  const requested = (): number => {
    const last = sent.filter((frame) => frame.type === "lease-request").at(-1);
    if (last?.type !== "lease-request" || last.id === undefined) throw new Error("no lease-request was sent");
    return last.id;
  };
  return {
    lease, sent, page, requested, receive: (frame) => frames(frame),
    grant: (seq, ttl = 1_500) => frames({ type: "lease-grant", pane_id: LEASE_PANE, seq, ttl_ms: ttl, id: requested() }),
  };
}

/** the cells a patch draws, as `y:x:text` strings, row by row */
export function patchCells(patch: PredictionPatch): string[] {
  return [...patch.rows].flatMap(([y, row]) => row.map((cell) => `${y}:${cell.x}:${cell.text}`));
}

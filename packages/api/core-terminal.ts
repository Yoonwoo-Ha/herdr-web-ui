import { type Channel, CLOSE, DATA, EXITED, FACTS, FOCUS, Frames, RESIZE, type Took } from "./core-frames.ts";
import type { Holds } from "./core-hold.ts";
import { AHEAD, focusOf, type Grid, type Look, type Reader, same, type Terminal } from "./terminal.ts";

/** Where a paint of the whole screen ends. */
const PAINTED = new RegExp(`${"\x1b"}\\[\\?9001[hl]`);
/**
 * herdr-core keeps megabytes for a reader that is behind, which take a phone on a poor line a minute. One that has so much
 * left to read for so long gets the screen as it is then in their place, with fewer of the lines above it.
 */
const BEHIND = AHEAD / 2, BEHIND_MS = 1_000, FEWER_LINES = 1_000;
/** What waited in herdr-core comes so soon after there is room for it again. */
const AT_ONCE_MS = 500;
/** So long at most it is waited for the size to be held: who comes next waits for that. */
const LEAVE_MS = 2_000;

function sizeOf({ columns, rows }: Grid): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt16LE(columns, 0);
  size.writeUInt16LE(rows, 2);
  return size;
}

/**
 * A terminal of herdr-core. Whoever typed last there sets its size, with all that types through an attachment of its own.
 * So those who look are observers, which herdr-core tells the size but never asks for one, and one more attachment types
 * for them all: in the size somebody here wants, else in the one the terminal has, which then stays as it is.
 * `holds` keeps the size once nobody looks here any more. `program`: the process it runs. Where that was lost herdr-core may start a shell in its place.
 */
export function coreTerminal(socket: string, terminal: string, now: Grid, wanted: Grid | null, program: number | null | undefined, holds: Holds): Terminal {
  const frames = new Frames(socket);
  let hand: Promise<Channel> | undefined, display: object | undefined;
  /** What was asked for here last, and who is to know when somebody at the PC has given it another size since: then that stays. */
  let given: Grid | null = null, taken: (() => void) | undefined;
  /** The size it is left in once nobody looks here: the last one wanted, unless that was given back. */
  let left: Grid | null = null;
  /** Typing and sizes go one after another: each goes by what herdr-core made of the one before. */
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = (act: () => Promise<unknown>): Promise<void> => {
    const done = last.then(act).then(() => {});
    last = done.catch(() => {});
    return done;
  };
  /** The size it has: on one connection herdr-core has done all that was said before it answers. false: its program is over, which those who look are told after its last words. */
  const see = async (): Promise<boolean> => {
    const { cols, rows, state, pid } = await frames.call("terminal.get", { terminal }) as { cols: number; rows: number; state: string; pid?: number | null };
    if (state !== "live") return false;
    // who is still behind in reading has not seen that: nothing meant for the one before goes to it, and all open it anew
    if (pid && (program ??= pid) !== pid) {
      frames.end();
      throw new Error(`${terminal} has another program`);
    }
    now = { columns: cols, rows };
    if (taken && given && !same(now, given)) {
      const tell = taken;
      [wanted, taken] = [null, undefined];
      tell();
    }
    return true;
  };

  /** What is printed goes to the observers; here it is only let go by. `resumed`: it takes the size from nobody. */
  const attachment = ({ columns: cols, rows }: Grid, resumed: boolean, lost = (): void => {}): Promise<Channel> =>
    frames.attach({ terminal, cols, rows, resumed, ...display && { display } }, (kind, payload, channel) => {
      if (kind === DATA) channel.credit(payload.length);
      if (kind === CLOSE) lost();
    });
  /** The one that types and has the size that is wanted. */
  const sized = async (size: Grid): Promise<Channel> => {
    given = size;
    if (!hand) {
      const lost = (): void => { if (hand === mine) hand = undefined; };
      const mine = hand = attachment(size, false, lost);
      mine.catch(lost);
    }
    const channel = await hand;
    channel.send(RESIZE, sizeOf(size));
    // not before: where nobody may attach the terminal never has it
    left = size;
    holds.had(terminal, size);
    return channel;
  };
  const type = async (bytes: Uint8Array): Promise<void> => {
    const focus = focusOf(bytes);
    if (!await see()) return;
    // where nobody here wants a size no attachment stays, which herdr-core would take the size of. Whose screen loses the focus types nothing
    const passing = !wanted, channel = await (!wanted ? attachment(now, focus === false) : focus === false && hand ? hand : sized(wanted));
    try {
      if (focus === null) channel.send(DATA, bytes);
      else channel.send(FOCUS, new Uint8Array([Number(focus)]));
      // it takes what was typed before it answers this
      await see();
    } finally {
      if (passing) channel.send(CLOSE);
    }
  };
  const size = async (grid: Grid | null, whenTaken?: () => void): Promise<void> => {
    taken = whenTaken;
    if (taken && given) {
      if (!await see() || !taken) return;
    }
    wanted = grid;
    if (wanted) return void await sized(wanted);
    // the size goes back to whoever else types there
    if (given && await see() && same(now, given)) {
      left = null;
      await holds.drop(terminal);
    }
    given = null;
    const mine = hand;
    hand = undefined;
    (await mine)?.send(CLOSE);
  };

  /** For each who reads: what tells it that the connection is gone. */
  const readers = new Set<() => void>();
  /** Settles once herdr-core has answered all who began to read: one it answers after the connection has ended would stay there. */
  let answered: Promise<unknown> = Promise.resolve();
  void frames.ended.then(() => { for (const end of readers) end(); });

  const terminalOf: Terminal = {
    look(reader: Reader, history): Look {
      let left = false, painting = false, tail = "";
      /** Since when it has so much left to read, and when it last had less. */
      let behind = 0, caught = 0;
      /** What it has not read, and how much of that came over an attachment that is no more. */
      let unread = 0, old = 0;
      /** What it reads, until `next` begins to show the screen: that is refused where the program is over, and then the rest is still read here. */
      let attached: Promise<Channel>, next: Promise<Channel> | undefined;
      /** The attachment whose first paint has been read whole: the lines above the screen came with that, and with no later one. */
      let whole: Promise<Channel> | undefined;
      const end = (why?: "exited"): void => { if (!left) { left = true; reader.end(why); } };
      const took: Took = (kind, payload) => {
        if (kind === CLOSE) return end(EXITED.test(payload.toString()) ? "exited" : undefined);
        if (kind === RESIZE) {
          // it may be told late what was so long ago
          const grid = { columns: payload.readUInt16LE(0), rows: payload.readUInt16LE(2) };
          painting = true;
          tail = "";
          if (taken && given && !same(grid, given)) void inTurn(see).catch(() => {});
          return reader.screen(grid, false, whole === attached);
        }
        if (kind !== DATA) return;
        unread += payload.length;
        if (painting) {
          const seen = tail + payload.toString("latin1"), end = PAINTED.exec(seen);
          if (!end) {
            tail = seen.slice(-8);
            return reader.print(payload);
          }
          painting = false;
          whole = attached;
          // what the program printed right behind it is none of the paint
          const to = end.index + end[0].length - tail.length;
          reader.print(payload.subarray(0, to));
          reader.shown();
          if (to < payload.length) reader.print(payload.subarray(to));
          return;
        }
        reader.print(payload);
        if (!next && !old && unread >= BEHIND) {
          // one that says only now and then what it has read is still behind when as much more waited for that
          if (caught && Date.now() - caught > AT_ONCE_MS) behind = 0;
          caught = 0;
          if (Date.now() - (behind ||= Date.now()) < BEHIND_MS) return;
          behind = 0;
          next = attach(Math.min(history, FEWER_LINES));
        }
      };
      const attach = (lines: number): Promise<Channel> => {
        const mine: Promise<Channel> = frames.attach({ terminal, cols: now.columns, rows: now.rows, observe: true, resize_notifications: true, history: lines }, (...frame) => {
          if (mine === next && frame[0] === RESIZE) {
            leave(attached);
            [attached, next, old] = [mine, undefined, unread];
          }
          if (!left && mine === attached) took(...frame);
        });
        mine.catch(() => { if (mine === attached) end(); else if (mine === next) next = undefined; });
        answered = Promise.allSettled([answered, mine]).then(() => {});
        return mine;
      };
      const leave = (one: Promise<Channel> | undefined): void => void one?.then((channel) => channel.send(CLOSE), () => {});
      attached = attach(history);
      const lost = (): void => end();
      readers.add(lost);
      return {
        read(bytes) {
          const before = Math.min(old, bytes);
          const far = unread >= BEHIND;
          unread -= bytes;
          if (far && unread < BEHIND) caught = Date.now();
          old -= before;
          if (bytes > before) void attached.then((channel) => channel.credit(bytes - before), () => {});
        },
        leave() {
          left = true;
          readers.delete(lost);
          for (const one of [attached, next]) leave(one);
        },
      };
    },
    type: (bytes) => inTurn(() => type(bytes)),
    size: (grid, whenTaken) => void inTurn(() => size(grid, whenTaken)).catch(() => {}),
    looks({ text, back, cursor, cell }) {
      const next = { fg: text, bg: back, cursor, cell };
      if (JSON.stringify(next) === JSON.stringify(display)) return;
      display = next;
      void hand?.then((channel) => channel.send(FACTS, JSON.stringify(next)), () => {});
    },
    async leave() {
      await last;
      await answered;
      // before the attachment goes that has the size
      taken = undefined;
      await Promise.race([Bun.sleep(LEAVE_MS), see().then((lives) => lives ? holds.rest(terminal, left) : undefined).catch(() => {})]);
      frames.end();
      await frames.ended;
    },
  };
  if (wanted) terminalOf.size(wanted);
  return terminalOf;
}

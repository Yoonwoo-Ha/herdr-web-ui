import * as z from "zod/mini";
import { type Channel, CLOSE, DATA, EXITED, Frames } from "./core-frames.ts";
import { Document } from "./private.ts";
import { type Grid, same } from "./terminal.ts";

/** A phone's width is not left to an agent that goes on working: what it prints would stay that narrow everywhere. */
const WIDE = 80;
/** So long after a change of what is kept it is written down, and so long after the last time: all wait for the disk then, and while somebody drags a window it changes all the while. */
const KEEP_MS = 100, APART_MS = 1_000;
/** So many are kept at most. */
const MOST = 500;
/** So long after somebody else was found to have the size it is tried again: they may have left it held as it was. */
const TRY_MS = 10_000;
/** The size of a terminal nobody looks at, where herdr-core's own configuration names no other. */
export const UNWATCHED: Grid = { columns: 200, rows: 120 };

/** By address. `made`: when the terminal was, as another one may have that address by now. */
const Kept = z.record(z.string(), z.object({ columns: z.int(), rows: z.int(), made: z.number() }));
type Wide = z.output<typeof Kept>[string];
const Now = z.object({ cols: z.number(), rows: z.number(), state: z.string(), created_ms: z.nullish(z.number()) });

/**
 * Keeps terminals of herdr-core in a size while nobody looks. Without that each gets 200x120 as its last viewer leaves,
 * and what a program draws meanwhile, a table say, is broken in the middle of its rows for whoever comes back.
 * An attachment that is `resumed` takes the size from nobody: whoever looks or types has it before, and of several such the
 * newest one has it.
 */
export class Holds {
  #frames: Frames | undefined;
  readonly #held = new Map<string, { grid: Grid; channel: Channel }>();
  /** The size each had last from somebody here with a wide screen. */
  readonly #wide: Map<string, Wide>;
  readonly #file: Document<typeof Kept>;
  /** The size that is to be written down. */
  readonly #coming = new Map<string, Grid>();
  #keeping: ReturnType<typeof setTimeout> | undefined;
  #keptAt = 0;
  /** The size that somebody else had as it was last tried to have another. */
  readonly #theirs = new Map<string, { grid: Grid; at: number }>();
  /** What is done to one goes one after another. */
  readonly #last = new Map<string, Promise<unknown>>();

  /** `file` keeps those sizes for the server after this one: null only while this runs. */
  constructor(private readonly socket: string, file: string | null = null) {
    this.#file = new Document(file, Kept, "A terminal that nobody looks at has herdr-core's own size until somebody does.");
    this.#wide = new Map(Object.entries(this.#file.read() ?? {}));
  }

  /**
   * Holds again what was held before this server began, or herdr-core did, or lost: only what nobody looks at, nor another
   * Ovis holds. `there`: the terminals there are, as they were read just now. One that is not among them may be back.
   */
  back(there: readonly { terminal: string; columns: number | undefined; rows: number | undefined; made: number }[]): void {
    if (this.#wide.size) for (const { terminal, columns, rows, made } of there) {
      const wide = this.#wide.get(terminal);
      if (!wide || this.#held.has(terminal) || this.#last.has(terminal)) continue;
      if (made !== wide.made) this.#forget(terminal);
      else if (columns === UNWATCHED.columns && rows === UNWATCHED.rows) void this.#inTurn(terminal, async () => {
        const now = await this.#look(terminal);
        if (now.lives && now.made === wide.made && this.#wide.has(terminal) && same(now, UNWATCHED)) await this.#hold(terminal, wide);
      }).catch(() => {});
    }
  }

  /** Somebody here gave it this size. Of many that come while one is written the last counts. */
  had(terminal: string, grid: Grid): void {
    if (grid.columns < WIDE) return;
    const waits = this.#coming.has(terminal);
    if (!waits && same(this.#wide.get(terminal) ?? null, grid)) return;
    this.#coming.set(terminal, grid);
    if (!waits) void this.#inTurn(terminal, async () => {
      try {
        const { made, lives } = await this.#look(terminal), last = this.#coming.get(terminal);
        if (lives && last) this.#note(terminal, { ...last, made });
      } finally { this.#coming.delete(terminal); }
    }).catch(() => {});
  }
  #note(terminal: string, { columns, rows, made }: Wide): void {
    this.#wide.delete(terminal);
    this.#wide.set(terminal, { columns, rows, made });
    // those that ended while nobody here knew of it
    for (const oldest of this.#wide.keys()) if (this.#wide.size > MOST) this.#wide.delete(oldest); else break;
    this.#keep();
  }

  /** Whether somebody else has its size: where nobody has, it is `wanted` from now on. */
  watched(terminal: string, wanted: Grid): Promise<boolean> {
    return this.#inTurn(terminal, async () => {
      const now = await this.#look(terminal), theirs = this.#theirs.get(terminal);
      if (same(now, wanted)) return false;
      // it was tried already, and they are still there
      if (same(this.#held.get(terminal)?.grid ?? null, wanted) && theirs && same(theirs.grid, now) && Date.now() - theirs.at < TRY_MS) return true;
      await this.#hold(terminal, wanted);
      const then = await this.#look(terminal);
      this.#theirs.set(terminal, { grid: then, at: Date.now() });
      return !same(then, wanted);
    });
  }

  /** Nobody here looks any more: before the attachment goes that has the size. `had`: the one it was given last there, if any. */
  rest(terminal: string, had: Grid | null): Promise<void> {
    return this.#inTurn(terminal, async () => {
      this.#theirs.delete(terminal);
      const now = await this.#look(terminal);
      if (!now.lives || now.made !== (this.#wide.get(terminal)?.made ?? now.made)) this.#forget(terminal);
      else if (had && had.columns >= WIDE && !same(this.#wide.get(terminal) ?? null, had)) this.#note(terminal, { ...had, made: now.made });
      const wide = this.#wide.get(terminal), held = this.#held.get(terminal)?.grid ?? null;
      // who only looked leaves the order of the holds as it is: a new one would come before what another Ovis left since
      if (!had && wide && same(held, wide)) return;
      if (wide && (had || same(held, now))) await this.#hold(terminal, wide);
      else this.#drop(terminal);
    });
  }

  /** Somebody gave the size back: it is what it is without anybody here. */
  drop(terminal: string): Promise<void> {
    return this.#inTurn(terminal, async () => {
      this.#forget(terminal);
      this.#drop(terminal);
    });
  }

  #forget(terminal: string): void { if (this.#wide.delete(terminal)) this.#keep(); }
  #keep(): void {
    if (this.#keeping) return;
    this.#keeping = setTimeout(() => {
      this.#keeping = undefined;
      this.#keptAt = Date.now();
      this.#file.keep(Object.fromEntries(this.#wide));
    }, Math.min(APART_MS, Math.max(KEEP_MS, this.#keptAt + APART_MS - Date.now()))).unref();
  }

  #inTurn<T>(terminal: string, act: () => Promise<T>): Promise<T> {
    const done = (this.#last.get(terminal) ?? Promise.resolve()).then(act), settled = done.then(() => {}, () => {}).then(() => { if (this.#last.get(terminal) === settled) this.#last.delete(terminal); });
    this.#last.set(terminal, settled);
    return done;
  }

  #line(): Frames {
    if (this.#frames) return this.#frames;
    const frames = this.#frames = new Frames(this.socket);
    void frames.ended.then(() => {
      if (this.#frames !== frames) return;
      this.#frames = undefined;
      this.#held.clear();
      this.#theirs.clear();
    });
    return frames;
  }

  async #look(terminal: string): Promise<Wide & { lives: boolean }> {
    const { cols: columns, rows, state, created_ms } = Now.parse(await this.#line().call("terminal.get", { terminal }));
    return { columns, rows, made: created_ms ?? 0, lives: state === "live" };
  }

  /** The new one is there before the one before goes, so the program sees one change of its size at most. */
  async #hold(terminal: string, grid: Grid): Promise<void> {
    let isOver = false;
    const channel = await this.#line().attach({ terminal, cols: grid.columns, rows: grid.rows, resumed: true, history: 0 }, (kind, payload, mine) => {
      if (kind === DATA) mine.credit(payload.length);
      if (kind !== CLOSE) return;
      // it may come before the attachment is known here
      isOver = true;
      if (this.#held.has(terminal) && this.#held.get(terminal)!.channel !== mine) return;
      this.#held.delete(terminal);
      this.#theirs.delete(terminal);
      // else herdr-core has lost it, or stops, and it may be back
      if (EXITED.test(payload.toString())) this.#forget(terminal);
    });
    this.#drop(terminal);
    if (!isOver) this.#held.set(terminal, { grid, channel });
  }

  #drop(terminal: string): void {
    this.#held.get(terminal)?.channel.send(CLOSE);
    this.#held.delete(terminal);
  }
}

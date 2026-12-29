/**
 * The line between Ovis and its extension in the person's Chrome: messages, each in its turn and heard once, whatever carries them.
 *
 * What carries them is cut now and then: a laptop falls asleep, or leaves one network for another. The pages in that Chrome stand as
 * they stood, and so does this line. As it is carried again each end says how many it has heard, and what was said after that is said
 * once more. But nothing that was asked is done late: a message of which nobody knows by then whether it is wanted still is given back
 * to whoever has said it (`lost`), and only one that `holds` whenever it is heard goes on.
 */
import { aside } from "./cdp.ts";

/** So much goes at a time (relay-e2ee.ts), of which the first byte says what it is. */
const PIECE = 16_384;
/** A part of a message, its last part, how much was heard, and to be told that. */
const PART = 0, LAST = 1, GOT = 2, ASKS = 3;
/** So much is on its way at most: whatever stands between the two ends has to keep that. */
const WINDOW = 384 * 1024;
/** It is told how much was heard after so many messages, or so much, and else soon after the last one. */
const TELLS_AFTER = 64, TELLS_BYTES = 64 * 1024, TELLS_MS = 300;

export interface LineOptions<Message> {
  /** a message of the other end is there in whole */
  readonly hears: (text: string) => void;
  /** nobody has heard that one, and nobody will */
  readonly lost: (message: Message) => void;
  /** The other end does not keep to this, or too much waits for it: this line is over. */
  readonly fails: (why: string) => void;
  /** so long may one of its messages be, and so much of one's own waits until it is heard, both in bytes */
  readonly longest: number;
  readonly most: number;
}

/** How soon it counts that `every` is another by now: a page may be open since. */
const LOOKS_MS = 1_000;
/** Asks the other end whether it is there wherever nothing was heard of it for `every()`, for as long as it is carried so: `dies` where it says nothing for `ms` then. The function returned ends that. */
export function watches(line: Pick<Line<unknown>, "asks" | "last">, every: () => number, dies: () => void, ms: number): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const looks = (): void => {
    const at = Date.now(), left = line.last + every() - at;
    if (left > 0) {
      timer = setTimeout(looks, Math.min(left, LOOKS_MS));
      return;
    }
    line.asks();
    timer = setTimeout(() => { if (line.last < at) dies(); else looks(); }, ms);
  };
  looks();
  return () => { clearTimeout(timer); };
}

interface Said<Message> { readonly message: Message; readonly bytes: Uint8Array; readonly holds: boolean }

export class Line<Message> {
  /** how many of the other end's were heard */
  heard = 0;
  /** when anything was heard of it last */
  last = 0;
  /** how many of one's own the other one has heard, and those after that in their turn */
  private got = 0;
  private kept: Said<Message>[] = [];
  private size = 0;
  private sends: ((piece: Uint8Array<ArrayBuffer>) => void) | undefined;
  /** what has not gone yet, how much is on its way, and how much of what went has come there since it is carried */
  private queue: Uint8Array<ArrayBuffer>[] = [];
  private away = 0;
  private there = 0;
  /** what is there of a message that is on its way here */
  private parts: Uint8Array[] = [];
  private length = 0;
  /** how much has come since it is carried, how much of that and how many messages the other one was told of, and what tells it soon */
  private came = 0;
  private toldCame = 0;
  private toldHeard = 0;
  private tells: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: LineOptions<Message>) {}

  /** It is carried just now. */
  get carried(): boolean { return this.sends !== undefined; }

  /** Says a message, at once or as soon as it is carried again. `holds`: whenever that is. */
  says(message: Message, text: string, holds = false): void {
    const bytes = new TextEncoder().encode(text);
    this.keeps({ message, bytes, holds });
    if (this.size > this.options.most) return this.options.fails("too much waits to be heard");
    this.utters(bytes);
    this.flows();
  }
  private keeps(said: Said<Message>): void {
    this.kept.push(said);
    this.size += said.bytes.length;
  }
  private utters(bytes: Uint8Array): void {
    if (!this.sends) return;
    for (let at = 0; at === 0 || at < bytes.length; at += PIECE - 1) {
      const part = bytes.subarray(at, at + PIECE - 1), piece = new Uint8Array(1 + part.length);
      piece[0] = at + PIECE - 1 < bytes.length ? PART : LAST;
      piece.set(part, 1);
      this.queue.push(piece);
    }
  }
  private flows(): void {
    let gone = 0;
    for (; gone < this.queue.length && this.away < WINDOW; gone += 1) {
      const piece = this.queue[gone]!;
      this.away += piece.length;
      this.sends?.(piece);
    }
    this.queue.splice(0, gone);
  }
  /** So many more of one's own were heard. */
  private drops(count: number): void {
    this.got += count;
    for (const { bytes } of this.kept.splice(0, count)) this.size -= bytes.length;
  }

  /** Has the other end say that it is there. */
  asks(): void { this.sends?.(Uint8Array.of(ASKS)); }
  private tellsNow(): void {
    clearTimeout(this.tells);
    this.tells = undefined;
    this.toldCame = this.came;
    this.toldHeard = this.heard;
    const piece = new Uint8Array(9), says = new DataView(piece.buffer);
    piece[0] = GOT;
    says.setUint32(1, this.heard);
    says.setUint32(5, this.came);
    this.sends?.(piece);
  }

  /** Whether an end that has `heard` so many may be the other one of this line. */
  fits(heard: number): boolean { return Number.isInteger(heard) && heard >= this.got && heard <= this.got + this.kept.length; }
  /** It is carried again, to an end that has `heard` so many. Where that cannot be it is another line that is there. */
  goes(sends: (piece: Uint8Array<ArrayBuffer>) => void, heard: number): boolean {
    if (!this.fits(heard)) return false;
    this.cut();
    this.drops(heard - this.got);
    this.sends = sends;
    this.last = Date.now();
    // the other end hears of how many of its own were heard as it is told that this one goes on
    this.toldHeard = this.heard;
    const again = this.kept;
    this.kept = [];
    this.size = 0;
    for (const said of again) if (said.holds) {
      this.keeps(said);
      this.utters(said.bytes);
    }
    this.flows();
    for (const { message, holds } of again) if (!holds) this.options.lost(message);
    return true;
  }
  /** It is carried no longer. */
  cut(): void {
    clearTimeout(this.tells);
    // what went and has not come, or came in part, is said again in whole
    Object.assign(this, { tells: undefined, sends: undefined, queue: [], away: 0, there: 0, parts: [], length: 0, came: 0, toldCame: 0 });
  }

  /** A piece has come. */
  takes(piece: Uint8Array): void {
    if (!this.sends) return;
    this.last = Date.now();
    const kind = piece[0], rest = piece.subarray(1);
    if (kind === ASKS) return this.tellsNow();
    if (kind === GOT) {
      const says = rest.length === 8 ? new DataView(rest.buffer, rest.byteOffset) : undefined, more = says ? says.getUint32(0) - this.got : -1, bytes = says ? (says.getUint32(4) - this.there) >>> 0 : 0;
      if (more < 0 || more > this.kept.length || bytes > this.away) return this.options.fails("it has heard what nobody said");
      this.drops(more);
      this.there = (this.there + bytes) >>> 0;
      this.away -= bytes;
      return this.flows();
    }
    // a part that is not the last is as long as it can be: of short ones any number would wait here
    if (kind !== LAST && (kind !== PART || piece.length !== PIECE)) return this.options.fails("it says what nobody knows");
    this.length += rest.length;
    if (this.length > this.options.longest) return this.options.fails("one of its messages is too long");
    this.parts.push(rest.slice());
    this.came = (this.came + piece.length) >>> 0;
    if (kind === LAST) this.heard += 1;
    if (this.heard - this.toldHeard >= TELLS_AFTER || (this.came - this.toldCame) >>> 0 >= TELLS_BYTES) this.tellsNow();
    else this.tells ??= setTimeout(() => { this.tellsNow(); }, TELLS_MS);
    if (kind === PART) return;
    const all = new Uint8Array(this.length);
    let at = 0;
    for (const part of this.parts.splice(0)) {
      all.set(part, at);
      at += part.length;
    }
    this.length = 0;
    aside(() => { this.options.hears(new TextDecoder().decode(all)); });
  }
}

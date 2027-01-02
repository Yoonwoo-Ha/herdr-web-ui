import { type BrowserInput, type BrowserQuery, BrowserWord, type PageAct, type PageTab } from "../../../../packages/wire/v1.ts";
import { uuid } from "../outbox.ts";
import { openSocket } from "../way.ts";
import { WAITS_MS } from "./browser-hand.ts";

type Said<T extends BrowserWord["type"]> = Extract<BrowserWord, { type: T }>;
export type Page = NonNullable<Said<"page">["page"]>;
/** What somebody has before them, as each word says that begins something there; null where nothing is drawn. */
export type Seen = Pick<Page, "front" | "document"> | null;
/** The room there is for a page: its sides as the page counts them, and how many dots of the screen go into one. */
export type Room = Omit<Extract<BrowserInput, { type: "size" }>, "type">;
/** What a person does with the page as a whole. */
export type Act = "give" | "close" | "back" | "forward" | "reload";
export type Ask = { type: Act } | Extract<BrowserInput, { type: "open" | "show" | "close_tab" | "close_window" | "answer" | "pick" | "files" | "read" }>;

/** What makes the page theirs who do it: not a key that only holds another one, with which somebody may be about to leave this window, nor what goes elsewhere. */
const begins = (word: BrowserInput): boolean => word.type === "pointer" ? word.do === "down" : word.type === "key" ? word.do === "down" && !/^(?:Shift|Control|Alt|Meta)$/.test(word.key)
  : word.type === "open" ? !word.tab : /^(?:wheel|text|composing|copy|back|forward|reload|answer|pick|files|close_window)$/.test(word.type);

/** What a person is shown of the page beside a pane, and of the connection. */
export interface Shown {
  /** undefined until the PC has said it, null where there is none. */
  page: Page | null | undefined;
  /** All that are open beside the pane, in their order; undefined where the PC has one alone, as an older one does. */
  tabs: readonly PageTab[] | undefined;
  /** Why there is none any more, where the PC says so. */
  ended: Said<"page">["ended"];
  /** Where somebody sent it from here, until it has left the place where it was, or rests there after all: what they named may be a file, and no page. No longer than the connection that this was said on: it may not have come there. */
  sent: string | null;
  /** Whether this device may use it, and is shown it. */
  uses: boolean;
  /** What it was as the picture came that is shown of it, null where there is none. */
  drawn: Page | null;
  /** What its agent did there last, the oldest first. */
  acts: readonly PageAct[];
  /** There is no connection, and not only for a moment. */
  lost: boolean;
  failed: Said<"failed">["why"] | null;
  /** The browser that did not start, where that failed. */
  browser?: string | undefined;
}

/** As a terminal's connection has it (terminal/connection.ts): the PC is asked after so long without a word, and has so long to answer. */
const RETRY_MS = [0, 500, 1_000, 2_000, 4_000], ASK_MS = 7_000, SEE_MS = 2_000, QUIET_MS = 5_000, AWAY_MS = 5_000;
/** A new connection mostly stands before anybody could read that the last one is lost. */
const LOST_MS = 1_000;
/** The PC says within a second what is marked (next-pages.ts), and Safari holds the place in the clipboard for two. */
const COPIED_MS = 1_700;
/** A window draws every 16 ms: a picture that has waited here for longer stood behind another one. */
const STOOD_MS = 20;
/** The PC keeps so many of them (page-acts.ts). */
const MOST_ACTS = 10, NO_ACTS: readonly PageAct[] = [];

/** The web page beside one pane, over every connection it takes to show it. What is done while there is none is worth nothing later, and goes nowhere. */
export class BrowserLine {
  readonly #viewer = uuid();
  readonly #changed = new Set<() => void>();
  readonly #watching = new Set<() => void>();
  #shown: Shown = { page: undefined, tabs: undefined, ended: undefined, sent: null, uses: true, drawn: null, acts: NO_ACTS, lost: false, failed: null };
  #draw: (picture: ImageBitmap) => void = () => {};
  /** The room there is, and what of it the PC was told; null for who only looks on, and leaves the page the size it has. */
  #room: Room | null = null;
  #told = this.#room;

  #socket: WebSocket | null = null;
  /** When the PC said its first word on this connection; before that it is told nothing. */
  #greeted: number | null = null;
  #spoke = 0;
  #tries = 0;
  /** Since when nobody has seen it, and 0 while somebody may. `#aside`: the window is there, and the tab that it stands beside is not open. */
  #hidden = 0;
  #aside = false;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #quiet: ReturnType<typeof setTimeout> | undefined;
  #losing: ReturnType<typeof setTimeout> | undefined;
  /** Asked for before there was a connection: the one thing that waits for it. */
  #wants: Ask | null = null;
  /** The files that a field was given last, until the PC says what became of that: they may not have come there. */
  #given: Extract<Ask, { type: "files" }> | null = null;
  /** Which field that was, by the id of its `file`, also once that is said. */
  #gave: string | undefined;
  /** Where the page was as it was sent elsewhere, whether it has rested there, and whether it has begun to go since: it may only load on what was there. */
  #left = { url: "", rested: false, goes: false };
  /** Who waits for what is marked, by the number that was asked with, and the last one of these: each goes with its answer. */
  readonly #copies = new Map<number, (text: string | null) => void>();
  #asked = 0;

  /** Pictures that came on this connection, and the newest one that nobody was shown yet. */
  #came = 0;
  #next: { bytes: ArrayBuffer; of: Page | null; came: number } | null = null;
  #painting = false;
  /** Until then the picture of before stays. */
  #held: Promise<unknown> | null = null;
  /** Another one once the page is: a picture that was still being read is of the one before. */
  #round = 0;
  /** They have begun to do something in a page that its agent had, and the PC has not said yet that it is theirs. */
  #joins = false;

  constructor(private readonly url: string, /** Told as they begin to do something in a page that its agent has. */ private readonly joins?: () => void) {}

  readonly now = (): Shown => this.#shown;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** Shows the page with `draw` until what this returns is called. */
  start(room: Room | null, draw: (picture: ImageBitmap) => void): () => void {
    const over = new AbortController(), { signal } = over;
    this.#room = room;
    this.#draw = draw;
    window.addEventListener("online", this.#anew, { signal });
    document.addEventListener("visibilitychange", this.#look, { signal });
    const asking = setInterval(() => { if (!this.#unseen && this.#quiet === undefined && Date.now() - this.#spoke > ASK_MS && this.say({ type: "there" })) this.#listen(QUIET_MS); }, SEE_MS);
    this.#connect();
    return () => {
      over.abort();
      clearInterval(asking);
      for (const timer of [this.#retry, this.#losing]) clearTimeout(timer);
      this.#losing = undefined;
      // there is nowhere to draw one any more that is still being read
      this.#round += 1;
      const socket = this.#socket;
      this.#over();
      // it is told that nobody comes back: else the page keeps the size of this window for a while
      socket?.close(1000);
    };
  }

  /** Whether the box is in sight in its window. What goes on in it out of sight does so, but for the pictures. */
  sees(inSight: boolean): void {
    if (this.#aside === !inSight) return;
    this.#aside = !inSight;
    this.#look();
  }

  /** The room is another one. */
  size(room: Room): void {
    this.#room = room;
    const told = this.#told;
    if ((told?.width !== room.width || told?.height !== room.height || told?.sharpness !== room.sharpness) && this.say({ type: "size", ...room })) this.#told = room;
  }

  /** Whether it could be said now. */
  readonly say = (word: BrowserInput): boolean => {
    if (this.#greeted === null || this.#socket?.readyState !== WebSocket.OPEN) return false;
    // whoever goes on has read what became of the one before. That the page does not answer stands until it does
    if ((word.type === "pointer" || word.type === "key") && word.do === "down" && this.#shown.failed !== "stuck") this.fails(null);
    this.#socket.send(JSON.stringify(word));
    return true;
  };
  /** What they do in the page, whoever has it: it is theirs with that. As `say`. */
  readonly does = (word: BrowserInput): boolean => { this.#begins(word); return this.say(word); };
  /** The PC sees that by itself, but for an address, which may be for a page of its own; an older one has the page taken first, and given back after. */
  #begins(word: BrowserInput): void {
    const { page } = this.#shown;
    if (!page || page.taken || !begins(word)) return;
    if (page.driven && !this.#joins) this.joins?.();
    this.#joins = true;
    if (!page.shared) this.say({ type: "take" }); else if (word.type === "open") this.say({ type: "use" });
  }
  /** Told of each picture once it is drawn, also of one that shows the same page as the last. */
  readonly watch = (drawn: () => void): (() => void) => { this.#watching.add(drawn); return () => { this.#watching.delete(drawn); }; };
  /** What comes from now on is drawn once `until` is over, or some time after: the hand of an agent is there first. */
  readonly holds = (until: Promise<void>): void => {
    const held: Promise<unknown> = this.#held = Promise.race([until, new Promise((late) => { setTimeout(late, WAITS_MS); })]).then(() => { if (this.#held === held) this.#held = null; });
  };
  readonly seen = (): Seen => { const { drawn } = this.#shown; return drawn && { front: drawn.front, document: drawn.document }; };
  /** Says so itself of what it was not asked for, or null that this is read. */
  readonly fails = (failed: Shown["failed"]): void => this.#show({ failed });
  /** As `say`. An address goes out all the same, once there is a connection, and so do files, also once more, where the field still asks for them then. */
  readonly ask = (what: Ask): boolean => {
    this.fails(null);
    if (what.type === "files") this.#gave = (this.#given = what).file;
    const said = this.does(what), { page } = this.#shown;
    if (what.type !== "open") return said;
    this.#wants = said ? null : what;
    // the page that is there goes nowhere
    if (what.tab) return said;
    this.#left = { url: page?.url ?? "", rested: page?.loading === false, goes: false };
    this.#show({ sent: what.url });
    return said;
  };
  /** The text that is marked in the page: "" where none is, null where it could not be read. */
  readonly copied = (): Promise<string | null> => new Promise((give) => {
    const n = this.#asked += 1, seen = this.seen();
    if (!seen || !this.does({ type: "copy", n, front: seen.front })) return give(null);
    const late = setTimeout(() => this.#copies.get(n)?.(null), COPIED_MS);
    this.#copies.set(n, (text) => { clearTimeout(late); this.#copies.delete(n); give(text); });
  });

  #connect = (): void => {
    clearTimeout(this.#retry);
    const before = this.#socket, room = this.#told = this.#room;
    this.#over();
    const socket = this.#socket = openSocket(`${this.url}?${new URLSearchParams({ viewer: this.#viewer, ...this.#unseen && { hidden: "1" }, ...room && { width: String(room.width), height: String(room.height), sharpness: String(room.sharpness) } } satisfies BrowserQuery)}`);
    socket.binaryType = "arraybuffer";
    // the new one takes its place there, and the page keeps its size meanwhile
    before?.close();
    this.#listen(2 * QUIET_MS);
    // the first one is opened, and not lost
    if (this.#shown.page !== undefined) this.#late();
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => { if (this.#socket === socket) this.#hear(data); };
    socket.onclose = () => { if (this.#socket === socket) this.#lose(); };
  };
  #anew = (): void => { this.#tries = 0; this.#connect(); };
  get #unseen(): boolean { return document.hidden || this.#aside; }
  #look = (): void => {
    const since = this.#hidden;
    this.#hidden = this.#unseen ? since || Date.now() : 0;
    if (this.#unseen) { if (this.#shown.uses) this.say({ type: "visibility", hidden: true }); }
    else if (this.#greeted === null || Date.now() - since > AWAY_MS) this.#anew();
    else { if (this.#shown.uses) this.say({ type: "visibility", hidden: false }); void this.#paint(); }
  };

  /** Nothing more is heard on this connection. */
  #over(): void {
    this.#socket = this.#greeted = this.#next = null;
    this.#came = 0;
    clearTimeout(this.#quiet);
    this.#quiet = undefined;
    for (const give of this.#copies.values()) give(null);
    if (!this.#wants) this.#show({ sent: null });
  }
  #lose(): void {
    const socket = this.#socket, stood = this.#greeted !== null && Date.now() - this.#greeted > AWAY_MS;
    this.#over();
    socket?.close();
    this.#late();
    if (stood) this.#tries = 0;
    this.#retry = setTimeout(this.#connect, RETRY_MS[Math.min(this.#tries++, RETRY_MS.length - 1)]);
  }
  #late(): void { this.#losing ??= setTimeout(() => this.#show({ lost: true }), LOST_MS); }
  /** The PC is to say something by then. */
  #listen(within: number): void { this.#quiet = setTimeout(() => this.#lose(), within); }

  #hear(data: string | ArrayBuffer): void {
    this.#spoke = Date.now();
    clearTimeout(this.#quiet);
    this.#quiet = undefined;
    if (typeof data !== "string") {
      const { page } = this.#shown;
      this.#came += 1;
      this.#next = { bytes: data, came: performance.now(), of: page ? { ...page, ...page.pictured !== undefined && { url: page.pictured, title: undefined } } : null };
      void this.#paint();
      return;
    }
    const word = BrowserWord.safeParse(JSON.parse(data)).data;
    if (word?.type === "copied") this.#copies.get(word.n)?.(word.text);
    if (word?.type === "act" || word?.type === "acts") {
      const { acts } = this.#shown;
      this.#show({ acts: word.type === "acts" ? word.acts : acts.some(({ n }) => n === word.act.n) ? acts.map((act) => act.n === word.act.n ? word.act : act) : [...acts, word.act].slice(-MOST_ACTS) });
      return;
    }
    if (word?.type === "failed") {
      const { why, file = this.#gave, name } = word;
      if (why === "file") {
        // what became of files that were given before the last ones, or before another field asked, is nothing to that one
        if (file !== this.#gave || this.#asksElse(this.#shown.page)) return;
        this.#given = null;
      }
      this.#show({ failed: why, browser: name });
    }
    if (word?.type !== "page") return;
    if (word.page?.file?.id !== this.#given?.file) this.#given = null;
    if (word.page?.taken !== false) this.#joins = false;
    clearTimeout(this.#losing);
    this.#losing = undefined;
    const blank = !word.page || word.page.blank;
    if (blank) {
      this.#round += 1;
      // nobody is shown it any more, and the PC waits to hear of it
      if (this.#next) this.say({ type: "seen", frames: this.#came });
      this.#next = null;
    }
    this.#show({ page: word.page, tabs: word.tabs, ended: word.ended, uses: word.uses, lost: false, ...blank && { drawn: null }, /* they are told anew on each connection */ ...(this.#greeted === null || !word.page) && { acts: NO_ACTS }, ...word.page && this.#hasLeft(word.page) && { sent: null }, ...this.#shown.failed === "file" && this.#asksElse(word.page) && { failed: null } });
    if (this.#greeted !== null) return;
    this.#greeted = Date.now();
    if (word.uses && this.#unseen) this.say({ type: "visibility", hidden: true });
    if (this.#room) this.size(this.#room);
    for (const what of [this.#given, this.#wants]) if (what) this.ask(what);
  }
  /** Whether a field asks there that is another one than was given files last. */
  #asksElse(page: Shown["page"]): boolean { return page?.file !== undefined && page.file.id !== this.#gave; }
  #hasLeft({ url, loading }: Page): boolean {
    const left = this.#left;
    if (url !== left.url || (left.goes && !loading)) return true;
    left.goes = left.rested && loading;
    left.rested ||= !loading;
    return false;
  }

  /** Draws the newest picture, one at a time: those that came while one was read are passed over. On a page that nobody sees none is drawn, and the PC sends no more until it hears that one was. */
  async #paint(): Promise<void> {
    if (this.#painting) return;
    this.#painting = true;
    // the first one waited for nobody, but maybe for somebody to look
    let behind = false;
    for (let next = this.#next; next && !this.#unseen; next = this.#next) {
      const socket = this.#socket, frames = this.#came, round = this.#round, stood = behind && performance.now() - next.came > STOOD_MS;
      behind = true;
      this.#next = null;
      const picture = await createImageBitmap(new Blob([next.bytes], { type: mimeOf(next.bytes) })).catch(() => null);
      // a person sees at once what they do there
      if (this.#held && !this.#shown.page?.taken) await this.#held;
      if (picture && round === this.#round) {
        this.#draw(picture);
        // it answers again
        this.#show({ drawn: next.of, ...this.#shown.failed === "stuck" && { failed: null } });
        for (const drawn of this.#watching) drawn();
      }
      picture?.close();
      if (socket === this.#socket) this.say({ type: "seen", frames, ...stood && { stood } });
    }
    this.#painting = false;
  }

  #show(shown: Partial<Shown>): void {
    if (Object.entries(shown).every(([name, value]) => this.#shown[name as keyof Shown] === value)) return;
    this.#shown = { ...this.#shown, ...shown };
    for (const changed of this.#changed) changed();
  }
}

function mimeOf(data: ArrayBuffer): "image/jpeg" | "image/webp" {
  const bytes = new Uint8Array(data);
  return bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50 ? "image/webp" : "image/jpeg";
}

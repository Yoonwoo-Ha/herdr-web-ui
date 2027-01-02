import type * as z from "zod/mini";
import { BrowserInput, BrowserQuery, type BrowserWord, type PageAct, type PageEnded, type PageTab } from "../wire/v1.ts";
import type { Until } from "./index.ts";
import type { Wire, Wired } from "./terminals.ts";
import type { Handed } from "./upload.ts";
import { OnTheirWay } from "./on-their-way.ts";

/** The room a window has for a page. */
export interface Room { width: number; height: number; sharpness: number }

/** The page beside a pane, as it is now. */
export interface Beside {
  /** Another one when it is another page. */
  id: string;
  /** What is told of it; but where it is only to who may use it while it is `held`: a person does, if only for the moment. */
  page: NonNullable<Extract<BrowserWord, { type: "page" }>["page"]>;
  held: boolean;
  /** The last one of it, a JPEG or WebP: another object when it is another one. */
  picture: Uint8Array | null;
  /** What it was drawn in: what stands in front, by the name that `page` has for that, or what did before. */
  drawnIn?: string | undefined;
  /** The page has gone on since that was drawn. */
  past?: true | undefined;
  /** What its agent has done there, the oldest first: each another object once more is known of it, and then so is the list. */
  acts?: readonly PageAct[] | undefined;
}

/** What somebody does with a page, and does not only say of themselves. The files that they give it are another matter. */
export type Deed = Exclude<z.output<typeof BrowserInput>, { type: "size" | "seen" | "there" | "files" | "visibility" }>;
/** What whoever did it is told of that: why it could not be done, or what they copied. */
export type Answer = Exclude<BrowserWord, { type: "page" | "act" | "acts" }>;

/**
 * The web pages beside the panes. The host has their browser, and keeps to it who may do what there: an agent, or a person.
 * What is asked of a page goes to its browser at once, and is over when that has taken it, however long it takes.
 */
export interface Pages {
  of(pane: string): Beside | null;
  /** All that are open beside it, in their order. */
  tabs?(pane: string): PageTab[];
  /** Why there is none any more, where that is to be told. */
  ended?(pane: string): PageEnded | undefined;
  /** Those that a person has though their pane is gone: `of` finds each by its own id too. */
  left(): { id: string; pane: string; url: string; title: string }[];
  /** Hears of each change of any of them. */
  listen(changed: () => void): void;
  /** Beside which panes somebody who may use it looks at the page by now, or for it, each with who is told that it could not be opened again. */
  shows?(panes: () => ReadonlyMap<string, (why: Extract<Answer, { type: "failed" }>) => void>): void;
  /** Which pages somebody looks at by now, by their ids. */
  looked?(pages: ReadonlySet<string>, congested: ReadonlySet<string>): void;
  /** Gives a page the room of a window, or takes that back. */
  size(page: string, room: Room | null): Promise<void>;
  /** Does it as a person, and answers what there is to say of that. `by`: whose mouse and keyboard it is done with. `within`: in that one of its windows, though another one stands in front by now. */
  does(pane: string, deed: Deed, by: object, within?: string): Promise<Answer | undefined>;
  /** Gives the page the files at these paths for the `file` that it asks for, or none, as a person, and says whether it has them. `gone` is told once it has no more use for them. */
  gives(pane: string, file: string, paths: readonly string[], gone: () => void): Promise<boolean>;
}

/** A viewer whose connection was lost keeps its place so long, and with it the size it gave the page. */
const LOST_MS = 15_000;
/** What a connection is closed with that another one of the same viewer has followed. */
const DONE = 1000;
/** So many words wait for the browser of a page at most, and so many letters. What waits counts, and not how fast somebody types: all that they typed while their connection stood still for half a minute comes at once, and is less. */
const MOST_WORDS = 2_000, MOST_LETTERS = 1_000_000;
/** So long the next move waits at most for the one before it. */
const MOVE_MS = 500;

/**
 * What is under way to the browser of a page, whoever asked for it, so that one that does not answer is not given more and
 * more. The mouse on its way, its wheel and the size of the page are moves: those that come while one is under way are one,
 * as the last of them says what all did. Of the rest nothing is left out between two others: once too much waits, no more is
 * taken before half of it is done.
 */
class Underway {
  #words = 0;
  #letters = 0;
  #full = false;
  /** The move that went last, until it is taken. */
  #last: object | undefined;
  /** What came since, one of each kind, and how far a wheel went in all of them. */
  readonly #next = new Map<string, { does: (across: number, down: number) => Promise<unknown>; across: number; down: number }>();
  #late: ReturnType<typeof setTimeout> | undefined;

  constructor(/** Told once nothing is any more. */ private readonly over: () => void) {}

  /** Whether there is room for one of so many letters. */
  takes(letters: number): boolean {
    this.#full = this.#words >= MOST_WORDS || this.#letters + letters > MOST_LETTERS || (this.#full && (this.#words > MOST_WORDS / 2 || this.#letters > MOST_LETTERS / 2));
    return !this.#full;
  }

  go<T>(does: () => Promise<T>, letters = 0): Promise<T> {
    // the mouse was there before that
    this.#move();
    return this.#hand(does, letters);
  }

  move(kind: string, does: (across: number, down: number) => Promise<unknown>, across = 0, down = 0): void {
    const before = this.#next.get(kind);
    this.#next.set(kind, { does, across: across + (before?.across ?? 0), down: down + (before?.down ?? 0) });
    if (!this.#last) this.#move();
    else this.#late ??= setTimeout(() => { this.#late = undefined; if (this.#words < MOST_WORDS) this.#move(); }, MOVE_MS);
  }

  #move(): void {
    clearTimeout(this.#late);
    this.#late = undefined;
    const next = [...this.#next.values()];
    this.#next.clear();
    for (const { does, across, down } of next) {
      const mine = this.#last = {};
      void this.#hand(() => does(across, down)).then(() => {
        if (this.#last !== mine) return;
        this.#last = undefined;
        this.#move();
      });
    }
  }

  async #hand<T>(does: () => Promise<T>, letters = 0): Promise<T> {
    this.#words += 1;
    this.#letters += letters;
    try { return await does(); } finally {
      this.#words -= 1;
      this.#letters -= letters;
      if (!this.#words && !this.#next.size) this.over();
    }
  }
}

/** Somebody who shows the page beside a pane. */
interface Viewer {
  pane: string;
  wire: Wire | null;
  uses: boolean;
  /** null for one that only looks on. */
  room: Room | null;
  /** What it was told last on this connection, and which picture. `waits`: those that it has not said to have shown, and `seen` how many came before. */
  told: string;
  shown: Uint8Array | null;
  /** What it was told that the agent has done there; undefined before the first word of that. */
  acts?: readonly PageAct[] | undefined;
  waits: OnTheirWay;
  hidden?: boolean;
  seen: number;
  /** What it has begun in the page and not ended, each by its name (`nameOf`), and in which window: the buttons and the keys that are down, and the word that an input method writes. */
  begun: Map<number | string, string | undefined>;
  /** What it gave files for last: those are on their way, or there. */
  gave?: string | undefined;
  leaving?: ReturnType<typeof setTimeout>;
}

/** A button by its number and a key by its name, as `begun` has them, and WORD for what is written. */
const nameOf = (deed: Extract<Deed, { type: "pointer" | "key" | "text" | "composing" }>): number | string => deed.type === "pointer" ? deed.button : deed.type === "key" ? deed.code || deed.key : WORD;
const WORD = "";

/** Who shows the web page beside a pane, and uses it. */
export class Browsers {
  /** Who was opened or used last is the last one. */
  readonly #viewers = new Map<string, Viewer>();
  /** By page, the room of a window here that it has. */
  readonly #sized = new Map<string, Room>();
  /** By page, what is done in it, where it is sent, and its size, each apart: a page that takes long to come keeps nobody from typing. */
  readonly #underway = new Map<string, Underway>();

  constructor(private readonly pages: Pages, /** What a path of this PC is, for the page beside a pane: it fails where a person may not give it. */ private readonly hands: (pane: string, path: string) => Promise<Handed>) {
    let due = false;
    pages.listen(() => {
      if (due) return;
      due = true;
      // several things change at once as a page loads
      queueMicrotask(() => {
        due = false;
        this.#size();
        for (const viewer of this.#viewers.values()) this.#tell(viewer);
      });
    });
  }

  /** `may`: whether it may use the page, or only hear of it, and `until` when it may do neither any more. null: the address is not as it has to be. */
  connect(pane: string, query: URLSearchParams, may: boolean, until?: Until): Wired | null {
    const asked = BrowserQuery.safeParse(Object.fromEntries(query));
    if (!asked.success) return null;
    const { viewer: name, watches, hidden, width, height, sharpness } = asked.data, room = width && height && sharpness ? { width, height, sharpness } : null, uses = may && !watches, key = `${uses} ${pane} ${name}`;
    let mine: Wire | undefined, over: (() => void) | undefined;
    /** Whether no other connection of the same viewer has followed this one. */
    const is = (): boolean => mine !== undefined && this.#viewers.get(key)?.wire === mine;
    return {
      bind: (wire) => {
        const before = this.#viewers.get(key);
        mine = wire;
        if (before) this.#letGo(before);
        // it takes the place that it had, with what it has begun there, and is told all of it anew
        const viewer: Viewer = { pane, wire, uses, room, told: "", shown: null, waits: new OnTheirWay(), seen: 0, hidden: hidden !== undefined, begun: before?.begun ?? new Map() };
        this.#viewers.set(key, viewer);
        clearTimeout(before?.leaving);
        before?.wire?.close(DONE);
        over = until?.(() => { if (is()) this.#leave(key); });
        this.#seen();
        this.#size();
        this.#tell(viewer);
      },
      message: (message) => { if (is() && typeof message === "string") this.#hear(key, this.#viewers.get(key)!, message); },
      close: (code) => {
        over?.();
        if (is()) this.#leave(key, code === undefined);
      },
    };
  }

  #leave(key: string, lost = false): void {
    const viewer = this.#viewers.get(key)!;
    const go = (): void => {
      this.#viewers.delete(key);
      this.#size();
    };
    this.#letGo(viewer);
    viewer.wire = null;
    this.#seen();
    this.#size();
    if (lost) viewer.leaving = setTimeout(go, LOST_MS).unref();
    else go();
  }

  #hear(key: string, viewer: Viewer, message: string): void {
    let said: unknown;
    try { said = JSON.parse(message); } catch { return; }
    const word = BrowserInput.safeParse(said).data;
    if (word?.type === "visibility") {
      if (viewer.uses && !!viewer.hidden !== word.hidden) {
        viewer.hidden = word.hidden;
        this.#seen();
        this.#looked();
      }
      return;
    }
    if (word?.type === "there") this.#tell(viewer, true);
    if (word?.type === "seen" && word.frames > viewer.seen && word.frames <= viewer.seen + viewer.waits.count) {
      const before = viewer.waits.congested;
      viewer.waits.seen(word.frames - viewer.seen, word.stood);
      viewer.seen = word.frames;
      if (viewer.waits.congested !== before) this.#looked();
      this.#tell(viewer);
    }
    if (!word || word.type === "there" || word.type === "seen" || !viewer.uses) return;
    if (word.type === "size") {
      const { type: _, ...room } = word;
      viewer.room = room;
      return this.#size();
    }
    // a mouse on its way over it has not done anything there yet
    if (word.type !== "pointer" || word.do !== "move" || word.buttons) {
      this.#viewers.delete(key);
      this.#viewers.set(key, viewer);
      this.#size();
    }
    if (word.type === "files") void this.#gives(viewer, word);
    else this.#do(viewer, word, message.length);
  }

  /** All of the files, or none where one of them cannot be had. */
  async #gives(viewer: Viewer, { file, files }: Extract<z.output<typeof BrowserInput>, { type: "files" }>): Promise<void> {
    // pressed twice
    if (files.length > 0 && viewer.gave === file) return;
    viewer.gave = file;
    const { pane } = viewer, had: Handed[] = [], gone = (): void => { for (const one of had) one.gone?.(); };
    try {
      for (const path of files) had.push(await this.hands(pane, path));
      if (await this.pages.gives(pane, file, had.map(({ path }) => path), gone)) return;
    } catch { /* it is told of below */ }
    gone();
    // it may have given another one some meanwhile
    if (viewer.gave === file) viewer.gave = undefined;
    // that it gets none is so by then, whatever became of it
    if (files.length > 0) viewer.wire?.send(JSON.stringify({ type: "failed", why: "file", file } satisfies BrowserWord));
  }

  #way(what: "does" | "goes" | "size", page: string): Underway {
    const key = `${what} ${page}`, way = this.#underway.get(key) ?? new Underway(() => this.#underway.delete(key));
    this.#underway.set(key, way);
    return way;
  }

  /**
   * In which of its windows a deed is done: undefined is the one that stands in front by then, and null is none. What somebody
   * begins is meant for the one that they saw, as they say it, and is lost once another one has come in front of that: a password
   * is not to land there. What they go on with, or end, is done where it began.
   */
  #within({ begun }: Viewer, deed: Deed, front: string | undefined): string | null | undefined {
    const its = (name: number | string | undefined) => name !== undefined && begun.has(name) ? begun.get(name) : null;
    switch (deed.type) {
      // an answer and a choice name what they are for
      case "answer": case "pick": case "read": case "open": case "back": case "forward": case "reload": case "use": case "take": case "give": case "close": case "close_window": case "show": case "close_tab": return undefined;
      case "copy": return deed.front;
      case "key": if (deed.do === "up" || deed.again) return its(nameOf(deed)); break;
      case "pointer":
        if (deed.do === "up") return its(deed.button);
        if (deed.do === "move") return deed.buttons ? its([...begun.keys()].findLast((name) => typeof name === "number")) : undefined;
        break;
      case "text": case "composing": if (begun.has(WORD) && (deed.front ?? begun.get(WORD)) === begun.get(WORD)) return begun.get(WORD); break;
      case "wheel":
    }
    return deed.front === undefined || deed.front === front ? front : null;
  }

  #do(viewer: Viewer, deed: Deed, letters = 0): void {
    const { pane, wire, begun } = viewer, { id: page = pane, page: { front } = {} } = this.pages.of(pane) ?? {};
    const tell = (answer?: Answer): void => { if (answer) wire?.send(JSON.stringify(answer)); };
    // whoever has it next has no button down, nor has one that somebody turns away from
    if (deed.type === "give" || deed.type === "show" || deed.type === "close_tab" || (deed.type === "open" && deed.tab)) for (const one of this.#viewers.values()) if (this.pages.of(one.pane)?.id === page) this.#letGo(one);
    // these ask nothing of the page's browser, or are what the page waits for
    if (deed.type === "use" || deed.type === "take" || deed.type === "give" || deed.type === "close" || deed.type === "close_window" || deed.type === "show" || deed.type === "close_tab" || deed.type === "answer" || deed.type === "read") return void this.pages.does(pane, deed, viewer).then(tell);
    const within = this.#within(viewer, deed, front);
    if (within === null) return;
    const does = () => this.pages.does(pane, deed, viewer, within), way = this.#way(deed.type === "open" || deed.type === "back" || deed.type === "forward" || deed.type === "reload" ? "goes" : "does", page);
    if (deed.type === "wheel") return way.move(`wheel ${within ?? ""}`, (across, down) => this.pages.does(pane, { ...deed, across, down }, viewer, within), deed.across, deed.down);
    if (deed.type === "pointer" && deed.do === "move") return way.move("mouse", does);
    // a button that is down comes up, however much waits
    if (!(deed.type === "pointer" && deed.do === "up") && !way.takes(letters)) return tell({ type: "failed", why: "stuck" });
    if (deed.type === "pointer" || deed.type === "key" || deed.type === "text" || deed.type === "composing") {
      const lasts = "do" in deed ? deed.do === "down" : deed.type === "composing" && deed.text !== "";
      if (lasts) begun.set(nameOf(deed), within); else begun.delete(nameOf(deed));
    }
    void way.go(does, letters).then(tell);
  }

  /** The buttons that it holds down come up, and press nothing: not on what they went down on, but outside of the page. A key would press something there. */
  #letGo(viewer: Viewer): void {
    for (const button of [...viewer.begun.keys()]) if (typeof button === "number") this.#do(viewer, { type: "pointer", do: "up", x: -1, y: -1, button, buttons: 0, clicks: 0 });
  }

  /** Somebody has come, has gone, or has turned to another tab. Each picture is told of by itself, and is nothing to that. */
  #seen(): void { this.pages.shows?.(this.#panes); }
  readonly #panes = () => new Map([...this.#viewers.values()].flatMap(({ pane, wire, uses, hidden }) => wire && uses && !hidden
    ? [[pane, (why: Extract<Answer, { type: "failed" }>): void => { for (const one of this.#viewers.values()) if (one.pane === pane && one.uses) one.wire?.send(JSON.stringify(why)); }] as const] : []));

  /** One screencast feeds every active viewer of a page. Keep the sharper stream
   * while anyone can use it. Each slower viewer still has its own pacing window. */
  #looked(): void {
    if (!this.pages.looked) return;
    const active = new Set<string>(), congested = new Set<string>();
    for (const { pane, wire, uses, waits, hidden } of this.#viewers.values()) {
      if (!wire || !uses || hidden) continue;
      const page = this.pages.of(pane)?.id;
      if (page === undefined) continue;
      if (!active.has(page)) congested.add(page);
      if (!waits.congested) congested.delete(page);
      active.add(page);
    }
    this.pages.looked(active, congested);
  }

  /** A page has the room of the window that was opened or used last, and none of a window that is gone. */
  #size(): void {
    this.#looked();
    const rooms = new Map([...this.#viewers.values()].flatMap(({ pane, uses, room }) => {
      const page = uses ? this.pages.of(pane)?.id : undefined;
      return page === undefined || !room ? [] : [[page, room] as const];
    }));
    for (const page of new Set([...this.#sized.keys(), ...rooms.keys()])) {
      const room = rooms.get(page);
      if (room === this.#sized.get(page)) continue;
      if (room) this.#sized.set(page, room);
      else this.#sized.delete(page);
      this.#way("size", page).move("size", () => this.pages.size(page, room ?? null));
    }
  }

  #acts(viewer: Viewer, beside: Beside | null): void {
    const known = viewer.acts, all = beside?.acts ?? [], tell = (word: BrowserWord): void => { viewer.wire!.send(JSON.stringify(word)); };
    if (all === known) return;
    viewer.acts = all;
    // no two pages have a number in common, nor has one that its agent began anew
    const goesOn = known && (known.length === 0 || all.some(({ n }) => known.some((one) => one.n === n)));
    if (goesOn) for (const act of all) { if (!known.includes(act)) tell({ type: "act", act }); }
    else if (all.length || known?.length) tell({ type: "acts", acts: [...all] });
  }

  /** Tells it what it does not know yet of the page, or with `again` what it knows. */
  #tell(viewer: Viewer, again = false): void {
    const { wire, uses, waits } = viewer, beside = this.pages.of(viewer.pane), picture = beside?.picture;
    if (!wire) return;
    // a word that was not written to its end as they gave it back is over
    if (!beside?.page.taken) viewer.begun.delete(WORD);
    // who only watches is not told either what becomes of it meanwhile, as that a window opened there
    const page = beside && (uses ? beside.page : { ...beside.page, pictured: undefined, wide: undefined, document: undefined, front: undefined, blank: undefined, shared: undefined, waits: undefined, dialog: undefined, pick: undefined, file: undefined, note: undefined, ...beside.held && { url: undefined, title: undefined, shape: undefined, window: undefined, loading: false, back: false, forward: false } });
    const told = JSON.stringify({ type: "page", uses, page, tabs: uses ? this.pages.tabs?.(viewer.pane) : undefined, ended: uses && !page ? this.pages.ended?.(viewer.pane) : undefined } satisfies BrowserWord);
    if (again || told !== viewer.told) wire.send(told);
    viewer.told = told;
    if (uses) this.#acts(viewer, beside);
    // the one before may come again
    if (!picture) viewer.shown = null;
    // nor is one shown under the name of a window that has come in front of it since, nor one of a page that has gone on to whoever comes only now. Those who are there get that one too: it may be the first of the next page, taken for the last of this
    if (!uses || !picture || picture === viewer.shown || beside.drawnIn !== beside.page.front || (beside.past && !viewer.shown) || !waits.takes(picture.length)) return;
    viewer.shown = picture;
    waits.goes(picture.length);
    wire.send(picture);
  }
}

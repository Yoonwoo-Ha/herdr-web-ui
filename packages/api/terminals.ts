import * as z from "zod/mini";
import { TerminalQuery, type TerminalWord, ViewerWord } from "../wire/v1.ts";
import type { Until } from "./index.ts";
import { Packer } from "./pack.ts";
import { Document } from "./private.ts";
import type { Runtime } from "./runtime.ts";
import { focusOf, type Grid, type Look, type Looks, same, type Terminal } from "./terminal.ts";
import type { Turns } from "./turns.ts";

/** A connection, as who is handed it uses it. */
export interface Wire {
  send(message: string | Uint8Array): unknown;
  close(code?: number, reason?: string): void;
}
/** The one a viewer has. `pack`: a frame as it goes out there, each once and in turn. */
interface Line extends Wire { pack(frame: string | Uint8Array): string | Uint8Array }
/** Who is handed a connection, each message on it, and its end. */
export interface Wired {
  bind(wire: Wire): void;
  message(message: string | Uint8Array): void;
  /** Without a code it was lost, and its viewer may be back. */
  close(code?: number): void;
}

/** A viewer whose connection was lost keeps its place so long: it is mostly back at once, and goes on where it was. */
const LOST_MS = 15_000;
/** What a viewer typed is counted so long after it was last here. */
const COUNTED_MS = 24 * 60 * 60_000;
/** What a connection is closed with that nobody needs any more, and one that its viewer is to open again. */
const DONE = 1000;
export const AGAIN = 1012;
/**
 * A runtime sends 256 KiB ahead of what was read, for which a phone's line would wait in every round. Whoever has seen a
 * frame so soon after it was told is sent four times as much, where that packs to no more than it was: the host closes a
 * connection that 1 MiB waits on, and whoever comes back gets all of it at once.
 */
const QUICK_MS = 150, QUICK_PART = 1 / 4;
/** What a message costs besides what is in it: the relay lets only so many through in a second. So a small one counts whole for the quick too. */
const MESSAGE = 64;
/** So long after a change of who has the size it is written down, and so long after the last time: all wait for the disk then, and while somebody drags a window it changes all the while. */
const KEEP_MS = 100, APART_MS = 1_000;
/** How often it is seen whether somebody opened a window of herdr since, or closed it. */
const WATCH_MS = 2_000;

/** A terminal that is open here, and who looks at it. The last of `sizing` sizes it, and `typist` typed last. */
interface Room { pane: string; terminal: Promise<Terminal>; places: Set<Place>; sizing: Place[]; typist?: Place }

/**
 * Where a `viewer` is. `sizes`: it wants to size it; `alone`: only as long as nobody else does, here or on the PC itself, which
 * `watching` sees. `behind`: nobody has been at its window since it came. Until somebody is, it wants it no more than that
 * either, and whoever else does has it before.
 */
interface Place { viewer: Viewer; room: Room; grid: Grid; sizes: boolean; alone: boolean; behind: boolean; watching?: ReturnType<typeof setInterval>; showing: Showing; looks?: Looks }

/** What its screen is made of. `told`: what it has not said to have seen; `seen`: how much came before that. `quick`: it says so soon after it is told. */
interface Showing { id: string; told: Told[]; seen: number; quick: boolean; look?: Look; over?: true }
/** `owed`: the runtime waits to hear that so many bytes were read. */
interface Told { frame: string | Uint8Array; at: number; owed: number }
const newShowing = (): Showing => ({ id: crypto.randomUUID(), told: [], seen: 0, quick: false });

/** Somebody who looks at one terminal, over all the connections it needs for that. With other rights it is somebody else. */
interface Viewer {
  key: string;
  id: string;
  /** Its connection, and whether it was greeted on it: it is told nothing before. */
  wire: Line | null;
  greeted: boolean;
  /** Kept for a while when the connection was lost, and what it typed is counted for longer. */
  place: Place | null;
  leaving?: ReturnType<typeof setTimeout>;
  /** How many of the bytes it sent are typed. `last`: until all that came are. */
  typed: number;
  last: Promise<unknown>;
  /** How many of its words on the size were heard. */
  wish: number;
  /** It is a person for sure, and what it typed last is the beginning of a paste. */
  person: boolean;
  pastes: boolean;
  /** It asked to hear whether somebody else is there. */
  company?: boolean;
}

/** What a server that has begun anew knows by pane of who wants its size, the one that has it last of those that are `sizing`. */
const Kept = z.record(z.string(), z.array(z.object({ key: z.string(), wish: z.number(), grid: z.object({ columns: z.int(), rows: z.int() }), alone: z.boolean(), behind: z.boolean(), sizing: z.boolean() })));

/** What a terminal says by itself, and nobody typed: where the mouse is, its colours, that it is looked at. */
const REPORTS = ["[<", "[M", "[?", "[I", "[O", "]1"].map((start) => `\x1b${start}`);
/** A mouse on its way over the terminal, or its wheel, 32 and 64 in its report: nobody has done anything there yet. */
const passes = (bytes: Uint8Array): boolean => (Number(/^\p{Cc}\[<(\d+);/u.exec(new TextDecoder().decode(bytes.subarray(0, 8)))?.[1]) & 96) > 0;

/** The focus, and what a mouse on its way or its wheel leaves, as `passes` says. */
const BY_ITSELF = new RegExp(`${"\x1b"}\\[(?:[IO]|<(\\d+);\\d+;\\d+[Mm])`, "g");
/** Whether somebody did something with that: typed, or pressed the mouse. All of it counts, not how it begins. */
export const isDone = (bytes: Uint8Array): boolean => Buffer.from(bytes).toString("latin1").replace(BY_ITSELF, (report, button?: string) => button === undefined || (Number(button) & 96) > 0 ? "" : report) !== "";

/** An Enter, which hands in what was written, and no line break: none with Shift or Alt, nor one within a paste. */
const ENTER = new RegExp(`${"\x1b"}\\[200~[^]*?(?:${"\x1b"}\\[201~|$)|${"\x1b"}[\r\n]|(\r|${"\x1b"}(?:OM|\\[13u))`, "g");
/** Whether one is among these keys. `pastes`: a paste has begun before them, as a long one comes in parts, and has not ended; that is told of what follows too. */
export function enters(bytes: Uint8Array, pastes: boolean): { enter: boolean; pastes: boolean } {
  const keys = `${pastes ? "\x1b[200~" : ""}${Buffer.from(bytes).toString("latin1")}`;
  return { enter: [...keys.matchAll(ENTER)].some(([, enter]) => enter !== undefined), pastes: keys.lastIndexOf("\x1b[200~") > keys.lastIndexOf("\x1b[201~") };
}

/** The terminals people look at and type into, each open once for all of them. */
export class Terminals {
  readonly #rooms = new Map<string, Room>();
  /** Those just let go of: a runtime that gives a terminal to one only refuses the next one until then. */
  readonly #leaving = new Map<string, Promise<void>>();
  readonly #viewers = new Map<string, Viewer>();
  /** By pane, who was there when the server before this one ended. */
  readonly #before: Map<string, z.output<typeof Kept>[string]>;
  #file: Document<typeof Kept> | null;
  #keeping: ReturnType<typeof setTimeout> | undefined;
  /** By pane, why it could not be opened, as it was written down last. */
  readonly #troubles = new Map<string, string>();
  #keptAt = 0;
  /** Until those are given up who have not come back. */
  readonly #waiting: ReturnType<typeof setTimeout>;
  #written = "";

  /** `typed`: somebody typed into this pane. `enter`: it was a person, and an Enter, with which they have said something there. `file` keeps who has the size of which one: null only while this runs. */
  constructor(private readonly runtime: Runtime, private readonly turns: Turns, private readonly typed: (pane: string, enter: boolean) => void = () => {}, file: string | null = null) {
    this.#file = new Document(file, Kept, "Whoever comes first gives a terminal its size.");
    this.#before = new Map(Object.entries(this.#file.read() ?? {}));
    this.#waiting = setTimeout(() => {
      // nobody has come back to these, and herdr 1 leaves each the size they gave it
      if (runtime.kind === "herdr") for (const pane of this.#before.keys()) if (!this.#rooms.has(pane)) this.#letGo(pane, runtime.open(pane, null, false));
      this.#before.clear();
    }, LOST_MS).unref();
  }

  /** This server ends: that all leave now is not written down, as they are to be there when it has begun anew. */
  stop(): void {
    clearTimeout(this.#keeping);
    clearTimeout(this.#waiting);
    this.#file = null;
  }

  /** `may`: whether it may type, and size the terminal, or only look, and `until` when it may do neither any more. `person`: it is one for sure, and no agent. null: the address is not as it has to be. */
  connect(pane: string, query: URLSearchParams, may: boolean, until?: Until, person = false): Wired | null {
    const asked = TerminalQuery.safeParse(Object.fromEntries(query));
    if (!asked.success) return null;
    const types = may && !asked.data.watches;
    let viewer: Viewer | undefined, mine: Line | undefined, over: (() => void) | undefined, packer: Packer | undefined;
    return {
      bind: (wire) => {
        const packs = packer = asked.data.packed ? new Packer() : undefined;
        const own: Line = mine = { send: (message) => wire.send(message), close: (code, why) => wire.close(code, why), pack: (frame) => packs && typeof frame !== "string" ? packs.pack(frame) : frame };
        const one = viewer = this.#enter(own, pane, asked.data, types, person);
        // nor is what it sent before typed then
        over = until?.(() => {
          this.#viewers.delete(one.key);
          if (one.wire === own) this.#leave(one, false);
        });
      },
      message: (message) => {
        // what still comes on a connection that another one has followed is sent again there
        if (!viewer?.place || viewer.wire !== mine) return;
        if (typeof message === "string") this.#hear(viewer, viewer.place, message, types);
        else if (types && message.length) this.#type(viewer, viewer.place, message);
      },
      close: (code) => {
        over?.();
        if (viewer && viewer.wire === mine) this.#leave(viewer, code === undefined);
        packer?.close();
      },
    };
  }

  /** Lets another program have the terminal of a pane, by the runtime's own id for that, where the runtime gives it to one only, and has who looks here look on. false where nobody here holds it. */
  async giveWay(own: string): Promise<boolean> {
    const is = (pane: string): boolean => (this.runtime.own?.(pane) ?? pane) === own, room = [...this.#rooms.values()].find(({ pane }) => is(pane));
    const leaving = [...this.#leaving].find(([pane]) => is(pane))?.[1];
    if (!room) return leaving?.then(() => true) ?? false;
    return await room.terminal.then((terminal) => terminal.giveWay?.() ?? false, () => false);
  }

  #enter(wire: Line, pane: string, query: z.output<typeof TerminalQuery>, types: boolean, person: boolean): Viewer {
    if (!this.#rooms.has(pane)) this.#goOn(pane, types && query.take !== undefined);
    const key = `${types} ${pane} ${query.viewer}`, known = this.#viewers.get(key), before = known?.wire;
    const viewer = known ?? { key, id: crypto.randomUUID(), wire, greeted: false, place: null, typed: 0, last: Promise.resolve(), wish: query.wish, person, pastes: false };
    this.#viewers.set(key, viewer);
    clearTimeout(viewer.leaving);
    Object.assign(viewer, { wire, greeted: false, company: query.company !== undefined, person });
    before?.close(DONE);

    const grid = { columns: query.columns, rows: query.rows }, { place } = viewer, [who, what] = query.mark?.split("/") ?? [];
    const goesOn = place !== null && place.showing.id === what && query.seen !== undefined && this.#saw(place.showing, query.seen);
    // what it wants of the size stays as it is, also where a whole new screen begins
    if (place && (goesOn || this.#rooms.get(pane) === place.room)) {
      place.grid = grid;
      if (types && query.wish > viewer.wish) {
        place.behind &&= query.behind !== undefined;
        this.#wants(place, query.fit);
      } else if (place.behind && !query.behind) this.#isAt(place);
      else if (place.room.sizing.at(-1) === place) this.#again(place.room);
      if (!goesOn) {
        place.showing.look?.leave();
        place.showing = newShowing();
      }
    } else {
      viewer.place = this.#place(viewer, pane, grid, query, types);
      this.#giveUp(viewer, place);
    }
    viewer.wish = Math.max(viewer.wish, query.wish);
    this.#keep();
    if (!goesOn) void this.#look(viewer, viewer.place!, query.history);
    // what it sent before is typed first, and counts
    void viewer.last.then(() => {
      if (viewer.wire !== wire) return;
      viewer.greeted = true;
      // it has not heard of this one before, though an earlier connection may have been lost on the way to it
      const met = who === viewer.id;
      if (!met) Object.assign(viewer, { id: crypto.randomUUID(), typed: 0 });
      say(viewer, { type: "here", mark: `${viewer.id}/${viewer.place?.showing.id ?? ""}`, typed: met ? viewer.typed : null, goes_on: goesOn, types, ...query.packed && { packed: true }, ...this.runtime.console && { console: true } });
      if (viewer.place) company(viewer.place.room, viewer);
      for (const { frame } of viewer.place?.showing.told ?? []) {
        // the host may close it in the middle of this
        if (viewer.wire !== wire) return;
        wire.send(wire.pack(frame));
      }
    });
    return viewer;
  }

  /** For who was there when the server before this one ended it is as if the connection had been lost just now: the size stays where it was, and nobody has to say whose it is. */
  #goOn(pane: string, take: boolean): void {
    const before = this.#before.get(pane);
    if (!before) return;
    const room: Room = { pane, places: new Set(), sizing: [], terminal: Promise.resolve().then(async () => {
      const had = room.sizing.find(({ behind }) => behind);
      // somebody may be on the PC by now: it has the size then, but not from whoever has come to a page while it was asked
      if (had && await this.runtime.watched(pane, had.grid)) room.sizing = room.sizing.filter((other) => !yields(other));
      const terminal = await this.#open(room, take);
      // only now: a runtime that is not up yet is asked again
      this.#before.delete(pane);
      return terminal;
    }) };
    for (const { key, wish, sizing, ...kept } of before) {
      const viewer: Viewer = this.#viewers.get(key) ?? { key, id: crypto.randomUUID(), wire: null, greeted: false, place: null, typed: 0, last: Promise.resolve(), wish, person: false, pastes: false };
      const place: Place = { ...kept, viewer, room, sizes: true, showing: newShowing() };
      // it was here while the runtime was not
      viewer.wire?.close(AGAIN);
      this.#giveUp(viewer, viewer.place);
      this.#viewers.set(key, Object.assign(viewer, { place, wish }));
      room.places.add(place);
      if (sizing) room.sizing.push(place);
      this.#leave(viewer, true);
    }
    this.#rooms.set(pane, room);
    for (const place of room.places) if (yields(place)) this.#yields(place, place.alone);
  }

  /** Writes down who is there and who has the size, soon after it changed. */
  #keep(): void {
    const file = this.#file;
    if (!file || this.#keeping) return;
    this.#keeping = setTimeout(() => {
      this.#keeping = undefined;
      const all = new Map(this.#before);
      for (const { pane, places, sizing } of this.#rooms.values()) {
        const wanting = [...sizing, ...[...places].filter((place) => yields(place) && !sizing.includes(place))];
        if (wanting.length) all.set(pane, wanting.map((place) => ({ key: place.viewer.key, wish: place.viewer.wish, grid: place.grid, alone: place.alone, behind: place.behind, sizing: sizing.includes(place) })));
      }
      const now = Object.fromEntries(all), text = JSON.stringify(now);
      if (text === this.#written) return;
      this.#keptAt = Date.now();
      if (file.keep(now)) this.#written = text;
    }, Math.min(APART_MS, Math.max(KEEP_MS, this.#keptAt + APART_MS - Date.now()))).unref();
  }

  async #open(room: Room, take: boolean): Promise<Terminal> {
    const terminal = await this.runtime.open(room.pane, room.sizing.at(-1)?.grid ?? null, take);
    this.#sizeOf(room, terminal);
    return terminal;
  }

  #place(viewer: Viewer, pane: string, grid: Grid, { fit, take, behind }: z.output<typeof TerminalQuery>, types: boolean): Place {
    const there = this.#rooms.get(pane);
    const room: Room = there ?? { pane, places: new Set(), sizing: [], terminal: Promise.resolve(this.#leaving.get(pane)).then(async () => {
      const free = !place.sizes || !yields(place) || !await this.runtime.watched(pane, grid);
      // before those who came while it was asked, and not if it said otherwise or left meanwhile
      if (free && place.sizes && !room.sizing.includes(place) && (!place.behind || room.sizing.length === 0 && this.#next(room) === place)) room.sizing.unshift(place);
      return this.#open(room, types && take !== undefined);
    }) };
    const place: Place = { viewer, room, grid, sizes: types && fit !== undefined, alone: false, behind: types && fit !== undefined && behind !== undefined, showing: newShowing() };
    const free = isFree(room);
    this.#rooms.set(pane, room);
    room.places.add(place);
    company(room);
    if (there) this.#size(place, place.sizes && !place.behind && (fit === "always" || free), undefined, place.behind);
    if (types && fit === "alone" || place.behind) this.#yields(place, fit === "alone");
    return place;
  }

  /** It takes the size from nobody: what it has goes to who looks on the PC, and it has one that nobody has any more, or only a window that nobody is at. herdr-core gives it to whoever types; a window of herdr 1 would show the pane as it is here. */
  #yields(place: Place, alone: boolean): void {
    const { room } = place;
    place.alone = alone;
    const look = (): void => {
      const last = room.sizing.at(-1), isNext = (): boolean => (!last || last.behind && !place.behind) && this.#next(room) === place;
      if (last === place ? this.runtime.kind !== "herdr" : !isNext()) return;
      void this.runtime.watched(room.pane, place.grid).then((watched) => {
        if (!yields(place) || room.sizing.at(-1) !== last) return;
        if (last === place && watched) this.#toPc(place);
        if (last !== place && !watched && isNext()) this.#size(place, true, undefined, place.behind);
      }, () => {});
    };
    clearInterval(place.watching);
    place.watching = setInterval(look, WATCH_MS);
    look();
  }

  /** Who has the size when nobody else does: the last one who had it or came, and a window that nobody is at only where there is no other. One whose connection is lost may be this very page, before it was loaded again. */
  #next({ places }: Room): Place | undefined {
    const all = [...places].filter((place) => yields(place) && place.viewer.wire);
    return all.findLast(({ behind }) => !behind) ?? all.at(-1);
  }

  /** Somebody uses it on the PC itself: it has their size from now on, and not that of another one here that would take it from nobody either. */
  #toPc(place: Place): void {
    const { room } = place;
    room.sizing = room.sizing.filter((other) => !yields(other));
    room.places.delete(place);
    room.places.add(place);
    this.#again(room);
  }

  async #look(viewer: Viewer, place: Place, history: number): Promise<void> {
    const { room, showing } = place, isHere = (): boolean => viewer.place === place && place.showing === showing;
    const tell = (frame: string | Uint8Array): void => {
      const line = isHere() && viewer.greeted ? viewer.wire : null, sent = line?.pack(frame) ?? frame;
      const bytes = typeof frame === "string" ? 0 : frame.length, owed = showing.quick ? Math.min(bytes, Math.max(Math.ceil(bytes * QUICK_PART), sent.length + MESSAGE)) : bytes;
      showing.told.push({ frame, at: Date.now(), owed });
      line?.send(sent);
      if (owed < bytes) showing.look?.read(bytes - owed);
    };
    /** Many small parts come at once, and go out as one. */
    let parts: Uint8Array[] = [];
    const flush = (): void => {
      const all = parts;
      parts = [];
      if (all.length) tell(all.length === 1 ? all[0]! : Buffer.concat(all));
    };
    const tellWord = (word: TerminalWord): void => { flush(); tell(JSON.stringify(word)); };
    const over = async (why?: "exited" | "taken", trouble?: string): Promise<void> => {
      showing.over = true;
      flush();
      // for all: who comes from now on opens it anew
      if (this.#rooms.get(room.pane) === room) this.#rooms.delete(room.pane);
      // null: the runtime does not answer, which the list of the PC tells
      const there = await this.runtime.read().then(({ panes }) => panes.some(({ id }) => id === room.pane), () => null);
      if (there === false) this.#troubles.delete(room.pane);
      // whoever waits for it comes back every few seconds
      if (there && trouble && this.#troubles.get(room.pane) !== trouble) {
        this.#troubles.set(room.pane, trouble);
        console.warn(`The terminal of ${room.pane} cannot be opened: ${trouble}`);
      }
      // one that has just come back is greeted first
      await viewer.last;
      if (!isHere()) return;
      const end = why ?? (there !== false ? undefined : showing.look ? "exited" : "gone");
      if (end) say(viewer, { type: "end", why: end });
      else if (there && trouble) say(viewer, { type: "problem", why: trouble });
      const { wire } = viewer;
      this.#leave(viewer, false);
      wire?.close(end ? DONE : AGAIN);
    };
    try {
      const terminal = await room.terminal;
      if (!isHere()) return;
      showing.look = terminal.look({
        // on herdr-core somebody at the PC may have given it another one
        screen: (grid, theirs, kept) => {
          this.#troubles.delete(room.pane);
          tellWord({ type: "screen", ...grid, yours: !theirs && room.sizing.at(-1) === place && same(grid, place.grid), ...theirs && { theirs: true as const }, ...kept && { kept: true as const } });
        },
        print: (bytes) => { if (parts.push(bytes) === 1) queueMicrotask(flush); },
        shown: () => tellWord({ type: "shown" }),
        end: (why, said) => void over(why, said),
      }, history);
    } catch (error) { await over(undefined, error instanceof Error ? error.message : String(error)); }
  }

  #type(viewer: Viewer, place: Place, bytes: Uint8Array): void {
    // the connection writes its next message over this one, and `slice` of a Buffer would not copy
    const own = new Uint8Array(bytes), { room } = place;
    viewer.last = this.turns.take(room.pane, async () => {
      const terminal = await room.terminal.catch(() => null);
      // not typed and not counted, so it is sent again. After a part that may be typed or not, nothing goes on
      if (!terminal || this.#viewers.get(viewer.key) !== viewer) return;
      if (focusOf(own) === null && !passes(own)) {
        // before it is typed
        this.#isAt(place, terminal);
        room.typist = place;
        paint(room, terminal);
      }
      const begins = new TextDecoder().decode(own.subarray(0, 3)), { enter, pastes } = enters(own, viewer.pastes);
      viewer.pastes = pastes;
      // before it is known whether it arrived, as nobody may ever know that
      if (!REPORTS.includes(begins)) this.typed(room.pane, enter && viewer.person);
      try { await terminal.type(own); } catch {
        this.#viewers.delete(viewer.key);
        // it is about to hear why
        if (place.showing.over) return;
        const { wire } = viewer;
        this.#leave(viewer, false);
        return wire?.close(AGAIN);
      }
      viewer.typed += own.length;
      say(viewer, { type: "typed", bytes: viewer.typed });
    });
  }

  #hear(viewer: Viewer, place: Place, message: string, types: boolean): void {
    let said: unknown;
    try { said = JSON.parse(message); } catch { return; }
    const word = ViewerWord.safeParse(said).data;
    if (word?.type === "seen") this.#saw(place.showing, word.frames);
    if (word?.type === "there") say(viewer, { type: "typed", bytes: viewer.typed });
    if (!types) return;
    if (word?.type === "front" && place.behind) this.#isAt(place);
    if (word?.type === "size") place.grid = { columns: word.columns, rows: word.rows };
    if (word?.type === "size" || word?.type === "own" || word?.type === "alone") {
      if (word.wish !== undefined) {
        viewer.wish = word.wish;
        this.#wants(place, word.type === "size" ? "always" : word.type === "alone" ? "alone" : undefined);
      } else if (place.room.sizing.at(-1) === place) this.#again(place.room);
    }
    if (word?.type === "looks") {
      place.looks = word;
      void place.room.terminal.then((terminal) => paint(place.room, terminal), () => {});
    }
  }

  /** Whether that can be: it was told so many, and has not said to have seen more. */
  #saw(showing: Showing, frames: number): boolean {
    if (frames < showing.seen || frames > showing.seen + showing.told.length) return false;
    const seen = showing.told.splice(0, frames - showing.seen), last = seen.at(-1);
    showing.seen = frames;
    if (last) showing.quick = Date.now() - last.at < QUICK_MS;
    showing.look?.read(seen.reduce((sum, { owed }) => sum + owed, 0));
    return true;
  }

  /** Somebody said so, whoever looks. With "alone" it takes the size from nobody, nor does a window that nobody is at. */
  #wants(place: Place, fit: z.output<typeof TerminalQuery>["fit"]): void {
    const { behind } = place;
    stopWatching(place);
    if (fit === undefined || fit === "always" && !behind) return this.#size(place, fit !== undefined);
    this.#yields(place, fit === "alone");
    this.#keep();
    if (place.room.sizing.at(-1) === place) this.#size(place, true, undefined, behind);
  }

  /** Somebody is there: it has the size from now on, where it wants one whoever looks. */
  #isAt(place: Place, terminal?: Terminal): void {
    const { room, alone, behind } = place, had = room.sizing.includes(place);
    place.behind = false;
    if (behind && !alone) stopWatching(place);
    if (behind ? !alone || had || isFree(room) : had && room.sizing.at(-1) !== place) this.#size(place, true, terminal);
  }

  /** It sizes the terminal from now on; or not any more, and the size goes back to who wanted one before, or to what it is without anybody here. */
  #size(place: Place, sizes: boolean, terminal?: Terminal, behind = false): void {
    const { room } = place, sized = room.sizing.at(-1) === place;
    place.sizes = sizes;
    place.behind = behind;
    if (!sizes) stopWatching(place);
    room.sizing = [...room.sizing.filter((other) => other !== place && !(sizes && other.behind)), ...sizes ? [place] : []];
    this.#keep();
    if (!(sizes || sized) || !room.places.size) return;
    if (terminal) this.#sizeOf(room, terminal);
    else this.#again(room);
  }

  /** It has the size of who sizes it, also where that one has another by now. */
  #again(room: Room): void {
    void room.terminal.then((terminal) => this.#sizeOf(room, terminal), () => {});
  }

  #sizeOf(room: Room, terminal: Terminal): void {
    const last = room.sizing.at(-1);
    this.#keep();
    paint(room, terminal);
    terminal.size(last?.grid ?? null, last && yields(last) ? () => { if (yields(last)) this.#toPc(last); } : undefined);
  }

  #leave(viewer: Viewer, lost: boolean): void {
    viewer.wire = null;
    clearTimeout(viewer.leaving);
    const go = (): void => {
      const { place } = viewer;
      viewer.place = null;
      this.#giveUp(viewer, place);
      viewer.leaving = setTimeout(() => { if (this.#viewers.get(viewer.key) === viewer) this.#viewers.delete(viewer.key); }, COUNTED_MS).unref();
    };
    if (lost) viewer.leaving = setTimeout(go, LOST_MS);
    else go();
  }

  /** Its place goes, once all that it sent is typed. */
  #giveUp(viewer: Viewer, place: Place | null): void {
    if (!place) return;
    place.showing.look?.leave();
    void viewer.last.then(() => {
      const { room } = place;
      if (room.places.delete(place)) company(room);
      if (room.typist === place) {
        delete room.typist;
        void room.terminal.then((terminal) => paint(room, terminal), () => {});
      }
      const next = yields(place) && room.sizing.length === 1 && room.sizing[0] === place ? this.#next(room) : undefined;
      if (next) room.sizing.splice(-1, 0, next);
      this.#size(place, false);
      if (room.places.size) return;
      if (this.#rooms.get(room.pane) === room) this.#rooms.delete(room.pane);
      this.#letGo(room.pane, room.terminal);
    });
  }

  /** With that it has its own size again. */
  #letGo(pane: string, terminal: Promise<Terminal>): void {
    const gone = terminal.then((terminal) => terminal.leave()).catch(() => {}).then(() => { if (this.#leaving.get(pane) === gone) this.#leaving.delete(pane); });
    this.#leaving.set(pane, gone);
  }
}

/** A program that asks is told the looks of who typed last, and before anybody did, of who sizes it. */
function paint({ typist, sizing }: Room, terminal: Terminal): void {
  const { looks } = typist ?? sizing.at(-1) ?? {};
  if (looks) terminal.looks?.(looks);
}

/** It takes the size from nobody. */
const yields = ({ alone, behind }: Place): boolean => alone || behind;
/** What only a window has that nobody is at is there for whoever comes. */
const isFree = ({ sizing }: Room): boolean => sizing.length > 0 && sizing.every(({ behind }) => behind);
/** The size it has now is wanted whoever looks, or not any more. */
function stopWatching(place: Place): void {
  clearInterval(place.watching);
  place.alone = false;
}

const say = ({ wire, greeted }: Viewer, word: TerminalWord): void => { if (greeted) wire?.send(JSON.stringify(word)); };
const company = ({ places }: Room, to?: Viewer): void => { for (const { viewer } of places) if (viewer.company && (!to || to === viewer)) say(viewer, { type: "company", is: places.size > 1 }); };

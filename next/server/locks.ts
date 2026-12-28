import { closeSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { Pane } from "../protocol/v1.ts";
import { Refusal } from "./ask.ts";
import type { Found } from "./runtime.ts";

type At = Pick<Found, "id" | "own" | "term" | "made">;
/** Where a terminal stands: its tab and its workspace, by their ids. */
type Place = readonly string[];
/** herdr-core counts its terminals anew once it was started anew, so that when it was made tells which one is meant. */
const termOf = ({ id, term, made }: At): string => `${term ?? id}${made === undefined ? "" : ` ${made}`}`;
/** The name of its file: Windows takes no `*`. */
const nameOf = (term: string): string => encodeURIComponent(term).replaceAll("*", "%2A");
/** A runtime that has just been started may leave terminals out for a moment. One that is missing for so long is gone. */
const GONE_MS = 60_000;

/** Begins the file of a pane that today's Ovis had locked, by its id, until a reading tells its terminal. No terminal has a space in the name of its file. */
const WAITS = "before ";

/**
 * The agents of this PC that somebody locked: no Ovis ends one. A lock is kept by the terminal, so that it goes along to
 * another tab or workspace, and is over once that terminal is: no other gets its name. Each is a file of its own in
 * `folder`, so that two servers with one state folder take none from each other. In it stands where the terminal was.
 */
export class Locks {
  #names: ReadonlySet<string> = new Set();
  /** The folder could not be read just now: another server may have locked one more, so that none is ended. */
  #isUnsure = false;
  /** By its pane, each terminal there is or was. */
  #here = new Map<string, string>();
  /** By the name of its file, where each terminal stood last, and since when it is missing. */
  #stood = new Map<string, { place: Place; missing?: number }>();
  /** Those that were missing for too long, and are not looked for again. */
  #gone = new Set<string>();
  /** Those of today's Ovis that are over and could not be dropped: they count no more here. */
  #over = new Set<string>();
  /** Since when a reading had panes in it. */
  #began: number | null = null;

  /** `before`: the panes that today's Ovis had locked, by its ids. It is asked once in the life of a PC: as long as there is no `folder`. */
  constructor(private readonly folder: string | null, before: () => readonly string[] = () => []) {
    if (!this.#read()) this.#fill(before().map((id) => WAITS + encodeURIComponent(id)));
  }

  /** Asked before something ends: another server may have locked one since the last reading. */
  get none(): boolean { this.#read(); return this.#names.size === 0 && !this.#isUnsure; }
  /** Whether that one is locked, for who is told of it. */
  has({ id, own }: Pick<Pane, "id" | "own">): boolean {
    const term = this.#here.get(id);
    return this.#names.has(WAITS + encodeURIComponent(own ?? id)) || (term !== undefined && this.#names.has(nameOf(term)));
  }
  /** The same for who ends it. The error says that nobody knows. */
  guards(pane: Pick<Pane, "id" | "own">): boolean {
    if (this.#isUnsure) throw new Refusal(`Which agents are locked could not be read. Look why this folder cannot be opened: ${this.folder}`);
    return this.has(pane);
  }
  /** Whether a locked one stood in that tab or workspace that the runtime left out just now; or may stand there, as nothing has told yet where one is that today's Ovis had locked. */
  misses(place: string): boolean { return (place !== "" && [...this.#names].some((name) => name.startsWith(WAITS))) || [...this.#stood].some(([name, { place: stood, missing }]) => missing !== undefined && stood.includes(place) && this.#names.has(name)); }

  /** The error says why it is not kept: then it is as it was. */
  set({ id, own }: Pick<Pane, "id" | "own">, on: boolean): void {
    const term = this.#here.get(id), before = WAITS + encodeURIComponent(own ?? id);
    if (term === undefined) throw new Error("There is no such pane any more");
    // one that could not be written down anew yet stands there under its earlier name
    if (!on && this.#names.has(before)) this.#put(before, false);
    this.#put(nameOf(term), on);
  }

  /** Panes there are, as the runtime just said, and where each stands. */
  reads(panes: readonly At[], placeOf: (pane: string) => Place = () => []): void {
    const now = Date.now(), named = new Set<string>();
    this.#read();
    // an id is given again, and that one was never locked
    if (this.#began !== null && now - this.#began > GONE_MS && !this.#isUnsure) for (const name of [...this.#names]) if (name.startsWith(WAITS)) try { this.#put(name, false); } catch (error) { this.#over.add(name); this.#read(); console.warn("The lock of an agent that is gone could not be dropped:", error); }
    for (const pane of panes) {
      const term = termOf(pane), name = nameOf(term), before = WAITS + encodeURIComponent(pane.own ?? pane.id), place = placeOf(pane.id), stood = this.#stood.get(name)?.place;
      this.#here.set(pane.id, term);
      this.#stood.set(name, { place });
      this.#gone.delete(name);
      named.add(name);
      // where it cannot be written down now the next reading tries again
      if (this.#names.has(before)) try { this.#put(name, true); this.#put(before, false); } catch (error) { console.warn("The lock of an agent could not be kept:", error); }
      else if (this.#names.has(name) && stood?.join() !== place.join()) this.#places(name);
    }
    if (panes.length > 0) this.#began ??= now;
    if (this.#began === null) return;
    // a server that has just started knows from the file where one stood that is missing
    for (const name of this.#names) if (!name.startsWith(WAITS) && !named.has(name) && !this.#stood.has(name) && !this.#gone.has(name)) this.#stood.set(name, { place: this.#placeIn(name) });
    for (const [name, stood] of this.#stood) if (!named.has(name)) { stood.missing ??= now; if (now - stood.missing > GONE_MS) {
      this.#stood.delete(name); this.#gone.add(name);
      // its place may be another's by the next start
      if (this.#names.has(name)) this.#places(name);
    } }
  }

  /** false where there is no folder. What was known stays. */
  #read(): boolean {
    if (!this.folder) return true;
    try { this.#names = new Set(readdirSync(this.folder).filter((name) => !this.#over.has(name))); this.#isUnsure = false; } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") { this.#isUnsure = false; return false; }
      if (!this.#isUnsure) console.warn("The locks of the agents could not be read:", error);
      this.#isUnsure = true;
    }
    return true;
  }

  /** Makes the folder with all of these in it at once: another server that finds it takes it for whole. */
  #fill(names: readonly string[]): void {
    this.#names = new Set(names);
    if (!this.folder) return;
    const made = `${this.folder}.${process.pid}`;
    try {
      mkdirSync(made, { recursive: true, mode: 0o700 });
      for (const name of names) this.#write(join(made, name), name);
      renameSync(made, this.folder);
    } catch (error) {
      rmSync(made, { recursive: true, force: true });
      // the other one was first
      if (!this.#read()) console.warn("The locks of the agents could not be kept:", error);
    }
  }

  #says(name: string): string { return JSON.stringify(this.#stood.get(name)?.place ?? []); }
  #write(file: string, name: string): void { writeFileSync(file, this.#says(name), { mode: 0o600 }); }
  /** Where it stands now, for a server that starts later. One that another server has just let go of is not made again. */
  #places(name: string): void {
    if (this.folder) try {
      const file = openSync(join(this.folder, name), "r+");
      try { ftruncateSync(file); writeSync(file, this.#says(name)); } finally { closeSync(file); }
    } catch { /* it was let go of, or stands there as before */ }
  }
  #placeIn(name: string): Place {
    try { const place: unknown = JSON.parse(readFileSync(join(this.folder!, name), "utf8")); return Array.isArray(place) ? place.filter((id) => typeof id === "string") : []; } catch { return []; }
  }

  #put(name: string, on: boolean): void {
    if (this.folder) {
      // somebody deleted it: what was known is written again with the new one
      if (on && !this.#read()) this.#fill([...this.#names]);
      const file = join(this.folder, name), had = this.#names.has(name);
      if (on) try { this.#write(file, name); } catch (error) {
        // a full disk leaves an empty one, by which it would be locked
        if (!had) rmSync(file, { force: true });
        throw error;
      } else rmSync(file, { force: true });
      this.#read();
    }
    // also where the folder is gone, and what was known stays
    const next = new Set(this.#names);
    if (on) next.add(name); else next.delete(name);
    this.#names = next;
  }
}

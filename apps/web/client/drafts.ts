import { TEXTS_MOVED } from "../../../packages/wire/texts.ts";
import { isHeldFor } from "./holds.ts";
import { inTime, kept, keptUnder, onKept, STORE_MS, write } from "./kept.ts";
import { joined, labelOf, NO_PICTURES, numberedBeside, type Pictures, samePictures, standing, withNames } from "./labels.ts";
import { later } from "./later.ts";
import { uuid } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { paneOf } from "./pcs.ts";
import { lay, type Note, note, noted, notedIn } from "./noted.ts";
import { isTaken, leased, LEASE_MS, oldName, oldPane, recall, remember } from "./remember.ts";
import { fits, keptRun, runOf, RUNTIME } from "./run.ts";
import { soon } from "./soon.ts";

/** What somebody has written and not sent, for one pane; `to` is the question it was begun as an answer to. */
export interface Draft { text: string; /** Those that have no label in it (labels.ts). */ files: readonly File[]; pictures?: Pictures | undefined; to?: string | undefined; /** Its mark, the same in every window that shows it. With what goes out it makes the request (`requestFor` in outbox.ts), so that goes once, whichever of them sends it. */ mark?: string | undefined }

const NOTHING: readonly File[] = [], NONE: Draft = { text: "", files: NOTHING };
/** Whether nothing was written, chosen or taken out between the two. */
export const isSame = (one: Partial<Draft>, other: Partial<Draft>): boolean => one.text === other.text && one.to === other.to && one.files!.length === other.files!.length && one.files!.every((file, i) => file === other.files![i]) && samePictures(one.pictures, other.pictures);

const MESSAGE = "ovis:composer-draft:", LINE = "|line", GONE = "ovis:next-gone-pc";
/** Where the old client has the words of a pane: what is begun in one of the two goes on in the other. `|line` behind a pane is what waits for its terminal. */
const placeOf = (pane: string): string => pane.endsWith(LINE) ? `ovis:terminal-line:${oldPane(pane.slice(0, -LINE.length))}` : MESSAGE + oldPane(pane);
/** Words with labels, by that place, which has the names of the pictures instead: no other client has the pictures. They count while it still has `named`, and the pictures here are those of the same `set`. */
const LABELS = "ovis:next-labels:";
interface Labelled { named: string; text: string; set: string | undefined }
/** Beside the words, the mark of the draft from its first letter until it is sent or emptied. */
const MARK = "ovis:next-draft-mark:";
const addressOf = (pane: string): string => pane.slice(0, pane.indexOf("|"));

/** What that place does not have: files, an answer, words it may not or cannot take. `secret`: the words stand on no disk. */
/** Why words left their panes: as the runtime began anew, as a line was dead, and then also what was not kept. */
type Why = "restarted" | "cut" | "unkept";
export interface Own { files: readonly File[]; pictures?: Pictures | undefined; /** Another one with each other picture. */ set?: string | undefined; to?: string | undefined; text?: string; secret?: true; /** As in noted.ts: the later one is the higher one. */ n?: number }
/** It is kept by the pane and what its PC ran then, so that what is written for a later pane of the same name is not put in its place. */
const RAN = "|run ", idOf = (pane: string, run: string | undefined): string => run === undefined ? pane : pane + RAN + run;

/** Puts `words` where the old client reads them, null for none; false where they do not stand there then. */
function put(place: string, words: string | null): boolean {
  if (recall(place) === words) return true;
  const message = place.startsWith(MESSAGE), only = place.replace("draft", "agent-only"), quotes = message && words !== null && /^>/m.test(words);
  // its word of whose conversation the draft was begun in is about the words before
  if (message) remember(`ovis:composer-thread:${place}`, null);
  // and it never types a quote into a shell, which it knows by this mark alone
  if (quotes) remember(only, "1");
  if (!quotes || recall(only) !== null) remember(place, words);
  if (words !== null && recall(place) === words) return true;
  // older words may stand there still
  remember(place, null);
  if (message) remember(only, null);
  return words === null;
}

/** What the store had, `was`, with what came into the box before it said so. */
function withLate(was: Own, own: Own | undefined): Pick<Own, "files" | "pictures" | "text"> {
  // the words of those here may stand elsewhere, so the earlier ones get other numbers
  const now = own?.pictures ?? NO_PICTURES, here = `${own?.text ?? ""}${[...now.keys()].map(labelOf).join("")}`, { text, files, pictures } = numberedBeside({ text: here, pictures: now }, { text: "", ...was }), stands = standing(was.text ?? "", was.pictures);
  // the words of its other pictures stood elsewhere, and may have been written over since
  return { text: [text, own?.text].filter(Boolean).join("\n\n"), files: [...Array.from(was.pictures ?? []).flatMap(([n, file]) => stands.has(n) ? [] : [file]), ...files, ...own?.files ?? NOTHING], pictures: new Map([...pictures, ...now]) };
}

/** Where an earlier release may have kept a key or a password, and writes one at any time while a tab is still open on it. */
const MAY_HOLD = /^ovis:(?:terminal-line|terminal-draft|unsent|pane-carried):/;
/** What finds one, loaded only where there is such a place. */
let old: typeof import("./old-input.ts") | undefined;
/** Takes such off this device, wherever it may be or from `place` alone: before it gives anything back where that is loaded. False where it cannot be. */
async function forgetOld(place?: string): Promise<boolean> {
  try {
    const names = place === undefined ? Object.keys(localStorage).filter((name) => MAY_HOLD.test(name)) : [place];
    if (names.length > 0) (old ??= await import("./old-input.ts")).forgetOldInput(names);
    return true;
  } catch (error) { console.warn(error); return false; }
}

/** Says where words are that no box shows. */
export const useLeft = later(() => import("./left.tsx"), "first");
/** Opens them, over the pane that they may go into. */
export const ASK_UNSENT = "ovis:ask-unsent", askUnsent = (chat: string): void => { dispatchEvent(new CustomEvent(ASK_UNSENT, { detail: chat })); };

/** The drafts of this device, by pane. They are read before the first screen, so a box never fills under one's hands. */
export class Drafts {
  /** What the boxes show, of the panes that were asked for. */
  #shown = new Map<string, Draft>();
  /** By `idOf`. */
  #own: Map<string, Own>;
  /** What each PC runs now, by address; `sure` once it said so itself. */
  #runs = new Map<string, { pc: PcView; run: string; sure: boolean }>();
  #left = new Map<string, readonly Why[]>();
  #gone = "";
  #changed = new Set<() => void>();
  /** Counts what did not come from the box itself: then the box takes the draft over. */
  #given = 0;
  /** By `idOf`, counts its changes: what was read is worth something only while nothing newer came. */
  #turn = new Map<string, number>();
  /** What is read last of each, by `idOf`. */
  #reads = new Map<string, Promise<void>>();
  /** Until the old client's sending is over, which ends by itself where that client was closed over it. */
  #until = 0;
  #saved: Promise<boolean> = Promise.resolve(true);
  /** While the store has not said yet what it has: what was noted, as it is shown until then, by `idOf`. */
  #early: Map<string, { own: Own | undefined; note: Note }> | null = null;
  /** What others have kept since then, by `idOf`. Its files are put together with what is written here once the store has answered, and are not shown before: they would be taken for chosen here. */
  #since = new Map<string, Own>();
  #aside: Promise<void>[] = [];
  /** The counts of what this window has kept since then: that is no news to it. */
  #mine = new Set<number>();
  /** What this window noted last of each, by `idOf`, until the store has that. */
  #noted = new Map<string, string>();

  private constructor(own: Map<string, Own>) {
    this.#own = own;
    this.#gone = recall(GONE) ?? "";
    onKept((key) => {
      if (!key.startsWith("draft:")) return;
      const id = key.slice("draft:".length);
      if (this.#early) this.#aside.push(this.#lookAside(id)); else void this.#fetch(id);
    });
    // the words, and those that the old client has under way, from another tab of either client, or since this page was put aside
    const hears = (key: string | null, newValue: string | null): void => {
      if (key === null || key === GONE) { const now = recall(GONE) ?? ""; if (now !== this.#gone) { this.#gone = now; this.#tell(); } }
      const looked = key === null || MAY_HOLD.test(key) ? forgetOld(key ?? undefined) : null;
      const id = notedIn(key);
      if (id !== undefined) void this.#hear(id);
      if (key === null || /^ovis:(?:next-draft-mark|composer|next-labels|terminal-line|pane-lifetime|pending|queue)/.test(key)) this.#again();
      // words left their panes there; a copy did not
      if (!key?.startsWith("ovis:unsent:") || !newValue) return;
      const { machine_id, copy } = JSON.parse(newValue) as { machine_id: string; copy?: true }, address = [...this.#runs.keys()].find((one) => oldName(one) === machine_id);
      if (address !== undefined && !copy) void looked?.then(() => { if (recall(key) !== null) this.#leaves(address, "restarted"); });
    };
    window.addEventListener("storage", ({ key, newValue }) => { hears(key, newValue); });
    window.addEventListener(TEXTS_MOVED, () => { hears(null, null); });
    window.addEventListener("pageshow", ({ persisted }) => { if (persisted) { void forgetOld(); this.#return(); this.#again(); } });
  }

  static async open(): Promise<Drafts> {
    // what other windows keep from here on: what is read may be from before that, and their notes of it are gone by then
    const heard = new Set<string>(), quiet = onKept((key) => { if (key.startsWith("draft:")) heard.add(key.slice("draft:".length)); });
    // read before this page notes any of its own
    const notes = noted(), all = keptUnder<Own>("draft:").then((all) => { lay(all, notes); return all; }), clean = forgetOld(), here = await soon(all, STORE_MS, "store"), drafts = new Drafts(here ?? new Map());
    if (!here) drafts.#early = new Map();
    // nobody has the drafts before
    await clean;
    // what another window wrote meanwhile. The rest stay noted until somebody writes there: that window may be about to keep a file with them
    const last = (all: readonly Note[]): Map<string, string> => new Map(all.map(({ id, raw }) => [id, raw])), then = last(notes);
    const settle = (): Promise<void>[] => {
      const now = last(noted()), reads: Promise<void>[] = [];
      drafts.#early = null;
      quiet();
      for (const id of new Set([...then.keys(), ...now.keys(), ...heard])) {
        // the store has nothing of words that may stand on no disk
        if (drafts.#own.get(id)?.secret) continue;
        // the words are there with the note at once, their files with the reading
        if (now.has(id) && now.get(id) !== then.get(id)) reads.push(drafts.#hear(id)); else if (!now.has(id) || heard.has(id)) reads.push(drafts.#fetch(id));
      }
      return reads;
    };
    // as they stand by now: nobody told this page of what another window noted while it waited for the store
    if (!here) for (const { id } of noted()) void drafts.#hear(id);
    // nobody is to write on in what is no longer so
    if (here) await soon(Promise.all(settle()), STORE_MS, "store"); else void all.then(async (read) => {
      // more may be told of while that is waited for
      for (let i = 0; i < drafts.#aside.length; i += 1) await drafts.#aside[i];
      const all = new Map([...read, ...drafts.#since]);
      for (const [id, was] of all) {
        // it is shown already, and what was written since goes on from there: the store adds the files alone
        const early = drafts.#early?.get(id);
        if (early) {
          const own = drafts.#own.get(id);
          // the note may be later than what was read, and gone by now
          if (own === early.own) { drafts.#own.set(id, was); lay(drafts.#own, [early.note]); } else drafts.#keep(id, { files: [...was.files, /* their names stood there in place of their labels */ ...was.pictures?.values() ?? [], ...own?.files ?? NOTHING], ...own?.set !== undefined && { pictures: own.pictures, set: own.set }, to: own?.to, ...own?.text && { text: own.text }, ...own?.secret && { secret: true } });
          continue;
        }
        const own = drafts.#own.get(id), writes = own !== undefined || !!drafts.#shown.get(id.split(RAN)[0]!)?.text;
        // what was put into the box meanwhile comes after it, and is no answer as that was. And what went from there took this off the disk
        if (drafts.#turn.has(id) || (writes && was.to !== undefined)) drafts.#keep(id, { ...was, ...own, to: writes ? own?.to : was.to, ...withLate(was, own) }); else drafts.#own.set(id, was);
      }
      void settle();
      // of another run, or from before that was known: they come to their place as at a start
      const others = new Set([...all.keys()].filter((id) => id !== drafts.#id(id.split(RAN)[0]!)).map(addressOf)), pcs = [...others].flatMap((address) => drafts.#runs.get(address)?.pc ?? []);
      for (const address of others) drafts.#runs.delete(address);
      drafts.follow(pcs);
      drafts.#again();
    });
    return drafts;
  }

  readonly given = (): number => this.#given;
  /** Over once this device's disk has all that was written so far, in whose order it is written. */
  readonly saved = (): Promise<unknown> => this.#saved;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** What the PCs run decides which words are of their panes. Called before anybody asks for a draft. */
  follow(pcs: readonly PcView[]): void {
    for (const pc of pcs) {
      // while its runtime is down a PC cannot say what it runs: until then all is of the last one
      const { address } = pc, said = runOf(pc), run = said ?? keptRun(address), sure = said !== undefined && pc.connection === "live", was = this.#runs.get(address);
      if (run === undefined || (was?.run === run && (was.sure || !sure))) { if (was) was.pc = pc; continue; }
      this.#runs.set(address, { pc, run, sure });
      const old = new Map<string, Own>();
      for (const [id, own] of this.#own) if (addressOf(id) === address) {
        const [pane = "", ran] = id.split(RAN), now = idOf(pane, run);
        // what is noted alone may have files, which the store has not said yet
        if (id === now || this.#early?.has(id)) continue;
        if (ran === undefined && !this.#own.has(now)) {
          // written before the PC ever said what it runs
          this.#keep(now, own);
          this.#own.delete(id);
          this.#save(id);
        } else if (sure) {
          // at once: the boxes are of other terminals now
          old.set(id, own);
          this.#own.delete(id);
        }
      }
      this.#again();
      if (sure && (old.size > 0 || (was && was.run !== run) || !fits(address, run) || !keptRun(address, RUNTIME))) this.#settle(address, old, (pane) => was && paneOf(was.pc, pane)?.title);
    }
  }
  /** What was written in an earlier run leaves the panes at `address`: `old`, by `idOf`. What nothing can take stays on this device's disk, and is tried `again`. */
  #settle(address: string, old: Map<string, Own>, title: (pane: string) => string | undefined, again = false, why: Why = "restarted"): void {
    import("./earlier.ts").then(async ({ inWords, settle }) => {
      const texts = await Promise.all([...old].map(async ([id, own]) => {
        const [pane = "", ran] = id.split(RAN), line = pane.endsWith(LINE);
        return { pane: pane.slice(address.length + 1).replace(/\|(?:line|card)$/, ""), text: { kind: line ? "line" as const : "message" as const, text: await inWords(own), ...why === "cut" && { unsure: true as const } }, ran, left: () => { old.delete(id); this.#save(id); } };
      }));
      const { left, were, all } = await settle(address, () => this.#runs.get(address)!, texts, title);
      // of those that were there before, this page has said so by the second time
      if (left > 0 || (were > 0 && !again)) this.#leaves(address, why);
      // what looks like a key to something is written down nowhere
      else if (why === "cut" && all && were === 0) this.#leaves(address, "unkept");
      else this.#tell();
      // all that reads what is kept by a pane reads it again
      window.dispatchEvent(new Event(TEXTS_MOVED));
      if (!all) throw new Error("no room for what was not sent");
    }).catch((error: unknown) => { console.warn(error); setTimeout(() => { this.#settle(address, old, title, true, why); }, 10_000); });
  }
  /** Why words left the panes at `address`, as its runtime restarted or its line was gone, or whether a message for a gone PC was kept for recovery. */
  left(address: string): string | false { return this.#left.get(address)?.join(" ") ?? (this.#gone || false); }
  #leaves(address: string, why: Why): void {
    const had = this.#left.get(address) ?? [];
    if (!had.includes(why)) this.#left.set(address, [...had, why]);
    this.#tell();
  }
  addGone(flags: string): void {
    // another tab may have written more there, which this one is told of only later
    const all = (recall(GONE) ?? this.#gone) + flags;
    this.#gone = ["s", "u", "f"].filter((flag) => all.includes(flag)).join("");
    remember(GONE, this.#gone);
    this.#tell();
  }
  readLeft(address: string): void { if (!this.#left.delete(address)) { this.#gone = ""; remember(GONE, null); } this.#tell(); }

  /** Whether a file is on its way into this box, which does not hold it yet, as coming.ts knows. */
  comes = (_pane: string): boolean => false;

  /** This page goes away: what waits for its files to be read is not sent any more, and stays in its box. */
  leaves = false;

  /** Whether something is written for `pane` that nobody has sent: a message with its files, one that is held in its chat, an answer, a line for its terminal, or what is said on a passage, saved or half written. */
  holds(pane: string): boolean {
    if (this.comes(pane) || isHeldFor(pane) || ["", LINE, "|card"].some((what) => { const { text, files } = this.of(pane + what); return text.trim() || files[0]; })) return true;
    // as chat/comments.ts and chat/passage.tsx keep them. The old client may be sending them just now
    const said = `ovis:reply-comments:${oldPane(pane)}`;
    if ((recall(said) ?? "[]") !== "[]" && !isTaken(placeOf(pane))) return true;
    try { return Object.keys(sessionStorage).some((key) => key.startsWith(`ovis:reply-comment-draft:${said}\n`)); } catch { return false; }
  }

  of(pane: string): Draft {
    let shown = this.#shown.get(pane);
    if (!shown) this.#shown.set(pane, shown = this.#read(pane));
    return shown;
  }

  /** What the box holds now. `keeps`: it may stand on this device's disk. */
  write(pane: string, draft: Draft, keeps = true): void {
    // an answer is no message, and the old client has a place of its own for one: what stands in this one waits until that is over
    const { text, files } = draft, pictures = standing(text, draft.pictures), to = text || files.length > 0 ? draft.to : undefined, over = this.of(pane).to !== undefined, place = over || to !== undefined ? null : this.#place(pane);
    const shared = keeps && text !== "", named = withNames(text, pictures), stands = place !== null && put(place, shared ? named : null) && shared, id = this.#id(pane), was = this.#own.get(id), set = pictures.size === 0 ? undefined : was?.set !== undefined && samePictures(was.pictures, pictures) ? was.set : uuid();
    if (place !== null) remember(LABELS + place, stands && pictures.size > 0 ? JSON.stringify({ named, text, set } satisfies Labelled) : null);
    this.#keep(id, { files, ...set !== undefined && { pictures, set }, to, ...text && !stands && { text }, ...!keeps && { secret: true } });
    // before another window hears of the words
    const isMarked = place?.startsWith(MESSAGE) && (stands || (!text && files.length > 0));
    if (!isMarked) remember(MARK + pane, null); else if (recall(MARK + pane) === null) remember(MARK + pane, uuid());
    const now = over && to === undefined ? this.#read(pane) : text || files.length > 0 ? { ...draft, pictures, mark: isMarked ? recall(MARK + pane) ?? undefined : undefined } : NONE;
    if (now.text !== text) this.#given += 1;
    this.#shown.set(pane, now);
    this.#tell();
  }

  /** Puts words into the box from elsewhere, after what stands there. `keeps` is asked about all of them. */
  add(pane: string, draft: Draft, keeps: (all: string) => boolean = () => true): void {
    const now = this.of(pane), all = joined(now, draft);
    // with files alone the words stay what they were begun as
    this.put(pane, { ...all, ...!draft.text && { to: now.to } }, keeps(all.text));
  }
  /** Whether the words in this box name pictures that are not here: the store has not given them yet, or never had them. Once somebody writes on there the names are words of theirs. */
  lacks(pane: string): boolean {
    if (this.of(pane).to !== undefined) return false;
    const id = this.#id(pane), own = this.#own.get(id), place = this.#place(pane), there = place === null ? null : recall(place), labels = there === null ? null : recall(LABELS + place), { named, set } = labels === null ? {} as Partial<Labelled> : JSON.parse(labels) as Labelled, is = noted(id)[0]?.is;
    return (set !== undefined && named === there && set !== own?.set) || (is?.set !== undefined && own?.text !== undefined && is.named === own.text && is.set !== own.set);
  }
  /** What was typed into a terminal that was left, and may have arrived: it is kept to be looked at, and stands in no line that an Enter sends. null: it may be a password, and that something was typed is all that is told. */
  unsure(pane: string, text: string | null, title: string): void {
    const address = addressOf(pane);
    if (text === null) this.#leaves(address, "unkept"); else this.#settle(address, new Map([[this.#id(pane), { text, files: [] }]]), () => title, false, "cut");
  }
  /** Whether this device's disk has the words that were just put into this box; undefined where it takes long to say so. */
  stands(pane: string): Promise<boolean | undefined> {
    const place = this.#place(pane);
    return this.#own.get(this.#id(pane))?.text ? inTime(this.#saved) : Promise.resolve(place !== null && recall(place) !== null);
  }
  /** The same for words that come later, as from a terminal that closes: where another run has the pane by then, they go where all of the earlier one went. */
  late(pane: string): (draft: Draft, keeps?: (all: string) => boolean) => void {
    const id = this.#id(pane), stays = this.stays(pane);
    return (draft, keeps) => { if (stays()) this.add(pane, draft, keeps); else this.#settle(addressOf(pane), new Map([[id, draft]]), () => undefined); };
  }
  /** Tells later whether the same run has the pane still. */
  stays(pane: string): () => boolean { const id = this.#id(pane); return () => id === this.#id(pane); }
  /** Puts `draft` into the box from elsewhere, in place of what stands there. */
  put(pane: string, draft: Draft, keeps = true): void { this.#given += 1; this.write(pane, draft, keeps); }

  /** Where the words of a pane stand for both clients, null while they do not: this PC runs something else, or the old client has them under way. */
  #place(pane: string): string | null {
    const address = addressOf(pane), place = placeOf(pane);
    return fits(address, this.#runs.get(address)?.run) && !isTaken(place) ? place : null;
  }
  #id(pane: string): string { return idOf(pane, this.#runs.get(addressOf(pane))?.run); }
  #read(pane: string, was = NONE): Draft {
    const { files = NOTHING, pictures, set, to, text = "" } = this.#own.get(this.#id(pane)) ?? {}, place = this.#place(pane);
    // whatever wrote it, and whenever: nobody sees a line before it was looked at. Until then the box keeps what it has
    if (place !== null && pane.endsWith(LINE) && recall(place)) {
      const looked = forgetOld(place);
      if (!old) { void looked.then((done) => { if (done) this.#again(); }); return was; }
    }
    let there = place === null || to !== undefined ? "" : recall(place) ?? "";
    const labels = there ? recall(LABELS + place) : null, full = labels === null ? null : JSON.parse(labels) as Labelled;
    if (full?.named === there && full.set === set) there = full.text;
    const until = leased(placeOf(pane));
    // a moment later, so that it is over by then
    if (until !== null && until > this.#until) { this.#until = until; setTimeout(() => { this.#again(); }, until + LEASE_MS - Date.now() + 50); }
    const all = [text, there].filter(Boolean).join(pane.endsWith(LINE) ? " " : "\n\n");
    // somebody else wrote there since: a picture without its label goes as any other file. Where a window of these screens sent the words or took them away it went with them, though the store may only tell of that later
    const stands = standing(all, pictures), isGone = place !== null && to === undefined && !all && recall(LABELS + place) === null, loose = isGone ? [] : [...pictures ?? []].flatMap(([n, file]) => stands.has(n) ? [] : [file]);
    return all || files.length + loose.length > 0 ? { text: all, files: loose.length > 0 ? [...loose, ...files] : files, pictures: stands, ...to !== undefined ? { to } : { mark: place === null ? undefined : recall(MARK + pane) ?? undefined } } : NONE;
  }
  #again(): void {
    let fresh = false;
    for (const [pane, was] of this.#shown) {
      const now = this.#read(pane, was);
      const same = isSame(now, was);
      // the window that sent it takes the mark away before the files are gone from the store: it is that draft still
      if (same && (now.mark ?? was.mark) === was.mark) continue;
      this.#shown.set(pane, now);
      if (!same) fresh = true;
    }
    if (fresh) this.#given += 1;
    this.#tell();
  }
  #keep(id: string, own: Own): void {
    const was = this.#own.get(id) ?? { files: NOTHING };
    this.#next(id);
    // the words stand elsewhere: with each letter all files would be written once more
    if (isSame(was, own) && was.secret === own.secret) return;
    if (own.text || own.files.length > 0 || own.pictures?.size) this.#own.set(id, own); else this.#own.delete(id);
    this.#save(id);
  }
  #save(id: string): void {
    const own = this.#own.get(id), n = Math.max(Date.now(), (own?.n ?? 0) + 1, (noted(id)[0]?.n ?? 0) + 1);
    const kept: Own | undefined = !own ? undefined : !own.secret ? { ...own, n } : own.files.length > 0 || own.pictures?.size ? { files: own.files, pictures: own.pictures, set: own.set, to: own.to, n } : undefined;
    if (own) this.#own.set(id, { ...own, n });
    if (this.#early) this.#mine.add(n);
    const { raw, done } = note(id, n, kept && { text: kept.text, to: kept.to, ...kept.set !== undefined && { set: kept.set, named: kept.text && withNames(kept.text, kept.pictures) } }), saving = write(`draft:${id}`, kept);
    this.#noted.set(id, raw);
    this.#saved = saving;
    void saving.then((stands) => {
      if (!stands) return;
      if (this.#noted.get(id) === raw) this.#noted.delete(id);
      done();
    });
    // nobody waits for others while this one is late
    void inTime(saving);
  }
  async #lookAside(id: string): Promise<void> {
    const now = await kept<Own>(`draft:${id}`);
    if (!now || this.#mine.has(now.n ?? 0)) return;
    this.#since.set(id, now);
    // its words are shown at once, as from a note, which may have gone before this window saw it
    const own = this.#own.get(id), { n = 0, text, to, set, pictures } = now;
    if (!this.#early || own !== this.#early.get(id)?.own || n <= (own?.n ?? 0)) return;
    const note: Note = { raw: "", id, n, is: { text, to, ...set !== undefined && { set, named: text && withNames(text, pictures) } } };
    lay(this.#own, [note]);
    this.#early.set(id, { own: this.#own.get(id), note });
    this.#again();
  }
  /** Another window has kept something of it. */
  #fetch(id: string): Promise<void> {
    const turn = this.#next(id), read: Promise<void> = kept<Own>(`draft:${id}`).then((now) => {
      // told of more meanwhile, it is read once more: whoever waits for this waits for that
      if (this.#turn.get(id) !== turn) { const later = this.#reads.get(id); return later === read ? undefined : later; }
      if (now) this.#own.set(id, now); else this.#own.delete(id);
      lay(this.#own, noted(id));
      this.#again();
    });
    this.#reads.set(id, read);
    return read;
  }
  /** Another window has noted something of it, which the store may never have. As it stands now: this one may have written since. The files the store alone has. */
  async #hear(id: string): Promise<void> {
    const notes = noted(id);
    if (!notes[0] || notes[0].raw === this.#noted.get(id)) return;
    lay(this.#own, notes);
    this.#again();
    if (this.#early) this.#early.set(id, { own: this.#own.get(id), note: notes[0] }); else await this.#fetch(id);
  }
  /** This page was put aside, and heard nothing of the others meanwhile. What the store did not take from it is nowhere else. */
  #return(): void {
    const all = new Set(noted().map(({ id }) => id));
    for (const id of new Set([...all, ...[...this.#shown.keys()].map((pane) => this.#id(pane))])) if (all.has(id)) void this.#hear(id); else if (!this.#early && !this.#noted.has(id) && !this.#own.get(id)?.secret) void this.#fetch(id);
  }
  #next(id: string): number {
    const turn = (this.#turn.get(id) ?? 0) + 1;
    this.#turn.set(id, turn);
    return turn;
  }
  #tell(): void { for (const changed of this.#changed) changed(); }
}

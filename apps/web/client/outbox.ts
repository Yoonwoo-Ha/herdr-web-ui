import { Failure, Receipt, type Question } from "../../../packages/wire/v1-first.ts";
import { atOnce, inTime, keep, keptUnder, onKept, STORE_MS, write } from "./kept.ts";
import { recall, remember } from "./remember.ts";
import { soon } from "./soon.ts";
import { fetch, isElsewhere, isReached } from "./way.ts";

/** A file of a message: the bytes until the PC has it, then where the PC keeps it. */
export interface Attached { name: string; file: File; path?: string | undefined; /** Of a picture: its number in the words (labels.ts). */ n?: number }

/** Why a PC did not take a file: as it says that, in English, with its code for it, where it has one. */
export type Unkept = Pick<Failure["error"], "code" | "message">;

/** An answer or a message on its way, and what became of it. */
export interface Sent {
  /** Made once per tap. The PC does nothing twice for one, so it is asked again until it says what became of it. */
  request: string;
  address: string;
  pane: string;
  made: number;
  what:
    | { kind: "answer"; conversation?: string | undefined; question: Question; options: string[]; text: string | null }
    /** `after`: the newest entry of the chat when it was written, or of one that was not here yet, when it was typed, as its PC tells. Its own entry comes later than that one. */
    /** `over`: the words in the line of the terminal that this one takes the place of. */
    | { kind: "message"; text: string; files: Attached[]; conversation: string | null; after: string | null; /** By so much this device's clock was ahead of its PC's, as that was told last. */ ahead?: number | undefined; over?: string | undefined; /** The agent was started with it: its record says whether it heard it. */ begun?: true | undefined; /** That of its PC as it was written. */ run?: string | undefined };
  /** `waiting`: for a connection. `expired`: found none in time and is not sent by itself. `missing`: a message that was delivered, and that the record goes on without. The others are the PC's words. */
  state: "sending" | "waiting" | "expired" | "missing" | "delivered" | "gone" | "refused" | "unclear";
  /** It may have arrived already, though no answer to it did: a connection can end between the two. */
  unsure?: boolean | undefined;
  /** Each of its tries is noted beside it before it goes out (`TRY`). One without this is from before that was so: nobody knows of its tries. */
  noted?: true;
  /** How many percent of its files the PC has, while they are on their way. */
  far?: number | undefined;
  /** The last stop that had put words back into the line as this was written, as its tab knows it: another tab that hands it over names this one, and never its own. */
  stop?: string | undefined;
  /** This page hands it over now: its words may be with the PC. Without it, it waits for one before it. */
  turn?: true | undefined;
  /** Of none that is on its way: somebody holds it (holds.ts), and it goes once they say so. `before`: its terminal is another one since. */
  waits?: "now" | "before";
  /** Stopped because an earlier message for the same conversation expired before it. */
  held?: true | undefined;
  /** Its files are there and its words went after them, maybe from another tab: from then on nobody can take it back. */
  went?: true;
  why?: Extract<Receipt, { result: "refused" }>["why"];
  /** Why its PC did not take one of its files. */
  error?: Unkept | undefined;
  /** The PC stopped before Enter, so the draft must be restored without retrying it. */
  noEnter?: true | undefined;
  /** The words that stood in that line, where a message can take their place. */
  draft?: string | undefined;
  /** Of a message: its conversation and the entry it was there, once the record had it. Somebody may take it back there later. */
  entry?: string;
  /** Its terminal has shown it, or it was over as far as that told, when there was no record yet: only where that goes on without it is it missing then. */
  shown?: true;
  /** A command: it opened a view of its own in the terminal. */
  opened?: true | undefined;
  /** Written where unsent texts are recovered, after its PC left the list. */
  left?: true | undefined;
  /** When it ended. Without it while this page alone says so, and the store has not yet. */
  settled?: number | undefined;
}

/** So long an answer is worth something, and so long a message without a known conversation or PC waits. */
const ANSWER_LIVES_MS = 15 * 60_000, MESSAGE_LIVES_MS = 10 * 60_000;
const AGAIN_MS = 3_000;
/** So long until words are tried again that the device had no room to keep for recovery. */
const RECOVERS_MS = 10_000;
/** The PC types and looks for some seconds; one silent for this long was lost on the way. */
export const PATIENCE_MS = 30_000;
/** Settled ones are kept this long, for the line in the chat that says what was answered. */
const REMEMBERED_MS = 7 * 24 * 60 * 60_000;

/**
 * Beside a message (`sent:`), each of its tries is written down before it goes out, and taken out only by an answer that says
 * for certain that this one did not arrive. So whatever page or tab reads it later knows whether the PC may have it: one
 * without such a note never left, or surely did not arrive. Once it is settled its notes go with that.
 */
const TRY = "try:";
/** A try does not wait for a store that is late. Its note is here until that has it, at once, so a page that ends then leaves it all the same. With the time. */
const QUICK = "ovis:next-try:";
const quick = (): string[] => { try { return Object.keys(localStorage).flatMap((key) => key.startsWith(QUICK) ? [key.slice(QUICK.length)] : []); } catch { return []; } };
const requestOf = (note: string): string => note.slice(0, note.indexOf("|"));
/** Of which messages there are `notes`, or such quick ones. */
const triedIn = (notes: Iterable<string>): Set<string> => new Set([...notes, ...quick()].map(requestOf));
/** As it was written down, with what its notes tell. */
const noticed = (sent: Sent, tried: ReadonlySet<string>): Sent => isOpen(sent) ? { ...sent, unsure: tried.has(sent.request) || !sent.noted || undefined } : sent;

/** What is pasted and too long for a box becomes such a file. */
export const PASTED = /^pasted-text(?:-\d+)?\.txt$/;

export const isOpen = ({ state }: Pick<Sent, "state">): boolean => state === "sending" || state === "waiting";
/** It did not arrive, or nobody knows: something a person has to be told. */
export const isTrouble = ({ state, waits }: Sent): boolean => (state === "expired" && !waits) || state === "missing" || state === "gone" || state === "refused" || state === "unclear";
/**
 * How much is known of a message, from nothing on: it is on its way, or the store has not said yet that it ended. It ran out of time.
 * Its words were kept for recovery, too. Its PC answered. It was delivered. No record has it. Its terminal has shown it. The record goes on without it all the same. This is its entry there.
 * Only what says more is written over what stands, whatever a tab read before, and what is gone stays gone.
 */
const says = ({ state, settled, left, entry, shown }: Sent): number =>
  settled === undefined ? 0 : entry !== undefined ? 8 : state === "missing" ? (shown ? 7 : 5) : state === "delivered" ? (shown ? 6 : 4) : state !== "expired" ? 3 : left ? 2 : 1;
/** The last answer given to `question` from this device. */
export const answerTo = (sent: readonly Sent[], address: string, question: Question): Sent | undefined =>
  sent.filter((sent) => sent.address === address && sent.what.kind === "answer" && sent.what.question.id === question.id).pop();

/** Whether it was written for the same conversation. */
const isAfter = (one: Sent, first: Sent): boolean => one.address === first.address && one.pane === first.pane && one.what.kind === "message" && first.what.kind === "message" && one.what.conversation === first.what.conversation;

/** A key for a dialog is of this moment, and words for one may be a secret: they are not written down. */
const isKept = ({ what }: Sent): boolean => what.kind !== "answer" || !what.question.screen;

/** Of what was sent to a pane, the command whose view may stand in its terminal: the last thing that went in, and not long ago. */
export function openedIn(sent: readonly Sent[], now = Date.now()): Sent | undefined {
  const last = sent.findLast(({ state }) => state === "delivered");
  return last?.opened && now - last.settled! < 10 * 60_000 ? last : undefined;
}

/** Everything that was sent from this device and not forgotten yet. It outlives the page, so a tap is never lost. */
export class Outbox {
  #items: readonly Sent[] = [];
  #changed = new Set<() => void>();
  /** What is being handed over, one at a time for each pane and kind: a message never overtakes the one before it. */
  #busy = new Set<string>();
  #wake = new Set<() => void>();
  /** Those not written down yet, which reading what is written would lose. */
  #writing = new Set<string>();
  /** Those that could not be written down, or not yet: only this page has them. */
  #loose = new Set<string>();
  /** Those written in this tab, also before it was loaded again. */
  readonly #own = new Set(ownBefore());
  /** What was read before that was forgotten may still have it. */
  #forgotten = new Set<string>();
  /** PCs currently in the list; null until known. */
  #known: ReadonlySet<string> | null = null;
  /** Those whose words are being kept for recovery, or could not be a moment ago. */
  #recovering = new Set<string>();
  /** Called once an expired message's PC is gone from the list, to keep its words for recovery. */
  onGone?: (sent: Sent) => Promise<boolean>;

  static async open(onGone?: (sent: Sent) => Promise<boolean>): Promise<Outbox> {
    const outbox = new Outbox();
    if (onGone) outbox.onGone = onGone;
    onKept((key) => { if (key.startsWith("sent:")) void outbox.#read(); });
    await soon(outbox.#read(), STORE_MS, "store");
    return outbox;
  }

  readonly items = (): readonly Sent[] => this.#items;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  #begin(address: string, pane: string, what: Sent["what"], request: string): Sent {
    const stop = what.kind === "message" ? gaveBack(`${address}|${pane}`) : undefined;
    this.#own.add(request);
    try { sessionStorage.setItem(OWN, [...this.#own].slice(-MOST_OWN).join(" ")); } catch { /* until the page is loaded again */ }
    return { request, address, pane, made: Date.now(), what, state: "sending", noted: true, ...stop !== undefined && { stop } };
  }
  /** Sends what was held in the store under `held`, if it still `isFree`. It goes from there and is written down here in one moment, so that one window alone sends it and none loses it. */
  async release(held: string, isFree: (kept: unknown) => boolean, address: string, pane: string, what: Sent["what"]): Promise<void> {
    const sent = this.#begin(address, pane, what, uuid());
    let mine = false;
    // it has its place before whatever is said meanwhile, which waits for it
    this.#writing.add(sent.request);
    this.#items = [...this.#items, sent];
    this.#tell();
    const all = atOnce([held], (now) => { mine = isFree(now.get(held)); return new Map<string, unknown>(mine ? [[held, undefined], [`sent:${sent.request}`, sent]] : []); });
    const done = await inTime(all);
    this.#writing.delete(sent.request);
    if (!done || !mine) {
      this.#items = this.#items.filter((one) => one !== sent);
      this.#tell();
    }
    this.#work();
    // what comes behind it does not wait for a store that gives no answer; where that took it from there after all, it goes then
    // unless somebody took the message back meanwhile
    if (done === undefined && await all && mine && !this.#forgotten.has(sent.request)) {
      this.#items = [...this.#items, sent];
      this.#tell();
      this.#work();
    }
  }

  /** It is over once the message cannot go with this page any more: it is written down, or where it cannot be, settled. */
  send(address: string, pane: string, what: Sent["what"], /** Of one that its PC has already, or that another window may send as well. */ request = uuid()): Promise<void> {
    // the other window was first
    if (this.#items.some((sent) => sent.request === request)) return Promise.resolve();
    const sent = this.#begin(address, pane, what, request);
    this.#items = [...this.#items, sent];
    this.#tell();
    // on its way only once it is written down, or a page that dies now would forget it
    this.#writing.add(sent.request);
    const written = isKept(sent) ? write(`sent:${sent.request}`, sent) : Promise.resolve(true);
    return inTime(written).then((kept) => {
      this.#writing.delete(sent.request);
      if (!kept) this.#loose.add(sent.request);
      this.#work();
      // once it is written down after all another tab may take it back
      if (!kept) return Promise.race([this.#settled(sent.request), written.then((kept) => kept ? void this.#loose.delete(sent.request) : this.#settled(sent.request))]);
    });
  }

  #settled(request: string): Promise<void> {
    return new Promise((resolve) => {
      const look = (): void => { if (!this.#items.some((sent) => sent.request === request && isOpen(sent))) { this.#changed.delete(look); resolve(); } };
      this.#changed.add(look);
      look();
    });
  }

  forget(request: string): void {
    this.#forgotten.add(request);
    this.#items = this.#items.filter((sent) => sent.request !== request);
    void this.#erase(request);
    this.#tell();
  }
  /** Whoever still writes of it finds nothing there, and leaves it so. */
  #erase(request: string): Promise<unknown> {
    return inTime(atOnce([`sent:${request}`, `${TRY}${request}|`], (all) => new Map([...all.keys()].map((key) => [key, undefined]))));
  }
  /** Whether only this page has it: it could not be written down, or is not yet. */
  isLoose(request: string): boolean { return this.#writing.has(request) || this.#loose.has(request); }
  /** The same, also of one that is never written down: what this page knows of it is all there is. */
  #isAlone(sent: Sent): boolean { return this.isLoose(sent.request) || !isKept(sent); }
  /** Takes one back for good. `goes` puts it elsewhere, at once, and says false where it is too late for that. Where another tab was first, or a store that gives no answer has it, it is not asked, and all stays as it is. `ended`: also one of which its PC has said what became of it. */
  async take(request: string, goes: () => boolean, ended = false): Promise<void> {
    // it stands there before it is gone from here: the page may end between the two
    const taken = (): boolean => {
      if (!goes()) return false;
      // whatever still waits to be written of it finds nothing
      this.#forgotten.add(request);
      this.#items = this.#items.filter((sent) => sent.request !== request);
      this.#tell();
      return true;
    };
    // no other tab has one that only this page has: it waits for no answer
    if (!this.isLoose(request)) await atOnce([`sent:${request}`, `${TRY}${request}|`], (now) => {
      const kept = now.get(`sent:${request}`) as Sent | undefined;
      return new Map(kept && (ended || isOpen(kept)) && taken() ? [...now.keys()].map((key) => [key, undefined]) : []);
    });
    else if (taken()) await this.#erase(request);
  }

  /** The record has it, as this `entry`; without one it goes on without the message, wherever that was said. */
  recorded({ request, settled, what }: Sent, entry?: string): void { void this.#settle(request, entry === undefined ? { state: "missing", what } : { state: "delivered", entry, settled: settled! }); }

  /** It is over as far as its terminal tells, also where it was called missing before. */
  showed({ request, settled }: Sent): void { void this.#settle(request, { state: "delivered", shown: true, settled: settled! }); }

  /** For when a connection is there again: whatever waits tries at once. */
  wake(): void { for (const go of [...this.#wake]) go(); }

  /** Tells which PCs are in the list now; null while that is not known yet. */
  know(addresses: ReadonlySet<string> | null): void {
    const had = this.#known !== null;
    this.#known = addresses;
    if (!addresses) return;
    if (!had || this.#items.some((sent) => isOpen(sent) && this.#isGone(sent.address))) this.wake();
    this.#work();
  }

  #isGone(address: string): boolean { return this.#known !== null && !this.#known.has(address) && !isElsewhere(address); }

  /** Where its words cannot be kept, as on a device without room, it is tried again. */
  #recover(sent: Sent): void {
    const { request } = sent;
    if (!this.onGone || this.#recovering.has(request)) return;
    this.#recovering.add(request);
    const over = (): void => { this.#recovering.delete(request); };
    void this.onGone(sent).catch(() => false).then((saved) => {
      if (!saved) { setTimeout(() => { over(); this.#work(); }, RECOVERS_MS); return; }
      over();
      void this.#settle(request, { left: true, settled: sent.settled });
    });
  }

  async #read(): Promise<void> {
    const now = Date.now(), [notes, all] = await Promise.all([keptUnder(TRY), keptUnder<Sent>("sent:")]), tried = triedIn(notes.keys());
    for (const [request, { settled }] of all) if (settled && now - settled > REMEMBERED_MS) { all.delete(request); void keep(`sent:${request}`, undefined, (kept) => (kept as Sent | undefined)?.settled === settled); }
    for (const note of quick()) if (!all.has(requestOf(note)) && now - Number(recall(QUICK + note)) > REMEMBERED_MS) remember(QUICK + note, null);
    this.#adopt(new Map([...all].map(([request, sent]) => [request, noticed(sent, tried)])));
  }

  /** Shows what stands in the store, `all` whose request begins with `of`. What this tab knows to say more is still on its way there. */
  #adopt(all: ReadonlyMap<string, Sent>, of = ""): void {
    const here = new Map(this.#items.map((sent) => [sent.request, sent]));
    const known = (sent: Sent): Sent => {
      const own = here.get(sent.request);
      // of one on its way it knows more than was written, but for that another tab had its words go
      if (own && isOpen(own) && isOpen(sent)) return { ...own, ...sent.went && { went: true, what: sent.what } };
      return own && says(own) > says(sent) ? own : sent;
    };
    const others = this.#items.filter((sent) => !all.has(sent.request) && (!sent.request.startsWith(of) || this.#isAlone(sent)));
    this.#items = [...[...all.values()].filter(({ request }) => !this.#forgotten.has(request)).map(known), ...others].sort((a, b) => a.made - b.made);
    this.#tell();
    this.#work();
  }

  #tell(): void { for (const changed of this.#changed) changed(); }

  #change(request: string, change: Partial<Sent>): void {
    this.#items = this.#items.map((sent) => sent.request === request ? { ...sent, ...change } : sent);
    this.#tell();
  }

  #work(): void {
    const held = new Set<string>();
    for (const sent of this.#items) {
      if (sent.state === "expired" && sent.what.kind === "message" && !sent.left && this.#isGone(sent.address)) this.#recover(sent);
      const lane = JSON.stringify([sent.address, sent.pane, sent.what.kind]);
      if (!isOpen(sent) || this.#busy.has(lane) || held.has(lane)) continue;
      // what comes after it may be through sooner, where the store is late by then
      if (this.#writing.has(sent.request)) { held.add(lane); continue; }
      this.#busy.add(lane);
      void this.#handOver(sent).finally(() => { this.#busy.delete(lane); this.#work(); });
    }
  }

  #open(request: string): Sent | undefined { return this.#items.find((sent) => sent.request === request && isOpen(sent)); }

  async #handOver(sent: Sent): Promise<void> {
    const { request, what } = sent;
    const gone = this.#settled(request).then(() => null);
    this.#change(request, { turn: true });
    // another tab may settle or forget it meanwhile
    const open = (): boolean => this.#open(request) !== undefined;
    const far = (part: number): void => { if (open() && !this.#open(request)!.went) this.#change(request, { state: "sending", far: Math.floor(part * 100) }); };
    const pause = (): Promise<void> => new Promise<void>((resolve) => {
      const go = (): void => { clearTimeout(timer); this.#wake.delete(go); resolve(); };
      const timer = setTimeout(go, AGAIN_MS);
      this.#wake.add(go);
    });
    while (open()) {
      const age = Date.now() - sent.made;
      if (what.kind === "answer" ? age > ANSWER_LIVES_MS : (what.conversation === null || this.#isGone(sent.address)) && age > MESSAGE_LIVES_MS) return this.#expire(request);
      // after 10 minutes, wait until the live list says whether another PC is still there before sending
      if (what.kind === "message" && age > MESSAGE_LIVES_MS && this.onGone && this.#known === null && !isReached(sent.address) && !isElsewhere(sent.address)) {
        this.#change(request, { state: "waiting", far: undefined });
        await pause();
        continue;
      }
      const note = `${request}|${uuid()}`;
      // an error says nothing of whether it arrived, but for one without any network
      let never = navigator.onLine === false;
      const receipt = await ask(sent, open, gone, () => { never = true; }, far, () => this.#goes(sent, note), async () => this.#own.has(request) ? stopOf(`${sent.address}|${sent.pane}`) : sent.stop).catch(() => null);
      // it was not done now, but another try may have been
      if (receipt?.result === "refused" && receipt.why === "failed" && await this.#never(sent, note)) return this.#settle(request, { state: "unclear" });
      if (receipt) return this.#settle(request, {
        state: receipt.result,
        ...receipt.result === "refused" && { why: receipt.why, draft: receipt.draft, error: receipt.error },
        ...receipt.result === "delivered" && { opened: receipt.opened },
        ...receipt.result === "unclear" && receipt.noEnter && { noEnter: true },
        ..."place" in receipt && receipt.place && what.kind === "message" && { what: { ...what, ...receipt.place } },
      });
      // a note that is new to this page may be of a try that another tab has on its way right now, of which that one will tell
      const unsure = !never || (await this.#never(sent, note) && this.#open(request)?.unsure);
      if (!open()) return;
      this.#change(request, { state: "waiting", far: undefined, unsure: unsure || undefined });
      await pause();
    }
  }

  /** Notes a try before its words go out, and says false where somebody took the message back or it is settled. */
  async #goes(sent: Sent, note: string): Promise<boolean> {
    const { request, what } = sent, key = `sent:${request}`;
    if (!this.#open(request)) return false;
    const files = what.kind === "message" && what.files.length > 0 && { went: true as const, what };
    this.#change(request, { far: undefined, ...files });
    if (!isKept(sent)) return true;
    let stands = true, noted = false;
    const done = await inTime(atOnce([key], (all) => {
      const kept = all.get(key) as Sent | undefined;
      stands = kept ? isOpen(kept) : this.isLoose(request);
      if (kept && stands) return new Map<string, unknown>([[TRY + note, true], ...files && !kept.went ? [[key, { ...kept, ...files }] as const] : []]);
      // it had run out of time in another tab, which did not know of these words: they went before the store said so
      return new Map<string, unknown>(kept?.state === "expired" && recall(QUICK + note) !== null ? [[key, { ...kept, unsure: true, held: undefined }]] : []);
    }).then(async (done) => {
      noted = done;
      if (done) remember(QUICK + note, null);
      // in another tab, which this one is told of only later
      if (!stands) await this.#read();
      return done;
    }));
    // one that is written down nowhere needs none
    if (!noted && (done === undefined || !this.isLoose(request))) remember(QUICK + note, String(Date.now()));
    return stands && this.#open(request) !== undefined;
  }

  /** That try surely did not arrive, so its note goes. Says whether another one may have, from this page or any other, or whether the store does not tell. */
  async #never(sent: Sent, note: string): Promise<boolean> {
    const { request } = sent, key = `sent:${request}`, alone = this.#isAlone(sent);
    remember(QUICK + note, null);
    let others = !alone || this.#open(request)?.unsure === true;
    if (isKept(sent)) await inTime(atOnce([key, `${TRY}${request}|`], (all) => {
      const notes = [...[...all.keys()].filter((one) => one !== key).map((one) => one.slice(TRY.length)), ...quick().filter((one) => requestOf(one) === request)];
      if (!alone) others = !sent.noted || (all.get(key) as Sent | undefined)?.unsure === true || notes.some((one) => one !== note);
      return new Map([[TRY + note, undefined]]);
    }));
    return others;
  }

  /**
   * Found no connection in time. What was written after a message, for the same conversation, does not go without it, and
   * stops in the same moment: between the two another tab, or this page loaded again, would send it alone.
   */
  async #expire(request: string): Promise<void> {
    const stopped = (all: readonly Sent[]): Sent[] => {
      const first = all.find((one) => one.request === request);
      if (!first || says(first) > 0) return [];
      return all.filter((one) => one === first || (says(one) === 0 && one.made >= first.made && isAfter(one, first)))
        .map((one): Sent => ({ ...one, state: "expired", settled: Date.now(), turn: undefined, far: undefined, held: one !== first && !one.unsure || undefined }));
    };
    if (await this.#end("", stopped)) return;
    // the store does not say whether another tab had them go. So they may have arrived, until it does
    for (const sent of stopped(this.#items.map((sent) => this.#isAlone(sent) ? sent : { ...sent, unsure: true }))) this.#change(sent.request, { ...sent, settled: undefined });
  }

  /** What became of it: here at once, and in the store in its turn. */
  async #settle(request: string, how: Partial<Sent>): Promise<void> {
    const sent = this.#items.find((item) => item.request === request), ended = sent && { ...sent, far: undefined, ...how, settled: how.settled ?? Date.now() };
    if (!ended || says(ended) <= says(sent)) return;
    this.#change(request, ended);
    if (isKept(ended)) await this.#end(request, () => [ended]);
  }

  /**
   * The one place where messages end in the store. Of those whose request begins with `of`, `ends` is given what stands there in the
   * same moment, and gives the ends. One that `says` more than what stands is written, and nobody asks about its tries any more. Then
   * this tab shows what stands, also where the store was late. false where it has not answered in time.
   */
  async #end(of: string, ends: (all: readonly Sent[]) => readonly Sent[]): Promise<boolean> {
    let stand: Map<string, Sent> | undefined;
    await inTime(atOnce([`sent:${of}`, TRY + of], (now) => {
      const notes = [...now.keys()].filter((key) => key.startsWith(TRY)), tried = triedIn(notes.map((note) => note.slice(TRY.length)));
      const kept = new Map([...now].flatMap(([key, sent]) => key.startsWith(TRY) ? [] : [[(sent as Sent).request, noticed(sent as Sent, tried)] as const]));
      const only = this.#items.filter((sent) => sent.request.startsWith(of) && !kept.has(sent.request) && this.#isAlone(sent));
      const ended = ends([...kept.values(), ...only]).filter((sent) => { const there = kept.get(sent.request); return there ? says(sent) > says(there) : this.#isAlone(sent); });
      stand = new Map([...kept, ...ended.map((sent) => [sent.request, sent] as const)]);
      // one that could not be written down before is tried by itself: without room for it nothing of all this would be written
      return new Map<string, unknown>(ended.filter((sent) => kept.has(sent.request) || of !== "").flatMap((sent) => [[`sent:${sent.request}`, sent], ...notes.filter((note) => note.startsWith(`${TRY}${sent.request}|`)).map((note) => [note, undefined] as const)]));
    }).then((done) => { if (stand) this.#adopt(stand, of); return done; }));
    return stand !== undefined;
  }
}

/**
 * By `address|pane`, the last stop from here that put words back into the line of the terminal, as soon as that is known.
 * They come into the box, and what goes there after them takes their place. Where its answer was lost nobody saw them, and they stay.
 */
const stops = new Map<string, Promise<string | undefined>>(), gives = new Map<string, string>();
/**
 * The last of them, for a page that is loaded again: the words are still in its box then. Its PC takes it once, so an old one does nothing.
 * No other tab that is open hears of it: it may not have taken those words into its box yet, and is asked before they go from the line.
 * One that is duplicated later has it too, and is as a page that is loaded again.
 */
const STOP = "ovis:next-stop";
function lastStop(chat: string): string | undefined {
  try {
    const [of, request] = sessionStorage.getItem(STOP)?.split(" ") ?? [];
    return of === encodeURIComponent(chat) ? request : undefined;
  } catch { return undefined; }
}
/** The messages of this tab, for a page that is loaded again while they wait: a stop may have put words back since they were written. */
const OWN = "ovis:next-own", MOST_OWN = 50;
function ownBefore(): string[] { try { return sessionStorage.getItem(OWN)?.split(" ") ?? []; } catch { return []; } }
/** What is known of it now. */
const gaveBack = (chat: string): string | undefined => gives.get(chat) ?? lastStop(chat);
/** The same, once a stop that is on its way has its answer. */
export const stopOf = async (chat: string): Promise<string | undefined> => stops.has(chat) ? stops.get(chat) : lastStop(chat);
/** `gave`: whether that stop put words back. One that did not leaves those of the one before in the box. */
export function stopsWith(chat: string, request: string, gave: Promise<boolean>): void {
  const before = stopOf(chat);
  stops.set(chat, gave.then((has) => {
    if (!has) return before;
    gives.set(chat, request);
    try { sessionStorage.setItem(STOP, `${encodeURIComponent(chat)} ${request}`); } catch { /* until the page is closed */ }
    return request;
  }));
}

/**
 * Hands `sent` over and says what became of it; null where nothing answered, which is worth another try. `never` is called
 * when it surely did not arrive, `far` as its files do, and `goes` before the words go out, which says whether they still are to. `gone` ends once it is no longer `open`.
 * `stopped`: the stop whose words this one takes the place of in the line of the terminal.
 */
async function ask({ request, address, pane, what }: Sent, open: () => boolean, gone: Promise<null>, never: () => void, far: (part: number) => void, goes: () => Promise<boolean>, stopped: () => Promise<string | undefined>): Promise<Receipt & Pick<Sent, "error"> | null> {
  const at = `${address}/v1/panes/${encodeURIComponent(pane)}`;
  // it is here already where files were chosen; a page that was loaded again waits for it as for the PC
  const sends = what.kind === "message" && what.files.length > 0 ? await soon(import("./upload.ts"), PATIENCE_MS, "parts").catch(() => undefined) : null;
  if (sends === undefined) { never(); return null; }
  if (what.kind === "message" && what.files.some(({ path }) => path === undefined)) {
    // what comes after one that was taken back does not wait for what a browser still does with its files
    const done = await Promise.race([sends!.uploadTo(at, what.files, request, open, far).catch(() => null), gone]);
    if (done === null) { never(); return null; }
    if (done !== true) return { request, result: "refused", why: "failed", error: done };
  }
  const stop = what.kind === "message" ? await stopped() : undefined;
  // somebody took it back while its files were on their way
  if (!open() || !await goes()) { never(); return null; }
  const receipt = await act(`${at}/${what.kind}`, what.kind === "answer"
    ? { request, conversation: what.conversation, question: what.question.id, options: what.options, text: what.text, screen: what.question.screen?.id, over: what.question.given }
    : { request, conversation: what.conversation, text: what.text, files: what.files.map(({ path, n }) => n === undefined ? path : `Image ${n}: ${path}`), over: what.over, stop, run: what.run });
  if (!receipt) never();
  return receipt;
}

/** Asks a PC for something that types, and gives its receipt; null where the PC was not reached, an error where nobody knows. */
export async function act(url: string, body: { request: string; [more: string]: unknown }): Promise<Receipt | null> {
  const answer = await post(url, JSON.stringify(body), PATIENCE_MS);
  if (!answer) return null;
  if (!answer.ok) return { request: body.request, result: "refused", why: "failed" };
  // a receipt this client does not know: something was done, and nobody can say what
  return Receipt.safeParse(answer.said).data ?? { request: body.request, result: "unclear" };
}

/** Ends a request after so long: `AbortSignal.timeout`, also where a browser does not have it yet (Safari before 16). And once `left` says that nobody waits for it. */
export function within(ms: number, left?: AbortSignal): AbortSignal {
  // one `left` serves every request of a page that asks again and again, and keeps none of them longer than it may take
  const over = new AbortController(), end = (): void => { left?.removeEventListener("abort", end); over.abort(); };
  setTimeout(end, ms);
  left?.addEventListener("abort", end);
  return over.signal;
}

/** The whole answer, within `patience`, or of a failure what the PC says of it (`Unkept`); null where another answered in the PC's place, that could not reach it or wants a sign-in first. */
export async function post(url: string, body: BodyInit, patience: number): Promise<{ ok: boolean; status: number; said: unknown } | null> {
  const over = new AbortController();
  const timer = setTimeout(() => over.abort(), patience);
  try {
    const answer = await fetch(url, { method: "POST", body, signal: over.signal }), { ok, status } = answer;
    if (status === 504) throw new Error("Nobody knows whether the PC took it");
    const said = ok ? await answer.json() : Failure.safeParse(await answer.json().catch(() => null)).data?.error;
    // the PC itself says that this device may only watch: trying again changes nothing
    return said?.code !== "read_only" && [401, 403, 429, 502, 503].includes(status) ? null : { ok, status, said };
  } finally { clearTimeout(timer); }
}

/** Also where `crypto.randomUUID` is missing: on a page without HTTPS, as of a PC in the same network. */
export function uuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = bytes[6]! & 0x0f | 0x40;
  bytes[8] = bytes[8]! & 0x3f | 0x80;
  return [...bytes].map((byte, i) => (i === 4 || i === 6 || i === 8 || i === 10 ? "-" : "") + byte.toString(16).padStart(2, "0")).join("");
}

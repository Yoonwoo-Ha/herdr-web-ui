import * as z from "zod/mini";
import { agentOf } from "../agents/index.ts";
import type { Pane } from "../wire/v1.ts";
import { activity, type Activity, lineOf } from "./activity.ts";
import type { Chats } from "./chats.ts";
import { Document } from "./private.ts";
import type { Runtime } from "./runtime.ts";

/** By pane, when the work ended that somebody looked at, or the mark of it where its record says no time. */
const Seen = z.record(z.string(), z.union([z.number(), z.string()]));
/** What the list tells of a pane besides what its runtime says. */
type More = Pick<Pane, "since" | "said" | "failed" | "suggestion" | "asks">;

/**
 * So many readings after a change of its status a pane is looked at: a record gets its last line, and a suggestion is
 * there, some seconds after the turn. Then not again, so a list of panes at rest costs nothing.
 */
const LOOKS = 10;
/** So many are looked at together: a first list of a hundred must not hold up the next readings of the runtime. */
const TOGETHER = 8;
/** So long the list waits for the first look at one, lest its row changes its words and its place a moment after it came. */
const WAIT_MS = 500;
/** So long after its work in the background is over an agent still counts as at it: the turn begins only now that the end of the work sets off. */
const WAKES_MS = 10_000;
/** So often it is looked at while something goes on there. */
const AGAIN_MS = 5_000;
/** So often one that its runtime tells as working is asked whether its turn is over and only what it started goes on, and so often once that is so: its next turn begins under the same word. */
const ENDS_MS = 5_000, BEGINS_MS = 2_000;
/** So long after its turn at most: what goes on may be a server, which no end comes from. */
const BACKGROUND_MS = 30 * 60_000;
/** So long after an agent was seen to begin its record may not have that yet. */
const LATE_MS = 5_000;

interface Known {
  /** The runtime's mark of it: a change that nobody was there to see counts too. */
  mark: string; agent: string; looks: number; looking: boolean; looked: boolean; more: More;
  /** When it was looked at last. */
  at: number;
  /** When it was first seen like this, and until when it counts as going on in the background: for ever while something it started there does. */
  from: number; busy: number;
  /** Whether it rests, and the last thing it did before it did so last; and when it was first seen not to rest. */
  rests: boolean; rested: number | undefined; began: number;
  /**
   * Of one that its runtime had at work, and has not said since that it rests: between which two readings that work began, and whether it is
   * over, as its record says; undefined for all others. `works`: the last reading had it at work.
   */
  between: readonly [number, number] | undefined; ended: boolean; works: boolean;
  /** It rested before anybody asked, so its last line is long said: once its record ends with that it is looked at no more. */
  old: boolean;
  /** Each `since` told of it, for the record may tell a better one within the first seconds. */
  told: Set<number | null>;
  seen: boolean;
  /** Its turn is over, though its runtime tells it as working: helpers that it started are at it. */
  over: boolean;
  activity?: Activity | undefined;
}
/** `only`: for the questions it goes on without, which its screen alone tells. */
interface Due { pane: Pane; known: Known; only: boolean; looked: () => void }

const goesOn = ({ busy, more, from }: Known): boolean => busy > Date.now() && (busy < Infinity || Date.now() - (more.since ?? from) < BACKGROUND_MS);

/** Since when each agent is as it is, what it said last, whether an error ended its turn, and what it proposes: from its record and its screen. */
export class Rests {
  #known: Map<string, Known> | undefined;
  #due: Due[] = [];
  #looking = 0;
  /** When the runtime was read last. */
  #last: number | undefined;
  /** What somebody looked at, where the runtime keeps no word of it. */
  readonly #seen: Map<string, number | string>;
  readonly #file: Document<typeof Seen>;

  /** `file` null keeps what was seen only while this runs. */
  constructor(private readonly runtime: Runtime, private readonly chats: Chats, file: string | null = null) {
    this.#file = new Document(file, Seen, "An agent that has finished may be told as not looked at yet.");
    this.#seen = new Map(Object.entries(this.#file.read() ?? {}));
  }

  /** Somebody looked at the work of `pane` that ended at `since`; of work that ended later it says nothing. */
  async seen(pane: string, since: number | null): Promise<void> {
    const known = this.#known?.get(pane);
    if (await this.runtime.seen(pane, since) && !known?.activity) return;
    if (known?.told.has(since)) known.seen = true;
  }

  /** Whether somebody looked at it: at the end of this work, and not of one before. */
  #wasSeen(pane: string, status: Pane["status"], { seen, mark }: Known, since: number | undefined): boolean {
    const kept = this.#seen.get(pane), end = since ?? mark;
    if (status !== "done") return false;
    if (seen && end !== kept) {
      this.#seen.set(pane, end);
      this.#file.keep(Object.fromEntries(this.#seen));
    }
    return seen || end === kept;
  }

  /** `panes` with what is known of them. A first look is waited for, but not long: the next reading tells what it saw. */
  async of(panes: readonly Pane[], marks: ReadonlyMap<string, string>): Promise<Pane[]> {
    const old = !this.#known, all = this.#known ??= new Map(), now = Date.now(), last = this.#last ?? now;
    this.#last = now;
    for (const known of [all, this.#seen]) for (const id of known.keys()) if (!panes.some((pane) => pane.id === id)) known.delete(id);
    const first: Promise<void>[] = [], due: Due[] = [];
    for (const pane of panes) {
      if (!pane.agent) { all.delete(pane.id); continue; }
      // where its runtime knows nothing of it, the next turn can begin under the same mark
      const resting = pane.status === "idle" || pane.status === "done", mark = marks.get(pane.id) ?? pane.status, before = all.get(pane.id), same = before?.mark === mark && before?.agent === pane.agent.id && !(before.ended && pane.status === "working");
      const known: Known = same ? before! : { mark, agent: pane.agent.id, looks: 0, looking: false, looked: false, more: before?.agent === pane.agent.id && before.more.asks && pane.status === "working" ? { asks: before.more.asks } : {}, at: 0, from: now, began: before?.agent !== pane.agent.id || before.rests || before.ended ? now : before.began, rested: before?.agent === pane.agent.id ? before.rested : undefined, rests: resting, between: before?.agent === pane.agent.id ? before.between : undefined, ended: false, works: false, busy: 0, old: old && (pane.status !== "working" || !!agentOf(pane.agent.id)?.activity), told: new Set(), seen: false, over: false, activity: before?.agent === pane.agent.id ? before.activity : undefined };
      all.set(pane.id, known);
      if (resting) { known.ended = false; known.between = undefined; }
      // under another mark this may be the next turn: nobody need have seen the end of the one before. A question may come at rest too, so it begins one only where none is known
      else if (pane.status === "working" ? !known.works : pane.status === "blocked" && !known.between) { known.ended = false; known.between = [last, now]; }
      known.works = pane.status === "working";
      // herdr 0.9.3 knows no Codex at rest where that has no title, or without newer rules: as long as it does not, its record is asked
      const agent = agentOf(pane.agent.id), unsure = pane.status === "unknown" && known.between !== undefined && agent?.records?.work !== undefined;
      // A watch can begin the next turn under exactly the same runtime mark. An ordinary idle pane costs nothing.
      const follows = agent?.activity && pane.status !== "blocked" && (!known.looked || ((now - known.at >= BEGINS_MS || now < known.at) && (!resting || known.activity?.shown.status === "working" || !!known.activity?.shown.backgroundCount || !!known.more.asks)));
      const works = pane.status === "working" && !pane.background, asks = works && agent?.background && now - known.at >= (known.over ? BEGINS_MS : ENDS_MS);
      const wanted = agent?.activity ? follows : asks || (known.looks < LOOKS ? resting || unsure || (works && !pane.since) : (goesOn(known) || unsure) && now - known.at >= AGAIN_MS);
      // it may ask at any time while it works
      const only = !wanted && pane.status === "working" && now - known.at >= AGAIN_MS && agent?.asides !== undefined;
      if (known.looking || !(wanted || only)) continue;
      const { promise, resolve } = Promise.withResolvers<void>();
      due.push({ pane, known, only, looked: resolve });
      if (!same) first.push(promise);
    }
    // who was looked at least comes first
    this.#due = due.sort((a, b) => a.known.looks - b.known.looks);
    this.#look();
    if (first.length > 0) await Promise.race([Promise.all(first), Bun.sleep(WAIT_MS)]);
    return panes.map((found) => {
      const known = found.agent ? all.get(found.id) : undefined;
      // one that asks waits, whatever goes on beside that
      if (!known || found.status === "blocked") return found;
      const pane = found.status === "unknown" && known.ended ? { ...found, status: "done" as const } : found;
      if (!known.activity && (goesOn(known) || (pane.status === "working" && known.over))) return { ...pane, status: "working", background: true };
      // that it has finished is told only once somebody looked, unless that takes too long
      if (pane.status === "done" && !known.looked && !known.old && agentOf(pane.agent!.id)?.background && Date.now() - known.from < WAKES_MS) return { ...pane, status: "working" };
      const told = { ...known.more, ...pane, ...known.activity?.shown };
      // Another client can mark the runtime's own completion as seen without changing its turn.
      if (known.activity && pane.status === "idle" && pane.since !== undefined && pane.since === told.since && told.status === "done") told.status = "idle";
      known.told.add(told.since ?? null);
      return this.#wasSeen(pane.id, told.status, known, told.since) ? { ...told, status: "idle" } : told;
    });
  }

  /** Looks at those that are due, one after the other in each of a few places. */
  #look(): void {
    while (this.#looking < TOGETHER) {
      const next = this.#due.shift();
      if (!next) return;
      const { pane, known, only, looked } = next, counts = only ? 0 : 1;
      known.looks += counts;
      known.at = Date.now();
      known.looking = true;
      this.#looking += 1;
      // of a pane that ends just now nothing can be read
      void (only ? this.#asks(pane, known) : this.#read(pane, known)).then(() => { known.looked = true; }, () => { known.looks -= counts; }).finally(() => { known.looking = false; this.#looking -= 1; looked(); this.#look(); });
    }
  }

  /** What its screen says of questions it goes on without. Where that cannot be seen now, as many as before. */
  async #asks({ id, agent }: Pane, known: Known, screen?: string | null): Promise<void> {
    const count = agentOf(agent!.id)?.asides?.(screen ?? await this.runtime.screen(id)) ?? known.more.asks, { asks: _before, ...more } = known.more;
    known.more = { ...more, ...count ? { asks: count } : {} };
  }

  async #read(pane: Pane, known: Known): Promise<void> {
    const follows = agentOf(pane.agent!.id);
    if (follows?.activity) {
      const next = await activity(this.runtime, this.chats, pane, follows, known.activity, known.mark);
      // A slow first look can finish after the initial list has already gone out.
      if (known.old && !known.looked && next.shown.status === "done" && next.shown.since !== undefined && next.shown.since < known.from) next.shown.previous = true;
      if (known.activity?.shown.since !== next.shown.since || known.activity?.shown.status !== next.shown.status) {
        known.told.clear();
        known.seen = false;
      }
      known.activity = next;
      if (follows.asides) await this.#asks(pane, known);
      return;
    }
    const { id, agent, status } = pane, resting = status !== "working", unsure = status === "unknown", program = agentOf(agent!.id), background = resting && this.runtime.tellsBackground && program?.background?.told ? undefined : program?.background;
    const [{ entries, wrote, background: started, wakes, over }, screen] = await Promise.all([this.chats.last(id, unsure || background !== undefined), (resting && (program?.suggestion || background?.shown)) || (!resting && program?.asides) ? this.runtime.screen(id) : null]);
    const last = entries.findLast(({ type }) => type !== "files"), failed = resting && last?.type === "note" && last.failed === true;
    const did = resting ? entries.findLast(({ type }) => type !== "files" && type !== "user")?.at : undefined;
    if (unsure) {
      // where its record is not found for a moment, what is known stays
      if (entries.length === 0 || !known.between) return;
      // an end from before both readings is that of an earlier turn. One from between them may be either's: that of the earlier one until the record has the new one, or that of this one, where the runtime was late
      const [from, to] = known.between, own = did ?? 0, ends = over === true && own > from && (own > to || Date.now() - to >= LATE_MS), was = known.ended;
      known.ended = ends;
      // the next turn may begin without a word of the runtime's
      if (!ends) { if (was) known.began = Date.now(); known.more = {}; return; }
      // nobody has looked at this one, though the runtime may have told nothing of its turn
      if (!was || own !== known.rested) { known.told.clear(); known.seen = false; }
    }
    // it has said its last word, and only what it started is at work: its next turn begins under the same word of the runtime
    const goesOnWithout = !resting && over === true && started === true, begins = known.over && !goesOnWithout;
    // for a runtime that does not know since when: an agent works since it was written to, which in a long turn stands before what was read, and rests since its last line
    const at = resting ? last?.at : (entries.findLast(({ type }) => type === "user") ?? { at: wrote }).at;
    if (resting) known.rested = did ?? known.rested;
    // what was said before it rested last began another turn: the record has not got the message yet, or nobody said one
    const from = !resting && known.rested !== undefined && (at ?? 0) <= known.rested ? known.began : at;
    // while a turn goes on it began when that was first seen: what somebody says on the way begins none, and the beginning may be too far back later
    const since = resting || begins ? from : known.more.since ?? from;
    const said = resting ? lineOf(failed ? last : entries.findLast((entry) => entry.type === "text" && entry.text !== "")) : undefined;
    const suggestion = screen === null || !resting ? null : program?.suggestion?.(screen);
    // where its record is not found for a moment, what is known stays
    known.more = { ...entries.length === 0 && known.more, ...since ? { since } : {}, ...said ? { said } : {}, ...failed ? { failed } : {}, ...suggestion ? { suggestion } : {}, ...!resting && known.more.asks ? { asks: known.more.asks } : {} };
    known.over = goesOnWithout;
    if (!resting && program?.asides) await this.#asks(pane, known, screen);
    if (!resting) return;
    const now = Date.now(), shown = background ? background.shown?.(screen ?? "") ?? null : false;
    if (wakes !== undefined && wakes > now) known.busy = wakes + WAKES_MS;
    // the screen counts what an earlier turn started too, and at times tells nothing: then its record alone does
    else if (started && (shown ?? started === true)) known.busy = Infinity;
    // a wake-up that was taken back leaves nothing to wait for, whatever else is not known
    else if (!started || (shown === false && known.busy === Infinity) || (wakes === 0 && known.busy !== Infinity)) known.busy = Math.min(known.busy, now + WAKES_MS);
    // its record ends with its own words, so there is no more to come
    if (known.old && !shown && !goesOn(known) && (failed || last?.type === "text")) known.looks = LOOKS;
  }
}

import { agy } from "../agents/agy/agent.ts";
import { constants } from "node:fs";
import { open, readFile, realpath, stat } from "node:fs/promises";
import type { Agent, Asked, Claim, Picture, Records } from "../agents/agent.ts";
import { displayRecords, mainAgyRecord } from "../agents/agy/records.ts";
import { agentOf } from "../agents/index.ts";
import { typedByCore } from "../agents/core-notes.ts";
import { KNOWN } from "../agents/jsonl.ts";
import { legible } from "../agents/legible.ts";
import { asksWithin, type GoesOn } from "../agents/work.ts";
import { type Chat, type Detail, type Entry, type Finds, isWord, limitIn, type Runs, type Task, type Work } from "../wire/v1.ts";
import { askedOf, belongs, changeOf, holds, isOdd, namedOf, standsIn, without } from "./belongs.ts";
import { besideFiles } from "./names.ts";
import type { AgyDisplay, Running, Runtime } from "./runtime.ts";
import { search } from "./search.ts";

/**
 * A pane's terminal, and the record that agrees with it, where one does; `sure` unless it only did a
 * moment ago, or a fork of it has more of what is there: words said just now, or the pane has gone on in that one.
 */
export interface Found { disputed?: true; /** The one that the lowest lines speak for, where others account for the screen too. */ likely?: string; /** A page that can stay for a moment, never read further. */ held?: string; terminal: string; folder: string; processes: Running["processes"]; agent: Agent | undefined; /** Names the program that runs, where that can be told. */ program: string | undefined; /** Nobody has said anything in it yet, so no record is its own. */ unsaid?: true; /** What the conversation that nothing is written of yet will be called, where its program proves which one it has begun. */ begun?: string; chat: Shown & { conversation: string; sure: boolean; /** The terminal shows something of it now. */ agrees: boolean } | null }

/** What the record says of the call that a dialog asks for. */
type Whole = { /** What that was given. */ text: string; /** Its one piece of text. */ only?: string | undefined; /** It has a sign that nobody sees. */ odd?: boolean; /** The file of a plan is another one since. */ changed?: boolean; isAll?: undefined }
  | { /** null: one of those that it may be is odd. */ text?: null; /** None of those that it may be changes another file than the dialog shows. */ isAll?: boolean };

interface Shown { records: Records; record: string; check?: () => Promise<boolean> }
/** How a pane was at a look, and the record that it was in then. */
interface Known { record: string | undefined; sure: boolean; begun?: string; as?: string; order: number; agent: string; pid: number | undefined; mark: string; busy: boolean; /** Nothing went on there. */ rests: boolean; at: number; /** When its program itself proved it last. */ proven?: number }
export interface From { conversation?: string | undefined; before?: string | undefined; after?: string | undefined; /** Nobody looks on. */ once?: boolean }

/** So many lines of a terminal a record is looked for in, and are the chat where there is none. */
const LINES = 300;
/** So many of them surely hold the line for messages, and what waits over it. */
const END = 40;
/** For so many panes, those whose chat was read last, the list tells when it has something new. */
const WATCHED = 8;
/** So long after it was sent a message may not be in the record yet. */
const SENT_MS = 5_000;
/** So long somebody may want to see how something ended. */
const RECENT_MS = 24 * 3_600_000;
/** Where nobody could tell when a program began it is asked again after so long. */
const UNTOLD_MS = 5_000;
/** Where nothing has changed in a pane for so long, neither its screen nor its program nor its record, its record is looked for only this often. */
const STILL_MS = 10_000;
/** Between two looks this close together hardly anybody ends a turn, goes to another conversation and has it at work. */
const CLOSE_MS = 3_000;

/** Whether a command waits in the agent's own queue that has it begin a new conversation. */
export const clearing = (agent: Agent | undefined, screen: string): boolean => agent?.waiting?.(screen).some((words) => agent.clears?.(words)) === true;

/**
 * The conversations in the panes. Which one a pane is in, its terminal says, each time anew: so the chat follows
 * `/clear`, `/resume` and whatever else moves a program on to another record, without knowing any of them.
 */
export class Chats {
  #look = 0;
  /** A briefly lost lock freezes the last confirmed page. Never reread a file
   * someone else may now be writing, or let it confirm an outgoing message. */
  #pages = new Map<string, Chat>();
  /** By pane, the conversation that its display named last. It tells the list apart from the one before. `shown`: its record, and in which process. */
  #views = new Map<string, { conversation: string; shown?: Known; order: number }>();
  #agyPages = new Map<string, { evidence: AgyDisplay; page: Chat }>();
  /** What agreed with a pane's terminal last and the runtime's mark at that time, and how the pane was at the last look. */
  #known = new Map<string, Known>();
  /** By pane, when its program itself or its screen bore out last what is known of it: no look at which only a hook names one renews that. */
  #borne = new Map<string, number>();
  /** By pane, how all that tells its record stood at the last look, since when, and what was found: only where that was certain. `shows`: what may change within a turn. */
  #still = new Map<string, { stands: string; from: number; shows: string; at: number; chat: NonNullable<Found["chat"]> }>();
  /** The lines a record is known by, as long as it has not changed. */
  #lines = new Map<string, { mark: string; lines: string[] }>();
  /** By pane, the end of its record as it was read last. */
  #ends = new Map<string, { mark: string; entries: Entry[]; wrote?: number | null | undefined }>();
  /** By the record of a helper. */
  #steps = new Map<string, { mark: string; does: Pick<Task, "step" | "model" | "tokens"> }>();
  #starts = new Map<string, { pids: string; at: number; asked: number }>();
  #watched: string[] = [];
  /** By its record, the text that an agent is writing and that is not there yet, where the agent tells it. */
  readonly writes = new Map<string, string>();
  /** By pane, when its agent is told to go on, and after which entry. */
  later: ReadonlyMap<string, { conversation: string; entry: string; at: number }> = new Map();

  /** By pane, what was sent from here last. It is on the screen before it is in the record. */
  readonly sent = new Map<string, { text: string; at: number }>();

  constructor(private readonly runtime: Runtime) {}

  /** `said`: words of ours in the input. Before an action, use `fresh` to
   * bypass cached lock answers. A display ID can veto an action, and grants
   * one only while a turn goes on in the record that it named. */
  async find(pane: string, said = "", fresh = false): Promise<Found> {
    const at = Date.now(), order = ++this.#look;
    const [state, running, terminal] = await Promise.all([this.runtime.state(pane), this.runtime.running(pane), this.runtime.history(pane, LINES)]);
    const agent = state && agentOf(state.agent), records = agent?.records;
    const pid = running.processes[0]?.pid, program = programOf(agent, pid);
    // the records of another machine are not on this PC, nor is what its program can be asked
    if (this.runtime.elsewhere) return { terminal, folder: running.folder, processes: running.processes, agent: agent ?? undefined, program: undefined, chat: null };
    if (!state || !records) return { terminal, folder: running.folder, processes: running.processes, agent: agent ?? undefined, program, chat: null };
    // what is known of the pane, and what its program tells, is of the conversation that is not on the screen then
    const beside = agent.isBeside?.(terminal) === true;
    // A live selection takes precedence even at rest, and before the cache. A
    // side chat is a different view of the same process and cannot use its id.
    // A reader that cannot inspect this process is missing evidence. Keep the
    // text fallback available. Readers return null only for a positive conflict.
    const told = beside ? undefined : await ownerOf(agent, records, running, fresh).catch(() => undefined);
    // Where the screen says that nobody has spoken yet, the one before is over, also in the moment in which nothing proves the
    // new one, or in which its program still names the one before. That nothing of a record is on it says nothing: a program may draw all of that otherwise
    const isEmpty = agent.unsaid !== undefined && agent.unsaid(terminal) !== null;
    const isNew = !beside && isEmpty && (told == null || (typeof told === "string" ? !agent.namesAtOnce : "hint" in told)), proof = isNew ? undefined : told;
    if (isNew && (this.#known.get(pane)?.order ?? 0) < order) { this.#known.delete(pane); this.#pages.delete(pane); this.#still.delete(pane); }
    const last = beside || isNew ? undefined : this.#known.get(pane);
    const same = last?.agent === agent.id && !isOther(last.pid, pid);
    let known = same ? last.record : undefined;
    // herdr says for seconds of an agent at work that it does not know what that does, and so it does of one at rest
    const { mark, status, background } = state, isAtRest = status === "idle" || status === "done" || background === true, busy = (status === "working" && !background) || status === "blocked" || (status === "unknown" && same && last.busy);
    const here = { terminal, folder: running.folder, processes: running.processes, agent, program };
    const newest = (): boolean => (this.#known.get(pane)?.order ?? 0) < order;
    const now = { pid: pid ?? (same ? last.pid : undefined), agent: agent.id, mark, busy, rests: isAtRest, at, order };
    const several = proof != null && typeof proof === "object" && "among" in proof ? proof : undefined, among = several?.among;
    const word = proof != null && typeof proof === "object" && "hint" in proof ? proof : undefined, hint = word?.hint;
    if (proof != null && !(typeof proof === "object" && ("among" in proof || "hint" in proof))) {
      const record = typeof proof === "string" ? proof : "path" in proof ? proof.path : undefined;
      const as = typeof proof === "object" && "as" in proof ? nameOf(proof.as) : undefined;
      const begun = typeof proof === "object" && "begun" in proof ? nameOf(proof.begun) : undefined;
      if (newest()) {
        if (!same || record !== known || last.as !== as) this.#pages.delete(pane);
        this.#still.delete(pane);
        this.#known.set(pane, { ...now, record, sure: !!record, proven: at, ...begun && { begun }, ...as && { as } });
        this.#borne.set(pane, at);
      }
      return { ...here, ...begun && { begun, ...!agent.fails?.(endOf(terminal)) && { unsaid: true as const } }, chat: record ? { conversation: as ?? nameOf(record), records, record, agrees: true, sure: true } : null };
    }
    const disputed = (likely?: string): Found => {
      // Keep a proven page still for a moment, never read from it again.
      // A previous text match is context only, never an authorization.
      const proven = same ? last.proven : undefined;
      const record = proven !== undefined && at - proven >= CLOSE_MS ? undefined : known;
      if (!beside && newest()) {
        this.#still.delete(pane);
        if (!record) this.#pages.delete(pane);
        this.#known.set(pane, { ...now, record, sure: false, mark: "", ...proven !== undefined && { proven }, ...same && last.as && { as: last.as } });
      }
      return {
        ...here, disputed: true, ...likely !== undefined && { likely },
        ...!record && agent.unsaid?.(terminal) != null && { unsaid: true as const },
        ...record && proven !== undefined && { held: last?.as ?? nameOf(record) },
        chat: record && proven === undefined ? { conversation: nameOf(record), records, record, agrees: false, sure: false } : null,
      };
    };
    // A hook or lock can disappear between closing one conversation and opening
    // the next one. The old text still visible then cannot renew the lost proof.
    const lost = same && last.proven !== undefined && hint === undefined;
    if (proof === null || (!beside && !among && (lost || records.crowded?.(running)))) return disputed();
    // A display identity names the file directly. Never seed the send or
    // ownership caches from it, even when a single text candidate would fit.
    const looked = this.#views.get(pane), display = beside ? undefined : pid === undefined ? looked?.shown && null : await this.runtime.displayed?.(pane, agent.id, pid).catch(() => null);
    // What it showed last in this very process is still there where it is named again and only not proven, and while nothing can be read.
    const own = !isNew && looked?.shown?.agent === agent.id && !isOther(looked.shown.pid, pid) ? looked.shown : undefined;
    const view = display && ("record" in display ? display : own && display.names(own.record!) ? { record: own.record!, check: () => display.check() } : undefined);
    const named = display && !view && "names" in display ? display : undefined, showed = display === null ? own : undefined;
    // one that the line only names is there only as long as that says so, whatever else speaks for it
    const checked = named && { check: () => named.check() };
    const name = isNew ? "" : view ? nameOf(view.record) : showed ? looked!.conversation : "";
    // a later look may have heard of the line sooner
    if (!beside && (this.#views.get(pane)?.order ?? 0) < order) this.#views.set(pane, { conversation: name, order, ...isNew ? {} : view ? { shown: { ...now, record: view.record, sure: true } } : showed && { shown: showed } });
    // A later look saw another one while this heard of the line or read the records. That one may have let go of what is known, and its order with it.
    const isOvertaken = (): boolean => { const later = this.#views.get(pane); return !beside && later !== undefined && later.order > order && later.conversation !== name; };
    if (isOvertaken()) return { ...here, disputed: true, chat: null };
    if (last && newest() && (view ? !fresh && view.record !== known : named && !(known && named.names(known)))) {
      this.#known.delete(pane);
      this.#still.delete(pane);
      this.#pages.delete(pane);
    }
    if (isNew && display !== undefined) return { ...here, chat: null, unsaid: true };
    if (view && !fresh) return { ...here, chat: among && !among.includes(view.record) ? null : { ...view, records, conversation: nameOf(view.record), sure: true, agrees: true } };
    // One that stays in its conversation at work is in the one that it was in for certain as long as a turn goes on there, whatever
    // its tools print, it quotes or a dialog covers, and also where the runtime does not know that it works. A turn that
    // was open while it rested there goes on only if something was written since.
    const certain = view?.record ?? showed?.record ?? (last?.sure && !named ? known : undefined), before = view ? undefined : showed ?? last, stays = agent.staysAtWork === true && !several?.moves;
    if (certain && !beside && !isAtRest && stays && (!among || among.includes(certain)) && await records.inTurn?.(certain, before?.rests ? before.at : 0).catch(() => false)) {
      if (isOvertaken()) return { ...here, disputed: true, chat: null };
      // what was known of another one before is over. What its display alone names is never put in its place
      if (newest()) { if (certain === last?.record) this.#known.set(pane, { ...now, record: certain, sure: true }); else this.#known.delete(pane); }
      return { ...here, chat: { conversation: nameOf(certain), records, record: certain, sure: true, agrees: false } };
    }
    if (showed) known = showed.record;
    // to look through all that an agent has written is much work, and most panes stand still. A record may come later than what the
    // screen shows of it, so each second counts after a change, and before something is typed. A clock that was put back counts as one.
    // One that stays in its conversation while it works changes all the time: once it is in a turn, one look at each change is enough
    const isKept = known !== undefined && !said && !fresh && !beside, inTurn = busy && stays;
    const shows = isKept && known !== undefined ? [await records.mark(known).catch(() => at), this.writes.get(known), inTurn ? agent.steady?.(terminal) ?? terminal : terminal].join("\0") : "";
    const stands = isKept ? [known, state.agent, mark, status, background, JSON.stringify(running), inTurn || shows].join("\0") : undefined;
    const still = this.#still.get(pane), stood = still && still.stands === stands && still.at <= at ? still.from : at;
    if (isKept && last && still && still.shows === shows && at - stood >= STILL_MS && at - still.at < STILL_MS) {
      last.at = Math.max(last.at, at);
      // the words that bore it out still stand there
      this.#borne.set(pane, at);
      return { terminal, folder: running.folder, processes: running.processes, agent, program, chat: { ...still.chat, ...checked } };
    }
    const just = last !== undefined && at - last.at < CLOSE_MS;
    // what came last is not on the screen while somebody looks further up, and what came before a fork stands in two: it stays the one it was just now
    if (agent.isUp?.(terminal)) {
      const record = just || showed ? known : undefined, sure = last?.sure === true && last.record === record;
      if (view && view.record !== record) return disputed();
      if (named && !(record && named.names(record))) return { ...here, chat: null };
      this.#still.delete(pane);
      if (record && newest()) this.#known.set(pane, { ...now, record, sure });
      return { terminal, folder: running.folder, processes: running.processes, agent, program, chat: record ? { conversation: nameOf(record), records, record, agrees: sure, sure, ...checked } : null };
    }
    // of one that is named and not proven the words have to be there as well
    const paths = [...new Set(among ?? await candidates(records, running))].filter((path) => !named || named.names(path));
    if (named) [known] = paths;
    // a conversation that somebody went back in goes on in another file: the one before it is no other conversation
    if (known && !among && !paths.includes(known)) {
      const continued = await goesOnIn(known, paths);
      if (continued) known = continued;
      else if (showed || !await isFed(records, known)) paths.push(known);
      // whoever looks for the first time knows nothing of it either
      else known = undefined;
    }
    const lines = await Promise.all(paths.map(async (path) => [...await this.#linesOf(records, path), ...this.writes.get(path)?.split("\n") ?? []]));
    // what stands above the place where it started, or began a conversation, is of another one, and what a tool printed may be anybody's
    const unsaid = agent.unsaid?.(terminal) ?? null, since = unsaid ?? agent.since?.(terminal) ?? null, its = agent.said?.(since ?? terminal) ?? since ?? terminal;
    const text = (typed: string): string => without(its, agent.written?.(terminal) ?? agent.typed?.(terminal) ?? "", typed);
    const fits = (typed: string, by = known): ReturnType<typeof belongs> => belongs(text(typed), lines, paths.indexOf(by!), just, typed, Boolean(running.session && paths[0]?.includes(running.session)));
    let found = fits(said);
    // of several that say the same it is the one that a hook names
    if (found.conflict && hint !== undefined) {
      const again = fits(said, hint);
      if (paths[again.at] === hint && !again.conflict) found = again;
    }
    const sent = this.sent.get(pane);
    // what was sent just now may begin as something in another one. Until the record has it nobody can tell, and nothing is typed into the one it was
    const awaits = !said && known !== undefined && found.at >= 0 && paths[found.at] !== known && sent !== undefined && at - sent.at < SENT_MS && paths[fits(sent.text).at] === known;
    const shown = awaits ? known : paths[found.at];
    if (view && view.record !== shown) return disputed();
    if (named && !shown) return { ...here, chat: null };
    // Another pane can go on quoting for much longer than the interval between
    // two looks. Neither elapsed time nor which file was written last breaks a tie.
    // A pane whose agent has ended holds nothing any more, though nobody has looked at it since. One that cannot be seen may.
    const panes = [...this.#known, ...[...this.#views].flatMap(([other, { shown }]) => shown ? [[other, shown] as const] : [])];
    const holders = shown && !among && shown !== known ? panes.filter(([other, one]) => other !== pane && one.record === shown && one.agent === agent.id) : [];
    const elsewhere = (await Promise.all(holders.map(([other, one]) => this.runtime.state(other).then((state) => state?.agent === one.agent, () => true)))).includes(true);
    // one that goes on from another, as a fork does, has the words of that on its screen
    const goesOn = showed !== undefined && shown !== undefined && shown !== known && await saysAll(records, known!, lines[found.at]!.filter(standsIn(text(said))));
    if (isOvertaken()) return { ...here, disputed: true, chat: null };
    // nothing but the words of another one alone says that it has gone on since its display was read, and nothing that it has not
    if (showed && (!shown || found.conflict || elsewhere || goesOn)) {
      this.#still.delete(pane);
      if (newest()) this.#known.set(pane, { ...now, record: known, sure: false, mark: "" });
      return { ...here, chat: { conversation: nameOf(known!), records, record: known!, sure: false, agrees: false } };
    }
    // The hook names one of which nothing stands there, but of another one: a program inside the pane has told of itself, or that other one is only quoted
    const against = hint !== undefined && shown !== undefined && shown !== hint && !(shown === known && last?.sure) && belongs(text(said), [lines[paths.indexOf(hint)] ?? []]).at < 0;
    // Where a hook tells of each new conversation, one that it does not name is not likely to have begun below the other: it may only be quoted there
    const isLikely = shown !== undefined && (!word || shown === hint) && found.whole && !elsewhere && !awaits && !found.ahead;
    if ((found.conflict && !(among && found.lowest)) || (elsewhere && shown !== hint) || against) return disputed(isLikely ? nameOf(shown) : undefined);
    const sameTurn = inTurn && known !== undefined && !awaits && status !== "unknown" && last?.mark === mark;
    // where nothing on the screen tells it is the one of this turn, or else what a hook names is there to be read
    const record = shown ?? (sameTurn ? known : undefined) ?? hint ?? (inTurn && last?.busy && just ? known : undefined);
    const agreed = shown !== undefined && !awaits && !found.ahead;
    // and stays certain for a moment after it was borne out, which no turn that begins meanwhile makes longer. A clock that was put back ends that
    const isBorne = !sameTurn && hint !== undefined && shown === undefined && Math.abs(at - (this.#borne.get(pane) ?? 0)) < CLOSE_MS;
    const sure = agreed || ((sameTurn || isBorne) && record === known && last?.sure === true);
    if (!beside && newest()) {
      this.#known.set(pane, { ...now, record, sure, mark: awaits || isBorne ? "" : mark });
      if (agreed) this.#borne.set(pane, at);
    }
    if (this.#views.get(pane)?.order === order) {
      if (showed && record !== known) this.#views.set(pane, { conversation: "", order });
      if (named && sure) this.#views.set(pane, { conversation: nameOf(record!), order, shown: { ...now, record, sure } });
    }
    const chat = record ? { conversation: nameOf(record), records, record, agrees: agreed, sure } : null;
    // one that looked later may be done before this one, and have doubted it
    const kept = this.#still.get(pane), isNewest = kept === still || (kept !== undefined && kept.at <= at);
    if (isNewest && this.#known.get(pane)?.order === order) {
      if (stands === undefined || !agreed || chat?.record !== known) this.#still.delete(pane);
      else this.#still.set(pane, { stands, from: stood, shows, at, chat: chat! });
    }
    return { terminal, folder: running.folder, processes: running.processes, agent, program, ...!record && unsaid !== null && { unsaid: true as const }, chat: chat && { ...chat, ...checked } };
  }

  async read(pane: string, { conversation, before, after, once }: From = {}): Promise<Chat> {
    if (!once) this.#watch(pane);
    const { terminal, agent, unsaid, begun, held, chat: selected, ...found } = await this.find(pane), chat = found.disputed ? null : selected, end = endOf(terminal), later = this.later.get(pane);
    if (!chat?.sure && !unsaid && agent === agy && !agent.isBeside?.(terminal)) {
      const evidence = await this.#agyEvidence(pane);
      const prior = this.#agyPages.get(pane);
      if (prior && !sameAgyDisplay(prior.evidence, evidence)) this.#agyPages.delete(pane);
      const previous = this.#agyPages.get(pane);
      const retained = (proof: AgyDisplay | null): Chat | undefined => {
        if (!proof?.closed || !prior || !sameAgyDisplay(prior.evidence, proof)) return;
        // Only an up-to-date reader may receive an empty continuation. Returning
        // an unchanged "before" cursor would send a reader back to the same page.
        if (conversation === prior.page.conversation && before === undefined && after !== undefined && after === prior.page.after) {
          return { ...prior.page, entries: [], before: null, after, fresh: false };
        }
        return prior.page;
      };
      const idle = retained(evidence);
      if (idle) return idle;
      if (evidence && !evidence.closed) {
        const display = await this.#agyDisplay(pane, async (records, record, name) => {
          const current = await page(records, record, name, { conversation, before, after });
          // Keep a bounded full page, including edits to the last turn. A delta
          // alone cannot reconstruct it. Both reads share the pinned descriptor.
          const latest = current.fresh ? current : after !== undefined && (current.entries.length || current.after !== previous?.page.after)
            ? await page(records, record, name, {}) : undefined;
          return { current, latest };
        }, evidence);
        if (display) {
          const render = ({ runs, ...told }: typeof display.current): Chat => ({
            ...told, ...before === undefined || told.fresh ? ran(agent, terminal, runs, told.fresh) : {},
            ...agent.models && found.program && { program: found.program },
          });
          const result = render(display.current);
          if (display.latest && this.#agyPages.get(pane) === previous) {
            if (this.#agyPages.size >= WATCHED && !this.#agyPages.has(pane)) this.#agyPages.delete(this.#agyPages.keys().next().value!);
            this.#agyPages.set(pane, { evidence, page: display.latest === display.current ? result : render(display.latest) });
          }
          return result;
        }
        const fallback = retained(await this.#agyEvidence(pane));
        if (fallback) return fallback;
      }
    } else this.#agyPages.delete(pane);
    if (held) {
      const prior = this.#pages.get(pane);
      if (prior?.conversation === held) {
        // The page has seen later model and queue changes. A no-op must
        // not overwrite them with what stood here when it first opened.
        if (conversation === prior.conversation && after !== undefined) return { from: "record", conversation, entries: [], before: null, after, fresh: false, ...agent?.models && found.program && { program: found.program } };
        return prior;
      }
    }
    // nothing is said where a limit that it met since then lasts longer
    const waits = later && chat?.conversation === later.conversation && ((await limitOf(chat, later.entry))?.opens ?? Infinity) < later.at;
    const shown = {
      ...agent?.models && found.program && { program: found.program }, ...agent?.queued?.(end) && { waits: true as const }, ...clearing(agent, end) && { clears: true as const }, ...agent?.staysPut?.(end) && { later: null },
    };
    const beside = { ...chat && await this.#queueOf(pane, end, agent, found.processes, chat), ...waits && { later: later.at }, ...shown };
    if (unsaid) return { from: "record", conversation: begun ?? null, fresh: true, entries: [], before: null, after: null, ...ran(agent, terminal), ...beside };
    const saved = chat && await page(chat.records, chat.record, chat.conversation, { conversation, before, after }).catch((error) => { if (chat.check) return null; throw error; });
    // a page that is there and yet not given out: the pane went on to another conversation while it was read
    const why = this.runtime.elsewhere ? "elsewhere" : !agent?.records ? "agent" : found.disputed || saved ? "unsure" : chat ? "unreadable" : "none";
    // what its record says of a queue or a limit goes with the page
    if (!chat || !saved || !await current(chat)) return { from: "screen", why, conversation: begun ?? null, fresh: true, entries: [{ type: "text", id: "terminal", at: null, text: words(terminal) }], before: null, after: null, ...ran(agent, terminal), ...shown };
    const { runs, ...told } = saved;
    const result: Chat = { ...told, ...before === undefined || told.fresh ? ran(agent, terminal, runs, told.fresh) : {}, ...beside };
    if (!chat.check && told.fresh && this.#known.get(pane)?.proven !== undefined && this.#selected(pane) === told.conversation) {
      if (this.#pages.size >= WATCHED && !this.#pages.has(pane)) this.#pages.delete(this.#pages.keys().next().value!);
      this.#pages.set(pane, result);
    }
    return result;
  }

  async #agyEvidence(pane: string): Promise<AgyDisplay | null> {
    if (process.platform !== "linux" || this.runtime.elsewhere) return null;
    const proof = await this.runtime.agyDisplay?.(pane).catch(() => null);
    return proof && await mainAgyRecord(proof.path).catch(() => false) ? proof : null;
  }

  /** Only display reads may use this route. The descriptor stays pinned past the final process and lock check. */
  async #agyDisplay<T>(pane: string, read: (records: Records, record: string, name: string) => Promise<T>, evidence?: AgyDisplay): Promise<T | null> {
    try {
      const first = evidence ?? await this.#agyEvidence(pane);
      if (!first || first.closed) return null;
      await using file = await open(first.path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
      const own = await file.stat({ bigint: true });
      if (!own.isFile() || own.nlink !== 1n || `${own.dev}:${own.ino}` !== first.identity) return null;
      const result = await read(displayRecords(), `/proc/self/fd/${file.fd}`, nameOf(JSON.stringify(["agy-display", first.path, first.identity, first.owner])));
      const after = await this.#agyEvidence(pane);
      return after && !after.closed && sameAgyDisplay(first, after) ? result : null;
    } catch { return null; }
  }

  #watch(pane: string): void { this.#watched = [pane, ...this.#watched.filter((other) => other !== pane)].slice(0, WATCHED); }

  /** What a helper of the pane's agent says, that it started as this task; null where the agent has none of it. */
  async helper(pane: string, id: string, from: From): Promise<Chat | null> {
    this.#watch(pane);
    const { processes, chat } = await this.find(pane), record = chat?.sure && await chat.records.helper?.(chat.record, id);
    if (!chat || !record) return null;
    const { runs: _runs, ...told } = await page(chat.records, record, nameOf(record), from), task = (await this.#tasksOf(pane, processes, chat)).find((task) => task.id === id);
    if (!await current(chat)) return null;
    return { ...told, helper: id, ...task && { task } };
  }

  /** Names the program that runs in the pane now, where that can be told. */
  async program(pane: string): Promise<string | undefined> {
    const [state, running] = await Promise.all([this.runtime.state(pane), this.runtime.running(pane)]);
    return programOf(state && agentOf(state.agent), running.processes[0]?.pid);
  }

  /** What the pane's program runs now, as far as anything says it. */
  async runs(pane: string): Promise<Runs> {
    const { terminal, agent, chat } = await this.find(pane, "", true);
    return ran(agent, terminal, chat?.sure ? (await chat.records.read(chat.record))!.runs : undefined).runs ?? {};
  }

  /** A reader overtaking this check matters only if it found something else.
   * A terminal-only action names no record: its target is the pane's process. */
  async hasLeft(pane: string, conversation?: string | null, said = "", check: { stopping?: true; program?: string | undefined } = {}): Promise<boolean> {
    const before = this.#known.get(pane);
    // An unnamed action on an unproven pane follows the terminal's ordinary
    // path. A prior proof still protects an unnamed action from a switch.
    if (conversation == null && !before?.proven && !check.program) return !(await this.runtime.state(pane))?.agent;
    const { agent, program, processes, chat, disputed, likely, begun, held } = await this.find(pane, said, true);
    if (!agent || (check.program && program && program !== check.program)) return true;
    if (conversation == null && !before?.proven && !check.program) return false;
    const current = this.#known.get(pane);
    for (const at of [before, current]) if (at && (agent.id !== at.agent || isOther(at.pid, processes[0]?.pid))) return true;
    const selected = chat?.sure ? chat.conversation : begun;
    if (!conversation) {
      if (held && !check.stopping) return true;
      // A screen without a record is still its own terminal. Do not adopt a
      // different selection that appeared while the action was in flight.
      const prior = before?.begun ?? (before?.sure && before.record ? before.as ?? nameOf(before.record) : undefined);
      return (conversation === null && selected !== undefined) || selected !== prior ||
        (current !== undefined && (this.#selected(pane) || undefined) !== selected);
    }
    // Stop alone can interrupt the work visible on the frozen page. It has
    // no text to deliver and still requires the very same foreground process.
    if (check.stopping && disputed && before?.pid !== undefined && current?.proven !== undefined &&
      current.record === before.record && held === conversation && !current.sure && !current.begun) return false;
    // What names a conversation goes only where something says that this one is open: its proof, its words, or, where
    // several account for the screen, that the lowest lines are its own.
    return (selected ?? likely) !== conversation || (current?.sure === true && this.#selected(pane) !== conversation);
  }

  /** Two short turns can leave the same terminal and the same status. In a record proven by the
   * program, remember where it ends before Enter. Only a new user entry there can confirm the send. */
  async confirmation(pane: string, conversation: string, words: string, prior: readonly string[]): Promise<(() => Promise<boolean>) | undefined> {
    const before = this.#known.get(pane);
    if (!before?.record || before.pid === undefined || !before.sure || before.proven === undefined || this.#selected(pane) !== conversation) return;
    const { agent, pid, record } = before, records = agentOf(agent)?.records;
    if (!records) return;
    const still = (): boolean => {
      const now = this.#known.get(pane);
      return now?.sure === true && now.proven !== undefined && now.pid === pid && now.agent === agent && now.record === record && this.#selected(pane) === conversation;
    };
    const known = (await records.read(record))?.entries ?? [], last = known.at(-1);
    if (!last || !still()) return;
    // A late entry from the previous send must not count for this one.
    const earlier = prior.length ? known.flatMap((entry) => entry.type === "user" ? [entry.text] : []).slice(-prior.length) : [];
    if (earlier.length !== prior.length || earlier.some((text, i) => text !== prior[i])) return;
    return async () => {
      if (!still() || await this.hasLeft(pane, conversation) || !still()) return false;
      const entries = (await records.read(record))?.entries ?? [];
      const at = entries.findIndex((entry) => entry.id === last.id && entry.type === last.type);
      if (at < 0 || !still() || await this.hasLeft(pane, conversation) || !still()) return false;
      const users = entries.slice(at + 1).filter((entry) => entry.type === "user");
      return users.length === 1 && users[0]!.text === words.trim();
    };
  }

  /** The model that its record says it runs, and which conversation that is; null where it is not certain that this is its own. */
  async recorded(pane: string): Promise<{ conversation: string; model: string | undefined } | null> {
    const { chat } = await this.find(pane, "", true);
    return chat?.sure ? { conversation: chat.conversation, model: (await chat.records.read(chat.record))?.runs?.model?.id } : null;
  }

  /** The record of the conversation there, and what it is called in that, or else what a person said first in it; `title` is null where nothing says so, and all of it where no record is found. */
  async called(pane: string): Promise<{ record: string; title: string | null } | null> {
    const { chat, folder } = await this.find(pane);
    if (!chat?.sure) return null;
    const title = (await chat.records.about(chat.record))?.title;
    if (!await current(chat)) return null;
    const words = title ? besideFiles(title, folder) : "";
    return { record: chat.record, title: words && !/^[/!]/.test(words) ? words : null };
  }

  /** For a program that reports the same status across turns. Follow only a record known to be this pane's.
   * When the process names it directly we need neither terminal history nor a page of chat at each reading. */
  async activity(pane: string, agent: Agent) {
    const records = agent.records!;
    const running = !this.runtime.elsewhere && records.holds && records.own ? await this.runtime.running(pane).catch(() => null) : null;
    const told = running ? await records.own!(running, []) : undefined;
    // where it names two, or one of several, its screen is asked as for the chat
    const held = told === null || (typeof told === "object" && "among" in told) ? undefined : told;
    const found = held === undefined ? await this.find(pane) : null;
    const proven = found?.agent?.id === agent.id && found.chat?.sure ? found.chat : undefined;
    const record = typeof held === "string" ? held : held && "path" in held ? held.path : proven?.record;
    const conversation = typeof held === "object" ? nameOf("as" in held ? held.as : held.begun) : proven?.conversation ?? (record ? nameOf(record) : undefined);
    const work = record ? await records.work?.(record).catch(() => undefined) : undefined;
    const state = work?.activity;
    if (!state || !record) return { conversation, terminal: found?.terminal };
    const start = await this.#startOf(pane, found?.processes ?? running!.processes);
    // On resume its last step and running jobs can belong to the previous process.
    if (state.at !== null && state.at < start) return { conversation, terminal: found?.terminal };
    const count = state.count ?? work.tasks(start).filter((task) => task.state === "runs").length;
    return { state, count, conversation, terminal: found?.terminal, words: () => records.read(record) };
  }

  /** The end of its record, with `work` what goes on there too; no entries where no record agrees with its terminal, which leaves that open. `wrote`: when a person wrote last, where that stands before these entries. */
  async last(pane: string, work: boolean): Promise<{ entries: readonly Entry[]; wrote?: number | null | undefined } & GoesOn> {
    const { processes, chat } = await this.find(pane);
    if (!chat?.sure) return { entries: [], background: "unknown" };
    const { records, record } = chat, mark = `${record} ${await records.mark(record)}`, kept = this.#ends.get(pane);
    const { entries, wrote } = kept?.mark === mark ? kept : (await records.read(record))!;
    this.#ends.set(pane, { mark, entries, wrote });
    const told = work ? await records.work?.(record) : undefined;
    const goesOn = told?.goesOn(told.goesOn().background === true ? await this.#startOf(pane, processes) : 0);
    return await current(chat) ? { entries, wrote, ...goesOn } : { entries: [], background: "unknown" };
  }

  /**
   * What ends with it when its pane is closed: whether something goes on there, however long and whichever turn began it, or it
   * is to go on by itself; and its record, where that is certain. `unsaid`: nobody has said anything there yet.
   */
  async closes(pane: string): Promise<{ goesOn: boolean | "unknown"; record: string | undefined; unsaid: boolean }> {
    const { terminal, agent, processes, unsaid, chat, disputed } = await this.find(pane, "", true);
    if (disputed) return { goesOn: "unknown", record: undefined, unsaid: false };
    const end = endOf(terminal), told = chat && await chat.records.work?.(chat.record, true), since = chat ? await this.#startOf(pane, processes) : 0;
    const { background } = told?.goesOn(since) ?? {}, runs = told?.tasks(since).some(({ state }) => state === "runs");
    const goesOn = runs || background === true || told?.rings(since) || this.later.has(pane) || agent?.staysPut?.(end) || agent?.leaves?.(end) || agent?.background?.shown?.(terminal);
    // of an agent whose record says nothing of such work nobody can say that there is none
    const unknown = background === "unknown" || (chat && !chat.records.work) || chat?.records.leaves && await chat.records.leaves(chat.record, since);
    return { goesOn: goesOn ? true : unknown ? "unknown" : false, record: chat?.sure ? chat.record : undefined, unsaid: unsaid === true };
  }

  /**
   * The limit that its record ends with, and `itself`: whether its program goes on by itself once that is over. null where
   * something came after it, or somebody has said something since the entry `since`.
   */
  async limit(pane: string, since?: string): Promise<{ conversation: string; entry: string; opens: number | null; itself: boolean } | null> {
    const { terminal, agent, chat } = await this.find(pane, "", true), limit = chat?.sure ? await limitOf(chat, since) : null;
    return limit && chat && { conversation: chat.conversation, ...limit, itself: Boolean(agent?.staysPut?.(endOf(terminal))) };
  }

  /** The tools its agent has called that have not answered yet, and whether anything waits for it; null where it is not certain which record is its own. */
  async calls(pane: string): Promise<{ calls: string[]; waits: boolean } | null> {
    const { chat } = await this.find(pane), work = chat?.sure && await chat.records.work?.(chat.record);
    return work && await current(chat!) ? { calls: [...work.calls.values()], waits: work.queue().length > 0 } : null;
  }

  /** What waits for the agent, and whether it can read that at once. */
  async #queueOf(pane: string, end: string, agent: Agent | undefined, processes: Running["processes"], { records, record, sure }: NonNullable<Found["chat"]>): Promise<Pick<Chat, "queue" | "now">> {
    const told = agent?.readsNow && await records.work?.(record), queue = told?.queue().length ? told.queue(await this.#startOf(pane, processes)).filter((text) => !typedByCore(text)) : [];
    return queue.length === 0 ? {} : { queue, ...sure && agent!.readsNow!(end, [...told!.calls.values()]) && { now: true as const } };
  }

  /** What its agent has beside its answer, by its record; with `pages` also those it put on the web, and with `steps` what its helpers run and do now. What ended a day ago nobody asks for. */
  async work(pane: string, { pages: wanted = false, steps = false, sides: asked = false } = {}): Promise<Work> {
    const { processes, chat } = await this.find(pane), told = chat?.sure && await chat.records.work?.(chat.record, true), now = Date.now();
    if (!chat || !told) return { tasks: [], plan: [] };
    const tasks = (await this.#tasksOf(pane, processes, chat)).filter(({ state, ended }) => state === "runs" || (ended ?? now) > now - RECENT_MS);
    const pages = wanted ? await chat.records.pages?.(chat.record) ?? [] : [], bytes = await chat.records.size?.(chat.record);
    const sides = asked ? await chat.records.sides?.(chat.record) : undefined;
    const given = { ...pages.length > 0 && { pages }, ...sides && (sides.sides.length > 0 || sides.more) && { sides }, ...told.goal && { goal: told.goal }, ...(bytes !== undefined || told.worked > 0) && { spent: { worked: told.worked, whole: told.whole, ...bytes !== undefined && { bytes } } }, plan: told.plan, tasks: await Promise.all(tasks.map(async (task): Promise<Task> => {
      const { records } = chat, record = await records.helper?.(chat.record, task.id);
      if (!record) return task;
      const { step, ...runs } = steps ? await this.#does(records, record).catch(() => ({ step: undefined })) : { step: undefined };
      return { ...task, talks: true, ...runs, ...step !== undefined && task.state === "runs" && { step } };
    })) };
    return await current(chat) ? given : { tasks: [], plan: [] };
  }

  async #tasksOf(pane: string, processes: Running["processes"], { records, record }: Shown, far = true): Promise<Task[]> {
    const told = await records.work?.(record, far);
    return told?.tasks(told.tasks().some(({ state }) => state === "runs") ? await this.#startOf(pane, processes) : 0) ?? [];
  }

  /** The tool that was called last in the record of a helper, and what runs there, read again only once that has changed. */
  async #does(records: Records, record: string): Promise<Pick<Task, "step" | "model" | "tokens">> {
    const mark = await records.mark(record), kept = this.#steps.get(record);
    if (kept?.mark === mark) return kept.does;
    const { entries = [], runs } = await records.read(record) ?? {}, tool = entries.findLast((entry) => entry.type === "tool"), step = tool && (tool.summary || tool.name), used = runs?.context?.used;
    const does = { ...await records.ran?.(record), ...step && { step }, ...runs?.model && { model: runs.model.name }, ...used !== undefined && { tokens: used } };
    if (this.#steps.size > 200) this.#steps.clear();
    this.#steps.set(record, { mark, does });
    return does;
  }

  /** When the first of the pane's programs began, asked once for each: what goes on in the background ends with it. 0 where nobody tells, which may be so only for a moment. */
  async #startOf(pane: string, processes: Running["processes"]): Promise<number> {
    const pids = processes.map(({ pid }) => pid).join(), known = this.#starts.get(pane), now = Date.now();
    if (known?.pids === pids && (known.at > 0 || Math.abs(now - known.asked) < UNTOLD_MS)) return known.at;
    const at = pids ? await startOf(pids) : 0;
    this.#starts.set(pane, { pids, at, asked: now });
    return at;
  }

  /** The conversation of the pane, or of a helper of its agent, as long as it is the one that is shown; null once it is another. */
  async #shown(pane: string, conversation: string, helper: string | undefined): Promise<Shown | null> {
    const { chat } = await this.find(pane), record = helper === undefined ? chat?.record : await chat?.records.helper?.(chat.record, helper);
    return chat?.sure && record && (helper === undefined ? chat.conversation : nameOf(record)) === conversation ? { ...chat, record } : null;
  }

  /** The folder beside the project in which its agent keeps files for the conversation of now; null where there is none, or nobody knows which one that is. */
  async scratch(pane: string): Promise<string | null> {
    const { chat } = await this.find(pane);
    return chat?.sure ? await chat.records.scratch?.(chat.record) ?? null : null;
  }

  /** All of one entry; null where the pane is in another conversation by now. */
  async detail(pane: string, conversation: string, entry: string, helper?: string): Promise<Detail | null> {
    const shown = await this.#shown(pane, conversation, helper);
    if (!shown) return helper === undefined ? this.#agyDisplay(pane, (records, record, name) =>
      conversation === name ? records.detail(record, entry) : Promise.resolve(null)) : null;
    const detail = await shown.records.detail(shown.record, entry);
    return await current(shown) ? detail : null;
  }

  /** One picture of an entry; null where there is none, or the pane is in another conversation by now. */
  async picture(pane: string, conversation: string, entry: string, n: number, helper?: string): Promise<Picture | null> {
    const shown = await this.#shown(pane, conversation, helper);
    if (!shown) return helper === undefined ? this.#agyDisplay(pane, async (records, record, name) =>
      conversation === name ? await records.picture!(record, entry, n) : null) : null;
    const picture = await shown.records.picture?.(shown.record, entry, n);
    return picture && await current(shown) ? picture : null;
  }

  /** What of its conversation holds these words; null where the pane is in another one by now, or in none that is written down. */
  async search(pane: string, words: string, conversation: string | undefined, before: string | undefined): Promise<Finds | null> {
    const { chat, begun } = await this.find(pane);
    if (begun !== undefined && begun === conversation) return { conversation, before: null, ends: [], finds: [] };
    if (!chat?.sure || (conversation !== undefined && chat.conversation !== conversation)) return null;
    const result = await search(chat.records, chat.record, words, before);
    return await current(chat) ? { conversation: chat.conversation, ...result } : null;
  }

  /** The conversation that its proof or its text gave the pane; empty for one that only the display names. */
  #selected(pane: string): string {
    const known = this.#known.get(pane);
    return known?.begun ?? (known?.sure && known.record ? known.as ?? nameOf(known.record) : "");
  }

  /** Part of the list's cache key. A title, end of turn and last words are
   * properties of one conversation, even where the runtime's mark stayed put.
   * Where neither proof nor text gave one, it is the one that the display names. */
  selection(pane: string): string { return this.#selected(pane) || (this.#views.get(pane)?.conversation ?? ""); }

  /** By pane, what changes with its chat, for those of `panes` whose chat was read last; what is known of others is dropped. */
  async marks(panes: readonly string[]): Promise<Map<string, string>> {
    for (const known of [this.#known, this.#borne, this.#still, this.#ends, this.#starts, this.#pages, this.#agyPages]) for (const pane of known.keys()) if (!panes.includes(pane)) known.delete(pane);
    const marks = await Promise.all(this.#watched.filter((pane) => panes.includes(pane)).map(async (pane) => {
      // a pane that ends just now has none
      const mark = await this.find(pane).then(async ({ terminal, agent, program, begun, unsaid, chat, disputed, held }) => {
        // Even a motionless terminal needs an update when the grace period ends.
        if (held && this.#pages.get(pane)?.conversation === held) return `held.${held}`;
        if (!chat?.sure && !unsaid && agent === agy && !agent.isBeside?.(terminal)) {
          const evidence = await this.#agyEvidence(pane), prior = this.#agyPages.get(pane);
          if (prior && !sameAgyDisplay(prior.evidence, evidence)) this.#agyPages.delete(pane);
          if (evidence?.closed && prior && sameAgyDisplay(prior.evidence, evidence)) return `held.${prior.page.conversation}`;
          const display = evidence && await this.#agyDisplay(pane, async (records, record, name) => `${name}.${await records.mark(record)}`, evidence);
          if (display) return display;
        } else this.#agyPages.delete(pane);
        return chat && !disputed ? [chat.conversation, await chat.records.mark(chat.record), this.later.get(pane)?.at, agent?.staysPut?.(endOf(terminal)), agent?.readsNow?.(endOf(terminal), ["Bash"]), clearing(agent, endOf(terminal)), ...agent?.models ? [program] : [], JSON.stringify(ran(agent, terminal))].join(".") : [Bun.hash(terminal).toString(36), ...begun === undefined ? [] : [begun], ...agent?.models ? [program] : []].join(".");
      }).catch(() => null);
      return mark === null ? [] : [[pane, mark] as const];
    }));
    for (const pane of this.#views.keys()) if (!panes.includes(pane)) this.#views.delete(pane);
    return new Map(marks.flat());
  }

  /**
   * What the record says of the call that a dialog asks for, which shows `part` of it, for one that is cut, or names what is `called` as it may show less, or one file `alone`, or where anything in the
   * call may be odd. null where nothing says for certain which call that is, or it may be one that no record has.
   */
  async whole(pane: string, part: string, { plan, called, cut: isCut, alone }: Partial<Pick<Asked, "plan" | "called" | "cut" | "alone">> = {}): Promise<Whole | null> {
    const { chat, processes } = await this.find(pane, "", true);
    if (!chat?.sure) return null;
    const { records, record } = chat, calls = await opensIn(records, record);
    if (plan) {
      const plans = await Promise.all(calls.flatMap(({ given: { plan, planFilePath } }) => typeof plan === "string" ? [planIn(planFilePath).then((now) => ({ said: plan, text: now ?? plan }))] : []));
      const [one, ...others] = plans.filter(({ said, text }) => holds(said, part) || holds(text, part));
      return one && others.every(({ text }) => text === one.text) ? { text: one.text, changed: one.text.trim() !== one.said.trim() } : null;
    }
    // a helper asks in the same terminal, and has a record of its own. Those of a program that names its tools ask nobody
    let isElsewhere = false;
    if (!called) for (const { id, state, kind } of await this.#tasksOf(pane, processes, chat, isCut || alone !== undefined)) {
      if (state !== "runs" || (kind !== "helper" && kind !== "workflow")) continue;
      const own = await records.helper?.(record, id);
      if (own) calls.push(...await opensIn(records, own)); else isElsewhere = true;
    }
    const its = calls.filter(({ name }) => !called || name === called.tool), programs = calls.filter(({ name, given }) => asksWithin(name, given) === "program"), oddIn = ({ given }: (typeof calls)[number], isCode = false): boolean => Object.values(given).some((value) => isOdd(typeof value === "string" ? value : JSON.stringify(value) ?? "", isCode || typeof value !== "string"));
    // a program that asks to run itself calls nothing yet
    isElsewhere ||= programs.some(({ name }) => name !== called?.tool) || (!called && calls.some(({ name, given }) => asksWithin(name, given) === "helper"));
    // the only call that changes this file is the one. Where one of several changes others too, nobody knows
    const changes = alone ? calls.flatMap((call) => { const is = changeOf(call, alone, part); return is ? [{ call, ...is }] : []; }) : [], isMore = changes.some(({ isMore }) => isMore), isThere = !isElsewhere && changes.some(({ isThere }) => isThere), isAll = isThere && !isMore;
    const texts = called ? [] : its.map(({ given }) => givenOf(given)), one = isElsewhere ? undefined : isThere && changes.length === 1 ? changes[0]!.call : isMore ? undefined : called ? namedOf(its, part, isCut === true) : its[texts.indexOf(askedOf(texts, part) ?? "\0")];
    if (!one) return its.some((call) => oddIn(call)) || programs.some((call) => oddIn(call, true)) ? { text: null } : isAll ? { isAll } : null;
    if (isAll && !isCut && !oddIn(one)) return { isAll };
    const words = Object.entries(one.given).flatMap(([key, value]) => key === "description" || typeof value === "number" || typeof value === "boolean" ? [] : [value]), [only] = words;
    // each by itself: a carriage return at the end of one is no part of a line break
    return { text: givenOf(Object.fromEntries(Object.entries(one.given).map(([key, value]) => [key, typeof value === "string" ? legible(value) : value]))), odd: oddIn(one), ...words.length === 1 && typeof only === "string" && { only } };
  }

  /** The whole of a question that stands folded on the screen, or not at all, by the oldest call that waits for an answer to it. */
  async asked(pane: string, folded: Asked | null): Promise<Asked | null> {
    const { agent, chat } = await this.find(pane, "", true);
    if (!chat?.sure) return null;
    for (const { given, waits } of this.runtime.asks?.(agent!.id, chat.record) ?? []) {
      const whole = folded || !waits ? agent!.unfolds?.(given, folded) : null;
      if (whole) return whole;
    }
    return null;
  }

  async #linesOf(records: Records, path: string): Promise<string[]> {
    try {
      const mark = await records.mark(path), kept = this.#lines.get(path);
      if (kept?.mark === mark) return kept.lines;
      const lines = await records.known?.(path) ?? (await records.read(path))?.shown.slice(-KNOWN) ?? [];
      if (this.#lines.size > 1_000) this.#lines.clear();
      this.#lines.set(path, { mark, lines });
      return lines;
    } catch { return []; /* one that cannot be read is nobody's */ }
  }
}

/** The limit that a record ends with; null where it does not, or somebody has said something since the entry `since`. */
async function limitOf({ records, record }: Shown, since?: string): Promise<{ entry: string; opens: number | null } | null> {
  const entries = (await records.read(record))?.entries ?? [], last = limitIn(entries), from = entries.findIndex(({ id }) => id === since);
  return !last || (since !== undefined && (from < 0 || entries.slice(from).some(isWord))) ? null : { entry: last.id, opens: last.limit.opens };
}

/** Where a terminal has its line for messages, and what stands around that. In one that is higher than its chat is long, rows without anything part the two. */
const endOf = (terminal: string): string => terminal.trimEnd().replace(/\n\s*\n/g, "\n\n").split("\n").slice(-END).join("\n");

/** A new thread already has a store and an id. The date and segment of
 * the rollout are only known after the first write, and can change again. */
const ROLLOUT = /[/\\]sessions[/\\]\d{4}[/\\]\d\d[/\\]\d\d[/\\]rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?:_[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})?\.jsonl$/i;
/** What a conversation is called, by its record. Pi, and what is made from it, put the time of the first message before the id in its name, which nobody knows before that. */
const sameAgyDisplay = (one: AgyDisplay, two: AgyDisplay | null): boolean =>
  two !== null && one.path === two.path && one.identity === two.identity && one.owner === two.owner;

export const nameOf = (record: string): string => Bun.hash(record.replace(ROLLOUT, "#$1").replace(/(?<=[/\\])\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z_(?=[^/\\]+\.jsonl$)/, "\0")).toString(36);

/** A host check and the program's own live selection are both stronger than
 * text. In particular, a launch argument and a session reported by a shared
 * daemon are only hints to the list of files, never a selection. */
async function ownerOf(agent: Agent, records: Records, running: Running, fresh: boolean): Promise<Claim | { hint: string | undefined }> {
  if (!records.holds) {
    const held = await running.held?.(agent.id, fresh);
    if (held !== undefined) return held;
  }
  const own = await records.own?.(running, [], fresh);
  if (own !== undefined) return own;
  const report = running.report;
  if (!report || report.agent !== agent.id || report.source !== `herdr:${agent.id}` || !report.value) return;
  return records.reported?.(running, report);
}

/** Whether a program has the last word there: no terminal shows such a one. */
const isFed = async (records: Records, record: string): Promise<boolean> => await records.fed?.(record).catch(() => false) ?? false;
/** The records that may be the pane's. */
async function candidates(records: Records, running: Running): Promise<string[]> {
  const all = await records.of(running), fed = await Promise.all(all.map((record) => isFed(records, record)));
  return all.filter((_, at) => !fed[at]);
}

/** Discard results if a read-only view switched while the record was being read. */
async function current(shown: Shown): Promise<boolean> {
  return !shown.check || await shown.check().catch(() => false);
}

/** Whether one of `records` is of the same conversation, wherever a link leads to its folder: Codex names a new file by where that really is. */
async function goesOnIn(record: string, records: readonly string[]): Promise<string | undefined> {
  const [own, ...others] = await Promise.all([record, ...records].map(async (path) => nameOf(await realpath(path).catch(() => path))));
  const at = others.indexOf(own!);
  return at < 0 || others.lastIndexOf(own!) !== at ? undefined : records[at];
}

/** Whether each of these lines was said in a conversation too, or in the one that it goes on from. */
async function saysAll(records: Records, record: string, lines: readonly string[]): Promise<boolean> {
  const { entries = [] } = await records.read(record).catch(() => null) ?? {};
  const all = new Set(entries.flatMap((entry) => entry.type === "user" || entry.type === "text" ? entry.text.split("\n") : entry.type === "tool" ? entry.summary : []));
  return lines.every((line) => all.has(line));
}

/** A page of a record, as somebody who has `conversation` asks for it. */
async function page(records: Records, record: string, name: string, { conversation, before, after }: From): Promise<Omit<Chat, "runs"> & { runs: Runs | undefined }> {
  const from = name !== conversation ? null : after !== undefined ? { after } : before !== undefined ? { before } : null;
  const more = from && await records.read(record, { ...from, files: true });
  const { entries, runs, ...ends } = more ?? (await records.read(record, { files: true }))!;
  return { from: "record", conversation: name, fresh: !more, entries, before: ends.before, after: more && from && "before" in from ? null : ends.after, runs };
}

/** When the first of these processes began, to a second; 0 where nobody tells. */
async function startOf(pids: string): Promise<number> {
  if (process.platform === "win32") return 0;
  const ages = (await Bun.$`ps -o etime= -p ${pids}`.quiet().nothrow().text()).split("\n").flatMap((line) => {
    const [, days = 0, hours = 0, minutes, seconds] = /^\s*(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)\s*$/.exec(line) ?? [];
    return seconds === undefined ? [] : [((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds) + 1];
  });
  return ages.length > 0 ? Date.now() - Math.max(...ages) * 1_000 : 0;
}

/** A plan's file, which somebody may have changed since: what stands there a yes goes to, also where the dialog still draws the plan of before. */
async function planIn(path: unknown): Promise<string | null> {
  const file = typeof path === "string" && path.endsWith(".md") ? await stat(path).catch(() => null) : null;
  return file?.isFile() && file.size < 1_000_000 ? readFile(path as string, "utf8") : null;
}

/** The calls of a record that wait for an answer. One that a message follows was given up, unless nothing was called since: then the message came on the way. */
async function opensIn(records: Records, record: string): Promise<{ name: string; given: Detail["given"] }[]> {
  const { entries } = (await records.read(record))!, open = (all: readonly Entry[]) => all.flatMap((entry) => entry.type === "tool" && entry.ok === null ? [entry] : []), since = open(entries.slice(entries.findLastIndex(({ type }) => type === "user") + 1));
  return await Promise.all((since.length > 0 ? since : open(entries)).map(async ({ id, name }) => ({ name, given: (await records.detail(record, id))?.given ?? {} })));
}

/** Everything a tool was given, its texts as they are and not as JSON has them. */
const givenOf = (input: Detail["given"]): string => Object.entries(input).map(([key, value]) =>
  typeof value !== "string" ? `${key}: ${JSON.stringify(value, null, 1)}` : value.includes("\n") ? `${key}:\n${value}` : `${key}: ${value}`).join("\n");

/** Whether another process stands in front than before. herdr-core tells of none for a moment as an agent starts, and now and then later: that is not another one. */
const isOther = (before: number | undefined, now: number | undefined): boolean => before !== undefined && now !== undefined && before !== now;

const programOf = (agent: Agent | null | undefined, pid: number | undefined): string | undefined => agent && pid !== undefined ? Bun.hash(`${agent.id} ${pid}`).toString(36) : undefined;

/** `whole`: `recorded` is all that the record says, and not only what is new in it. */
const ran = (agent: Agent | undefined, terminal: string, recorded: Runs = {}, whole = true): { runs?: Runs } => {
  const runs = whole || (recorded.model && recorded.effort === undefined) ? agent?.runs?.(terminal, recorded) ?? recorded : { ...recorded, ...agent?.runs?.(terminal, null) };
  return Object.keys(runs).length > 0 ? { runs } : {};
};

/** A terminal's text without the lines that only draw boxes. */
const words = (terminal: string): string => terminal.split("\n").filter((line) => !/^[\s─-╿]+$/.test(line) || !line.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();

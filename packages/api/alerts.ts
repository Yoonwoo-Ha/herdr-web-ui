import * as z from "zod/mini";
import { legible, seenOf } from "../agents/legible.ts";
import type { Alert, AlertWishes, Entity, Event, OtherPc, Pane, Question } from "../wire/v1.ts";
import { entitiesIn, keyOf, OWN_CHROME } from "../wire/v1.ts";
import { askedIn, asksToAllow, onlyForPage, plain } from "../wire/plain.ts";
import { concealed } from "../wire/secrets.ts";
import type { Counts } from "./counts.ts";
import { Document } from "./private.ts";
import type { Listener, Push } from "./push.ts";

/** So long a question waits before it calls: who sits at the PC has answered it by then. */
const SHORT_MS = 10_000;
/** A finished turn calls when it had worked so long, and nobody has looked at it for as long again. */
const LONG_MS = 60_000;
/** While somebody uses Ovis nothing calls, but no longer than this: they may be busy with something else in it. */
const HELD_MS = 5 * 60_000;
/** What ends by itself calls so long before that all the same: whoever is called needs time to answer. */
const ANSWER_MS = 60_000;
/** An agent's record tells a little later when its turn really ended. An end this much later is another one. */
const MENDED_MS = 10_000;
/** An alert has room for so much. What does not fit gets no buttons: nobody may allow what they have not seen. */
const MOST_LINES = 4, MOST_TEXT = 300;

/** What a pane calls for: `mark` stays the same as long as it is the same thing, also when Ovis was started anew meanwhile. */
interface Call { mark: string; /** `question`: somebody is waited for, by the `question` on its screen or in a page that its agent handed over. */ kind: "question" | "finished" | "failed"; pane: Pane; question?: Question; due: number; to: string[]; /** Those of them whose push service took it: only this outlives Ovis, for what was on its way ends with it. */ has: string[]; /** It worked long enough that somebody has gone away. */ long: boolean; /** The agent that gave it the work has finished too, which was told. */ told: boolean; /** It was there as its PC was first heard. */ first: boolean; /** Whom the earlier screens had told of it. */ passed: string[]; pending: string[] }

/** A PC whose panes may call: this one, whose `id` is null, or another one of its list. */
export interface Source extends Omit<OtherPc, "id"> { id: string | null; listen(listener: (event: Event) => void): (() => void) | Promise<() => void> }

/** The id today's Ovis has for it, which is another one once it went to another workspace. */
const todays = ({ id, own }: Pane): string => own ?? id;

/** What the panes of one PC call for now. */
class Caller {
  readonly #panes = new Map<string, Pane>();
  readonly #questions = new Map<string, Question>();
  /** By pane, what it calls for now. */
  readonly calls = new Map<string, Call>();
  /** By pane, since when it works, and which end of work nobody needs to hear of: it was there before. `sure`: it told that itself, and nothing else since. */
  readonly #working = new Map<string, { since: number; sure: boolean }>();
  /** Endpoints that actually received a finish for this request. A short turn may reach only some. */
  readonly #delivered = new Map<string, string[]>();
  /** Endpoints whose previous send is still in flight for this pane. */
  readonly #pending = new Map<string, string[]>();
  /** When its first list was here. Until then nothing is new. */
  begun = Infinity;
  /** It says nothing now: what it called for last can neither be looked at nor answered. */
  away = false;
  /** It takes no answer from here. */
  watch = false;

  /** `over`: this waits no more. */
  constructor(private readonly over: (call: Call) => void) {}

  /** The pane that today's Ovis calls `pane`, while an agent runs in it, as far as was heard. */
  named(pane: string): Pane | undefined { return this.away ? undefined : [...this.#panes.values()].find((one) => todays(one) === pane); }

  /** Nothing waits there any more, as far as anybody here can know. */
  end(): void { for (const call of [...this.calls.values()]) this.#end(call); }

  readonly hear = (event: Event): void => {
    // a runtime that has not answered since its Ovis was started does not say that nothing waits: once it has, all that is there is told
    if (event.type !== "change") this.away = event.type === "away" || event.entities.some((entity) => entity.kind === "pc" && entity.version === null);
    if (event.type === "all") this.watch = event.watch === true;
    if (event.type === "away" || this.away) return;
    const now = Date.now();
    if (event.type === "all") {
      this.#panes.clear();
      this.#questions.clear();
    }
    // a newer PC may say what is not known here
    for (const entity of entitiesIn(event.type === "all" ? event.entities : event.put)) this.#take(entity);
    if (event.type === "change") for (const key of event.gone) { this.#panes.delete(key.slice("pane:".length)); this.#questions.delete(key); }
    const asking = new Map([...this.#questions.values()].map((question) => [question.pane, question]));
    for (const [id, pane] of this.#panes) this.#look(pane, asking.get(id), now);
    for (const [id, call] of this.calls) if (!this.#panes.has(id)) this.#end(call);
    for (const id of this.#working.keys()) if (!this.#panes.has(id)) this.#working.delete(id);
    for (const id of this.#delivered.keys()) if (!this.#panes.has(id)) { this.#delivered.delete(id); this.#pending.delete(id); }
    this.begun = Math.min(this.begun, now);
  };

  #end(call: Call): void {
    this.calls.delete(call.pane.id);
    this.over(call);
  }

  #take(entity: Entity): void {
    if (entity.kind === "pane") {
      if (entity.agent) this.#panes.set(entity.id, entity);
      // its agent ended: a terminal calls for nothing
      else this.#panes.delete(entity.id);
    }
    else if (entity.kind === "question") this.#questions.set(keyOf(entity), entity);
  }

  #look(pane: Pane, question: Question | undefined, now: number): void {
    const { id, status, handed } = pane, before = this.calls.get(id), began = this.#working.get(id);
    if (status === "working") { if (!began?.sure) this.#working.set(id, { since: pane.since ?? began?.since ?? now, sure: pane.since !== undefined }); }
    // nobody knows whether it still works: the end that is told next is that of the same turn
    else if (status === "unknown") { if (began) began.sure = false; }
    else this.#working.delete(id);
    // while the screen is read the question may be missing for a moment: the pane says that it still waits, and not for a page alone
    if (status === "blocked" && !question && before?.question && !onlyForPage(pane)) return;
    const ended = status === "done" && !pane.previous ? pane.failed ? "failed" : "finished" : null;
    const kind = question || handed ? "question" : ended, mark = question ? markOf(question) : handed ? `page ${handed.at}` : ended;
    // beside a watch each end keeps its time: a later one is of what somebody asked for since, though nobody saw it begin
    const isNext = ended !== null && !!before?.pane.backgroundCount && !pane.continued && (pane.since ?? 0) > (before.pane.since ?? Infinity);
    if (before && !isNext && before.mark === mark && (kind === "question" || (pane.since ?? 0) - (before.pane.since ?? 0) < MENDED_MS)) {
      // who wants to hear of it again hears of what comes from now on
      if (before.pane.quiet && !pane.quiet) before.due = Infinity;
      Object.assign(before, { pane, question, told: before.told || pane.finish === "told" });
      return;
    }
    if (before) this.#end(before);
    if (!kind || !mark) return;
    // a finish that stood there already when Ovis was started is old news; a question is not
    const worked = kind === "finished" && began ? now - began.since : 0, old = kind !== "question" && now < this.begun;
    // nothing was told of what somebody asked for since: its own end may come only out of a watch
    if (kind === "failed" && !pane.continued) for (const all of [this.#delivered, this.#pending]) all.delete(id);
    const has = kind === "finished" && pane.continued ? this.#delivered.get(id) ?? [] : [];
    const pending = kind === "finished" && pane.continued ? this.#pending.get(id) ?? [] : [];
    if (kind === "finished") { this.#delivered.set(id, has); this.#pending.set(id, pending); }
    this.calls.set(id, { mark, kind, pane, ...question ? { question } : {}, due: old ? Infinity : now + (kind === "finished" ? LONG_MS : SHORT_MS), to: [], has, pending, long: worked >= LONG_MS, told: pane.finish === "told", first: now < this.begun, passed: [] });
  }
}

/** A question that was told, and to whom. */
const Told = z.object({ pc: z.exactOptional(z.string()), pane: z.string(), mark: z.string(), to: z.array(z.string()) });
type Told = z.infer<typeof Told>;
const Kept = z.array(Told);
/** Of what nobody waits for: it is said, and Ovis goes on. */
const failed = (error: unknown): void => console.warn("alerts:", error);

/**
 * Tells the devices that asked for it what waits for a person on this PC and on the others of its list, and takes it back
 * from those that can when it waits no more. So a device that asked here alone hears of each thing once.
 */
export class Alerts {
  /** By the PC's id, "" this one. */
  #callers = new Map<string, { of: Source; caller: Caller; leave: () => void }>();
  /** What was told before Ovis was started anew, of the PCs that have not said yet whether it still waits. */
  #before: Told[] | undefined;
  readonly #kept: Document<typeof Kept>;
  #timer: ReturnType<typeof setInterval> | undefined;
  #again: ReturnType<typeof setTimeout> | undefined;
  #ended = false;

  /**
   * `file` keeps which device was told of which question. `busy`: somebody uses Ovis now. `counts` hears of each call that a device was sent. `before`: whether the
   * earlier screens told the device of the question that the pane asks now, and that it was told here.
   */
  constructor(private readonly push: Push, file: string, private readonly sources: () => Source[], private readonly busy: () => boolean, private readonly counts?: Pick<Counts, "alert" | "now">, private readonly before?: { told(endpoint: string, pane: string, pc: string | null): boolean; tell(endpoint: string, pane: string, pc: string | null): void }) {
    this.#kept = new Document(file, Kept, "A question that waits may be told once more.");
  }

  /** Whether the device subscribed here last. */
  has(endpoint: string): boolean { return this.push.has(endpoint); }

  /** Whether the device is told here of the pane, which today's Ovis asks: it subscribed here, and that PC is heard. Of a question (`asks`) only where it is seen here too. */
  tells(endpoint: string, pc: string | null, pane: string, asks: boolean): boolean {
    const caller = this.#callers.get(pc ?? "")?.caller, known = caller?.named(pane);
    return known !== undefined && (!asks || caller!.calls.get(known.id)?.kind === "question") && this.push.has(endpoint);
  }

  /** The lists are listened to while a device wants alerts, and never otherwise. To be called when that may have changed. */
  follow(): void {
    if (this.#ended) return;
    const wanted = this.push.devices().length > 0;
    if (wanted && this.#before === undefined) {
      this.#before = this.#kept.read() ?? [];
      this.#timer = setInterval(() => this.#tell(), 1_000);
    } else if (!wanted) this.#stop();
    if (wanted) this.#listen(this.sources());
    // nobody says when one that is kept out now is let in again
    clearTimeout(this.#again);
    if (!wanted && this.push.known()) (this.#again = setTimeout(() => this.follow(), 60_000)).unref();
  }

  /** Ovis ends. */
  end(): void {
    this.#ended = true;
    clearTimeout(this.#again);
    this.#stop();
  }

  /** Listens to no list any more. */
  #stop(): void {
    clearInterval(this.#timer);
    this.#before = undefined;
    for (const { leave } of this.#callers.values()) leave();
    this.#callers.clear();
  }

  /** Begins with the PCs that are new in the list, and ends with those that are gone from it. */
  #listen(sources: readonly Source[]): void {
    for (const [id, { of, caller, leave }] of this.#callers) {
      const now = sources.find((source) => (source.id ?? "") === id);
      if (now) { Object.assign(of, now); continue; }
      this.#callers.delete(id);
      leave();
      caller.end();
    }
    for (const of of sources) {
      const id = of.id ?? "";
      if (this.#callers.has(id)) continue;
      const caller = new Caller((call) => this.#over(of, call));
      let gone = false, leave = (): void => { gone = true; };
      this.#callers.set(id, { of, caller, leave: () => leave() });
      void Promise.resolve(of.listen(caller.hear)).then((end) => { if (gone) end(); else leave = end; }).catch(failed);
    }
  }

  /** Sends what is due. Each device hears of a thing once. */
  #tell(): void {
    const now = Date.now(), busy = this.busy(), devices = this.push.devices();
    this.follow();
    for (const told of this.#before ?? []) this.#settle(told, now);
    for (const { of, caller } of this.#callers.values()) for (const call of caller.away ? [] : caller.calls.values()) {
      if (call.pane.quiet || (busy && now < Math.min(call.due + HELD_MS, (call.question?.ends ?? Infinity) - ANSWER_MS))) continue;
      // one that says nothing of other PCs is an older client, which would answer on this one
      const wants = ({ finished, questions, permissions = questions, failed, workers, off = of.id === null ? [] : undefined }: AlertWishes): boolean => {
        const { finish } = call.pane;
        if (off?.every((pc) => pc !== of.server && pc !== of.name) !== true) return false;
        if (call.kind !== "finished") return call.kind === "failed" ? failed : call.question && asksToAllow(call.question) ? permissions : questions;
        // one that is held is due later: the agent that heard of it tells its own finish, or never will
        return (workers || !(call.told || finish === "held")) && (finished === "always" || (finished === "long" && (call.long || finish === "long")));
      };
      const since = this.counts?.now().since ?? undefined;
      // between two tries it may have been answered, muted, or no more wished for
      const alertFor = ({ wishes, language, answers, pages }: Listener): Alert | null => caller.calls.get(call.pane.id) === call && !call.pane.quiet && wants(wishes) ? alertOf(of, call, { language, answers: answers && !caller.watch, pages: pages === true }, since) : null;
      for (const device of devices) {
        // A watch can wake the agent before the usual delay elapses. Tell the original finish on this tick.
        const due = call.kind !== "finished" ? call.due : call.due - (call.pane.backgroundCount ? LONG_MS : device.wishes.finished === "always" ? LONG_MS - SHORT_MS : 0);
        // what was over before it subscribed is no news to it
        const { endpoint, since: joined } = device, asks = call.kind === "question";
        if (call.to.includes(endpoint) || call.has.includes(endpoint) || call.pending.includes(endpoint) || call.passed.includes(endpoint) || !wants(device.wishes) || now < due || (!asks && due < joined)) continue;
        if (asks && (call.first || call.due - SHORT_MS < joined) && this.before?.told(endpoint, todays(call.pane), of.id)) { call.passed.push(endpoint); continue; }
        call.to.push(endpoint);
        call.pending.push(endpoint);
        void this.push.send(endpoint, alertFor, call.kind !== "finished").then((taken) => {
          const pendingAt = call.pending.indexOf(endpoint);
          if (pendingAt >= 0) call.pending.splice(pendingAt, 1);
          if (taken) call.has.push(endpoint);
          if (taken && asks && caller.calls.get(call.pane.id) === call && this.#callers.get(of.id ?? "")?.caller === caller) this.#keep();
          if (taken && asks) this.before?.tell(endpoint, todays(call.pane), of.id);
          if (taken && since !== undefined) this.counts!.alert("delivered", since);
        }).catch(failed);
      }
    }
  }

  /** It waits no more: whoever was told of the question and can take that back is told so. */
  #over(of: Source, call: Call): void {
    if (call.kind !== "question" || call.to.length === 0) return;
    this.#keep();
    this.#takeBack(tagOf(of, call.pane), call.mark, call.to);
  }

  #takeBack(tag: string, mark: string, to: readonly string[]): void {
    for (const { endpoint, over, language } of this.push.devices()) if (over && to.includes(endpoint)) void this.push.send(endpoint, () => ({ kind: "over", language, tag, mark }), true).catch(failed);
  }

  /** What was told before Ovis was started anew: what still waits is not told again, what does not is taken back. */
  #settle(told: Told, now: number): void {
    const caller = this.#callers.get(told.pc ?? "")?.caller, call = caller?.calls.get(told.pane);
    if (call?.mark === told.mark) { call.to.push(...told.to); call.has.push(...told.to); }
    // a dialog that the runtime does not know of is seen only at a second look
    else if (caller && !(now - caller.begun >= SHORT_MS)) return;
    else this.#takeBack(tagOf({ id: told.pc ?? null }, { id: told.pane }), told.mark, told.to);
    this.#before = this.#before!.filter((other) => other !== told);
    this.#keep();
  }

  #keep(): void {
    const now = [...this.#callers.values()].flatMap(({ of, caller }) => [...caller.calls.values()].filter(({ kind, has }) => kind === "question" && has.length > 0).map(({ pane, mark, has }): Told => ({ ...of.id !== null && { pc: of.id }, pane: pane.id, mark, to: has })));
    this.#kept.keep([...now, ...this.#before!]);
  }
}

const tagOf = ({ id }: Pick<Source, "id">, pane: { id: string }): string => id === null ? pane.id : `${id} ${pane.id}`;

const markOf = (question: Question): string => new Bun.CryptoHasher("sha256").update(askedIn(question)).digest("base64url").slice(0, 16);

const WORDS = {
  en: { chrome: (pc: string, browser = "Chrome") => `Work in your own ${browser} on ${pc}?`, finished: "Finished.", failed: "Stopped on an error", question: "Waits for an answer", yes: "Yes", no: "No", computer: "You can do this at a computer." },
  ja: { chrome: (pc: string, browser = "Chrome") => `${pc} の自分の ${browser} で作業してもよいですか？`, finished: "完了しました。", failed: "エラーで停止しました", question: "回答を待っています", yes: "はい", no: "いいえ", computer: "コンピューターで操作できます。" },
  zh: { chrome: (pc: string, browser = "Chrome") => `允许在 ${pc} 上你自己的 ${browser} 中工作吗？`, finished: "已完成。", failed: "因错误停止", question: "正在等待回答", yes: "是", no: "否", computer: "可以在电脑上完成此操作。" },
  ko: { chrome: (pc: string, browser = "Chrome") => `${pc}의 내 ${browser}에서 작업해도 될까요?`, finished: "다 끝났어요.", failed: "오류로 멈췄어요", question: "답을 기다려요", yes: "예", no: "아니요", computer: "컴퓨터에서 할 수 있어요." },
};

function alertOf(of: Source, { kind, mark, pane, question }: Call, { language, answers, pages }: { language: string; answers: boolean; pages: boolean }, since: number | undefined): Alert {
  // what another PC tells may come from an older Ovis, which leaves in the signs that nobody sees
  const words = language === "ko" ? WORDS.ko : language === "ja" ? WORDS.ja : language === "zh" ? WORDS.zh : WORDS.en, named = [...of.id === null ? [] : [of.name], pane.title || pane.agent?.name || "Ovis"].join(" · "), title = safe(seenOf(named));
  const base = { language, tag: tagOf(of, pane), mark, ...of.id !== null && { pc: of.id }, pane: pane.id, title: short(title, 200), since };
  if (!question && pane.handed) return { kind: "call", ...base, text: `“${safe(pane.handed.reason)}”${answers && !pages ? `\n${words.computer}` : ""}`, ...answers && pages && { page: true } };
  if (!question) return { kind: "call", ...base, text: short(safe(seenOf(pane.said ?? words[kind])), MOST_TEXT) };
  const whole = question.away ? "" : [question.tool === OWN_CHROME ? words.chrome(question.topic ?? "", question.browser) : question.text, question.about ?? ""].map((text) => legible(text).trim()).filter(Boolean).join("\n");
  const told = safe(whole), fits = told === whole && title === named && whole.length <= MOST_TEXT && whole.split("\n").length <= MOST_LINES && !/[\p{Cc}\p{Cf}]|⟨U\+[\dA-F]+⟩/u.test(whole.replaceAll("\n", ""));
  // to be answered here it must have a plain yes and a plain no, and what it is about must be read whole
  const answer = fits && answers ? plain(question) : null, buttons = answer ? [{ option: answer.yes, label: words.yes }, { option: answer.no, label: words.no }] : [];
  return { kind: "call", ...base, text: short(told || words.question, MOST_TEXT), question: question.id, buttons };
}

/** An alert lies on a locked phone, where others may read it. */
const safe = (text: string): string => concealed(text, MOST_TEXT);
const short = (text: string, most: number): string => { const signs = Array.from(text); return signs.length > most ? `${signs.slice(0, most - 1).join("")}…` : text; };

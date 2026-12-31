import { asksToAllow } from "../../../packages/wire/plain.ts";
import type { Ended, Pane, Question } from "../../../packages/wire/v1.ts";
import { alertsNow } from "./alerts.ts";
import { isShown } from "./go.ts";
import { tellLost } from "./lost-line.ts";
import { answerTo, type Outbox } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { isAway, isOn, type Pcs, paneOf, pcOf, questionIn, workspacesOf } from "./pcs.ts";
import { alertsOf, settings, subscribeSettings } from "./settings.ts";
import { followLanguage, tidy } from "./tray.ts";

/** Something somebody is told of a pane they do not look at: its question, the page it handed over, or else that it finished or stopped on an error. */
export interface Told { key: string; address: string; pane: Pane; question: Question | undefined; ends?: never }
/** A terminal ended by itself, or, without a `pane`, all of a PC at once. There is nothing to open any more, and nothing that would make it untrue. */
export interface Ends { key: string; address: string; pane: Ended | undefined; question?: undefined; ends: true }
export type Item = Told | Ends;
/** Whether it waits for somebody. */
export const waits = ({ question, pane, ends }: Pick<Told, "question" | "pane" | "ends"> | Ends): boolean => !ends && (question ?? pane.handed) !== undefined;

/** Finished work is told of where it took this long, for somebody who wants to hear only of that. */
const LONG_MS = 60_000;
/** A PC that has said nothing for this long when somebody comes back is connected anew. */
const SILENT_MS = 4_000;

/** Who looked at a pane so shortly before it ended saw that: the page goes on to another one by itself. */
const LEFT_MS = 3_000;
/** So long what was known of a pane that is gone is kept: that it ended by itself may be heard after that. */
const GONE_MS = 10_000;
/** What held the terminals is told as lost at a time that may be mended by this much. */
const LOST_MS = 5_000;

const placeOf = ({ address, pane }: Item): string => `${address}|${pane?.id ?? ""}`;
/** What a pane came to rest on. Its `since` is no part of that: the PC may mend it later. */
const restOf = ({ status, failed, previous }: Pane): "failed" | "done" | null => previous ? null : failed ? "failed" : status === "done" ? "done" : null;

/** What was known of a pane before: since when it works, over the questions asked meanwhile, or worked until its rest, null where nobody saw it begin; and what of its rest is told: `failed` leaves nothing to tell, after `done` an error is still news. */
interface Known { /** The end it rests on, where a watch ran beside it. */ end: number | undefined; /** Whether the finish of what somebody asked for reached them, here or by an alert: what goes on by itself after that ends without a word. */ notified: boolean; /** The same for its sound, which may come before the alert. */ sounded: boolean; spoken: boolean; busy: boolean; working: number | null; /** How long it worked last, where somebody saw that begin. */ worked: number | null; told: ReturnType<typeof restOf>; /** The same for what a screen reader said of it. */ said: ReturnType<typeof restOf> }

/**
 * What happened in the panes nobody looks at, since the page is looked at. What was there before is no news, nor what
 * came while the page was hidden: the list shows it, and the device's own alert told of it. An item goes away by
 * itself once its question is answered or gone, or its pane goes on, and so does the device's own alert.
 */
export class News {
  #items: readonly Item[] = [];
  #changed = new Set<() => void>();
  /** By the PC's address and the pane. */
  #known = new Map<string, Map<string, Known>>();
  /** Every question that was there, told or not: one that somebody comes back to in the terminal is no other one. */
  #asked = new Set<string>();
  /** The same for what a screen reader said. */
  #said = new Set<string>();
  /** The PCs that could not tell what happened when somebody came back to the page. What they say first is old. */
  #missed = new Set<string>();
  #back = 0;
  #looked: string | undefined;
  #front: string | undefined;
  /** What was looked at before that, until when. */
  #before: { place: string; at: number } | undefined;
  /** By the PC's address, the ends of terminals that are known, and of panes that are gone what was known of them. */
  #ends = new Map<string, { panes: ReadonlySet<string>; lost: number }>();
  #left = new Map<string, { was: Known; at: number }>();

  /** Hears of what comes while nobody sees the page. Once it has shown that, it says so by `reached`. */
  unseen: ((item: Item) => void) | undefined;
  reached({ address, pane, ends }: Item): void { const known = ends ? undefined : this.#known.get(address)?.get(pane.id); if (known) known.notified = true; }

  /**
   * `say` has a screen reader tell of each once, with where that is, for terminals the PC: also of short work, and while the alerts are off.
   * `before` is what the PCs told while this was on its way, one after the other: whatever came after the first is news, but for the pane that somebody `looks` at. `sounds` is there where somebody wants them.
   */
  constructor(private readonly pcs: Pcs, private readonly outbox: Outbox, private readonly say: (item: Item, where: string) => void, private sounds: Promise<typeof import("./sound.ts") | null> | null, before: readonly PcView[], looks: string | undefined) {
    this.#looked = looks;
    const came = before.flatMap((view) => view.twin ? [] : this.#hear(view));
    void sounds?.then((loaded) => { if (!loaded) this.sounds = null; });
    // turned on later, also in another window: the next press on this page lets it sound, which has to find it here
    subscribeSettings(() => { void this.#sound(); });
    pcs.each(this.#follow);
    // it hears of the same, and is too small for a part of its own
    tellLost(pcs);
    outbox.subscribe(this.#follow);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      this.#back = Date.now();
      for (const view of pcs.latest()) if (view.connection !== "live" || pcOf(view)?.problem || this.#back - (view.seen ?? 0) > SILENT_MS) this.#missed.add(view.address);
    });
    this.#add(came);
    tidy(pcs);
    followLanguage();
  }

  /** The first of them is the one to show. It stays the first until it goes. */
  readonly items = (): readonly Item[] => this.#items;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** Somebody looks at this pane now, `address|pane`, or at none. `front`: the one of the tab in front, where what they are in is only shown around that. */
  look(place: string | undefined, front = place): void { if (this.#looked !== undefined && place !== this.#looked) this.#before = { place: this.#looked, at: Date.now() }; this.#looked = place; this.#front = front; this.#set(this.#items.filter((item) => !this.#sees(item) && (item.ends || !this.#stands(placeOf(item))))); }
  /** Whether that pane stands on the screen beside what somebody looks at: as in the earlier screens they are told nothing of it, but a screen reader is, whose chat is the one they are in. */
  #stands(place: string): boolean { return this.#front !== undefined && (place === this.#front || isShown(place)); }
  /** Whether somebody looks at the pane of `item`, at this address of its PC or at another one. */
  #sees(item: Item): boolean {
    if (!item.pane) return false;
    const { id } = item.pane;
    if (placeOf(item) === this.#looked || (item.ends && this.#before?.place === placeOf(item) && Date.now() - this.#before.at < LEFT_MS)) return true;
    const views = this.pcs.latest(), looked = views.find(({ address }) => this.#looked?.startsWith(`${address}|`)), pane = looked && this.#looked!.slice(looked.address.length + 1);
    // Collie shows what those that it handed work to ask, in its own chat, and not that one ended
    if (!looked || (pane !== id && (item.ends || !paneOf(looked, pane!)?.hands?.some((one) => one.pane === id)))) return false;
    return looked.address === item.address || (looked.server !== undefined && isOn(looked) && looked.server === views.find(({ address }) => address === item.address)?.server);
  }
  /** Whether nothing waits there any more, as far as its PC says: one that is away for a while says nothing of it. */
  isOver(item: Item): boolean {
    const view = this.pcs.latest().find(({ address }) => address === item.address);
    return !view || (view.connection === "live" && !pcOf(view)?.problem && !this.#now(item, view, false));
  }
  drop(key: string): void { this.#set(this.#items.filter((item) => item.key !== key)); }

  /** What sounds, where somebody wants that. Where it did not come it is asked for again. */
  #sound = (): typeof this.sounds => this.sounds ??= settings.sound ? import("./sound.ts").catch(() => this.sounds = null) : null;

  #follow = (): void => this.#add([]);
  #add(came: readonly Item[]): void {
    const views = this.pcs.latest();
    const now = (item: Item): Item | null => { const view = views.find(({ address }) => address === item.address); return this.#now(item, view, view !== undefined && isAway(views, view)); };
    const items = this.#items.flatMap((item) => now(item) ?? []);
    for (const item of [...came, ...views.flatMap((view) => view.twin ? [] : this.#hear(view))]) {
      if (this.#sees(item) || (!item.ends && this.#stands(placeOf(item))) || !now(item)) continue;
      // who waits for an answer comes before what is done, but never in the place of what somebody reads
      const done = waits(item) ? items.findIndex((one, i) => i > 0 && !waits(one)) : -1;
      // the end before it says nothing more
      if (!waits(item)) { const before = items.findIndex((one) => !waits(one) && placeOf(one) === placeOf(item)); if (before >= 0) { items[before] = item; continue; } }
      items.splice(done < 0 ? items.length : done, 0, item);
    }
    this.#set(items);
  }

  /** What `view` tells that was not known. */
  #hear(view: PcView): Item[] {
    const { address, entities } = view, missed = this.#missed.has(address);
    if (view.connection !== "live" || pcOf(view)?.problem || (missed && (view.seen ?? 0) <= this.#back)) return [];
    this.#missed.delete(address);
    const all = this.#known.get(address), first = missed || !all, old = document.hidden || first, silent = settings.silentPcs.some((pc) => pc === view.server || pc === view.name || view.name.startsWith(`${pc} · `));
    const questions = new Map([...entities.values()].flatMap((entity) => entity.kind === "question" ? [[entity.pane, entity]] : []));
    const known = new Map<string, Known>(), found: Item[] = [];
    for (const pane of entities.values()) {
      if (pane.kind !== "pane" || !pane.agent) continue;
      const question = questions.get(pane.id), rest = restOf(pane), before = all?.get(pane.id), busy = question !== undefined || pane.status === "working" || pane.status === "blocked";
      // kept while it rests: the PC may learn only later when the turn really ended
      // what somebody asked for beside a watch may begin and end between two readings of the list: then only this end is a later one
      const isNext = rest !== null && !pane.continued && before?.end !== undefined && (pane.since ?? 0) > before.end, told = isNext ? null : before?.told, said = isNext ? null : before?.said;
      const working = isNext ? pane.since! : busy ? before?.busy ? before.working : pane.status === "working" ? pane.since ?? null : null : rest && before ? before.working : null;
      const page = pane.handed && `${address}|${pane.id} page ${pane.handed.at}`, asked = question ? `${address}|${question.id}` : page;
      // what its screen asks comes first, and the page that waits is told again after that
      if (question && page) for (const told of [this.#asked, this.#said]) told.delete(page);
      const isNew = (told: Known["told"] | undefined): boolean => rest !== null && (told === null || (rest === "failed" && told === "done"));
      // Remember what reached somebody across automatic turns. A short first turn may not have qualified.
      const repeats = rest === "done" && pane.continued;
      const news = asked ? !this.#asked.has(asked) && wantsQuestion(question) : !(repeats && before?.notified) && isNew(told) && wantsRest(pane, working);
      const aloud = asked ? !this.#said.has(asked) && wantsQuestion(question, alertsOf) : !(repeats && before?.spoken) && isNew(said) && wantsRest(pane, null, alertsOf);
      // one that cannot be read yet may turn out to ask for something they do want to hear of
      if (asked && (first || news || question?.options.length !== 0)) this.#asked.add(asked);
      if (asked && (first || aloud || question?.options.length !== 0)) this.#said.add(asked);
      const tells = (news: boolean, told: Known["told"] | undefined): Known["told"] => rest && (first || told === undefined ? "failed" : news || pane.finish === "told" ? rest : told);
      const carried = (was: boolean | undefined, sent: boolean, beforeTold: Known["told"] | undefined): boolean =>
        // an error that ended what somebody asked for since: nothing was told of that, and its own end may come out of a watch
        rest === "failed" && !pane.continued ? false : rest !== "done" ? !!was : !!((repeats && was) || (beforeTold === rest && was) || (!asked && sent && !first && !pane.quiet && !silent));
      // when it ended may be mended later
      const worked = isNext ? 0 : rest && before && before.working !== null && pane.since !== undefined ? pane.since - before.working : before?.worked ?? null;
      known.set(pane.id, { worked, end: rest && pane.backgroundCount ? pane.since : undefined, busy, working, notified: carried(before?.notified, news && (!old || alertsNow() === "on"), told), sounded: carried(before?.sounded, news, told), spoken: carried(before?.spoken, aloud && !old, said), told: tells(news, told), said: tells(aloud, said) });
      if ((!news && !aloud) || first || pane.quiet || silent) continue;
      const key = asked ?? `${address}|${pane.id} ${rest} ${pane.since}`, place = `${address}|${pane.id}`, shown = !document.hidden && (place === this.#looked || this.#stands(place));
      if (aloud && !old && !this.#sees({ key, address, pane, question })) this.say({ key, address, pane, question }, [workspacesOf(view).find(({ panes }) => panes.includes(pane.id))?.name, this.pcs.latest().length > 1 && view.name].filter(Boolean).join(" · "));
      if (!news) continue;
      if (!(repeats && before?.sounded) && (!shown || document.hasFocus())) void this.#sound()?.then((loaded) => { loaded?.sound(asked || pane.failed ? "question" : "done", key, shown, asked !== undefined || pane.since !== undefined); });
      if (!old) found.push({ key, address, pane, question });
      else this.unseen?.({ key, address, pane, question });
    }
    const at = Date.now();
    for (const [place, left] of this.#left) if (at - left.at > GONE_MS) this.#left.delete(place);
    for (const [id, was] of all ?? []) if (!known.has(id)) this.#left.set(`${address}|${id}`, { was, at });
    this.#known.set(address, known);
    for (const { of, news, aloud } of this.#endings(view, first)) {
      if (silent) continue;
      if (aloud && !old && !this.#sees(of)) this.say(of, !of.pane || this.pcs.latest().length > 1 ? view.name : "");
      if (!news) continue;
      const shown = !document.hidden && this.#sees(of);
      if (of.pane && (!shown || document.hasFocus())) void this.#sound()?.then((loaded) => { loaded?.sound("done", of.key, shown, true); });
      if (!old) found.push(of); else this.unseen?.(of);
    }
    return found;
  }

  /** The terminals of `view` that ended since it was heard last, and whether somebody wants to hear of each: as of work that is finished. */
  #endings(view: PcView, first: boolean): { of: Ends; news: boolean; aloud: boolean }[] {
    const { address } = view, { ended = [], lost = -Infinity } = pcOf(view) ?? {}, before = this.#ends.get(address), found: { of: Ends; news: boolean; aloud: boolean }[] = [];
    const panes = ended.map((pane) => ({ pane, key: `${address}|${pane.id} ended ${pane.at}` }));
    this.#ends.set(address, { panes: new Set(panes.map(({ key }) => key)), lost: Math.max(lost, before?.lost ?? -Infinity) });
    if (first) return [];
    for (const { pane, key } of panes) {
      if (before?.panes.has(key)) continue;
      const place = `${address}|${pane.id}`, was = this.#known.get(address)?.get(pane.id) ?? this.#left.get(place)?.was, worked = !was ? null : was.busy && was.working !== null ? pane.at - was.working : was.worked;
      this.#left.delete(place);
      if (pane.quiet) continue;
      const wants = (alerts?: typeof alertsOf): boolean => wantsRest({ since: pane.at, finish: pane.finish }, worked === null ? null : pane.at - worked, alerts);
      found.push({ of: { key, address, pane, ends: true }, news: wants(), aloud: wants(alertsOf) });
    }
    if (lost - (before?.lost ?? -Infinity) > LOST_MS) found.push({ of: { key: `${address} lost ${lost}`, address, pane: undefined, ends: true }, news: (settings.alerts?.done ?? "off") !== "off", aloud: alertsOf.done !== "off" });
    return found;
  }

  /** `item` as it is now; null once it is over, or its PC is `away`. An answer that did not arrive is told, though its question may be gone. */
  #now(item: Item, view: PcView | undefined, away: boolean): Item | null {
    // it is over, whatever becomes of its PC
    if (item.ends) return view ? item : null;
    const sent = item.question && answerTo(this.outbox.items(), item.address, item.question);
    if (!view || sent?.state === "delivered") return null;
    if (view.connection !== "live") return away && !sent ? null : item;
    const pane = paneOf(view, item.pane.id), question = pane && questionIn(view, pane.id);
    // where its screen asks something too, that comes first
    if (!pane || (item.question ? question?.id !== item.question.id : item.pane.handed ? question || pane.handed?.at !== item.pane.handed.at : restOf(pane) !== restOf(item.pane))) return sent ? item : null;
    // muted meanwhile, or readable only now and of a kind they do not want to hear of
    if (!sent && (pane.quiet || (waits(item) && !wantsQuestion(question)))) return null;
    return pane === item.pane && question === item.question ? item : { ...item, pane, question: item.question && question };
  }

  #set(items: readonly Item[]): void {
    if (items.length === this.#items.length && items.every((item, i) => item === this.#items[i])) return;
    this.#items = items;
    for (const changed of this.#changed) changed();
  }
}

const wantsQuestion = (question: Question | undefined, alerts = settings.alerts): boolean => alerts?.[question && asksToAllow(question) ? "permission" : "question"] === true;

/** Work whose beginning nobody saw counts as long. */
function wantsRest({ failed, since, finish }: Pick<Pane, "failed" | "since" | "finish">, working: number | null, alerts = settings.alerts): boolean {
  if (failed) return alerts?.error === true;
  if (!alerts || alerts.done === "off") return false;
  // one that is held may be told later
  if (!alerts.workers && (finish === "held" || finish === "told")) return false;
  return alerts.done === "always" || finish === "long" || working === null || since === undefined || since - working >= LONG_MS;
}

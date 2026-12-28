import { asksToAllow } from "../protocol/plain.ts";
import type { Pane, Question } from "../protocol/v1.ts";
import { alertsNow } from "./alerts.ts";
import { answerTo, type Outbox } from "./outbox.ts";
import type { PcView } from "./pc.ts";
import { isAway, isOn, type Pcs, paneOf, pcOf, questionIn, workspacesOf } from "./pcs.ts";
import { alertsOf, settings, subscribeSettings } from "./settings.ts";

/** Something somebody is told of a pane they do not look at: its question, the page it handed over, or else that it finished or stopped on an error. */
export interface Item { key: string; address: string; pane: Pane; question: Question | undefined }
/** Whether it waits for somebody. */
export const waits = ({ question, pane }: Pick<Item, "question" | "pane">): boolean => (question ?? pane.handed) !== undefined;

/** Finished work is told of where it took this long, for somebody who wants to hear only of that. */
const LONG_MS = 60_000;
/** A PC that has said nothing for this long when somebody comes back is connected anew. */
const SILENT_MS = 4_000;

const placeOf = ({ address, pane }: Item): string => `${address}|${pane.id}`;
/** What a pane came to rest on. Its `since` is no part of that: the PC may mend it later. */
const restOf = ({ status, failed, previous }: Pane): "failed" | "done" | null => previous ? null : failed ? "failed" : status === "done" ? "done" : null;

/** What was known of a pane before: since when it works, over the questions asked meanwhile, or worked until its rest, null where nobody saw it begin; and what of its rest is told: `failed` leaves nothing to tell, after `done` an error is still news. */
interface Known { /** The end it rests on, where a watch ran beside it. */ end: number | undefined; /** Whether the finish of what somebody asked for reached them, here or by an alert: what goes on by itself after that ends without a word. */ notified: boolean; /** The same for its sound, which may come before the alert. */ sounded: boolean; spoken: boolean; busy: boolean; working: number | null; told: ReturnType<typeof restOf>; /** The same for what a screen reader said of it. */ said: ReturnType<typeof restOf> }

/**
 * What happened in the panes nobody looks at, since the page is looked at. What was there before is no news, nor what
 * came while the page was hidden: the list shows it, and the device's own alert told of it. An item goes away by
 * itself once its question is answered or gone, or its pane goes on.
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

  /** Hears of what comes while nobody sees the page. Once it has shown that, it says so by `reached`. */
  unseen: ((item: Item) => void) | undefined;
  reached({ address, pane }: Item): void { const known = this.#known.get(address)?.get(pane.id); if (known) known.notified = true; }

  /**
   * `say` has a screen reader tell of each once, with where that is: also of short work, and while the alerts are off.
   * `before` is what the PCs told while this was on its way, one after the other: whatever came after the first is news, but for the pane that somebody `looks` at. `sounds` is there where somebody wants them.
   */
  constructor(private readonly pcs: Pcs, private readonly outbox: Outbox, private readonly say: (item: Item, where: string) => void, private sounds: Promise<typeof import("./sound.ts") | null> | null, before: readonly PcView[], looks: string | undefined) {
    this.#looked = looks;
    const came = before.flatMap((view) => view.twin ? [] : this.#hear(view));
    void sounds?.then((loaded) => { if (!loaded) this.sounds = null; });
    // turned on later, also in another window: the next press on this page lets it sound, which has to find it here
    subscribeSettings(() => { void this.#sound(); });
    pcs.each(this.#follow);
    outbox.subscribe(this.#follow);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      this.#back = Date.now();
      for (const view of pcs.latest()) if (view.connection !== "live" || pcOf(view)?.problem || this.#back - (view.seen ?? 0) > SILENT_MS) this.#missed.add(view.address);
    });
    this.#add(came);
  }

  /** The first of them is the one to show. It stays the first until it goes. */
  readonly items = (): readonly Item[] => this.#items;
  readonly subscribe = (changed: () => void): (() => void) => {
    this.#changed.add(changed);
    return () => { this.#changed.delete(changed); };
  };

  /** Somebody looks at this pane now, `address|pane`, or at none. */
  look(place: string | undefined): void { this.#looked = place; this.#set(this.#items.filter((item) => !this.#sees(item))); }
  /** Whether somebody looks at the pane of `item`, at this address of its PC or at another one. */
  #sees(item: Item): boolean {
    if (placeOf(item) === this.#looked) return true;
    const views = this.pcs.latest(), looked = views.find(({ address }) => this.#looked?.startsWith(`${address}|`)), pane = looked && this.#looked!.slice(looked.address.length + 1);
    // Collie shows what those that it handed work to ask, in its own chat
    if (!looked || (pane !== item.pane.id && !paneOf(looked, pane!)?.hands?.some((one) => one.pane === item.pane.id))) return false;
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
      if (this.#sees(item) || !now(item)) continue;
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
      known.set(pane.id, { end: rest && pane.backgroundCount ? pane.since : undefined, busy, working, notified: carried(before?.notified, news && (!old || alertsNow() === "on"), told), sounded: carried(before?.sounded, news, told), spoken: carried(before?.spoken, aloud && !old, said), told: tells(news, told), said: tells(aloud, said) });
      if ((!news && !aloud) || first || pane.quiet || silent) continue;
      const key = asked ?? `${address}|${pane.id} ${rest} ${pane.since}`, shown = !document.hidden && `${address}|${pane.id}` === this.#looked;
      if (aloud && !old && !this.#sees({ key, address, pane, question })) this.say({ key, address, pane, question }, [workspacesOf(view).find(({ panes }) => panes.includes(pane.id))?.name, this.pcs.latest().length > 1 && view.name].filter(Boolean).join(" · "));
      if (!news) continue;
      if (!(repeats && before?.sounded) && (!shown || document.hasFocus())) void this.#sound()?.then((loaded) => { loaded?.sound(asked || pane.failed ? "question" : "done", key, shown, asked !== undefined || pane.since !== undefined); });
      if (!old) found.push({ key, address, pane, question });
      else this.unseen?.({ key, address, pane, question });
    }
    this.#known.set(address, known);
    return found;
  }

  /** `item` as it is now; null once it is over, or its PC is `away`. An answer that did not arrive is told, though its question may be gone. */
  #now(item: Item, view: PcView | undefined, away: boolean): Item | null {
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
function wantsRest({ failed, since, finish }: Pane, working: number | null, alerts = settings.alerts): boolean {
  if (failed) return alerts?.error === true;
  if (!alerts || alerts.done === "off") return false;
  // one that is held may be told later
  if (!alerts.workers && (finish === "held" || finish === "told")) return false;
  return alerts.done === "always" || finish === "long" || working === null || since === undefined || since - working >= LONG_MS;
}

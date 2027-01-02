/**
 * The pages of the server before this one (kept-pages.ts), which sleep until somebody looks at the box beside their pane or their agent
 * starts anew. browser-control.ts opens them then, and asks here whose one is until that. What it has open itself is written down for
 * the next server by way of this.
 */
import { type BrowserControl, type ControlAgent, controlUrl, PERSON_HOLD_MS } from "../../../../packages/protocol/browser-control.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { BrowserPanelRefused, type BrowserPanels } from "./browser-panels.ts";
import { agentIn, type InPane, sameAgent } from "./in-pane.ts";
import { type KeptPage, KeptPages } from "./kept-pages.ts";
import { type Control, sameHerdr, taken } from "./page-control.ts";
import type { PageNote } from "./page-notes.ts";

/** As a PC stops Ovis it may stop the browser first: a page whose browser has ended stays written down for so long. */
const GOES_TOO_MS = 10_000;

/** What a page says that has come to a file. */
const SAVES: ReadonlySet<string | undefined> = new Set<PageNote["kind"]>(["saving", "saved", "unsaved", "large"]);
/** By the pane that somebody looks at, who is told that a page could not be opened there. */
type Seen = ReadonlyMap<string, (error: unknown) => void>;

/** One that is being opened again: until that is done it is as it was, and then as `page` says it has become meanwhile. */
interface Waking { page: KeptPage; done: Promise<void>; /** another page is in its place, or none */ over?: true }

export class SleepingPages {
  private readonly file: KeptPages | undefined;
  /** each page is in one of these three, or among the `open` ones, which may be on its way here too */
  private readonly all = new Map<string, KeptPage>();
  private readonly wakes = new Map<string, Waking>();
  /** those whose browser has just ended (GOES_TOO_MS) */
  private readonly lost = new Map<string, KeptPage>();
  /** those that could not be opened, until somebody looks anew */
  private readonly tried = new Set<string>();
  private looksAt: () => Seen = () => new Map();
  private stopped = false;
  /** the highest count by which a person chose one of them */
  readonly chosen: number;

  constructor(stateDir: string | undefined, private readonly panels: BrowserPanels, private readonly machines: () => readonly Machine[],
    private readonly open: ReadonlyMap<string, Control>, /** opens it, whose it was: who asks for it meanwhile finds it among the `open` ones at once */ private readonly opens: (page: KeptPage) => Promise<void>, private readonly now: () => number,
    /** tells who waits for news of that one */ private readonly tells: (id: string) => void, /** this PC's roster read now */ private readonly reads?: (() => Promise<SessionSnapshot>) | undefined) {
    this.file = stateDir === undefined ? undefined : new KeptPages(stateDir);
    for (const page of this.file?.load() ?? []) if (this.hasPlace(page)) this.sleeps(page);
    this.chosen = Math.max(0, ...[...this.all.values()].map(({ chosen }) => chosen));
  }

  has(id: string): boolean { return this.all.has(id) || this.wakes.has(id); }

  /** As it is while it is not among the open ones. */
  page(id: string): KeptPage | undefined { return this.all.get(id) ?? this.wakes.get(id)?.page; }

  /** Whether a person has it: then no agent may have it. */
  taken(id: string): boolean {
    const page = this.page(id);
    return page !== undefined && (page.taken || (page.until ?? 0) > this.now());
  }

  /** What an agent is told of it: that a person has it, and nothing of where it is. */
  shown(id: string): BrowserControl | null {
    const page = this.page(id);
    return !page || !this.taken(id) ? null : {
      panel_id: id, machine_id: LOCAL_MACHINE, runs_in: "pc", profile: "agent", agent: page.agent, target_id: "", holder: "person",
      ...!page.taken && { person_until: page.until! }, url: "", title: "", last_action: null, started_at: 0,
    };
  }

  /** It is there again, or another one is in its place: what is on its way is no more to sleep on. */
  over(id: string): void {
    const waking = this.wakes.get(id);
    if (waking) waking.over = true;
    for (const before of [this.all, this.lost, this.tried, this.wakes]) before.delete(id);
  }

  /** What that agent does next is to be seen before those that a person only looked at. */
  unchosen(agent: ControlAgent): void {
    for (const page of this.all.values()) if (!page.taken && page.chosen > 0 && sameAgent(page.agent, agent)) this.all.set(page.id, { ...page, chosen: 0 });
  }

  /** Somebody closed it. */
  closes(id: string): void {
    this.over(id);
    if (!this.open.has(id)) this.panels.release(id);
    this.writes();
  }

  /** Another look at all of them: some may be gone, and somebody may wait for others. */
  observe(): void {
    this.forgets();
    this.wakesSeen();
  }

  shows(panes: () => Seen): void {
    this.looksAt = panes;
    this.wakesSeen();
  }

  /**
   * Opens that one for the agent in `pane` if that `goesOn` in it, or waits where it is on its way. Who does not waits for nothing. It fails
   * where there is no browser, and the page sleeps on, and where another page has come in its place meanwhile. Once whoever asks is `gone` nothing is waited for.
   */
  async starts(id: string, /** as it was when they asked */ slept: KeptPage | undefined, pane: InPane, goesOn: (page: KeptPage) => boolean, gone?: AbortSignal): Promise<void> {
    const waits = async (waking: Waking): Promise<void> => {
      const { promise: leaves, resolve } = Promise.withResolvers<void>();
      gone?.addEventListener("abort", () => { resolve(); }, { once: true });
      await Promise.race([waking.done, leaves]);
      if (waking.over) throw new BrowserPanelRefused("browser_control_ended");
    };
    const isIts = (page: KeptPage): boolean => sameHerdr(page.lifetime, pane.lifetime) && goesOn(page);
    let roster: SessionSnapshot | null | undefined;
    while (!this.stopped && !gone?.aborted) {
      const wakes = this.wakes.get(id), page = this.page(id);
      if (!page || this.taken(id) || !isIts(page)) break;
      // where that one has no browser it is tried for this one
      if (wakes) await waits(wakes).catch((error: unknown) => { if (wakes.over) throw error; });
      else if (!roster) {
        // read now: the kept one may be that of the herdr before
        roster = await this.reads?.().catch(() => undefined) ?? this.local()?.snapshot;
        if (!roster) break;
      } else {
        if (this.paneWas(page, roster)) await waits(this.wake(page));
        break;
      }
    }
    // another start was faster, and what that has is not the one that this one asked for
    if (slept && isIts(slept) && !this.page(id) && this.open.has(id) && !this.open.get(id)!.reopened) throw new BrowserPanelRefused("browser_control_ended");
  }

  /** The browser of that one has ended, and this server may be about to: it `ends`, and has its place until that is known. */
  loses(control: Control, ends: () => void): void {
    const id = control.panelId, page = this.open.get(id) === control && !this.wakes.has(id) ? this.written(control) : undefined;
    ends();
    if (!page) return;
    this.lost.set(id, page);
    this.hasPlace(page);
    this.writes();
    setTimeout(() => { if (this.lost.get(id) === page) this.closes(id); }, GOES_TOO_MS).unref();
  }

  writes(now = false): void {
    if (this.stopped) return;
    for (const [id, waking] of this.wakes) {
      const control = this.open.get(id);
      if (control) waking.page = this.written(control) ?? waking.page;
    }
    this.file?.save(() => [
      ...[...this.all.values(), ...this.lost.values(), ...[...this.wakes.values()].map(({ page }) => page)].filter(({ id }) => !this.open.has(id)),
      ...[...this.open.values()].flatMap((control) => this.written(control) ?? []),
    ], now);
  }

  /** What becomes of the pages as this server stops says nothing of them. */
  stop(): void {
    this.writes(true);
    this.file?.stop();
    this.stopped = true;
  }

  private written(control: Control): KeptPage | undefined {
    const { panelId: id, agent: { tab_id, pane_id, terminal_id }, kind, conversation, opened, driven, listed, chosen, fresh, own, page, holder, personUntil } = control;
    const there = controlUrl(page?.tabs()[0]?.url()), url = control.address = there ?? control.address ?? opened, isTaken = personUntil === Infinity;
    // that a person has such a page is to be known all the same
    const file = control.file = there === null && (control.file === true || SAVES.has(page?.note()?.kind));
    // not that of the roster by now: it may be another herdr's, in which a person has the page still
    const lifetime = control.lifetime ??= this.local()?.snapshot?.herdr_lifetime;
    if (fresh || own !== undefined || !terminal_id || url === null || (file && !isTaken)) return undefined;
    return {
      id, url, ...file && { file }, agent: { tab_id, pane_id, terminal_id }, ...lifetime !== undefined && { lifetime }, ...kind !== undefined && { kind }, conversation, taken: isTaken,
      // in steps, so that not every key they press is written down
      ...holder === "person" && personUntil !== Infinity && { until: Math.ceil(personUntil / PERSON_HOLD_MS) * PERSON_HOLD_MS }, opened: opened !== null && !driven, listed, chosen,
    };
  }

  private local(): Machine | undefined { return this.machines().find(({ id }) => id === LOCAL_MACHINE); }

  /** The pane beside which it was, as the roster has it by now: it may have another ID. */
  private paneWas({ agent, lifetime }: KeptPage, now = this.local()?.snapshot): HerdrPane | undefined {
    return sameHerdr(lifetime, now?.herdr_lifetime) ? now?.panes.find((pane) => sameAgent(agent, agentIn(pane))) : undefined;
  }

  private panelLeft({ id, listed }: Pick<KeptPage, "id" | "listed">): boolean {
    if (listed) try { this.panels.get(id); } catch { return true; }
    return false;
  }

  /** Whether it has one of the places that a PC has for pages: that of its panel, or its own. */
  private hasPlace(page: KeptPage): boolean { return page.listed && !this.panelLeft(page) ? true : this.panels.keeps(page.id); }

  private sleeps(page: KeptPage): void {
    this.all.set(page.id, page);
    // an agent may wait for the end of that
    const left = (page.until ?? 0) - this.now();
    if (!page.taken && left > 0) setTimeout(() => { if (!this.stopped && this.all.has(page.id)) this.tells(page.id); }, left + 50).unref();
  }

  /** They are gone with their terminal, and with their panel unless a person had them. */
  forgets(): void {
    const local = this.local(), known = local?.state === "connected" && local.snapshot !== null, gone: string[] = [];
    // one that a person has stays as its panel goes, also where it is open or on its way, and with it its place
    for (const control of this.open.values()) if (taken(control) && this.panelLeft({ id: control.panelId, listed: control.listed })) this.panels.keeps(control.panelId);
    for (const page of [...this.all.values()]) {
      if ((!known || this.paneWas(page)) && (page.taken || !this.panelLeft(page))) {
        this.hasPlace(page);
        continue;
      }
      this.all.delete(page.id);
      this.panels.release(page.id);
      gone.push(page.id);
    }
    if (gone.length > 0) this.writes();
    for (const id of gone) this.tells(id);
  }

  /** Who is to hear of it beside its pane, where somebody looks. */
  private sees(page: KeptPage): ((error: unknown) => void) | undefined {
    const pane = this.paneWas(page);
    return pane && this.looksAt().get(pane.pane_id);
  }

  private wakesSeen(): void {
    if (this.stopped) return;
    for (const page of [...this.all.values()]) {
      if (!this.sees(page)) this.tried.delete(page.id);
      // who looks is told of it there
      else if (!this.tried.has(page.id)) this.wake(page).done.catch(() => undefined);
    }
  }

  private wake(page: KeptPage): Waking {
    const { id } = page, opens = this.opens(page).then(() => undefined, (error: unknown) => error), waking: Waking = { page, done: opens.then((error) => { this.woke(id, waking, error); }) };
    this.wakes.set(id, waking);
    return waking;
  }

  /** It is there, or somebody has closed it, or else it sleeps on as it has become meanwhile, and may be opened the next time. */
  private woke(id: string, waking: Waking, error: unknown): void {
    const isIts = this.wakes.get(id) === waking;
    if (isIts) this.wakes.delete(id);
    if (!isIts || this.stopped || this.open.has(id)) {
      if (error !== undefined) throw error;
      return;
    }
    const why = error ?? new BrowserPanelRefused("browser_control_unavailable"), { page } = waking, fails = this.sees(page);
    this.sleeps(page);
    this.hasPlace(page);
    if (fails) this.tried.add(id);
    this.forgets();
    this.writes();
    fails?.(why);
    throw why;
  }
}

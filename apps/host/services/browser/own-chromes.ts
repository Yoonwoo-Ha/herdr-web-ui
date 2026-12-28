/**
 * The Chromes of the person's own that are connected (own-chrome.ts), and whom they let into one.
 *
 * Only a person connects one, ends that, and says who may work there. An agent asks by trying to (browser.control with `own`): the
 * question stands beside its pane in the list (next/server/list.ts) until they have answered it. Their yes is for that agent in that
 * pane, for as long as it is in that conversation. They take it back whenever they like, and whatever that agent has open there closes
 * with it, but for a page that they have themselves just then. It is written down nowhere, and ends with this server: one that they take
 * back while a disk is full would hold again after the next start, and to be asked once more is a press.
 *
 * That a Chrome is connected is kept in `own-chromes.json`, for this user alone to read: the key of the extension is in it. That goes
 * nowhere else but to the computer it is of.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import * as z from "zod/mini";
import { type ChromeComputers, OWN_CHROME, type OwnChrome, type PageEnded, type Question } from "../../../../next/protocol/v1.ts";
import { BROWSER_CONTROL_END_REASONS } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { privateStateRefusal, writePrivateState } from "../../platform/private-state.ts";
import { readStateDocument } from "../../platform/state-document.ts";
import { BrowserPanelRefused } from "./browser-panels.ts";
import { aside, inTime } from "./chrome-cdp.ts";
import type { OpenPage } from "./controlled-page.ts";
import { type InPane, inPane } from "./in-pane.ts";
import { type ChromeOptions, KeptChrome, NoChrome, PersonsChrome, WAITS } from "./own-chrome.ts";

export const OWN_CHROMES_FILE = "own-chromes.json";

/**
 * An agent that asks, by its terminal, as it was seen there `at` last, with its conversation by both names (in-pane.ts). `run`: of the
 * runtime, which gives its ids out anew with the next.
 */
interface Who { terminal: string; kind: string | undefined; conversation: string | null; named: string | null; run: string | undefined; at: number }
/** One that was let in, `since` then. One whose conversation is not known is asked for each time, and its yes is over as soon as any is known there. */
interface Yes extends Who { since: number }
const isRun = (a: string | undefined, b: string | undefined): boolean => a === undefined || b === undefined || a === b;
const isAgent = (a: Who, b: Who): boolean => a.terminal === b.terminal && a.kind === b.kind && isRun(a.run, b.run);
/** Whether the yes to one is for the other, too: that is known to be the same, or no more is known of either. */
const isSame = (a: Who, b: Who): boolean => isAgent(a, b) && a.conversation === b.conversation && (a.conversation !== null || a.named === b.named);
/** One who may be the other: an agent that has just begun may ask before its conversation is known, and again once it is. */
const isStill = (a: Who, b: Who): boolean => isAgent(a, b) && (a.conversation !== null && b.conversation !== null ? a.conversation === b.conversation : a.named === null || b.named === null || a.named === b.named);
const isUnknown = ({ conversation, named }: Who): boolean => conversation === null && named === null;
const Kept = z.object({ chromes: z.array(KeptChrome) });

interface One { readonly chrome: PersonsChrome; yes: Yes[] }
/** They are asked whether that agent may work there. */
interface Asking extends Who {
  readonly chrome: string;
  readonly question: Question;
  readonly answer: ReturnType<typeof Promise.withResolvers<"yes" | "no" | "gone">>;
  /** They have answered, and the agent has not heard it yet. After a "no" it is told that at once for a while, as it may ask again by itself, unless they say something to it. */
  said?: "yes" | "no";
  /** it goes then */
  ends?: ReturnType<typeof setTimeout>;
}

export type EndReason = typeof BROWSER_CONTROL_END_REASONS[keyof typeof BROWSER_CONTROL_END_REASONS];
export interface OwnChromesOptions extends Omit<ChromeOptions, "changed" | "ended" | "awaited"> {
  readonly stateDir: string;
  readonly machines: () => readonly Machine[];
  /** those that this PC reaches by its own ssh */
  readonly computers: () => Promise<ChromeComputers["computers"]>;
  /** The pages there are over, of the agent in that terminal or of anybody. */
  readonly over: (chrome: string, why: EndReason, terminal?: string) => void;
}

export class OwnChromes {
  private readonly all = new Map<string, One>();
  /** by terminal */
  private readonly asking = new Map<string, Asking>();
  /** none where another account could write there */
  private readonly path: string | undefined;
  private saved = "";
  private saving = false;
  /** those that are being left */
  private readonly going = new Set<Promise<void>>();
  private readonly waits: typeof WAITS;
  private looks: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(private readonly options: OwnChromesOptions) {
    this.waits = { ...WAITS, ...options.waits };
    const path = join(options.stateDir, OWN_CHROMES_FILE);
    try {
      const refusal = privateStateRefusal(path);
      if (refusal !== null) throw new Error(refusal);
      this.path = path;
      const read = readStateDocument(path);
      if (read.kind === "missing") {
        // no file before there is something to keep
        this.saved = "[]";
        return;
      }
      for (const kept of Kept.parse(read.kind === "json" ? read.value : null).chromes) this.adds(kept);
    } catch (error) { console.warn(`${OWN_CHROMES_FILE} is left out, and a Chrome that was connected has to be so anew: ${error instanceof Error ? error.message : String(error)}`); }
  }

  private adds(given: ConstructorParameters<typeof PersonsChrome>[0]): One {
    const one: One = { yes: [], chrome: new PersonsChrome(given, { ...this.options, changed: () => { this.saves(); }, ended: (before = Infinity) => { one.yes = one.yes.filter(({ since }) => since > before); }, awaited: () => one.yes.length > 0 }) };
    this.all.set(given.id, one);
    return one;
  }
  /** Soon: much of it changes at once. */
  private saves(): void {
    if (this.saving) return;
    this.saving = true;
    queueMicrotask(() => {
      this.saving = false;
      try { this.writes(); } catch (error) { console.warn(`${OWN_CHROMES_FILE} could not be written: ${error instanceof Error ? error.message : String(error)}`); }
    });
  }
  private writes(): void {
    const chromes = [...this.all.values()].flatMap(({ chrome }) => chrome.kept() ?? []), now = JSON.stringify(chromes);
    if (this.path === undefined || now === this.saved) return;
    writePrivateState(this.path, { chromes });
    this.saved = now;
  }

  private roster(): SessionSnapshot | undefined {
    const local = this.options.machines().find(({ id }) => id === LOCAL_MACHINE);
    return local?.state === "connected" ? local.snapshot ?? undefined : undefined;
  }
  /** The pane that has that terminal by now. */
  private paneOf(terminal: string): string | undefined { return this.roster()?.panes.find(({ terminal_id }) => terminal_id === terminal)?.pane_id; }

  shown(): OwnChrome[] {
    return [...this.all.values()].map(({ chrome: { id, name, is, why, called }, yes }) => ({ id, name, is, ...why && { why }, ...called !== undefined && { profile: called }, panes: yes.flatMap(({ terminal }) => this.paneOf(terminal) ?? []) }));
  }
  /** What whoever shows or drives a page of it is to know. */
  of(id: string): { readonly name: string; readonly mac: boolean; readonly away: boolean } | undefined {
    const chrome = this.all.get(id)?.chrome;
    return chrome && { name: chrome.name, mac: chrome.onMac, away: chrome.is !== "ready" };
  }

  /** Why a page there has ended by itself, as that is told. `strayed`: it had come where none may be. */
  whyEnded(id: string, strayed = false): PageEnded | undefined {
    const chrome = this.all.get(id)?.chrome;
    return chrome && { chrome: chrome.name, why: strayed ? "near" : chrome.is !== "away" ? "there" : chrome.why === "closed" ? "closed" : "away" };
  }

  computers(): Promise<ChromeComputers["computers"]> { return this.options.computers(); }
  /** Connects the one of a computer, and says how it is called from now on; null where there is no such computer, or whoever asks has no `access` any more. What is waited for there `shown` tells. */
  async begins(at: string, access?: AbortSignal): Promise<string | null> {
    const found = (await this.options.computers()).find((one) => one.at === at);
    if (!found || access?.aborted || this.stopped) return null;
    const { chrome } = [...this.all.values()].find(({ chrome }) => chrome.at === at) ?? this.adds({ id: crypto.randomUUID(), at, name: found.name });
    this.again(chrome.id);
    return chrome.id;
  }
  /** Goes on with one that was given up, or looks whether one is reached by now. */
  again(id: string): boolean {
    const chrome = this.all.get(id)?.chrome;
    if (!this.stopped) aside(() => chrome?.connected ? chrome.looks() : chrome?.connects());
    return chrome !== undefined;
  }
  /**
   * Ends one, with all that Ovis has open there, its key and each yes. It throws where the key cannot be taken out of the file, as the
   * next start would find it there: no agent works there any more then, but it is connected still, until they press that again.
   */
  leaves(id: string): boolean {
    const one = this.all.get(id);
    if (!one) return false;
    one.yes = [];
    this.all.delete(id);
    for (const asking of [...this.asking.values()]) if (asking.chrome === id) this.drops(asking);
    this.options.over(id, BROWSER_CONTROL_END_REASONS.ownDisconnected);
    try { this.writes(); } catch (error) {
      // a disk that is full takes nothing new, but a file goes
      try { rmSync(this.path!, { force: true }); } catch {
        this.all.set(id, one);
        throw error;
      }
      this.saved = "[]";
    }
    const going = one.chrome.forgets().catch(() => undefined).finally(() => { this.going.delete(going); });
    this.going.add(going);
    return true;
  }
  /** Takes back that the agent in that pane may work there. */
  forbids(id: string, pane: string): boolean {
    const one = this.all.get(id), terminals = one?.yes.filter(({ terminal }) => this.paneOf(terminal) === pane).map(({ terminal }) => terminal) ?? [];
    for (const terminal of terminals) this.takes(one!, terminal, BROWSER_CONTROL_END_REASONS.ownTaken);
    return terminals.length > 0;
  }
  private takes(one: One, terminal: string, why: EndReason): void {
    one.yes = one.yes.filter((yes) => yes.terminal !== terminal);
    const asking = this.asking.get(terminal);
    if (asking?.said === "yes" && asking.chrome === one.chrome.id) this.drops(asking);
    this.options.over(one.chrome.id, why, terminal);
    one.chrome.rests();
  }

  /** The Chrome that an agent may work in, once its person has said so. It fails with what the agent is to know. `gone`: that one waits no longer. */
  async lets({ agent: { pane_id: pane, terminal_id: terminal }, kind, conversation, named }: InPane, url: string, gone?: AbortSignal): Promise<string> {
    const one = [...this.all.values()].find(({ chrome }) => chrome.connected);
    if (!one) throw new BrowserPanelRefused("browser_own_none");
    if (terminal === undefined) throw new BrowserPanelRefused("browser_control_unavailable");
    const { id, name } = one.chrome, who: Who = { terminal, conversation, named, at: Date.now(), kind, run: this.roster()?.herdr_lifetime };
    if (!this.options.sites({ resolve: async () => [], networks: () => [] }).named(url)) throw new BrowserPanelRefused("browser_own_address");
    let asking = this.asking.get(terminal);
    if (conversation !== null && one.yes.some((other) => isSame(other, who))) {
      if (asking) this.drops(asking);
      return id;
    }
    if (asking && asking.chrome === id && (asking.said === "yes" ? isSame : isStill)(asking, who)) Object.assign(asking, { at: who.at, conversation: conversation ?? asking.conversation, named: named ?? asking.named });
    else {
      if (asking) this.drops(asking);
      const yes = { id: "yes", label: "Yes", detail: null }, no = { id: "no", label: "No", detail: null };
      const question: Question = { kind: "question", id: `${OWN_CHROME} ${crypto.randomUUID()}`, pane, asked: Date.now(), text: "", about: url, topic: name, tool: OWN_CHROME, options: [yes, no], many: false, write: false };
      asking = { ...who, chrome: id, question, answer: Promise.withResolvers() };
      this.asking.set(terminal, asking);
    }
    if (!asking.said) this.stands(asking, this.waits.stands);
    const said = await inTime(asking.answer.promise, this.waits.answer).catch(() => undefined);
    if (said === "no") throw new BrowserPanelRefused("browser_own_refused");
    if (said === "gone" && !this.all.has(id)) throw new BrowserPanelRefused("browser_own_none");
    // what they have said may be for another one than the one that asks here, and is for its next call where it has given this one up
    if (said !== "yes" || !isSame(asking, who) || gone?.aborted) throw new BrowserPanelRefused("browser_own_asked");
    this.drops(asking);
    return id;
  }
  private stands(asking: Asking, ms: number): void {
    clearTimeout(asking.ends);
    asking.ends = setTimeout(() => { this.drops(asking); }, ms);
    asking.ends.unref();
  }
  private drops(asking: Asking): void {
    clearTimeout(asking.ends);
    if (this.asking.get(asking.terminal) === asking) this.asking.delete(asking.terminal);
    asking.answer.resolve("gone");
  }

  /** A person has said something in that pane, or typed there: a "no" to its agent holds no longer. */
  typed(pane: string): void {
    for (const asking of [...this.asking.values()]) if (asking.said === "no" && this.paneOf(asking.terminal) === pane) this.drops(asking);
  }

  /** What they are asked for the agent in that pane. */
  asked(pane: string): Question | undefined {
    if (this.asking.size === 0) return undefined;
    const asking = [...this.asking.values()].find(({ terminal, said }) => said === undefined && this.paneOf(terminal) === pane);
    return asking && { ...asking.question, pane };
  }
  /** A person has answered that, and it was asked still. */
  answers(question: string, yes: boolean): boolean {
    const asking = [...this.asking.values()].find((one) => one.question.id === question && one.said === undefined), one = asking && this.all.get(asking.chrome);
    if (!asking || !one) return false;
    const { terminal, kind, conversation, named, run, at } = asking;
    if (yes) one.yes = [...one.yes.filter((other) => other.terminal !== terminal), { terminal, conversation, named, kind, run, at, since: Date.now() }];
    // an earlier conversation there had a yes: this ends that one, too
    else if (one.yes.some((other) => other.terminal === terminal)) this.takes(one, terminal, BROWSER_CONTROL_END_REASONS.ownTaken);
    asking.said = yes ? "yes" : "no";
    this.stands(asking, yes ? this.waits.stands : this.waits.no);
    asking.answer.resolve(asking.said);
    return true;
  }

  /** The roster is another one: a yes ends with its pane, and as another agent, or another conversation, is in that. Who is not known for the moment ends nothing. */
  observe(): void {
    const roster = this.roster();
    clearTimeout(this.looks);
    if (!roster) return;
    let next = Infinity;
    /** `mayBe`: whoever is known there now may be that one */
    const isOver = ({ terminal, kind, conversation, named, run, at }: Who, mayBe = false): boolean => {
      // an agent's pane is read anew as it asks, and this roster may be of before that
      const waits = at + this.waits.lags - Date.now();
      if (waits > 0) {
        next = Math.min(next, waits);
        return false;
      }
      const pane = roster.panes.find(({ terminal_id }) => terminal_id === terminal), now = pane && inPane(pane);
      return !now || !isRun(run, roster.herdr_lifetime) || (now.kind !== undefined && now.kind !== kind) || (!mayBe && now.named !== null && now.named !== named && now.named !== conversation);
    };
    // where that was not known the same one may hear of the end, and is to ask anew
    for (const one of this.all.values()) for (const yes of one.yes) if (isOver(yes)) this.takes(one, yes.terminal, BROWSER_CONTROL_END_REASONS[isUnknown(yes) ? "ownClosed" : "ownTaken"]);
    for (const asking of [...this.asking.values()]) if (isOver(asking, asking.said !== "yes" && isUnknown(asking))) this.drops(asking);
    if (next !== Infinity) this.looks = setTimeout(() => { this.observe(); }, next).unref();
  }

  /** Opens a page in that one, for the agent in that `terminal`, or for its person themselves. */
  openPage(id: string, terminal?: string): OpenPage {
    return async (events, options) => {
      const one = this.all.get(id);
      if (!one?.chrome.connected) throw new BrowserPanelRefused("browser_own_none");
      const { chrome } = one, opens = (tries: number): ReturnType<OpenPage> => chrome.openPage(events, options).catch((error: unknown) => {
        // its window was closed there while nobody could hear of it, and each yes of before is over with that
        const wasClosed = chrome.is === "ready" && error instanceof NoChrome && error.why === "closed";
        if (wasClosed && tries > 0 && (terminal === undefined || one.yes.some((yes) => yes.terminal === terminal))) return opens(tries - 1);
        console.warn(`Could not open a page in the person's own Chrome: ${error instanceof Error ? error.message : String(error)}`);
        throw new BrowserPanelRefused(wasClosed ? "browser_own_asked" : chrome.connected ? "browser_own_away" : "browser_own_none");
      });
      return opens(1);
    };
  }

  /** This server stops: nothing of it stays open there. */
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.looks);
    for (const asking of [...this.asking.values()]) this.drops(asking);
    await Promise.all([...this.going, ...[...this.all.values()].map(({ chrome }) => chrome.lets())]);
  }
}

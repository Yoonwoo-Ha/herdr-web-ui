/**
 * The Chromes of the person's own that are connected (own-chrome.ts), and whom they let into one.
 *
 * Only a person connects one, ends that, and says who may work there. An agent asks by trying to (browser.control with `own`): the
 * question stands beside its pane in the list (packages/api/list.ts) until they have answered it. Once they have said "always" of one,
 * nobody asks them for that any more (`always`): each agent that comes has a yes at once. Any other yes is for that agent in that
 * pane, for as long as it is in that conversation: before each thing that it does or hears there it is looked at whether it still is
 * (`stays`). Where nobody can tell its conversation, it is for one turn. They take it back whenever they like, and whatever that agent
 * has open there closes with it, but for a page that they have themselves just then. It is written down nowhere, and ends with this
 * server: one that they take back while a disk is full would hold again after the next start, and to be asked once more is a press.
 *
 * This PC goes to one by its own ssh, and by Microsoft's extension there (own-chrome.ts), or Ovis's own extension comes here from it by
 * itself, wherever it is (own-bridge.ts). That one is connected is kept in `own-chromes.json`, for this user alone to read: the key of
 * Microsoft's extension is in it, which goes nowhere else but to the computer it is of.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import * as z from "zod/mini";
import { type ChromeComputers, type ChromeOffer, OWN_ANSWERS, OWN_CHROME, type OwnAnswer, type OwnChrome, type PageEnded, type Question } from "../../../../packages/wire/v1.ts";
import { type Barred, NO_TAB } from "../../../../packages/browser/gate.ts";
import { hasOngoingWork, isAgentBusy, paneStatus } from "../../../../packages/protocol/agent-status.ts";
import { BROWSER_CONTROL_END_REASONS } from "../../../../packages/protocol/browser-panel.ts";
import { LOCAL_MACHINE, type Machine } from "../../../../packages/protocol/machines.ts";
import { isOwnBrowser, type OpenTab, OWN_BROWSERS, type OwnBrowserId } from "../../../../packages/protocol/browser-control.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { privateStateRefusal, writePrivateState } from "../../platform/private-state.ts";
import { readStateDocument } from "../../platform/state-document.ts";
import { BrowserPanelRefused } from "./browser-panels.ts";
import { aside, inTime } from "./chrome-cdp.ts";
import type { OpenPage } from "./controlled-page.ts";
import { type InPane, inPane } from "./in-pane.ts";
import { Bridge, BridgedChrome, type BridgeOptions, type Comer, KeptBridged, OFFER_MS, type Talk } from "./own-bridge.ts";
import { type ChromeOptions, KeptChrome, NoChrome, PersonsChrome, WAITS } from "./own-chrome.ts";

export const OWN_CHROMES_FILE = "own-chromes.json";
/** Those that are paused, by their ids. In a file of its own: an Ovis of before writes the other one anew without what it does not know, and one that they have paused would be open to agents after the next update. */
export const PAUSED_FILE = "own-chromes-paused.json";
/** Those for which no agent has to ask, likewise. */
export const ALWAYS_FILE = "own-chromes-always.json";

/**
 * An agent that asks, by its terminal, as it was seen there `at` last, with its conversation by both names (in-pane.ts). `run`: of the
 * runtime, which gives its ids out anew with the next.
 */
interface Who { terminal: string; kind: string | undefined; conversation: string | null; named: string | null; run: string | undefined; at: number }
/**
 * One that was let in, `since` then, as they were asked `about` that page. The yes to one whose conversation is not known is over as soon
 * as any is known there. `turn`: nobody could tell who asked, so this holds for that turn of it alone, as the next one may be another's.
 * It is `on` where that agent is seen at work. Where it was at `rest` as they said yes, or nobody hears of its turns (`unheard`), it is
 * for that page alone.
 */
interface Yes extends Who { since: number; about: string | null; turn?: "on" | "rest" | "unheard" | undefined }
const isRun = (a: string | undefined, b: string | undefined): boolean => a === undefined || b === undefined || a === b;
const isAgent = (a: Who, b: Who): boolean => a.terminal === b.terminal && a.kind === b.kind && isRun(a.run, b.run);
/** Whether the yes to one is for the other, too: that is known to be the same, or no more is known of either. */
const isSame = (a: Who, b: Who): boolean => isAgent(a, b) && a.conversation === b.conversation && (a.conversation !== null || a.named === b.named);
/** One who may be the other: an agent that has just begun may ask before its conversation is known, and again once it is. */
const isStill = (a: Who, b: Who): boolean => isAgent(a, b) && (a.conversation !== null && b.conversation !== null ? a.conversation === b.conversation : a.named === null || b.named === null || a.named === b.named);
const isUnknown = ({ conversation, named }: Who): boolean => conversation === null && named === null;
/** Whether it is known by `now` that another one is there: by what this server has found itself, where it has, as the roster may name the one before still. `mayBe`: whoever is known there now may be that one. */
const isOther = ({ kind, conversation, named, run }: Who, now: Omit<Who, "at">, mayBe = false): boolean => !isRun(run, now.run) || (now.kind !== undefined && now.kind !== kind)
  || (!mayBe && (now.conversation === null ? now.named !== null && now.named !== named && now.named !== conversation : now.conversation !== (conversation ?? named)));
/** What it is called where that is not Chrome, which nobody has to be told: an Ovis of before takes all of them for that. */
const nameOf = ({ browser }: { readonly browser: OwnBrowserId }): { browser?: string } => browser === "chrome" ? {} : { browser: OWN_BROWSERS[browser] };
const idOf = (): string => `${OWN_CHROME} ${crypto.randomUUID()}`;
const Kept = z.object({ chromes: z.array(KeptChrome), bridged: z._default(z.array(KeptBridged), []), left: z._default(z.array(z.string()), []) });
const Paused = z.object({ paused: z.array(z.string()) }), Always = z.object({ always: z.array(z.string()) });
/** So many of these are kept: one of them may never come again. */
const MOST_LEFT = 10;

interface One { readonly chrome: PersonsChrome | BridgedChrome; yes: Yes[] }
/** They are asked whether that agent may work there. */
interface Asking extends Who {
  readonly chrome: string;
  readonly question: Omit<Question, "pane">;
  readonly answer: ReturnType<typeof Promise.withResolvers<"yes" | "no" | "gone">>;
  /** They have said no: it is told that at once for a while, as it may ask again by itself, unless they say something to it. */
  said?: "no";
  /** it goes then */
  ends?: ReturnType<typeof setTimeout>;
}

export type EndReason = typeof BROWSER_CONTROL_END_REASONS[keyof typeof BROWSER_CONTROL_END_REASONS];
export interface OwnChromesOptions extends Omit<ChromeOptions, "changed" | "ended" | "awaited"> {
  readonly stateDir: string;
  readonly machines: () => readonly Machine[];
  /** this PC, and those that it reaches by its own ssh */
  readonly extensionOnly?: boolean;
  readonly computers: () => Promise<ChromeComputers["computers"]>;
  /** as whom this PC is known to an extension that comes here */
  readonly bridge?: Pick<BridgeOptions, "identity" | "name" | "relay">;
  /** The pages there are over, of the agent in that terminal or of anybody. */
  readonly over: (chrome: string, why: EndReason, terminal?: string) => void;
  /** What agents have under way there stops, and their pages stay. */
  readonly halts?: ((chrome: string) => void) | undefined;
}

export class OwnChromes {
  private readonly all = new Map<string, One>();
  /** by terminal */
  private readonly asking = new Map<string, Asking>();
  /** none where another account could write there */
  private readonly path: string | undefined;
  /** the keys of those that were disconnected here and have not heard of it yet, each with that one time */
  private left = new Map<string, object>();
  /** no agent may use these for now */
  private readonly paused = new Set<string>();
  /** the file has them as they are now */
  private pausedSaved = true;
  /** any agent may use these, and nobody is asked */
  private readonly always = new Set<string>();
  private alwaysSaved = true;
  private readonly bridge: Bridge | undefined;
  private saved = "";
  private saving = false;
  /** those that are being left */
  private readonly going = new Set<Promise<void>>();
  private readonly waits: typeof WAITS;
  private looks: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(private readonly options: OwnChromesOptions) {
    this.waits = { ...WAITS, ...options.waits };
    this.bridge = options.bridge && new Bridge({
      ...options.bridge,
      tells: (key) => this.tells(key),
      knows: (key) => [...this.all.values()].map(({ chrome }) => chrome).find((chrome): chrome is BridgedChrome => chrome instanceof BridgedChrome && chrome.key === key),
      adds: (kept) => {
        for (const [id, { chrome }] of [...this.all]) if (chrome instanceof BridgedChrome && chrome.key === kept.extension) this.leaves(id);
        const chrome = this.bridges(kept);
        this.left.delete(kept.extension);
        this.saves();
        return chrome;
      },
    });
    const path = join(options.stateDir, OWN_CHROMES_FILE);
    try {
      const refusal = privateStateRefusal(path);
      if (refusal !== null) throw new Error(refusal);
      this.path = path;
      const read = readStateDocument(path);
      if (read.kind === "missing") {
        // no file before there is something to keep
        this.saved = this.kept().now;
        return;
      }
      const { chromes, bridged, left } = Kept.parse(read.kind === "json" ? read.value : null);
      for (const kept of chromes) this.adds(kept);
      for (const kept of bridged) this.bridges(kept);
      this.left = new Map(left.map((key) => [key, {}]));
    } catch (error) { console.warn(`${OWN_CHROMES_FILE} is left out, and a Chrome that was connected has to be so anew: ${error instanceof Error ? error.message : String(error)}`); }
    try {
      const refusal = privateStateRefusal(join(options.stateDir, PAUSED_FILE));
      if (refusal !== null) throw new Error(refusal);
      const read = readStateDocument(join(options.stateDir, PAUSED_FILE));
      if (read.kind !== "missing") for (const id of Paused.parse(read.kind === "json" ? read.value : null).paused) if (this.all.has(id)) this.paused.add(id);
    } catch (error) {
      // which they were nobody can tell any more
      for (const id of this.all.keys()) this.paused.add(id);
      console.warn(`${PAUSED_FILE} cannot be read, and each Chrome that is connected is paused: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const refusal = privateStateRefusal(join(options.stateDir, ALWAYS_FILE));
      if (refusal !== null) throw new Error(refusal);
      const read = readStateDocument(join(options.stateDir, ALWAYS_FILE));
      if (read.kind !== "missing") for (const id of Always.parse(read.kind === "json" ? read.value : null).always) if (this.all.has(id)) this.always.add(id);
    } catch (error) {
      // what it says holds again once it can be read, until it is written anew
      this.alwaysSaved = false;
      console.warn(`${ALWAYS_FILE} is left out, and agents have to ask for each Chrome: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** What one of them tells of itself, whichever way there is to it. */
  private hears(id: string): Pick<ChromeOptions, "changed" | "ended" | "awaited"> {
    return {
      changed: () => { this.saves(); }, awaited: () => (this.all.get(id)?.yes.length ?? 0) > 0,
      ended: (before = Infinity) => {
        const one = this.all.get(id);
        if (one) one.yes = one.yes.filter(({ since }) => since > before);
      },
    };
  }
  private adds(given: ConstructorParameters<typeof PersonsChrome>[0]): One {
    const one: One = { yes: [], chrome: new PersonsChrome(given, { ...this.options, ...this.hears(given.id) }) };
    this.all.set(given.id, one);
    return one;
  }
  private bridges(kept: KeptBridged): BridgedChrome {
    const { id } = kept, chrome = new BridgedChrome(kept, { waits: this.options.waits, ...this.hears(id), leaves: () => { try { this.leaves(id); } catch (error) { console.warn(`That Chrome is connected still: ${error instanceof Error ? error.message : String(error)}`); } } });
    this.all.set(id, { yes: [], chrome });
    return chrome;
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
  private kept(): { readonly all: z.infer<typeof Kept>; readonly now: string } {
    const kept = [...this.all.values()].map(({ chrome }) => chrome instanceof BridgedChrome ? { bridged: chrome.kept() } : { chrome: chrome.kept() });
    const all = { chromes: kept.flatMap(({ chrome }) => chrome ?? []), bridged: kept.flatMap(({ bridged }) => bridged ?? []), left: [...this.left.keys()] };
    return { all, now: JSON.stringify(all) };
  }
  private writes(): void {
    const { all, now } = this.kept();
    if (this.path === undefined || now === this.saved) return;
    writePrivateState(this.path, all);
    this.saved = now;
  }

  private roster(): SessionSnapshot | undefined {
    const local = this.options.machines().find(({ id }) => id === LOCAL_MACHINE);
    return local?.state === "connected" ? local.snapshot ?? undefined : undefined;
  }
  /** The pane that has that terminal by now. */
  private paneIn(terminal: string): HerdrPane | undefined { return this.roster()?.panes.find(({ terminal_id }) => terminal_id === terminal); }
  private paneOf(terminal: string): string | undefined { return this.paneIn(terminal)?.pane_id; }
  private who({ agent: { terminal_id: terminal }, kind, conversation, named }: InPane): Who {
    if (terminal === undefined) throw new BrowserPanelRefused("browser_control_unavailable");
    return { terminal, kind, conversation, named, at: Date.now(), run: this.roster()?.herdr_lifetime };
  }

  /** Those that can be reached at all. One that comes by itself is kept, and is nothing here, while none may come. */
  private *usable(): Generator<One> { for (const one of this.all.values()) if (one.chrome instanceof BridgedChrome ? this.bridge : !this.options.extensionOnly) yield one; }
  shown(): OwnChrome[] {
    return [...this.usable()].map(({ chrome, chrome: { id, name, is, why, called }, yes }) => ({ id, name, ...nameOf(chrome), is, ...why && { why }, ...called !== undefined && { profile: called }, ...chrome instanceof BridgedChrome && { comes: true }, panes: yes.flatMap(({ terminal }) => this.paneOf(terminal) ?? []), paused: this.paused.has(id), always: this.always.has(id) }));
  }
  /** What whoever shows or drives a page of it is to know. */
  of(id: string): { readonly name: string; readonly browser?: string; readonly mac: boolean; readonly away: boolean; readonly paused?: true } | undefined {
    const chrome = this.all.get(id)?.chrome;
    return chrome && { name: chrome.name, ...nameOf(chrome), mac: chrome.onMac, away: chrome.is !== "ready", ...this.paused.has(id) && { paused: true } };
  }

  /** Why a page there has ended by itself: as its agent hears it, and as whoever looks is told. */
  whyEnded(id: string, barred?: Barred): [reason: EndReason, there?: PageEnded] {
    const chrome = this.all.get(id)?.chrome, reason = BROWSER_CONTROL_END_REASONS[barred === "near" ? "ownStrayed" : barred === "warned" ? "ownWarned" : "ownClosed"];
    return chrome ? [reason, { chrome: chrome.name, ...nameOf(chrome), why: barred ?? (chrome.is !== "away" ? "there" : chrome.why === "closed" ? "closed" : "away") }] : [reason];
  }

  computers(): Promise<ChromeComputers["computers"]> { return this.options.computers(); }
  /** Those that can be connected, by their names. */
  get browsers(): NonNullable<ChromeComputers["browsers"]> { return this.options.extensionOnly ? [] : Object.entries(OWN_BROWSERS).map(([id, name]) => ({ id, name })); }
  /** Connects that `browser` of a computer, and says how it is called from now on; null where there is no such computer, or whoever asks has no `access` any more. What is waited for there `shown` tells. */
  async begins(at: string, access?: AbortSignal, given = "chrome"): Promise<string | null> {
    const browser = isOwnBrowser(given) ? given : "chrome";
    const found = (await this.options.computers()).find((one) => one.at === at);
    if (!found || access?.aborted || this.stopped) return null;
    const { chrome } = [...this.all.values()].find(({ chrome }) => chrome.at === at && chrome.browser === browser) ?? this.adds({ id: crypto.randomUUID(), at, name: found.name, browser });
    this.again(chrome.id);
    return chrome.id;
  }
  /** A Chrome may come here by itself, once this PC is offered to it. */
  get extension(): boolean { return this.bridge !== undefined; }
  async offers(): Promise<ChromeOffer> {
    if (!this.bridge) throw new Error("no Chrome comes here by itself");
    const { id: chrome, ...offer } = await this.bridge.offers();
    return { chrome, ...offer, ms: OFFER_MS };
  }
  /** Somebody has come from that address to where Ovis's own extension does: what is to have their socket, if anybody may come now. */
  comes(from: string): Comer | undefined { return this.bridge?.comes(this.awaits(), from); }
  /** Somebody has come over the relay, and has an open channel with this PC. */
  talks(...[channel, isIn]: [Parameters<Bridge["talks"]>[0], () => void]): Talk | undefined { return this.bridge?.talks(channel, this.awaits(), undefined, isIn); }
  private awaits(): boolean { return this.left.size > 0 || [...this.all.values()].some(({ chrome }) => chrome instanceof BridgedChrome); }
  /** That offer is over, if nobody has come by it. */
  withdraws(id: string): boolean { return this.bridge?.withdraws(id) ?? false; }

  /** Goes on with one that was given up, or looks whether one is reached by now. */
  again(id: string): boolean {
    const chrome = this.all.get(id)?.chrome;
    if (this.options.extensionOnly && !(chrome instanceof BridgedChrome)) return false;
    if (!this.stopped) aside(() => chrome?.connected ? chrome.looks() : chrome?.connects());
    return chrome !== undefined;
  }
  /**
   * Ends one, with all that Ovis has open there, its key and each yes. It throws where the key cannot be taken out of the file, as the
   * next start would find it there: no agent works there any more then, but it is connected still, until they press that again.
   */
  leaves(id: string): boolean {
    const one = this.all.get(id), { left } = this;
    if (!one) return false;
    const { chrome } = one;
    one.yes = [];
    this.all.delete(id);
    if (chrome instanceof BridgedChrome) this.left = new Map([...left, [chrome.key, {}] as const].slice(-MOST_LEFT));
    for (const asking of [...this.asking.values()]) if (asking.chrome === id) this.drops(asking);
    this.options.over(id, BROWSER_CONTROL_END_REASONS.ownDisconnected);
    if (this.always.has(id)) try { this.asksAgain(id); } catch (error) { console.warn(`${ALWAYS_FILE} could not be written: ${error instanceof Error ? error.message : String(error)}`); }
    try { this.writes(); } catch (error) {
      // a disk that is full takes nothing new, but a file goes
      try { rmSync(this.path!, { force: true }); } catch {
        this.all.set(id, one);
        this.left = left;
        throw error;
      }
      this.saved = "";
    }
    // one that is no more is left out as they are read, too
    if (this.paused.delete(id)) try { this.writesPaused(); } catch (error) { console.warn(`${PAUSED_FILE} could not be written: ${error instanceof Error ? error.message : String(error)}`); }
    const hasHeard = chrome instanceof BridgedChrome ? this.tells(chrome.key) : undefined, going = Promise.resolve(chrome.forgets()).then((heard) => { if (heard === true) hasHeard?.(); }).catch(() => undefined).finally(() => { this.going.delete(going); });
    this.going.add(going);
    return true;
  }
  /** That one is told that it is connected no more. What this answers is called once it has heard that, and does not come again: by then it may have been connected and left once more. */
  private tells(key: string): () => void {
    const which = this.left.get(key);
    return () => {
      if (!which || this.left.get(key) !== which) return;
      this.left.delete(key);
      this.saves();
    };
  }
  /**
   * No agent does or hears anything there from now on, until they turn it on again. It stays connected, with its pages and each yes, and
   * its person uses it as before. Nobody is asked for an agent meanwhile. It throws where that cannot be written: it holds until this
   * server ends then, and the same once more writes it.
   */
  pauses(id: string, on: boolean): boolean {
    if (!this.all.has(id)) return false;
    if (this.paused.has(id) === on && this.pausedSaved) return true;
    if (on) {
      this.paused.add(id);
      for (const asking of [...this.asking.values()]) if (asking.chrome === id) this.drops(asking);
      this.options.halts?.(id);
    } else this.paused.delete(id);
    this.writesPaused();
    return true;
  }
  private writesPaused(): void {
    if (this.path === undefined) return;
    this.pausedSaved = false;
    writePrivateState(join(this.options.stateDir, PAUSED_FILE), { paused: [...this.paused] } satisfies z.infer<typeof Paused>);
    this.pausedSaved = true;
  }

  /**
   * Any agent may use that one from now on, and nobody is asked. Or they are asked again: whoever has a yes by then keeps it. It throws
   * where that cannot be written, as `pauses` does.
   */
  opens(id: string, on: boolean): boolean {
    const one = this.all.get(id);
    if (!one) return false;
    if (this.always.has(id) === on && this.alwaysSaved) return true;
    if (on) {
      this.always.add(id);
      for (const asking of [...this.asking.values()]) if (asking.chrome === id && asking.said === undefined) this.says(one, asking, "yes");
      this.writesAlways();
    } else this.asksAgain(id);
    return true;
  }
  /** What is taken back does not hold again as Ovis starts anew: where it cannot be written they are asked for each of their browsers then. */
  private asksAgain(id: string): void {
    this.always.delete(id);
    try { this.writesAlways(); } catch { rmSync(join(this.options.stateDir, ALWAYS_FILE), { force: true }); }
  }
  private writesAlways(): void {
    if (this.path === undefined) return;
    this.alwaysSaved = false;
    writePrivateState(join(this.options.stateDir, ALWAYS_FILE), { always: [...this.always] } satisfies z.infer<typeof Always>);
    this.alwaysSaved = true;
  }

  /** Takes back that the agent in that pane may work there. */
  forbids(id: string, pane: string): boolean {
    const one = this.all.get(id), terminals = one?.yes.filter(({ terminal }) => this.paneOf(terminal) === pane).map(({ terminal }) => terminal) ?? [];
    for (const terminal of terminals) this.takes(one!, terminal, BROWSER_CONTROL_END_REASONS.ownTaken);
    return terminals.length > 0;
  }
  private takes(one: One, terminal: string, why: EndReason): void {
    one.yes = one.yes.filter((yes) => yes.terminal !== terminal);
    this.closes(one, terminal, why);
  }
  private closes(one: One, terminal: string, why: EndReason): void {
    this.options.over(one.chrome.id, why, terminal);
    one.chrome.rests();
  }

  /** The browser that an agent may work in, once its person has said so. It fails with what the agent is to know. `gone`: that one waits no longer. `browser`: the one that it is to be; without it the one that it goes on in (`before`), or the first that is not paused. */
  async lets(pane: InPane, url: string | null, gone?: AbortSignal, browser?: OwnBrowserId, before?: string): Promise<string> {
    const all = [...this.usable()].filter(({ chrome }) => chrome.connected && (browser === undefined || chrome.browser === browser)), one = all.find(({ chrome }) => chrome.id === before) ?? all.find(({ chrome }) => !this.paused.has(chrome.id)) ?? all[0];
    if (!one) throw new BrowserPanelRefused("browser_own_none");
    if (this.paused.has(one.chrome.id)) throw new BrowserPanelRefused("browser_own_paused");
    const who = this.who(pane), asking = this.asking.get(who.terminal), yes = one.yes.find((its) => isAgent(its, who));
    if (url !== null && !this.options.sites.named(url)) throw new BrowserPanelRefused("browser_own_address");
    // one that nobody can tell opens another page by the yes to its turn
    if (!yes || (who.conversation === null ? !yes.turn || (yes.turn !== "on" && yes.about !== url) || isOther(yes, who) : !isSame(yes, who))) await this.asks(one, who, url, gone);
    // what they are asked for another conversation stands: this one may be heard of late
    else if (asking && (asking.conversation ?? who.conversation) === who.conversation) this.drops(asking);
    return one.chrome.id;
  }
  /**
   * Whether the agent in that `terminal` is the one still that they have let in, before each thing that it does in a page there or hears of
   * one, as it `looks` who is in its pane now. Its yes is over, and the page, where that is another conversation by now, whatever the list
   * says of it. Where nobody can tell, it goes on for the turn that they said it in. After that they are asked anew `about` the page, which
   * stays as it is, or, where that is not given, nobody is, and it is not let.
   */
  async stays(id: string, terminal: string, looks: () => Promise<InPane>, gone?: AbortSignal, about?: string): Promise<boolean> {
    const its = (): Yes | undefined => this.all.get(id)?.yes.find((other) => other.terminal === terminal);
    for (const end = Date.now() + this.waits.tells; ;) {
      const had = its(), was = this.asking.get(terminal), now = await looks().then((pane) => this.who(pane)).catch(() => undefined), one = this.all.get(id), yes = its(), asking = this.asking.get(terminal);
      if (!one || gone?.aborted) return false;
      // another one asks them by now, or has their yes: who was found may be the one before
      if (yes && (yes !== had || asking !== was)) continue;
      // its pane may have moved, and have another one in it
      const known = now?.terminal === terminal ? now : undefined;
      if (!yes || (known && isOther(yes, known))) {
        this.takes(one, terminal, BROWSER_CONTROL_END_REASONS[!yes || isUnknown(yes) ? "ownClosed" : "ownTaken"]);
        return false;
      }
      if (known?.conversation || yes.turn) {
        // one that nobody can tell may be asked for about another page meanwhile
        if (asking && known?.conversation) this.drops(asking);
        return true;
      }
      if (yes.conversation !== null && Date.now() <= end) await Bun.sleep(100);
      else if (about === undefined) return false;
      // and looked once more after their yes: another one may have come there as they were asked
      else await this.asks(one, { ...yes, conversation: null, named: known?.named ?? null, at: Date.now() }, about, gone);
    }
  }
  /** Whether that agent is in a turn, where that is known. */
  private works(terminal: string): boolean | undefined {
    const pane = this.paneIn(terminal), is = pane && paneStatus(pane);
    return is === undefined || is === "unknown" ? undefined : hasOngoingWork(is);
  }

  /** Asks them whether that one may work there, and goes on with their yes alone. Where they have said always it has that at once. */
  private async asks(one: One, who: Who, url: string | null, gone?: AbortSignal): Promise<void> {
    const { terminal, conversation, named } = who, { id, name } = one.chrome;
    if (this.paused.has(id)) throw new BrowserPanelRefused("browser_own_paused");
    let asking = this.asking.get(terminal);
    if (this.always.has(id)) {
      if (asking) this.drops(asking);
      return this.admits(one, who, url);
    }
    if (asking && asking.chrome === id && isStill(asking, who)) {
      // a yes is for all of a conversation once that is known: one to what they were asked before, which is on its way still, is none
      const question = asking.conversation === null && conversation !== null ? { ...asking.question, id: idOf() } : asking.question;
      Object.assign(asking, { at: who.at, conversation: conversation ?? asking.conversation, named: named ?? asking.named, question });
    } else {
      if (asking) this.drops(asking);
      const words: Record<OwnAnswer, string> = { yes: "Yes", always: "Yes, always", no: "No" }, options = OWN_ANSWERS.map((id) => ({ id, label: words[id], detail: null }));
      const question: Asking["question"] = { kind: "question", id: idOf(), asked: Date.now(), text: "", about: url, topic: name, ...nameOf(one.chrome), tool: OWN_CHROME, options, many: false, write: false };
      asking = { ...who, chrome: id, question, answer: Promise.withResolvers() };
      this.asking.set(terminal, asking);
    }
    if (!asking.said) this.stands(asking, this.waits.stands);
    const said = await inTime(asking.answer.promise, this.waits.answer).catch(() => undefined);
    if (said === "no") throw new BrowserPanelRefused("browser_own_refused");
    if (said === "gone" && !this.all.has(id)) throw new BrowserPanelRefused("browser_own_none");
    if (this.paused.has(id)) throw new BrowserPanelRefused("browser_own_paused");
    // what they have said may be for another one than the one that asks here, and is for its next call where it has given this one up
    if (said !== "yes" || !isSame(asking, who) || gone?.aborted) throw new BrowserPanelRefused("browser_own_asked");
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

  /** A person has said something in that pane, or typed there: a "no" to its agent holds no longer. Nor does a yes to one that nobody can tell, unless it is in the middle of its turn: another conversation may begin with that. */
  typed(pane: string): void {
    const at = this.roster()?.panes.find(({ pane_id }) => pane_id === pane), busy = at && isAgentBusy(paneStatus(at));
    for (const asking of [...this.asking.values()]) if (asking.said === "no" && asking.terminal === at?.terminal_id) this.drops(asking);
    for (const { yes } of this.all.values()) for (const its of yes) if (its.terminal === at?.terminal_id && !(its.turn === "on" && busy)) its.turn = undefined;
  }

  /** What they are asked for the agent in that pane. */
  asked(pane: string): Question | undefined {
    if (this.asking.size === 0) return undefined;
    const asking = [...this.asking.values()].find(({ terminal, said }) => said === undefined && this.paneOf(terminal) === pane);
    return asking && { ...asking.question, pane, ...asking.conversation === null && { anew: true } };
  }
  /** A person has answered that, and it was asked still. `always`: no agent asks for this one any more. */
  answers(question: string, said: OwnAnswer): boolean {
    const asking = [...this.asking.values()].find((one) => one.question.id === question && one.said === undefined), one = asking && this.all.get(asking.chrome);
    if (!asking || !one) return false;
    this.says(one, asking, said === "no" ? "no" : "yes");
    // where that cannot be written it holds until this server ends, and they are asked once more after that
    if (said === "always") try { this.opens(one.chrome.id, true); } catch (error) { console.warn(`${ALWAYS_FILE} could not be written: ${error instanceof Error ? error.message : String(error)}`); }
    return true;
  }
  /** That is their answer to the one that asks. */
  private says(one: One, asking: Asking, said: "yes" | "no"): void {
    const { terminal, question: { about } } = asking;
    if (said === "yes") this.admits(one, asking, about);
    // what any other had there by an earlier yes ends with this, whatever they say
    else if (one.yes.some((yes) => yes.terminal === terminal)) this.takes(one, terminal, BROWSER_CONTROL_END_REASONS.ownTaken);
    asking.answer.resolve(said);
    if (said === "yes") return this.drops(asking);
    asking.said = "no";
    this.stands(asking, this.waits.no);
  }
  /** That one may work there from now on, as it was asked about that page. What any other had there by an earlier yes ends with this. */
  private admits(one: One, who: Who, about: string | null): void {
    const { terminal, kind, conversation, named, run, at } = who, had = one.yes.find((other) => other.terminal === terminal);
    // one that nobody can tell just now may be the one that has a yes already, and is once it is known again
    const still = had && (conversation === null ? isStill : isSame)(had, who) ? had : undefined;
    const works = this.works(terminal), turn = conversation !== null ? undefined : works ? "on" : works === false ? "rest" : "unheard";
    one.yes = [...one.yes.filter((other) => other !== had), { terminal, conversation, named, kind, run, ...still, at, since: Date.now(), about, turn } satisfies Yes];
    if (had && !still) this.closes(one, terminal, BROWSER_CONTROL_END_REASONS[isUnknown(had) ? "ownClosed" : "ownTaken"]);
  }

  /** The roster is another one, or an agent's status in it: a yes ends with its pane, and as another agent, or another conversation, is in that. Who is not known for the moment ends nothing. */
  observe(): void {
    clearTimeout(this.looks);
    if (this.asking.size === 0 && [...this.all.values()].every(({ yes }) => yes.length === 0)) return;
    const roster = this.roster();
    // one that begins only later is the next one, and there may have been one more where nobody hears of them for a while
    for (const { yes } of this.all.values()) for (const its of yes) {
      const { turn, terminal, since } = its, works = this.works(terminal);
      if (turn === undefined) continue;
      if (works) its.turn = turn === "on" || Date.now() - since < this.waits.tells ? "on" : undefined;
      else if (!roster || turn !== (works === false ? "rest" : "unheard")) its.turn = undefined;
    }
    if (!roster) return;
    let next = Infinity;
    const isOver = (who: Who, mayBe = false): boolean => {
      // an agent's pane is read anew as it asks, and this roster may be of before that
      const waits = who.at + this.waits.lags - Date.now(), { terminal } = who;
      if (waits > 0) {
        next = Math.min(next, waits);
        return false;
      }
      const pane = roster.panes.find(({ terminal_id }) => terminal_id === terminal);
      // by its name alone: this server's own may differ from that
      return !pane || isOther(who, { ...inPane(pane), terminal, conversation: null, run: roster.herdr_lifetime }, mayBe);
    };
    // where that was not known the same one may hear of the end, and is to ask anew
    for (const one of this.all.values()) for (const yes of one.yes) if (isOver(yes)) this.takes(one, yes.terminal, BROWSER_CONTROL_END_REASONS[isUnknown(yes) ? "ownClosed" : "ownTaken"]);
    for (const asking of [...this.asking.values()]) if (isOver(asking, isUnknown(asking))) this.drops(asking);
    if (next !== Infinity) this.looks = setTimeout(() => { this.observe(); }, next).unref();
  }

  /** Which tabs its person has open there themselves. */
  async tabs(id: string): Promise<OpenTab[]> {
    const chrome = this.all.get(id)?.chrome;
    if (!(chrome instanceof BridgedChrome)) throw new BrowserPanelRefused(chrome ? "browser_own_tabs" : "browser_own_none");
    // an extension from before opens a window for whatever it is asked, or says that it knows no such thing
    const open = await chrome.tabs().catch((error: unknown) => { throw new BrowserPanelRefused(error instanceof NoChrome || chrome.is !== "ready" ? "browser_own_away" : "browser_own_tabs"); });
    if (this.paused.has(id)) throw new BrowserPanelRefused("browser_own_paused");
    return open;
  }

  /** Opens a page in that one, for the agent in that `terminal`, or for its person themselves. */
  openPage(id: string, terminal?: string): OpenPage {
    return async (events, options) => {
      const one = this.all.get(id);
      if (!one?.chrome.connected) throw new BrowserPanelRefused("browser_own_none");
      const { chrome } = one, opens = async (tries: number): ReturnType<OpenPage> => {
        // looked at before each try: they may have paused it since
        if (terminal !== undefined && this.paused.has(id)) throw new BrowserPanelRefused("browser_own_paused");
        if (options?.of !== undefined && !(chrome instanceof BridgedChrome)) throw new BrowserPanelRefused("browser_own_tabs");
        return chrome.openPage(events, options).catch((error: unknown) => {
          if (options?.of !== undefined && error instanceof Error && error.message === NO_TAB) throw new BrowserPanelRefused("browser_own_tab_gone");
          // its window was closed there while nobody could hear of it, and each yes of before is over with that
          const wasClosed = chrome.is === "ready" && error instanceof NoChrome && error.why === "closed";
          if (wasClosed && tries > 0 && (terminal === undefined || one.yes.some((yes) => yes.terminal === terminal))) return opens(tries - 1);
          console.warn(`Could not open a page in the person's own Chrome: ${error instanceof Error ? error.message : String(error)}`);
          throw new BrowserPanelRefused(wasClosed ? "browser_own_asked" : chrome.connected ? "browser_own_away" : "browser_own_none");
        });
      };
      return opens(1);
    };
  }

  /** This server stops: nothing of it stays open there. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.bridge?.stops();
    clearTimeout(this.looks);
    for (const asking of [...this.asking.values()]) this.drops(asking);
    await Promise.all([...this.going, ...[...this.all.values()].map(({ chrome }) => chrome.lets())]);
  }
}

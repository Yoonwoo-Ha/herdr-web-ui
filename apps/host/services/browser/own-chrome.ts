/**
 * A Chrome of the person's own, on this PC or another computer of theirs (own-far.ts), from when they have it connected until they end that.
 *
 * What connecting it leaves is the key that Microsoft's extension has for whoever they said yes to (own-extension.ts). The connection
 * itself is there only while it is used: it is made as a page is wanted there, and goes with the last one. Where an agent may still
 * work there it goes a while later, as each new one has a window of Ovis's own come in front there.
 *
 * Where it is cut the pages stay as they are in that Chrome, and are taken up again as soon as it is reached. What ends them for good
 * is that Chrome's own end, or whoever sits there: "Cancel" in its bar, or the window closed.
 */
import * as z from "zod/mini";
import type { OwnChrome } from "../../../../packages/wire/v1.ts";
import { OWN_BROWSERS, type OwnBrowserId } from "../../../../packages/protocol/browser-control.ts";
import { Gate, type Standing } from "../../../../packages/browser/gate.ts";
import type { Place, Sites } from "../../../../packages/browser/sites.ts";
import { aside, type Cdp, inTime } from "./chrome-cdp.ts";
import { ROSTER_LAG_MS } from "./browser-panels.ts";
import type { OpenPage } from "./controlled-page.ts";
import { type OwnBrowser, ownBrowser } from "./own-browser.ts";
import { type Door, keyOf, LEAST, type Left, STORE, TOO_NEW } from "./own-extension.ts";
import { type Far, type FarOptions, type Found, NotReached } from "./own-far.ts";

export type Why = NonNullable<OwnChrome["why"]>;
/** It is not reached, or nothing can be done there. */
export class NoChrome extends Error {
  constructor(readonly why: Why, cause?: unknown) { super(`the person's own Chrome is not reached: ${why}${cause instanceof Error ? ` (${cause.message})` : ""}`); }
}
const whyOf = (error: unknown): Why => error instanceof NoChrome || error instanceof NotReached ? error.why : "other";
/** With these the key is good for nothing any more: they connect it anew. */
const KEYLESS: readonly Why[] = ["refused", "without"];
/** With these its pages are gone. */
const OVER: readonly Why[] = [...KEYLESS, "closed", "none", "old"];

/** What is kept of it, for as long as it is connected. */
export const KeptChrome = z.object({
  id: z.string(), at: z.string(), name: z.string(), key: z.string(), profile: z.string(), mac: z.boolean(),
  /** which browser it is: Chrome, where it is not said */
  browser: z.optional(z.enum(Object.keys(OWN_BROWSERS) as [OwnBrowserId, ...OwnBrowserId[]])),
  /** what that profile is called there, where it is not the only one */
  called: z.optional(z.string()),
  /** what of Ovis's stood there last (Standing), and the connection by which it did (Far.self) */
  group: z.optional(z.number()), keeper: z.optional(z.string()), made: z.array(z.string()), before: z.optional(z.string()),
});
export type KeptChrome = z.infer<typeof KeptChrome>;

export const WAITS = {
  /** it is looked at so often while somebody has to do something there, and for so long at most */
  looks: 2_000, person: 10 * 60_000,
  /** so long a Chrome has to open, and the extension to come with its key */
  opens: 20_000, comes: 30_000,
  /** so long the connection stays after the last page of it, for an agent that may work there */
  rests: 5 * 60_000,
  /** it is asked so often whether it is there, and is not where it has said nothing to two of them */
  asks: 5_000,
  /** so long after a cut it is tried again, the last of these again and again, and for so long in all */
  again: [1_000, 2_000, 5_000, 10_000, 15_000] as readonly number[], gives: 15 * 60_000,
  /** its pages have so long to close */
  closes: 3_000,
  /** An agent's call waits so long for the person's answer, and comes again for more. Their question stands so long for which nobody waits any more, and so long after a "no" the same agent is told that at once. */
  answer: 25_000, stands: 10 * 60_000, no: 60_000,
  /** so far may the kept roster be behind */
  lags: ROSTER_LAG_MS,
  /** so late may it be known who is in a pane, or that a turn has begun there: it is looked again until then */
  tells: 3_000,
};

export interface ChromeOptions {
  readonly far: (options: Pick<FarOptions, "host" | "socket" | "before" | "browser">) => Promise<Far>;
  readonly door: () => Door;
  readonly sites: (place: Place) => Sites;
  /** told as anything that is shown of it, or kept, is another */
  readonly changed: () => void;
  /** Told as nobody may use it any more without another yes: whoever sits there has ended what went on, or it has to be connected anew. `before`: but for whom they have let in since then. */
  readonly ended: (before?: number) => void;
  /** whether an agent may come back there for another page */
  readonly awaited: () => boolean;
  readonly waits?: Partial<typeof WAITS> | undefined;
}

/** The way there, and with `cdp` the extension at its end. */
interface Way { readonly door: Door; readonly far: Far; readonly found: Found; readonly closes: () => void }
interface Link extends Way { readonly cdp: Cdp; asks?: ReturnType<typeof setInterval>; silent?: boolean }

/** Below 0 where `a` is the older one. */
const order = (a: string, b: string): number => a.localeCompare(b, "en", { numeric: true });
/** From this one on a page of the extension opens behind what they look at. */
const OPENS_BEHIND = 158;
const gone = async ({ far }: Way): Promise<never> => { await far.ended; throw new NoChrome("silent"); };
const within = <T>(given: Promise<T>, ms: number, late: Why): Promise<T> => inTime(given, ms).catch((error: unknown) => { throw error instanceof NoChrome ? error : new NoChrome(late); });

export class PersonsChrome {
  readonly id: string;
  readonly at: string;
  readonly name: string;
  readonly browser: OwnBrowserId;
  is: OwnChrome["is"] = "reaching";
  why: Why | undefined;
  private key: string | undefined;
  private profile = "Default";
  private mac = false;
  /** Which of its profiles it is, as it is called there, where there are more. */
  called: string | undefined;
  private before: string | undefined;
  private readonly standing: Standing;
  private readonly waits: typeof WAITS;
  /** so often it was begun to connect it, or let go of */
  private turn = 0;
  /** the way that is being made now */
  private making: Pick<Way, "closes"> | undefined;
  /** the pages that are open there, and the way by which they are, if there is one */
  private own: OwnBrowser<Gate> | undefined;
  private link: Link | undefined;
  private joining: Promise<void> | undefined;
  private leaving: Promise<void> | undefined;
  /** since when nobody knows what became of the pages there */
  private lostAt = Date.now();
  private rest: ReturnType<typeof setTimeout> | undefined;
  /** has what waits for the next try begin with it now */
  private wakes: () => void = () => { /* nothing waits */ };

  constructor(given: { readonly id: string; readonly at: string; readonly name: string } & Partial<KeptChrome>, private readonly options: ChromeOptions) {
    const { id, at, name, browser = "chrome", key, profile = "Default", mac = false, called, before, group, keeper, made } = given;
    this.id = id;
    this.at = at;
    this.name = name;
    this.browser = browser;
    this.waits = { ...WAITS, ...options.waits };
    this.standing = { group, keeper, made: new Map(made?.map((one) => [one, true])), changed: options.changed };
    Object.assign(this, { key, profile, mac, called, before, is: key === undefined ? "reaching" : "ready" });
  }

  /** What is to be kept of it: nothing before it is connected. */
  kept(): KeptChrome | undefined {
    const { id, at, name, browser, key, profile, mac, called, before, standing: { group, keeper, made } } = this;
    return key === undefined ? undefined : { id, at, name, ...browser !== "chrome" && { browser }, key, profile, mac, ...called !== undefined && { called }, ...group !== undefined && { group }, ...keeper !== undefined && { keeper }, made: [...made.keys()], ...before !== undefined && { before } };
  }
  /** It is connected, whether or not it answers now. */
  get connected(): boolean { return this.key !== undefined; }
  /** It runs on a Mac. */
  get onMac(): boolean { return this.mac; }
  /** Pages that are open there wait until it is reached again. */
  private get waiting(): boolean { return this.is === "away" && this.own?.gate.has() === true; }

  private tells(is: OwnChrome["is"], why?: Why): void {
    if (is === this.is && why === this.why) return;
    Object.assign(this, { is, why });
    this.options.changed();
  }

  /** Connects it. By `is` they see what it waits for there. */
  async connects(): Promise<void> {
    const turn = this.turn += 1, goesOn = (): boolean => this.turn === turn;
    let version = "";
    this.tells("reaching");
    try {
      const way = await this.reaches(true), { door, far, found } = way, profile = found.last ?? "Default";
      try {
        if (!found.having.has(profile)) {
          this.tells("extension");
          await this.hands(far, profile, STORE);
        }
        version = (await this.until(far, ({ having }) => having.has(profile), this.waits.person, "late")).having.get(profile)!;
        if (order(version, LEAST) < 0) throw new NoChrome("old");
        this.tells("allow");
        await this.hands(far, profile, "--new-window", door.address(far.port));
        const key = await Promise.race([within(door.came, this.waits.person, "late").then((chrome) => this.asks(chrome, way)), gone(way)]);
        if (!goesOn()) return;
        Object.assign(this, { key, profile, mac: found.mac });
        this.calls(found);
        this.tells("ready");
      } finally { way.closes(); }
    } catch (error) {
      const why = whyOf(error);
      if (goesOn()) this.tells("stopped", (why === "late" || why === "refused") && order(version, TOO_NEW) >= 0 ? "newer" : why);
    }
  }
  private calls({ profiles }: Found): void {
    const called = profiles.size > 1 ? profiles.get(this.profile) : undefined;
    if (called === this.called) return;
    this.called = called;
    this.options.changed();
  }
  /** They have said yes there: what is left of that is the key. The tab that they did it in goes, but nothing that they picked there themselves. */
  private async asks(chrome: Cdp, { far }: Way): Promise<string> {
    const nobody = (): void => { /* nothing of it is kept, and there are no pages */ }, gate = new Gate(chrome, this.sites(), nobody, nobody, { made: new Map(), changed: nobody });
    const asks = async (): Promise<string> => {
      await gate.begins();
      const key = await keyOf(chrome);
      await gate.closes();
      return key;
    };
    return inTime(asks(), this.waits.comes).catch(() => this.silence(far, "refused"));
  }
  /** Nothing is heard of the extension. So it is with a computer that has fallen asleep, and with a Chrome that was closed: where it is neither, that is `why`. */
  private async silence(far: Far, why: Why): Promise<never> {
    const { open } = await within(far.looks(), this.waits.asks, "silent");
    throw new NoChrome(open ? why : "closed");
  }

  /** The way to a Chrome that is open, and opened now where it may be. */
  private async reaches(opens: boolean): Promise<Way> {
    this.making?.closes();
    const door = this.options.door();
    let far: Far | undefined, over = false;
    const mine = this.making = { closes: () => { over = true; door.close(); far?.close(); } };
    try {
      far = await this.options.far({ host: this.at, socket: door.socket, before: this.before, browser: this.browser });
      if (over) throw new NoChrome("other");
      this.before = far.self;
      this.options.changed();
      let found = await far.looks();
      if (!found.there) throw new NoChrome("none");
      if (!found.screen) throw new NoChrome("screen");
      if (!found.open && opens) {
        await far.opens();
        found = await this.until(far, ({ open }) => open, this.waits.opens, "closed");
      }
      if (!found.open) throw new NoChrome("closed");
      return { door, far, found, closes: mine.closes };
    } catch (error) {
      mine.closes();
      throw error;
    }
  }
  /** What it is like there, once that is so. */
  private async until(far: Far, is: (found: Found) => boolean, ms: number, late: Why): Promise<Found> {
    for (const end = Date.now() + ms; ;) {
      const found = await far.looks();
      if (is(found)) return found;
      if (Date.now() >= end) throw new NoChrome(late);
      await Bun.sleep(this.waits.looks);
    }
  }
  private hands(far: Far, profile: string, ...args: string[]): Promise<void> {
    return far.hands([`--profile-directory=${profile}`, ...args]).catch((error: unknown) => { throw error instanceof NotReached ? error : new NoChrome("closed"); });
  }
  /** Where an agent may go there, by what that computer says itself. */
  private sites(): Sites {
    return this.options.sites({
      resolve: async (host) => await this.link?.far.resolve(host) ?? [],
      networks: () => this.link?.far.networks() ?? [],
    });
  }

  /** It was not reached the last time, and may be by now. */
  async looks(): Promise<void> {
    if (this.is !== "away" || this.joining) return;
    if (this.link) return this.cut();
    if (this.waiting) return this.wakes();
    try {
      (await this.reaches(false)).closes();
      this.tells("ready");
    } catch (error) { if (!this.link && !this.joining) this.tells("away", whyOf(error)); }
  }

  /** Opens a page there. It fails with NoChrome where that is not reached. */
  readonly openPage: OpenPage = async (events, options) => {
    await this.leaving;
    if (!this.connected) throw new NoChrome(this.why ?? "other");
    if (this.waiting) throw new NoChrome("silent");
    if (this.link?.silent) this.lost();
    clearTimeout(this.rest);
    if (!this.link) await (this.joining ??= this.joins().finally(() => { this.joining = undefined; }));
    const { own } = this;
    if (!own) throw new NoChrome("other");
    try { return await own.openPage(events, options); } finally { this.rests(); }
  };

  private async joins(): Promise<void> {
    const { standing } = this, had = [...standing.made.values()].includes(true);
    let is = false;
    this.own = undefined;
    try {
      // what stands there still is of a connection before this one: its window is good for the next, and its pages go. Where one was open it is looked at twice, as in cut
      if (standing.made.size > 0 || standing.keeper !== undefined) is = await this.comes(true, true) || (had && await this.comes(true, true));
      if (!is) {
        standing.keeper = undefined;
        standing.made.clear();
        if (!had) await this.comes(false, true);
      }
      this.tells("ready");
    } catch (error) {
      const why = whyOf(error);
      this.fails(why);
      throw error instanceof NoChrome ? error : new NoChrome(why, error);
    }
    if (is || !had) return;
    // somebody has closed it there meanwhile
    this.options.ended(this.lostAt);
    throw new NoChrome("closed", new Error("its window is gone"));
  }
  /** Has the extension come with its key: into a window of Ovis's own, or to `resume` what stands there, and then says whether any of it does. */
  private async comes(resume: boolean, opens: boolean): Promise<boolean> {
    // what stands there has to go by it once it is forgotten here, too
    const { key = "", standing } = this, way = await this.reaches(opens), { door, far, found } = way, has = ({ having }: Found): boolean => having.has(this.profile);
    try {
      this.calls(found);
      // it is looked at twice, as they have to connect it anew after that
      const version = (has(found) ? found : await this.until(far, has, this.waits.looks, "without")).having.get(this.profile)!;
      if (order(version, LEAST) < 0) throw new NoChrome("old");
      if (!resume || standing.group === undefined) {
        standing.group = Math.floor(Math.random() * 2 ** 32);
        standing.changed();
      }
      await this.hands(far, this.profile, resume && found.version >= OPENS_BEHIND ? "--open-in-background" : "--new-window", door.address(far.port, { key, group: standing.group, resume }));
      // it says nothing where it has another key by now
      const cdp = await within(Promise.race([door.came, gone(way)]), this.waits.comes, "refused").catch((error: NoChrome) => { if (error.why === "refused") return this.silence(far, "refused"); throw error; });
      // the gate asks by it where a name leads
      const link: Link = this.link = { ...way, cdp };
      const { gate } = this.own ??= ownBrowser({ mac: this.mac, gate: (says) => new Gate(cdp, this.sites(), says, (byPerson) => { this.rests(byPerson); }, standing) });
      if (!await gate.begins(cdp, resume, () => door.out(far.port, key)).catch(() => this.silence(far, "other"))) {
        this.lost();
        return false;
      }
      this.keeps(link);
      return true;
    } catch (error) {
      this.link = undefined;
      way.closes();
      throw error;
    }
  }
  private fails(why: Why): void {
    if (KEYLESS.includes(why)) {
      this.key = undefined;
      this.options.ended();
    }
    this.tells(this.connected ? "away" : "stopped", why);
  }

  /** Looks after the connection for as long as it is there. */
  private keeps(link: Link): void {
    const { gate } = this.own!, ends = (left?: Left): void => { if (this.link === link) aside(() => this.cut(left)); };
    void link.door.left.then(ends);
    void link.far.ended.then(() => { ends(); });
    let unanswered = 0;
    const answers = (): void => {
      unanswered = 0;
      if (!link.silent || this.link !== link) return;
      link.silent = false;
      gate.quiet(false);
      this.tells("ready");
    };
    link.asks = setInterval(() => {
      unanswered += 1;
      if (unanswered === 1) aside(() => link.cdp.call("Browser.getVersion", {}, undefined, Infinity).then(answers, () => undefined));
      if (unanswered < 3 || link.silent) return;
      link.silent = true;
      gate.quiet(true);
      this.tells("away", "silent");
    }, this.waits.asks);
    link.asks.unref();
  }
  /** That connection is of no use any more. */
  private lost(): void {
    const { link } = this;
    this.link = undefined;
    if (!link) return;
    clearInterval(link.asks);
    link.closes();
  }

  /** The connection is gone, whoever has ended it. What stands there is taken up again, or closed, as soon as it is reached. */
  private async cut(left?: Left): Promise<void> {
    const own = this.own!, { gate } = own, { standing, waits } = this, since = this.lostAt = Date.now(), goesOn = (): boolean => this.own === own && (gate.has() || standing.made.size > 0);
    this.lost();
    gate.cut();
    // on the page that the extension has for that
    const byPerson = left?.reason === "User disconnected";
    let why: Why | undefined, stands = !byPerson;
    // why, the first try to come back tells
    if (stands && gate.has()) this.tells("away");
    for (let nth = 0, missed = 0; stands && goesOn(); nth += 1) {
      await inTime(new Promise<void>((wakes) => { this.wakes = wakes; }), waits.again[nth] ?? waits.again.at(-1)!).catch(() => undefined);
      if (!goesOn()) break;
      try {
        const is = await this.comes(true, false);
        // it was reached, whatever stands there still
        why = undefined;
        if (is) {
          this.tells("ready");
          // all of them may have been closed meanwhile
          return this.rests();
        }
        // the extension may not have heard yet that the one before is gone: once more, and then it is sure
        missed += 1;
        stands = missed < 2;
      } catch (error) {
        why = whyOf(error);
        stands = !OVER.includes(why);
        if (Date.now() - since > waits.gives) break;
        if (stands && gate.has()) this.tells("away", why);
      }
    }
    if (this.own !== own) return;
    if (!stands) {
      standing.keeper = undefined;
      standing.made.clear();
    }
    // whoever has a page there hears of its end, and asks why
    if (why) this.fails(why);
    else this.tells("ready");
    gate.gives();
    this.own = undefined;
    // with a key that is good for nothing any more that is told already
    if (!stands && this.connected) this.options.ended(since);
  }

  /** No page may be open there any more: then the connection goes too, in a while where an agent may want another one. `byPerson`: whoever sits there has ended it. */
  rests(byPerson = false): void {
    clearTimeout(this.rest);
    if (!this.link || this.own?.gate.has()) return;
    if (byPerson) this.options.ended();
    // without its window the next page would come into one of theirs
    const lets = (): void => { aside(() => this.lets()); };
    if (!this.options.awaited() || this.standing.keeper === undefined) lets();
    else this.rest = setTimeout(lets, this.waits.rests);
    this.rest?.unref();
  }

  /** Closes all of Ovis's there and lets go of it. It stays connected. */
  lets(): Promise<void> {
    clearTimeout(this.rest);
    const { own, link } = this;
    this.turn += 1;
    this.own = undefined;
    this.link = undefined;
    if (!link || !own) {
      this.making?.closes();
      own?.gate.gives();
      return this.leaving ?? Promise.resolve();
    }
    clearInterval(link.asks);
    return this.leaving = inTime(own.gate.closes(), this.waits.closes).catch(() => undefined).then(() => {
      link.closes();
      this.leaving = undefined;
    });
  }
  /** The person ends it: no key is left of it, and nothing of Ovis's there. Where that is not reached now, it is theirs to close. */
  async forgets(): Promise<void> {
    const { standing: { keeper, made } } = this;
    if (!this.link && this.connected && (keeper !== undefined || made.size > 0)) await this.comes(true, false).catch(() => undefined);
    const gone = this.lets();
    this.key = undefined;
    await gone;
  }
}

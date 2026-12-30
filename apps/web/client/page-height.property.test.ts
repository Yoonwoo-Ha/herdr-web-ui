import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { followWindow, type Keyboard } from "./page-height.ts";

/** Upright and sideways. */
type Both = readonly [number, number];
/** A phone or tablet, in points of its screen: its sides, and what the bars around the page and its keyboard take of the height. */
interface Kind {
  short: number; long: number; bars: Both; keys: Both;
  navigator: { platform: string; maxTouchPoints: number; userAgent: string; standalone?: boolean };
  /** the page itself gets lower over a keyboard, and not only what is seen of it */ lowers?: boolean;
  /** the app says how much its keyboard takes */ says?: boolean;
  /** Safari zooms a page, and the app of its home screen as that did when it was opened */ zooms?: boolean;
  /** what is told as it comes back from the background may be from before */ lags?: boolean;
  /** may have keys of its own, and tells of a lower window for a frame with each letter from them */ isPad?: boolean;
}
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Mobile/15E148 Safari/604.1", ANDROID = "Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/158.0.0.0 Mobile Safari/537.36";
const KINDS = {
  "Safari of an iPhone": { short: 402, long: 874, bars: [124, 52], keys: [336, 230], zooms: true, lags: true, navigator: { platform: "iPhone", maxTouchPoints: 5, userAgent: IPHONE } },
  "the app of an iPhone's home screen": { short: 402, long: 874, bars: [62, 0], keys: [396, 292], lowers: true, zooms: true, lags: true, navigator: { platform: "iPhone", maxTouchPoints: 5, userAgent: IPHONE, standalone: true } },
  "an iPad": { short: 820, long: 1180, bars: [24, 24], keys: [406, 498], zooms: true, lags: true, isPad: true, navigator: { platform: "MacIntel", maxTouchPoints: 5, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15" } },
  "the app of an Android phone": { short: 412, long: 914, bars: [0, 0], keys: [334, 210], lowers: true, says: true, navigator: { platform: "Linux armv81", maxTouchPoints: 5, userAgent: ANDROID } },
  "Chrome on an Android phone": { short: 412, long: 914, bars: [120, 80], keys: [300, 200], lowers: true, navigator: { platform: "Linux armv81", maxTouchPoints: 5, userAgent: ANDROID } },
} satisfies Record<string, Kind>;
const ZOOMS = [.5, .75, .85, 1, 1.15, 1.25, 1.5, 2, 2.5, 3], NONE = 0, FRAME = 16;

/** What somebody does with it. */
const STEPS = ["writes", "leaves the field", "puts the keyboard away", "takes another keyboard", "goes away and comes back", "turns it", "gives another app a half", "zooms the page", "looks closer", "types on keys of their own"] as const;
interface Step { does: (typeof STEPS)[number]; /** how long, or how much */ n: number; /** which of the ways there are */ way: number; /** and then nothing for so long */ ms: number }

/** Puts these in the place of the browser's own, until what it returns is called. */
function standIn(all: Record<string, unknown>): () => void {
  const before = Object.keys(all).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(all)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  return () => { for (const [name, was] of before) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); };
}

/** Such a phone in somebody's hands: what is so, what is told of it, and what the page makes of that. */
class Phone {
  readonly #view = Object.assign(new EventTarget(), { width: 0, height: 0, scale: 1, offsetTop: 0 });
  readonly #page = { clientWidth: 0, clientHeight: 0, style: { setProperty: (name: string, value: string): void => { if (name === "--height") this.#heights.push(Number.parseFloat(value)); else this.#foot = value; }, removeProperty: (): void => { this.#foot = undefined; } } };
  readonly #document = Object.assign(new EventTarget(), { hidden: false, documentElement: this.#page, activeElement: null as object | null });
  readonly #window = Object.assign(new EventTarget(), { visualViewport: this.#view, scrollTo() {} }) as EventTarget & { __ovisNativeIme?: number };
  readonly #kind: Kind;
  readonly #keyboard: Keyboard;
  readonly #restore: () => void;
  #heights: number[] = [];
  #foot: string | undefined;
  #side = 0; #isHalf = false; #zoom = 1; #near = 1; #takes = NONE; #grew = 0; #wasTurned = false;
  /** What is told of the keyboard is right. */
  #isTrue = true;
  /** How much the keyboard takes is known. */
  #isKnown = true;
  #now = 0;
  /** What was told since when, of which an iPad's page follows a lower one once it has lasted; and until when all of it may be from before. */
  #told: { at: number; free: number }[] = [];
  #lateUntil = 0;

  /** `earlier`: what a keyboard left of the app of an iPhone when that was open the last time. */
  constructor(kind: Kind, readonly hasKeys: boolean, zoom: number, earlier: number) {
    this.#kind = kind;
    if (kind.zooms) this.#zoom = zoom;
    const kept = new Map([["ovis:next-keyboard", JSON.stringify([[Math.round(kind.short / this.#zoom), earlier / this.#zoom]])]]), store = (all: Map<string, string>) => ({ getItem: (key: string) => all.get(key) ?? null, setItem: (key: string, value: string) => { all.set(key, value); } });
    this.#restore = standIn({
      window: this.#window, document: this.#document, navigator: kind.navigator, screen: { width: kind.short, height: kind.long }, localStorage: store(kept), sessionStorage: store(new Map()),
      requestAnimationFrame: (run: () => void) => setTimeout(run, FRAME), cancelAnimationFrame: (id: number) => { clearTimeout(id); },
    });
    this.#say(NONE);
    this.#hold();
    this.#told.push({ at: this.#now, free: this.#free / this.#zoom });
    this.#keyboard = followWindow();
    this.#check();
  }
  gone(): void { this.#restore(); }

  /** The window, which another app may have a half of: over or under it on an Android phone that is held upright, and else beside it. */
  get #wide(): number { const { short, long, isPad } = this.#kind; return (this.#side ? long : short) / (this.#isHalf && (isPad || this.#side) ? 2 : 1); }
  get #all(): number { const { short, long, bars, isPad } = this.#kind; return ((this.#side ? short : long) - bars[this.#side]!) / (this.#isHalf && !isPad && !this.#side ? 2 : 1); }
  get #free(): number { return this.#all - this.#takes; }
  get #keys(): number { return this.hasKeys ? 69 : Math.min(this.#kind.keys[this.#side]! + (this.#side ? 0 : this.#grew), this.#all - 110); }

  /** Puts down what the phone tells of itself, right or as a turned iPhone does. */
  #hold(wrong = 0): void {
    const { lowers } = this.#kind, wide = this.#wide;
    const [seen, page] = wrong === 1 ? [this.#all - 68, this.#all - 68] : wrong === 2 ? [-62, this.#all + 62] : [this.#free, lowers ? this.#free : this.#all];
    this.#isTrue = wrong === 0;
    Object.assign(this.#page, { clientWidth: Math.round(wide / this.#zoom), clientHeight: Math.round(page / this.#zoom) });
    Object.assign(this.#view, { width: wide / this.#zoom / this.#near, height: seen / this.#zoom / this.#near, scale: this.#zoom * this.#near });
  }
  #say(takes: number): void { if (this.#kind.says) { this.#window.__ovisNativeIme = takes; this.#window.dispatchEvent(new Event("ovis-native-ime")); } }
  /** `isLate`: the app's word comes behind the change alone. */
  #tell(wrong = 0, isLate = false): void {
    if (!isLate) this.#say(this.#takes);
    this.#hold(wrong);
    this.#lateUntil = 0;
    this.#told.push({ at: this.#now, free: this.#free / this.#zoom });
    this.#view.dispatchEvent(new Event("resize"));
    this.#say(this.#takes);
  }
  #passes(ms: number): void { jest.advanceTimersByTime(ms); this.#now += ms; }
  #turn(): void {
    this.#side = 1 - this.#side;
    this.#wasTurned = true;
    if (this.#takes) this.#takes = this.#keys;
    // where the page gets lower itself, nobody knows how high the window is so
    this.#isKnown = !this.#takes || !this.#kind.lowers;
  }

  does({ does, n, way, ms }: Step): void {
    const { zooms, says, lags, isPad, standalone } = { ...this.#kind, ...this.#kind.navigator }, known = this.#heights.length, writes = this.#document.activeElement !== null;
    const focus = (on: boolean): void => { this.#document.activeElement = on ? { matches: () => true, scrollIntoView() {} } : null; };
    switch (does) {
      case "writes":
        if (writes && this.#takes) break;
        focus(true);
        // the app of an iPhone that was turned is told anything of a keyboard. Another one's may come up slowly
        if (standalone && this.#wasTurned) { this.#takes = this.#keys; this.#tell(way % 3); break; }
        for (const part of way % 2 ? [.1, .2, .55, 1] : [1]) { this.#takes = this.#keys * part; this.#tell(0, way > 2); this.#check(); this.#passes(part < 1 ? FRAME : 0); }
        break;
      case "leaves the field": case "puts the keyboard away":
        if (does === "leaves the field") focus(false);
        // it goes a moment later, and the page may be moved meanwhile
        this.#passes(n);
        if (way % 2 && this.#isTrue && this.#isKnown) { this.#view.dispatchEvent(new Event("scroll")); this.#check(); }
        this.#takes = NONE;
        this.#tell(0, way > 2);
        break;
      case "takes another keyboard":
        if (!this.#takes || this.#side || !this.#isTrue) break;
        this.#grew = n - 60;
        this.#takes = this.#keys;
        this.#tell();
        break;
      case "goes away and comes back": {
        const shows = (hidden: boolean): void => { this.#document.hidden = hidden; this.#document.dispatchEvent(new Event("visibilitychange")); }, isPlain = this.#isTrue && (this.#takes === NONE || this.#takes > 120);
        // Safari's own Back brings a page back that was put away without a word
        const comesBack = lags && way > 3 ? (): void => { this.#window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true })); } : (shows(true), (): void => shows(false)), isTurned = way % 3 === 2;
        if (way % 2) focus(false);
        this.#passes(n);
        this.#takes = NONE;
        if (!lags) { if (isTurned) this.#turn(); if (isTurned || way > 2) { this.#tell(); comesBack(); } else { comesBack(); this.#tell(); } break; }
        comesBack();
        // until it tells of what is right. Nobody hears of that but where it was turned too
        this.#told = [{ at: this.#now, free: this.#free / this.#zoom }];
        this.#lateUntil = this.#now + (this.#document.activeElement || !isPlain ? 350 : 0);
        this.#check();
        this.#passes(n * 3);
        if (isTurned) { this.#turn(); this.#tell(); } else this.#hold();
        break;
      }
      case "turns it":
        // the app of an iPhone's home screen that is turned with its keyboard: ways.thumb.ts
        if (standalone && this.#takes) break;
        this.#turn();
        this.#tell(0, way > 2);
        break;
      case "gives another app a half":
        // no iPhone does. Of Chrome nobody can tell half of the screen from a keyboard while somebody writes
        if (this.#side || (lags && !isPad) || (!lags && !says && writes)) break;
        this.#isHalf = !this.#isHalf;
        if (!isPad) this.#takes = NONE;
        this.#tell(0, way > 2);
        break;
      case "zooms the page":
        if (!zooms || standalone) break;
        this.#zoom = ZOOMS[n % ZOOMS.length]!;
        this.#tell();
        break;
      case "looks closer":
        this.#passes(Math.max(40, this.#lateUntil - this.#now));
        this.#check();
        {
          const stood = this.#heights.at(-1)!, wasTrue = this.#isTrue;
          this.#near = this.#near === 1 ? 1.05 + n / 25 : 1;
          this.#tell();
          // and the page stays as it is
          if (this.#near !== 1 && wasTrue) expect(this.#heights.at(-1)!).toBe(stood);
        }
        break;
      case "types on keys of their own":
        if (!isPad || !this.hasKeys) break;
        this.#passes(Math.max(40, this.#lateUntil - this.#now));
        this.#check();
        for (let letters = 0; letters <= way; letters += 1) {
          this.#view.height -= (100 + n * 4) / this.#zoom / this.#near;
          this.#view.dispatchEvent(new Event("resize"));
          this.#passes(FRAME);
          this.#tell();
          this.#passes(n % 30);
        }
        for (const high of this.#heights.slice(known)) expect(Math.abs(high - this.#free / this.#zoom)).toBeLessThan(this.#near === 1 ? 1 : 3);
        break;
    }
    this.#check();
    this.#passes(ms);
    this.#check();
  }

  /** The page ends over the keyboard while there is one, and at the edge of the window while there is none. */
  #check(): void {
    if (this.#now < this.#lateUntil) return;
    const high = this.#heights.at(-1)!, free = this.#free / this.#zoom, isUp = this.#takes > (this.#kind.says ? 0 : 120), off = this.#near === 1 ? 1 : 3;
    const lately = this.#told.filter((_, i, all) => (all[i + 1]?.at ?? Infinity) > this.#now - 40).map(({ free }) => free);
    if (this.#kind.isPad && lately.length > 1) {
      expect(high).toBeLessThan(Math.max(...lately) + 3);
      expect(high).toBeGreaterThan(Math.min(...lately) - 3);
      return;
    }
    if (!this.#takes) this.#isKnown = true;
    if (this.#isTrue) expect(Math.abs(high - free)).toBeLessThan(off);
    else { expect(high).toBeLessThan(free + 1); expect(high * this.#zoom).toBeGreaterThan(100); }
    expect({ isUp: this.#keyboard.isUp, foot: this.#foot }).toEqual({ isUp, foot: isUp ? "0px" : undefined });
    if (this.#isTrue && this.#isKnown) expect(Math.abs(this.#keyboard.takes - (isUp ? this.#takes / this.#zoom : 0))).toBeLessThan(off + 1);
  }
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

const step = fc.record({ does: fc.oneof({ weight: 1, arbitrary: fc.constant("writes" as const) }, { weight: 4, arbitrary: fc.constantFrom(...STEPS) }), n: fc.integer({ min: 0, max: 99 }), way: fc.integer({ min: 0, max: 5 }), ms: fc.constantFrom(0, FRAME, 60, 400) }), then = (does: Step["does"], n = 0, way = 0, ms = 400): Step => ({ does, n, way, ms });

test("the page ends over the keyboard while there is one and at the edge of the window while there is none, and does not follow what lasts for one frame (#1957, #3583, #6625, #7086, #8342, #8351)", () => {
  fc.assert(fc.property(fc.constantFrom(...Object.keys(KINDS) as (keyof typeof KINDS)[]), fc.boolean(), fc.constantFrom(1, 1, ...ZOOMS), fc.integer({ min: 300, max: 500 }), fc.array(step, { minLength: 1, maxLength: 12 }), (kind, hasKeys, zoom, earlier, steps) => {
    jest.clearAllTimers();
    const phone = new Phone(KINDS[kind], hasKeys && kind === "an iPad", zoom, earlier);
    try { for (const one of steps) phone.does(one); } finally { phone.gone(); }
  }), { examples: [
    ["the app of an Android phone", false, 1, 416, [then("writes"), then("puts the keyboard away"), then("gives another app a half")]],
    ["the app of an iPhone's home screen", false, 1, 416, [then("writes"), then("goes away and comes back", 30)]],
    ["Safari of an iPhone", false, 1, 416, [then("writes"), then("goes away and comes back", 30, 4)]],
    ["Safari of an iPhone", false, 1.15, 416, [then("writes")]],
    ["Safari of an iPhone", false, 3, 416, [then("writes")]],
    ["an iPad", true, 1, 416, [then("types on keys of their own", 60)]],
    // the app of an iPhone that was turned is told of the bar over the keys alone, or of less than nothing (#8342, #8351)
    ["the app of an iPhone's home screen", false, 1, 416, [then("turns it"), then("turns it"), then("writes", 0, 1)]],
    ["the app of an iPhone's home screen", false, 1, 416, [then("writes"), then("leaves the field"), then("turns it"), then("turns it"), then("writes", 0, 2)]],
    // found on the way to this rule
    ["Safari of an iPhone", false, 1, 416, [then("writes"), then("goes away and comes back", 6), then("zooms the page", 0)]],
    ["an iPad", false, 1, 416, [then("gives another app a half"), then("writes"), then("zooms the page", 7), then("goes away and comes back", 0, 0, 0), then("gives another app a half")]],
    ["Chrome on an Android phone", false, 1, 416, [then("writes"), then("goes away and comes back", 0, 2)]],
    ["the app of an iPhone's home screen", false, 1, 416, [then("turns it"), then("turns it"), then("writes", 0, 1), then("goes away and comes back", 0, 1, 0), then("writes")]],
    ["the app of an iPhone's home screen", false, 2.5, 416, [then("looks closer"), then("writes"), then("takes another keyboard", 77), then("goes away and comes back", 0, 2)]],
  ] });
});

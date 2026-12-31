import { afterAll, afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import type { TerminalWord, ViewerWord } from "../wire/v1.ts";
import type { Runtime } from "./runtime.ts";
import { type Grid, type Reader, same, type Terminal } from "./terminal.ts";
import { AGAIN, Terminals, type Wired } from "./terminals.ts";
import { Turns } from "./turns.ts";

const folder = mkdtempSync(join(tmpdir(), "visits-")), file = join(folder, "sizes.json");
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });
beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });
const turns = async (count: number): Promise<void> => { for (let turn = 0; turn < count; turn++) await Promise.resolve(); };
/** What was begun is over but for what waits for a time. */
const settled = (): Promise<void> => turns(120);

/** A page on a device: the size it has room for, which no other one has; whether somebody was at it since it came; and whether its PC still has it for one that nobody is at. */
interface Page { name: string; grid: Grid; fit: "always" | "alone" | null; wish: number; at: boolean; behind: boolean; wired: Wired | null; lost: number }

type Does = "is lost" | "is back" | "leaves" | "is come to" | "is typed into" | "is turned" | "is to fit" | "is to yield" | "wants none";
/** What happens. `soon`: the next thing comes before anything was done about it. `own`: whether the PC itself has a window open on the terminal; `anew`: the same by the time that another server begins. */
type Step = { opens: number; fit: "always" | "alone"; here: boolean; soon: boolean } | { of: number; does: Does; here: boolean; soon: boolean } | { own: boolean } | { anew: boolean; soon?: boolean } | { waits: number };

/**
 * One terminal, and those who look at it. The PC may have a window of its own open on it, as herdr has, or a program that
 * shows it, as with herdr-core, where that takes the size as it comes, and whoever types has it. `given`: whose size it was given here last.
 */
class Visit {
  readonly pages: (Page | undefined)[] = [];
  /** The size of the PC's own window, while there is one. It is `seen` within two seconds that it is there. */
  own: Grid | null = null;
  seen = false;
  given: Grid | null = null;
  /** Why pages should not have been given the size, as they were. */
  readonly faults: string[] = [];
  now = 0;
  #count = 0;
  #had: Page | undefined;
  #taken: (() => void) | undefined;
  #readers = new Set<Reader>();
  #terminals!: Terminals;

  constructor(private readonly kind: Runtime["kind"]) {
    rmSync(file, { force: true });
    this.#begins();
  }
  #begins(): void {
    let wanted: Grid | null = null;
    const give = (grid: Grid | null, taken?: () => void): void => {
      // a server that has ended does nothing more, whatever it waited for
      if (this.#terminals !== own) return;
      [this.given, this.#taken] = [wanted = grid, taken];
      const before = this.#had, fault = this.fault(this.seen);
      // one that has it already may be told so again
      if (fault && this.holder !== before) this.faults.push(fault);
      this.#had = this.holder;
      this.#draw();
    };
    const terminal: Terminal = {
      look: (reader) => { this.#readers.add(reader); reader.screen(this.#size()); reader.shown(); return { read() {}, leave: () => void this.#readers.delete(reader) }; },
      type: async () => { if (this.kind === "herdr-core") give(wanted, this.#taken); }, size: give, leave: async () => { give(null); },
    };
    // herdr takes its time to say so, and meanwhile anything may happen
    const own = this.#terminals = new Terminals({ kind: this.kind, watched: async () => { const { own } = this; await turns(10); return own !== null; }, read: async () => ({ panes: [{ id: "p" }] }), open: async (_: string, grid: Grid | null) => { give(grid); return terminal; } } as unknown as Runtime, new Turns(), undefined, file);
  }
  end(): void { for (const page of this.pages) page?.wired?.close(1000); this.#terminals.stop(); }

  #size(): Grid { return this.given ?? this.own ?? { columns: 120, rows: 40 }; }
  #draw(): void { for (const reader of this.#readers) { reader.screen(this.#size()); reader.shown(); } }
  /** Who has the size. */
  get holder(): Page | undefined { return this.pages.find((page) => page && same(page.grid, this.given)); }
  /** Why the page should not have it that has it now: nobody is at that, and somebody is where it is wanted. */
  fault(own: boolean): string | undefined {
    const { holder } = this, other = this.pages.find((page) => page && page !== holder && page.at && page.fit && page.wired);
    return holder && !holder.at && (own || other) ? `${holder.name} has it, though ${own ? "the PC's own window is open" : `somebody is at ${other!.name}`}` : undefined;
  }

  #connect(page: Page, isHere: boolean): void {
    page.behind = !isHere;
    const wired = page.wired = this.#terminals.connect("p", new URLSearchParams({ viewer: page.name, columns: `${page.grid.columns}`, rows: `${page.grid.rows}`, wish: `${page.wish}`, ...page.fit && { fit: page.fit }, ...!isHere && { behind: "1" } }), true)!;
    wired.bind({ send() {}, close() {} });
  }
  #grid(): Grid { return { columns: 40 + ++this.#count, rows: 20 }; }

  /** The page of that device is opened, or loaded again. */
  opens(n: number, fit: "always" | "alone", isHere: boolean): void {
    this.pages[n]?.wired?.close();
    const grid = this.#grid(), page = this.pages[n] = { name: `${fit} page ${this.#count}`, grid, fit, wish: 0, at: isHere, behind: !isHere, wired: null, lost: 0 };
    this.#connect(page, isHere);
  }
  /** Answers whether somebody has come to it by that, or uses it: then it has the size from now on. */
  does({ of, does, here }: Extract<Step, { of: number }>): boolean {
    const page = this.pages[of], say = (word: ViewerWord): void => page?.wired?.message(JSON.stringify(word));
    if (!page) return false;
    const comes = page.behind;
    if (does === "is lost" && page.wired) { page.wired.close(); [page.wired, page.lost] = [null, this.now]; }
    // for a while it is known there as it was
    if (does === "is back" && !page.wired) { page.at = here || page.at && this.now - page.lost < 15_000; this.#connect(page, here); return here && comes; }
    if (does === "leaves" && page.wired) { page.wired.close(1000); this.pages[of] = undefined; }
    // the page says so once it has the focus, or somebody presses there
    if (does === "is come to" && page.wired && comes) { say({ type: "front" }); page.behind = false; return page.at = true; }
    if (does === "is typed into" && page.wired) { page.wired.message(new TextEncoder().encode("x")); page.behind = false; return page.at = true; }
    if (does === "is turned" && page.wired) say({ type: "size", ...page.grid = this.#grid() });
    // a setting that was changed on another device is followed here too. While there is no connection it is told with the next one
    if (does === "is to fit") { page.fit = "always"; say({ type: "size", ...page.grid, wish: ++page.wish }); }
    if (does === "is to yield") { page.fit = "alone"; say({ type: "alone", wish: ++page.wish }); }
    // that is a button there
    if (does === "wants none" && page.wired && !comes) { page.fit = null; say({ type: "own", wish: ++page.wish }); }
    return false;
  }
  /** The server ends, and another one begins to which all come back. */
  beginsAnew(own: boolean): void {
    this.#terminals.stop();
    for (const page of this.pages) page?.wired?.close();
    [this.given, this.#taken, this.#had] = [null, undefined, undefined];
    this.#readers.clear();
    this.has(own);
    // it was opened while there was no server
    this.seen = own;
    this.#begins();
    for (const page of this.pages) if (page?.wired) this.#connect(page, page.at); else if (page && this.now - page.lost < 15_000) page.lost = this.now;
  }
  /** The PC's own window is opened, or closed. */
  has(own: boolean): void {
    if (own === (this.own !== null)) return;
    [this.own, this.seen] = [own ? { columns: 160, rows: 50 } : null, false];
    this.isUsedThere();
    this.#draw();
  }
  /** Somebody types on the PC itself, to whom herdr-core gives the size: so nobody has it for long who was given it in the moment that they came. Who wants it whoever looks takes it back. */
  isUsedThere(): void { if (this.own && this.kind === "herdr-core" && !(this.holder?.at && this.holder.fit === "always")) { this.given = null; this.#taken?.(); } }
}

const device = fc.nat({ max: 2 }), soon = fc.boolean(), here = fc.boolean();
const step: fc.Arbitrary<Step> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ opens: device, fit: fc.constantFrom("always" as const, "always" as const, "alone" as const), here, soon }) },
  { weight: 5, arbitrary: fc.record({ of: device, does: fc.constantFrom<Does>("is lost", "is back", "is back", "leaves", "is come to", "is typed into", "is turned", "is to fit", "is to yield", "wants none"), here, soon }) },
  { weight: 2, arbitrary: fc.record({ own: fc.boolean() }) }, { weight: 1, arbitrary: fc.record({ anew: fc.boolean(), soon }) }, { weight: 1, arbitrary: fc.record({ waits: fc.constantFrom(2_000, 16_000) }) },
);
const opens = (opens: number, fit: "always" | "alone", here: boolean, soon = false): Step => ({ opens, fit, here, soon }), page = (of: number, does: Does, here = false): Step => ({ of, does, here, soon: false });

it("gives the size of a terminal to no page that nobody is at, while somebody is at another one or has it open on the PC itself, and at once to whoever comes (#1130, #658)", async () => {
  await fc.assert(fc.asyncProperty(fc.constantFrom("herdr" as const, "herdr-core" as const), fc.array(step, { minLength: 1, maxLength: 12 }), async (kind, steps) => {
    const visit = new Visit(kind), waits = async (ms: number): Promise<void> => { for (let left = ms; left > 0; left -= 1_000) { visit.now += 1_000; jest.advanceTimersByTime(1_000); await settled(); } };
    /** Of things that happen at once nobody can say which was first. `begins`: the server has only just begun, and who had the size before may have to leave it to the PC. */
    let isAlone = true, begins = false;
    try {
      for (const step of steps) {
        // whoever types sees the terminal, which is open then
        const does = "of" in step ? step.does : "", types = does === "is typed into";
        if (types) await settled();
        const before = isAlone && !begins ? visit.holder : undefined;
        // whoever is on the PC goes on there meanwhile
        if ("waits" in step) { await settled(); visit.isUsedThere(); }
        let comes: Page | undefined;
        if ("opens" in step) { visit.opens(step.opens, step.fit, step.here); if (step.here) comes = visit.pages[step.opens]; }
        else if ("of" in step) { if (visit.does(step)) comes = visit.pages[step.of]; }
        else if ("own" in step) visit.has(step.own);
        else if ("anew" in step) visit.beginsAnew(step.anew);
        else await waits(step.waits);
        const wasAlone = isAlone;
        // it was there before all that comes to it, and has begun to look who is on the PC
        begins = "anew" in step && step.soon === true;
        if (begins) { await turns(5); continue; }
        isAlone = types || does === "is to yield" || !("soon" in step && step.soon);
        if (!isAlone) continue;
        await settled();
        if (wasAlone && comes?.fit === "always") expect([step, visit.holder?.name]).toEqual([step, comes.name]);
        visit.isUsedThere();
        await waits(2_000);
        visit.seen = visit.own !== null;
        expect([step, visit.fault(visit.seen)]).toEqual([step, undefined]);
        // nor does one take it from another
        if ("opens" in step && !step.here && before?.wired && visit.pages.includes(before)) expect([step, visit.holder?.name]).toEqual([step, before.name]);
      }
      expect(visit.faults).toEqual([]);
      // where nobody else is there it has the size that its page has room for
      await waits(16_000);
      const pages = visit.pages.filter((page) => page !== undefined), wants = pages.filter(({ fit, wired }) => fit && wired);
      if (!visit.own && wants.length === 1) expect(visit.holder?.name).toBe(wants[0]!.name);
    } finally { visit.end(); await settled(); }
  }), { examples: [
    // herdr's own window is in use, and a page that stands behind it is loaded again
    ["herdr", [{ own: true }, opens(0, "always", false)]],
    ["herdr", [opens(0, "always", false), { own: true }]],
    ["herdr", [opens(0, "alone", true), { own: true }, opens(1, "always", false)]],
    ["herdr", [opens(0, "always", false), opens(1, "always", true), { own: true }, page(1, "leaves")]],
    ["herdr", [opens(0, "alone", true), { own: true }, opens(1, "alone", false), { own: false }]],
    ["herdr", [{ own: true }, opens(0, "always", false), { own: false }, { anew: true }]],
    // somebody comes to it just as it is looked whether herdr's window is open
    ["herdr", [opens(0, "always", false), { anew: true, soon: true }, page(0, "is come to")]],
    // or the page that had it is gone, and nobody is at the other one
    ["herdr", [opens(0, "always", false), opens(1, "always", false), { anew: true, soon: true }, page(0, "leaves")]],
    ["herdr", [opens(0, "always", false, true), opens(1, "alone", true)]],
    ["herdr", [opens(0, "always", true), opens(1, "always", false), page(1, "is come to")]],
    ["herdr", [opens(0, "always", false), opens(1, "always", true), page(0, "is lost"), page(0, "is to fit"), page(0, "is back", true)]],
  ] });
});

/** What becomes of a terminal that is opened. "fails": the runtime cannot open it, and "ends": it is over before it has shown anything, each for that reason, if any is known. */
type Comes = { is: "shows" | "is gone" | "is not answered" } | { is: "fails" | "ends"; why?: string };
const comes: fc.Arbitrary<Comes> = fc.oneof(
  fc.record({ is: fc.constantFrom("shows" as const, "is gone" as const, "is not answered" as const) }),
  fc.record({ is: fc.constantFrom("fails" as const, "fails" as const, "ends" as const), why: fc.constantFrom("herdr is not there", "herdr is too old") }), fc.constant({ is: "ends" as const }),
);

it("tells whoever opens the terminal of a pane that is there why that cannot be, and writes it down once as long as it is so (#1012)", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await fc.assert(fc.asyncProperty(fc.array(fc.record({ pane: fc.constantFrom("p", "q"), viewers: fc.integer({ min: 1, max: 2 }), comes }), { minLength: 1, maxLength: 8 }), async (all) => {
      let now: Comes = { is: "shows" };
      const terminal: Terminal = {
        look(reader) {
          if (now.is === "ends") { const { why } = now; queueMicrotask(() => reader.end(undefined, why)); } else { reader.screen({ columns: 80, rows: 24 }); reader.shown(); }
          return { read() {}, leave() {} };
        }, type: async () => {}, size() {}, leave: async () => {},
      };
      const terminals = new Terminals({
        kind: "herdr", watched: async () => false,
        async open() { if (now.is === "shows" || now.is === "ends") return terminal; throw new Error(now.is === "fails" ? now.why : "pane.get: nobody answers"); },
        async read() { if (now.is === "is not answered") throw new Error("nobody answers"); return { panes: now.is === "is gone" ? [] : [{ id: "p" }, { id: "q" }] }; },
      } as unknown as Runtime, new Turns());
      /** Why each could not be opened when that was last written down. */
      const written = new Map<string, string>(), lines: string[] = [];
      warn.mockClear();
      try {
        for (const [n, { pane, viewers, comes }] of all.entries()) {
          now = comes;
          const seen = Array.from({ length: viewers }, (_, at) => {
            const words: TerminalWord[] = [], one = { words, code: undefined as number | undefined, wired: terminals.connect(pane, new URLSearchParams({ viewer: `${n} ${at}`, columns: "80", rows: "24", fit: "always" }), true)! };
            one.wired.bind({ send: (said) => { words.push(JSON.parse(said as string) as TerminalWord); }, close: (code) => { one.code = code; } });
            return one;
          });
          await settled();
          const why = "why" in comes ? comes.why : undefined, problem = why ? [{ type: "problem", why }] : [];
          const told: { words: unknown[]; code: number | undefined } = comes.is === "shows" ? { words: [expect.objectContaining({ type: "screen" }), { type: "shown" }], code: undefined } : comes.is === "is gone" ? { words: [{ type: "end", why: "gone" }], code: 1000 } : { words: problem, code: AGAIN };
          // the first word is the greeting
          for (const { words: [, ...words], code } of seen) expect<typeof told>({ words, code }).toEqual(told);
          if (why && written.get(pane) !== why) { written.set(pane, why); lines.push(why); }
          if (comes.is === "shows" || comes.is === "is gone") written.delete(pane);
          expect(warn.mock.calls.map(([said]) => String(said))).toEqual(lines.map((why) => expect.stringContaining(why)));
          for (const { wired } of seen) wired.close(1000);
          await settled();
        }
      } finally { terminals.stop(); }
    }), { examples: [
      // herdr is on no PATH
      [[{ pane: "p", viewers: 1, comes: { is: "fails", why: "herdr is not there" } }]],
    ] });
  } finally { warn.mockRestore(); }
});

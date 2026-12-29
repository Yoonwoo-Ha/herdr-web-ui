import { afterEach, describe, expect, jest, test } from "bun:test";
import { fc } from "../protocol/property.test-helpers.ts";
import { Line, type LineOptions, watches } from "./line.ts";

interface Word { readonly nth: number; readonly holds: boolean; readonly size: number }
const LIMITS = { longest: 1_000_000, most: 10_000_000 };

/** One end, with all that it has heard, lost and failed of. */
function end(more: Partial<LineOptions<Word>> = {}) {
  const heard: Word[] = [], lost: Word[] = [], fails: string[] = [], sent: Uint8Array[] = [];
  // a message that is not whole is heard as one that nobody said
  const hears = (text: string): void => { heard.push(/^\{.*\}$/.test(text) ? JSON.parse(text) : { nth: -1, holds: false, size: text.length }); };
  const line = new Line<Word>({ ...LIMITS, hears, lost: (word) => { lost.push(word); }, fails: (why) => { fails.push(why); }, ...more });
  return { line, heard, lost, fails, sent, sends: (piece: Uint8Array) => { sent.push(piece); } };
}
type End = ReturnType<typeof end>;
const says = ({ line }: End, nth: number, holds = true, size = 0): Word => {
  const word = { nth, holds, size };
  line.says(word, JSON.stringify({ ...word, ...size > 0 && { much: "x".repeat(size) } }), holds);
  return word;
};
/** Carries both of them, and what each says to the other at once. */
function carries(one: End, other: End): void {
  const heard = one.line.heard;
  one.line.goes(one.sends, other.line.heard);
  other.line.goes(other.sends, heard);
}
/** All that is on its way comes. */
function comes(one: End, other: End): void {
  while (one.sent.length + other.sent.length > 0) {
    for (const piece of one.sent.splice(0)) other.line.takes(piece);
    for (const piece of other.sent.splice(0)) one.line.takes(piece);
  }
}
const numbers = (words: readonly Word[]): number[] => words.map(({ nth }) => nth);

describe("the line between Ovis and its extension", () => {
  test("a message comes as it was said, however long it is", () => {
    const one = end(), other = end();
    carries(one, other);
    for (const size of [0, 16_300, 16_383, 16_384, 50_000]) says(one, size, true, size);
    expect(one.sent.every(({ length }) => length <= 16_384)).toBe(true);
    comes(one, other);
    expect(numbers(other.heard)).toEqual([0, 16_300, 16_383, 16_384, 50_000]);
    expect(other.heard.map((word) => (word as { much?: string }).much?.length ?? 0)).toEqual([0, 16_300, 16_383, 16_384, 50_000]);
  });

  test("what was said while it was cut is said as it is carried again, and what came in part comes in whole", () => {
    const one = end(), other = end();
    says(one, 1);
    carries(one, other);
    comes(one, other);
    says(one, 2, true, 40_000);
    other.line.takes(one.sent[0]!);
    one.line.cut();
    other.line.cut();
    one.sent.length = 0;
    says(one, 3);
    expect(one.sent).toEqual([]);
    carries(one, other);
    comes(one, other);
    expect(numbers(other.heard)).toEqual([1, 2, 3]);
  });

  test("what was asked and not heard is given back, and never done late, but for what holds whenever it is heard", () => {
    const one = end(), other = end();
    carries(one, other);
    says(one, 1, false);
    comes(one, other);
    says(one, 2, false);
    says(one, 3, true);
    says(one, 4, false);
    one.sent.length = 0;
    one.line.cut();
    other.line.cut();
    expect(one.lost).toEqual([]);
    carries(one, other);
    expect(numbers(one.lost)).toEqual([2, 4]);
    says(one, 5, false);
    comes(one, other);
    expect(numbers(other.heard)).toEqual([1, 3, 5]);
    expect(numbers(one.lost)).toEqual([2, 4]);
  });

  test("what the other end has heard is kept no longer", () => {
    let fails = 0;
    const one = end({ most: 3_000, fails: () => { fails += 1; } }), other = end();
    carries(one, other);
    for (let nth = 0; nth < 40; nth += 1) {
      says(one, nth, true, 1_000);
      other.line.asks();
      one.line.asks();
      comes(one, other);
    }
    expect([fails, other.heard.length]).toEqual([0, 40]);
    // nobody hears it any more
    one.line.cut();
    for (let nth = 0; nth < 4; nth += 1) says(one, nth, true, 1_000);
    expect(fails).toBeGreaterThan(0);
  });

  test("no more is on its way at a time than what stands between the two ends may have to keep", () => {
    const one = end(), other = end(), away = (): number => one.sent.reduce((all, { length }) => all + length, 0);
    carries(one, other);
    says(one, 1, true, 900_000);
    says(one, 2);
    expect(away()).toBeGreaterThanOrEqual(384 * 1024);
    for (let most = 0; other.heard.length < 2;) {
      const piece = one.sent.shift();
      if (piece) other.line.takes(piece);
      for (const said of other.sent.splice(0)) one.line.takes(said);
      most = Math.max(most, away());
      expect(most).toBeLessThan(384 * 1024 + 2 * 16_384);
      if (!piece) break;
    }
    expect([numbers(other.heard), one.fails, other.fails]).toEqual([[1, 2], [], []]);
    // and as much goes after a cut
    says(one, 3, true, 900_000);
    one.line.cut();
    other.line.cut();
    one.sent.length = 0;
    carries(one, other);
    comes(one, other);
    expect(numbers(other.heard)).toEqual([1, 2, 3]);
  });

  test("an end that is asked says that it is there", () => {
    const one = end(), other = end();
    carries(one, other);
    one.line.asks();
    other.line.takes(one.sent.pop()!);
    expect(other.sent).toHaveLength(1);
    one.line.takes(other.sent.pop()!);
    expect([one.sent, other.sent, one.fails, other.fails]).toEqual([[], [], [], []]);
  });

  test("another line is not taken for this one, and whoever does not keep to it is not heard", () => {
    const one = end();
    says(one, 1);
    for (const heard of [2, -1, 0.5, Number.NaN, Infinity]) expect(one.line.goes(one.sends, heard)).toBe(false);
    expect(one.line.goes(one.sends, 1)).toBe(true);
    // it has heard more than was said, says what is no number, or what nobody knows
    for (const piece of [[2, 0, 0, 0, 9, 0, 0, 0, 0], [2, 0, 0, 0, 1, 0, 0, 0, 9], [2, 0, 0], [2], [7, 1], []]) {
      one.fails.length = 0;
      one.line.takes(Uint8Array.from(piece));
      expect(one.fails).toHaveLength(1);
    }
    one.fails.length = 0;
    const long = end({ longest: 20_000 });
    long.line.goes(long.sends, 0);
    for (let turn = 0; turn < 2; turn += 1) long.line.takes(new Uint8Array(16_384));
    expect([long.fails.length, long.heard]).toEqual([1, []]);
  });

  test("wherever it is cut, each message is heard once and in its turn, or given back to whoever has said it", () => {
    // a step: who does something, and what
    const step = fc.record({ who: fc.boolean(), what: fc.constantFrom("says", "says", "says", "comes", "comes", "comes", "cut", "carried", "asks"), holds: fc.boolean(), size: fc.constantFrom(0, 0, 10, 20_000) });
    fc.assert(fc.property(fc.array(step, { minLength: 5, maxLength: 120 }), (steps) => {
      // what Ovis asks is wanted at once, or holds. All that comes from Chrome does
      const ovis = end(), chrome = end(), said: Record<"ovis" | "chrome", Word[]> = { ovis: [], chrome: [] };
      let nth = 0;
      for (const { who, what, holds, size } of [...steps, { who: true, what: "carried", holds: true, size: 0 }]) {
        const [one, other] = who ? [ovis, chrome] : [chrome, ovis];
        if (what === "says") said[who ? "ovis" : "chrome"].push(says(one, nth += 1, !who || holds, size));
        else if (what === "asks") one.line.asks();
        else if (what === "comes") {
          const piece = one.sent.shift();
          if (piece) other.line.takes(piece);
        } else if (what === "cut") {
          // one end hears of it first, and the other goes on speaking to nobody
          one.line.cut();
          one.sent.length = 0;
          other.sent.length = 0;
        } else {
          for (const its of [ovis, chrome]) {
            its.line.cut();
            its.sent.length = 0;
          }
          carries(chrome, ovis);
        }
      }
      comes(ovis, chrome);
      expect(numbers(ovis.heard)).toEqual(numbers(said.chrome));
      expect([ovis.fails, chrome.fails, chrome.lost]).toEqual([[], [], []]);
      const heard = new Set(numbers(chrome.heard)), lost = numbers(ovis.lost);
      expect(numbers(chrome.heard)).toEqual(numbers(said.ovis).filter((one) => heard.has(one)));
      expect([...heard, ...lost].sort((a, b) => a - b)).toEqual(numbers(said.ovis));
      expect(ovis.lost.every((word) => !word.holds)).toBe(true);
    }), { numRuns: 400 });
  });
});

test("a part that is shorter than it could be is none: any number of those would wait here", () => {
  const one = end(), empty = end();
  one.line.goes(one.sends, 0);
  one.line.takes(Uint8Array.of(0));
  empty.line.goes(empty.sends, 0);
  // the last one may be of any length
  empty.line.takes(Uint8Array.of(1));
  expect([one.fails, empty.fails, empty.heard]).toEqual([["it says what nobody knows"], [], [{ nth: -1, holds: false, size: 0 }]]);
});

describe("whether the other end is there", () => {
  afterEach(() => { jest.useRealTimers(); });
  /** What was asked at which second, and when it was given up. `answers`: until when the other end does so. */
  function watched(every: (second: number) => number, answers = Infinity, says: (second: number) => boolean = () => false): { asked: number[]; died: number | undefined; ends: () => void; goes: (seconds: number) => void } {
    jest.useFakeTimers({ now: 0 });
    const line = { last: 0, asks: () => { it.asked.push(Date.now() / 1_000); if (Date.now() < answers * 1_000) line.last = Date.now(); } };
    const it = { asked: [] as number[], died: undefined as number | undefined, ends: () => undefined as void, goes: (seconds: number) => { for (let nth = 0; nth < seconds; nth += 1) { jest.advanceTimersByTime(1_000); if (says(Date.now() / 1_000)) line.last = Date.now(); } } };
    it.ends = watches(line, () => every(Date.now() / 1_000) * 1_000, () => { it.died = Date.now() / 1_000; }, 8_000);
    return it;
  }

  test("it is asked where nothing was heard of it for so long, and given up once it says nothing", () => {
    const it = watched(() => 20, 50);
    it.goes(100);
    expect([it.asked, it.died]).toEqual([[20, 40, 60], 68]);
  });
  test("it is not asked while it is heard of", () => {
    const it = watched(() => 5, Infinity, (second) => second < 30);
    it.goes(36);
    expect([it.asked, it.died]).toEqual([[34], undefined]);
  });
  test("it is asked more often as soon as that is wanted, and not a whole while later", () => {
    const it = watched((second) => second < 7 ? 20 : 5, 0);
    it.goes(30);
    expect([it.asked, it.died]).toEqual([[7], 15]);
  });
  test("it is not asked any more, nor given up, once that has ended", () => {
    for (const second of [3, 22]) {
      const it = watched(() => 20, 0);
      it.goes(second);
      it.ends();
      it.goes(100);
      expect([it.asked, it.died]).toEqual([second < 20 ? [] : [20], undefined]);
    }
  });
});

import { expect, it } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { pairsOf } from "./pairs.ts";

/** The rules as CommonMark writes them down: each run that may end words looks back over all that are open, from the last one on. */
function byTheRules(line: string): string[] {
  const isBlank = (sign: string): boolean => /^\s?$/.test(sign), isMark = (sign: string): boolean => /[\p{P}\p{S}]/u.test(sign), isFar = (sign: string): boolean => /[가-힣ぁ-んァ-ン一-龯、。「」（）]/.test(sign);
  const runs = [...line.matchAll(/\*+|_+/g)].map(({ 0: run, index }) => {
    const before = line[index - 1] ?? "", after = line[index + run.length] ?? "", far = run[0] === "*" && (isFar(before) || isFar(after));
    const left = !isBlank(after) && (!isMark(after) || isBlank(before) || isMark(before) || far), right = !isBlank(before) && (!isMark(before) || isBlank(after) || isMark(after) || far);
    return { sign: run[0], size: run.length, first: index, end: index + run.length, isOpen: true, opens: run[0] === "*" ? left : left && (!right || isMark(before)), closes: run[0] === "*" ? right : right && (!left || isMark(after)) };
  });
  const pairs: string[] = [];
  runs.forEach((run, at) => {
    while (run.closes && run.first < run.end) {
      const opener = runs.slice(0, at).findLastIndex((one) => one.isOpen && one.opens && one.sign === run.sign && one.first < one.end && (!(one.closes || run.opens) || (one.size + run.size) % 3 !== 0 || (one.size % 3 === 0 && run.size % 3 === 0)));
      if (opener < 0) break;
      const one = runs[opener]!, size = Math.min(2, one.end - one.first, run.end - run.first);
      one.end -= size;
      run.first += size;
      pairs.push([one.end, run.first, size].join());
      for (const between of runs.slice(opener + 1, at)) between.isOpen = false;
    }
  });
  return pairs.sort();
}

it("pairs the signs of a line as CommonMark does, though it looks at none that it has passed over for its like before (#547, #574)", () => {
  const soup = fc.array(fc.constantFrom("*", "**", "***", "****", "_", "__", "___", "a", "b", " ", " ", "한", "(", ")", ".", "。"), { maxLength: 40 }).map((all) => all.join(""));
  // most of these begin or end words, so that one that ends some often finds only others open, and some of those are closed before the next of its like
  const words = fc.array(fc.constantFrom("*a", "a*", "**a", "a**", "***a", "a***", "_a", "a_", "__a", "a__", "a*b", "a**b", "a***b", "(*a*)", "*한", "한*"), { maxLength: 24 }).map((all) => all.join(" "));
  const signs = fc.oneof(soup, words);
  fc.assert(fc.property(signs, (line) => {
    expect([...pairsOf(line, () => 0)].map(([at, { to, size }]) => [at, to, size].join()).sort()).toEqual(byTheRules(line));
  }), { numRuns: 1_000, examples: [["**가(나)**는 ***a** b*"], ["*a **b* c** **d*** e*"], ["__a b_ __a b_ "], ["_a _a a* a_ *b b*"]] });
});

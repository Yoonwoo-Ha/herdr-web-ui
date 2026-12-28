import { expect, it } from "bun:test";
import { joined, freeIn, labelsIn, numberedBeside, standing, withNames } from "./labels.ts";
import { asDraft, labelled, outgoing } from "./labels-files.ts";
import { between, brokenBy, changeOf, follow, Steps, untouched } from "./labels-edit.ts";

const [a, b, c] = ["a.png", "b.png", "c.png"].map((name) => new File([name], name)) as [File, File, File], notes = new File(["n"], "notes.txt");
const two = { text: "Make [Image #1] like [Image #2]", files: [notes], pictures: new Map([[1, a], [2, b]]) };

it("sends the pictures whose labels stand in the words, in the order of these, and has them back as they were", () => {
  const turned = "[Image #2] before [Image #1], and [Image #9]", pictures = standing(turned, new Map([...two.pictures, [3, c]]));
  expect(outgoing({ files: [notes], pictures }).map(({ n, name }) => [n, name])).toEqual([[2, "b.png"], [1, "a.png"], [undefined, "notes.txt"]]);
  expect(asDraft({ text: turned, files: outgoing({ files: [notes], pictures }) })).toEqual({ text: turned, files: [notes], pictures });
  expect(withNames(turned, pictures)).toBe("[b.png] before [a.png], and [Image #9]");
  expect(labelled([a, notes, b], freeIn("[Image #3]"))).toEqual({ text: "[Image #4] [Image #5]", files: [notes], pictures: new Map([[4, a], [5, b]]) });
});

it("gives pictures other numbers only where theirs are taken", () => {
  expect(joined(two, { text: "Or [Image #1] and [Image #7]?", files: [], pictures: new Map([[1, c]]) })).toEqual({ text: "Make [Image #1] like [Image #2]\nOr [Image #8] and [Image #7]?", files: [notes], pictures: new Map([[1, a], [2, b], [8, c]]) });
  // what the later one only quotes stays a word, and the first one's picture gives way
  expect(joined({ text: "[Image #1]", files: [], pictures: new Map([[1, a]]) }, { text: "> [Image #1]", files: [] })).toEqual({ text: "[Image #2]\n> [Image #1]", files: [], pictures: new Map([[2, a]]) });
  expect(between("[Image #1] ", "!", new Map([[1, a]]), { text: "> [Image #1] [Image #2]", pictures: new Map([[2, b]]) })).toEqual({ before: "[Image #3] ", text: "> [Image #1] [Image #2]", after: "!", pictures: new Map([[3, a], [2, b]]) });
  const free = freeIn("[Image #9999] [Image #10001] [Image #999999]");
  expect([free(), free(), freeIn("[Image #3] [Image #999999]")()]).toEqual([10_000, 10_002, 4]);
  // the same one again is the same one
  expect(numberedBeside(two, { text: "[Image #1]", files: [], pictures: new Map([[1, a]]) }).text).toBe("[Image #1]");
  expect(numberedBeside({ text: "> in [Image #1]" }, { text: "[Image #1]", files: [], pictures: new Map([[1, a]]) }).pictures).toEqual(new Map([[2, a]]));
});

it("finds what a change left of a label, and nothing where a whole one went", () => {
  const left = (before: string, after: string, caret: number): string => brokenBy(before, new Map(labelsIn(before).map(({ n }) => [n, a])), changeOf(before, after, caret)).reduce((text, [from, to]) => text.slice(0, from) + text.slice(to), after);
  expect(left("[Image #1] [Image #2] ", "[Image #2] ", 0)).toBe("[Image #2] ");
  expect(left("see [Image #1] now", "see [Image #1 now", 13)).toBe("see  now");
  expect(left("see [Image #1] now", "see [Imxage #1] now", 8)).toBe("see x now");
  expect(left("[Image #1] and [Image #2]", "[Imax #2]", 5)).toBe("x");
  expect(left("[Image #1]", "[[Image #1]", 1)).toBe("[[Image #1]");
  // another label in place of one is all of a change, though both begin alike
  expect(changeOf("a [Image #1] b", "a [Image #2] b", 12, { from: 2, to: 12 })).toEqual({ from: 2, to: 12, end: 12 });
  expect(changeOf("a [Image #1]", "a [Image #1", 11, { from: 12, to: 12 })).toEqual({ from: 11, to: 12, end: 11 });
});

it("leaves a picture only to a label that nobody wrote over", () => {
  expect(untouched("[Image #1] and [Image #2]", two.pictures, { from: 0, to: 10, end: 10 })).toEqual(new Map([[2, b]]));
  expect(untouched("[Image #1] and [Image #1]", two.pictures, { from: 0, to: 10, end: 3 })).toEqual(new Map([[1, a]]));
});

it("keeps a place where somebody chose a file, whatever they write meanwhile", () => {
  const at = (before: string, after: string, caret: number, place: number): number => follow(place, changeOf(before, after, caret), after);
  expect([at("one two", "zero one two", 5, 4), at("one two", "one three", 9, 4), at("one ", "one more", 8, 4), at("on", "one", 3, 2)]).toEqual([9, 4, 4, 0]);
});

it("brings back the picture that a label was, also where its number was another one's since", () => {
  const steps = new Steps(), first = new Map([[1, a]]), next = new Map([[1, b]]), none = new Map();
  steps.begin("", none);
  steps.add("[Image #1] ", first);
  steps.add("", none);
  steps.add("[Image #1] ", next);
  expect([steps.go("", -1), steps.go("[Image #1] ", -1), steps.go("", 1), steps.go("[Image #1] ", 1), steps.go("else", -1)]).toEqual([none, first, none, next, undefined]);
  // however much was written since
  const long = new Steps();
  long.begin("[Image #1]", first);
  long.add("", none);
  for (let i = 1; i < 500; i++) long.add("x".repeat(i), none);
  expect([long.go("", -1), long.go("[Image #1]", -1)]).toEqual([none, first]);
});

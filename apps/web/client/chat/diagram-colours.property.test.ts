import { expect, it } from "bun:test";
import { Window } from "happy-dom";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { apart, coloursOf, under, wordsLast } from "./diagram-colours.ts";

const sheets = await Promise.all(["../themes.css", "../palettes.css"].map((file) => Bun.file(new URL(file, import.meta.url)).text()));
/** The themes there are, by the words that choose them, and one that somebody brought along: `of` knows its colours. */
interface Theme { name: string; dark: boolean; of: (name: string) => string }
const OURS: Theme[] = [...sheets.join("").matchAll(/^(:root|\[data-theme.*\]) \{([^}]*--code:[^}]*)\}/gm)].map(([, name, colours]) => ({ name: name!, dark: !name!.includes("light"), of: (one) => new RegExp(`--${one}: (#[0-9a-f]{6});`).exec(colours!)![1]! }));
const colour = fc.integer({ min: 0, max: 0xffffff }).map((n) => `#${n.toString(16).padStart(6, "0")}`);
const theme: fc.Arbitrary<Theme> = fc.oneof(fc.constantFrom(...OURS), fc.record({ name: fc.constant("brought along"), dark: fc.boolean(), of: fc.func<[string], string>(colour) }));

it("puts words on a ground where they can be read: on the one that is wanted, and where they cannot, on one of its kind (#7364)", () => {
  fc.assert(fc.property(colour, colour, (words, wanted) => {
    const ground = under(words, wanted), moved = [1, 3, 5].map((at) => Math.sign(parseInt(ground.slice(at, at + 2), 16) - parseInt(wanted.slice(at, at + 2), 16)));
    expect(apart(words, ground)).toBeGreaterThanOrEqual(4.5);
    expect(ground === wanted).toBe(apart(words, wanted) >= 4.5);
    expect(moved.includes(1) && moved.includes(-1)).toBe(false);
  }), { examples: [["#ffffff", "#2e7de9"], ["#ffffff", "#85bbf0"], ["#ffffff", "#cccccc"]] });
});

/** What Mermaid fills with a colour of its own for each part of a chart, by the name of the words it writes on them. */
const FILLS = { taskTextColor: ["taskBkgColor", "activeTaskBkgColor", "critBkgColor", "doneTaskBkgColor"], pieSectionTextColor: Array.from({ length: 12 }, (_, i) => `pie${i + 1}`), scaleLabelColor: Array.from({ length: 12 }, (_, i) => `cScale${i}`), gitBranchLabel0: Array.from({ length: 8 }, (_, i) => `git${i}`), sequenceNumberColor: ["signalColor"] };

it("gives the parts of a chart colours on which its words are read, whatever theme somebody has (#7364)", () => {
  expect(OURS).toHaveLength(10);
  fc.assert(fc.property(theme, ({ dark, of }) => {
    const named = coloursOf(of, dark) as Record<string, string>;
    expect(Object.entries(FILLS).flatMap(([words, fills]) => fills.filter((fill) => !(apart(named[words]!, named[fill]!) >= 4.5)))).toEqual([]);
  }), { examples: OURS.map((one) => [one]) });
});

it("puts the words of a Sankey above its streams, and leaves each part of a chart in its place that its writer gave such a name (#7364)", () => {
  interface Part { name: string; parts: Part[] }
  const name = fc.constantFrom("node-labels", "links", "nodes", "node default node-labels", "root");
  const { part } = fc.letrec<{ part: Part }>((tie) => ({ part: fc.oneof({ maxDepth: 3 }, name.map((name) => ({ name, parts: [] })), fc.record({ name, parts: fc.array(tie("part"), { maxLength: 3 }) })) }));
  const { document } = new Window(), made = ({ name, parts }: Part): string => `<g class="${name}">${parts.map(made).join("")}</g>`;
  fc.assert(fc.property(fc.array(part, { maxLength: 4 }), (parts) => {
    document.body.innerHTML = `<svg>${parts.map(made).join("")}</svg>`;
    const drawing = document.body.firstElementChild!, all = [...drawing.querySelectorAll("g")], were = all.map((one) => one.parentElement), before = [...drawing.children], isWords = (one: { className: unknown }): boolean => one.className === "node-labels";
    wordsLast(drawing as unknown as Element);
    expect(all.map((one) => one.parentElement)).toEqual(were);
    expect([...drawing.children]).toEqual([...before.filter((one) => !isWords(one)), ...before.filter(isWords)]);
  }), { examples: [[[{ name: "nodes", parts: [] }, { name: "node-labels", parts: [] }, { name: "links", parts: [] }]], [[{ name: "root", parts: [{ name: "node default node-labels", parts: [] }] }]]] });
});

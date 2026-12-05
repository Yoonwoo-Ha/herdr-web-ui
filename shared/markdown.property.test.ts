import { expect, test } from "bun:test";
import { parseInline, parseMarkdown } from "./markdown.ts";
import { fc } from "./property.test-helpers.ts";

const word = fc.string({ unit: fc.constantFrom("a", "Z", "7", "한", "é", "😀"), minLength: 1, maxLength: 12 });

test("Angle-delimited local links preserve spaces and parentheses in the file target (#5057)", () => {
  fc.assert(fc.property(word, word, word, (label, folder, stem) => {
    const path = `/${folder} (${stem})/${stem}.md`;
    expect(parseInline(`[${label}](<${path}>)`)).toEqual([
      { type: "file", path, children: [{ type: "text", value: label }] },
    ]);
  }));
});

test("A titled link keeps its address, label, and title separate for every title delimiter (#3998)", () => {
  const delimiters = fc.constantFrom(['"', '"'] as const, ["'", "'"] as const, ["(", ")"] as const);
  fc.assert(fc.property(word, fc.integer({ min: 1, max: 999 }), delimiters, (label, id, [open, close]) => {
    const href = `https://example.com/file-${id}`;
    const title = `Part ${label} ] detail`;
    expect(parseInline(`[${label}](${href}\t${open}${title}${close})`)).toEqual([
      { type: "link", href, title, children: [{ type: "text", value: label }] },
    ]);
  }));
});

test("Ordered lists retain explicit skips and reversals rather than renumbering them (#3941)", () => {
  fc.assert(fc.property(
    fc.integer({ min: 1, max: 500 }),
    fc.integer({ min: 2, max: 30 }),
    fc.array(fc.integer({ min: 1, max: 600 }), { maxLength: 8 }),
    (start, gap, tail) => {
      const numbers = [start, start + gap, ...tail];
      const [block] = parseMarkdown(numbers.map((number, index) => `${number}. item ${index}`).join("\n"));
      expect(block?.type === "list" && block.ordered
        ? block.items.map((item, index) => item.number ?? (block.start ?? 1) + index)
        : null).toEqual(numbers);
    },
  ));
});

test("Codex citations decode escaped local paths and show their basenames (#2612)", () => {
  fc.assert(fc.property(word, word, fc.boolean(), fc.constantFrom("source", "output"), (dir, stem, windows, purpose) => {
    const name = `${stem} "notes".md`;
    const path = windows ? `C:\\${dir}\\${name}` : `/${dir}/${name}`;
    const attributes = [`path=${JSON.stringify(path)}`, `purpose=${JSON.stringify(purpose)}`];
    if (windows) attributes.reverse();
    expect(parseInline(`:codex-file-citation{${attributes.join(" ")}}`)).toEqual([
      { type: "file", path, children: [{ type: "text", value: name }] },
    ]);
  }));
});

test("Pasted display TeX preserves the outer spaces on nonblank formula lines (#5257)", () => {
  const space = fc.string({ unit: fc.constantFrom(" ", "\t"), minLength: 1, maxLength: 6 });
  fc.assert(fc.property(word, word, space, space, (left, right, leading, trailing) => {
    const tex = `${leading}\\text{${left}} +\n\\text{${right}}${trailing}`;
    const [block] = parseMarkdown(`$$\n${tex}\n$$`);
    expect(block?.type === "math" ? block.value : null).toBe(tex);
  }));
});

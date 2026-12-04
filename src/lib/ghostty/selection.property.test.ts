import { expect, test } from "bun:test";
import { fc } from "../../../shared/property.test-helpers.ts";
import { wordAt } from "./selection.ts";
import { testTerminal } from "./testTerminal.test-support.ts";

test("either column of a Chinese or Japanese glyph selects its segmented word, not the whole run (#5196)", async () => {
  const words = fc.constantFrom("中文分词测试很好用", "日本語のテキスト", "东京大学研究中心");
  const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
  const term = await testTerminal({ cols: 60, rows: 2 });
  try {
    fc.assert(fc.property(words, fc.integer({ min: 0, max: 12 }), fc.boolean(), (text, indent, rightHalf) => {
      term.reset();
      term.write(" ".repeat(indent) + text);
      for (const { segment, index } of segmenter.segment(text)) {
        const start = indent + index * 2;
        const length = segment.length * 2;
        for (let x = start + Number(rightHalf); x < start + length; x += 2) {
          expect(wordAt(term.buffer.active, term.cols, " ", [x, 0], false)).toEqual({ start, length });
        }
      }
    }));
  } finally { term.dispose(); }
});

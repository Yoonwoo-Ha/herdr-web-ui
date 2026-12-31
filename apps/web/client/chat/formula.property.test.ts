import { expect, it } from "bun:test";
import type { Tokens } from "marked";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { sourceOf } from "./formula.ts";
import { reader, tokensOf } from "./lexer.ts";

const word = fc.string({ unit: fc.constantFrom("a", "Z", "7", "한", "é", "😀"), minLength: 1, maxLength: 12 }), blanks = fc.string({ unit: fc.constantFrom(" ", "\t"), maxLength: 6 });
/** What each formula of a text says. */
const said = (text: string): string[] => { const all: string[] = []; void reader.walkTokens(tokensOf(text), (token) => { if (token.type === "maths") all.push((token as Tokens.Generic)["text"]); }); return all; };

it("keeps the blanks at both ends of each line of a formula, which is copied with them (#5257)", () => {
  const signs = fc.constantFrom(["$$", "$$"] as const, ["\\[", "\\]"] as const), line = fc.tuple(blanks, word, fc.oneof(blanks, fc.constantFrom("\\", "\\ ", "\\\\ ", " \\\\"))).map(([before, word, behind]) => `${before}\\text{${word}}${behind}`);
  fc.assert(fc.property(fc.array(line, { minLength: 1, maxLength: 4 }), signs, (lines, [open, close]) => {
    const tex = lines.join("\n");
    // behind a `\` the end of a line is a blank, and the last one stays as that
    expect(said(`So:\n\n${open}\n${tex}\n${close}\n\nand on.`)).toEqual([tex.endsWith("}\\") ? `${tex} ` : tex]);
  }), { examples: [[["  u = 1", "  v = 2"], ["$$", "$$"]], [["\\text{a}", "\\text{b}\\"], ["$$", "$$"]]] });
});

it("leaves the blanks around a formula of one line out, but for the one that a \\ makes a sign of (#5257)", () => {
  const signs = fc.constantFrom(["$$", "$$"] as const, ["\\[", "\\]"] as const, ["See \\(", "\\) there."] as const);
  fc.assert(fc.property(signs, blanks, word, fc.constantFrom("", "\\ "), blanks, ([open, close], before, word, end, behind) => {
    expect(said(`${open}${before}\\text{${word}}${end}${behind}${close}`)).toEqual([`\\text{${word}}${end}`]);
  }), { examples: [[["See \\(", "\\) there."], "", "a", "\\ ", ""]] });
});

it("gives a formula that is copied the signs by which it is read again as the same one (#5257)", () => {
  const line = fc.array(fc.constantFrom("a^2", "x", "5", "5 x", "=", "한", " ", "  ", "\\ ", "\\", "\\\\", "50\\%", "% so", "\\text{for $5}", "\\verb|a  b|"), { minLength: 1, maxLength: 5 }).map((parts) => parts.join("")), lines = fc.array(line, { minLength: 1, maxLength: 3 }).map((all) => all.join("\n"));
  const written = fc.oneof(line.map((tex) => `\\(${tex}\\)`), line.map((tex) => `$${tex}$`), line.map((tex) => `$$${tex}$$`), lines.map((tex) => `$$\n${tex}\n$$`), lines.map((tex) => `\\[\n${tex}\n\\]`));
  fc.assert(fc.property(written, (written) => {
    const isBlock = /^(?:\$\$|\\\[)/.test(written), around = (formula: string): string => isBlock ? `So:\n\n${formula}\n\nand on.` : `See ${formula} there.`, [tex, ...more] = said(around(written));
    // an empty one has nothing to be copied, and one that ends in a bare `\` is not drawn
    fc.pre(tex !== undefined && more.length === 0 && tex.trim() !== "" && !tex.replace(/\\\\/g, "").endsWith("\\"));
    expect(said(around(sourceOf(tex, isBlock)))).toEqual([tex]);
  }), { examples: [["\\(x\\ \\)"], ["\\(5 x\\)"], ["$$\n  u = 1\n$$"], ["$$\n  u = 1\n  v = 2\n$$"]] });
  // the shortest where that will do, and none of its signs in a comment
  expect([sourceOf("a^2", false), sourceOf("E = mc^2", true), sourceOf("p = 50\\%", true), sourceOf("w = 3 % too", true)]).toEqual(["$a^2$", "$$E = mc^2$$", "$$p = 50\\%$$", "$$\nw = 3 % too\n$$"]);
});

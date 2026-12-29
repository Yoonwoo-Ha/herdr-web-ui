import { expect, it } from "bun:test";
import { Marked, type Tokens } from "marked";
import { formulas, isWild } from "./formula.ts";

const reader = new Marked({ extensions: formulas });
const inLine = (text: string): string[] => (reader.lexer(text)[0] as Tokens.Generic).tokens!.filter(({ type }) => type === "maths").map((token) => (token as Tokens.Generic)["text"]);
const blocks = (text: string): string[] => reader.lexer(text).filter(({ type }) => type !== "space").map(({ type }) => type);

it("reads a formula in a line, and no sum of money, no name of a shell and no code as one", () => {
  expect(["\\(x_i\\) and $x^2$, $\\alpha$.", "값은$x$이다", "($E=mc^2$)", "$2 + 2 = 4$", "$3$ apples", "What is $x$?"].map(inLine)).toEqual([["x_i", "x^2", "\\alpha"], ["x"], ["E=mc^2"], ["2 + 2 = 4"], ["3"], ["x"]]);
  for (const text of ["$5 and $10", "from $5 to $10 a month", "$HOME/$USER", "a$b$", "\\$x$", "`$x$`", "$ x $", "costs US$5, not $6", "$20, $30 and $40", "$x$5", "$x$y", "$$x$$ inline", "echo $HOME and $PATH", "cd $HOME/$(whoami)", "$5 or six$", "${HOME} and ${PATH}", "$x `y$` z", "$$x$", "Use $HOME and [docs](https://example.org/$) here.", "Use $A or [docs](a/$) here.", "\\(see `a`\\)"]) expect(inLine(text)).toEqual([]);
});

it("reads one that stands by itself, and what only begins like one stays text", () => {
  expect((reader.lexer("$$\n\\int_0^1 x\\,dx\n$$")[0] as Tokens.Generic)["text"]).toBe("\\int_0^1 x\\,dx");
  expect(blocks("before\n\\[x^2\\]\nafter\n\n$$ c $$")).toEqual(["paragraph", "maths", "paragraph", "maths"]);
  expect(blocks("$$oops\n\n# Heading\n\n$$x^2$$")).toEqual(["paragraph", "heading", "maths"]);
  expect(blocks("$$E=mc^2$$ where E is energy")).toEqual(["paragraph"]);
});

it("reads a line that names a page that Codex made, and leaves what only begins like one", () => {
  const line = '\uE200visualize\uE202{"path": "/shop/chart.html"}\uE201';
  expect(blocks(`Here.\n${line}\nMore.`)).toEqual(["paragraph", "chart", "paragraph"]);
  expect(blocks("Here.\n\uE200visualize\uE202{\nMore.")).toEqual(["paragraph"]);
});

it("takes no time for a long word or many beginnings", () => {
  for (const text of ["a".repeat(100_000), "\\(".repeat(20_000), "$x ".repeat(20_000), "$$\nx\n".repeat(1_000), "\uE200visualize\uE202{\n".repeat(2_000)]) {
    const from = performance.now();
    reader.lexer(text);
    expect(performance.now() - from).toBeLessThan(1_000);
  }
  expect(["\\def\\z{x}", "\\gdef\\z{x}", "\\newcommand{\\z}{x}", "\\let\\z=x", "\\left( x \\right)", "\\delta"].map(isWild)).toEqual([true, true, true, true, false, false]);
});

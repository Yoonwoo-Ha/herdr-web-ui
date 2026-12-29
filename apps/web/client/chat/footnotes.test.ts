import { expect, it } from "bun:test";
import { Marked, type Token, type Tokens } from "marked";
import { beforeNote, footnotes, mayBeNote, numbersOf } from "./footnotes.ts";

const reader = new Marked({ breaks: true, extensions: footnotes });
const blocks = (text: string): string[] => reader.lexer(text).filter(({ type }) => type !== "space").map(({ type }) => type);
const numbers = (text: string, grows = false): [string, number, boolean][] => [...numbersOf((each) => { void reader.walkTokens(reader.lexer(text), each as (token: Token) => void); }, grows)].map(([id, { n, isThere }]) => [id, n, isThere]);

it("reads a note behind its sentence, with and without an empty line between, and one that is only an address", () => {
  expect(blocks("It grew.[^1]\n\n[^1]: From [there](https://a.example).")).toEqual(["paragraph", "note"]);
  expect(blocks("It grew.[^1]\n[^1]: https://a.example\n[^b]: https://b.example")).toEqual(["paragraph", "note", "note"]);
  const note = reader.lexer("A[^1]\n\n[^1]: One\nand more\n\n    a second one\n\nNo part of it").find(({ type }) => type === "note") as Tokens.Generic;
  expect(note.tokens!.filter(({ type }) => type !== "space").map(({ raw }) => raw.trim())).toEqual(["One\nand more", "a second one"]);
  expect(blocks("[^1]: One\n# Heading\n[^2]: Two\n- a list")).toEqual(["note", "heading", "note", "list"]);
});

it("numbers them as the text names them, and only those that it both names and has", () => {
  expect(numbers("b[^b] a[^A] b[^b] lost[^x]\n\n[^a]: A\n[^b]: B\n[^c]: C")).toEqual([["b", 1, true], ["a", 2, true]]);
  expect(numbers("> in a quote[^1]\n\n| a |\n| --- |\n| cell[^2] |\n\n[^1]: 1, as in[^3]\n[^2]: 2\n[^3]: 3")).toEqual([["1", 1, true], ["2", 2, true], ["3", 3, true]]);
});

it("gives those their numbers whose notes may still come, and a pattern none", () => {
  const text = "a[^1] b[^b] [^a-z] [^a-zA-Z] [^,]";
  expect(numbers(text)).toEqual([]);
  expect(numbers(text, true)).toEqual([["1", 1, false], ["b", 2, false]]);
  expect(numbers(`${text}\n\n[^b]: B`, true)).toEqual([["1", 1, false], ["b", 2, true]]);
});

it("leaves code, a pattern and a link alone", () => {
  expect(numbers("`[^1]` and [^1](https://a.example), [^0-9 ]\n\n```\n[^1]: x\n```\n\n[^1]: 1")).toEqual([]);
});

it("takes nothing that is not its own: where a link leads, a word of one letter, a pattern in an address", () => {
  const tokens = reader.lexer("[the report][report].[^1]\n\n[^1]: https://source.example\n[report]: https://example.org/report");
  expect(tokens.links["report"]?.href).toBe("https://example.org/report");
  expect(blocks("A[^1]: result\n\n[^1]: Source.")).toEqual(["paragraph", "note"]);
  expect(["https://a.example/x[^1]", "https://a.example/?find=[^a-z]&g", "https://a.example/?find=[^a-z][^b]", "https://a.example/"].map((address) => beforeNote(address, (id) => id === "b" || id === "1"))).toEqual(["https://a.example/x", null, "https://a.example/?find=[^a-z]", null]);
  expect(["src", "1", "b", "a-z", "a-zA-Z", ","].filter(mayBeNote)).toEqual(["src", "1", "b"]);
  // one that stands in the words of a link, or in the name of a picture, has no way back
  expect(numbers("![a[^1]](b.png) and[^2]\n\n[^1]: 1\n[^2]: 2")).toEqual([["2", 1, true]]);
  expect(numbers("[the report[^1]](https://a.example) and[^2]\n\n[^1]: 1\n[^2]: 2")).toEqual([["2", 1, true]]);
});

it("keeps every sign of what it read, and takes no time for many beginnings", () => {
  for (const text of ["a[^1]\n\n[^1]: x\n\n\n[^2]: y\n  z\n\nend", "[^1]:\n\n[^2]:"]) expect(reader.lexer(text).map(({ raw }) => raw).join("")).toBe(text);
  for (const text of ["[^".repeat(20_000), "[^1]: a\n".repeat(2_000), "[^1] ".repeat(10_000)]) {
    const from = performance.now();
    reader.lexer(text);
    expect(performance.now() - from).toBeLessThan(1_000);
  }
});

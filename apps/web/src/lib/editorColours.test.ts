import { describe, expect, it } from "bun:test";
import { COLOURED_LINE_CHARS, coloursOf, editBetween, editedLine, lineStarts } from "./editorColours.ts";
import { highlightRuns, linesFromRuns, type Token } from "./highlight.ts";

const coloured = (source: string) => coloursOf(source, highlightRuns(source, "ts"));
const linesOf = (colours: ReturnType<typeof coloursOf>, text: string): Token[][] => {
  const edit = editBetween(colours.source, text);
  const starts = lineStarts(text);
  return starts.map((from, line) => editedLine(colours, edit, text, from, line + 1 < starts.length ? starts[line + 1]! - 1 : text.length));
};
const roles = (line: Token[]) => line.map((token) => `${token.role ?? "plain"}:${token.text}`);

const SOURCE = "const a = \"b\"; // note\n\nreturn a;\n";

describe("editBetween", () => {
  it("names the characters that changed", () => {
    expect(editBetween("abc", "abXc")).toEqual({ start: 2, oldEnd: 2, end: 3 });
    expect(editBetween("abXc", "abc")).toEqual({ start: 2, oldEnd: 3, end: 2 });
    expect(editBetween("abc", "abc")).toEqual({ start: 3, oldEnd: 3, end: 3 });
    expect(editBetween("", "a")).toEqual({ start: 0, oldEnd: 0, end: 1 });
    expect(editBetween("aa", "aaa")).toEqual({ start: 2, oldEnd: 2, end: 3 });
  });
  it("finds a change anywhere in a long text", () => {
    const text = Array.from({ length: 5_000 }, (_, index) => String.fromCharCode(97 + index % 26)).join("");
    for (const at of [0, 1, 1_023, 1_024, 1_025, 2_048, 3_975, 3_976, 4_999, 5_000]) {
      expect(editBetween(text, `${text.slice(0, at)}#${text.slice(at)}`)).toEqual({ start: at, oldEnd: at, end: at + 1 });
      expect(editBetween(`${text.slice(0, at)}#${text.slice(at)}`, text)).toEqual({ start: at, oldEnd: at + 1, end: at });
    }
  });
  it("never parts the two halves of an emoji", () => {
    // 🙂 and 🙃 share their first half, 🙂 and 🩂 their second
    expect(editBetween("a🙂b", "a🙃b")).toEqual({ start: 1, oldEnd: 3, end: 3 });
    expect(editBetween("a\ud83d\ude42b", "a\ud83e\ude42b")).toEqual({ start: 1, oldEnd: 3, end: 3 });
    expect(editBetween("🙂", "🙂🙂")).toEqual({ start: 2, oldEnd: 2, end: 4 });
  });
});

describe("editedLine", () => {
  it("gives the highlighter's own lines for the text it read", () => {
    expect(linesOf(coloured(SOURCE), SOURCE)).toEqual(linesFromRuns(SOURCE, highlightRuns(SOURCE, "ts")));
  });
  it("keeps the colours before and after what was typed, and shows that plain", () => {
    const lines = linesOf(coloured(SOURCE), SOURCE.replace("a = ", "a, 한 = "));
    expect(roles(lines[0]!)).toEqual(["keyword:const", "plain: a, 한 = ", "string:\"b\"", "plain:; ", "comment:// note"]);
    expect(roles(lines[2]!)).toEqual(["keyword:return", "plain: a;"]);
  });
  it("gives what is typed in a comment or a string its colour, on that line alone", () => {
    expect(roles(linesOf(coloured(SOURCE), SOURCE.replace("note", "note 한글"))[0]!).at(-1)).toBe("comment:// note 한글");
    expect(roles(linesOf(coloured(SOURCE), SOURCE.replace("\"b\"", "\"bc\""))[0]!)).toContain("string:\"bc\"");
    expect(roles(linesOf(coloured(SOURCE), SOURCE.replace("note", "note\nx"))[1]!)).toEqual(["plain:x"]);
  });
  it("shows every character of the text whatever changed", () => {
    const colours = coloured(SOURCE);
    for (const text of ["", "x", SOURCE + SOURCE, SOURCE.slice(5), SOURCE.slice(0, 9), SOURCE.replaceAll("a", "🙂"), `\n${SOURCE}`, SOURCE.replace("\n\n", "")]) {
      expect(linesOf(colours, text).map((line) => line.map((token) => token.text).join("")).join("\n")).toBe(text);
    }
  });
  it("draws a very long line as one text", () => {
    const source = `a("b");${"c(1);".repeat(COLOURED_LINE_CHARS / 5)}\nreturn;`;
    const lines = linesOf(coloured(source), source);
    expect(lines[0]).toEqual([{ text: source.split("\n")[0]!, role: null }]);
    expect(roles(lines[1]!)).toEqual(["keyword:return", "plain:;"]);
  });
});

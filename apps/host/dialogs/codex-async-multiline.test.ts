import { describe, expect, it } from "bun:test";
import { codexAsyncAnswerMatches } from "./codex.ts";
import { parsePrompt } from "./live.ts";

// Codex 0.178's queued question as it drew it (isolated herdr-core, 200 columns), the answer pasted into its field and
// not sent: the menu's last row takes it, each further line at the column its first began in (7)
const HEAD = ["• Queued follow-up inputs", "", "", "  Which tone?", "", "    1. warm", "    2. cool"];
const HINT = ["", "  enter submit   ^] skip   shift+→ main prompt"];
const menu = (...typed: string[]) => [...HEAD, ...typed, ...HINT].join("\n");
const open = parsePrompt("codex", menu("  › 3. Other"))!;
// the free-form one: no options, its field at the question's own column (2), a blank row between them
const free = (...typed: string[]) => ["• Queued follow-up inputs", "", "", "  Any note?", "", ...typed, ...HINT].join("\n");
const freeOpen = parsePrompt("codex", free("  Type your answer"))!;

describe("an answer of several lines typed into Codex's queued question", () => {
  it("reads it off the rows Codex drew for it: a line break, Korean, spaces before a line and a blank line", () => {
    expect(open?.responder).toBe("codex-async-question");
    for (const [answer, rows] of [
      ["line one\nline two", ["  › 3. line one", "       line two"]],
      ["첫 줄 한글\n둘째 줄도 한글", ["  › 3. 첫 줄 한글", "       둘째 줄도 한글"]],
      ["  lead spaces\ntrail spaces\n\nafter a blank", ["  › 3.   lead spaces", "       trail spaces", "", "       after a blank"]],
      ["one line", ["  › 3. one line"]],
    ] as const) expect(codexAsyncAnswerMatches(menu(...rows), open, answer), answer).toBe(true);
  });

  it("refuses what it cannot tell or does not show whole: a line Codex wrapped, a line missing or added, another column, a row like an option", () => {
    const long = Array(50).fill("word").join(" ");
    for (const [answer, rows] of [
      [long, [`  › 3. ${Array(38).fill("word").join(" ")}`, `       ${Array(12).fill("word").join(" ")}`]],
      ["line one\nline two", ["  › 3. line one"]],
      ["line one\nline two", ["  › 3. line one", "       line two", "       zz"]],
      ["line one\nline two", ["  › 3. line one", "      line two"]],
      ["line one\nline two", ["  › 3. line one", "  line two"]],
      ["pick\n4. warm", ["  › 3. pick", "       4. warm"]],
      ["line one\nline two", ["  › 3. line one", "       line tw"]],
    ] as const) expect(codexAsyncAnswerMatches(menu(...rows), open, answer), `${answer} / ${rows.join("|")}`).toBe(false);
    const other = parsePrompt("codex", menu("  › 3. Other").replace("Which tone?", "Which size?"))!;
    expect(codexAsyncAnswerMatches(menu("  › 3. line one", "       line two"), other, "line one\nline two")).toBe(false);
  });

  it("reads a free-form question's answer of several lines at the question's column, and nothing else", () => {
    expect(freeOpen?.responder).toBe("codex-async-question");
    const answer = "first note line\n두 번째 줄\n\n  indented last";
    expect(codexAsyncAnswerMatches(free("  first note line", "  두 번째 줄", "", "    indented last"), freeOpen, answer)).toBe(true);
    expect(codexAsyncAnswerMatches(free("  one line"), freeOpen, "one line")).toBe(true);
    for (const rows of [
      ["  first note line", "  두 번째 줄", "", "  indented last"],
      ["  두 번째 줄", "", "    indented last"],
      ["first note line", "  두 번째 줄", "", "    indented last"],
      ["  zz", "  first note line", "  두 번째 줄", "", "    indented last"],
    ]) expect(codexAsyncAnswerMatches(free(...rows), freeOpen, answer), rows.join("|")).toBe(false);
    // a rule under or over the answer, Codex's or typed: the rows beyond it are not read, so it is refused
    const rule = "  " + "─".repeat(16);
    for (const rows of [["  hello", "  world", rule], [rule, "  hello", "  world"], ["  hello", rule, "  world"]]) {
      expect(codexAsyncAnswerMatches(free(...rows), freeOpen, "hello\nworld"), rows.join("|")).toBe(false);
    }
    const ruleOther = "       " + "─".repeat(16);
    for (const rows of [["  › 3. hello", "       world", ruleOther], ["  › 3. hello", "  " + "─".repeat(16), "       world"]]) {
      expect(codexAsyncAnswerMatches(menu(...rows), open, "hello\nworld"), rows.join("|")).toBe(false);
    }
  });
});

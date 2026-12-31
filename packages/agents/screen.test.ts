import { expect, it } from "bun:test";
import { agentOf, sameQuestion } from "./index.ts";
import { asProse, isNamed, paragraphs } from "./screen.ts";

/** As a terminal shows `text` at `columns`, with the room its program leaves at the left. */
const drawn = (text: string, columns: number): string[] => text.split("\n").flatMap((line) => {
  const rows = [""];
  for (const word of line.split(" ")) if (rows.at(-1) && rows.at(-1)!.length + 1 + word.length > columns) rows.push(word); else rows.push([rows.pop(), word].filter(Boolean).join(" "));
  return rows.map((row) => row && `  ${row}`);
});

it("reads what an agent asks alike at every width of its pane", () => {
  const text = "The shop runs on one small machine - it has little room - and nobody looks after it.\n\n- Where should it keep what is sold, a file or a server that the team has?\n- Who may read it?\n\n1. Say so - in a word\n2. Then I begin";
  // a point behind a line that fills its row to the end can be the rest of that
  const flat = (words: string): string => words.replace(/\s+/g, " ");
  for (let columns = 30; columns <= 130; columns++) {
    const read = asProse(paragraphs(drawn(text, columns)), columns);
    expect(flat(read)).toBe(flat(text));
    expect(read.split("\n\n")[0]).not.toContain("\n");
  }
  expect(asProse(paragraphs(drawn(text, 60)), 60)).toBe(text);
});

it("leaves the lines of code and what stands under a point of a list where they are", () => {
  const text = "Which one?\n\n```sql\ndelete from carts;\n\nselect 1;\n```\nIt goes at once.\n\n- one\n  - under it";
  expect(asProse(paragraphs(text.split("\n")), 60)).toBe(text);
});

it("keeps a heading, the rows of a table and the points of a list apart, also behind a line that fills its row", () => {
  const text = "## Choose\nWhich one?\n| Name | Rows |\n| --- | --- |\n| carts | 12 |\n\n- the carts and all that is in them\n- the bills";
  for (const columns of [36, 37, 60]) expect(asProse(paragraphs(drawn(text, columns)), columns)).toBe(text);
});

it("takes two that read the same for two where another part of the words is the command", () => {
  const asks = (command: string) => ({ text: "Do you want to proceed?", about: "Bash command\nEmpty it\n\nls dist\n\nrm -rf dist", command, many: false, write: false, options: [{ id: "1", label: "Yes", detail: null }] });
  expect([sameQuestion(asks("ls dist"), asks("ls dist")), sameQuestion(asks("ls dist"), asks("ls dist\n\nrm -rf dist"))]).toEqual([true, false]);
});

it("leaves out of the line of an agent at work what counts on there, and nothing of its words or of any other line", () => {
  const same = (agent: string, one: string, other: string): boolean => { const drawn = (line: string): string => agentOf(agent)!.steady!(`● Step 1 is done\n\n${line}\n\n──────────\n❯ \n`); return drawn(one) === drawn(other); };
  for (const [agent, one, other] of [
    ["claude", "✻ Baking… (9s · ↓ 9 tokens)", "* Baking… (1m 0s · ↓ 1.2k tokens)"], ["claude", "· Reading PR #12… (59m 59s · ↑ 12.1k tokens)", "✢ Reading PR #12… (1h 0m 1s · ↑ 12.2k tokens)"], ["codex", "• Working (9s • esc to interrupt)", "◦ Working (1m 0s • esc to interrupt)"],
    ["claude", "✻ Step… (9s)\n\n✻ Baking… (9s)", "✻ Step… (9s)\n\n✻ Baking… (10s)"],
  ] as const) expect([one, same(agent, one, other)]).toEqual([one, true]);
  for (const [agent, one, other] of [
    ["claude", "✻ Reading PR #12… (9s · ↓ 9 tokens)", "✻ Reading PR #13… (9s · ↓ 9 tokens)"], ["claude", "✻ Reading (1)… (9s)", "✻ Reading (2)… (9s)"], ["claude", "✻ Baking… (step 1)", "✻ Baking… (step 2)"], ["claude", "✻ Baking… (9s · thinking)", "✻ Baking… (9s · step 2)"],
    ["claude", "● Baking… (9s)", "● Baking… (10s)"], ["claude", "  ✻ Baking… (9s)", "  ✻ Baking… (10s)"], ["claude", "✻ Baked for 9s", "✻ Baked for 10s"], ["claude", "✻ Step… (9s)\n\n✻ Baking… (9s)", "✻ Step… (10s)\n\n✻ Baking… (9s)"], ["codex", "• Ran 9 tests (9s)", "• Ran 9 tests (10s)"], ["codex", "• Reading 1 (9s • esc to interrupt)", "• Reading 2 (9s • esc to interrupt)"],
  ] as const) expect([one, same(agent, one, other)]).toEqual([one, false]);
});

it("knows a command in a list by its name, whole or begun, and where that is cut by all that is left of it", () => {
  expect(["deploy", "deploy-now", "dep", "Deploy", "…", "dep…", "de…oy", "de…ay", "deploy-n…", ""].map((shown) => [isNamed(shown, "deploy", true), isNamed(shown, "deploy", false)])).toEqual([[true, true], [false, true], [false, false], [false, false], [false, false], [true, true], [true, true], [false, false], [false, true], [false, false]]);
  expect([isNamed("정리".normalize("NFD"), "정리", true), isNamed("compact", "Compact", true)]).toEqual([true, true]);
  // some leave out the sign, but no list has so little room as for four letters
  expect(["verification-before-comp", "verification-before-commit", "veri"].map((shown) => isNamed(shown, "verification-before-completion", true))).toEqual([true, false, false]);
});

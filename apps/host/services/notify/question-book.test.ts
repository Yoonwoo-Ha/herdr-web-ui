import { describe, expect, it } from "bun:test";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { parseQuestions, QUESTIONS_KEPT, QuestionBook, questionMarks, type SavedQuestion } from "./question-book.ts";

type Rows = Pick<SessionSnapshot, "panes" | "agents">;
const rows = (...panes: Record<string, unknown>[]): Rows => ({
  panes: panes.map(({ seq: _seq, ...pane }) => pane), agents: panes.map(({ pane_id, seq }) => ({ pane_id, state_change_seq: seq })),
}) as unknown as Rows;

describe("questionMarks", () => {
  it("counts by the herdr that counts, and dates by herdr-core", () => {
    const waiting = { pane_id: "a", agent: "claude", agent_status: "blocked" };
    expect(questionMarks(rows({ ...waiting, seq: 4 }), "run").get("a")).toEqual({ run: "run", at: 4 });
    expect(questionMarks(rows({ ...waiting, seq: 4 }), undefined).get("a")).toEqual({ at: 4 });
    expect(questionMarks(rows({ ...waiting, core_status_time: { state: "blocked", status_ms: 9 } }), "run").get("a")).toEqual({ at: 9 });
  });

  it("has none where the runtime's word is not the question's", () => {
    expect(questionMarks(rows(
      { pane_id: "works", agent: "claude", agent_status: "working", seq: 1 },
      { pane_id: "drawn", agent: "codex", agent_status: "blocked", core_status_time: { state: "working", status_ms: 9 }, seq: 1 },
      { pane_id: "own", agent: "omo", agent_status: "blocked", seq: 1 },
      { pane_id: "uncounted", agent: "claude", agent_status: "blocked" },
    ), "run").size).toBe(0);
  });
});

it("reads back what it saved, and leaves out what is no question", () => {
  let saved: readonly SavedQuestion[] = [];
  const book = new QuestionBook([], (questions) => { saved = questions; });
  book.asked("a", ["phone"], { terminal: "t", mark: { run: "r", at: 2 }, card: "c" });
  book.asked("b", [], {});
  const read = parseQuestions(JSON.parse(JSON.stringify(saved)));
  expect(read).toEqual([{ pane: "a", owed: ["phone"], terminal: "t", mark: { run: "r", at: 2 }, card: "c" }, { pane: "b", owed: [] }]);
  expect(parseQuestions([null, 1, { pane: "a" }, { owed: [] }, { pane: "c", owed: ["x", 1], mark: { at: "2" }, terminal: 3 }])).toEqual([{ pane: "c", owed: ["x"] }]);
  expect(parseQuestions({ a: 1 })).toEqual([]);
});

it("is written only when it changed, and keeps the newest questions", () => {
  let writes = 0;
  const book = new QuestionBook([], () => { writes++; });
  book.asked("a", ["phone"], { terminal: "t" });
  const before = writes;
  book.owe("a", ["phone"]);
  book.told("a", "desk");
  book.over("b");
  book.unheard(() => true);
  expect(book.read("a", true, true, { terminal: "t" }, false)).toBeNull();
  expect(writes).toBe(before);
  for (let n = 0; n < QUESTIONS_KEPT; n++) book.asked(`p${n}`, [], {});
  expect(book.panes()).toHaveLength(QUESTIONS_KEPT);
  expect(book.has("a")).toBe(false);
});

it("gives the card of a question nobody has read since the start", () => {
  const book = new QuestionBook([{ pane: "a", owed: [], card: "c", terminal: "t" }, { pane: "b", owed: [] }], () => {});
  expect(book.doubtedCards()).toEqual([{ pane: "a", card: "c", terminal: "t" }]);
  expect(book.read("a", undefined, true, {}, false)).toEqual({ owed: [] });
  expect(book.doubtedCards()).toEqual([]);
});

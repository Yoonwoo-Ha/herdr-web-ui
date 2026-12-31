import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";
import { upTo } from "../screen.ts";
import { wrapped } from "../shown.fixture.ts";

const claude = agentOf("claude")!;

/** A question of Claude's own as 2.1.340 and later draw it: `at` is the row of the pointer, where the one for own words follows the answers, and where several may be chosen the one that hands them in. */
interface Stands { asks: string; answers: { label: string; detail: string }[]; many: boolean; ticks: boolean[]; at: number; pane: number }
function drawn({ asks, answers, many, ticks, at, pane }: Stands): string {
  const text = wrapped(asks, pane - 6), inset = many ? 11 : 7, sign = (row: number): string => row === at ? "❯" : " ";
  return [
    "❯ 1. Build it, and ask me", "", "● I need to know something.", "", "─".repeat(pane), "  Ask · Database", "", ...text.map((row) => text.length > 1 ? `  │ ${row}`.trimEnd() : `  ${row}`),
    ...[...answers, { label: "Type something else", detail: "" }].flatMap(({ label, detail }, row) => [
      `  ${sign(row)} ${row + 1}. ${many ? `[${row < answers.length && ticks[row] ? "✔" : " "}] ` : ""}${label}`, ...detail.split("\n").filter(Boolean).flatMap((line) => wrapped(line, pane - 2 - inset)).map((line) => " ".repeat(inset) + line),
    ]),
    ...many ? [`  ${sign(answers.length + 1)}    Submit`] : [], "", `  ${many ? "space to toggle" : "enter to select"} · esc to cancel`,
  ].join("\n");
}
const word = fc.string({ unit: fc.constantFrom("a", "e", "R", "7", "한", ".", "-"), minLength: 1, maxLength: 9 }), words = fc.array(word, { minLength: 1, maxLength: 9 }).map((all) => all.join(" "));
/** Steps, or a line that has a number where it begins. */
const line = fc.oneof({ weight: 2, arbitrary: words }, { weight: 3, arbitrary: fc.tuple(fc.integer({ min: 1, max: 5 }), fc.constantFrom("", "[ ] ", "[✔] "), words).map(([number, box, words]) => `${number}. ${box}${words}`) });
const answer = fc.record({ label: words.map((words) => upTo(`Use ${words}`, 24)), detail: fc.array(line, { maxLength: 4 }).map((lines) => lines.join("\n")) });

test("Claude's question has all of its answers, and each takes its own row, whatever numbers stand in their descriptions (#517)", () => {
  const stands = fc.record({ asks: line, answers: fc.array(answer, { minLength: 2, maxLength: 4 }), many: fc.boolean(), ticks: fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }), at: fc.nat({ max: 5 }), pane: fc.integer({ min: 40, max: 150 }) })
    .map((now) => ({ ...now, at: now.at % (now.answers.length + (now.many ? 2 : 1)) }));
  fc.assert(fc.property(stands, fc.nat({ max: 3 }), (first, nth) => {
    const { asks, answers, many } = first, asked = claude.question!(drawn(first)) || null, id = nth % answers.length, bare = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, "");
    expect(asked?.options.map(({ label, detail }) => [label, bare(detail)])).toEqual(answers.map(({ label, detail }) => [label, bare(detail)]));
    expect([bare(asked!.text), asked!.many, asked!.write]).toEqual([bare(asks), many, true]);
    let now = { ...first, ticks: [...first.ticks] };
    for (let presses = 0; presses < 20; presses++) {
      const press = claude.press!(drawn(now), { options: [String(id + 1)], text: null });
      expect(press).toMatchObject({ key: expect.any(String) });
      const { key, last } = press as { key: string; last?: true };
      if (key === "space") now.ticks[now.at] = !now.ticks[now.at];
      else if (key === "up" || key === "down") now = { ...now, at: now.at + (key === "up" ? -1 : 1) };
      else {
        expect([key, last, now.at, many && now.ticks.slice(0, answers.length)]).toEqual(["enter", true, many ? answers.length + 1 : id, many && answers.map((_, row) => row === id)]);
        return;
      }
    }
    throw new Error("It never handed the answer in");
  }), { examples: [
    [{ asks: "Which database should the cart use?", answers: [{ label: "SQLite (Recommended)", detail: "Runs these steps:\n1. Install it\n2. Fill it" }, { label: "Postgres", detail: "Needs a server, scales further" }], many: false, ticks: [], at: 0, pane: 46 }, 0],
    [{ asks: "Which database should the cart use?", answers: [{ label: "SQLite (Recommended)", detail: "One file, nothing to run\n3. Fill it" }, { label: "Postgres", detail: "Needs a server" }, { label: "Redis", detail: "" }], many: false, ticks: [], at: 1, pane: 46 }, 2],
  ] });
});

test("a question of Claude's that is out of sight has one answer, which brings it back, whatever its view shows by then (#7093)", () => {
  const key = fc.constantFrom("fn+↓", "ctrl+end", "ctrl+End", "end", "pgdn"), sign = fc.tuple(key, fc.boolean()).map(([key, isShort]) => `Waiting for your answer ${isShort ? `(${key}) ↓` : `· ${key} to scroll`}`);
  // what stands there is any part of the conversation: lists, rules, and what looks like a dialog or its keys
  const row = fc.oneof(line, fc.constantFrom("", "  ❯ 1. Yes", "    2. No", "❯ go on", "─".repeat(60), "  enter to select · esc to cancel", "  Ask · Database", "● Done", "  waiting for your answer"));
  const under = fc.constantFrom("", "", `${"─".repeat(50)} my-session ─`, `${"─".repeat(50)} my-session ─ │ beside it`, "─".repeat(60));
  fc.assert(fc.property(fc.array(row, { maxLength: 12 }), words, sign, fc.constantFrom("", "   more of the row"), under, (rows, before, sign, after, under) => {
    const screen = [...rows, `  ${before}          ${sign}${after}`, under, ""].join("\n");
    expect(claude.question!(screen)).toMatchObject({ away: true, about: null, options: [{ id: "1" }], many: false, write: false });
    expect(claude.press!(screen, { options: ["1"], text: null })).toMatchObject({ key: "ctrl+end", last: true });
    for (const other of [{ options: ["2"], text: null }, { options: [], text: "1" }, { options: ["1"], text: "yes" }]) expect(claude.press!(screen, other)).toBeNull();
    // the same words further up are only said
    expect(claude.question!(`${screen}\n${"─".repeat(60)}\n❯ \n${"─".repeat(60)}\n  ? for shortcuts\n`)).toBeNull();
  }), { examples: [[readFileSync(new URL("recordings/2.1.352-ask-scrolled-110.txt", import.meta.url), "utf8").split("\n").slice(0, -2), "75", "Waiting for your answer · fn+↓ to scroll", "", ""]] });
});

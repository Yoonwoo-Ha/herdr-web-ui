import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../../protocol/property.test-helpers.ts";
import { agentOf } from "../index.ts";

const dsh = agentOf("dsh-tui")!;
const recorded = (name: string): string => readFileSync(new URL(`recordings/${name}`, import.meta.url), "utf8");

interface Panel { many: boolean; topic: string | null; text: string; answers: { label: string; detail: string | null }[]; pointer: number; ticks: boolean[]; typed: string; n: number; all: number; chinese: boolean }
/** Its panel as dsh-tui 0.20.0 draws it, in a pane that has room for each line. */
function drawn({ many, topic, text, answers, pointer, ticks, typed, n, all, chinese }: Panel): string {
  const at = (row: number): string => row === pointer ? "❯" : " ", own = pointer === answers.length, sign = (row: number): string => many ? ticks[row] ? "◉" : "○" : row === pointer ? "●" : "○";
  const head = chinese ? `📋 提问 · 第 ${n}/${all} 题` : `📋 Question ${n}/${all}  ${all > 1 ? `· ${all - n + 1} left` : ""}`, name = chinese ? "自定义回答" : "Custom answer", place = own ? "" : chinese ? "直接输入…" : "Type directly…";
  const keys = [own ? chinese ? "输入回答" : "Type answer" : chinese ? "↑/↓ 选择" : "↑/↓ select", ...many && !own ? [chinese ? "Space 多选" : "Space multi-select"] : [], "Ctrl+V paste", "Enter submit", chinese ? "Esc 中断" : "Esc cancel", ...all > 1 ? [chinese ? "←/→ 换题" : "←/→ switch question"] : [], chinese ? "Ctrl+K 或点标题行收起" : "Ctrl+K to fold / click the header"].join(" · ");
  return ["  ❯ Ask me now.", "", "  🌖 Asking you · 5s · ↑ 10 · ↓ 0 tokens", "", `    ${"─".repeat(40)}▾  ${head}  ${"─".repeat(40)}`, "", ...topic ? [`    ◈ ${topic}`] : [], `    ${text}`, "",
    ...answers.flatMap(({ label, detail }, row) => [...row === pointer ? [""] : [], `    ${at(row)}${sign(row)} ${label}`, ...detail ? [`       ${detail}`] : []]),
    `    ${at(answers.length)}✎ ${name}：${typed || place}`, "", ...many && !own ? ["    ✓ Submit selection (Enter)", ""] : [], `    ${keys}`, `${" ".repeat(90)}650/1.0M 0.1%`, "   deepseek-flash · max · work", "   esc to interrupt"].join("\n");
}

/** What stands in its line for own words while that is empty and the pointer is elsewhere. */
const HINTS = ["Type directly…", "直接输入…"];
const words = fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,18}[a-z]$/), answer = fc.record({ label: words, detail: fc.option(words) });
const panel: fc.Arbitrary<Panel> = fc.record({ many: fc.boolean(), topic: fc.option(words), text: words.map((text) => `${text}?`), answers: fc.array(answer, { minLength: 1, maxLength: 6 }), all: fc.integer({ min: 1, max: 3 }), chinese: fc.boolean() })
  .chain((one) => fc.record({ pointer: fc.nat({ max: one.answers.length }), ticks: fc.array(fc.boolean(), { minLength: one.answers.length, maxLength: one.answers.length }), n: fc.integer({ min: 1, max: one.all }), typed: fc.oneof({ weight: 5, arbitrary: fc.constant("") }, words, fc.constantFrom(...HINTS)) })
    // only the pointer tells its hint from somebody's very same words
    .map((more) => ({ ...one, ...more, ...more.pointer < one.answers.length && HINTS.includes(more.typed) && { typed: "" } })));

it("takes the answer that somebody chose wherever the pointer of DeepSeek Harness stands, and none where that cannot be told or words of theirs stand in its line (#3992)", () => {
  fc.assert(fc.property(panel, fc.array(fc.nat({ max: 5 }), { minLength: 1, maxLength: 3 }), (before, picks) => {
    const now = { ...before, ticks: [...before.ticks] }, own = now.answers.length, asked = dsh.question!(drawn(now)) || null;
    // with the pointer in its own line nothing but a tick says that it takes several; what somebody typed there would go along
    const isClear = !now.typed && (now.pointer < own || (now.many && now.ticks.includes(true)));
    const chosen = [...new Set(picks.map((pick) => pick % own))].slice(0, now.many ? own : 1), choice = { options: chosen.map((row) => String(row + 1)), text: null };
    if (!isClear) { expect([asked?.options, dsh.press!(drawn(now), choice)]).toEqual([[], null]); return; }
    expect(asked).toMatchObject({ text: now.text, ...now.topic ? { topic: now.topic } : {}, many: now.many, write: false, options: now.answers.map(({ label, detail }) => ({ label, detail })), ...now.all > 1 ? { place: `${now.n}/${now.all}` } : {} });
    expect(asked!.back).toBe(now.all > 1 && now.n > 1 ? "left" : undefined);
    for (let keys = 0, was = ""; ; keys++) {
      const next = dsh.press!(drawn(now), choice)!;
      expect([keys < 40, "key" in next]).toEqual([true, true]);
      if (!("key" in next)) return;
      // the same press again would say that the last one has not arrived
      expect(JSON.stringify(next)).not.toBe(was);
      was = JSON.stringify(next);
      if (next.key === "down") now.pointer++; else if (next.key === "up") now.pointer--; else if (next.key === "space") now.ticks[now.pointer] = !now.ticks[now.pointer]; else {
        expect([next.key, next.last, now.pointer < own]).toEqual(["enter", true, true]);
        break;
      }
    }
    expect(now.many ? now.ticks.flatMap((is, row) => is ? [row] : []) : [now.pointer]).toEqual(chosen.sort((a, b) => a - b));
  }), { examples: [
    [{ many: true, topic: "Platforms", text: "Which platforms should we test?", answers: [{ label: "iOS", detail: null }, { label: "Android", detail: null }, { label: "Web", detail: null }], pointer: 2, ticks: [true, false, true], typed: "", n: 1, all: 2, chinese: false }, [1]],
    [{ many: true, topic: null, text: "Which platforms should we test?", answers: [{ label: "iOS", detail: null }], pointer: 1, ticks: [true], typed: "Type directly…", n: 1, all: 1, chinese: false }, [0]],
  ] });
});

it("reads the panel of DeepSeek Harness while it asks, and none once something stands under it", () => {
  const asks = recorded("0.20.0-q1.txt"), under = asks.trimEnd().split("\n").slice(0, -3);
  expect(dsh.question!(asks)).toMatchObject({ topic: "Choose Approach", many: false });
  expect(dsh.question!([...under, "", "  ● Answers received.", "", "  ❯ Ask me now."].join("\n"))).toBeNull();
});

it("takes for a draft whatever somebody has typed in the line of DeepSeek Harness, also the letters that its own box is drawn with (#8886)", () => {
  const box = recorded("0.19.0-draft-typed.ansi").split("\n"), at = box.findIndex((line) => line.includes("leftover draft"));
  const typing = (rows: readonly string[]): string => box.toSpliced(at, 1, ...rows.map((row, n) => box[at]!.replace(/❯ leftover draft */, (inside) => { const own = `${n === 0 ? "❯" : " "} ${row}`; return own + " ".repeat(Bun.stringWidth(inside) - Bun.stringWidth(own)); }))).join("\n");
  const row = fc.constantFrom(["│", " "], ["│", "─", "╭", "╮", "╰", "╯", "❯", "⌘", "|", "x", "가", " "]).chain((letters) => fc.array(fc.constantFrom(...letters), { maxLength: 20 })).map((all) => all.join(""));
  fc.assert(fc.property(fc.array(row, { minLength: 1, maxLength: 3 }), (rows) => {
    expect(dsh.input!(typing(rows))).toBe(rows.join("").trim() ? "draft" : "empty");
  }), { examples: [[["│"]], [["││"]], [["", "│"]]] });
});

it("knows the line of DeepSeek Harness for messages, and its first screen, where nobody has said anything", () => {
  const plain = (name: string): string => Bun.stripANSI(recorded(name));
  expect(["empty", "typed", "slash"].map((name) => dsh.input!(recorded(`0.19.0-draft-${name}.ansi`)))).toEqual(["empty", "draft", "draft"]);
  expect([dsh.unsaid!(plain("0.19.0-draft-empty.ansi")) !== null, dsh.unsaid!(plain("0.20.0-q1.txt")), dsh.input!(recorded("0.20.0-q1.txt"))]).toEqual([true, null, null]);
});

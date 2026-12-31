import { expect, it } from "bun:test";
import { languageOf, wordsIn } from "./words.ts";

it("speaks the languages of Ovis, and English to everybody else", () => {
  expect(["ko-KR", "ko", "ja", "zh-CN", "zh_TW", "en-GB", "fr", ""].map(languageOf)).toEqual(["ko", "ko", "ja", "zh", "zh", "en", "en", "en"]);
});

it("counts what waits as each language does", () => {
  expect((["en", "ko", "ja", "zh"] as const).flatMap((language) => [1, 2].map((n) => wordsIn(language).waiting(n)))).toEqual([
    "1 agent is waiting for you", "2 agents are waiting for you", "에이전트 1개가 답을 기다려요", "에이전트 2개가 답을 기다려요", "1 件のエージェントが回答を待っています", "2 件のエージェントが回答を待っています", "1 个 Agent 正在等你回答", "2 个 Agent 正在等你回答"]);
  expect(wordsIn("en").start.has({ devices: 1, account: true })).toBe("Signed in · 1 paired device");
});

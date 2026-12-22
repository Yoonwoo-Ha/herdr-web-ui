import { expect, it } from "bun:test";
import { askAnswerOf, askAnswerText, askFault } from "./ask.ts";

const good = { question: "Merge the worker list?", why: "It hides the chat today.", choices: [{ label: "Merge it" }, { label: "Not yet" }] };

it("takes a short question with two or three answers", () => {
  expect(askFault(good)).toBeNull();
  expect(askFault({ ...good, why: undefined })).toBeNull();
  expect(askFault({ question: "작업 목록을 병합할까요?", why: undefined, choices: [{ label: "병합하기" }, { label: "더 고치기" }, { label: "그만두기" }] })).toBeNull();
});

it("refuses what a card cannot show or a terminal would not read as words", () => {
  for (const bad of [
    { question: "" }, { question: "two\nlines" }, { question: "x".repeat(141) }, { question: " padded" }, { why: "a\u001b[2J" },
    { choices: [{ label: "Only one" }] }, { choices: ["a", "b", "c", "d"].map(label => ({ label })) },
    { choices: [{ label: "Same" }, { label: "Same" }] }, { choices: [{ label: "Yes", final: true }, { label: "No" }] },
    // Claude runs a first /word, ! and #; @ and $ words name files and skills
    ...["/clear", "!rm x", "#note", "use @file", "run $deploy"].map(label => ({ choices: [{ label }, { label: "No" }] })),
    { question: "Merge @someone's change?" },
  ]) expect([bad, askFault({ ...good, ...bad })]).toEqual([bad, expect.any(String)]);
});

it("reads the answer back from the turn it became, and nothing else", () => {
  const ask = { id: "6f0c7a52-8d0e-4f7e-9b5a-111111111111", question: good.question };
  expect(askAnswerOf(askAnswerText(ask, "Merge it"))).toEqual({ ...ask, label: "Merge it" });
  expect(askAnswerOf("Merge it")).toBeNull();
  expect(askAnswerOf(`Look at this:\nMerge it\n\n${askAnswerText(ask, "Merge it")}`)).toBeNull();
});
